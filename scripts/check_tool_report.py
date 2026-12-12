"""Audit a saved tool benchmark without running a model or a database."""

import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from math import isclose, isfinite
from pathlib import Path

from tool_score import score


ROOT = Path(__file__).resolve().parents[1]
REVIEWERS = {"M": ("medicines", 40), "H": ("phenotypes", 40), "P": ("packs", 20)}
FIELDS = ("id", "subject", "record", "section", "text", "locator", "url")


def require(test, message):
    if not test:
        raise ValueError(message)


def json_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"Duplicate JSON key {key!r}")
        result[key] = value
    return result


def read(path):
    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=json_object)


def digest(value):
    return sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def unique(values, label):
    require(isinstance(values, list), f"{label} must be a list")
    require(len(values) == len(set(values)), f"Duplicate {label}")
    return set(values)


def counts(value):
    return type(value) is int and value >= 0


def measure(value):
    return type(value) in (int, float) and isfinite(value) and value >= 0


def corpus(report):
    protocol = read(ROOT / ("data/curated/clinical-protocol.json" if report.get("clinical") else "data/curated/tool-protocol.json"))
    require(all(report.get(key) == value for key, value in protocol.items()), "Frozen protocol mismatch")
    for name, expected in protocol["files"].items():
        require(sha256((ROOT / "scripts" / name).read_bytes()).hexdigest() == expected, "Protocol implementation changed")
    if report.get("portableReport"):
        require(digest(report["questions"]) == protocol["questionHash"], "Portable question key mismatch")
        require(digest(report["docs"]) == report["portableReport"]["passageHash"], "Portable passages changed")
        print("Teaching copy checks the saved run and excerpt hashes. Regenerate the research fixtures for a source audit.")
        return report["docs"], {doc for q in report["questions"] for group in q["evidence"] for doc in group}
    docs, questions = {}, []
    for prefix, (source, size) in REVIEWERS.items():
        data = read(ROOT / "data/curated" / f"tool-{source}.json")
        ids = unique([q["id"] for q in data["questions"]], f"{prefix} question IDs")
        require(ids == {f"{prefix}{i:02d}" for i in range(1, size + 1)}, f"Unexpected {prefix} question IDs")
        questions.extend(data["questions"])
        for doc in data["docs"]:
            key = doc["id"]
            require(key.startswith(prefix) and key not in docs, f"Invalid or duplicate passage ID {key}")
            require(all(isinstance(doc[k], str) and doc[k].strip() for k in FIELDS) and
                    doc["url"].startswith("https://"), f"Incomplete source provenance for {key}")
            docs[key] = {k: doc[k] for k in (*FIELDS, "aliases")}
    if report.get("clinical"):
        fixture = read(ROOT / "data/curated/clinical-cases.json")
        questions = fixture["questions"]
        require(len(questions)==100 and report["provenance"] == fixture["provenance"], "Case sources changed")
    unique([" ".join(q["question"].casefold().split()) for q in questions], "question text")
    require(report["questions"] == questions and report["questionHash"] == digest(questions), "Question inputs changed")
    require(report["corpusSize"] == len(docs) and report["corpusHash"] == digest(docs), "Corpus inputs changed")
    gold = set()
    for q in questions:
        groups = [frozenset(unique(group, f"{q['id']} evidence IDs")) for group in q["evidence"]]
        unique(groups, f"{q['id']} evidence groups")
        gold.update(doc for group in groups for doc in group)
    require(gold <= docs.keys(), "Unknown passage ID in the evidence key")
    return docs, gold


def check_row(row, docs, max_calls, top_k):
    name = "/".join(row[k] for k in ("model", "backend", "id"))
    backend = row["backend"]
    lookups, usage = row["searches"], row["usage"]
    hits = unique(row["hits"], f"{name} retrieval hits")
    unique(row["citations"], f"{name} citations")
    require(hits <= docs.keys(), f"{name} retrieved unknown passage IDs")
    require(counts(row["turns"]) and 1 <= row["turns"] <= max_calls + 1, f"{name} invalid turn count")
    require(counts(row["calls"]) and len(lookups) <= min(row["calls"], max_calls), f"{name} invalid search count")
    if not row["error"]:
        require(row["calls"] == len(lookups) == row["turns"] - 1, f"{name} call and turn counts disagree")
        require(backend == "none" or lookups, f"{name} missing required search")
    if backend == "none":
        require(not lookups and not hits and row["args"] is None and row["turns"] == 1,
                f"{name} closed-book run has search data")
    combined = []
    for lookup in lookups:
        args = lookup["args"]
        require(set(args) == {"subject", "terms"} and all(isinstance(v, str) and len(v) <= 230 for v in args.values())
                and args["subject"].strip(), f"{name} invalid search arguments")
        unique(lookup["hits"], f"{name} search results")
        require(len(lookup["hits"]) <= top_k and measure(lookup["ms"]), f"{name} invalid search results or timing")
        require(type(lookup["statements"]) is int and lookup["statements"] == int(backend in ("relate", "sqlite")),
                f"{name} invalid per-search statement count")
        combined.extend(lookup["hits"])
    if lookups:
        require(row["args"] == lookups[0]["args"], f"{name} recorded first search differs")
    elif not row["error"]:
        require(row["args"] is None, f"{name} has arguments for a nonexistent search")
    require(row["hits"] == list(dict.fromkeys(combined)), f"{name} hits differ from the search trace")
    require(row["statements"] == sum(x["statements"] for x in lookups) and
            isclose(row["dbMs"], sum(x["ms"] for x in lookups), abs_tol=1e-8), f"{name} database totals disagree")

    responses = 0
    for attempt in usage:
        status = attempt["status"]
        require(status == "network" or type(status) is int and 100 <= status <= 599, f"{name} invalid usage status")
        if status == 200:
            responses += 1
            require(all(counts(attempt[k]) for k in ("input", "output", "reasoning")) and
                    measure(attempt["usd"]), f"{name} invalid token usage")
        else:
            require(not any(k in attempt for k in ("input", "output", "usd")), f"{name} unsuccessful request has billed usage")
        require("ms" not in attempt or measure(attempt["ms"]), f"{name} invalid response timing")
        require("reserved" not in attempt or measure(attempt["reserved"]), f"{name} invalid reserved cost")
    require(responses <= row["turns"] and len(usage) <= 3 * row["turns"], f"{name} usage attempts exceed turns")
    if not row["error"]:
        require(responses == row["turns"], f"{name} successful run has incomplete usage")
    require(all(row[k] == sum(u.get(k, 0) for u in usage) for k in ("input", "output")) and
            isclose(row["usd"], sum(u.get("usd", 0) for u in usage), abs_tol=1e-12), f"{name} usage totals disagree")


def audit(report, partial):
    docs, expected_docs = corpus(report)
    models = unique(report["models"], "model names")
    backends = unique(report["backends"], "backend names")
    require(len(models) == 2 and backends == {"relate", "sqlite", "vector", "none"}, "Unexpected benchmark arms")
    questions, rows = report["questions"], report["rows"]
    planned = {(m, b, q["id"]) for q in questions for m in models for b in backends}
    observed = unique([(row["model"], row["backend"], row["id"]) for row in rows], "run keys")
    require(observed <= planned and report["total"] == len(planned), "Run keys or planned totals differ")
    missing = planned - observed
    params = report["parameters"]
    require(params["maxCalls"] == 3 and params["topK"] == 4, "Unexpected search limits")
    for row in rows:
        check_row(row, docs, params["maxCalls"], params["topK"])
        expected_docs.update(row["hits"])
    required = {key: {k: docs[key][k] for k in FIELDS} for key in expected_docs}
    require(report["docs"] == required, "Saved passage provenance differs from retrieved and keyed source passages")

    graded = [row.copy() for row in rows]
    require(report["scores"] == score(questions, graded), "Saved scores disagree with recomputation")
    require(all(original.get(key) is current[key] for original, current in zip(rows, graded)
                for key in ("correct", "verified")), "Saved row grades disagree with recomputation")

    print(f"{len(rows)}/{len(planned)} runs · {len(missing)} missing · {len(required)} checked passage references")
    errors = Counter(row["error"] for row in rows if row["error"])
    print(f"Recorded errors: {sum(errors.values())}", dict(errors))
    provider_counts = Counter(attempt.get("provider") or "unreported" for row in rows for attempt in row["usage"]
                              if attempt["status"] == 200)
    overlaps = sum(attempt["reasoning"] > attempt["output"] for row in rows for attempt in row["usage"]
                   if attempt["status"] == 200)
    print(f"Successful response providers: {dict(provider_counts)}")
    if overlaps:
        print(f"Provider reported reasoning above completion tokens in {overlaps} responses. Billing uses reported completion totals.")
    invalid = sum(cite not in row["hits"] for row in rows for cite in row["citations"])
    print(f"Citations absent from the run's retrieval results: {invalid}")
    for prefix, (source, size) in REVIEWERS.items():
        if report.get("clinical"):
            prefix = "C"+prefix
            size = sum(q["id"].startswith(prefix) for q in questions)
        print(f"\n{prefix} · {source} ({size} questions)")
        block = [row.copy() for row in rows if row["id"].startswith(prefix)]
        scores = {(s["model"], s["backend"]): s for s in score(questions, block)}
        for model in report["models"]:
            for backend in report["backends"]:
                s = defaultdict(int, scores.get((model, backend), {}))
                print(f"  {model} {backend}: {s['n']}/{size} runs, {size - s['n']} missing, {s['errors']} errors, "
                      f"{s['correct']} correct, {s['verified']} verified, {s['abstained']}/{s['unknown']} correct abstentions, "
                      f"{s['unsupported']} unsupported")
    require(partial or not missing, "The report is incomplete. Use --partial to audit a checkpoint.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--path", type=Path, default=ROOT / "demo/tool-evaluation.json", help="Saved tool report JSON")
    parser.add_argument("--partial", action="store_true", help="Allow missing trials in a checkpoint")
    args = parser.parse_args()
    try:
        audit(read(args.path), args.partial)
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.exit(1, f"Audit failed: {error}\n")


if __name__ == "__main__":
    main()
