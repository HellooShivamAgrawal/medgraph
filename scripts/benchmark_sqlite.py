"""Rebuild isolated SQLite files from the same inputs used by the graph importer.
Only columns needed in the benchmark are projected, never a list of test keys.
"""
from collections import defaultdict
import csv
import json
import re
import sqlite3
import xml.etree.ElementTree as ET
import zipfile

from build_demo import CDC, coding_rows
from build_graph import DERIVED, RAW, terms
from faers_overlay import ARCHIVE, aggregate_archive
from fetch_sources import digest
from icmr_overlay import CACHE as GUIDANCE_INDEX, CATALOG
from medlineplus_overlay import FILE as MEDLINE, GENETICS_FILE, health_topics
from pack_catalog import CAT, pack_rows
from primekg_overlay import FILE as PRIME, source_rows
from rxnorm_overlay import CACHE as RX, candidate_links, ingredient_rows, name_key
from sider_overlay import records


class Sources:
    def __init__(self, directory):
        self.directory = directory
        self.files = {}
        self.hashes = {}

    def close(self):
        for connection in self.files.values():
            connection.close()

    def track(self, path):
        self.hashes[str(path.relative_to(RAW.parent))] = digest(path)
        return path

    def csv(self, name):
        with self.track(DERIVED / f"{name}.csv").open(newline="", encoding="utf-8") as stream:
            rows = csv.reader(stream)
            next(rows)
            yield from rows

    def table(self, source, table, columns, rows, *indexes):
        if source not in self.files:
            self.files[source] = sqlite3.connect(self.directory / f"{source}.sqlite")
        connection = self.files[source]
        holes = ','.join('?' for _ in columns.split(','))
        with connection:
            connection.execute(f"CREATE TABLE {table} ({columns})")
            connection.executemany(f"INSERT INTO {table} VALUES ({holes})", rows)
            for i, index in enumerate(indexes):
                connection.execute(f"CREATE INDEX {table}_{i} ON {table} ({index})")

    def build(self):
        print("Building separate SQLite files from source snapshots…", flush=True)
        diseases = {k: name for k, name, *_ in self.csv("disease")}
        self.table("MONDO", "disease", "id, name", diseases.items(), "id")
        self.table("HPO", "phenotype", "id, name", ((k, name) for k, name, *_ in self.csv("phenotype")), "id")
        self.table("MONDO", "parent", "child, broader", self.csv("disease_is_a"), "child")
        self.table("HPO", "parent", "child, broader", self.csv("is_a"), "child")
        self.table("MONDO", "feature", "disease, hp", ((d, p) for d, p, pred, _ in self.csv("mondo_phenotype_relation")
                                                       if pred == 'disease_has_feature'), "disease")
        self.table("MONDO", "exact_match", "disease, source_id",
                   ((d, s) for d, s, _ in self.csv("exact_match")), "disease", "source_id")
        self.table("HPOA", "annotation", "source_id, hp, aspect, qualifier",
                   ((r[0], r[1], r[12], r[5]) for r in self.csv("annotations")), "source_id", "hp")
        mesh, omim = set(), set()
        for term in terms(self.track(RAW / "mondo.obo")):
            disease = term["id"][0]
            if disease not in diseases:
                continue
            for prop in term.get("property_value", []):
                if prop.startswith("skos:exactMatch MESH:"):
                    mesh.add((disease, prop.split(":")[-1]))
                if prop.startswith("skos:exactMatch OMIM:"):
                    omim.add((disease, prop.split(":")[-1]))
        self.table("MONDO", "descriptor", "disease, mesh", sorted(mesh), "disease")
        self.table("MONDO", "pointer", "disease, omim", sorted(omim), "disease", "omim")
        self.table("DDXPlus", "condition", "id, code", ((r[0], r[2]) for r in self.csv("ddx-conditions")), "id")
        self.table("DDXPlus", "evidence", "id, question", ((r[0], r[1]) for r in self.csv("ddx-evidence")), "id")
        self.table("DDXPlus", "symptom", "condition, evidence",
                   ((c, e) for c, e, kind, _ in self.csv("ddx-declared-evidence") if kind == "symptoms"), "condition")
        self.table("DDXPlus", "subject", "evidence, hp", ((e, p) for e, p, _ in self.csv("ddx-hpo")), "evidence")
        self.table("DDXPlus", "training", "condition, evidence, n",
                   ((c, e, n) for c, e, n, *_ in self.csv("ddx-train-rates")), "condition, evidence")
        self.track(RAW / "demo" / CDC)
        self.table("ICD-10-CM", "coding", "code, title", ((r["code"], r["title"]) for r in coding_rows()[0]), "code")
        self.medline()
        self.medicines(diseases)
        index = json.loads(self.track(GUIDANCE_INDEX).read_text())
        title = {r["id"]: r["title"] for r in json.loads(self.track(CATALOG).read_text())}
        self.table("ICMR", "page", "word, title",
                   ((word, title[p["doc"]]) for p in index["pages"] for word in p["terms"].split()), "word")
        self.table("CDC", "card", "heading, title", ((c["heading"], c["title"]) for c in index["cards"]), "heading")
        for db in self.files.values():
            db.execute("ANALYZE")
            db.execute("PRAGMA query_only=ON")

    def medline(self):
        self.track(MEDLINE)
        topics = [t for t in health_topics() if t.get("language") == "English"]
        self.table("MedlinePlus", "topic", "id, title, mesh", (
            (t.get("id"), t.get("title"), d.get("id")) for t in topics for d in t.findall("mesh-heading/descriptor")
        ), "mesh", "id")
        self.table("MedlinePlus", "listing", "topic, position, publisher", (
            (t.get("id"), i, s.findtext("organization")) for t in topics for i, s in enumerate(t.findall("site"), 1)
        ), "topic, position")
        root = ET.parse(self.track(GENETICS_FILE)).getroot()
        ns = {"": root.tag.split("}")[0][1:]}
        self.table("MedlinePlus Genetics", "genetics", "id, title, omim", (
            ("genetics:" + e.get("id"), e.findtext("name", namespaces=ns), p.findtext("key", namespaces=ns))
            for e in root.findall("health-condition-summary", ns)
            for p in e.findall("db-key-list/db-key", ns) if p.findtext("db", namespaces=ns) == "OMIM"
        ), "omim", "id")

    def medicines(self, diseases):
        self.track(CAT / "pmbi.csv")
        self.track(CAT / "sun.csv")
        packs = pack_rows()
        self.table("PMBI", "catalog", "id, mrp", ((p["id"], p["mrp"]) for p in packs if "mrp" in p), "id")
        self.table("Sun India", "catalog", "id, generic",
                   ((p["id"], p["generic"]) for p in packs if "generic" in p), "id")
        ingredients = ingredient_rows(self.track(RX))
        by_name = defaultdict(list)
        for i in ingredients:
            by_name[name_key(i["name"])].append(i["id"])
        self.table("RxNorm", "ingredient", "id, normalized",
                   ((ids[0], name) for name, ids in by_name.items() if len(ids) == 1), "id", "normalized")
        print("Reading PrimeKG and FDA aggregates…", flush=True)
        drugs, _, edges, *_ = source_rows(self.track(PRIME), set(diseases))
        unique = {link["drug"] for link in candidate_links(ingredients, drugs.values())}
        self.table("PrimeKG", "indication", "normalized, disease", (
            (name_key(drugs[r["drug"]]["name"]), r["disease"]) for r in edges["indication", "Disease"]
            if r["drug"] in unique
        ), "normalized")
        self.track(ARCHIVE)
        counts, _ = aggregate_archive()
        self.table("FDA AEMS", "report", "ingredient, term, n",
                   ((name, term, count) for (name, term), count in counts.items()), "ingredient, n DESC, term")
        codes = set()
        for name in ("side_effects", "indications"):
            with zipfile.ZipFile(self.track(RAW / "sider" / f"{name}.csv.zip")) as archive:
                nodes = {r["index"]: r for r in records(archive, "nodes.csv")}
                codes.update((r["id"], code) for r in nodes.values() if r["is_drug"] == "1"
                             for code in re.findall(r"[A-Z][0-9]{2}[A-Z]{2}[0-9]{2}", r["atc"]))
                if name == "indications":
                    self.table("SIDER", "mention", "drug, term", (
                        (nodes[r["source"]]["id"], nodes[r["target"]]["name"]) for r in records(archive, "edges.csv")
                    ), "drug")
        self.table("SIDER", "classification", "drug, code", sorted(codes), "drug")

    def run(self, family, parameters):
        values = parameters
        count = 0
        for database, sql in family.sql:
            if not values:
                break
            statement = sql.format(",".join("?" for _ in values))
            rows = self.files[database].execute(statement, values)
            values = sorted({str(row[0]) for row in rows if row[0] is not None})
            count += 1
        return values, count
