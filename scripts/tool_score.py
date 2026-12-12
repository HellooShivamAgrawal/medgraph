"""Score saved tool-study runs against independently prepared evidence keys."""

from collections import defaultdict
from math import ceil, fsum, isfinite
from statistics import median


ANSWERS = frozenset({"yes", "no", "unknown", "conflict"})
COUNTS = ("input", "output", "calls", "turns", "statements")
METRICS = (
    "correct", "verified", "abstained", "unknown", "unsupported", "cited", "validCitations",
    "evidenceNeeded", "covered", "retrieved", "errors",
)


def _ids(values, context, allow_blank=False):
    if not isinstance(values, list) or any(
        not isinstance(value, str) or (not allow_blank and not value.strip()) for value in values
    ):
        raise ValueError(f"{context} must be a list of string IDs")
    return values


def _gold(questions):
    entries = {}
    for question in questions:
        question_id = question["id"]
        context = f"question {question_id}"
        if not isinstance(question_id, str) or not question_id.strip() or question_id in entries:
            raise ValueError(f"Empty or duplicate question ID: {question_id}")
        answer = question["answer"]
        if not isinstance(answer, str) or answer not in ANSWERS:
            raise ValueError(f"{context} has an invalid answer key")
        evidence = question["evidence"]
        if not isinstance(evidence, list):
            raise ValueError(f"{context} evidence must be a list of sufficient sets")
        alternatives = tuple(frozenset(_ids(group, context + " evidence")) for group in evidence)
        if any(not group for group in alternatives) or (answer != "unknown" and not alternatives):
            raise ValueError(f"{context} has an empty sufficient evidence set")
        entries[question_id] = (answer, alternatives)
    return entries


def _validate_row(row, entries):
    model, backend, question_id = row["model"], row["backend"], row["id"]
    if not all(isinstance(value, str) and value.strip() for value in (model, backend, question_id)):
        raise ValueError("A run has an empty model, backend or question ID")
    context = f"{model}/{backend}/{question_id}"
    if question_id not in entries:
        raise ValueError(f"{context} references an unknown question")
    error = row.get("error")
    answer = row.get("answer")
    if error is not None and (not isinstance(error, str) or not error.strip()):
        raise ValueError(f"{context} error must be a nonempty string or null")
    if not (isinstance(answer, str) and answer in ANSWERS) and (error is None or answer is not None):
        raise ValueError(f"{context} has an invalid answer")
    _ids(row["citations"], context + " citations", allow_blank=True)
    _ids(row["hits"], context + " retrieval hits")
    for count in COUNTS:
        if type(row[count]) is not int or row[count] < 0:
            raise ValueError(f"{context} {count} must be a nonnegative integer")
    for number in ("ms", "dbMs", "usd"):
        value = row.get(number)
        if value is None and number == "dbMs":
            continue
        if type(value) not in (int, float) or not isfinite(value) or value < 0:
            raise ValueError(f"{context} {number} must be a finite nonnegative number")
    args = row.get("args")
    if args is not None and (not isinstance(args, dict) or
                            any(not isinstance(args.get(key), str) for key in ("subject", "terms"))):
        raise ValueError(f"{context} has invalid search arguments")
    return model, backend, question_id


def _measure(row, expected, alternatives):
    failed = row.get("error") is not None
    correct = not failed and row["answer"] == expected
    tool = row["backend"] != "none"
    args = row.get("args") or {}
    real_search = (tool and not failed and row["calls"] >= 1
                   and bool(args.get("subject", "").strip()) and row.get("dbMs") is not None)
    hits = set(row["hits"]) if tool else set()
    citations = row["citations"]
    citations_retrieved = set(citations) & hits
    gold_ids = frozenset().union(*alternatives)
    valid = sum(doc_id in gold_ids and doc_id in hits for doc_id in citations)
    retrieved = any(group <= hits for group in alternatives)
    covered = any(group <= citations_retrieved for group in alternatives)
    if alternatives:
        verified = correct and tool and covered and valid == len(citations)
    else:
        verified = correct and real_search and not citations
    return {
        "correct": correct, "verified": verified, "abstained": correct and expected == "unknown",
        "unknown": expected == "unknown", "unsupported": not failed and row["answer"] != "unknown" and not (correct and covered),
        "cited": len(citations), "validCitations": valid, "evidenceNeeded": bool(alternatives),
        "covered": covered, "retrieved": retrieved, "errors": failed,
    }


def _p95(values):
    ordered = sorted(values)
    return ordered[ceil(0.95 * len(ordered)) - 1] if ordered else None


def score(questions, rows):
    """Return grouped counts and costs, and add boolean grades to the input rows.

    Missing runs do not contribute to the denominator. Recorded errors do.
    Retrieval recall counts evidence-needed runs that retrieved at least one
    whole acceptable support set. Undefined ratios are returned as None.
    """
    entries = _gold(questions)
    groups = defaultdict(list)
    observed = set()
    for row in rows:
        model, backend, question_id = _validate_row(row, entries)
        key = (model, backend, question_id)
        if key in observed:
            raise ValueError(f"Duplicate run: {model}/{backend}/{question_id}")
        observed.add(key)
        groups[model, backend].append((row, _measure(row, *entries[question_id])))

    scores = []
    for (model, backend), members in sorted(groups.items()):
        summary = {"model": model, "backend": backend, "n": len(members)}
        summary.update({metric: sum(grade[metric] for _, grade in members) for metric in METRICS})
        summary.update({field: sum(row[field] for row, _ in members) for field in COUNTS})
        elapsed = [row["ms"] for row, _ in members]
        db_elapsed = [row["dbMs"] for row, _ in members
                      if backend != "none" and row["calls"] >= 1 and row.get("dbMs") is not None]
        cost = fsum(row["usd"] for row, _ in members)
        summary.update(
            usd=cost, medianMs=median(elapsed), p95Ms=_p95(elapsed),
            dbMs=fsum(db_elapsed), medianDbMs=median(db_elapsed) if db_elapsed else None,
            p95DbMs=_p95(db_elapsed),
            usdPerVerified=cost / summary["verified"] if summary["verified"] else None,
            retrievalRecall=summary["retrieved"] / summary["evidenceNeeded"] if summary["evidenceNeeded"] else None,
        )
        scores.append(summary)
        for row, grade in members:
            row.update(correct=grade["correct"], verified=grade["verified"])
    return scores


def _self_test():
    questions = [
        {"id": "1", "answer": "yes", "evidence": [["A", "B"], ["C"]]},
        {"id": "2", "answer": "no", "evidence": [["D"]]},
        {"id": "3", "answer": "unknown", "evidence": []},
        {"id": "4", "answer": "unknown", "evidence": []},
        {"id": "5", "answer": "conflict", "evidence": [["F", "G"]]},
        {"id": "6", "answer": "unknown", "evidence": [["H", "I"]]},
        {"id": "7", "answer": "yes", "evidence": [["A", "B"]]},
    ]

    def run(question_id, answer, citations, hits, **overrides):
        return dict({
            "id": question_id, "model": "sample", "backend": "vector", "answer": answer,
            "citations": citations, "hits": hits, "args": {"subject": "example", "terms": ""},
            "error": None, "input": 10, "output": 2, "calls": 2, "turns": 3,
            "ms": 10 * int(question_id), "dbMs": 0.5, "statements": 0, "usd": 0.01,
        }, **overrides)

    rows = [
        run("1", "yes", ["C"], ["C", "X"]),                   # Independent alternative.
        run("2", "no", ["D", "X"], ["D", "X"]),               # Supported, but an extraneous citation.
        run("3", "unknown", [], [], calls=1, dbMs=0),         # Actual zero-hit tool search.
        run("4", "unknown", [], [], args={"subject": " ", "terms": "not blank"}),
        run("5", "yes", ["F", "G"], ["F", "G"]),              # Evidence coverage with wrong answer.
        run("6", "unknown", ["H"], ["H", "I"]),              # Retrieved both, cited only one.
        run("7", None, [], ["A"], error="Final answer failed"),
        run("1", "yes", [], [], backend="none", args=None, dbMs=None, calls=0, turns=1),
        run("3", "unknown", [], [], backend="none", args=None, dbMs=None, calls=0, turns=1),
    ]
    none, vector = score(questions, rows)
    assert [(row["correct"], row["verified"]) for row in rows] == [
        (True, True), (True, False), (True, True), (True, False), (False, False),
        (True, False), (False, False), (True, False), (True, False),
    ]
    assert none["n"] == 2 and none["verified"] == 0 and none["usdPerVerified"] is None
    assert none["unsupported"] == 1 and none["retrievalRecall"] == 0 and none["medianDbMs"] is None
    assert vector == {
        "model": "sample", "backend": "vector", "n": 7, "correct": 5, "verified": 2, "abstained": 3,
        "unknown": 3, "unsupported": 1, "cited": 6, "validCitations": 5, "evidenceNeeded": 5,
        "covered": 3, "retrieved": 4, "errors": 1, "input": 70, "output": 14, "calls": 13,
        "turns": 21, "statements": 0, "usd": 0.07, "medianMs": 40, "p95Ms": 70,
        "dbMs": 3, "medianDbMs": 0.5, "p95DbMs": 0.5, "usdPerVerified": 0.035, "retrievalRecall": 0.8,
    }
    assert score(questions, []) == []
    assert score(questions, [run("3", "unknown", [], [])])[0]["retrievalRecall"] is None
    try:
        score(questions, [rows[0], rows[0].copy()])
    except ValueError as error:
        assert "Duplicate run" in str(error)
    else:
        raise AssertionError("Duplicate run was silently scored")
    print("Scorer self-test passed.")


if __name__ == "__main__":
    _self_test()
