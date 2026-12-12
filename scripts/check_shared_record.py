"""Audit 12 same-record Orphanet questions against SQLite and the live API."""

import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import re
import sqlite3
from urllib.request import ProxyHandler, build_opener


ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "data/curated/tool-phenotypes.json"
PATHS = ROOT / "demo/path-evaluation.json"
EVALUATION = ROOT / "demo/tool-evaluation.json"
QUESTION_IDS = tuple(f"H{number}" for number in range(25, 37))
RECORD = re.compile(r"Orphanet · .+ \((ORPHA:\d+)\)")
LOCATOR = re.compile(r"phenotype\.hpoa \d{4}-\d{2}-\d{2} · (ORPHA:\d+) · line (\d+)")
POLARITY = {"an empty qualifier (positive)": "", "an explicit NOT qualifier": "NOT"}

POOL = """
    SELECT a.record_id, a.line, b.record_id, b.line, a.doc_id, b.doc_id
    FROM annotation a JOIN annotation b ON a.disease = b.disease
    WHERE a.disease = :disease AND a.finding = :first AND b.finding = :second
      AND a.qualifier = '' AND b.qualifier = ''
"""
SHARED = POOL + " AND a.record_id = b.record_id"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def unpack(doc):
    record = RECORD.fullmatch(doc["record"])
    if not record:
        return None
    record_id = record[1]
    subject = doc["subject"]
    locator = LOCATOR.fullmatch(doc["locator"])
    alternatives = f"{re.escape(doc['record'])}|record {re.escape(record_id)}"
    description = re.fullmatch(
        rf"HPOA lists “(.+)” for {re.escape(subject)} under (?:{alternatives}) "
        r"with (an empty qualifier \(positive\)|an explicit NOT qualifier)\. "
        r"Phenotype annotation, line (\d+)\.(?: Reference .+\.)?",
        doc["text"],
    )
    if not locator or not description or (locator[1], locator[2]) != (record_id, description[3]):
        raise ValueError(f"Record or qualifier metadata disagrees for {doc['id']}")
    return subject, description[1], record_id, POLARITY[description[2]], int(locator[2]), doc["id"]


def question_map(questions, examples):
    by_id = {question["id"]: question for question in questions}
    mapping = {}
    for question_id in QUESTION_IDS:
        question = by_id[question_id]
        words = question["question"]
        findings = re.findall(r"“([^”]+)”", words)
        matches = [
            (index, example) for index, example in enumerate(examples[:12])
            if re.search(r"(?<!\w)" + re.escape(example["disease"]["name"]) + r"(?!\w)", words)
            and sorted(finding["name"] for finding in example["findings"]) == sorted(findings)
        ]
        if question["category"] != "Same source record" or len(matches) != 1:
            raise ValueError(f"Could not match exact disease and findings for {question_id}")
        mapping[question_id] = (question, *matches[0])
    if {index for _, index, _ in mapping.values()} != set(range(12)):
        raise ValueError("The questions no longer map one to one to path examples 0–11")
    return mapping


def local_rows(db, example):
    params = {
        "disease": example["disease"]["name"],
        "first": example["findings"][0]["name"],
        "second": example["findings"][1]["name"],
    }
    return db.execute(POOL, params).fetchall(), db.execute(SHARED, params).fetchall()


def live_rows(opener, port, index, example):
    url = f"http://127.0.0.1:{port}/api/path-verify?example={index}"
    with opener.open(url, timeout=12) as response:
        data = json.load(response)
    expected = {
        "disease": example["disease"]["id"],
        "first": example["findings"][0]["id"],
        "second": example["findings"][1]["id"],
    }
    results = []
    for mode in ("pooled", "strict"):
        if data[mode]["params"] != expected:
            raise ValueError(f"Live {mode} query used the wrong identifiers for example {index}")
        results.append({
            (row["leftId"], row["leftLine"], row["rightId"], row["rightLine"])
            for row in data[mode]["rows"]
        })
    pooled, strict = results
    if strict != {row for row in pooled if row[0] == row[2]}:
        raise ValueError(f"Live strict query does not match its pooled same-record rows for example {index}")
    return pooled, strict


def compare_lines(question_id, mode, local, live):
    pairs = lambda rows: {(left, right) for left, _, right, _ in rows}
    if pairs(local) != pairs(live) or not local <= live:
        raise ValueError(f"{question_id} {mode} mismatch; only SQLite {sorted(local - live)}, only live {sorted(live - local)}")
    # The text corpus keeps a representative per finding, polarity and source
    # record. The graph can retain additional positive lines for the same IDs.
    extra = live - local
    if extra:
        print(f"  {mode} has additional live line tuples on the same record IDs {sorted(extra)}")
    return not extra


def check_paths(fixture, mapping, port):
    opener = build_opener(ProxyHandler({}))
    records = [row for doc in fixture["docs"] if (row := unpack(doc)) is not None]
    observed = {}
    exact_lines = Counter()
    with sqlite3.connect(":memory:") as db:
        db.execute("""CREATE TABLE annotation (
            disease TEXT NOT NULL, finding TEXT NOT NULL, record_id TEXT NOT NULL,
            qualifier TEXT NOT NULL CHECK (qualifier IN ('','NOT')), line INTEGER NOT NULL,
            doc_id TEXT PRIMARY KEY
        )""")
        db.executemany("INSERT INTO annotation VALUES (?,?,?,?,?,?)", records)
        for question_id, (question, index, example) in mapping.items():
            pooled, strict = local_rows(db, example)
            if not pooled or bool(strict) != example["together"]:
                raise ValueError(f"{question_id} does not reproduce the pinned split or shared status")
            proof = {frozenset(row[4:]) for row in strict}
            if proof != {frozenset(group) for group in question["evidence"]}:
                raise ValueError(f"{question_id} frozen citations do not equal the SQL evidence sets")
            observed[question_id] = "yes" if strict else "no"
            names = " / ".join(finding["name"] for finding in example["findings"])
            print(f"{question_id} · example {index} · {example['disease']['name']} · {names} · "
                  f"{'shared' if strict else 'split'}")
            live_pooled, live_strict = live_rows(opener, port, index, example)
            for mode, sql_rows, api_rows in (("pooled", pooled, live_pooled), ("strict", strict, live_strict)):
                local = {row[:4] for row in sql_rows}
                exact_lines[mode] += compare_lines(question_id, mode, local, api_rows)
                print(f"  {mode}: {sorted(local)}")
    print(f"SQLite loaded {len(records)} exact Orphanet passages. Record IDs agreed for all {len(mapping)} cases. "
          f"Exact line tuples agreed for {exact_lines['pooled']}/{len(mapping)} pooled and "
          f"{exact_lines['strict']}/{len(mapping)} strict queries.")
    return observed


def score_existing(evaluation, mapping, observed):
    recorded_questions = {question["id"]: question for question in evaluation["questions"]}
    for question_id, (question, _, _) in mapping.items():
        if recorded_questions[question_id] != question:
            raise ValueError(f"{question_id} differs from the saved benchmark")
        if question["answer"] != ("yes" if observed[question_id] == "yes" else "unknown"):
            raise ValueError(f"{question_id} has an unexpected frozen grading policy")
    groups = defaultdict(Counter)
    seen = set()
    for row in evaluation["rows"]:
        question_id = row["id"]
        if question_id not in mapping:
            continue
        key = row["model"], row["backend"], question_id
        if key in seen:
            raise ValueError(f"Duplicate benchmark row for {key}")
        seen.add(key)
        counts = groups[key[:2]]
        frozen_answer = mapping[question_id][0]["answer"]
        existence_answer = observed[question_id]
        split = existence_answer == "no"
        answer = row["answer"] if not row.get("error") else None
        counts["runs"] += 1
        counts["frozen"] += answer == frozen_answer
        counts["existence"] += answer == existence_answer
        counts["either"] += answer in {frozen_answer, existence_answer}
        if split:
            counts["split"] += 1
            counts[f"split_{answer}"] += 1
    if not groups:
        raise ValueError("The saved evaluation has no matching runs")
    total = Counter()
    print("\nFrozen key, bounded record-existence key, and sensitivity accepting either split answer")
    print("Model / backend | frozen | existence | either | split predictions")
    for (model, backend), counts in sorted(groups.items()):
        print_scores(f"{model} / {backend}", counts)
        total.update(counts)
    print_scores("All observed runs", total)


def print_scores(label, counts):
    n = counts["runs"]
    outcomes = ", ".join(f"{status}={counts['split_' + status]}" for status in ("no", "unknown", "yes", "conflict"))
    if counts["split_None"]:
        outcomes += f", errors={counts['split_None']}"
    print(f"{label} | {counts['frozen']}/{n} | {counts['existence']}/{n} | {counts['either']}/{n} | "
          f"{outcomes} across {counts['split']} split runs")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=4178, help="Port of the running localhost MedGraph server")
    parser.add_argument("--evaluation", type=Path, default=EVALUATION)
    args = parser.parse_args()
    fixture = read_json(FIXTURE)
    mapping = question_map(fixture["questions"], read_json(PATHS)["examples"])
    observed = check_paths(fixture, mapping, args.port)
    score_existing(read_json(args.evaluation), mapping, observed)


if __name__ == "__main__":
    main()
