"""Replay cross-source research queries using only a portable Relate bundle."""

import argparse
import json
from pathlib import Path
import shutil
import tempfile

from verify_bundle import RELATE, run_query


MEDICATION_TRACE = """
MATCH (f:FaersIngredient {id: 'amoxicillin'})-[a:REPORTED_WITH_REACTION]->(t:FaersReaction {id: 'Rash'}),
      (f)-[:INGREDIENT_NAME_MATCH]->(i:RxNormIngredient)-[:RXNORM_CANDIDATE_FOR]->(d:PrimeDrug),
      (d)-[p:PRIMEKG_INDICATION]->(c:Disease {id: 'MONDO:0004652'}),
      (i)-[:DEFINED_IN]->(n:SourceRelease),
      (f)-[:OBSERVED_IN_RELEASE]->(s:SourceRelease),
      (q:SourceRelease)
WHERE q.id = p.source_id AND a.release_id = s.id
RETURN c.id AS disease, d.id AS drug, i.rxcui AS rxcui, i.source_line AS rx_source_line,
       p.source_rows AS prime_source_rows, t.name AS reaction, a.role AS fda_report_role,
       a.report_count AS fda_reports, n.id AS rx_source, s.id AS fda_source, q.id AS prime_source
"""

PUBLIC_RESOURCE = """
MATCH (d:Disease {id: 'MONDO:0004979'})-[m:INDEXED_HEALTH_TOPIC]->(t:MedlineTopic {id: '2'}),
      (t)-[r:LISTS_RESOURCE]->(p:MedlineResource {url: 'https://medlineplus.gov/lab-tests/lung-function-tests/'}),
      (t)-[:DEFINED_IN]->(s:SourceRelease)
RETURN d.id AS disease, m.mesh_descriptor AS mesh, m.mondo_predicate AS mapping,
       t.title AS topic, r.category AS category, p.title AS resource, p.url AS url, s.id AS source
"""

PUBLIC_SUMMARY = """
MATCH (:Disease {id: 'MONDO:0004979'})-[:INDEXED_HEALTH_TOPIC]->(t:MedlineTopic {id:'2'}),
      (t)-[:HAS_SUMMARY_SECTION]->(symptoms:MedlineSummarySection {category:'symptoms'}),
      (t)-[:HAS_SUMMARY_SECTION]->(treatment:MedlineSummarySection {category:'treatment'}),
      (t)-[:DEFINED_IN]->(s:SourceRelease)
RETURN symptoms.position AS symptom_order, symptoms.text CONTAINS 'Chest tightness' AS symptom_present,
       treatment.position AS treatment_order, treatment.text CONTAINS 'treatment plan' AS treatment_present,
       s.id AS source, s.attribution AS attribution
"""

GENETICS_REFERENCE = """
MATCH (:Disease {id:'MONDO:0009061'})-[r:HAS_GENETICS_REFERENCE {omim:'OMIM:219700'}]->(t:MedlineTopic),
      (t)-[:HAS_SUMMARY_SECTION]->(p:MedlineSummarySection), (t)-[:DEFINED_IN]->(s:SourceRelease)
WHERE t.url = 'https://medlineplus.gov/genetics/condition/cystic-fibrosis'
RETURN t.title AS topic, r.omim AS omim, r.source_predicate AS pointer,
       p.text CONTAINS 'thick, sticky mucus' AS description_present, s.id AS source
"""

CHECKS = {
    "medication_and_separate_safety_reports": (
        MEDICATION_TRACE,
        {
            "disease": "MONDO:0004652", "drug": "DRUGBANK:DB01060", "rxcui": "723", "rx_source_line": 175,
            "prime_source_rows": [372018, 5758818], "reaction": "Rash", "fda_report_role": "PS",
            "fda_reports": 17, "rx_source": "rxnorm.cpc", "fda_source": "FDA-AEMS-2026Q3",
            "prime_source": "primekg.kg.csv",
        },
    ),
    "public_resource_directory": (
        PUBLIC_RESOURCE,
        {
            "disease": "MONDO:0004979", "mesh": "D001249", "mapping": "skos:exactMatch",
            "topic": "Asthma", "category": "Diagnosis and Tests", "resource": "Lung Function Tests",
            "url": "https://medlineplus.gov/lab-tests/lung-function-tests/", "source": "topics-2026-12-09.zip",
        },
    ),
    "public_summary_sections": (
        PUBLIC_SUMMARY,
        {"symptom_order": 4, "symptom_present": True, "treatment_order": 6, "treatment_present": True,
         "source": "topics-2026-12-09.zip", "attribution": "Source: MedlinePlus, National Library of Medicine"},
    ),
    "genetic_condition_reference": (
        GENETICS_REFERENCE,
        {"topic": "Cystic fibrosis", "omim": "OMIM:219700", "pointer": "db-key pointer",
         "description_present": True, "source": "ghr-summaries-2026-12-10.xml"},
    ),
}


def check_research(database, binary):
    with tempfile.TemporaryDirectory() as temporary:
        copy = Path(temporary) / database.name
        shutil.copyfile(database, copy)
        proofs = {}
        for name, (cypher, expected) in CHECKS.items():
            actual = run_query(binary, copy, cypher)["data"]
            if actual != [expected]:
                raise ValueError(f"{name} did not reproduce the pinned source records: {actual}")
            proofs[name] = actual[0]
    return proofs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path, help="path to the research edition of the portable .rl bundle")
    parser.add_argument("--relate", type=Path, default=RELATE, help="path to the Relate CLI")
    args = parser.parse_args()
    print(json.dumps(check_research(args.database.resolve(), args.relate.resolve()), indent=2))


if __name__ == "__main__":
    main()
