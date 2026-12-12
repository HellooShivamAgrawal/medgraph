"""Build and audit an identifier-only Wikidata overlay from four pinned WDQS results."""
import argparse
from collections import Counter, defaultdict
import csv
import gzip
import io
import json
from pathlib import Path
import re
import tempfile

from build_graph import RAW, query
from fetch_sources import ROOT, digest

CURATED = ROOT / "data/curated"
SNAPSHOT = CURATED / "wikidata-ids.tsv.gz"
METADATA = CURATED / "wikidata-ids.json"
ENDPOINT = "https://query.wikidata.org/sparql"
DATE = "2026-12-12"
RELEASE = "wikidata-" + DATE
# Express local identifiers in Wikidata's syntax. Do not clean, fuzzy-match or
# repair source values. The complete property result determines uniqueness.
PROPERTIES = {
    "P5270": ("Disease", lambda key: key.replace("MONDO:", "MONDO_", 1)),
    "P3841": ("Phenotype", lambda key: key),
    "P3345": ("RxNormIngredient", lambda key: key.removeprefix("RXNORM:")),
    "P715": ("PrimeDrug", lambda key: key.removeprefix("DRUGBANK:")),
}
HEADER = ["property", "value", "item"]


def compile_snapshot():
    """Preserve the source literals, including values with no local counterpart."""
    rows, inputs = [], {}
    for prop in PROPERTIES:
        path = RAW / "wikidata" / (prop + ".json")
        results = json.loads(path.read_text(encoding="utf-8"))
        records = results["results"]["bindings"]
        if results["head"]["vars"] != ["item", "id"] or not records:
            raise ValueError(f"Unexpected WDQS result for {prop}")
        for binding in records:
            item, value = binding["item"], binding["id"]
            qid = re.fullmatch(r"http://www.wikidata.org/entity/(Q[1-9][0-9]*)", item["value"])
            if item["type"] != "uri" or not qid or value["type"] != "literal":
                raise ValueError(f"Unexpected {prop} binding: {binding}")
            rows.append((prop, value["value"], qid[1]))
        inputs[prop] = {"query": f"SELECT ?item ?id WHERE {{ ?item wdt:{prop} ?id . }}",
                        "file": path.name, "sha256": digest(path), "rows": len(records)}
    with tempfile.TemporaryDirectory(dir=CURATED) as temp:
        packed = Path(temp) / SNAPSHOT.name
        with packed.open("wb") as stream, gzip.GzipFile(filename="", fileobj=stream, mode="wb", mtime=0) as zipped:
            with io.TextIOWrapper(zipped, encoding="utf-8", newline="") as text:
                writer = csv.writer(text, delimiter="\t", lineterminator="\n")
                writer.writerow(HEADER)
                writer.writerows(sorted(rows))
        source = {"id": RELEASE, "url": ENDPOINT, "release": DATE,
                  "attribution": "Wikidata contributors", "license": "CC0-1.0",
                  "terms_url": "https://www.wikidata.org/wiki/Wikidata:Licensing",
                  "file": SNAPSHOT.name, "sha256": digest(packed), "bytes": packed.stat().st_size}
        metadata = {"source": source, "retrieval_timezone": "Asia/Kolkata", "inputs": inputs}
        if METADATA.exists() and json.loads(METADATA.read_text(encoding="utf-8")) != metadata:
            raise ValueError("Input or compressed bytes differ from this release. Review before replacing the pinned snapshot.")
        packed.replace(SNAPSHOT)
        METADATA.write_text(json.dumps(metadata, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def read_snapshot():
    meta = json.loads(METADATA.read_text(encoding="utf-8"))
    source = meta["source"]
    if source["id"] != RELEASE or digest(SNAPSHOT) != source["sha256"] or SNAPSHOT.stat().st_size != source["bytes"]:
        raise ValueError("Wikidata snapshot checksum or size mismatch")
    records = defaultdict(list)
    with gzip.open(SNAPSHOT, "rt", encoding="utf-8", newline="") as stream:
        reader = csv.reader(stream, delimiter="\t")
        if next(reader) != HEADER:
            raise ValueError("Unexpected Wikidata snapshot schema")
        for prop, value, item in reader:
            records[prop].append((value, item))
    if set(records) != set(PROPERTIES) or any(len(records[p]) != meta["inputs"][p]["rows"] for p in PROPERTIES):
        raise ValueError("Wikidata property counts do not match the pinned release")
    return source, records


def resolve(prop, records, local):
    kind, external = PROPERTIES[prop]
    items, values = defaultdict(set), defaultdict(set)
    for value, item in records:
        items[value].add(item)
        values[item].add(value)
    links = []
    rejected = Counter()
    for key in sorted(local):
        value = external(key)
        possible = items.get(value)
        if not possible:
            rejected["absent"] += 1
        elif len(possible) > 1:
            rejected["multiple_items"] += 1
        else:
            item, = possible
            if len(values[item]) > 1:
                rejected["multiple_values"] += 1
            else:
                links.append({"local": key, "item": item, "property": prop, "value": value})
    audit = {"label": kind, "rows": len(records), "distinct_values": len(items), "local_ids": len(local),
             "nonlocal_values": len(set(items) - {external(key) for key in local}),
             "absent": rejected["absent"], "multiple_items": rejected["multiple_items"],
             "multiple_values": rejected["multiple_values"], "linked": len(links),
             "ambiguous_local_ids": rejected["multiple_items"] + rejected["multiple_values"]}
    return links, audit


def medicine_pairs(existing, links):
    """Compare identifiers only. The graph retains its original name candidates."""
    rx, drugs = ({r["local"]: r["item"] for r in links[p]} for p in ("P3345", "P715"))
    by_item = {q: key for key, q in drugs.items()}
    shared = {(a, by_item[q]) for a, q in rx.items() if q in by_item}
    both = {(a, b) for a, b in existing if a in rx and b in drugs}
    conflicts = [{"rxnorm": a, "drug": b, "rxnorm_item": rx[a], "drug_item": drugs[b]}
                 for a, b in sorted(both - shared)]
    candidates = [{"rxnorm": a, "drug": b, "item": rx[a]} for a, b in sorted(shared - existing)]
    return {"existing": len(existing), "same_item": len(existing & shared), "different_items": len(conflicts),
            "unresolved": len(existing - both), "new_pairs": len(candidates),
            "conflicts": conflicts, "candidates": candidates}


def mark_conflicts(db, payload, apply, pairs):
    """Flag only existing name edges whose two accepted property values resolve to different Q items."""
    if not pairs["existing"]:
        return
    apply(db, payload, [], """
        MATCH (n:RxNormIngredient)-[e:RXNORM_CANDIDATE_FOR]->(m:PrimeDrug),
              (n)-[:WIKIDATA_ID]->(a:WikidataItem), (m)-[:WIKIDATA_ID]->(b:WikidataItem)
        WHERE a.id <> b.id
        SET e.wikidata_status = 'conflict'
    """)
    marked = query(db, """
        MATCH (n:RxNormIngredient)-[e:RXNORM_CANDIDATE_FOR {wikidata_status:'conflict'}]->(m:PrimeDrug)
        RETURN n.id AS rxnorm, m.id AS drug
    """)
    expected = {(r["rxnorm"], r["drug"]) for r in pairs["conflicts"]}
    if len(marked) != len(expected) or {(r["rxnorm"], r["drug"]) for r in marked} != expected:
        raise ValueError("Wikidata conflicts differ from the RxNorm and PrimeKG comparison")


def import_wikidata(db, payload, apply):
    """Add local ID → Q item → release paths to a disposable demo build."""
    source, records = read_snapshot()
    local = defaultdict(set)
    for row in query(db, """
        MATCH (n) WHERE n:Disease OR n:Phenotype OR n:RxNormIngredient OR n:PrimeDrug OR n:WikidataItem OR n:SourceRelease
        RETURN labels(n)[0] AS kind, n.id AS id
    """):
        if row["kind"] == "WikidataItem" or row["id"] == source["id"]:
            raise ValueError("Wikidata overlay already present")
        local[row["kind"]].add(row["id"])
    links, properties = {}, {}
    for prop, (kind, _) in PROPERTIES.items():
        links[prop], properties[prop] = resolve(prop, records[prop], local[kind])
    existing = set()
    if local["RxNormIngredient"] and local["PrimeDrug"]:
        existing = {(row["rx"], row["drug"]) for row in query(db, """
            MATCH (n:RxNormIngredient)-[:RXNORM_CANDIDATE_FOR]->(m:PrimeDrug)
            RETURN n.id AS rx, m.id AS drug
        """)}
    items = sorted({row["item"] for group in links.values() for row in group})
    apply(db, payload, [source], "UNWIND $rows AS row CREATE (s:SourceRelease) SET s=row")
    apply(db, payload, items, f"""
        MATCH (s:SourceRelease {{id:'{RELEASE}'}})
        UNWIND $rows AS qid
        CREATE (:WikidataItem {{id:qid}})-[:DEFINED_IN]->(s)
    """)
    apply(db, payload, [], "CREATE INDEX wikidata_item_id FOR (w:WikidataItem) ON (w.id)")
    for prop, (kind, _) in PROPERTIES.items():
        if links[prop]:
            apply(db, payload, links[prop], f"""
                UNWIND $rows AS row
                MATCH (n:{kind} {{id:row.local}}), (w:WikidataItem {{id:row.item}})
                CREATE (n)-[:WIKIDATA_ID {{property:row.property, value:row.value}}]->(w)
            """)
    actual = query(db, """
        MATCH (n)-[e:WIKIDATA_ID]->(w:WikidataItem)-[:DEFINED_IN]->(s:SourceRelease {id:$source})
        RETURN labels(n)[0] AS kind, n.id AS local, e.property AS prop, e.value AS value, w.id AS item
    """, {"source": source["id"]})
    expected = {(PROPERTIES[p][0], r["local"], p, r["value"], r["item"]) for p, group in links.items() for r in group}
    if len(actual) != len(expected) or {(r["kind"], r["local"], r["prop"], r["value"], r["item"]) for r in actual} != expected:
        raise ValueError("Wikidata identifiers or release paths differ from the accepted snapshot")
    pairs = medicine_pairs(existing, links)
    mark_conflicts(db, payload, apply, pairs)
    return {"source": source, "properties": properties, "items": len(items), "links": len(actual),
            "medicine_pairs": pairs}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--compile", action="store_true", help="Reproduce the snapshot from the pinned raw WDQS files")
    if parser.parse_args().compile:
        compile_snapshot()
    release, rows = read_snapshot()
    print(release["sha256"], sum(map(len, rows.values())), "Wikidata bindings")
