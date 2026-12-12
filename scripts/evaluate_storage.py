"""Measure real MedGraph source queries in three fresh-process Relate store modes."""

import argparse
from collections import Counter
from datetime import datetime, timezone
from hashlib import sha256
import json
from math import isfinite
import os
from pathlib import Path
import platform
import random
import shutil
from statistics import median
import subprocess
import tempfile
from time import perf_counter_ns

from fetch_sources import ROOT, digest

STARTER = ROOT / "starter/medgraph.rl"
RESEARCH = ROOT / "data/derived/medicine-demo.rl"
QUERY = ROOT / "queries/negative-evidence.cypher"
REPORT = ROOT / "demo/storage-evaluation.json"
MODES = {"memory": "In memory", "directory": "Persistent directory", "bundle": "Single .rl file"}
METRICS = ("openMs", "firstResultMs", "statementMs", "peakRssBytes")
EXPECTED = {
    "ORPHA:79276": ("yes", [286481], [286451], [286464], []),
    "ORPHA:56": ("missing", [183935], [183930], [], []),
    "ORPHA:79273": ("no", [286420], [286430], [], [286439]),
}
ENV = {**os.environ, "RELATE_TELEMETRY": "off"}
SEED = 20261212


def canonical_hash(value):
    return sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def elapsed(start):
    return round((perf_counter_ns() - start) / 1e6, 3)


def tree(directory):
    return [
        {"file": path.relative_to(directory).as_posix(), "bytes": path.stat().st_size, "sha256": digest(path)}
        for path in sorted(directory.rglob("*")) if path.is_file()
    ]


def call(binary, args):
    return subprocess.run([str(binary), *map(str, args)], env=ENV, text=True,
                          capture_output=True, timeout=120, check=True).stdout


def observation(binary, cwd, database, cypher, load=None):
    command = [str(binary), "query", "-d", str(database), "--read-only", "--mode", "jsonl",
               "--max-rows", "0", "--timings", "--timeout", "30s"]
    if load is not None:
        command.extend(["--load", str(load)])
    rows = []
    marks = []
    open_ms = None
    with tempfile.TemporaryFile(mode="w+") as stderr:
        start = perf_counter_ns()
        with subprocess.Popen(command, cwd=cwd, env=ENV, stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=stderr, text=True) as child:
            child.stdin.write("RETURN true AS opened;\n" + cypher + "\n")
            child.stdin.close()
            for line in child.stdout:
                observed_ms = elapsed(start)
                record = json.loads(line)
                if record == {"opened": True} and not marks:
                    open_ms = observed_ms
                elif "timings" in record:
                    marks.append((observed_ms, record["timings"]["elapsed_ms"]))
                else:
                    rows.append(record)
            _, status, usage = os.wait4(child.pid, 0)
            child.returncode = os.waitstatus_to_exitcode(status)
            if child.returncode != 0:
                stderr.seek(0)
                raise RuntimeError(f"Relate CLI exited with {child.returncode}: {stderr.read().strip()}")
    if open_ms is None or len(marks) != 2:
        raise RuntimeError("Expected the ready sentinel and two statement timings")
    first_result_ms, statement_ms = marks[-1]
    rss_multiplier = 1 if platform.system() == "Darwin" else 1024
    return {
        "openMs": open_ms, "firstResultMs": first_result_ms,
        "statementMs": round(statement_ms, 6), "peakRssBytes": usage.ru_maxrss * rss_multiplier,
        "rowCount": len(rows), "resultSha256": canonical_hash(rows),
    }, rows


def verify_rows(rows):
    trace = {
        row["source"]: (row["fever"], row["darkUrineLines"], row["backPainLines"],
                        row["positiveLines"], row["negativeLines"]) for row in rows
    }
    if len(rows) != 3 or trace != EXPECTED:
        raise ValueError("The original HPOA source rows or fever statuses changed")


def benchmark_edition(binary, source, edition, label, cypher, rounds):
    source_hash = digest(source)
    source_info = json.loads(call(binary, ["info", "--json", "-d", source]))
    with tempfile.TemporaryDirectory(prefix="medgraph-storage-") as working:
        work = Path(working)
        paths = {mode: work / mode for mode in MODES}
        for path in paths.values():
            path.mkdir()

        bundle = paths["bundle"] / "graph.rl"
        shutil.copyfile(source, bundle)
        bundle_files = tree(paths["bundle"])
        if len(bundle_files) != 1 or bundle_files[0]["sha256"] != source_hash:
            raise ValueError("The standalone bundle copy changed")

        cloned = work / "cloned"
        call(binary, ["clone", bundle, cloned])
        store = paths["directory"] / "graph"
        shutil.copytree(cloned, store)
        manifest = tree(store)
        if manifest != tree(cloned):
            raise ValueError("The directory copy changed")
        copy_info = json.loads(call(binary, ["info", "--json", "-d", store]))
        if any(copy_info[key] != source_info[key] for key in ("node_count", "rel_count")):
            raise ValueError("The directory clone changed the graph counts")

        base = {
            "memory": {"files": 0, "bytes": 0, "sourceBytes": bundle.stat().st_size,
                       "requiresExplicitLoad": True, "copyVerified": False, "storeSha256": None},
            "directory": {"files": len(manifest), "bytes": sum(item["bytes"] for item in manifest),
                          "sourceBytes": 0, "requiresExplicitLoad": False, "copyVerified": True,
                          "storeSha256": canonical_hash(manifest)},
            "bundle": {"files": 1, "bytes": bundle.stat().st_size, "sourceBytes": 0,
                       "requiresExplicitLoad": False, "copyVerified": True, "storeSha256": source_hash},
        }
        configs = {
            "memory": (":memory:", bundle),
            "directory": ("graph", None),
            "bundle": ("graph.rl", None),
        }
        trials = {mode: [] for mode in MODES}
        rows = None
        rng = random.Random(SEED)
        for round_no in range(rounds):
            for mode in rng.sample(list(MODES), len(MODES)):
                database, load = configs[mode]
                sample, observed = observation(binary, paths[mode], database, cypher, load)
                verify_rows(observed)
                if rows is not None and observed != rows:
                    raise ValueError("Source IDs, qualifiers or HPOA line numbers differ across modes")
                rows = observed
                trials[mode].append(sample)
                print(f"{edition} {mode} {round_no + 1}/{rounds}: {sample['firstResultMs']} ms", flush=True)

        restart, empty_rows = observation(binary, paths["memory"], ":memory:", cypher)
        if empty_rows or tree(paths["memory"]):
            raise ValueError("The memory restart without a load was not empty")
        if (tree(paths["bundle"]) != bundle_files or digest(source) != source_hash
                or tree(store) != manifest):
            raise ValueError("A read-only store run changed the store or its input")
        modes = [{
            "id": mode, "label": name, **base[mode],
            "median": {metric: median(t[metric] for t in trials[mode]) for metric in METRICS},
            "trials": trials[mode],
            "matchingRows": all(t["resultSha256"] == canonical_hash(rows) for t in trials[mode]),
        } for mode, name in MODES.items()]

        return {
            "id": edition, "label": label,
            "bundle": {"file": source.name, "sha256": source_hash, "bytes": bundle.stat().st_size,
                       "nodes": source_info["node_count"], "relationships": source_info["rel_count"]},
            "rows": rows, "resultSha256": canonical_hash(rows), "modes": modes,
            "restartWithoutLoad": restart,
        }


def verify_report(report):
    editions = report["editions"]
    if report["schemaVersion"] != 1 or {e["id"] for e in editions} != {"starter", "research"}:
        raise ValueError("Expected both editions")
    if canonical_hash(editions[0]["rows"]) != canonical_hash(editions[1]["rows"]):
        raise ValueError("The two editions returned different source rows")
    if report["query"]["sha256"] != digest(QUERY) or report["query"]["cypher"] != QUERY.read_text():
        raise ValueError("Query differs from the recorded source")
    for edition in editions:
        rows = edition["rows"]
        verify_rows(rows)
        frozen = canonical_hash(rows)
        assert frozen == edition["resultSha256"]
        assert edition["restartWithoutLoad"]["rowCount"] == 0
        assert edition["restartWithoutLoad"]["resultSha256"] == canonical_hash([])
        assert Counter(mode["id"] for mode in edition["modes"]) == Counter(MODES.keys())
        for mode in edition["modes"]:
            assert mode["matchingRows"] and len(mode["trials"]) == report["rounds"]
            for trial in mode["trials"]:
                assert trial["rowCount"] == len(rows) and trial["resultSha256"] == frozen
                assert all(isfinite(trial[key]) and trial[key] > 0 for key in METRICS)
                assert trial["openMs"] <= trial["firstResultMs"]
            assert all(mode["median"][key] == median(trial[key] for trial in mode["trials"]) for key in METRICS)
            if mode["id"] == "memory":
                assert mode["requiresExplicitLoad"] and mode["files"] == mode["bytes"] == 0
                assert mode["sourceBytes"] == edition["bundle"]["bytes"]
            elif mode["id"] == "bundle":
                assert mode["copyVerified"] and not mode["requiresExplicitLoad"] and mode["files"] == 1
                assert mode["bytes"] == edition["bundle"]["bytes"]
                assert mode["storeSha256"] == edition["bundle"]["sha256"]
            else:
                assert mode["copyVerified"] and not mode["requiresExplicitLoad"] and mode["files"] > 1
    print("Verified stored modes, restart checks, trial timings and identical evidence rows.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--research", type=Path, default=RESEARCH)
    parser.add_argument("--out", type=Path, default=REPORT)
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--check", type=Path, help="Audit a saved report without running Relate")
    args = parser.parse_args()
    if args.check:
        verify_report(json.loads(args.check.read_text()))
        return
    if args.rounds < 1:
        parser.error("--rounds must be positive")
    if platform.system() not in {"Darwin", "Linux"}:
        parser.error("Peak RSS collection requires macOS or Linux")
    binary = Path(os.environ.get("RELATE_BIN", ROOT / ".tools/relate")).resolve()
    version = call(binary, ["--version"]).splitlines()[0]
    if version != "Relate v1.6.0":
        raise ValueError("The recorded comparison requires Relate v1.6.0")
    pinned = json.loads(STARTER.with_name("manifest.json").read_text())["artifact"]["sha256"]
    if digest(STARTER) != pinned:
        raise ValueError("The starter bundle does not match its manifest")
    cypher = QUERY.read_text()
    editions = [
        benchmark_edition(binary, source, edition, label, cypher, args.rounds)
        for source, edition, label in [
            (STARTER, "starter", "Portable starter"),
            (args.research.resolve(), "research", "Full research"),
        ]
    ]
    report = {
        "schemaVersion": 1, "generatedAt": datetime.now(timezone.utc).isoformat(),
        "environment": {"relate": version, "system": platform.system(), "architecture": platform.machine()},
        "query": {"file": QUERY.relative_to(ROOT).as_posix(), "cypher": cypher, "sha256": digest(QUERY)},
        "rounds": args.rounds, "editions": editions,
    }
    verify_report(report)
    args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
