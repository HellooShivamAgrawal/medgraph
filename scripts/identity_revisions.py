"""Pin and verify Wikidata statements for the split medicine pairs.

Run without arguments for the offline check. --fetch checks the individual
revisions against Wikidata (and caches them under ignored data/raw/). If no
snapshot exists, --fetch builds one from the research graph's source audit.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import csv
import gzip
from hashlib import sha256
import json
from pathlib import Path
import re
import sys
import threading
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
CURATED = ROOT / "data/curated"
SNAPSHOT = CURATED / "identity-revisions.json"
CACHE = ROOT / "data/raw/identity-revisions"
AUDIT = ROOT / "data/derived/demo-source-audit.json"
PROPERTIES = ("P3345", "P715", "P652")
BASE = "https://www.wikidata.org/wiki/Special:"
LOCK = threading.Lock()
NEXT = 0.0


def targets():
    pairs = json.loads(AUDIT.read_text())["wikidata"]["medicine_pairs"]["conflicts"]
    return {row[k] for row in pairs for k in ("rxnorm_item", "drug_item")}


def throttle(delay=0):
    global NEXT
    with LOCK:
        if delay:
            NEXT = max(NEXT, time.monotonic() + delay)
            return
        time.sleep(max(0, NEXT - time.monotonic()))
        NEXT = time.monotonic() + 0.4


def download(qid, revision):
    url = BASE + "EntityData/" + qid + ".json"
    if revision:
        url += "?revision=" + str(revision)
    request = urllib.request.Request(url, headers={
        "User-Agent": "MedGraphDemo/1.0 (read-only Wikidata identifier comparison)",
    })
    for attempt in range(4):
        throttle()
        try:
            with urllib.request.urlopen(request, timeout=22) as response:
                return response.read()
        except (urllib.error.URLError, TimeoutError) as error:
            if attempt == 3 or getattr(error, "code", 500) in (400, 401, 403, 404):
                raise
            retry = getattr(error, "headers", {}).get("Retry-After", "")
            throttle(int(retry) if retry.isdigit() else 2 ** (attempt + 1))


def statement(claim):
    snak = claim["mainsnak"]
    return {
        "id": claim["id"],
        "value": snak.get("datavalue", {}).get("value"),
        "snaktype": snak["snaktype"],
        "rank": claim["rank"],
        "qualifiers": sum(len(v) for v in claim.get("qualifiers", {}).values()),
        "references": len(claim.get("references", [])),
    }


def extract(qid, revision=None):
    if not re.fullmatch(r"Q[1-9][0-9]*", qid):
        raise ValueError(f"Invalid item ID {qid}")
    cached = CACHE / f"{qid}-{revision}.json"
    if not revision:
        cached = max(CACHE.glob(f"{qid}-*.json"), key=lambda x: x.stat().st_mtime, default=cached)
    raw = cached.read_bytes() if cached.exists() else download(qid, revision)
    item = json.loads(raw)["entities"][qid]
    rev = item["lastrevid"]
    if item["id"] != qid or item["type"] != "item" or (revision and rev != revision):
        raise ValueError(f"Unexpected entity or revision for {qid}")
    target = CACHE / f"{qid}-{rev}.json"
    if not target.exists():
        target.write_bytes(raw)
    return {
        "label": item.get("labels", {}).get("en", {}).get("value"),
        "revision": rev,
        "modified": item["modified"],
        "url": BASE + "PermanentLink/" + str(rev),
        **{p: sorted(map(statement, item.get("claims", {}).get(p, [])),
                     key=lambda s: s["id"]) for p in PROPERTIES},
    }


def collect(revisions):
    CACHE.mkdir(parents=True, exist_ok=True)
    results, errors = {}, []
    with ThreadPoolExecutor(max_workers=3) as pool:
        jobs = {pool.submit(extract, qid, revisions[qid]): qid for qid in sorted(revisions)}
        for job in as_completed(jobs):
            qid = jobs[job]
            try:
                results[qid] = job.result()
            except (KeyError, ValueError, OSError) as error:
                errors.append(qid)
                print(qid, str(error)[:150], file=sys.stderr)
    if errors:
        raise ValueError(f"{len(errors)} failures. Rerun --fetch to resume. No partial snapshot published.")
    return results


def best(claims):
    # Wikidata's wdt: namespace exports best-rank statements.
    rank = "preferred" if any(c["rank"] == "preferred" for c in claims) else "normal"
    return {c["value"] for c in claims if c["rank"] == rank and c["snaktype"] == "value"}


def verify(items):
    if AUDIT.exists() and set(items) != targets():
        raise ValueError("Item selection differs from the local research graph audit")
    for qid, item in items.items():
        if not re.fullmatch(r"Q[1-9][0-9]*", qid) or not isinstance(item["revision"], int):
            raise ValueError("Invalid Wikidata item or revision")
        if item["url"] != BASE + "PermanentLink/" + str(item["revision"]):
            raise ValueError(f"Incorrect permalink for {qid}")
        for prop in PROPERTIES:
            for claim in item[prop]:
                if not claim["id"].startswith(qid + "$") or claim["rank"] not in {"normal", "preferred", "deprecated"}:
                    raise ValueError(f"Invalid statement for {qid} {prop}")
    with gzip.open(CURATED / "wikidata-ids.tsv.gz", "rt", encoding="utf-8") as f:
        pinned = {(r["item"], r["property"], r["value"]) for r in csv.DictReader(f, delimiter="\t")
                  if r["item"] in items and r["property"] in ("P3345", "P715")}
    observed = {(qid, prop, value) for qid, item in items.items()
                for prop in ("P3345", "P715") for value in best(item[prop])}
    if observed != pinned:
        raise ValueError(f"Direct-property snapshot differs from individual revisions: {sorted(pinned ^ observed)}")
    print(f"{len(items)} Wikidata revisions. {len(observed)} P3345/P715 values match the local WDQS snapshot.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true", help="Retrieve uncached revisions from Wikidata")
    args = parser.parse_args()
    if SNAPSHOT.exists():
        snapshot = json.loads(SNAPSHOT.read_text())
        items = snapshot["items"]
        if args.fetch and collect({q: i["revision"] for q, i in items.items()}) != items:
            raise ValueError("Replayed statement data differs from the pinned revisions")
    elif args.fetch:
        items = collect(dict.fromkeys(targets()))
    else:
        parser.error("No checked-in statement snapshot. Run with --fetch after building the source audit.")
    verify(items)
    metadata = {
        "source": "Wikidata",
        "attribution": "Wikidata contributors",
        "license": "CC0-1.0",
        "terms_url": "https://www.wikidata.org/wiki/Wikidata:Licensing",
        "source_url": BASE + "EntityData/{item}.json?revision={revision}",
        "selection": "Both endpoints of name matches reaching different retained Wikidata items",
        "properties": {"P3345": "RxNorm CUI", "P715": "DrugBank ID", "P652": "UNII"},
        "wdqs_sha256": sha256((CURATED / "wikidata-ids.tsv.gz").read_bytes()).hexdigest(),
        "items": dict(sorted(items.items())),
    }
    if SNAPSHOT.exists():
        if metadata != snapshot:
            raise ValueError("Metadata or WDQS checksum differs from pinned data")
    else:
        SNAPSHOT.write_text(json.dumps(metadata, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
