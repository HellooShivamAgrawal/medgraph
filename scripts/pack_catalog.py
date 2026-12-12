"""Build searchable Indian pack records from the original PMBI CSV and Sun's product table."""
import csv
import json
from pathlib import Path
import re
import tempfile

from fetch_sources import ROOT, digest
from build_graph import query

CAT = ROOT / "data/curated/packs"
PMBI = "https://janaushadhi.gov.in/product-portfolio/product-view-list"
SUN = "https://sunpharma.com/wp-content/uploads/2021/04/INDIA-BUSINESS-product-List.pdf"
COLS = ("SUPER GROUP", "PACK", "Product Description", "Generic Description", "STRENGTH", "FORM")


def extract_sun(pdf, target):
    from pypdf import PdfReader
    with target.open("w", newline="") as out, tempfile.TemporaryDirectory() as debug:
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(["page", "row", *COLS])
        for page_no, page in enumerate(PdfReader(pdf).pages, 1):
            page.extract_text(extraction_mode="layout", layout_mode_debug_path=Path(debug))
            cells = json.loads((Path(debug) / "tjs.json").read_text())
            headers = {cell["txt"].strip(): cell for cell in cells if cell["txt"].strip() in COLS}
            starts = {round(headers[col]["tx"]): col for col in COLS}
            rows = {}
            for cell in cells:
                x, y, text = round(cell["tx"]), round(cell["ty"]), cell["txt"].strip()
                if not text or y >= round(headers["PACK"]["ty"]):
                    continue
                if x not in starts:
                    raise ValueError(f"Unexpected table column on page {page_no}: {text}")
                fields = rows.setdefault(y, {})
                col = starts[x]
                fields[col] = (fields.get(col, "") + " " + text).strip()
            for row_no, (_, fields) in enumerate(sorted(rows.items(), reverse=True), 1):
                if not all(fields.get(k) for k in COLS[:4]):
                    raise ValueError(f"Unexpected incomplete source row {page_no}/{row_no}: {fields}")
                writer.writerow([page_no, row_no, *(fields.get(k, "") for k in COLS)])


def pack_rows():
    rows = []
    with (CAT / "pmbi.csv").open(encoding="utf-8-sig", newline="") as fp:
        for item in csv.DictReader(fp):
            rows.append(dict(id="PMBI:" + item["Drug Code"], code=item["Drug Code"], name=item["Generic Name"],
                             pack=item["Unit Size"], mrp=item["MRP"], category=item["Group Name"],
                             source="PMBI-catalog", locator="Drug code " + item["Drug Code"]))
    with (CAT / "sun.csv").open(newline="") as fp:
        for item in csv.DictReader(fp):
            rows.append(dict(id=f"Sun:{item['page']}:{item['row']}", name=item["Product Description"],
                             generic=item["Generic Description"], form=item["FORM"], strength=item["STRENGTH"],
                             pack=item["PACK"], category=item["SUPER GROUP"], source="Sun-India-catalog",
                             locator="Page " + item["page"], page=int(item["page"])))
    if len(rows) != len({r["id"] for r in rows}):
        raise ValueError("Duplicate pack record identifier")
    return rows


def import_packs(db, payload, apply):
    sources = json.loads((CAT / "sources.json").read_text())
    for source in sources:
        if digest(CAT / source["table"]) != source["table_sha256"]:
            raise ValueError("Catalog table checksum mismatch")
    apply(db, payload, sources, "UNWIND $rows AS row CREATE (s:SourceRelease) SET s=row")
    rows = pack_rows()
    for offset in range(0,len(rows),1000):
        apply(db,payload,rows[offset:offset+1000], """
          UNWIND $rows AS row MATCH (s:SourceRelease {id:row.source})
          CREATE (p:PackListing) SET p=row CREATE (p)-[:LISTED_BY]->(s)
        """)
    # A literal ingredient name in the publisher's description is a navigation link.
    # Preserve the original composition text even for combinations and unmapped names.
    drugs = query(db,"MATCH (n:RxNormIngredient) RETURN n.name AS name, n.id AS id")
    names = {}
    for drug in drugs:
        names.setdefault(drug["name"].casefold(), []).append(drug["id"])
    links = []
    for row in rows:
        tokens = re.findall(r"[\w-]+", row.get("generic",row["name"]).casefold())
        hits = set()
        for i in range(len(tokens)):
            for end in range(min(len(tokens),i+6),i,-1):
                match = names.get(" ".join(tokens[i:end]), [])
                if len(match)==1:
                    hits.add(match[0])
                    break
        links.extend(dict(pack=row["id"], ingredient=id_) for id_ in sorted(hits))
    apply(db,payload,[], "CREATE INDEX pack_listing_id FOR (p:PackListing) ON (p.id)")
    for offset in range(0,len(links),1500):
        apply(db,payload,links[offset:offset+1500],"""
          UNWIND $rows AS row MATCH (p:PackListing {id:row.pack}), (i:RxNormIngredient {id:row.ingredient})
          CREATE (p)-[:MENTIONS_INGREDIENT_NAME]->(i)
        """)
    counts = query(db, "MATCH (p:PackListing)-[:LISTED_BY]->(s:SourceRelease) RETURN s.id AS source,count(*) AS n")
    if {r["source"]:r["n"] for r in counts} != {s["id"]:sum(r["source"]==s["id"] for r in rows) for s in sources}:
        raise ValueError("Pack listing import failed reconciliation")
    return {"sources":counts, "ingredient_name_links":len(links)}


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path, help="Original Sun India product list")
    extract_sun(parser.parse_args().pdf, CAT / "sun.csv")
