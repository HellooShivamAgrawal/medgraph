"""Independently replay the name and identifier checks against original releases.

Run with --json for raw source locators for each split, or --raw-only to omit
the read-only .rl comparison. Use --require-forms on the enriched graph.
Use --raw-revisions to also verify each individual cached Wikidata revision.
All checks run offline. No importer, derived CSV,
cached summary or stored disagreement flag is used to derive the expected rows.
Reproducing the links does not validate the underlying medicine identities.
"""
import argparse
from collections import Counter, defaultdict
import csv
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import unicodedata
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data/raw"
RX = RAW / "rxnorm/RxNorm_full_prescribe_12072026.zip"
KG = RAW / "primekg/kg.csv"
MONDO = RAW / "mondo.obo"
P3345 = RAW / "wikidata/P3345.json"
P715 = RAW / "wikidata/P715.json"
PINS = {
    RX: "aed29ece757239fb5fab943ae4ac779576b781c13631b497ad0f370885389487",
    KG: "0a5a010fcd88dcec572a573d98c26c1c244a11567092b6161d3ded611cfb5c69",
    MONDO: "925a531c463303ea2c00e00ba9c9b36a9651ffcea288134f0bc5c40ee50d65b9",
    P3345: "a211e8ffa73490173c8125c0006d0440d562bee783c18bcb57423c2913f3f14b",
    P715: "8f3d1beca0c6880bb3738c66daa9b2b9e65f0778c5319de6ab915cd1fbf355b5",
}


def digest(path):
    h = sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def prime_drugs():
    active = set()
    for block in MONDO.read_text(encoding="utf8").split("\n[Term]\n")[1:]:
        term = block.split("\n\n", 1)[0]
        if term.startswith("id: MONDO:") and "\nis_obsolete: true" not in term:
            active.add(term.splitlines()[0].split(":")[-1])
    drugs = {}
    with KG.open(encoding="utf8", newline="") as stream:
        rows = csv.reader(stream)
        header = next(rows)
        for row in rows:
            if row[0] not in {"indication", "contraindication", "off-label use"}:
                continue
            rec = dict(zip(header, row))
            a, b = ("x", "y") if rec["x_type"] == "drug" else ("y", "x")
            require(rec[a+"_type"] == "drug" and rec[b+"_type"] == "disease", rows.line_num)
            key, name = rec[a+"_id"], rec[a+"_name"]
            if rec[a+"_source"] != "DrugBank" or not re.fullmatch("DB[0-9]+", key):
                continue
            target, source = rec[b+"_id"], rec[b+"_source"]
            if not ((source == "MONDO" and target.zfill(7) in active) or
                    (source == "MONDO_grouped" and re.fullmatch(r"[0-9]{1,7}(_[0-9]{1,7})+", target))):
                continue
            first = drugs.setdefault(key, (name, rows.line_num))
            require(first[0] == name, f"Inconsistent names on {key}")
    return drugs


def ingredients(archive):
    names, labels = {}, defaultdict(dict)
    with archive.open("rrf/RXNCONSO.RRF") as stream:
        for n, row in enumerate(stream, 1):
            f = row.decode().split("|")
            if (f[1], f[11], f[16]) == ("ENG", "RXNORM", "N") and f[12] in {"IN", "PIN"}:
                first = names.setdefault(f[0], (f[14], n, f[12]))
                require((first[0], first[2]) == (f[14], f[12]), f"Ambiguous RxCUI {f[0]}")
            elif (f[11], f[12], f[16]) == ("MTHSPL", "SU", "N") and re.fullmatch("[A-Z0-9]{10}", f[13]):
                labels[f[0]].setdefault(f[13], n)
    return names, labels


def unique_names(source):
    groups = defaultdict(list)
    for identifier, row in source.items():
        normalized = unicodedata.normalize("NFC", row[0]).casefold().split()
        if normalized:
            groups[tuple(normalized)].append(identifier)
    return {k: ids[0] for k, ids in groups.items() if len(ids) == 1}


def identifiers(path, population):
    # Measure uniqueness across the entire property, before any local filtering.
    values, items = defaultdict(set), defaultdict(set)
    for row in json.loads(path.read_bytes())["results"]["bindings"]:
        value = row["id"]["value"]
        qid = row["item"]["value"].rsplit("/", 1)[1]
        require(re.fullmatch(r"Q[1-9][0-9]*", qid), f"Invalid item {qid}")
        values[qid].add(value)
        items[value].add(qid)
    accepted, excluded = {}, {}
    for literal in population:
        choices = items[literal]
        if not choices:
            excluded[literal] = "absent"
        elif len(choices) != 1:
            excluded[literal] = "multiple_items"
        elif len(values[next(iter(choices))]) != 1:
            excluded[literal] = "multiple_values"
        else:
            accepted[literal] = next(iter(choices))
    return accepted, excluded, values


def rx_links(archive, rx):
    # RXNREL describes concept 2 relative to concept 1. Join both directions
    # on their IN and PIN identifiers, retaining the distinct source RUIs.
    links = defaultdict(dict)
    with archive.open("rrf/RXNREL.RRF") as stream:
        for n, row in enumerate(stream, 1):
            if b"|form_of|" not in row and b"|has_form|" not in row:
                continue
            f = row.decode().split("|")
            if f[10] != "RXNORM" or f[14] not in {"", "N"} or not {f[0], f[4]} <= rx.keys():
                continue
            pair = (f[0], f[4]) if f[7] == "form_of" else (f[4], f[0])
            require((rx[pair[0]][2], rx[pair[1]][2]) == ("IN", "PIN"), f"Unexpected type on {pair}")
            require(f[7] not in links[pair] and f[8], f"Duplicate or missing RUI on {pair}")
            links[pair][f[7]] = {"line": n, "rui": f[8]}
    require(links and all(set(v) == {"form_of", "has_form"} for v in links.values()), "Missing inverse")
    return links


def best_values(statements):
    selected = [s for s in statements if s["rank"] == "preferred"]
    if not selected:
        selected = [s for s in statements if s["rank"] == "normal"]
    return {s["value"] for s in selected if s["snaktype"] == "value"}


def check_revisions(split, r, d, raw_rx, raw_drug, raw_revisions):
    items = json.loads((ROOT / "data/curated/identity-revisions.json").read_bytes())["items"]
    require(set(items) == {q for x, y in split for q in (r[x], d[y])}, "Unexpected item selection")
    for qid, entry in items.items():
        for prop, source in [("P3345", raw_rx), ("P715", raw_drug)]:
            require(best_values(entry[prop]) == source[qid], f"{qid} {prop} differs from property export")
        if not raw_revisions:
            continue
        path = RAW / "identity-revisions" / f"{qid}-{entry['revision']}.json"
        raw = json.loads(path.read_bytes())["entities"][qid]
        require(raw["id"] == qid and raw["lastrevid"] == entry["revision"], f"Unexpected revision for {qid}")
        require(raw["labels"].get("en", {}).get("value") == entry["label"], f"Label differs on {qid}")
        for prop in ("P3345", "P715", "P652"):
            original = Counter()
            for claim in raw["claims"].get(prop, []):
                snak = claim["mainsnak"]
                original[(claim["id"], claim["rank"], snak["snaktype"], snak.get("datavalue", {}).get("value"),
                          sum(map(len, claim.get("qualifiers", {}).values())), len(claim.get("references", [])))] += 1
            observed = Counter((s["id"], s["rank"], s["snaktype"], s["value"], s["qualifiers"], s["references"])
                               for s in entry[prop])
            require(original == observed, f"Statement mismatch for {qid} {prop}")
    return items


def check_codes(entry, source):
    wd = best_values(entry["P652"])
    if not wd or not source:
        status = "missing"
    elif len(wd) != 1 or len(source) != 1:
        status = "ambiguous"
    else:
        status = "same" if wd == set(source) else "different"
    return dict(status=status, bestRankP652=sorted(wd), activeSULines=dict(sorted(source.items())))


def compare_graph(db, rx, drugs, r, d, matches, split, enriched, rx_gaps, db_gaps, labels, links, items):
    # Compare bags of rows, including source locations. Duplicates must fail.
    statements, expected = [], Counter()
    for label, prefix, prop, names, qids, gaps in [
        ("RxNormIngredient", "RXNORM:", "P3345", rx, r, rx_gaps),
        ("PrimeDrug", "DRUGBANK:", "P715", drugs, d, db_gaps),
    ]:
        extra = ["n.wikidata_resolution"] if enriched else []
        if enriched and label == "RxNormIngredient":
            extra.extend(["n.spl_unii", "n.spl_lines"])
        projection = ", ".join(["n.id", "n.name", "i.id", "w.property", "w.value"] + extra)
        statements.append(f"""MATCH (n:{label})
            OPTIONAL MATCH (n)-[w:WIKIDATA_ID]->(i:WikidataItem)
            RETURN [{projection}] AS record""")
        for key, rec in names.items():
            qid = qids.get(key)
            attrs = [gaps.get(key, "unique")] if enriched else []
            if enriched and label == "RxNormIngredient":
                codes = sorted(labels[key])
                attrs.extend([",".join(codes), ",".join(str(labels[key][k]) for k in codes)])
            expected[(prefix+key, rec[0], qid, prop if qid else None, key if qid else None, *attrs)] += 1
    statements.append("""MATCH (r:RxNormIngredient)-[e:RXNORM_CANDIDATE_FOR]->(d:PrimeDrug)
        RETURN [r.id, d.id, e.wikidata_status, e.source_line] AS record""")
    for x, y in matches:
        expected["RXNORM:"+x, "DRUGBANK:"+y, "conflict" if (x, y) in split else None, rx[x][1]] += 1
    if enriched:
        statements.append("""MATCH (w:WikidataItem) WHERE w.review_json IS NOT NULL
            RETURN [w.id, w.review_json] AS record""")
        for qid, entry in items.items():
            expected[qid, json.dumps(entry, sort_keys=True)] += 1
        statements.append("""MATCH (p)-[f:RXNORM_FORM_OF]->(i)
            RETURN [p.id, i.id, f.rui, f.source_line, f.inverse_rui, f.inverse_line,
                    f.source_id, f.source_file] AS record""")
        for (x, z), pair in links.items():
            edge, back = pair["form_of"], pair["has_form"]
            expected["RXNORM:"+z, "RXNORM:"+x, edge["rui"], edge["line"], back["rui"], back["line"],
                     "rxnorm.cpc", "rrf/RXNREL.RRF"] += 1
    result = subprocess.check_output([
        os.environ.get("RELATE_BIN", str(ROOT / ".tools/relate")), "query",
        "-d", str(db), "--read-only", "--max-rows", "0", "--jsonl", "-c", ";\n".join(statements)
    ], text=True)
    observed = Counter(tuple(json.loads(line)["record"]) for line in result.splitlines())
    require(expected == observed, f"Missing: {list((expected-observed).items())[:3]}, "
            f"unexpected: {list((observed-expected).items())[:3]}")


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--database", type=Path, default=ROOT / "data/derived/medicine-demo.rl")
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument("--raw-only", action="store_true")
    mode.add_argument("--require-forms", action="store_true")
    cli.add_argument("--json", action="store_true")
    cli.add_argument("--raw-revisions", action="store_true")
    args = cli.parse_args()
    for path, h in PINS.items():
        require(digest(path) == h, f"Check the source version of {path}")
    drugs = prime_drugs()
    with ZipFile(RX) as archive:
        rx, labels = ingredients(archive)
        rx_names, drug_names = unique_names(rx), unique_names(drugs)
        matches = {(rx_names[k], drug_names[k]) for k in rx_names.keys() & drug_names.keys()}
        r, rx_gaps, raw_values = identifiers(P3345, rx)
        d, db_gaps, raw_drug = identifiers(P715, drugs)
        by_item = {q: x for x, q in r.items()}
        shared = {(by_item[q], y) for y, q in d.items() if q in by_item}
        split = {(x, y) for x, y in matches if x in r and y in d and r[x] != d[y]}
        gaps = Counter()
        for x, y in matches - shared - split:
            reasons = {rx_gaps.get(x), db_gaps.get(y)} - {None}
            ambiguous = bool(reasons - {"absent"})
            gaps["both" if ambiguous and "absent" in reasons else "ambiguous" if ambiguous else "absent"] += 1
        alt = {(x, y): by_item.get(d[y]) for x, y in split}
        links = rx_links(archive, rx)
    items = check_revisions(split, r, d, raw_values, raw_drug, args.raw_revisions)
    details = []
    for x, y in sorted(split, key=lambda pair: rx[pair[0]][0]):
        z = alt[x, y]
        details.append(dict(rx=x, name=rx[x][0], rxLine=rx[x][1], rxType=rx[x][2], rxItem=r[x],
                            drug=y, drugName=drugs[y][0], kgLine=drugs[y][1], drugItem=d[y],
                            rxUNII=check_codes(items[r[x]], labels[x]),
                            alternateUNII=check_codes(items[d[y]], labels[z]) if z else None,
                            alternateValues=sorted(raw_values[d[y]]), alternate=z,
                            alternateName=rx[z][0] if z else None, alternateLine=rx[z][1] if z else None,
                            alternateType=rx[z][2] if z else None, formOf=links.get((x, z), {}).get("form_of")))
    summary = dict(ingredients=len(rx), drugs=len(drugs), names=len(matches), same=len(matches & shared),
                   split=len(split), incomplete=sum(gaps.values()), incompleteReasons=dict(gaps),
                   additional=len(shared - matches), formOf=sum(bool(row["formOf"]) for row in details),
                   alternateOutsideScope=sum(bool(raw_values[d[y]] - rx.keys()) for x, y in split),
                   noAlternateValue=sum(not raw_values[d[y]] for x, y in split))
    for key in ("rxUNII", "alternateUNII"):
        summary[key] = dict(Counter(row[key]["status"] for row in details if row[key]))
    if args.raw_revisions:
        summary["checkedRawRevisions"] = len(items)
    if not args.raw_only:
        compare_graph(args.database, rx, drugs, r, d, matches, split, args.require_forms,
                      rx_gaps, db_gaps, labels, links, items)
        if args.require_forms:
            summary.update(checkedFormEdges=len(links), checkedResolutions=len(rx) + len(drugs),
                           ingredientsWithLabelCodes=sum(bool(labels[k]) for k in rx))
        summary["matchedGraphSHA256"] = digest(args.database)
    print(json.dumps({"summary": summary, "splits": details} if args.json else summary, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
