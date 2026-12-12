"""Import pinned MedlinePlus health topics, resources, and genetic condition summaries."""
import argparse
from collections import defaultdict
from html.parser import HTMLParser
import re
import subprocess
import xml.etree.ElementTree as ET
from zipfile import ZipFile

from build_graph import RAW, RELATE, first, query, terms
from fetch_sources import digest, download

DATE = "2026-12-09"
FILE = RAW / "medlineplus" / f"topics-{DATE}.zip"
URL = f"https://medlineplus.gov/xml/mplus_topics_compressed_{DATE}.zip"
SHA = "92659f8163729000c63cb0566a81c2d8674e835e59efdb8a98fac28683af30d3"
ATTRIBUTION = "Source: MedlinePlus, National Library of Medicine"
TERMS = "https://medlineplus.gov/about/using/usingcontent/"
GENETICS_DATE = "2026-12-10"
GENETICS_FILE = RAW / "medlineplus" / f"ghr-summaries-{GENETICS_DATE}.xml"
GENETICS_URL = "https://medlineplus.gov/download/ghr-summaries.xml"
GENETICS_SHA = "28413f680f7cd0233cc4d8590309011f87d42916334ee630215bc06a246746b9"


class SummaryParser(HTMLParser):
    """Read the release's summary markup in source order without serving its HTML."""

    headings = {"h1", "h2", "h3", "h4", "h5", "h6", "ph3"}
    blocks = {"p", "li", "br", "div", "tr", "table", "ul", "ol"}

    def __init__(self):
        super().__init__()
        self.sections = []
        self.heading = ""
        self.in_heading = False
        self.ignored = None
        self.buffer = []

    def finish_section(self):
        text = "\n".join(line for part in "".join(self.buffer).split("\n")
                         if (line := " ".join(part.split())))
        if text:
            self.sections.append((self.heading, text))
        self.buffer.clear()

    def handle_starttag(self, tag, attrs):
        tag = tag.rsplit(":", 1)[-1]
        if tag in {"style", "script"}:
            self.ignored = tag
        elif tag in self.headings:
            self.finish_section()
            self.in_heading = True
        elif tag in self.blocks:
            self.buffer.append("\n")
        elif tag in {"td", "th"}:
            self.buffer.append(" ")

    def handle_endtag(self, tag):
        tag = tag.rsplit(":", 1)[-1]
        if tag == self.ignored:
            self.ignored = None
        elif tag in self.headings and self.in_heading:
            self.heading = " ".join("".join(self.buffer).split())
            self.buffer.clear()
            self.in_heading = False
        elif tag in self.blocks:
            self.buffer.append("\n")

    def handle_data(self, data):
        if self.ignored is None:
            self.buffer.append(data.replace("\n", " "))


SECTION_TERMS = {
    "symptoms": r"symptoms?|signs?|síntomas?|signos?",
    "treatment": r"treat(?:ed|ment|ments)?|therap(?:y|ies)|trat(?:a|an|ar|amiento|amientos)",
    "diagnosis": r"diagnos\w*|tests?|pruebas?|detección",
    "prevention": r"prevent\w*|preven\w*",
    "causes": r"causes?|risk factors?|causa\w*|riesgo",
}


def summary_rows(identifier, html):
    parser = SummaryParser()
    parser.feed(html)
    parser.close()
    parser.finish_section()
    for position, (heading, text) in enumerate(parser.sections, 1):
        categories = [name for name, pattern in SECTION_TERMS.items()
                      if re.search(rf"\b(?:{pattern})\b", heading, re.IGNORECASE)]
        yield {"id": f"{identifier}:{position}", "topic": identifier, "position": position,
               "heading": heading, "text": text, "categories": categories,
               "category": categories[0] if categories else "other" if heading else "overview"}


def health_topics():
    if digest(FILE) != SHA:
        raise ValueError("MedlinePlus XML release checksum mismatch")
    with ZipFile(FILE) as archive:
        root = ET.fromstring(archive.read(f"mplus_topics_{DATE}.xml"))
    if len({t.attrib["id"] for t in root}) != len(root) or len(root) != int(root.attrib["total"]):
        raise ValueError("Incomplete or duplicate MedlinePlus topic list")
    return root


def topic_metadata(topic):
    return {"id": topic.attrib["id"],
            "aliases": sorted({a.text for tag in ("also-called", "see-reference")
                               for a in topic.findall(tag) if a.text}),
            "summary_description": topic.get("meta-desc", "").strip()}


def fetch_release():
    for url, file, sha in ((URL, FILE, SHA), (GENETICS_URL, GENETICS_FILE, GENETICS_SHA)):
        download(url, file)
        if digest(file) != sha:
            raise ValueError(f"MedlinePlus XML snapshot checksum mismatch: {file.name}")


def add_summary_sections(database, payload, apply, sections):
    for offset in range(0, len(sections), 1000):
        apply(database, payload, sections[offset:offset + 1000], """
            UNWIND $rows AS row MATCH (t:MedlineTopic {id:row.topic})
            CREATE (t)-[:HAS_SUMMARY_SECTION]->(p:MedlineSummarySection)
            SET p = row
        """)


def import_summaries(database, payload, apply):
    """Attach summaries to topics already present in a research bundle."""
    topics = health_topics()
    apply(database, payload, [{"id": FILE.name, "attribution": ATTRIBUTION}], """
        UNWIND $rows AS row MATCH (s:SourceRelease {id:row.id})
        SET s.attribution = row.attribution, s.license = 'Public domain summaries'
    """)
    apply(database, payload, [topic_metadata(topic) for topic in topics], """
        UNWIND $rows AS row MATCH (t:MedlineTopic {id:row.id})
        SET t.aliases = row.aliases, t.summary_description = row.summary_description
    """)
    sections = [row for t in topics for row in summary_rows(t.attrib["id"], t.findtext("full-summary", ""))]
    add_summary_sections(database, payload, apply, sections)
    return audit_summaries(database, FILE.name, sections)


def audit_summaries(database, source, sections):
    actual = query(database, """
        MATCH (s:SourceRelease {id:$id})<-[:DEFINED_IN]-(t:MedlineTopic)
            -[:HAS_SUMMARY_SECTION]->(p:MedlineSummarySection)
        RETURN t.id AS topic, p.id AS id, p.position AS position, p.heading AS heading,
            p.text AS text, p.category AS category, p.categories AS categories
        ORDER BY id
    """, {"id": source})
    if not sections or actual != sorted(sections, key=lambda row: row["id"]):
        raise ValueError(f"Clinical summary text or provenance did not round trip: {source}")
    return {"summary_topics": len({row["topic"] for row in sections}), "summary_sections": len(sections),
            "sections_by_category": {category: sum(category in row["categories"] for row in sections)
                                     for category in SECTION_TERMS}}


def medlineplus_source():
    return {"id": FILE.name, "url": URL, "sha256": SHA, "bytes": FILE.stat().st_size, "release": DATE,
            "attribution": ATTRIBUTION, "license": "Public domain summaries", "terms_url": TERMS}


def import_genetics(database, payload, apply):
    if digest(GENETICS_FILE) != GENETICS_SHA:
        raise ValueError("MedlinePlus Genetics XML snapshot checksum mismatch")
    root = ET.parse(GENETICS_FILE).getroot()
    ns = {"": root.tag.split("}")[0][1:]}
    topics, sections, pointers = [], [], defaultdict(set)
    for entry in root.findall("health-condition-summary", ns):
        identifier = f"genetics:{entry.attrib['id']}"
        topics.append({"id": identifier, "title": entry.findtext("name", namespaces=ns),
                       "url": entry.findtext("ghr-page", namespaces=ns), "language": "English",
                       "reviewed": entry.findtext("reviewed", namespaces=ns),
                       "aliases": [synonym.text for synonym in entry.findall("synonym-list/synonym", ns)]})
        markup = "".join(ET.tostring(block, encoding="unicode")
                         for block in entry.findall("text-list/text/html", ns))
        sections.extend(summary_rows(identifier, markup))
        for pointer in entry.findall("db-key-list/db-key", ns):
            code = pointer.findtext("key", namespaces=ns)
            if pointer.findtext("db", namespaces=ns) == "OMIM" and code and code.isdecimal():
                pointers[f"OMIM:{code}"].add(identifier)
    if len({row['id'] for row in topics}) != len(topics) or len({row['topic'] for row in sections}) != len(topics):
        raise ValueError("Incomplete or duplicate MedlinePlus Genetics conditions")
    source = {"id": GENETICS_FILE.name, "url": GENETICS_URL, "sha256": GENETICS_SHA,
              "bytes": GENETICS_FILE.stat().st_size, "release": GENETICS_DATE,
              "attribution": ATTRIBUTION, "license": "Public domain summaries", "terms_url": TERMS}
    apply(database, payload, [source], "UNWIND $rows AS row CREATE (s:SourceRelease) SET s = row")
    apply(database, payload, [{**topic, "source": source["id"]} for topic in topics], """
        UNWIND $rows AS row MATCH (s:SourceRelease {id:row.source})
        CREATE (t:MedlineTopic) SET t = row CREATE (t)-[:DEFINED_IN]->(s)
    """)
    add_summary_sections(database, payload, apply, sections)
    mappings = []
    for term in terms(RAW / "mondo.obo"):
        identifier = first(term, "id")
        if not identifier.startswith("MONDO:") or first(term, "is_obsolete") == "true":
            continue
        active = {value.removeprefix("skos:exactMatch ") for value in term.get("property_value", [])
                  if value.startswith("skos:exactMatch OMIM:")}
        for code in sorted(active & pointers.keys()):
            for topic in sorted(pointers[code]):
                mappings.append({"mondo": identifier, "topic": topic, "omim": code,
                                 "stanza": term["source_line"][0]})
    count = apply(database, payload, mappings, """
        UNWIND $rows AS row MATCH (d:Disease {id:row.mondo}), (t:MedlineTopic {id:row.topic})
        CREATE (d)-[edge:HAS_GENETICS_REFERENCE {omim:row.omim, mondo_id_line:row.stanza,
               mondo_predicate:'skos:exactMatch', source_predicate:'db-key pointer'}]->(t)
        RETURN count(edge) AS n
    """)[0]["n"]
    if not count or count != len(mappings):
        raise ValueError("MedlinePlus Genetics OMIM pointers failed to reconcile")
    return {**audit_summaries(database, GENETICS_FILE.name, sections),
            "disease_topic_links": count, "mondo_diseases": len({row["mondo"] for row in mappings}),
            "linked_topics": len({row["topic"] for row in mappings}), "source": source}


def import_medlineplus(database, payload, apply):
    root = health_topics()
    topics = []
    links = []
    indexed = defaultdict(set)
    for topic in root.findall("health-topic"):
        row = {key: topic.attrib[key] for key in ("id", "title", "url", "language")}
        topics.append(row)
        for descriptor in topic.findall("mesh-heading/descriptor"):
            indexed[descriptor.attrib["id"]].add(row["id"])
        for ordinal, site in enumerate(topic.findall("site"), 1):
            links.append({"id": row["id"], "position": ordinal, "url": site.attrib["url"],
                          "title": site.attrib["title"], "category": site.findtext("information-category"),
                          "publisher": site.findtext("organization")})
    source = medlineplus_source()
    apply(database, payload, [source], "UNWIND $rows AS row CREATE (s:SourceRelease) SET s = row")
    apply(database, payload, topics, """
        MATCH (s:SourceRelease {id:'topics-2026-12-09.zip'})
        UNWIND $rows AS row CREATE (t:MedlineTopic) SET t = row CREATE (t)-[:DEFINED_IN]->(s)
    """)
    subprocess.run([str(RELATE), "query", "-d", str(database),
                    "CREATE INDEX medline_topic_id FOR (t:MedlineTopic) ON (t.id)"], check=True,
                   stdout=subprocess.DEVNULL)
    for offset in range(0, len(links), 15000):
        apply(database, payload, links[offset:offset+15000], """
            UNWIND $rows AS row MATCH (t:MedlineTopic {id: row.id})
            CREATE (t)-[:LISTS_RESOURCE {position: row.position, category: row.category}]->
                (:MedlineResource {url: row.url, title: row.title, publisher: row.publisher})
        """)
    mappings = []
    for term in terms(RAW / "mondo.obo"):
        identifier = first(term, "id")
        if not identifier.startswith("MONDO:") or first(term, "is_obsolete") == "true":
            continue
        codes = {match[1] for value in term.get("property_value", [])
                 if (match := re.fullmatch(r"skos:exactMatch MESH:([DC][0-9]+)", value))}
        for code in sorted(codes):
            for target in sorted(indexed[code]):
                mappings.append({"mondo": identifier, "topic": target, "mesh": code,
                                 "stanza": term["source_line"][0]})
    apply(database, payload, mappings, """
        UNWIND $rows AS row MATCH (d:Disease {id:row.mondo}), (t:MedlineTopic {id:row.topic})
        CREATE (d)-[:INDEXED_HEALTH_TOPIC {mesh_descriptor:row.mesh, mondo_id_line:row.stanza,
                mondo_predicate:'skos:exactMatch'}]->(t)
    """)
    counts = {}
    for key, pattern, expected in (
        ("topics", "(t:MedlineTopic)-[:DEFINED_IN]->(:SourceRelease)", len(topics)),
        ("resource_listings", "(:MedlineTopic)-[:LISTS_RESOURCE]->(:MedlineResource)", len(links)),
        ("disease_topic_links", "(:Disease)-[:INDEXED_HEALTH_TOPIC]->(:MedlineTopic)", len(mappings)),
    ):
        counts[key] = query(database, f"MATCH {pattern} RETURN count(*) AS n")[0]["n"]
        if counts[key] != expected or expected == 0:
            raise ValueError(f"MedlinePlus {key}: expected {expected}, found {counts[key]}")
    return {**counts, "mondo_diseases": len({r["mondo"] for r in mappings}),
            "linked_topics": len({r["topic"] for r in mappings}), "source": source,
            **import_summaries(database, payload, apply)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true", required=True,
                        help="Download and verify the pinned NLM Health Topics and Genetics XML files")
    parser.parse_args()
    fetch_release()
