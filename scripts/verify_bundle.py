"""Check a portable MedGraph bundle and its optional per-bundle manifest."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

from fetch_sources import ROOT, digest

RELATE = ROOT / ".tools/relate"
TRACE = (ROOT / "queries/cross-source.cypher").read_text(encoding="utf-8")
SOURCES = (ROOT / "queries/sources.cypher").read_text(encoding="utf-8")
EXPECTED_TRACE = {
    ("OMIM:254200", 50514, "OMIM:254200"),
    ("ORPHA:589", 261501, "ORPHA:589"),
}
ABSENT_LINK = """
MATCH (d:Disease {id: 'MONDO:0009688'}), (p:Phenotype {id: 'HP:0000952'})
OPTIONAL MATCH (d)-[:EXACT_MATCH]->(:SourceDisease)-[a:ANNOTATED_WITH]->(p)
WHERE a.qualifier IS NULL AND a.aspect = 'P'
RETURN count(DISTINCT d) AS diseases, count(DISTINCT p) AS phenotypes, count(a) AS links
"""
SOURCE_NOTICES = {
    "mondo.obo": {
        "release": "2026-12-01", "attribution": "Monarch Initiative, Mondo Disease Ontology",
        "license": "CC BY 4.0", "terms_url": "https://mondo.monarchinitiative.org/#license",
    },
    "hp.obo": {
        "release": "2026-09-01", "attribution": "Human Phenotype Ontology Consortium and Monarch Initiative",
        "license": "HPO terms", "terms_url": "https://hpo.jax.org/app/license",
    },
    "phenotype.hpoa": {
        "release": "2026-09-02", "attribution": "Human Phenotype Ontology project and original sources on each row",
        "license": "HPO terms with source-specific restrictions",
        "terms_url": "https://github.com/obophenotype/human-phenotype-ontology/blob/master/docs/annotations/phenotype_hpoa.md",
        "reuse": "HPO directs software products reusing IEA annotations extracted from OMIM to contact OMIM.",
    },
    "ddxplus": {
        "release": "English dataset, mirror revision 2ad986acc1ec62fb4a94171acc43f4fdd5bfde53",
        "attribution": "Tchango, Goel, Wen, Martel and Ghosn, DDXPlus (NeurIPS 2022)",
        "license": "CC BY (upstream dataset)",
        "terms_url": "https://mila-iqia.github.io/ddxplus/",
        "reuse": "The pinned mirror supplies the import files. Review its access terms separately.",
    },
    "icd10cm-code-descriptions-2027.zip": {
        "release": "FY2027", "attribution": "CDC National Center for Health Statistics",
        "license": "See publisher terms", "terms_url": "https://www.cdc.gov/nchs/icd/icd-10-cm/",
    },
    "orphadata-en-product1.tar.gz": {
        "release": "2026-06-23 (alignment snapshot)",
        "attribution": "Orphadata Science / Orphanet", "license": "CC BY 4.0",
        "terms_url": "https://sciences.orphadata.com/",
    },
}


def run_relate(binary, database, *args, check=True):
    result = subprocess.run(
        [str(binary), args[0], "-d", database.name, "--json", *args[1:]],
        env={**os.environ, "RELATE_TELEMETRY": "off"},
        cwd=database.parent, text=True, capture_output=True,
    )
    if check and result.returncode:
        raise RuntimeError(f"Relate {args[0]} failed for {database.name}: {result.stderr.strip() or result.stdout.strip()}")
    return result


def run_query(binary, database, cypher, check=True):
    result = run_relate(binary, database, "query", "--read-only", "--mode", "json",
                        "--max-rows", "0", "--timeout", "60", cypher, check=check)
    return json.loads(result.stdout) if check else result


def inspect_copy(database, binary):
    with tempfile.TemporaryDirectory() as temporary:
        copy = Path(temporary) / database.name
        shutil.copyfile(database, copy)
        info = json.loads(run_relate(binary, copy, "info").stdout)
        query = lambda cypher: run_query(binary, copy, cypher)["data"]
        trace = query(TRACE)
        if len(trace) != len(EXPECTED_TRACE) or {
            (row["source_id"], row["hpoa_line"], row["reference"]) for row in trace
        } != EXPECTED_TRACE or any(
            (row["mondo_id"], row["hpo_id"], row["synthetic_yes"], row["synthetic_total"])
            != ("MONDO:0009688", "HP:0000651", 13882, 18566) for row in trace
        ):
            raise ValueError("Standalone DDXPlus–MONDO–HPOA trace did not reproduce the two pinned source rows")

        absent = query(ABSENT_LINK)
        if absent != [{"diseases": 1, "phenotypes": 1, "links": 0}]:
            raise ValueError(f"Standalone missing-evidence check returned unexpected data: {absent}")
        invalid = run_query(binary, copy, "MATCH", check=False)
        error = json.loads(invalid.stdout).get("error", {}) if invalid.stdout else {}
        if not invalid.returncode or error.get("kind") != "syntax":
            raise ValueError(f"Invalid query did not return a Relate syntax error: {invalid.stderr}")

        counts = {
            "nodes": query("MATCH (n) UNWIND labels(n) AS name RETURN name, count(n) AS count ORDER BY name"),
            "relationships": query("MATCH ()-[r]->() RETURN type(r) AS name, count(r) AS count ORDER BY name"),
        }
        live_counts = {kind: {row["name"]: row["count"] for row in rows} for kind, rows in counts.items()}
        if any(sum(live_counts[group].values()) != info[key]
               for group, key in (("nodes", "node_count"), ("relationships", "rel_count"))):
            raise ValueError("Standalone graph counts differ from the Relate checkpoint")
        sources = []
        for row in query(SOURCES):
            source = row.pop("file")
            notice = SOURCE_NOTICES.get("ddxplus" if source.startswith("ddxplus/") else source)
            if notice is None:
                # New research releases carry their own version and attribution inside the bundle.
                metadata = query("MATCH (s:SourceRelease) WHERE s.id = " + json.dumps(source) +
                                 " RETURN s.release AS release, s.attribution AS attribution, "
                                 "s.license AS license, s.terms_url AS terms_url")
                if len(metadata) != 1 or not all(metadata[0].values()):
                    raise ValueError(f"Incomplete source metadata for {source}")
                notice = metadata[0]
            sources.append({"id": source, **row, **notice})
        iea = query("""
            MATCH (:SourceDisease)-[a:ANNOTATED_WITH]->(:Phenotype)
            WHERE a.evidence = 'IEA'
            RETURN count(a) AS count
        """)[0]["count"]
        if iea:
            for source in sources:
                if source["id"] == "phenotype.hpoa":
                    source["iea_annotation_count"] = iea
        for label, fields in (
            ("SiderRelease", "r.archive_url AS download, r.sha256 AS sha256, r.version AS release, r.license AS license, r.publisher AS attribution"),
            ("MedicineSource", "r.url AS url, r.release AS release, r.publisher AS attribution, r.snapshot_sha256 AS curated_snapshot_sha256"),
            ("GuidelineReference", "r.url AS url, r.date AS release, r.publisher AS attribution"),
            ("TopicReference", "r.url AS url, r.publisher AS attribution"),
        ):
            if label not in live_counts["nodes"]:
                continue
            for row in query(f"MATCH (r:{label}) RETURN r.id AS id, {fields} ORDER BY id"):
                row.setdefault("license", "See original publisher terms")
                if label == "SiderRelease":
                    row["terms_url"] = "https://networks.skewed.de/net/sider"
                    row["attribution"] += "; network export by Netzschleuder"
                sources.append(row)
        artifact = {"file": database.name, "sha256": digest(copy), **info}
        return {"artifact": artifact, "counts": live_counts, "sources": sources, "standalone_checks": {
            "cross_source_trace": {"status": "supported", "rows": trace},
            "absent_annotation": {"status": "evidence_unavailable", **absent[0]},
            "invalid_query": {"status": "query_error", "kind": error["kind"]},
        }}


def build_manifest(database, verification, demo_audit=None, binary=RELATE):
    observed = inspect_copy(database, binary.resolve())
    for group, expected in verification["counts"].items():
        actual = observed["counts"][group]
        if demo_audit is None:
            actual = {**dict.fromkeys(expected, 0), **actual}
            matches = actual == expected
        else:
            matches = all(actual.get(name, 0) >= count for name, count in expected.items())
        if not matches:
            raise ValueError(f"Portable {group} do not reconcile with the core build verification")
    if observed["standalone_checks"]["cross_source_trace"]["rows"] != verification["cross_source"]:
        raise ValueError("Portable source rows differ from the core build verification")
    if demo_audit is not None:
        nodes = observed["counts"]["nodes"]
        relationships = observed["counts"]["relationships"]
        snapshot = demo_audit["medicine_snapshot"]
        if (nodes.get("CodingEntry"), nodes.get("PublishedAlignment"), nodes.get("DrugProduct"),
                nodes.get("MedicineAssertion")) != (
                    demo_audit["coding_entries"], demo_audit["orpha_alignments"],
                    snapshot["products"], snapshot["assertions"]):
            raise ValueError("Portable coding or medicine counts differ from the demo build verification")
        sider = demo_audit["sider"]
        for dataset, relation in (("side_effects", "LABEL_REACTION_MENTION"),
                                  ("indications", "LABEL_INDICATION_MENTION")):
            if relationships.get(relation, 0) != sider.get(dataset, {}).get("mentions", 0):
                raise ValueError(f"Portable SIDER {dataset} counts differ from the demo build verification")
    manifest = {
        "manifest_version": 1,
        "edition": "demo" if demo_audit is not None else "core",
        "profile": "local-research",
        **observed,
        "verification": {"core_import": verification},
        "dependencies": {
            "standalone_queries": ["Relate CLI v1.6.0"],
            "rebuild": ["Python 3.9+", "pinned source files listed under sources"],
            "benchmark": ["scripts/reason.py", "requirements.txt", "original DDXPlus test CSV"],
            "training_overlap_checks": ["original DDXPlus training and test CSVs"],
        },
    }
    if demo_audit is not None:
        manifest["verification"]["demo_overlay"] = demo_audit
        manifest["dependencies"]["rebuild"] += ["demo/guidelines.json", "demo/topics.json", "data/curated/medicine-v1.json"]
        if demo_audit.get("pack_catalog"):
            manifest["dependencies"]["rebuild"].append("data/curated/packs/")
        manifest["dependencies"]["web_explorer"] = ["Node.js 20+", "demo application"]
        manifest["dependencies"]["replay"] = ["Node.js 20+", "demo application", "practice-cases.json"]
        manifest["dependencies"]["optional_case_model"] = ["local llama.cpp server", "configured model checkpoint"]
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path, help="path to a portable .rl bundle")
    parser.add_argument("--relate", type=Path, default=RELATE, help="path to the Relate CLI")
    parser.add_argument("--backfill-manifest", action="store_true", help="use adjacent build reports to create the manifest")
    args = parser.parse_args()
    database = args.database.resolve()
    binary = args.relate.resolve()
    if not database.is_file():
        parser.error(f"Bundle file does not exist: {database}")
    if not binary.is_file():
        parser.error(f"Relate binary does not exist: {binary}")
    manifest_path = database.with_suffix(".manifest.json")
    if args.backfill_manifest:
        verification = json.loads((database.parent / "verification.json").read_text(encoding="utf-8"))
        demo_audit = None
        if database.name == "medicine-demo.rl":
            demo_audit = json.loads((database.parent / "demo-source-audit.json").read_text(encoding="utf-8"))
        manifest = build_manifest(database, verification, demo_audit, binary)
        with tempfile.TemporaryDirectory(dir=manifest_path.parent) as temporary:
            draft = Path(temporary) / manifest_path.name
            draft.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
            draft.replace(manifest_path)
        print(manifest_path)
        return
    observed = inspect_copy(database, binary)
    if manifest_path.is_file():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if any(manifest[key] != value for key, value in observed.items()):
            parser.exit(1, f"Bundle does not match {manifest_path}\n")
        observed["manifest"] = "verified"
    print(json.dumps(observed, indent=2))


if __name__ == "__main__":
    main()
