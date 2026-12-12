"""Fetch and summarize one FDA AEMS quarterly ASCII extract without storing case details in Relate."""

import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import subprocess
import tempfile
import unicodedata
from http.client import IncompleteRead
from urllib.request import Request, urlopen
import zipfile

from build_graph import RAW, RELATE, query
from fetch_sources import digest
from sider_overlay import in_batches

RELEASE = "FDA-AEMS-2026Q3"
ARCHIVE = RAW / "aems/faers_ascii_2026q3.zip"
ARCHIVE_URL = "https://fis.fda.gov/content/Exports/faers_ascii_2026q3.zip"
TERMS_URL = "https://www.fda.gov/drugs/surveillance-post-drug-approval-activities/fda-adverse-event-monitoring-system-aems"
QUARTER_BYTES = 62_624_514
SHA256 = "8e08c7280389f3b18497646f267c0d1c74127cc19e0e2922be4808ef700b9d33"
TABLES = ("DEMO", "DRUG", "REAC", "OUTC", "THER", "RPSR", "INDI")
COLUMNS = {
    "DEMO": ("primaryid", "caseid", "caseversion"),
    "DRUG": ("primaryid", "caseid", "drug_seq", "role_cod", "prod_ai"),
    "REAC": ("primaryid", "caseid", "pt"),
}


def normalized(value):
    return " ".join(unicodedata.normalize("NFC", value).casefold().split())


def verify_archive(path=ARCHIVE):
    if not path.is_file():
        raise ValueError(f"Missing {path}. Run python3 scripts/faers_overlay.py --fetch.")
    fingerprint = digest(path)
    if path.stat().st_size != QUARTER_BYTES or fingerprint != SHA256:
        raise ValueError("FDA quarterly archive size or SHA-256 mismatch")
    return fingerprint


def fetch_archive():
    if ARCHIVE.is_file():
        verify_archive()
        return
    ARCHIVE.parent.mkdir(parents=True, exist_ok=True)
    chunk_bytes = 1024 * 1024
    ranges = [(start, min(start + chunk_bytes, QUARTER_BYTES) - 1)
              for start in range(0, QUARTER_BYTES, chunk_bytes)]
    with tempfile.TemporaryDirectory(dir=ARCHIVE.parent) as temporary:
        directory = Path(temporary)

        def fetch_part(bounds):
            start, end = bounds
            request = Request(ARCHIVE_URL, headers={"Range": f"bytes={start}-{end}"})
            expected_range = f"bytes {start}-{end}/{QUARTER_BYTES}"
            for attempt in range(3):
                try:
                    with urlopen(request, timeout=60) as response:
                        if response.headers.get("Content-Range") != expected_range:
                            raise OSError(f"FDA returned the wrong byte range for {start}–{end}")
                        data = response.read()
                    if len(data) != end - start + 1:
                        raise OSError(f"FDA returned an incomplete byte range for {start}–{end}")
                    part = directory / str(start)
                    part.write_bytes(data)
                    return part
                except (OSError, IncompleteRead):
                    if attempt == 2:
                        raise

        incoming = directory / ARCHIVE.name
        with ThreadPoolExecutor(max_workers=16) as pool, incoming.open("wb") as combined:
            for part in pool.map(fetch_part, ranges):
                combined.write(part.read_bytes())
        verify_archive(incoming)
        incoming.replace(ARCHIVE)


def fields(archive, name, audit):
    path = f"ASCII/{name}26Q3.txt"
    with archive.open(path) as stream:
        headers = stream.readline().decode("cp1252").strip().casefold().split("$")
        required = COLUMNS.get(name, ())
        if len(headers) != len(set(headers)) or not set(required).issubset(headers):
            raise ValueError(f"Unexpected columns in {path}")
        indices = [headers.index(field) for field in required]
        for line in stream:
            audit["rows"] += 1
            if not indices:
                continue
            values = line.decode("cp1252", errors="replace").rstrip("\r\n").split("$")
            if len(values) != len(headers) or any("\ufffd" in values[index] for index in indices):
                audit["malformed_rows"] += 1
                continue
            yield tuple(values[index].strip() for index in indices)


def deleted_cases(archive):
    with archive.open("Deleted/DELETE26Q3.txt") as stream:
        values = stream.read().decode("utf-8-sig").split()
    if values and not values[0].isdecimal():
        if values.pop(0).casefold() not in {"caseid", "case_id", "case#"}:
            raise ValueError("Unexpected FDA deletion file header")
    if not values or any(not item.isdecimal() for item in values):
        raise ValueError("Invalid FDA deletion case identifier")
    return set(values)


def aggregate_archive():
    audit = {name: Counter() for name in TABLES}
    with zipfile.ZipFile(ARCHIVE) as archive:
        if bad_member := archive.testzip():
            raise ValueError(f"FDA archive failed CRC check for {bad_member}")
        deleted = deleted_cases(archive)
        latest = {}
        versions = {}
        for primary, case, version in fields(archive, "DEMO", audit["DEMO"]):
            if not all(item.isdecimal() for item in (primary, case, version)):
                audit["DEMO"]["invalid_keys"] += 1
                continue
            if primary in versions:
                raise ValueError("FDA DEMO has duplicate PRIMARYID values")
            versions[primary] = case
            if case in deleted:
                audit["DEMO"]["deleted_rows"] += 1
                continue
            candidate = (int(version), int(primary), primary)
            if case not in latest or candidate > latest[case]:
                latest[case] = candidate
        selected = {entry[2] for entry in latest.values()}
        if not selected:
            raise ValueError("FDA archive yielded no retained case reports")
        ingredients = defaultdict(set)
        reactions = defaultdict(set)
        drug_sequences = set()
        for primary, case, sequence, role, active in fields(archive, "DRUG", audit["DRUG"]):
            if versions.get(primary) != case:
                audit["DRUG"]["unjoined_rows"] += 1
                continue
            if not sequence.isdecimal():
                audit["DRUG"]["invalid_sequence"] += 1
                continue
            key = (primary, sequence)
            if key in drug_sequences:
                audit["DRUG"]["duplicate_drug_keys"] += 1
            drug_sequences.add(key)
            if primary not in selected or role != "PS":
                continue
            audit["DRUG"]["selected_primary_suspect_rows"] += 1
            if not active:
                audit["DRUG"]["missing_active_ingredient_rows"] += 1
                continue
            name = normalized(active)
            if not re.fullmatch(r"[\w][\w .,'()\-–\[\]’]{0,239}", name):
                audit["DRUG"]["unusable_or_combination_ingredient_rows"] += 1
                continue
            ingredients[primary].add(name)
        del drug_sequences
        for primary, case, term in fields(archive, "REAC", audit["REAC"]):
            if versions.get(primary) != case:
                audit["REAC"]["unjoined_rows"] += 1
            elif primary in selected and term:
                if term in reactions[primary]:
                    audit["REAC"]["repeated_terms"] += 1
                reactions[primary].add(term)
            elif not term:
                audit["REAC"]["missing_terms"] += 1
        for table in ("OUTC", "THER", "RPSR", "INDI"):
            for _ in fields(archive, table, audit[table]):
                pass

    if any(not audit[name]["rows"] for name in TABLES):
        raise ValueError("FDA archive has an empty required source table")
    joint_reports = ingredients.keys() & reactions.keys()
    counts = Counter((ingredient, reaction) for primary in joint_reports
                     for ingredient in ingredients[primary] for reaction in reactions[primary])
    if not counts:
        raise ValueError("FDA archive yielded no ingredient–reaction report associations")
    return counts, {
        "tables": {table: dict(summary) for table, summary in audit.items()},
        "retained_latest_case_versions": len(selected),
        "deleted_case_ids_listed": len(deleted),
        "qualifying_reports_with_reactions": len(joint_reports),
        "reports_with_multiple_primary_suspect_ingredients": sum(len(ingredients[key]) > 1 for key in joint_reports),
        "ingredient_reaction_report_mentions": sum(counts.values()),
    }


def hpo_bridges(database, reaction_names):
    candidates = defaultdict(set)
    for row in query(database, """MATCH (p:Phenotype)
        WHERE toLower(p.xrefs_obo) CONTAINS 'meddra:'
        RETURN p.id AS id, p.xrefs_obo AS xrefs"""):
        for xref in json.loads(row["xrefs"]):
            match = re.fullmatch(r'MEDDRA:(\d+) "([^"]+)"', xref)
            if match:
                candidates[normalized(match[2])].add((row["id"], match[1]))
    bridges = []
    for name in reaction_names:
        possible = candidates[normalized(name)]
        if len(possible) == 1:
            hpo, meddra = next(iter(possible))
            bridges.append({"reaction": name, "hpo": hpo, "meddra": meddra})
    return bridges


def unique_name_bridges(database, names, label):
    candidates = defaultdict(set)
    condition = "WHERE n.is_drug = true" if label == "SiderConcept" else ""
    for row in query(database, f"MATCH (n:{label}) {condition} RETURN n.id AS id, n.name AS name"):
        candidates[normalized(row["name"])].add(row["id"])
    return [{"ingredient": name, "target": next(iter(candidates[name]))}
            for name in names if len(candidates[name]) == 1]


def import_faers(database, payload, apply):
    fingerprint = verify_archive()
    if query(database, "MATCH (r:SourceRelease {id: $id}) RETURN r.id AS id", {"id": RELEASE}):
        raise ValueError(f"{RELEASE} is already present in the graph")
    counts, audit = aggregate_archive()
    ingredients = sorted({name for name, _ in counts})
    reactions = sorted({name for _, name in counts})
    hpo = hpo_bridges(database, reactions)
    rxnorm = unique_name_bridges(database, ingredients, "RxNormIngredient")
    sider = unique_name_bridges(database, ingredients, "SiderConcept") if not rxnorm else []
    if not hpo and not rxnorm and not sider:
        raise ValueError("FDA overlay did not connect to a verified ingredient or HPO reference")
    source = {
        "id": RELEASE, "release": "2026 Q3", "url": ARCHIVE_URL, "sha256": fingerprint,
        "bytes": QUARTER_BYTES, "attribution": "U.S. Food and Drug Administration",
        "license": "Public FDA quarterly data extract", "terms_url": TERMS_URL,
    }
    apply(database, payload, [source], """
        UNWIND $rows AS row
        CREATE (:SourceRelease {id: row.id, release: row.release, url: row.url, sha256: row.sha256,
            bytes: row.bytes, attribution: row.attribution, publisher: row.attribution,
            license: row.license, terms_url: row.terms_url})
    """)
    for label, names in (("FaersIngredient", ingredients), ("FaersReaction", reactions)):
        apply(database, payload, [{"name": name, "release": RELEASE} for name in names], f"""
            MATCH (r:SourceRelease {{id: '{RELEASE}'}})
            UNWIND $rows AS row
            CREATE (n:{label} {{id: row.name, name: row.name, release_id: row.release}})
                   -[:OBSERVED_IN_RELEASE]->(r)
        """)
        subprocess.run([str(RELATE), "query", "-d", str(database),
                        f"CREATE INDEX faers_{label.lower()}_id IF NOT EXISTS FOR (n:{label}) ON (n.id)"],
                       check=True, stdout=subprocess.DEVNULL)
    for batch in in_batches(sorted(counts.items()), size=20000):
        apply(database, payload, [{"ingredient": pair[0], "reaction": pair[1], "reports": reports,
                                   "release": RELEASE} for pair, reports in batch], """
            UNWIND $rows AS row
            MATCH (i:FaersIngredient {id: row.ingredient}), (t:FaersReaction {id: row.reaction})
            CREATE (i)-[:REPORTED_WITH_REACTION {release_id: row.release, report_count: row.reports,
                      role: 'PS', role_label: 'Primary suspect'}]->(t)
        """)
    for label, bridges in (("RxNormIngredient", rxnorm), ("SiderConcept", sider)):
        if bridges:
            apply(database, payload, bridges, f"""
                UNWIND $rows AS row
                MATCH (i:FaersIngredient {{id: row.ingredient}}), (n:{label} {{id: row.target}})
                CREATE (i)-[:INGREDIENT_NAME_MATCH {{method: 'Unique normalized ingredient name'}}]->(n)
            """)
    if hpo:
        apply(database, payload, hpo, """
            UNWIND $rows AS row
            MATCH (t:FaersReaction {id: row.reaction}), (p:Phenotype {id: row.hpo})
            CREATE (t)-[:REACTION_TERM_XREF {method: 'Unique exact FDA reaction term to named HPO MedDRA xref',
                      meddra_id: row.meddra}]->(p)
        """)
    observed, = query(database, """
        MATCH (i:FaersIngredient)-[r:REPORTED_WITH_REACTION]->(t:FaersReaction)
        RETURN count(r) AS pairs, sum(r.report_count) AS report_mentions,
               count(DISTINCT i) AS ingredients, count(DISTINCT t) AS reactions
    """)
    expected = {"pairs": len(counts), "report_mentions": sum(counts.values()),
                "ingredients": len(ingredients), "reactions": len(reactions)}
    if observed != expected:
        raise ValueError(f"FDA aggregate graph did not reconcile: {observed}")
    observed_bridges = {}
    for key, edge, label, bridges in (
        ("RxNorm", "INGREDIENT_NAME_MATCH", "RxNormIngredient", rxnorm),
        ("SIDER", "INGREDIENT_NAME_MATCH", "SiderConcept", sider),
        ("HPO", "REACTION_TERM_XREF", "Phenotype", hpo),
    ):
        result, = query(database, f"MATCH ()-[r:{edge}]->(:{label}) RETURN count(r) AS links")
        if result["links"] != len(bridges):
            raise ValueError(f"FDA {key} bridges did not reconcile")
        observed_bridges[key] = result["links"]
    return {**source, **audit, **observed, "core_bridges": observed_bridges,
            "interpretation": "Each edge counts distinct retained case reports listing this primary "
                              "suspect ingredient and this reaction. Joint exposures and multiple "
                              "reactions may create multiple edges per report. Counts give no "
                              "estimate of incidence and establish no causal attribution."}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true", help="Download the pinned official FDA archive")
    args = parser.parse_args()
    if args.fetch:
        fetch_archive()
    fingerprint = verify_archive()
    counts, audit = aggregate_archive()
    print(json.dumps({"release": RELEASE, "url": ARCHIVE_URL, "sha256": fingerprint,
                      "distinct_ingredient_reaction_pairs": len(counts), **audit}, indent=2))


if __name__ == "__main__":
    main()
