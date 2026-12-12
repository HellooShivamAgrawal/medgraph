"""Evaluate a pinned local model with and without cross-source archive evidence."""

import argparse
from base64 import b64encode
from collections import Counter, defaultdict
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from http.client import HTTPConnection
import json
from math import ceil, isfinite
import os
from pathlib import Path
import platform
import random
import re
from secrets import token_hex
import socket
from statistics import median
import subprocess
from time import perf_counter, sleep

from build_graph import DERIVED, RAW, RELATE, annotations, first, terms
from fetch_sources import ONTOLOGIES, ROOT, SOURCE_HASHES, digest

SEED = 20261212
MODEL_FILE = ROOT / ".tools/case-model/qwen.gguf"
MODEL_HASH = "7671c0c304e6ce5a7fc577bcb12aba01e2c155cc2efd29b2213c95b18edaf6ed"
MODEL_NAME = "Qwen 2.5 0.5B Instruct Q4_0"
BUNDLE = DERIVED / "medicine-demo.rl"
REPORT = ROOT / "demo/grounding-evaluation.json"
STATUSES = dict(P="recorded", N="explicitNot", B="conflicting", U="unrecorded")
POLARITIES = {
    frozenset({None}): "recorded",
    frozenset({"NOT"}): "explicitNot",
    frozenset({None, "NOT"}): "conflicting",
    frozenset(): "unrecorded",
}
METHOD = {
    "systemPrompt": (
        "Classify the exact disease and finding in the pinned HPOA archive. If a table is supplied, "
        "use it and match both names exactly. If there is no table, predict the archive status "
        "from your knowledge. P = blank qualifier only; N = NOT qualifier only; "
        "B = both qualifiers; U = no matching row. Reply with the letter and two digits. "
        "Cite one matching row for P or N with a second digit of 0. For B cite a row of each "
        "qualifier. When there is no match or no table, use 00 after the letter."
    ),
    "modelSettings": {
        "temperature": 0, "seed": SEED, "max_tokens": 5,
        "grammar": "root ::= [PNBU] [0-9] [0-9]", "cache_prompt": False,
    },
    "hpoaRelease": "2026-09-02",
    "mondoRelease": "2026-12-01",
    "hpoRelease": "2026-09-01",
    "sourceLinks": {
        "HPOA": ONTOLOGIES["phenotype.hpoa"],
        "MONDO": ONTOLOGIES["mondo.obo"],
        "HPO": ONTOLOGIES["hp.obo"],
    },
    "graphQuery": """
        MATCH (d:Disease)-[:EXACT_MATCH]->(s:SourceDisease)
              -[a:ANNOTATED_WITH]->(p:Phenotype)
        WHERE d.id IN $diseases AND p.id IN $findings AND a.aspect = 'P'
          AND (a.qualifier IS NULL OR a.qualifier = 'NOT')
        RETURN d.id AS diseaseId, d.name AS disease, s.id AS sourceId,
               p.id AS findingId, p.name AS finding, a.qualifier AS qualifier,
               a.id AS annotationId, a.source_line AS sourceLine, a.reference AS reference
        ORDER BY diseaseId, findingId, sourceLine
    """.strip(),
}

# One annotated, one explicitly negated, one conflicting and one unrecorded pair
# per disease. Contrast diseases supply real cross-disease distractors. All four
# questions in a group receive an identical panel, in a seeded row order.
FIXTURE = [
    ("MONDO:0012669", "MONDO:0007039", ("HP:0000957", "HP:0009734", "HP:0001067", "HP:0009733")),
    ("MONDO:0012545", "MONDO:0010155", ("HP:0001397", "HP:0001513", "HP:0008064", "HP:0007479")),
    ("MONDO:0007048", "MONDO:0007551", ("HP:0200016", "HP:0001036", "HP:0100792", "HP:0007446")),
    ("MONDO:0010870", "MONDO:0012410", ("HP:0003376", "HP:0002878", "HP:0001638", "HP:0008954")),
    ("MONDO:0009955", "MONDO:0016369", ("HP:0002014", "HP:0001249", "HP:0001029", "HP:0000561")),
    ("MONDO:0010142", "MONDO:0012203", ("HP:0005990", "HP:0030057", "HP:0000853", "HP:0031506")),
    ("MONDO:0009179", "MONDO:0007551", ("HP:0001056", "HP:0002671", "HP:0006297", "HP:0000989")),
    ("MONDO:0011489", "MONDO:0013132", ("HP:0008969", "HP:0003457", "HP:0001250", "HP:0000726")),
]
RAW_FILES = ("mondo.obo", "hp.obo", "phenotype.hpoa")
ENGINES = ("closedBook", "graphOnly", "grounded")


def source_hashes():
    hashes = {file: digest(RAW / file) for file in RAW_FILES}
    if hashes != {file: SOURCE_HASHES[file] for file in RAW_FILES}:
        raise ValueError("The source downloads do not match the pinned benchmark releases")
    return hashes


def raw_fixture():
    """Build expected keys and checkable row provenance straight from the pinned releases."""
    diseases = {key for disease, contrast, _ in FIXTURE for key in (disease, contrast)}
    findings = {key for _, _, panel in FIXTURE for key in panel}
    names = {}
    sources = defaultdict(set)
    for term in terms(RAW / "mondo.obo"):
        key = first(term, "id")
        if key not in diseases:
            continue
        names[key] = first(term, "name")
        for value in term.get("property_value", []):
            match = re.fullmatch(r"skos:exactMatch (OMIM|Orphanet|DECIPHER):([0-9]+)", value)
            if match:
                sources[f"{match[1].replace('Orphanet', 'ORPHA')}:{match[2]}"].add(key)
    for term in terms(RAW / "hp.obo"):
        if first(term, "id") in findings:
            names[first(term, "id")] = first(term, "name")
    assert set(names) == diseases | findings

    by_pair = defaultdict(list)
    for row in annotations(RAW / "phenotype.hpoa"):
        key = row["hpo_id"]
        if key not in findings or row["aspect"] != "P" or row["qualifier"] not in {"", "NOT"}:
            continue
        for disease in sources.get(row["database_id"], ()):
            by_pair[disease, key].append({
                "diseaseId": disease, "disease": names[disease], "sourceId": row["database_id"],
                "findingId": key, "finding": names[key], "qualifier": row["qualifier"] or None,
                "annotationId": f"HPOA:{row['source_line']}", "sourceLine": row["source_line"],
                "reference": row["reference"] or None,
            })

    cases = []
    expected_panels = {}
    for disease, contrast, findings in FIXTURE:
        params = {"diseases": [disease, contrast], "findings": sorted(findings)}
        expected_panels[disease] = sorted(
            (row for subject in params["diseases"] for key in findings for row in by_pair[subject, key]),
            key=lambda row: (row["diseaseId"], row["findingId"], row["sourceLine"]),
        )
        for key, label in zip(findings, STATUSES.values()):
            assert label == polarity(by_pair[disease, key]), (disease, key, label, by_pair[disease, key])
            if label == "unrecorded":
                assert by_pair[contrast, key], (contrast, key)
            cases.append({
                "id": f"{disease}/{key}", "disease": names[disease], "diseaseId": disease,
                "finding": names[key], "findingId": key, "contrast": names[contrast],
                "question": f'How does this HPOA release annotate "{names[key]}" for "{names[disease]}"?',
                "expected": label, "parameters": params,
                "expectedSourceRows": [row["annotationId"] for row in by_pair[disease, key]],
            })
    random.Random(SEED).shuffle(cases)
    return cases, expected_panels


def polarity(rows):
    return POLARITIES[frozenset(row["qualifier"] for row in rows)]


def post(connection, route, body, headers=None):
    connection.request("POST", route, json.dumps(body), {
        "Content-Type": "application/json", **(headers or {}),
    })
    response = connection.getresponse()
    payload = json.loads(response.read())
    if response.status != 200 or payload.get("errors"):
        raise RuntimeError(f"{route} HTTP {response.status}: {payload}")
    return payload


@contextmanager
def relate(bundle):
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    credentials = f"medgraph:{token_hex(24)}"
    child = subprocess.Popen([
        str(RELATE), "serve", "--database", str(bundle), "--read-only",
        "--host", "127.0.0.1", "--http", str(port), "--query-timeout-secs", "10",
    ], env={**os.environ, "RELATE_AUTH": credentials, "RELATE_TELEMETRY": "off"},
        stdout=subprocess.DEVNULL)
    headers = {"Authorization": "Basic " + b64encode(credentials.encode()).decode()}
    with closing(HTTPConnection("127.0.0.1", port, timeout=20)) as connection:
        def query(statement, parameters):
            data = post(connection, "/db/neo4j/query/v2", {
                "statement": statement, "parameters": parameters,
            }, headers)["data"]
            return [dict(zip(data["fields"], row)) for row in data["values"]]
        try:
            for _ in range(120):
                if child.poll() is not None:
                    raise RuntimeError("Read-only Relate server exited at startup")
                try:
                    query("RETURN 1 AS ready", {})
                    break
                except OSError:
                    connection.close()
                    sleep(0.1)
            else:
                raise TimeoutError("Read-only Relate server did not respond")
            yield query
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()


def panel(rows, disease):
    unique = {}
    for row in rows:
        unique.setdefault((row["diseaseId"], row["findingId"], row["qualifier"]), row)
    values = list(unique.values())
    random.Random(f"{SEED}/{disease}").shuffle(values)
    if not 1 <= len(values) <= 9:
        raise ValueError(f"Expected one to nine evidence rows, got {len(values)}")
    return [{"row": index, **record} for index, record in enumerate(values, 1)]


def exact_rows(case, rows):
    return [row for row in rows if row["diseaseId"] == case["diseaseId"]
            and row["findingId"] == case["findingId"]]


def grade(case, rows, answer, citations):
    correct = answer == case["expected"]
    support = {row["row"]: row for row in exact_rows(case, rows)}
    cite_valid = len(citations) == len(set(citations)) and all(index in support for index in citations)
    cite_matches = cite_valid and polarity([support[index] for index in citations]) == answer
    return {"answer": answer, "correct": correct, "citations": citations,
            "supported": None if not rows else correct and cite_matches}


def evidence_prompt(case, rows):
    question = case["question"]
    if rows:
        body = "\n".join(f'{r["row"]} | {r["disease"]} | {r["finding"]} | {r["qualifier"] or "blank"}'
                         for r in rows)
        return f"{question}\n\nArchive table (row | disease | finding | qualifier)\n{body}"
    return question


def parse_response(raw):
    match = re.fullmatch(r"([PNBU])([0-9])([0-9])", (raw or "").strip())
    if not match:
        raise ValueError("Model output did not match the response format")
    return STATUSES[match[1]], [int(index) for index in match.groups()[1:] if index != "0"]


def ask(connection, case, rows):
    start = perf_counter()
    raw = None
    tokens = None
    error = None
    try:
        payload = post(connection, "/v1/chat/completions", {
            "messages": [
                {"role": "system", "content": METHOD["systemPrompt"]},
                {"role": "user", "content": evidence_prompt(case, rows)},
            ],
            **METHOD["modelSettings"],
        })
        raw = payload["choices"][0]["message"]["content"]
        tokens = payload.get("usage", {}).get("prompt_tokens")
        answer, citations = parse_response(raw)
    except (KeyError, OSError, RuntimeError, ValueError) as exc:
        error = str(exc)
        connection.close()
        answer, citations = None, []
    return {**grade(case, rows, answer, citations), "raw": raw, "promptTokens": tokens,
            "error": error, "ms": elapsed(start)}


def elapsed(start):
    return round(1000 * (perf_counter() - start), 3)


def evaluate(cases, expected_panels, query, model):
    # Prime the active services before taking single-request wall-clock timings.
    query(METHOD["graphQuery"], cases[0]["parameters"])
    warmup = ask(model, {**cases[0], "question": "How is fever recorded for the example disease?"}, [])
    if warmup["error"]:
        raise RuntimeError(f"Local model warm-up failed: {warmup['error']}")
    for index, case in enumerate(cases):
        if index % 2 == 0:
            closed = ask(model, case, [])
        start = perf_counter()
        raw_rows = query(METHOD["graphQuery"], case["parameters"])
        rows = panel(raw_rows, case["diseaseId"])
        exact = exact_rows(case, rows)
        graph = {**grade(case, rows, polarity(exact), [row["row"] for row in exact]),
                 "ms": elapsed(start)}
        grounded = ask(model, case, rows)
        grounded["retrievalMs"] = graph["ms"]
        grounded["modelMs"] = grounded["ms"]
        grounded["ms"] = round(grounded["modelMs"] + grounded["retrievalMs"], 3)
        if index % 2:
            closed = ask(model, case, [])
        assert raw_rows == expected_panels[case["diseaseId"]], case["id"]
        case["records"] = rows
        case["results"] = {"closedBook": closed, "graphOnly": graph, "grounded": grounded}
        print(f"{index + 1:2}/{len(cases)} {case['id']}: "
              f"{case['expected']} / {closed['answer']} / {grounded['answer']}", flush=True)


def summarize(cases, engine):
    results = [case["results"][engine] for case in cases]
    timings = sorted(result["ms"] for result in results)
    return {
        "correct": sum(result["correct"] for result in results), "total": len(results),
        "supportedCorrect": None if engine == "closedBook" else sum(result["supported"] for result in results),
        "errors": sum(bool(result.get("error")) for result in results),
        "medianMs": round(median(timings), 3), "p95Ms": timings[ceil(len(timings) * .95) - 1],
        "byStatus": {
            label: {
                "correct": sum(c["results"][engine]["correct"] for c in cases if c["expected"] == label),
                "total": sum(c["expected"] == label for c in cases),
            }
            for label in STATUSES.values()
        },
    }


def paired(cases):
    outcomes = Counter(
        (case["results"]["closedBook"]["correct"], case["results"]["grounded"]["correct"])
        for case in cases
    )
    return dict(improved=outcomes[False, True], regressed=outcomes[True, False],
                bothCorrect=outcomes[True, True], bothWrong=outcomes[False, False])


def check(report, raw=False):
    cases = report["cases"]
    assert report["schemaVersion"] == 1
    assert len(cases) == report["count"] == 32 and len({case["id"] for case in cases}) == 32
    assert Counter(case["expected"] for case in cases) == Counter(dict.fromkeys(STATUSES.values(), 8))
    assert report["method"] == METHOD
    assert report["paired"] == paired(cases)
    assert set(report["summaries"]) == set(ENGINES)
    for engine, summary in report["summaries"].items():
        assert summary == summarize(cases, engine)
    panels = {}
    for case in cases:
        records = case["records"]
        assert [record["row"] for record in records] == list(range(1, len(records) + 1))
        assert records == panels.setdefault(case["diseaseId"], records)
        assert set(case["results"]) == set(ENGINES)
        assert grade(case, records, case["expected"], [9, 9])["supported"] is False
        distractors = [record for record in records if record["diseaseId"] != case["diseaseId"]]
        assert distractors
        assert grade(case, records, case["expected"], [distractors[0]["row"]])["supported"] is False
        matches = exact_rows(case, records)
        assert polarity(matches) == case["expected"]
        assert grade(case, records, "unrecorded", [])["supported"] == (not matches)
        if case["expected"] == "conflicting":
            assert grade(case, records, "conflicting", [matches[0]["row"]])["supported"] is False
        for engine, result in case["results"].items():
            grade_rows = [] if engine == "closedBook" else records
            assert all(result[key] == value for key, value in
                       grade(case, grade_rows, result["answer"], result["citations"]).items())
            assert result["ms"] > 0 and isfinite(result["ms"])
            if engine != "graphOnly" and not result["error"]:
                assert parse_response(result["raw"]) == (result["answer"], result["citations"])
            if engine == "grounded":
                assert result["retrievalMs"] == case["results"]["graphOnly"]["ms"]
                assert result["ms"] == round(result["retrievalMs"] + result["modelMs"], 3)
        assert case["results"]["graphOnly"]["supported"]
    assert len(panels) == len(FIXTURE)
    if raw:
        raw_cases, raw_panels = raw_fixture()
        assert report["environment"]["inputsSha256"] == source_hashes()
        for case, fixture in zip(cases, raw_cases):
            assert all(case[key] == value for key, value in fixture.items()), case["id"]
            assert case["records"] == panel(raw_panels[case["diseaseId"]], case["diseaseId"]), case["id"]
    print(f"Checked {len(cases)} cases, row citations, and summary totals.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-port", type=int, default=4181, help="Port of the pinned localhost model")
    parser.add_argument("--bundle", type=Path, default=BUNDLE)
    parser.add_argument("--out", type=Path, default=REPORT)
    parser.add_argument("--check", type=Path, help="Verify a saved report without running either service")
    parser.add_argument("--raw", action="store_true", help="Also compare saved report to pinned raw releases")
    args = parser.parse_args()
    if args.check:
        check(json.loads(args.check.read_text()), args.raw)
        return
    if digest(MODEL_FILE) != MODEL_HASH:
        raise ValueError("Unexpected pinned model checksum")
    input_hashes = source_hashes()
    bundle_hash = digest(args.bundle)
    cases, expected_panels = raw_fixture()
    with closing(HTTPConnection("127.0.0.1", args.model_port, timeout=30)) as model:
        model.request("GET", "/v1/models")
        model_meta = json.loads(model.getresponse().read())["data"][0]
        if Path(model_meta["id"]).resolve() != MODEL_FILE.resolve():
            raise ValueError("Local server must be running the pinned Qwen model")
        with relate(args.bundle) as query:
            evaluate(cases, expected_panels, query, model)
    if digest(args.bundle) != bundle_hash:
        raise RuntimeError("The bundle changed while the benchmark was running")
    report = {
        "schemaVersion": 1, "generatedAt": datetime.now(timezone.utc).isoformat(),
        "count": len(cases), "method": METHOD,
        "environment": {
            "architecture": platform.machine(), "system": platform.system(),
            "relate": subprocess.check_output([str(RELATE), "--version"], text=True).splitlines()[0],
            "model": MODEL_NAME, "modelContext": model_meta["meta"]["n_ctx"],
            "modelSha256": MODEL_HASH, "bundleSha256": bundle_hash, "inputsSha256": input_hashes,
        },
        "summaries": {engine: summarize(cases, engine) for engine in ENGINES},
        "paired": paired(cases), "cases": cases,
    }
    check(report)
    args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({key: report[key] for key in ("summaries", "paired")}, indent=2), flush=True)


if __name__ == "__main__":
    main()
