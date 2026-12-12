"""Build the phenotype tool benchmark from the pinned MONDO, HPO and HPOA releases."""

import argparse
from collections import Counter, defaultdict
from itertools import product
import json
from pathlib import Path
import re

from build_graph import RAW, annotations, first, terms
from fetch_sources import ONTOLOGIES, ROOT, SOURCE_HASHES, digest

OUT = ROOT / "data/curated/tool-phenotypes.json"
ARCHIVE = ONTOLOGIES["phenotype.hpoa"]
RELEASE = "2026-09-02"
SOURCE_LABELS = {"OMIM": "OMIM", "ORPHA": "Orphanet", "DECIPHER": "DECIPHER"}
LINK = re.compile(r"skos:exactMatch (OMIM|Orphanet|DECIPHER):([0-9]+)")
EXACT_NAME = re.compile(r'^"([^"\\]+)" EXACT\b')
STATUS = {
    frozenset(): "unknown",
    frozenset({""}): "yes",
    frozenset({"NOT"}): "no",
    frozenset({"", "NOT"}): "conflict",
}

# Include contrast diseases with true rows for the unrecorded target findings.
PANELS = (
    ("MONDO:0012669", "MONDO:0007039", ("HP:0000957", "HP:0009734", "HP:0001067", "HP:0009733")),
    ("MONDO:0012545", "MONDO:0010155", ("HP:0001397", "HP:0001513", "HP:0008064", "HP:0007479")),
    ("MONDO:0007048", "MONDO:0007551", ("HP:0200016", "HP:0001036", "HP:0100792", "HP:0007446")),
    ("MONDO:0010870", "MONDO:0012410", ("HP:0003376", "HP:0002878", "HP:0001638", "HP:0008954")),
    ("MONDO:0009955", "MONDO:0016369", ("HP:0002014", "HP:0001249", "HP:0001029", "HP:0000561")),
    ("MONDO:0010142", "MONDO:0012203", ("HP:0005990", "HP:0030057", "HP:0000853", "HP:0031506")),
)

# Each pair group has a shared positive anchor. One companion appears on
# another Orphanet record and the other has a same-record positive path.
PAIR_GROUPS = (
    ("MONDO:0010535", ("HP:0000969", "HP:0001056"), ("HP:0000969", "HP:0001903")),
    ("MONDO:0010574", ("HP:0000486", "HP:0003198"), ("HP:0000276", "HP:0003198")),
    ("MONDO:0012853", ("HP:0000286", "HP:0000639"), ("HP:0000286", "HP:0000486")),
    ("MONDO:0012864", ("HP:0000717", "HP:0001250"), ("HP:0000717", "HP:0000739")),
    ("MONDO:0013357", ("HP:0001548", "HP:0012531"), ("HP:0001297", "HP:0012531")),
    ("MONDO:0017851", ("HP:0012733", "HP:0200035"), ("HP:0000501", "HP:0012733")),
)

SCOPED = (
    ("MONDO:0012669", "HP:0001067", "ORPHA:137605",
     "Looking only at the Orphanet entry for Legius syndrome, does HPOA list neurofibroma as present?"),
    ("MONDO:0010870", "HP:0001638", "OMIM:600334",
     "On the linked OMIM entry for tibial muscular dystrophy, does HPOA record cardiomyopathy?"),
    ("MONDO:0010142", "HP:0000853", "ORPHA:90673",
     "If I use only the Orphanet record for hypothyroidism due to TSH receptor mutations, is goiter positively annotated in HPOA?"),
    ("MONDO:0007048", "HP:0100792", "OMIM:101900",
     "Does the OMIM entry linked to acrokeratosis verruciformis carry a positive HPOA annotation for acantholysis?"),
)

SINGLE_PROMPTS = (
    'Is “{finding}” recorded as a finding for {disease} in its linked HPOA entries?',
    'I’m checking the HPOA archive for {disease}. Does it list “{finding}” as a feature?',
    'Can I cite the linked HPOA records for {disease} as evidence that “{finding}” is recorded?',
    'For {disease}, does the HPOA archive positively annotate “{finding}”? Check the linked records.',
    'Does “{finding}” have a positive annotation for {disease} in the linked HPOA records?',
)

PAIR_PROMPTS = (
    'For {disease}, is there one linked Orphanet record with positive annotations for both “{left}” and “{right}”?',
    'Can I cite the same Orphanet entry for “{left}” and “{right}” in {disease}? I need both HPOA annotations to be positive.',
    'I’m reviewing {disease}. Do “{left}” and “{right}” both appear as positive findings on a single linked Orphanet record?',
)


def read_archive(subjects):
    files = ("mondo.obo", "hp.obo", "phenotype.hpoa")
    if any(digest(RAW / file) != SOURCE_HASHES[file] for file in files):
        raise ValueError("The benchmark requires the pinned MONDO, HPO and HPOA releases")

    diseases = {}
    links = defaultdict(set)
    for term in terms(RAW / "mondo.obo"):
        key = first(term, "id")
        if key not in subjects or first(term, "is_obsolete") == "true":
            continue
        names = [m[1] for value in term.get("synonym", []) if (m := EXACT_NAME.match(value))]
        diseases[key] = (first(term, "name"), names)
        for value in term.get("property_value", []):
            if match := LINK.fullmatch(value):
                database = match[1].replace("Orphanet", "ORPHA")
                links[f"{database}:{match[2]}"].add(key)
    if diseases.keys() != subjects:
        raise ValueError("A benchmark disease is missing from the pinned MONDO release")

    findings = {
        first(term, "id"): first(term, "name")
        for term in terms(RAW / "hp.obo")
        if first(term, "id").startswith("HP:") and first(term, "is_obsolete") != "true"
    }
    # Include all in-scope findings on the 18 target and contrast diseases.
    # Keep one auditable representative for duplicate same-polarity rows.
    rows = {}
    for raw in annotations(RAW / "phenotype.hpoa"):
        record, finding, qualifier = raw["database_id"], raw["hpo_id"], raw["qualifier"]
        if raw["aspect"] != "P" or qualifier not in {"", "NOT"} or finding not in findings:
            continue
        for disease in sorted(links.get(record, ())):
            rows.setdefault((disease, record, finding, qualifier), raw)
    return diseases, findings, rows


def display_record(source_id, raw):
    database = SOURCE_LABELS[source_id.split(":")[0]]
    name = " ".join(raw["disease_name"].split())
    return f"{database} · {name} ({source_id})"


def corpus(diseases, findings, rows):
    docs, ids = [], {}
    for index, (key, raw) in enumerate(sorted(rows.items()), 1):
        disease, source_id, finding, qualifier = key
        name, alternatives = diseases[disease]
        record = display_record(source_id, raw)
        line = raw["source_line"]
        polarity = "an explicit NOT qualifier" if qualifier == "NOT" else "an empty qualifier (positive)"
        doc_id = f"H{index:04}"
        aliases = list(dict.fromkeys(value for value in alternatives if value.casefold() != name.casefold()))[:8]
        text = (
            f"HPOA lists “{findings[finding]}” for {name} under {record} with {polarity}. "
            f"Phenotype annotation, line {line}. Reference {raw['reference']}."
        )
        if len(text) > 480:
            text = (
                f"HPOA lists “{findings[finding]}” for {name} under record {source_id} with {polarity}. "
                f"Phenotype annotation, line {line}."
            )
        if len(text) > 480:
            raise ValueError(f"Source fact exceeds the document budget at HPOA line {line}")
        docs.append({
            "id": doc_id, "subject": name, "aliases": aliases,
            "record": record, "section": "Findings", "text": text,
            "locator": f"phenotype.hpoa {RELEASE} · {source_id} · line {line}", "url": ARCHIVE,
        })
        ids[key] = doc_id
    return docs, ids


def evidence_for(ids, source=None):
    by_polarity = defaultdict(list)
    for (record, qualifier), doc_id in ids.items():
        if source is None or record == source:
            by_polarity[qualifier].append(doc_id)
    status = STATUS[frozenset(by_polarity)]
    return status, [list(choice) for choice in product(*by_polarity.values())] if by_polarity else []


def question_data(diseases, findings, ids):
    by_pair = defaultdict(dict)
    for (disease, source, finding, qualifier), doc_id in ids.items():
        by_pair[disease, finding][source, qualifier] = doc_id
    questions = []

    def add(question, answer, evidence, category):
        questions.append({
            "id": f"H{len(questions) + 1:02}", "question": question, "answer": answer,
            "evidence": evidence, "category": category,
        })

    for i, (disease, contrast, panel) in enumerate(PANELS):
        for j, (finding, expected) in enumerate(zip(panel, ("yes", "no", "conflict", "unknown"))):
            answer, evidence = evidence_for(by_pair[disease, finding])
            if answer != expected or (answer == "unknown" and not by_pair[contrast, finding]):
                raise ValueError(f"The intended contrast changed for {disease} / {finding}")
            text = SINGLE_PROMPTS[(i + 2 * j) % len(SINGLE_PROMPTS)]
            add(text.format(disease=diseases[disease][0], finding=findings[finding]),
                answer, evidence, "Archive finding")

    for i, (disease, split, shared) in enumerate(PAIR_GROUPS):
        for j, pair in enumerate((split, shared)):
            left, right = [{
                record: doc_id for (record, qualifier), doc_id in by_pair[disease, finding].items()
                if record.startswith("ORPHA:") and qualifier == ""
            } for finding in pair]
            evidence = [[left[record], right[record]] for record in sorted(left.keys() & right.keys())]
            if bool(evidence) != bool(j) or not left or not right:
                raise ValueError(f"The split/control pair changed for {disease} / {pair}")
            text = PAIR_PROMPTS[(i + j) % len(PAIR_PROMPTS)]
            add(text.format(disease=diseases[disease][0], left=findings[pair[0]], right=findings[pair[1]]),
                "yes" if evidence else "unknown", evidence, "Same source record")

    for disease, finding, source, question in SCOPED:
        answer, evidence = evidence_for(by_pair[disease, finding], source)
        umbrella, _ = evidence_for(by_pair[disease, finding])
        if answer not in {"yes", "no"} or umbrella != "conflict":
            raise ValueError(f"Expected the named source to resolve the conflicting {disease} annotation")
        add(question, answer, evidence, "Named source record")
    return questions


def build():
    subjects = {key for target, contrast, _ in PANELS for key in (target, contrast)}
    subjects.update(disease for disease, _, _ in PAIR_GROUPS)
    diseases, findings, rows = read_archive(subjects)
    docs, doc_ids = corpus(diseases, findings, rows)
    questions = question_data(diseases, findings, doc_ids)
    if len(questions) != 40 or len({q["question"] for q in questions}) != 40:
        raise ValueError("Expected 40 distinct archive questions")
    if not 150 <= len(docs) <= 1500 or len({doc["id"] for doc in docs}) != len(docs):
        raise ValueError("Corpus is outside the document and uniqueness budgets")
    if any(re.search(r"\b(?:HP|MONDO|ORPHA|OMIM):\d+", q["question"]) for q in questions):
        raise ValueError("A benchmark question leaks a resolved identifier")
    for q in questions:
        if (not q["evidence"]) != (q["answer"] == "unknown"):
            raise ValueError(f"Evidence grading is inconsistent for {q['id']}")
    return {"docs": docs, "questions": questions}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=OUT)
    parser.add_argument("--check", action="store_true", help="Rebuild in memory and compare with the saved corpus")
    args = parser.parse_args()
    data = build()
    serial = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    if args.check:
        if args.out.read_text(encoding="utf-8") != serial:
            raise ValueError("Saved phenotype corpus does not match the pinned archive")
    else:
        args.out.write_text(serial, encoding="utf-8")
    print(f"{len(data['docs'])} documents; {len(data['questions'])} questions; "
          f"{dict(Counter(q['answer'] for q in data['questions']))}")


if __name__ == "__main__":
    main()
