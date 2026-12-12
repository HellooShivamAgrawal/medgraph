"""Attach source-scoped epidemiology and searchable US label evidence to the graph."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import subprocess
import tempfile
import xml.etree.ElementTree as ET
import zipfile

from build_graph import DERIVED, RAW, RELATE, query, write_json
from fetch_sources import ROOT, digest, download
from rxnorm_overlay import CACHE as RX_SOURCE, ingredient_rows, name_key

FDA = RAW / "openfda"
MANIFEST = ROOT / "data/curated/label-release.json"
INDEX = FDA / "selected-labels.json"
SECTION_INDEX = FDA / "selected-label-sections.json"
ORPHA = RAW / "demo/en_product9_prev.xml"
ORPHA_URL = "https://www.orphadata.com/data/xml/en_product9_prev.xml"
ORPHA_SHA = "6b492b3cc61e5a0327de12f59386a07a071760a938d0bbd8f525bc4a5f71b7f0"
LABEL_FIELDS = (
    "indications_and_usage", "boxed_warning", "contraindications",
    "dosage_and_administration", "dosage_forms_and_strengths", "adverse_reactions",
    "warnings_and_cautions", "warnings", "drug_interactions",
    "pediatric_use", "pregnancy", "use_in_specific_populations",
    "mechanism_of_action", "monitoring", "laboratory_tests",
)
SECTION_FIELDS = (*LABEL_FIELDS, *(field + "_table" for field in LABEL_FIELDS))
LABEL_IDENTITY = ("id", "version", "date", "part", "record", "rx")


def record_lines(path, positions=None, include=None):
    # Each top-level record in the pretty-printed bulk release starts in column 5.
    # Reject a changed wire format at the per-archive record-count check.
    with zipfile.ZipFile(path) as archive, archive.open(path.stem) as source:
        position = 0
        inside = False
        lines = None
        for line in source:
            if line == b"    {\n":
                position += 1
                inside = True
                if positions is None or position in positions:
                    lines = [line]
            elif inside and line.rstrip() in (b"    },", b"    }"):
                record = b"".join(lines) + b"}" if lines is not None else None
                yield position, json.loads(record) if record is not None and (include is None or include(record)) else None
                inside = False
                lines = None
            elif lines is not None:
                lines.append(line)


def stream_records(path):
    for _, record in record_lines(path):
        yield record


def archive_path(part):
    return FDA / part["file"].split("/")[-1]


def verified_labels(release):
    if digest(INDEX) != release["index_sha256"]:
        raise ValueError("Selected openFDA labels differ from the pinned index")
    return json.loads(INDEX.read_text(encoding="utf-8"))


def collect_sections(args):
    part, selected = args
    path = archive_path(part)
    if digest(path) != part["sha256"]:
        raise ValueError(f"Label release changed: {path.name}")
    sections = []
    visited = set()
    count = 0
    for count, raw in record_lines(path, selected):
        if raw is None:
            continue
        indexed = selected[count]
        meta = raw["openfda"]
        expected = (indexed["id"], indexed["version"], indexed["date"], [indexed["generic"]],
                    indexed["brand_name"], indexed["manufacturer_name"], indexed["route"])
        observed = (raw["set_id"], raw.get("version", ""), raw["effective_time"], meta["generic_name"],
                    *(" ".join(meta.get(key, [])) for key in ("brand_name", "manufacturer_name", "route")))
        if observed != expected:
            raise ValueError(f"{path.name} record {count} does not match its indexed label")
        identity = {key: indexed[key] for key in LABEL_IDENTITY}
        visited.add(count)
        for field in SECTION_FIELDS:
            values = raw.get(field, [])
            if not isinstance(values, list) or any(not isinstance(value, str) for value in values):
                raise ValueError(f"Unexpected field in {path.name} record {count}: {field}")
            if "\n".join(values).strip():
                sections.append({**identity, "field": field, "values": values})
    if count != int(part["records"]) or visited != set(selected):
        raise ValueError(f"{path.name}: indexed records did not reconcile with {part['records']} release records")
    return sections


def prepare_sections(release, labels):
    by_part = defaultdict(dict)
    for label in labels:
        selected = by_part[label["part"]]
        if label["record"] in selected:
            raise ValueError(f"Repeated record in label index: {label['part']} record {label['record']}")
        selected[label["record"]] = label
    if set(by_part) - {archive_path(part).name for part in release["partitions"]}:
        raise ValueError("Label index refers to an unknown archive")
    jobs = [(part, by_part[archive_path(part).name]) for part in release["partitions"]]
    sections = []
    with ProcessPoolExecutor(max_workers=3) as pool:
        for rows in pool.map(collect_sections, jobs):
            sections.extend(rows)
    sections.sort(key=lambda row: (row["rx"], row["id"], SECTION_FIELDS.index(row["field"])))
    with tempfile.TemporaryDirectory(dir=FDA) as stage:
        tmp = Path(stage) / SECTION_INDEX.name
        tmp.write_text(json.dumps(sections, sort_keys=True, ensure_ascii=False), encoding="utf-8")
        checksum = digest(tmp)
        if release.get("sections_sha256") and checksum != release["sections_sha256"]:
            raise ValueError("Expanded openFDA label texts differ from the audited release")
        tmp.replace(SECTION_INDEX)
    print(f"Verified {len(sections)} openFDA label sections SHA-256 {checksum}", flush=True)
    return sections


def section_records(release, labels):
    if SECTION_INDEX.exists() and release.get("sections_sha256") == digest(SECTION_INDEX):
        return json.loads(SECTION_INDEX.read_text(encoding="utf-8"))
    return prepare_sections(release, labels)


def import_label_sections(database, payload, apply, release, labels):
    sections = section_records(release, labels)
    if {row["id"] for row in sections} != {label["id"] for label in labels}:
        raise ValueError("A selected product has no matched openFDA sections")
    if query(database, "MATCH (s:USLabelSection) RETURN count(s) AS count")[0]["count"]:
        raise ValueError("Label sections are already present in this bundle")
    by_label = defaultdict(list)
    for row in sections:
        by_label[row["id"]].append({"field": row["field"], "values": row["values"]})
    products = [{**{key: label[key] for key in LABEL_IDENTITY}, "sections": by_label[label["id"]]} for label in labels]
    for offset in range(0, len(products), 200):
        apply(database, payload, products[offset:offset + 200], """
            UNWIND $rows AS row
            MATCH (i:RxNormIngredient {id:row.rx})-[:LABEL_NAME_MATCH]->
                  (l:USPrescriptionLabel {id:row.id, version:row.version, date:row.date,
                                          part:row.part, record:row.record, rx:row.rx})
            UNWIND row.sections AS section
            CREATE (l)-[:HAS_LABEL_SECTION]->(:USLabelSection {field:section.field, values:section.values})
        """)
    columns = ", ".join(f"l.{key} AS {key}" for key in LABEL_IDENTITY)
    observed = query(database, f"""
        MATCH (i:RxNormIngredient)-[:LABEL_NAME_MATCH]->(l:USPrescriptionLabel)
              -[:HAS_LABEL_SECTION]->(s:USLabelSection)
        WHERE i.id = l.rx
        RETURN {columns}, s.field AS field, s.values AS values
    """)
    fields = (*LABEL_IDENTITY, "field")
    key = lambda row: tuple(row[field] for field in fields)
    if len(observed) != len(sections) or sorted(observed, key=key) != sorted(sections, key=key):
        raise ValueError("Stored openFDA sections do not reproduce the source text and version")
    checksum = digest(SECTION_INDEX)
    source = {"sha256": digest(MANIFEST), "sections_sha256": checksum}
    apply(database, payload, [source], """
        UNWIND $rows AS row
        MATCH (s:SourceRelease {id:'openfda-labels'})
        SET s.sha256 = row.sha256, s.sections_sha256 = row.sections_sha256
    """)
    return {"labels": len(labels), "sections": dict(sorted(Counter(row["field"] for row in sections).items())),
            "section_count": len(sections), "sections_sha256": checksum}


def select_partition(args):
    part, names = args
    path = FDA / part["file"].split("/")[-1]
    selected = {}
    count = 0
    for count, row in enumerate(stream_records(path), 1):
        meta = row.get("openfda", {})
        if "HUMAN PRESCRIPTION DRUG" not in meta.get("product_type", []):
            continue
        generic = meta.get("generic_name", [])
        if len(generic) != 1 or not row.get("indications_and_usage") or not row.get("set_id"):
            continue
        rx = names.get(name_key(generic[0]))
        if not rx:
            continue
        fields = {key: " ".join(meta.get(key, [])) for key in ("brand_name","manufacturer_name","route")}
        fields.update({key: "\n".join(row.get(key, [])) for key in LABEL_FIELDS[:3]})
        fields.update({"id": row["set_id"], "date": row["effective_time"], "generic": generic[0],
                       "version": row.get("version", ""), "rx": rx, "part": path.name, "record": count})
        old = selected.get(rx)
        if not old or (fields["date"], fields["id"]) > (old["date"], old["id"]):
            selected[rx] = fields
    if count != int(part["records"]):
        raise ValueError(f"{path.name}: scanned {count} records, expected {part['records']}")
    return selected


def prepare(fetch=False):
    release = json.loads(MANIFEST.read_text())
    if fetch:
        download(ORPHA_URL, ORPHA)
    for part in release["partitions"]:
        path = FDA / part["file"].split("/")[-1]
        if fetch:
            download(part["file"], path)
        if digest(path) != part["sha256"]:
            raise ValueError(f"Label release changed: {path.name}")
    by_name = defaultdict(list)
    for row in ingredient_rows(RX_SOURCE):
        by_name[name_key(row["name"])].append(row["id"])
    names = {name: ids[0] for name, ids in by_name.items() if len(ids) == 1}
    selected = {}
    with ProcessPoolExecutor(max_workers=3) as pool:
        for rows in pool.map(select_partition, [(p, names) for p in release["partitions"]]):
            for rx, item in rows.items():
                old = selected.get(rx)
                if not old or (item["date"],item["id"]) > (old["date"],old["id"]):
                    selected[rx] = item
    with tempfile.TemporaryDirectory(dir=FDA) as stage:
        tmp = Path(stage) / INDEX.name
        tmp.write_text(json.dumps([selected[k] for k in sorted(selected)], sort_keys=True, ensure_ascii=False))
        if release.get("index_sha256") and digest(tmp) != release["index_sha256"]:
            raise ValueError("Extracted label texts differ from the audited release")
        tmp.replace(INDEX)
    print(len(selected), digest(INDEX))


def import_clinical_links(db, payload, apply):
    release = json.loads(MANIFEST.read_text())
    if not INDEX.exists():
        prepare()
    if digest(ORPHA) != ORPHA_SHA:
        raise ValueError("Run scripts/clinical_links.py --fetch using the pinned sources")
    labels = verified_labels(release)
    records = ET.parse(ORPHA).getroot()
    sources = [
        {"id":"openfda-labels", "url":"https://open.fda.gov/apis/drug/label/download/",
         "release":release["export_date"], "license":"See FDA terms", "terms_url":"https://open.fda.gov/terms/",
         "attribution":"US FDA · structured product labeling", "sha256":digest(MANIFEST),
         "digest_scope":"Release manifest with SHA-256 per archive", "bytes":sum(p["bytes"] for p in release["partitions"])},
        {"id":ORPHA.name,"url":ORPHA_URL,"release":records.get("date")[:10],"license":"CC BY 4.0",
         "terms_url":"https://sciences.orphadata.com/epidemiology/","attribution":"Orphanet · Orphadata",
         "sha256":ORPHA_SHA,"bytes":ORPHA.stat().st_size}]
    apply(db,payload,sources,"UNWIND $rows AS row CREATE (s:SourceRelease) SET s=row")
    for i in range(0,len(labels),500):
        apply(db,payload,labels[i:i+500],"""
            MATCH (s:SourceRelease {id:'openfda-labels'})
            UNWIND $rows AS row MATCH (r:RxNormIngredient {id:row.rx})
            CREATE (l:USPrescriptionLabel) SET l=row
            CREATE (l)-[:DEFINED_IN]->(s)
            CREATE (r)-[:LABEL_NAME_MATCH {method:'Unique normalized generic name'}]->(l)
        """)
    section_audit = import_label_sections(db, payload, apply, release, labels)
    linked = {r["id"] for r in query(db,"MATCH (:Disease)-[:EXACT_MATCH]->(s:SourceDisease) RETURN DISTINCT s.id AS id")}
    estimates = []
    for disorder in records.findall("DisorderList/Disorder"):
        code = "ORPHA:" + disorder.findtext("OrphaCode")
        if code not in linked:
            continue
        for entry in disorder.findall("PrevalenceList/Prevalence"):
            if entry.findtext("PrevalenceValidationStatus/Name") != "Validated":
                continue
            band = entry.findtext("PrevalenceClass/Name")
            if not band or band.lower() == "unknown":
                continue
            estimates.append(dict(id=entry.get("id"),code=code,kind=entry.findtext("PrevalenceType/Name"),
                                  band=band,location=entry.findtext("PrevalenceGeographic/Name"),
                                  reference=entry.findtext("Source")))
    for i in range(0,len(estimates),3000):
        apply(db,payload,estimates[i:i+3000],"""
            MATCH (s:SourceRelease {id:'en_product9_prev.xml'})
            UNWIND $rows AS row MATCH (o:SourceDisease {id:row.code})
            CREATE (p:PopulationEstimate) SET p=row
            CREATE (o)-[:HAS_ESTIMATE]->(p) CREATE (p)-[:DEFINED_IN]->(s)
        """)
    for pattern, rows in [("(:RxNormIngredient)-[:LABEL_NAME_MATCH]->(:USPrescriptionLabel)",labels),
                          ("(:SourceDisease)-[:HAS_ESTIMATE]->(:PopulationEstimate)",estimates)]:
        actual = query(db,f"MATCH {pattern}-[:DEFINED_IN]->(:SourceRelease) RETURN count(*) AS n")[0]["n"]
        if actual != len(rows) or not actual:
            raise ValueError(f"Could not reconcile {pattern}")
    return {"scanned_labels": release["total_records"],"labels":len(labels),"estimates":len(estimates),
            "orpha_records":len({e["code"] for e in estimates}), "label_sections": section_audit}


def stage_bundle(source, output, overlay, audit_key, count_fields=()):
    from build_demo import apply
    from verify_bundle import build_manifest

    source = source.resolve()
    output = output.resolve()
    output_manifest = output.with_suffix(".manifest.json")
    if source == output or output.exists() or output_manifest.exists() or output.suffix != ".rl":
        raise ValueError("Choose a new .rl path for the expanded bundle")
    original_manifest = json.loads(source.with_suffix(".manifest.json").read_text(encoding="utf-8"))
    if digest(source) != original_manifest["artifact"]["sha256"]:
        raise ValueError("The base bundle does not match its manifest")
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        stage = Path(temp)
        working = stage / "working"
        subprocess.run([str(RELATE), "clone", str(source), str(working)], check=True)
        audit = overlay(working, stage / "parameters.json", apply)
        portable = stage / output.name
        subprocess.run([str(RELATE), "clone", str(working), str(portable)], check=True)
        verification = original_manifest["verification"]
        core = verification["core_import"]
        demo = verification.get("demo_overlay")
        if demo is None:
            for group, label, field in count_fields:
                counts = core["counts"][group]
                counts[label] = counts.get(label, 0) + audit[field]
        manifest = build_manifest(portable, core, demo)
        manifest["verification"] = {**verification, **manifest["verification"], audit_key: audit}
        latest = stage / output_manifest.name
        write_json(latest, manifest)
        portable.replace(output)
        latest.replace(output_manifest)
    return audit


def expand_bundle(source, output, release, labels):
    def overlay(working, payload, apply):
        return import_label_sections(working, payload, apply, release, labels)

    counts = (("nodes", "USLabelSection", "section_count"),
              ("relationships", "HAS_LABEL_SECTION", "section_count"))
    audit = stage_bundle(source, output, overlay, "label_sections", counts)
    print(f"Expanded {audit['labels']} label records with {audit['section_count']} verified sections in {output}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch",action="store_true")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--sections-only", action="store_true", help="Extract full sections for the pinned label index")
    mode.add_argument("--expand", type=Path, metavar="BASE_BUNDLE", help="Stage expanded sections in a separate bundle")
    parser.add_argument("--output", type=Path, default=DERIVED / "expanded.rl", help="Target bundle for --expand")
    args = parser.parse_args()
    if not (args.sections_only or args.expand) or args.fetch:
        prepare(args.fetch)
    release = json.loads(MANIFEST.read_text(encoding="utf-8"))
    labels = verified_labels(release)
    if args.expand:
        expand_bundle(args.expand, args.output, release, labels)
    else:
        section_records(release, labels)
