"""Audit a saved lookup run without loading any models, databases or source downloads."""
import argparse
from collections import Counter, defaultdict
import json
from math import isfinite
from pathlib import Path
import re

from benchmark_lookup import ROOT, digest, queries, questions, selected, summarize
from build_graph import RAW, annotations, terms
from ddxplus import evidence_tokens, patient_records


def raw_keys(items):
    """Check the 20 count and annotation keys without querying either engine or the import CSVs."""
    groups = defaultdict(list)
    for item in items:
        groups[item["topic"]].append((item["inputs"], item["expected"]))
    wanted = dict(pair for pair, _ in groups["Synthetic training counts"])
    counts = Counter()
    for row in patient_records(RAW / "ddxplus/train.csv"):
        key = row["PATHOLOGY"]
        if key in wanted and wanted[key] in evidence_tokens(row):
            counts[key] += 1
    for (key, _), answer in groups["Synthetic training counts"]:
        assert counts[key] == int(answer), key

    hp = {t["id"][0]: t["name"][0] for t in terms(RAW / "hp.obo") if t.get("name")}
    records = defaultdict(set)
    names = {}
    for term in terms(RAW / "mondo.obo"):
        identifier = term["id"][0]
        if not identifier.startswith("MONDO:") or term.get("is_obsolete") == ["true"]:
            continue
        names[identifier] = term["name"][0]
        for prop in term.get("property_value", []):
            if match := re.fullmatch(r"skos:exactMatch (OMIM|Orphanet|DECIPHER):([0-9]+)", prop):
                records[identifier].add(match[1].replace("Orphanet", "ORPHA") + ":" + match[2])
    findings = defaultdict(set)
    for row in annotations(RAW / "phenotype.hpoa"):
        findings[row["database_id"], row["aspect"], row["qualifier"]].add(row["hpo_id"])
    for topic, aspect, qualifier in (("Inheritance annotations", "I", ""), ("Positive annotations", "P", ""),
                                     ("Explicit negative annotations", "P", "NOT")):
        for (key,), answer in groups[topic]:
            assert answer in {hp.get(k) for ref in records[key] for k in findings[ref, aspect, qualifier]}, key
    for keys, answer in groups["Two findings together"]:
        assert any(set(keys) <= findings[ref, "P", ""] for key in records if names[key] == answer
                   for ref in records[key]), answer


def check(report):
    items = report["questions"]
    assert len(items) == report["count"] == 100
    assert report["families"] == len(report["queries"]) == 25
    assert report["queries"] == queries()
    assert report["environment"]["fixtureSha256"] == digest(Path(__file__).with_name("benchmark_cases.py"))
    assert Counter(q["choices"].index(q["expected"]) for q in items) == Counter({i: 25 for i in range(4)})
    assert len({db for q in items for db in q["sources"]}) == report["sqliteFiles"]
    assert sum(len(q["sources"]) > 1 for q in items) == report["crossSource"]
    assert sum(q["hops"] >= 2 for q in items) == report["multiHop"]
    assert sum(q["sameValues"] for q in items) == report["sameValues"]
    for q, case in zip(items, questions()):
        assert all(q[k] == v for k, v in case.items() if k != "results"), q["id"]
        assert selected(q, []) is None and selected(q, q["choices"]) is None
        assert selected(q, [q["expected"]]) == q["expected"]
        r = q["results"]
        assert set(r) == {"relate", "sqlite", "model"}
        for output in r.values():
            assert output["correct"] == (output["answer"] == q["expected"])
            assert output["answer"] in [None, *q["choices"]]
            assert 0 < output["ms"] and isfinite(output["ms"])
        assert r["relate"]["statements"] == 1
        assert 1 <= r["sqlite"]["statements"] <= len(report["queries"][q["family"]]["sql"])
        if q["sameValues"]:
            for key in ("uniqueValues", "answer"):
                assert r["relate"][key] == r["sqlite"][key]
        rotations = r["model"]["rotations"]
        assert rotations[0] == r["model"]["answer"] and len(rotations) == 4
        assert all(a in [None, *q["choices"]] for a in rotations)
    assert {e["id"] for e in report["engines"]} == {"relate", "sqlite", "model"}
    for e in report["engines"]:
        assert e == summarize(items, e["id"], e["name"], e["details"])
    order = report["orderCheck"]
    all_answers = [q["results"]["model"]["rotations"] for q in items]
    assert order["sameAnswer"] == sum(len(set(row)) == 1 for row in all_answers)
    correct = [[v == q["expected"] for v in row] for q, row in zip(items, all_answers)]
    assert order["correctByRotation"] == list(map(sum, zip(*correct)))
    assert order["alwaysCorrect"] == sum(map(all, correct))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", nargs="?", type=Path, default=ROOT / "demo/benchmark.json")
    parser.add_argument("--raw", action="store_true", help="Also verify 20 keys against raw source releases")
    args = parser.parse_args()
    report = json.loads(args.run.read_text())
    check(report)
    print("Checked 100 questions, query templates, recorded answers, timings and option rotations.")
    if args.raw:
        raw_keys(report["questions"])
        print("Checked 20 keys against the DDXPlus training CSV and HPO, HPOA and MONDO releases.")
