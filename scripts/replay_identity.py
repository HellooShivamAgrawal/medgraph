"""Replay the Amifostine identifier check offline using only two CC0 Wikidata snapshots."""
import csv
import gzip
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data/curated"
KEYS = {("P3345", "4126"), ("P3345", "1545987"), ("P715", "DB01143")}
CYPHER = """
UNWIND $links AS link
MERGE (w:WikidataItem {id:link.item})
CREATE (:Identifier {value:link.value})-[:WIKIDATA_ID {property:link.property}]->(w);
MATCH (rx:Identifier)-[:WIKIDATA_ID {property:'P3345'}]->(a:WikidataItem),
      (db:Identifier)-[:WIKIDATA_ID {property:'P715'}]->(b:WikidataItem)
RETURN rx.value AS rx, a.id AS rxItem, db.value AS db, b.id AS dbItem, a = b AS same
ORDER BY toInteger(rx)
"""


def main():
    local = ROOT / ".tools" / ("relate.exe" if os.name == "nt" else "relate")
    binary = os.environ.get("RELATE_BIN") or (str(local) if local.is_file() else "relate")
    if not shutil.which(binary):
        raise SystemExit("Relate CLI missing. Set RELATE_BIN to an installed Relate executable.")

    snapshot = DATA / "wikidata-ids.tsv.gz"
    revisions = json.loads((DATA / "identity-revisions.json").read_text(encoding="utf-8"))
    if sha256(snapshot.read_bytes()).hexdigest() != revisions["wdqs_sha256"]:
        raise SystemExit("Identifier snapshot does not match the pinned revisions.")
    with gzip.open(snapshot, "rt", encoding="utf-8") as source:
        links = [r for r in csv.DictReader(source, delimiter="\t") if (r["property"], r["value"]) in KEYS]
    if len(links) != len(KEYS) or {(r["property"], r["value"]) for r in links} != KEYS:
        raise SystemExit("Expected one item for each of the three identifiers.")
    items = revisions["items"]
    for link in links:
        claims = items[link["item"]][link["property"]]
        values = [c["value"] for c in claims if c["rank"] != "deprecated" and c["snaktype"] == "value"]
        if values != [link["value"]]:
            raise SystemExit(f"Check the identifier statement on {link['item']}.")

    output = subprocess.check_output(
        [binary, "query", "--database", ":memory:", "--mode", "json", "--param", "links=" + json.dumps(links)],
        input=CYPHER.encode(), env={**os.environ, "RELATE_TELEMETRY": "off"})
    rows = json.loads(output.splitlines()[-1])["data"]
    if [(r["rx"], r["db"], r["same"]) for r in rows] != [("4126", "DB01143", False), ("1545987", "DB01143", True)]:
        raise SystemExit("The replay did not reproduce the two expected identifier paths.")

    print("Amifostine | Wikidata snapshot | Relate :memory:")
    for r in rows:
        state = "shared item" if r["same"] else "different items"
        print(f"RxNorm {r['rx']} -> {r['rxItem']} | DrugBank {r['db']} -> {r['dbItem']} | {state}")
    for qid in sorted({link["item"] for link in links}):
        print(f"{qid} | {items[qid]['label']} | {items[qid]['url']}")
    print("This checks Wikidata links only. Product equivalence and database errors remain untested.")


if __name__ == "__main__":
    main()
