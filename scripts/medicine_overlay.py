"""Import a reviewed medicine snapshot into a disposable copy of the base graph."""

import json

from build_graph import query
from fetch_sources import ROOT, digest

SNAPSHOT = ROOT / "data/curated/medicine-v1.json"


def import_medicine(bundle, payload, apply):
    snapshot = json.loads(SNAPSHOT.read_text(encoding="utf-8"))
    checksum = digest(SNAPSHOT)
    for key, label, properties in (
        ("sources", "MedicineSource", "publisher: row.publisher, title: row.title, jurisdiction: row.jurisdiction, release: row.release, url: row.url, snapshot_sha256: row.sha256"),
        ("ingredients", "DrugIngredient", "name: row.name"),
        ("formulations", "DrugFormulation", "name: row.name"),
        ("histories", "MedicineHistory", "name: row.name, detail: row.detail"),
    ):
        records = snapshot[key]
        ids = [row["id"] for row in records]
        if len(ids) != len(set(ids)):
            raise ValueError(f"Duplicate medicine snapshot ID in {key}")
        apply(bundle, payload, [{**row, "sha256": checksum} for row in records], f"""
            UNWIND $rows AS row
            CREATE (:{label} {{id: row.id, {properties}}})
        """)
    apply(bundle, payload, snapshot["products"], """
        UNWIND $rows AS row
        MATCH (s:MedicineSource {id: row.source}), (f:DrugFormulation {id: row.formulation})
        CREATE (p:DrugProduct {id: row.id, name: row.name, detail: row.detail})
        CREATE (p)-[:LISTED_IN {locator: row.locator}]->(s)
        CREATE (p)-[:HAS_FORMULATION]->(f)
        WITH row, p
        UNWIND row.ingredients AS component
        MATCH (i:DrugIngredient {id: component.id})
        CREATE (p)-[:CONTAINS_INGREDIENT {strength: component.strength}]->(i)
    """)
    apply(bundle, payload, snapshot["assertions"], """
        UNWIND $rows AS row
        MATCH (s:MedicineSource {id: row.source}), (f:DrugFormulation {id: row.formulation}),
              (h:MedicineHistory {id: row.history})
        CREATE (a:MedicineAssertion {id: row.id, kind: row.kind, summary: row.summary})
        CREATE (f)-[:HAS_LABEL_ASSERTION]->(a)-[:HAS_CONTEXT]->(h)
        CREATE (a)-[:DOCUMENTED_IN {section: row.section}]->(s)
        WITH a, row
        MATCH (reaction:Phenotype {id: row.reaction})
        CREATE (a)-[:DESCRIBES_REACTION]->(reaction)
    """)
    apply(bundle, payload, snapshot["histories"], """
        UNWIND $rows AS row
        MATCH (h:MedicineHistory {id: row.id}), (d:Disease {id: row.condition})
        CREATE (h)-[:ABOUT_CONDITION]->(d)
    """)
    return snapshot, checksum


def verify_medicine(bundle, snapshot):
    products = query(bundle, """
        MATCH (p:DrugProduct)-[:HAS_FORMULATION]->(f:DrugFormulation),
              (p)-[entry:LISTED_IN]->(s:MedicineSource),
              (p)-[edge:CONTAINS_INGREDIENT]->(i:DrugIngredient)
        RETURN p.id AS product, f.id AS formulation, s.id AS source, entry.locator AS locator,
               i.id AS ingredient, edge.strength AS strength
    """)
    expected = [(p["id"], p["formulation"], p["source"], p["locator"], i["id"], i["strength"])
                for p in snapshot["products"] for i in p["ingredients"]]
    if sorted(tuple(r.values()) for r in products) != sorted(expected):
        raise ValueError("Medicine composition edges differ from the reviewed snapshot")
    assertions = query(bundle, """
        MATCH (f:DrugFormulation)-[:HAS_LABEL_ASSERTION]->(a:MedicineAssertion)
               -[:HAS_CONTEXT]->(h:MedicineHistory),
              (a)-[edge:DOCUMENTED_IN]->(s:MedicineSource)
        OPTIONAL MATCH (a)-[:DESCRIBES_REACTION]->(p:Phenotype)
        OPTIONAL MATCH (h)-[:ABOUT_CONDITION]->(d:Disease)
        RETURN a.id AS assertion, f.id AS formulation, h.id AS history, s.id AS source,
               edge.section AS section, p.id AS reaction, d.id AS condition
    """)
    histories = {r["id"]: r["condition"] for r in snapshot["histories"]}
    expected = [(a["id"], a["formulation"], a["history"], a["source"], a["section"],
                 a["reaction"] or None, histories[a["history"]] or None)
                for a in snapshot["assertions"]]
    if sorted(tuple(r.values()) for r in assertions) != sorted(expected):
        raise ValueError("Medicine label paths differ from the reviewed snapshot")
