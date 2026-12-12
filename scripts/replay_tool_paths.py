"""Replay all local retrieval, including exact MiniLM hits. No inference API calls."""

import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path

from tool_index import BASE, ROOT, Stores, digest, inputs


JOURNAL = BASE / "tool100-v2.jsonl"
PROTOCOL = ROOT / "data/curated/tool-protocol.json"
ENGINES = ("sqlite", "relate")


def snapshot(path):
    if not path.exists() and path == JOURNAL:
        return json.loads((ROOT / "demo/tool-evaluation.json").read_text())["rows"], 0
    data = path.read_bytes()
    end = data.rfind(b"\n") + 1
    # The study appends to this file. Only complete lines belong to this read.
    rows = [json.loads(line) for line in data[:end].splitlines() if line.strip()]
    return rows, len(data) - end


def recorded_calls(row):
    searches = row.get("searches")
    if searches:
        if row.get("args") != searches[0]["args"]:
            raise ValueError(f"First logged arguments disagree for {run_name(row)}")
        return [(item["args"], item["hits"]) for item in searches]
    if row.get("args") is not None:
        return [(row["args"], None)]
    return []


def run_name(row):
    return " / ".join(row[key] for key in ("id", "model", "backend"))


def arg_key(args):
    return args["subject"], args["terms"]


def audit(stores, rows, docs, questions, detail):
    cache = {}
    calls_for = {}
    pairs = defaultdict(dict)
    stats = Counter()

    for row in rows:
        key = row["id"], row["model"], row["backend"]
        if key in calls_for:
            raise ValueError(f"Duplicate journal row for {run_name(row)}")
        recorded = recorded_calls(row)
        calls_for[key] = recorded
        if row["backend"] in ENGINES:
            pairs[row["id"], row["model"]][row["backend"]] = row
        if detail:
            print(f"\n{run_name(row)}   answer={row.get('answer')!r}  error={row.get('error')!r}")
        for position, (args, saved) in enumerate(recorded, 1):
            stats["calls"] += 1
            stats["args_only"] += saved is None
            lookup = arg_key(args)
            first_replay = lookup not in cache
            if first_replay:
                replay = {engine: stores.lookup(engine, args) for engine in ENGINES}
                cache[lookup] = replay
                if replay["sqlite"] != replay["relate"]:
                    stats["backend_mismatch"] += 1
                    print(f"Top-four mismatch on {args!r}: {replay!r}")
            replay = cache[lookup]
            engine = row["backend"]
            if engine == "vector" and saved is not None:
                stats["saved_vector"] += 1
                actual = stores.lookup("vector", args)
                if actual != saved:
                    stats["vector_mismatch"] += 1
                    print(f"Vector mismatch on {run_name(row)} call {position}, {args!r} {actual!r} vs {saved!r}")
            if engine in ENGINES and saved is not None:
                stats["saved_structured"] += 1
                if saved != replay[engine]:
                    stats["saved_mismatch"] += 1
                    print(f"Saved trace mismatch on {run_name(row)} call {position}, {args!r}: "
                          f"saved={saved!r}; replay={replay[engine]!r}")
            if detail:
                print(f"  Call {position} {args!r}")
                print(f"  Recorded {engine}: {saved!r}")
                if not first_replay:
                    print(f"  Replayed earlier: SQLite {replay['sqlite']!r}; Relate {replay['relate']!r}")
                elif replay["sqlite"] == replay["relate"]:
                    show_passages("Both stores", replay["sqlite"], docs)
                else:
                    for candidate in ENGINES:
                        show_passages(candidate, replay[candidate], docs)

        if row["backend"] in ENGINES and any(saved is not None for _, saved in recorded):
            evidence = questions[row["id"]]["evidence"]
            hits = {doc_id for _, saved in recorded for doc_id in (saved or [])}
            if evidence:
                stats["gold_evidence_runs"] += 1
                missing = [sorted(set(group) - hits) for group in evidence]
                if all(missing):
                    stats["gold_miss"] += 1
                    print(f"Evidence-set miss on {run_name(row)}: missing IDs by alternative {missing!r}")

    for (question, model), members in sorted(pairs.items()):
        if len(members) != len(ENGINES):
            stats["unpaired"] += 1
            continue
        sq, rel = (members[engine] for engine in ENGINES)
        sq_calls, rel_calls = (calls_for[question, model, engine] for engine in ENGINES)
        if not sq_calls or not rel_calls or any(saved is None for _, saved in sq_calls + rel_calls):
            stats["incomplete_pair"] += 1
            continue
        stats["complete_pair"] += 1
        sq_args = [arg_key(args) for args, _ in sq_calls]
        rel_args = [arg_key(args) for args, _ in rel_calls]
        same_args = sq_args == rel_args
        same_hits = [hits for _, hits in sq_calls] == [hits for _, hits in rel_calls]
        same_union = {hit for _, hits in sq_calls for hit in hits} == {hit for _, hits in rel_calls for hit in hits}
        same_answer = sq.get("answer") == rel.get("answer") and sq.get("error") == rel.get("error")
        same_citations = sq.get("citations") == rel.get("citations")
        stats["same_args"] += same_args
        stats["different_args"] += not same_args
        stats["different_args_and_hits"] += not same_args and not same_hits
        stats["different_args_and_union"] += not same_args and not same_union
        stats["same_args_different_hits"] += same_args and not same_hits
        stats["answer_or_error_changed"] += not same_answer
        stats["same_trace_answer_changed"] += same_args and same_hits and not same_answer
        stats["citations_changed"] += not same_citations
        stats["same_trace_citations_changed"] += same_args and same_hits and not same_citations
        if not same_hits or not same_answer or not same_citations:
            comparison = "same" if same_args else "different"
            print(f"Run difference for {question} / {model}: {comparison} arguments; "
                  f"{'same' if same_hits else 'different'} ordered trace; "
                  f"answers sqlite={sq.get('answer')!r} relate={rel.get('answer')!r}")
            print(f"  SQLite args: {sq_args!r}")
            print(f"  Relate args: {rel_args!r}")
            if sq.get("error") or rel.get("error"):
                print(f"  Errors: SQLite {sq.get('error')!r}; Relate {rel.get('error')!r}")
            if not same_citations:
                print(f"  Citations: SQLite {sq.get('citations')!r}; Relate {rel.get('citations')!r}")

    stats["unique_args"] = len(cache)
    return stats


def show_passages(label, ids, docs):
    print(f"  {label} top four")
    for index, doc_id in enumerate(ids, 1):
        doc = docs[doc_id]
        print(f"    {index}. {doc_id} · {doc['record']} · {doc['section']}")
        print(f"       {doc['locator']} · {doc['url']}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--journal", type=Path, default=JOURNAL)
    parser.add_argument("--port", type=int, default=4398)
    parser.add_argument("--question", metavar="ID", help="Replay only this question and show matched sources")
    args = parser.parse_args()
    docs, questions = inputs()
    frozen = json.loads(PROTOCOL.read_text(encoding="utf-8"))
    index_hash = sha256((ROOT / "scripts/tool_index.py").read_bytes()).hexdigest()
    if (digest(docs), digest(questions), index_hash) != (
        frozen["corpusHash"], frozen["questionHash"], frozen["files"]["tool_index.py"],
    ):
        raise ValueError("Corpus, question keys or search index code differ from the frozen protocol")
    prepared = BASE / frozen["corpusHash"][:16]
    if not all((prepared / name).is_file() for name in ("evidence.sqlite", "evidence.rl", "vectors.npy")):
        raise ValueError("The frozen study indexes must already exist for this read-only replay")
    rows, trailing = snapshot(args.journal)
    snapshot_count = len(rows)
    by_id = {q["id"]: q for q in questions}
    if args.question:
        if args.question not in by_id:
            parser.error(f"Unknown question ID: {args.question}")
        row = by_id[args.question]
        print(f"{row['id']} · {row['question']}")
        print(f"Expected answer: {row['answer']}. Sufficient evidence alternatives: {row['evidence']!r}")
        rows = [row for row in rows if row["id"] == args.question]
    print(f"Snapshot: {snapshot_count} completed journal rows; auditing {len(rows)} rows.")
    if trailing:
        print(f"Deferred {trailing} bytes of an unfinished trailing line.")
    stores = Stores(docs, port=args.port)
    try:
        stats = audit(stores, rows, docs, by_id, bool(args.question))
    finally:
        stores.close()
    print(f"\nOrdered top-four equality: {stats['unique_args'] - stats['backend_mismatch']}/{stats['unique_args']} "
          f"unique argument pairs, from {stats['calls']} saved call occurrences.")
    print(f"Saved structured results reproduced: {stats['saved_structured'] - stats['saved_mismatch']}/"
          f"{stats['saved_structured']}. Args without a saved result: {stats['args_only']}.")
    print(f"Recorded structured evidence-set misses: {stats['gold_miss']}/{stats['gold_evidence_runs']}.")
    print(f"Complete SQLite/Relate pairs: {stats['complete_pair']}; same arguments: {stats['same_args']}; "
          f"different arguments: {stats['different_args']}; different arguments and ordered hits: "
          f"{stats['different_args_and_hits']} ({stats['different_args_and_union']} with different evidence unions); "
          f"same arguments and different hits: {stats['same_args_different_hits']}.")
    print(f"Answer/error differences: {stats['answer_or_error_changed']} "
          f"({stats['same_trace_answer_changed']} with identical arguments and hits); "
          f"citation differences: {stats['citations_changed']} "
          f"({stats['same_trace_citations_changed']} with identical arguments and hits).")
    print(f"Unpaired arms: {stats['unpaired']}; pairs without complete search traces: {stats['incomplete_pair']}.")
    print(f"Vector searches reproduced: {stats['saved_vector']-stats['vector_mismatch']}/{stats['saved_vector']}")
    return int(bool(stats["backend_mismatch"] or stats["saved_mismatch"] or stats["vector_mismatch"]))


if __name__ == "__main__":
    raise SystemExit(main())
