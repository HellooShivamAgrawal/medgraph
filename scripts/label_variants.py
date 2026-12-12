"""Stage two separate product examples from the pinned openFDA bulk release.

Select the latest oral OTC acetaminophen tablet with single-ingredient Drug
Facts and the latest oral prescription isotretinoin product with explicit
with-food directions and a brand distinct from the primary example.
"""

import argparse
from concurrent.futures import ProcessPoolExecutor
import hashlib
import json
from pathlib import Path
import re

from build_graph import DERIVED, query
from clinical_links import MANIFEST, SECTION_FIELDS, archive_path, record_lines, stage_bundle, verified_labels
from fetch_sources import digest
from rxnorm_overlay import name_key

OTC_FIELDS = (
    "active_ingredient", "purpose", "uses", "indications_and_usage", "directions",
    "dosage_and_administration", "warnings", "do_not_use", "ask_doctor",
    "ask_doctor_or_pharmacist", "stop_use", "when_using", "pregnancy_or_breast_feeding",
    "keep_out_of_reach_of_children", "overdosage", "other_safety_information", "storage_and_handling",
)
OTC_TYPE = "HUMAN OTC DRUG"
RX_TYPE = "HUMAN PRESCRIPTION DRUG"
EXAMPLES = {"acetaminophen": ("RXNORM:161", OTC_TYPE), "isotretinoin": ("RXNORM:6064", RX_TYPE)}
INDEX = DERIVED / "label-variants.json"
INDEX_SHA256 = "6dfeef20b8364e9fd6e3f900c04a6f0f5f5a5275c5f7e2e593328d86105de7f6"
GENERIC = re.compile(rb'"generic_name":\s*\[\s*"(acetaminophen|isotretinoin)"\s*\]', re.I)
TABLET = re.compile(r"\b(?:in each|per|each) (?:film-coated |coated )?tablet\b", re.I)
TAKE_WITH_FOOD = re.compile(
    r"\b(?:(?:must|should) (?:be )?(?:taken|take|administered)|give|administer|take) "
    r"(?:isotretinoin )?with (?:food|meals?|(?:a|each) meal)\b", re.I,
)
WITHOUT_FOOD = re.compile(r"\b(?:with or without|without regard to) (?:food|meals?)\b", re.I)


def texts(raw, field):
    values = raw.get(field, [])
    if not isinstance(values, list) or any(not isinstance(value, str) for value in values):
        raise ValueError(f"Unexpected openFDA field {field} for {raw.get('set_id')}")
    return values if any(value.strip() for value in values) else []


def product_candidate(raw, archive, position, primary):
    meta = raw.get("openfda", {})
    generics = meta.get("generic_name", [])
    if len(generics) != 1:
        return None
    name = name_key(generics[0])
    if name not in EXAMPLES:
        return None
    rx, product_type = EXAMPLES[name]
    if meta.get("route") != ["ORAL"] or meta.get("product_type") != [product_type]:
        return None
    if {name_key(value) for value in meta.get("substance_name", [])} != {name}:
        return None
    if not raw.get("set_id") or not re.fullmatch(r"\d{8}", raw.get("effective_time", "")) or not raw.get("version"):
        return None
    brand = " ".join(meta.get("brand_name", []))
    manufacturer = " ".join(meta.get("manufacturer_name", []))
    if not brand or not manufacturer or raw["set_id"] == primary[rx]["id"]:
        return None
    if product_type == OTC_TYPE:
        active_ingredient = " ".join(texts(raw, "active_ingredient"))
        if not TABLET.search(active_ingredient) or not all(texts(raw, field) for field in (
            "purpose", "warnings", "do_not_use", "indications_and_usage", "dosage_and_administration",
        )):
            return None
        fields = (*OTC_FIELDS, *(field + "_table" for field in OTC_FIELDS))
    else:
        dosage = " ".join(texts(raw, "dosage_and_administration"))
        if name_key(brand) == name_key(primary[rx]["brand_name"]) or not TAKE_WITH_FOOD.search(dosage) or WITHOUT_FOOD.search(dosage):
            return None
        fields = SECTION_FIELDS
    return {
        "id": raw["set_id"], "version": raw["version"], "date": raw["effective_time"], "part": archive,
        "record": position, "rx": rx, "generic": generics[0], "brand_name": brand,
        "manufacturer_name": manufacturer, "route": "ORAL", "product_type": product_type,
        "sections": [{"field": field, "values": values}
                     for field in fields if (values := texts(raw, field))],
    }


def select_partition(args):
    part, primary = args
    path = archive_path(part)
    if digest(path) != part["sha256"]:
        raise ValueError(f"Label release changed: {path.name}")
    choices = {}
    count = 0
    for count, record in record_lines(path, include=GENERIC.search):
        if record is None:
            continue
        variant = product_candidate(record, path.name, count, primary)
        if variant:
            choose(choices, variant)
    if count != int(part["records"]):
        raise ValueError(f"{path.name}: scanned {count} records, expected {part['records']}")
    return choices


def choose(choices, variant):
    rx = variant["rx"]
    old = choices.get(rx)
    if not old or (variant["date"], variant["id"]) > (old["date"], old["id"]):
        choices[rx] = variant


def select_variants(release):
    primary = {item["rx"]: item for item in verified_labels(release) if item["rx"] in {rx for rx, _ in EXAMPLES.values()}}
    choices = {}
    with ProcessPoolExecutor(max_workers=3) as pool:
        for selected in pool.map(select_partition, [(part, primary) for part in release["partitions"]]):
            for variant in selected.values():
                choose(choices, variant)
    if choices.keys() != primary.keys():
        raise ValueError(f"No supported product example for {sorted(primary.keys() - choices.keys())}")
    return [choices[rx] for rx in sorted(choices)]


def variant_index(release, path):
    if path.is_file() and digest(path) == INDEX_SHA256:
        return json.loads(path.read_text(encoding="utf-8"))
    variants = select_variants(release)
    data = json.dumps(variants, sort_keys=True, ensure_ascii=False).encode()
    checksum = hashlib.sha256(data).hexdigest()
    if checksum != INDEX_SHA256:
        raise ValueError("Product variants differ from the audited index")
    path.write_bytes(data)
    return variants


def import_variants(database, payload, apply, variants):
    if query(database, "MATCH (l:USLabelVariant) RETURN count(l) AS count")[0]["count"]:
        raise ValueError("Product variants are already present in this bundle")
    metadata = [{key: value for key, value in variant.items() if key != "sections"} for variant in variants]
    apply(database, payload, metadata, """
        MATCH (s:SourceRelease {id:'openfda-labels'})
        UNWIND $rows AS row
        MATCH (i:RxNormIngredient {id:row.rx})-[:LABEL_NAME_MATCH]->(:USPrescriptionLabel)
        WHERE toLower(i.name) = toLower(row.generic)
        WITH DISTINCT i, s, row
        CREATE (l:USLabelVariant) SET l = row
        CREATE (i)-[:LABEL_VARIANT_MATCH {method:'Exact generic and active substance for reviewed oral product'}]->(l)
        CREATE (l)-[:DEFINED_IN]->(s)
    """)
    apply(database, payload, variants, """
        UNWIND $rows AS row
        MATCH (l:USLabelVariant {id:row.id, version:row.version, date:row.date, part:row.part,
                               record:row.record, rx:row.rx})
        UNWIND row.sections AS section
        CREATE (l)-[:HAS_VARIANT_SECTION]->(:USLabelVariantSection {field:section.field, values:section.values})
    """)
    stored = query(database, """
        MATCH (i:RxNormIngredient)-[:LABEL_VARIANT_MATCH]->(l:USLabelVariant)
              -[:DEFINED_IN]->(:SourceRelease {id:'openfda-labels'})
        MATCH (l)-[:HAS_VARIANT_SECTION]->(p:USLabelVariantSection)
        WHERE i.id = l.rx
        RETURN properties(l) AS label, collect({field:p.field, values:p.values}) AS sections
    """)
    by_field = lambda rows: sorted(rows, key=lambda row: row["field"])
    expected = {row["id"]: by_field(row["sections"]) for row in variants}
    if sorted([row["label"] for row in stored], key=lambda row: row["id"]) != sorted(metadata, key=lambda row: row["id"]):
        raise ValueError("Graph product metadata does not match the openFDA archive")
    if {row["label"]["id"]: by_field(row["sections"]) for row in stored} != expected:
        raise ValueError("Graph product sections do not reproduce the complete openFDA text")
    return {"labels": len(variants), "section_count": sum(len(row["sections"]) for row in variants),
            "products": metadata}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--index", type=Path, default=INDEX, help="Prepared local index of the selected product examples")
    parser.add_argument("--expand", type=Path, metavar="BASE_BUNDLE", help="Stage variants in a separate bundle")
    parser.add_argument("--output", type=Path, default=DERIVED / "variants.rl")
    args = parser.parse_args()
    release = json.loads(MANIFEST.read_text(encoding="utf-8"))
    variants = variant_index(release, args.index)
    checksum = digest(args.index)
    print(f"Verified {len(variants)} variants SHA-256 {checksum}", flush=True)
    for variant in variants:
        print({key: value for key, value in variant.items() if key != "sections"}, flush=True)
    if args.expand:
        def overlay(working, payload, apply):
            return {**import_variants(working, payload, apply, variants), "variants_sha256": checksum}

        counts = (("nodes", "USLabelVariant", "labels"), ("nodes", "USLabelVariantSection", "section_count"),
                  ("relationships", "LABEL_VARIANT_MATCH", "labels"),
                  ("relationships", "HAS_VARIANT_SECTION", "section_count"),
                  ("relationships", "DEFINED_IN", "labels"))
        result = stage_bundle(args.expand, args.output, overlay, "label_variants", counts)
        print(f"Staged {result['labels']} product variants and {result['section_count']} verified sections in {args.output}", flush=True)
