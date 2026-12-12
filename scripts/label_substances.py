"""Re-read archived substance fields for selected labels, independently of brand or generic matches."""
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import tempfile

from build_graph import DERIVED, query, write_json
from clinical_links import MANIFEST, archive_path, record_lines, verified_labels
from fetch_sources import digest
from label_variants import INDEX, INDEX_SHA256
from rxnorm_overlay import name_key

CACHE = DERIVED / "verified-label-substances.json"
SUBSTANCES_SHA256 = "392334bc7a2367d411385a4951fdce165702bd7b8c3f83e674f4bca41c2a9b2e"


def extract_part(job):
    part, selected = job
    path = archive_path(part)
    if digest(path) != part["sha256"]:
        raise ValueError(f"Unverified archive {path.name}")
    rows = []
    for n, raw in record_lines(path, selected):
        if raw is None:
            continue
        product = selected[n]
        meta = raw["openfda"]
        if (raw["set_id"], raw.get("version", ""), raw["effective_time"], meta["generic_name"],
            " ".join(meta.get("route", []))) != (product["id"], product["version"], product["date"],
                                                   [product["generic"]], product["route"]):
            raise ValueError(f"Mismatched product in {path.name} record {n}")
        rows.append(dict(product=product["id"], version=product["version"], rx=product["rx"],
                         part=path.name, record=n, sha256=part["sha256"], generic=product["generic"],
                         names=meta.get("substance_name", [])))
    if n != int(part["records"]) or len(rows) != len(selected):
        raise ValueError(f"Archive position mismatch {path.name}")
    return rows


def extract():
    release = json.loads(MANIFEST.read_text())
    if digest(INDEX) != INDEX_SHA256:
        raise ValueError("Unexpected variant index")
    labels = verified_labels(release) + json.loads(INDEX.read_text())
    positions = defaultdict(dict)
    for label in labels:
        positions[label["part"]][label["record"]] = label
    with ProcessPoolExecutor(max_workers=3) as pool:
        groups = pool.map(extract_part, [(p, positions[archive_path(p).name]) for p in release["partitions"]])
        rows = [row for group in groups for row in group]
    if len(rows) != len(labels):
        raise ValueError("Substance export is incomplete")
    with tempfile.TemporaryDirectory(dir=DERIVED) as stage:
        path = Path(stage) / CACHE.name
        write_json(path, rows)
        if digest(path) != SUBSTANCES_SHA256:
            raise ValueError("Unexpected FDA substance export")
        path.replace(CACHE)
    return rows


def import_substances(database, payload, apply):
    rows = extract() if not CACHE.exists() or digest(CACHE) != SUBSTANCES_SHA256 else json.loads(CACHE.read_text())
    index = defaultdict(set)
    for item in query(database, "MATCH (r:RxNormIngredient) RETURN r.name AS name, r.id AS id"):
        index[name_key(item["name"])].add(item["id"])
    # Require one distinct substance and independent agreement with the selected
    # generic and unambiguous ingredient. Do not collapse salt forms or mixtures.
    verified = []
    for row in rows:
        key = name_key(row["generic"])
        if key and {name_key(value) for value in row["names"]} == {key} and index[key] == {row["rx"]}:
            verified.append({**row, "term": row["names"][0]})
    graph_rows = apply(database, payload, verified, """
        UNWIND $rows AS row
        MATCH (r:RxNormIngredient {id:row.rx})-[:LABEL_NAME_MATCH|LABEL_VARIANT_MATCH]->
              (p {id:row.product,version:row.version,part:row.part,record:row.record})
              -[:HAS_FORMULATION]->(f:DrugFormulation)
        WHERE f.scope = 'openfda-label-edition'
        MERGE (f)-[c:CONTAINS_INGREDIENT]->(r)
        ON CREATE SET c.method='Unique exact RxNorm, generic and substance name',
          c.archive_sha256=row.sha256, c.source_field='openfda.substance_name',
          c.literal=row.term, c.generic=row.generic
        RETURN collect({product:p.id,version:p.version,rx:r.id,term:c.literal}) AS links
    """)[0]["links"]
    expected = {(row["product"], row["version"], row["rx"], row["term"]) for row in verified}
    actual = {(row["product"], row["version"], row["rx"], row["term"]) for row in graph_rows}
    if actual != expected or len(actual) != len(graph_rows):
        raise ValueError(f"Ingredient links did not reproduce ({len(actual)} / {len(expected)})")
    return {"product_editions": len(rows), "verified": len(actual), "unresolved": len(rows)-len(actual),
            "substance_index_sha256": digest(CACHE)}


if __name__ == "__main__":
    rows = extract()
    print(len(rows), "labels,", sum({name_key(n) for n in r["names"]} == {name_key(r["generic"])} for r in rows),
          "exact substance names. SHA-256", digest(CACHE))
