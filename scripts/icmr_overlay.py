"""Index official ICMR workflow PDFs and preserve headed CDC regimen records in Relate."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unicodedata

from build_graph import RAW, query
from fetch_sources import digest

ROOT = RAW.parent.parent
CATALOG = ROOT / "data/curated/clinical-guidance-2026-12-10.json"
CACHE = RAW / "clinical-guidance-index.json"
ICMR = "https://www.icmr.gov.in/standard-treatment-workflows-stws"
CDC = "https://www.cdc.gov/std/treatment-guidelines/toc.htm"
INDEX_SHA = "f35bf2c45d5ee4f7a2729e9a03ffa39bced64d59834d79bf3acdde62c2882890"
SOURCES = {
    "icmr": ("ICMR-STW-2026-12-10", ICMR, "Indian Council of Medical Research", "https://www.icmr.gov.in/terms-conditions"),
    "cdc-sti": ("CDC-STI-2021-snapshot-2026-12-10", CDC, "US Centers for Disease Control and Prevention", "https://www.cdc.gov/other/agencymaterials.html"),
}


class RegimenCards(HTMLParser):
    """Retain complete CDC cards and their headings. Adjacent cards stay distinct."""
    def __init__(self):
        super().__init__()
        self.title = ""
        self.heading = ""
        self.cards = []
        self.field = ""
        self.depth = 0
        self.parts = []

    def handle_starttag(self, tag, attrs):
        classes = dict(attrs).get("class", "").split()
        if self.field:
            if tag == "div":
                self.depth += 1
            elif tag in ("p", "br", "li", "tr"):
                self.parts.append("\n")
            return
        field = "title" if tag == "h1" else ""
        if tag == "div":
            if "card-header" in classes:
                field = "heading"
            elif "card-body" in classes and self.heading:
                field = "body"
        if field:
            self.field, self.parts, self.depth = field, [], 1

    def handle_data(self, text):
        if self.field:
            self.parts.append(text)

    def handle_endtag(self, tag):
        if not self.field or tag != ("h1" if self.field == "title" else "div"):
            return
        self.depth -= 1
        if self.depth:
            return
        lines = [" ".join(s.split()) for s in "".join(self.parts).splitlines()]
        text = "\n".join(filter(None, lines))
        if self.field == "title":
            self.title = text
        elif self.field == "heading":
            self.heading = text
        elif self.field == "body":
            # Generic "Alternative Regimen" cards often depend on a previous heading.
            # Only include cards with the publisher's explicit condition/population.
            if re.search(r'\bregimens?\s+(?:for|among|during|in)\s+', self.heading, re.I) and text:
                self.cards.append((self.heading, text))
            self.heading = ""
        self.field = ""


def source_path(row):
    return RAW / row["source"] / row["url"].rsplit("/", 1)[1]


def download(row):
    path = source_path(row)
    if path.is_file() and digest(path) == row["sha256"]:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as directory:
        temp = Path(directory) / path.name
        subprocess.run(["curl", "-fsSL", "--max-time", "180", "--retry", "2", row["url"], "-o", str(temp)], check=True)
        if digest(temp) != row["sha256"]:
            raise ValueError(f"Source changed since snapshot: {row['url']}")
        temp.replace(path)


def prepare():
    from pypdf import PdfReader
    index = {"catalog": digest(CATALOG), "pages": [], "cards": []}
    for row in json.loads(CATALOG.read_text()):
        path = source_path(row)
        if digest(path) != row["sha256"]:
            raise ValueError(f"Invalid cached file: {path}")
        if row["source"] == "icmr":
            for position, page in enumerate(PdfReader(path).pages, 1):
                text = unicodedata.normalize("NFKC", page.extract_text() or "").lower()
                # Terms support page retrieval. Preserve flowchart branches in the original PDF.
                terms = sorted(set(re.findall(r"\b[a-z][a-z-]{2,}\b", text)))
                index["pages"].append({"doc": row["id"], "page": position, "terms": " ".join(terms)})
        else:
            parser = RegimenCards()
            parser.feed(path.read_text())
            for position, (heading, body) in enumerate(parser.cards, 1):
                index["cards"].append({"doc": row["id"], "id": f"{row['id']}:{position}", "title": parser.title,
                                       "heading": heading, "text": body, "position": position})
    temp = CACHE.with_suffix(".tmp")
    temp.write_text(json.dumps(index, ensure_ascii=False))
    temp.replace(CACHE)


def import_icmr(database, payload, apply):
    rows = json.loads(CATALOG.read_text())
    if not CACHE.is_file() or digest(CACHE) != INDEX_SHA:
        python = ROOT / ".venv/bin/python"
        subprocess.run([str(python if python.exists() else sys.executable), __file__, "--index"], check=True)
    if digest(CACHE) != INDEX_SHA:
        raise ValueError("Extracted clinical guidance index does not match the pinned snapshot")
    index = json.loads(CACHE.read_text())
    if index["catalog"] != digest(CATALOG):
        raise ValueError("Clinical guidance index was generated for a different catalog")
    sources = []
    for name, (key, url, publisher, terms) in SOURCES.items():
        members = [r for r in rows if r["source"] == name]
        hashes = "\n".join(sorted(r["sha256"] for r in members))
        sources.append({"id": key, "url": url, "attribution": publisher, "terms_url": terms,
                        "license": "See publisher terms", "release": "Catalog snapshot 2026-12-10",
                        "bytes": sum(r["bytes"] for r in members), "sha256": sha256(hashes.encode()).hexdigest(),
                        "digest_scope": "SHA256 of sorted member SHA256 strings joined by line feeds"})
    apply(database, payload, sources, "UNWIND $rows AS row CREATE (s:SourceRelease) SET s = row")
    apply(database, payload, rows, """
        UNWIND $rows AS row MATCH (s:SourceRelease {id: row.release})
        CREATE (d:ClinicalDocument) SET d = row CREATE (d)-[:DEFINED_IN]->(s)
    """)
    apply(database, payload, index["pages"], """
        UNWIND $rows AS row MATCH (d:ClinicalDocument {id: row.doc})
        CREATE (p:WorkflowPage {page:row.page, terms:row.terms}) CREATE (d)-[:HAS_WORKFLOW_PAGE]->(p)
    """)
    apply(database, payload, index["cards"], """
        UNWIND $rows AS row MATCH (d:ClinicalDocument {id:row.doc})
        CREATE (c:GuidelineCard) SET c = row CREATE (d)-[:HAS_REGIMEN_CARD]->(c)
    """)
    result = {}
    for key, pattern, target in (("documents", "(d:ClinicalDocument)-[:DEFINED_IN]->(:SourceRelease)", rows),
                                 ("pages", "(:ClinicalDocument)-[:HAS_WORKFLOW_PAGE]->(:WorkflowPage)", index["pages"]),
                                 ("regimen_cards", "(:ClinicalDocument)-[:HAS_REGIMEN_CARD]->(:GuidelineCard)", index["cards"])):
        count = query(database, f"MATCH {pattern} RETURN count(*) AS n")[0]["n"]
        if count != len(target) or not count:
            raise ValueError(f"Clinical corpus {key} failed reconciliation")
        result[key] = count
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true", help="Fetch and verify the pinned original files")
    parser.add_argument("--index", action="store_true", help="Extract the page index and CDC cards")
    args = parser.parse_args()
    if args.fetch:
        with ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(download, json.loads(CATALOG.read_text())))
    if args.index:
        prepare()
