"""Audit every eligible source link and positive finding pair on the portable graph."""
import argparse
from collections import defaultdict
from itertools import combinations
import json
import os
from pathlib import Path
import re
import subprocess

from build_graph import annotations, terms, RAW, ROOT, ASSERTION_FIELDS
from fetch_sources import digest, SOURCE_HASHES

GRAPH = ROOT / "starter/medgraph.rl"
RESULT = ROOT / "demo/path-evaluation.json"
QUERY = ROOT / "queries/evidence-paths.cypher"


def source_lines():
    # Compute an independent join from the original releases, without import tables.
    mappings = defaultdict(set)
    for term in terms(RAW / "mondo.obo"):
        disease = term["id"][0]
        if not disease.startswith("MONDO:") or term.get("is_obsolete") == ["true"]:
            continue
        for prop in term.get("property_value", []):
            ref = re.fullmatch(r"skos:exactMatch Orphanet:(\d+)", prop)
            if ref:
                mappings["ORPHA:" + ref[1]].add(disease)
    seen, expected, duplicates = set(), set(), 0
    for row in annotations(RAW / "phenotype.hpoa"):
        source = row["database_id"]
        if source not in mappings or row["aspect"] != "P" or row["qualifier"] not in {"", "NOT"}:
            continue
        identity = (source, row["hpo_id"], *(row[k] for k in ASSERTION_FIELDS))
        if identity in seen:
            duplicates += 1
            continue
        seen.add(identity)
        for disease in mappings[source]:
            expected.add((disease, source, row["hpo_id"], row["qualifier"], row["source_line"]))
    return expected, duplicates


def compare(rows):
    names, links, positives, negatives = {}, defaultdict(set), defaultdict(dict), set()
    for row in rows:
        d, s, p = row["disease"], row["record"], row["finding"]
        names.update({d: row["diseaseName"], s: row["recordName"], p: row["findingName"]})
        links[d].add(s)
        if row["qualifier"] == "NOT":
            negatives.add((s, p))
        else:
            positives[s][p] = row["line"]
    normalized = lambda key: " ".join(names[key].casefold().split())
    name_hits = sum(normalized(d) == normalized(s) for d in links for s in links[d])
    totals = dict(links=sum(map(len, links.values())), sameName=name_hits, diseases=len(links),
                  multiRecord=0, pooled=0, supported=0, pooledMulti=0, splitOnly=0,
                  splitDiseases=0, negativeOnly=sum(p not in positives[s] for s, p in negatives))
    samples = []

    def entity(key):
        return {"id": key, "name": names[key]}

    def example(d, pair, together, counts):
        return {"disease": entity(d), "findings": [entity(k) for k in pair],
                "together": together, "pairCounts": counts}

    for disease, ids in sorted(links.items()):
        union = sorted(set().union(*(positives[s] for s in ids)))
        pooled = len(union) * (len(union) - 1) // 2
        totals["pooled"] += pooled
        if len(ids) == 1:
            totals["supported"] += pooled
            continue
        totals["multiRecord"] += 1
        totals["pooledMulti"] += pooled
        pairs = set().union(*(set(combinations(sorted(positives[s]), 2)) for s in ids))
        split = set(combinations(union, 2)) - pairs
        totals["supported"] += len(pairs)
        totals["splitOnly"] += len(split)
        if not split:
            continue
        totals["splitDiseases"] += 1
        counts = dict(pooled=pooled, supported=len(pairs), splitOnly=len(split),
                      records=[dict(entity(s), count=len(positives[s])) for s in sorted(ids)])
        # One short counterexample per affected disease, plus a supported control when possible.
        key = lambda pair: (sum(len(names[p]) for p in pair), pair)
        sample = example(disease, min(split, key=key), False, counts)
        samples.append(sample)
        if pairs:
            control = min(pairs, key=lambda pair: (-len(set(pair) & {x["id"] for x in sample["findings"]}), key(pair)))
            samples.append(example(disease, control, True, counts))
    assert totals["supported"] + totals["splitOnly"] == totals["pooled"]
    return totals, samples


def run():
    hashes = {key: digest(RAW / key) for key in ("mondo.obo", "phenotype.hpoa", "hp.obo")}
    assert hashes == {key: SOURCE_HASHES[key] for key in hashes}
    checksum = digest(GRAPH)
    assert checksum == json.loads((GRAPH.parent / "manifest.json").read_text())["artifact"]["sha256"]
    raw = subprocess.check_output([os.getenv("RELATE_BIN", ROOT / ".tools/relate"), "query", "-d", GRAPH,
                                   "--read-only", "--mode", "json", "--max-rows", "0", "--timeout", "90s"],
                                  input=QUERY.read_bytes(), env=dict(os.environ, RELATE_TELEMETRY="off"))
    rows = json.loads(raw)["data"]
    actual = {(r["disease"], r["record"], r["finding"], r["qualifier"] or "", r["line"]) for r in rows}
    expected, duplicates = source_lines()
    assert actual == expected, (len(actual), len(expected), list(actual - expected)[:3], list(expected - actual)[:3])
    counts, examples = compare(rows)
    return {"file": GRAPH.name, "sha256": checksum, "sources": hashes, "query": QUERY.read_text(),
            "verifiedLines": len(actual), "duplicateLines": duplicates, "counts": counts, "examples": examples}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    report = run()
    if parser.parse_args().check:
        assert report == json.loads(RESULT.read_text())
    else:
        RESULT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print(report["verifiedLines"], report["counts"])
    for item in report["examples"]:
        print(item["together"], item["disease"]["name"], "+".join(r["name"] for r in item["findings"]))
