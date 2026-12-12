"""Export reviewed DDXPlus question subjects for a separate graph import."""

import argparse
from collections import defaultdict
import csv
import json
from pathlib import Path
import re

from build_graph import DERIVED, RAW, query, terms
from fetch_sources import DDXPLUS, ONTOLOGIES, SOURCE_HASHES, digest


DEFAULT_GRAPH = DERIVED / "medicine-demo.rl"
DEFAULT_PREFIX = DERIVED / "expanded-findings"
DDX = RAW / "ddxplus/release_evidences.json"
HPO = RAW / "hp.obo"

# Each entry requires the complete reviewed question and one unique exact HPO
# name or synonym. The edge indexes the question's subject for navigation.
REVIEWED = {
    "E_50": ("Have you had significantly increased sweating?", "Increased sweating", "HP:0000975"),
    "E_97": ("Do you have a sore throat?", "Sore throat", "HP:0033050"),
    "E_103": ("Have you lost your sense of smell?", "Loss of smell", "HP:0000458"),
    "E_159": ("Did you lose consciousness?", "Loss of consciousness", "HP:0007185"),
    "E_214": ("Have you noticed a wheezing sound when you exhale?", "Wheezing", "HP:0030828"),
}

IMPORT = """
UNWIND $rows AS row
MATCH (q:Evidence {id:row.evidence_id, question:row.question_en, response_type:'B',
                   group_code:row.group_code, antecedent:false}),
      (p:Phenotype {id:row.hpo_id, name:row.hpo_label})
MERGE (q)-[r:ASKS_ABOUT]->(p)
ON CREATE SET r.method = row.method, r.question_en = row.question_en,
    r.question_fr = row.question_fr, r.ddx_source = row.ddx_source,
    r.ddx_pointer = row.ddx_pointer, r.ddx_sha256 = row.ddx_sha256,
    r.hpo_source = row.hpo_source, r.hpo_sha256 = row.hpo_sha256,
    r.hpo_release = row.hpo_release, r.hpo_term_line = row.hpo_term_line,
    r.exact_name = row.exact_name, r.hpo_statement = row.hpo_statement,
    r.scope = row.scope
RETURN q.id AS evidence, p.id AS finding ORDER BY evidence
""".strip()


def check_sources():
    for path in (DDX, HPO):
        if digest(path) != SOURCE_HASHES[path.name]:
            raise ValueError(f"Unexpected checksum for {path.name}")


def exact_names():
    index = defaultdict(dict)
    for term in terms(HPO):
        identifier = term.get("id", [""])[0]
        if term.get("is_obsolete") == ["true"] or not identifier.startswith("HP:"):
            continue
        name = term["name"][0]
        line = term["source_line"][0]
        index[name.casefold()][identifier] = (name, line, "name: " + name)
        for synonym in term.get("synonym", []):
            match = re.match(r'^"([^"]+)" EXACT\b(?! DEPRECATED)', synonym)
            if match:
                index[match[1].casefold()].setdefault(identifier, (name, line, "synonym: " + synonym))
    return index


def audited_rows(graph):
    check_sources()
    source = json.loads(DDX.read_text(encoding="utf-8"))
    names = exact_names()
    with HPO.open(encoding="utf-8") as stream:
        release = next(line.removeprefix("data-version:").strip() for line in stream
                       if line.startswith("data-version:"))
    evidence = {row["id"]: row for row in query(graph, """
        MATCH (e:Evidence) WHERE e.id IN $ids
        RETURN e.id AS id, e.question AS question, e.group_code AS group,
               e.antecedent AS antecedent, e.response_type AS response
        """, {"ids": list(REVIEWED)})}
    phenotypes = {row["id"]: row["name"] for row in query(graph, """
        MATCH (p:Phenotype) WHERE p.id IN $ids RETURN p.id AS id, p.name AS name
        """, {"ids": [review[2] for review in REVIEWED.values()]})}
    linked = defaultdict(set)
    for row in query(graph, "MATCH (q:Evidence)-[:ASKS_ABOUT]->(p:Phenotype) RETURN q.id AS evidence,p.id AS phenotype"):
        linked[row["evidence"]].add(row["phenotype"])
    rows = []
    for key, (question, phrase, identifier) in REVIEWED.items():
        item = source[key]
        expected = {"id": key, "question": question, "group": key, "antecedent": False, "response": "B"}
        if item["question_en"] != question or item["data_type"] != "B" or item["code_question"] != key \
                or item["is_antecedent"] is not False or evidence.get(key) != expected:
            raise ValueError(f"Pinned and graph evidence disagree for {key}")
        exact = names[phrase.casefold()]
        if exact.keys() != {identifier}:
            raise ValueError(f"HPO phrase is missing or ambiguous for {key}: {phrase}")
        name, line, statement = exact[identifier]
        if phenotypes.get(identifier) != name:
            raise ValueError(f"Graph phenotype differs from the pinned label for {identifier}")
        if linked[key] and linked[key] != {identifier}:
            raise ValueError(f"{key} has a different existing question-subject link")
        rows.append({
            "evidence_id": key, "question_en": question, "question_fr": item["question_fr"],
            "group_code": item["code_question"], "response_type": item["data_type"],
            "is_antecedent": item["is_antecedent"],
            "method": "reviewed question subject; unique HPO exact name or synonym",
            "scope": "Question subject only; retain full DDXPlus wording and response context",
            "hpo_id": identifier, "hpo_label": name, "exact_name": phrase,
            "hpo_statement": statement, "hpo_term_line": line, "hpo_release": release,
            "hpo_source": ONTOLOGIES["hp.obo"], "hpo_sha256": SOURCE_HASHES["hp.obo"],
            "ddx_source": f"{DDXPLUS}/{DDX.name}", "ddx_pointer": "/" + key,
            "ddx_sha256": SOURCE_HASHES[DDX.name],
        })
    return rows, sum(identifier in linked[key] for key, (_, _, identifier) in REVIEWED.items())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--graph", type=Path, default=DEFAULT_GRAPH)
    parser.add_argument("--out", type=Path, default=DEFAULT_PREFIX, help="Path prefix for the three export files")
    args = parser.parse_args()
    rows, already_present = audited_rows(args.graph)
    json_path = args.out.with_suffix(".json")
    json_path.write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    with args.out.with_suffix(".tsv").open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, rows[0].keys(), delimiter="\t")
        writer.writeheader()
        writer.writerows(rows)
    args.out.with_suffix(".cypher").write_text(IMPORT + "\n", encoding="utf-8")
    print(f"Verified {len(rows)} reviewed links ({already_present} already in the input graph). No graph changes.")
    for row in rows:
        print(f"{row['evidence_id']} → {row['hpo_id']} {row['hpo_label']} · {row['hpo_statement']}")
    print(f"Bind the JSON array {json_path} as rows and run {args.out.with_suffix('.cypher')} on the target copy.")


if __name__ == "__main__":
    main()
