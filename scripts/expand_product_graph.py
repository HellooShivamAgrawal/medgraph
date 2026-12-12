"""Add source-scoped US-label formulations and adverse-section mentions to a new bundle."""

import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

from build_graph import DERIVED, RAW, RELATE, first, terms, write_json
from clinical_links import INDEX as LABELS, MANIFEST as RELEASE, SECTION_INDEX as SECTIONS
from fetch_sources import SOURCE_HASHES, digest
from label_variants import INDEX as VARIANTS, INDEX_SHA256


SCOPE = "openfda-label-edition"
MATCHER = "Unique whole HPO preferred name or EXACT synonym; longest span"
HPO = RAW / "hp.obo"
PATHS = {
    "standard": ("USPrescriptionLabel", "HAS_LABEL_SECTION", "USLabelSection"),
    "variant": ("USLabelVariant", "HAS_VARIANT_SECTION", "USLabelVariantSection"),
}
# One-word HPO names can be instructions or ordinary prose. Keep a reviewed
# vocabulary for these; unambiguous multiword terms use the full release.
SINGLE = frozenset(""
    "acne anemia anaphylaxis angioedema anorexia anxiety apnea arrhythmia asthenia ataxia bleeding "
    "bradycardia bronchospasm chills constipation cough cyanosis dehydration delirium depression diarrhea "
    "diplopia dizziness drowsiness dysgeusia dyspepsia dyspnea dysuria edema encephalopathy euphoria fatigue "
    "fever flushing hallucinations headache hemorrhage hepatotoxicity hiccups hyperglycemia hyperkalemia "
    "hypertension hyperthermia hypoglycemia hypokalemia hypotension hypothermia hypoxia insomnia irritability "
    "jaundice leukopenia lymphopenia malaise myalgia nausea neutropenia palpitations pancreatitis paresthesia "
    "pneumonitis pruritus rash retinopathy rhabdomyolysis rigidity sedation seizure seizures somnolence "
    "stomatitis stroke syncope tachycardia thrombocytopenia tinnitus tremor urticaria vertigo vomiting wheezing"
.split())
WORD = re.compile(r"[^\W_]+(?:[-‐‑–—'][^\W_]+)*", re.UNICODE)
DASH = str.maketrans({c: "-" for c in "‐‑–—"})
TAG = re.compile(r"<[^>]*>")
TABLE = re.compile(r"<table\b[^>]*>(.*?)</table\s*>", re.I | re.S)
TR = re.compile(r"<tr\b[^>]*>(.*?)</tr\s*>", re.I | re.S)
CELL = re.compile(r"<t([dh])\b[^>]*>(.*?)</t\1\s*>", re.I | re.S)
STRENGTH = re.compile(r"(?<![\w/])\d[\d,.]*\s*(?:mcg|µg|μg|mg|g|mEq|units?|IU|%)\b|\d+(?:\.\d+)?\s*%", re.I)
EXACT_SYNONYM = re.compile(r'^"((?:[^"\\]|\\.)+)" EXACT\b(?!.*\bDEPRECATED\b)')


def read_verified(path, expected):
    contents = path.read_bytes()
    if sha256(contents).hexdigest() != expected:
        raise ValueError(f"Pinned source differs: {path.name}")
    return json.loads(contents)


def label_sources():
    release = json.loads(RELEASE.read_text(encoding="utf-8"))
    labels = read_verified(LABELS, release["index_sha256"])
    sections = read_verified(SECTIONS, release["sections_sha256"])
    variants = read_verified(VARIANTS, INDEX_SHA256)
    by_id = {label["id"]: {"kind": "standard", "label": label, "sections": {}} for label in labels}
    for row in sections:
        product = by_id[row["id"]]
        label = product["label"]
        if any(row[key] != label[key] for key in ("version", "part", "record", "rx")):
            raise ValueError(f"Section disagrees with label identity: {row['id']}")
        if row["field"] in product["sections"]:
            raise ValueError(f"Repeated section field for {row['id']}: {row['field']}")
        product["sections"][row["field"]] = row["values"]
    for label in variants:
        if label["id"] in by_id:
            raise ValueError(f"The variant duplicates a primary label: {label['id']}")
        by_id[label["id"]] = {"kind": "variant", "label": label,
                               "sections": {row["field"]: row["values"] for row in label["sections"]}}
    return release, by_id


def name_key(text):
    return " ".join(text.translate(DASH).casefold().split())


def vocabulary(entries):
    candidates = defaultdict(dict)
    for term in entries:
        identifier, name = first(term, "id"), first(term, "name")
        if not identifier.startswith("HP:") or first(term, "is_obsolete") == "true":
            continue
        aliases = [match[1] for item in term.get("synonym", []) if (match := EXACT_SYNONYM.match(item))]
        for value, method in [(name, "preferred name"), *((alias, "EXACT synonym") for alias in aliases)]:
            key = name_key(value)
            if not key or (" " not in key and key not in SINGLE):
                continue
            candidates[key].setdefault(identifier, method)
    return {key: next(iter(ids.items())) if len(ids) == 1 else None for key, ids in candidates.items()}


def retained_matches(text, names):
    # Keep original coordinates and prevent matching across markup boundaries.
    scan = TAG.sub(lambda match: "|" + " " * (len(match[0]) - 1), text)
    words = list(WORD.finditer(scan))
    offset = 0
    while offset < len(words):
        start = words[offset].start()
        previous_end = start
        longest = None
        for index in range(offset, min(len(words), offset + 10)):
            word = words[index]
            if index > offset and not scan[previous_end:word.start()].isspace():
                break
            previous_end = word.end()
            key = name_key(scan[start:previous_end])
            if key in names:
                longest = (index, previous_end, names[key])
        if longest:
            index, end, hit = longest
            if hit:
                yield start, end, *hit
            offset = index + 1
        else:
            offset += 1


def table_matches(text, names):
    for table in TABLE.finditer(text):
        for row in TR.finditer(text, table.start(1), table.end(1)):
            cells = list(CELL.finditer(text, row.start(1), row.end(1)))
            if len(cells) < 2 or cells[0][1].lower() != "d":
                continue
            left = cells[0]
            visible = []
            cursor = left.start(2)
            for tag in TAG.finditer(text, left.start(2), left.end(2)):
                if (chunk := text[cursor:tag.start()].strip()):
                    visible.append((text.index(chunk, cursor, tag.start()), chunk))
                cursor = tag.end()
            if (chunk := text[cursor:left.end(2)].strip()):
                visible.append((text.index(chunk, cursor, left.end(2)), chunk))
            if not visible or any(not re.fullmatch(r"[\d*†‡]+", chunk) for _, chunk in visible[1:]):
                continue
            start, chunk = visible[0]
            if hit := names.get(name_key(chunk)):
                yield start, start + len(chunk), *hit


def strength_locator(sections):
    for field in ("dosage_forms_and_strengths", "active_ingredient"):
        for index, text in enumerate(sections.get(field, [])):
            match = STRENGTH.search(text[:800])
            if not match:
                continue
            start = max(0, text.rfind("\n", 0, match.start()) + 1, match.start() - 200)
            stop = min(len(text), max(match.end() + 150, start + 300))
            if stop < len(text):
                stop = max(match.end(), text.rfind(" ", match.end(), stop))
            return {"strength_field": field, "strength_value_index": index, "strength_start": start,
                    "strength_end": stop, "strength_text": text[start:stop]}
    return {}


def expansion(products, names):
    forms, mentions = defaultdict(list), defaultdict(list)
    for product, record in sorted(products.items()):
        kind, label, sections = (record[key] for key in ("kind", "label", "sections"))
        version = label["version"]
        route = label["route"].strip()
        if not route or not version:
            continue
        brand = label["brand_name"] or label["generic"]
        properties = {"id": f"OPENFDA-FORM:{product}:{version}", "name": f"{brand} · {route.lower()}",
                      "route": route, "scope": SCOPE, "product_id": product, "product_version": version,
                      **strength_locator(sections)}
        forms[kind].append({"product": product, "version": version, "properties": properties})
        for field, context, finder in (("adverse_reactions", "section_text", retained_matches),
                                        ("adverse_reactions_table", "table_cell", table_matches)):
            found = set()
            for index, text in enumerate(sections.get(field, [])):
                for start, end, phenotype, method in finder(text, names):
                    if phenotype in found:
                        continue
                    found.add(phenotype)
                    key = f"{product}/{version}/{field}/{phenotype}"
                    mentions[kind].append({"product": product, "version": version, "phenotype": phenotype,
                        "properties": {"id": "OPENFDA-LABEL-MENTION:" + sha256(key.encode()).hexdigest(),
                            "term": text[start:end], "field": field, "value_index": index, "start": start,
                            "end": end, "context": context, "match_method": method}})
    return forms, mentions


def statements():
    chunks = ["CREATE INDEX expanded_rx_label_id IF NOT EXISTS FOR (p:USPrescriptionLabel) ON (p.id)"]
    for kind, (product, edge, section) in PATHS.items():
        chunks.extend([f"""
            UNWIND ${kind}_forms AS row
            MATCH (p:{product} {{id:row.product, version:row.version}})-[:DEFINED_IN]->(:SourceRelease {{id:'openfda-labels'}})
            CREATE (f:DrugFormulation) SET f=row.properties
            CREATE (p)-[:HAS_FORMULATION]->(f)
            RETURN '{kind} forms' AS operation, count(f) AS total
        """, f"""
            MATCH (p:{product})-[:HAS_FORMULATION]->(f:DrugFormulation {{scope:'{SCOPE}'}}),
                  (p)-[:{edge}]->(s:{section})
            WHERE s.field = f.strength_field
            CREATE (f)-[:HAS_STRENGTH_SOURCE]->(s)
            RETURN '{kind} strengths' AS operation, count(s) AS total
        """, f"""
            UNWIND ${kind}_mentions AS row
            MATCH (p:{product} {{id:row.product, version:row.version}})-[:HAS_FORMULATION]->(f:DrugFormulation {{scope:'{SCOPE}'}}),
                  (p)-[:{edge}]->(s:{section} {{field:row.properties.field}}), (h:Phenotype {{id:row.phenotype}})
            CREATE (m:LabelReactionMention) SET m=row.properties
            CREATE (f)-[:HAS_LABEL_REACTION_MENTION]->(m)-[:LOCATED_IN_LABEL_SECTION]->(s)
            CREATE (m)-[:MATCHES_PHENOTYPE_NAME]->(h)
            RETURN '{kind} mentions' AS operation, count(m) AS total
        """])
    return ";\n".join(chunk.strip() for chunk in chunks) + ";\n"


def cli(binary, *args, **kwargs):
    result = subprocess.run([str(binary), *map(str, args)], text=True, capture_output=True,
                            env={**os.environ, "RELATE_TELEMETRY": "off"}, **kwargs)
    if result.returncode:
        raise RuntimeError(f"Relate {args[0]} exited {result.returncode}: {result.stderr.strip() or result.stdout[-1500:]}")
    return result.stdout


def graph_rows(binary, database, query):
    return [json.loads(line) for line in cli(binary, "query", "-d", database, "--read-only", "--mode", "jsonl",
                                              "--max-rows", "0", "--timeout", "180", query).splitlines() if line]


def verify_paths(binary, database, products, forms, mentions):
    rows = graph_rows(binary, database, f"""
        MATCH (p)-[:HAS_FORMULATION]->(f:DrugFormulation {{scope:'{SCOPE}'}}),
              (p)-[:DEFINED_IN]->(release:SourceRelease {{id:'openfda-labels'}})
        OPTIONAL MATCH (f)-[:HAS_STRENGTH_SOURCE]->(s)<-[:HAS_LABEL_SECTION|HAS_VARIANT_SECTION]-(p)
        RETURN properties(f) AS properties, p.id AS product, p.version AS version, p.route AS route,
               p.part AS archive, p.record AS record, s.field AS strengthField,
               CASE WHEN s IS NULL THEN null ELSE s.values[f.strength_value_index] END AS strengthValue
    """)
    all_forms = [row for group in forms.values() for row in group]
    expected = {row["properties"]["id"]: row for row in all_forms}
    if len(rows) != len(expected):
        raise ValueError("Reopened graph formulation paths differ in count")
    for row in rows:
        product = row["product"]
        label = products[product]["label"]
        form = row["properties"]
        if expected.pop(form["id"], None) != {"properties": form, "product": product, "version": row["version"]}:
            raise ValueError("Reopened graph contains a duplicate or different formulation")
        if row["route"].strip() != form["route"] or (row["archive"], row["record"]) != (label["part"], label["record"]):
            raise ValueError(f"Reopened label provenance differs for {product}")
        if row["strengthField"] != form.get("strength_field"):
            raise ValueError(f"Strength source field disagrees for {product}")
        if row["strengthField"] and row["strengthValue"][form["strength_start"]:form["strength_end"]] != form["strength_text"]:
            raise ValueError(f"Strength source offset disagrees for {product}")
    rows = graph_rows(binary, database, f"""
        MATCH (p)-[:HAS_FORMULATION]->(:DrugFormulation {{scope:'{SCOPE}'}})
              -[:HAS_LABEL_REACTION_MENTION]->(m:LabelReactionMention)-[:MATCHES_PHENOTYPE_NAME]->(h:Phenotype),
              (m)-[:LOCATED_IN_LABEL_SECTION]->(s)<-[:HAS_LABEL_SECTION|HAS_VARIANT_SECTION]-(p)
        RETURN p.id AS product, p.version AS version, h.id AS phenotype, s.field AS field, properties(m) AS properties,
               substring(s.values[m.value_index], m.start, m.end - m.start) AS storedTerm
    """)
    all_mentions = [row for group in mentions.values() for row in group]
    if len(rows) != len(all_mentions):
        raise ValueError("Reopened graph's complete mention paths differ in count")
    expected = {row["properties"]["id"]: row for row in all_mentions}
    for row in rows:
        field = row.pop("field")
        stored_term = row.pop("storedTerm")
        prop = row["properties"]
        if field != prop["field"] or expected.pop(prop["id"], None) != row:
            raise ValueError("Reopened graph mention differs from the product, term or exact section")
        if stored_term != prop["term"]:
            raise ValueError(f"Stored label text differs at mention {prop['id']}")
        value = products[row["product"]]["sections"][field][prop["value_index"]]
        if value[prop["start"]:prop["end"]] != prop["term"]:
            raise ValueError(f"Mention locator does not reproduce {prop['id']}")


def materialize(binary, source, output, products, forms, mentions, stats):
    manifest_path = output.with_suffix(".manifest.json")
    if source.resolve() == output.resolve() or output.exists() or manifest_path.exists() or output.suffix != ".rl":
        raise ValueError("Choose a new .rl output and keep the base file unchanged")
    base = json.loads(source.with_suffix(".manifest.json").read_text(encoding="utf-8"))
    checksum = digest(source)
    if checksum != base["artifact"]["sha256"]:
        raise ValueError("The base bundle differs from its manifest")
    with tempfile.TemporaryDirectory(prefix="product-graph-", dir=output.parent) as temporary:
        stage = Path(temporary)
        working = stage / "working"
        portable = stage / output.name
        cli(binary, "clone", source, working)
        parameters = []
        for kind in PATHS:
            for key, rows in ((f"{kind}_forms", forms[kind]), (f"{kind}_mentions", mentions[kind])):
                payload = stage / f"{key}.json"
                payload.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
                parameters.extend(["--fetch-params", f"{key}={payload}"])
        log = cli(binary, "query", "-d", working, "--mode", "jsonl", "--timeout", "180", *parameters, input=statements())
        observed = {row["operation"]: row["total"] for line in log.splitlines() if line
                    if (row := json.loads(line)) and "operation" in row}
        expected = {}
        for kind in PATHS:
            expected.update({f"{kind} forms": len(forms[kind]), f"{kind} mentions": len(mentions[kind]),
                             f"{kind} strengths": sum("strength_field" in f["properties"] for f in forms[kind])})
        if observed != expected:
            raise ValueError(f"Overlay writes did not reconcile: {observed} vs {expected}")
        cli(binary, "clone", working, portable)
        verify_paths(binary, portable, products, forms, mentions)
        counts = graph_rows(binary, portable, """
            MATCH (n) UNWIND labels(n) AS name RETURN 'nodes' AS kind, name, count(*) AS total
            UNION ALL
            MATCH ()-[r]->() RETURN 'relationships' AS kind, type(r) AS name, count(*) AS total
        """)
        manifest = {**base, "profile": "local-research-product-labels"}
        info = json.loads(cli(binary, "info", "--json", "-d", portable))
        manifest["artifact"] = {**info, "file": output.name, "sha256": digest(portable)}
        manifest["counts"] = {kind: {r["name"]: r["total"] for r in counts if r["kind"] == kind}
                              for kind in ("nodes", "relationships")}
        if any(manifest["counts"]["relationships"].get(name) != base["counts"]["relationships"].get(name)
               for name in ("DESCRIBES_REACTION", "REPORTED_WITH_REACTION", "LABEL_REACTION_MENTION")):
            raise ValueError("A preexisting reaction relationship changed")
        manifest["verification"] = {**base["verification"], "product_label_expansion": {**stats, "base_sha256": checksum,
            "checks": "All formulations, section/version paths, terminology links and character offsets reproduced on reopen"}}
        manifest["dependencies"] = {**base["dependencies"], "rebuild": [*base["dependencies"]["rebuild"],
            "scripts/expand_product_graph.py and the pinned openFDA label-section and HPO inputs"]}
        if digest(source) != checksum:
            raise ValueError("The base bundle changed during staging")
        draft = stage / manifest_path.name
        write_json(draft, manifest)
        portable.replace(output)
        draft.replace(manifest_path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=DERIVED / "medicine-demo.rl")
    parser.add_argument("--output", type=Path, default=DERIVED / "medicine-expanded.rl")
    parser.add_argument("--relate", type=Path, default=RELATE)
    parser.add_argument("--dry-run", action="store_true", help="Show the planned expansion without opening a graph")
    parser.add_argument("--verify", action="store_true", help="Reopen the output and verify its source paths")
    args = parser.parse_args()
    if digest(HPO) != SOURCE_HASHES[HPO.name]:
        raise ValueError("Pinned HPO file differs")
    release, products = label_sources()
    forms, mentions = expansion(products, vocabulary(terms(HPO)))
    status = Counter(row["properties"]["context"] for group in mentions.values() for row in group)
    stats = {"scope": SCOPE, "release": release["export_date"], "matching": MATCHER,
             "offsets": "Zero-based, end-exclusive Unicode code-point offsets in a label section array value",
             "formulations": sum(map(len, forms.values())), "mentions": sum(status.values()),
             "strength_sources": sum("strength_field" in row["properties"] for group in forms.values() for row in group),
             "by_context": dict(status), "products_with_mentions": len({r["product"] for group in mentions.values() for r in group})}
    print(json.dumps(stats, indent=2), flush=True)
    if args.verify:
        verify_paths(args.relate.resolve(), args.output.resolve(), products, forms, mentions)
    elif not args.dry_run:
        materialize(args.relate.resolve(), args.source.resolve(), args.output.resolve(), products, forms, mentions, stats)


if __name__ == "__main__":
    main()
