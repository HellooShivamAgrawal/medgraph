"""Benchmark fixed source lookups on a local, read-only graph, separate SQLite files and Qwen."""
import argparse
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from http.client import HTTPConnection
import json
from math import ceil
import os
from pathlib import Path
import platform
import random
import socket
import sqlite3
from statistics import median
import subprocess
import tempfile
from time import perf_counter_ns, sleep

from benchmark_cases import FAMILIES
from benchmark_sqlite import Sources
from build_graph import DERIVED, RELATE
from fetch_sources import ROOT, digest

SEED = 20261210
MODEL = ROOT / ".tools/case-model/qwen.gguf"
RUNNER = MODEL.parent / "llama-b13132/llama-server"
PROMPT = "Answer the multiple choice question. Choose the best answer. Reply only with A, B, C or D."


def questions():
    rng = random.Random(SEED)
    items = []
    positions = list(range(4)) * len(FAMILIES)
    rng.shuffle(positions)
    for index, group in enumerate(FAMILIES):
        pool = [answer for _, answer, _ in group.cases]
        if len(pool) != 4 or len(set(pool)) != 4:
            raise ValueError(f"Four distinct options required for {group.topic}")
        for key, expected, question in group.cases:
            choices = [v for v in pool if v != expected]
            rng.shuffle(choices)
            choices.insert(positions.pop(), expected)
            inputs = list(key) if isinstance(key, tuple) else [key]
            items.append({"family": index, "topic": group.topic, "hops": group.hops,
                          "sources": list(dict.fromkeys(name for name, _ in group.sql)),
                          "inputs": inputs, "question": question, "choices": choices,
                          "expected": expected, "results": {}})
    rng.shuffle(items)
    for i, item in enumerate(items, 1):
        item["id"] = i
    if len(items) != 100 or len({q["question"] for q in items}) != len(items):
        raise ValueError("Expected 100 unique questions")
    return items


def selected(item, rows):
    hits = set(rows).intersection(item["choices"])
    return next(iter(hits)) if len(hits) == 1 else None


def cypher(item):
    # The CLI accepts one fixed set of parameters per batch. Bind the literal
    # keys here from the fixture (never the choices or expected values).
    statement = FAMILIES[item["family"]].cypher
    for name, value in zip(("$key", "$other"), item["inputs"]):
        statement = statement.replace(name, json.dumps(value, ensure_ascii=False))
    return " ".join(statement.split()) + ";"


def graph_reads(bundle, items):
    command = [str(RELATE), "query", "--read-only", "-d", str(bundle), "--mode", "jsonl",
               "--max-rows", "0", "--timings", "--timeout", "30s"]
    script = "\n".join(map(cypher, items))
    run = subprocess.run(command, input=script, text=True, capture_output=True,
                         env={**os.environ, "RELATE_TELEMETRY": "off"})
    if run.returncode != 0:
        raise RuntimeError(run.stderr or run.stdout[-500:])
    rows = []
    index = 0
    for line in run.stdout.splitlines():
        entry = json.loads(line)
        if "timings" in entry:
            yield items[index], sorted(set(rows)), entry["timings"]["elapsed_ms"]
            index += 1
            rows = []
        elif "error" in entry or "errors" in entry:
            raise RuntimeError(str(entry))
        else:
            rows.append(str(next(iter(entry.values()))))
    if index != len(items) or rows:
        raise RuntimeError(f"Expected {len(items)} Relate timings, got {index}")


def elapsed(start):
    return (perf_counter_ns() - start) / 1e6


def databases(bundle, items, sql, rounds):
    rng = random.Random(SEED)
    orders = [rng.sample(items, len(items)) for _ in range(rounds + 1)]
    trials = {i["id"]: {"relate": [], "sqlite": []} for i in items}
    for item, rows, ms in graph_reads(bundle, [q for order in orders for q in order]):
        trials[item["id"]]["relate"].append((rows, ms, 1))
    for order in orders:
        for item in order:
            start = perf_counter_ns()
            rows, count = sql.run(FAMILIES[item["family"]], item["inputs"])
            trials[item["id"]]["sqlite"].append((rows, elapsed(start), count))
    for item in items:
        signatures = []
        for engine, results in trials[item["id"]].items():
            rows, _, count = results[0]
            if any(values != rows for values, _, _ in results[1:]):
                raise ValueError(f"Unstable result from {engine} on question {item['id']}")
            signatures.append(rows)
            answer = selected(item, rows)
            if answer != item["expected"]:
                print(f"{engine} miss #{item['id']}: {answer} vs {item['expected']}")
            item["results"][engine] = {
                "answer": answer, "correct": answer == item["expected"],
                "ms": round(median(t[1] for t in results[1:]), 6),
                "statements": count, "uniqueValues": len(rows),
            }
        item["sameValues"] = signatures[0] == signatures[1]
        if not item["sameValues"]:
            print("Different full sets", item["id"], item["question"], set(signatures[0]) ^ set(signatures[1]))


@contextmanager
def local_model():
    if not RUNNER.exists() or not MODEL.exists():
        raise FileNotFoundError("Install the pinned model and runner using scripts/local_case_model.sh first")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    command = [str(RUNNER), "-m", str(MODEL), "--host", "127.0.0.1", "--port", str(port),
               "-ngl", "0", "-c", "768", "-t", "4", "-np", "1", "--no-webui", "--log-disable"]
    process = subprocess.Popen(command, stdout=subprocess.DEVNULL)
    connection = HTTPConnection("127.0.0.1", port, timeout=30)
    try:
        for _ in range(150):
            if process.poll() is not None:
                raise RuntimeError("llama-server exited during startup")
            try:
                connection.request("GET", "/health")
                result = connection.getresponse()
                result.read()
                if result.status == 200:
                    break
            except OSError:
                connection.close()
            sleep(.1)
        else:
            raise TimeoutError("Local model startup timed out")
        yield connection
    finally:
        connection.close()
        process.terminate()
        try:
            process.wait(5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def infer(connection, question, choices):
    text = question + "\n" + "\n".join(f"{key}. {value}" for key, value in zip("ABCD", choices))
    request = json.dumps({
        "messages": [{"role": "system", "content": PROMPT}, {"role": "user", "content": text}],
        "temperature": 0, "seed": SEED, "max_tokens": 1, "grammar": "root ::= [ABCD]",
        "cache_prompt": False,
    })
    start = perf_counter_ns()
    connection.request("POST", "/v1/chat/completions", request, {"Content-Type": "application/json"})
    response = connection.getresponse()
    body = json.loads(response.read())
    ms = elapsed(start)
    if response.status != 200:
        raise RuntimeError(body)
    letter = body["choices"][0]["message"]["content"].strip()
    return choices["ABCD".index(letter)] if letter in list("ABCD") else None, ms


def models(items):
    print("Running Qwen locally on all 100 prompts…", flush=True)
    with local_model() as connection:
        infer(connection, "Which number comes first?", ["1", "2", "3", "4"])
        for item in items:
            answer, ms = infer(connection, item["question"], item["choices"])
            item["results"]["model"] = {
                "answer": answer, "correct": answer == item["expected"], "ms": round(ms, 6),
            }
            if item["id"] % 25 == 0:
                print(f"Qwen {item['id']}/100", flush=True)


def order_check(items):
    """Rotate each choice through every position, retaining the first run as primary."""
    print("Checking Qwen choice order sensitivity…", flush=True)
    with local_model() as connection:
        for item in items:
            model = item["results"]["model"]
            rotated = [model["answer"]]
            choices = item["choices"]
            for shift in (1, 2, 3):
                answer, _ = infer(connection, item["question"], choices[shift:] + choices[:shift])
                rotated.append(answer)
            model["rotations"] = rotated
    answers = [q["results"]["model"]["rotations"] for q in items]
    return {
        "correctByRotation": [sum(row[i] == q["expected"] for row, q in zip(answers, items)) for i in range(4)],
        "sameAnswer": sum(len(set(row)) == 1 for row in answers),
        "alwaysCorrect": sum(all(a == q["expected"] for a in row) for row, q in zip(answers, items)),
    }


def summarize(items, key, name, details):
    results = [i["results"][key] for i in items]
    times = sorted(r["ms"] for r in results)
    value = dict(id=key, name=name, correct=sum(r["correct"] for r in results),
                 medianMs=round(median(times), 6), p95Ms=times[ceil(.95 * len(times)) - 1],
                 details=details)
    if key != "model":
        value["statements"] = sum(r["statements"] for r in results)
    return value


def queries():
    return [{
        "cypher": " ".join(family.cypher.split()),
        "sql": [{"source": db, "statement": " ".join(sql.split())} for db, sql in family.sql],
    } for family in FAMILIES]


def benchmark(bundle, rounds):
    items = questions()
    frozen = digest(bundle)
    with tempfile.TemporaryDirectory() as tmp, closing(Sources(Path(tmp))) as sql:
        sql.build()
        print("Comparing Relate and SQLite results…", flush=True)
        databases(bundle, items, sql, rounds)
        if digest(bundle) != frozen:
            raise ValueError("Bundle changed during the run")
        sources = sql.hashes
        files = len(sql.files)
    models(items)
    sensitivity = order_check(items)
    engines = [
        summarize(items, "relate", "Relate", "One Cypher query per question on the read-only demo bundle."),
        summarize(items, "sqlite", "SQLite", f"{files} independent indexed files. Python joins query results across sources."),
        summarize(items, "model", "Qwen 2.5 0.5B", "Instruct Q4_0 on CPU. Question and four choices only, without retrieval."),
    ]
    return {
        "version": 1, "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "count": len(items), "families": len(FAMILIES), "sqliteFiles": files, "seed": SEED,
        "crossSource": sum(len(i["sources"]) > 1 for i in items),
        "multiHop": sum(i["hops"] >= 2 for i in items),
        "sameValues": sum(i["sameValues"] for i in items),
        "method": [
            "100 hand-written questions in 25 groups. Each has four options, one keyed from the source snapshot or normalized import tables. Correct positions are balanced. Chance is 25%.",
            "Databases get prepared queries and resolved inputs. Each must return exactly one of the four options. We also compare the complete sets of distinct returned values.",
            "Each SQLite file contains the relevant source columns and indexes. Cross-source results pass between separate queries in Python. No ATTACH or answer cache.",
            "Qwen sees the text and options only. It selects A, B, C or D at temperature zero. This compares closed-book recall with structured retrieval. It does not evaluate the app’s question parser or clinical accuracy.",
            f"Database times are per-question medians over {rounds} shuffled passes after one warm-up pass. Relate reports statement time. SQLite timing includes Python fetching and joins. Qwen uses one local HTTP request per question after warm-up. Startup and data preparation are excluded.",
            "Median and p95 summarize question times. The different interfaces and data projections limit direct speed comparisons. FDA counts measure co-reporting only. Catalog and label links carry no prescribing recommendation.",
        ],
        "engines": engines, "questions": items, "queries": queries(), "orderCheck": sensitivity,
        "environment": {
            "architecture": platform.machine(), "system": platform.system(), "python": platform.python_version(),
            "relate": subprocess.check_output([str(RELATE), "--version"], text=True).splitlines()[0],
            "sqlite": sqlite3.sqlite_version, "model": "Qwen2.5-0.5B-Instruct Q4_0",
            "modelRuntime": "llama.cpp b13132, CPU, 4 threads", "modelPrompt": PROMPT,
            "databasePasses": rounds, "bundleSha256": frozen, "modelSha256": digest(MODEL),
            "fixtureSha256": digest(Path(__file__).with_name("benchmark_cases.py")), "inputsSha256": sources,
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, default=DERIVED / "medicine-demo.rl")
    parser.add_argument("--out", type=Path, default=ROOT / "demo/benchmark.json")
    parser.add_argument("--rounds", type=int, default=5)
    args = parser.parse_args()
    if args.rounds < 1:
        parser.error("At least one timed pass is required")
    results = benchmark(args.bundle, args.rounds)
    print(json.dumps(results["engines"], indent=2))
    print("Identical full value sets:", results["sameValues"])
    args.out.write_text(json.dumps(results, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
