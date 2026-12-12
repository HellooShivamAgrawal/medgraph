"""Build the portable MedGraph starter from allowlisted inputs, or audit a standalone copy."""
import argparse
from collections import Counter
import csv
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET

from build_graph import DERIVED, RAW, RELATE, query, write_csv, write_json
from clinical_links import ORPHA, ORPHA_SHA, ORPHA_URL
from fetch_sources import ROOT, SOURCE_HASHES, digest, download
from wikidata_overlay import read_snapshot, resolve

OUTPUT = ROOT / "starter"
HPO_TERMS = "https://human-phenotype-ontology.github.io/license.html"
DDX = "https://doi.org/10.6084/m9.figshare.22687585"
DDX_ATTRIBUTION = "Arsene Fansi Tchango, Rishab Goel, Zhi Wen, Julien Martel and Joumana Ghosn"
HPO_ATTRIBUTION = "Human Phenotype Ontology Consortium, Peter Robinson, Sebastian Köhler and the Monarch Initiative"
DDX_CONDITIONS = "ddxplus/release_conditions.json"
DDX_EVIDENCE = "ddxplus/release_evidences.json"
TRAIN = "ddxplus/train.csv"
MAX_BYTES = 45_000_000
EXCLUDED = re.compile(r"\b(?:OMIM(?:PS)?|DECIPHER|IEA|MIM)\b", re.I)


def releases(wikidata):
    metadata = json.loads((DERIVED / "sources.json").read_text())
    sources = []
    for key in ("mondo.obo", "hp.obo", "phenotype.hpoa", DDX_CONDITIONS, DDX_EVIDENCE, TRAIN):
        row = metadata[key]
        if row["sha256"] != SOURCE_HASHES[Path(key).name] or digest(RAW / key) != row["sha256"]:
            raise ValueError(f"Unexpected source digest for {key}")
        if key == "mondo.obo":
            rights = ("2026-12-01", "Monarch Initiative and Mondo contributors", "CC BY 4.0",
                      "https://mondo.monarchinitiative.org/pages/download/")
        elif key == "hp.obo":
            rights = ("2026-09-01", HPO_ATTRIBUTION, "HPO terms", HPO_TERMS)
        elif key == "phenotype.hpoa":
            rights = ("2026-09-01", HPO_ATTRIBUTION + " and Orphanet", "HPO terms and Orphadata CC BY 4.0",
                      "https://sciences.orphadata.com/phenotypes/")
        else:
            rights = ("English, mirror 2ad986a", DDX_ATTRIBUTION, "CC BY 4.0", DDX)
        sources.append({"id": key, **row, **dict(zip(("release", "attribution", "license", "terms_url"), rights))})
    if digest(ORPHA) != ORPHA_SHA:
        raise ValueError("Unexpected Orphadata epidemiology release")
    sources.append({"id": ORPHA.name, "url": ORPHA_URL, "sha256": ORPHA_SHA, "bytes": ORPHA.stat().st_size,
                    "release": "2026-06-23", "attribution": "Orphanet © 2026, INSERM", "license": "CC BY 4.0",
                    "terms_url": "https://sciences.orphadata.com/epidemiology/"})
    return [*sources, wikidata]


def rows(path):
    with path.open(encoding="utf-8", newline="") as stream:
        yield from csv.reader(stream)


def estimates(linked):
    for disorder in ET.parse(ORPHA).getroot().findall("DisorderList/Disorder"):
        code = "ORPHA:" + disorder.findtext("OrphaCode")
        if code not in linked:
            continue
        for entry in disorder.findall("PrevalenceList/Prevalence"):
            band = entry.findtext("PrevalenceClass/Name")
            if entry.findtext("PrevalenceValidationStatus/Name") == "Validated" and band and band.lower() != "unknown":
                yield (entry.get("id"), code, entry.findtext("PrevalenceType/Name"), band,
                       entry.findtext("PrevalenceGeographic/Name"), entry.findtext("Source"))


def prepare(folder):
    wikidata, records = read_snapshot()
    sources = releases(wikidata)
    fields = ("id", "url", "sha256", "bytes", "release", "attribution", "license", "terms_url")
    nodes = {"SourceRelease": write_csv(folder, "releases",
             ["id:ID(SourceRelease)", "url:string", "sha256:string", "bytes:int",
              "release:string", "attribution:string", "license:string", "terms_url:string"],
             ([s[k] for k in fields] for s in sources))}
    relationships = []
    ids = {}
    provenance = {}

    def add_nodes(label, headers, values, source):
        nodes[label] = write_csv(folder, label, [f"id:ID({label})", *headers], values)
        records = rows(nodes[label])
        next(records)
        ids[label] = [r[0] for r in records]
        provenance[label] = source

    def edge(kind, start, end, values, *columns):
        path = write_csv(folder, kind + "-" + start,
                         [f":START_ID({start})", f":END_ID({end})", *columns], values)
        relationships.append((kind, path))

    # Keep the ontology labels and direct parents. No definitions, synonym
    # blocks, third-party cross-reference strings or external disease records.
    for label, filename, source in (("Disease", "disease", "mondo.obo"), ("Phenotype", "phenotype", "hp.obo")):
        terms = rows(DERIVED / f"{filename}.csv")
        next(terms)
        add_nodes(label, ["name:string", "source_line:int"], ((r[0], r[1], r[6]) for r in terms), source)
    relationships.extend([("IS_A", DERIVED / "is_a.csv"), ("DISEASE_IS_A", DERIVED / "disease_is_a.csv")])

    assertions = rows(DERIVED / "annotations.csv")
    header = next(assertions)
    orpha = set()

    def allowed_annotations():
        for r in assertions:
            if not re.fullmatch(r"ORPHA:[0-9]+", r[0]):
                continue
            if r[6] != r[0] or r[7] != "TAS" or not r[13].startswith("ORPHA:orphadata[") or r[1] != r[4]:
                raise ValueError(f"Unexpected annotation origin or remapped term on {r[2]}")
            orpha.add(r[0])
            yield r

    edge("ANNOTATED_WITH", "SourceDisease", "Phenotype", allowed_annotations(), *header[2:])
    add_nodes("SourceDisease", ["name:string", "mapping_status:string"],
              (r for r in rows(DERIVED / "source-diseases.csv") if r[0] in orpha), "phenotype.hpoa")
    exact = [r for r in rows(DERIVED / "exact_match.csv") if r[1] in orpha]
    edge("EXACT_MATCH", "Disease", "SourceDisease", exact, "mapping:string")
    bands = list(estimates({r[1] for r in exact}))
    add_nodes("PopulationEstimate", ["code:string", "kind:string", "band:string", "location:string", "reference:string"],
              bands, ORPHA.name)
    edge("HAS_ESTIMATE", "SourceDisease", "PopulationEstimate", ((r[1], r[0]) for r in bands))

    for label, name, source in (("SyntheticCondition", "conditions", DDX_CONDITIONS), ("Evidence", "evidence", DDX_EVIDENCE)):
        data = rows(DERIVED / f"ddx-{name}.csv")
        add_nodes(label, next(data)[1:], data, source)
    for kind, name in (("DDX_MATCH", "mondo-matches"), ("ASKS_ABOUT", "hpo"),
                       ("DDX_HAS_EVIDENCE", "declared-evidence"), ("FOLLOW_UP_TO", "followups")):
        relationships.append((kind, DERIVED / f"ddx-{name}.csv"))
    rates = rows(DERIVED / "ddx-train-rates.csv")
    rate_columns = next(rates)[2:]
    edge("DDX_TRAIN_RATE", "SyntheticCondition", "Evidence", ((*r, TRAIN) for r in rates),
         *rate_columns, "source_id:string")

    items, audits = set(), {}
    for prop, label in (("P5270", "Disease"), ("P3841", "Phenotype")):
        links, audits[prop] = resolve(prop, records[prop], ids[label])
        items.update(r["item"] for r in links)
        edge("WIKIDATA_ID", label, "WikidataItem", ((r["local"], r["item"], prop, r["value"]) for r in links),
             "property:string", "value:string")
    add_nodes("WikidataItem", [], ((key,) for key in sorted(items)), wikidata["id"])
    for label, source in provenance.items():
        edge("DEFINED_IN", label, "SourceRelease", ((key, source) for key in ids[label]))
    return nodes, relationships, sources, audits


def checked_count(path):
    count = -1
    for r in rows(path):
        if EXCLUDED.search(" ".join(r)):
            raise ValueError(f"Unexpected excluded marker in {path.name} row {count + 2}")
        count += 1
    if count < 1:
        raise ValueError(f"No rows in {path.name}")
    return count


def build(folder, target):
    nodes, relationships, sources, audits = prepare(folder)
    command = [str(RELATE), "import", "--database", str(target), "--on-error", "fail", "--json"]
    counts = {"nodes": {}, "relationships": Counter()}
    for label, path in nodes.items():
        command.extend(["--nodes", f"{label}={path}"])
        counts["nodes"][label] = checked_count(path)
    for kind, path in relationships:
        command.extend(["--relationships", f"{kind}={path}"])
        counts["relationships"][kind] += checked_count(path)
    report = json.loads(subprocess.check_output(command))
    if report["nodes_by_label"] != counts["nodes"] or report["relationships_by_type"] != counts["relationships"]:
        raise ValueError("Import counts differ from CSVs")
    info = json.loads(subprocess.check_output([str(RELATE), "info", "--database", str(target), "--json"]))
    return {"manifest_version": 1, "edition": "starter", "relate": "1.6.0",
            "artifact": {"file": target.name, "sha256": digest(target), **info},
            "counts": counts, "sources": sources, "wikidata": audits}


def verify(database, manifest):
    artifact = manifest["artifact"]
    if (digest(database) != artifact["sha256"] or database.stat().st_size != artifact["total_bytes"]
            or database.stat().st_size > MAX_BYTES):
        raise ValueError("Starter digest or size mismatch")
    for group, cypher in (
        ("nodes", "MATCH (n) RETURN labels(n)[0] AS name, count(*) AS n"),
        ("relationships", "MATCH ()-[r]->() RETURN type(r) AS name, count(*) AS n"),
    ):
        if {r["name"]: r["n"] for r in query(database, cypher)} != manifest["counts"][group]:
            raise ValueError(f"Unexpected {group} in starter")
    sources = query(database, """
        MATCH (s:SourceRelease)
        RETURN s.id AS id, s.url AS url, s.sha256 AS sha256, s.bytes AS bytes,
               s.release AS release, s.attribution AS attribution, s.license AS license, s.terms_url AS terms_url
        ORDER BY id
    """)
    if len(sources) != 8 or sources != sorted(
            [{k: row[k] for k in sources[0]} for row in manifest["sources"]], key=lambda row: row["id"]):
        raise ValueError("Graph release metadata differs from the manifest")
    defined = query(database, """
        MATCH (n)-[:DEFINED_IN]->(:SourceRelease) RETURN count(DISTINCT n) AS records
    """)
    if defined != [{"records": artifact["node_count"] - len(sources)}]:
        raise ValueError("Incomplete source coverage")
    rates = query(database, """
        MATCH (c:SyntheticCondition)-[r:DDX_TRAIN_RATE]->(q:Evidence)
        WHERE r.source_id='ddxplus/train.csv' AND q.eligible_for_model=true AND r.train_cases=c.train_cases
        RETURN count(DISTINCT c) AS conditions, count(DISTINCT q) AS questions, count(r) AS rates
    """)
    cases = query(database, "MATCH (c:SyntheticCondition) RETURN sum(c.train_cases) AS cases")
    if rates != [{"conditions": 49, "questions": 203, "rates": 9947}] or cases != [{"cases": 1025602}]:
        raise ValueError("Incomplete DDXPlus interview model")
    trace = query(database, (ROOT / "queries/cross-source.cypher").read_text())
    if len(trace) != 1 or tuple(trace[0][k] for k in ("source_id", "hpoa_line", "synthetic_yes", "synthetic_total")) != (
            "ORPHA:589", 261501, 13882, 18566):
        raise ValueError(f"Unexpected diplopia trace {trace}")
    checks = query(database, """
        MATCH (s:SourceDisease)-[a:ANNOTATED_WITH]->(p:Phenotype)
        WHERE s.id STARTS WITH 'ORPHA:' AND a.reference=s.id AND a.evidence='TAS'
          AND a.original_hpo_id=p.id AND a.biocuration STARTS WITH 'ORPHA:orphadata['
        RETURN count(a) AS n, count(DISTINCT s) AS records
    """)
    if checks != [{"n": 116630, "records": 4355}]:
        raise ValueError(f"Unexpected annotation coverage {checks}")
    return {"diplopia": trace[0], "orphanet": checks[0]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true", help="Verify the checked-in bundle without source downloads")
    parser.add_argument("--fetch", action="store_true", help="Fetch the Orphadata XML for a rebuild")
    args = parser.parse_args()
    OUTPUT.mkdir(exist_ok=True)
    if not args.verify and args.fetch:
        download(ORPHA_URL, ORPHA)
    with tempfile.TemporaryDirectory() as temporary:
        folder = Path(temporary)
        isolated = folder / "isolated"
        isolated.mkdir()
        db = isolated / "medgraph.rl"
        manifest_path = OUTPUT / "manifest.json"
        if args.verify:
            shutil.copyfile(OUTPUT / db.name, db)
            manifest = json.loads(manifest_path.read_text())
            if verify(db, manifest) != manifest["verification"]:
                raise ValueError("Starter verification differs")
        else:
            manifest = build(folder, folder / db.name)
            shutil.copyfile(folder / db.name, db)
            manifest["verification"] = verify(db, manifest)
            with tempfile.TemporaryDirectory(dir=OUTPUT) as stage:
                incoming = Path(stage) / db.name
                shutil.copyfile(db, incoming)
                staged_manifest = Path(stage) / manifest_path.name
                write_json(staged_manifest, manifest)
                incoming.replace(OUTPUT / db.name)
                staged_manifest.replace(manifest_path)
        print(json.dumps({"counts": manifest["counts"], "bytes": db.stat().st_size,
                          "verification": manifest["verification"]}, indent=2))


if __name__ == "__main__":
    main()
