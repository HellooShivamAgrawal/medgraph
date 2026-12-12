"""Audit shared named ingredients in PMBI pack pairs and preserve warning scope."""

import argparse
import csv
from itertools import combinations
import json
from pathlib import Path
import re
import unicodedata

from build_graph import DERIVED, ROOT, query
from fetch_sources import digest


DEFAULT_GRAPH = DERIVED / "medicine-demo.rl"
DEFAULT_OUTPUT = DERIVED / "clinical-paths-packs.json"
CATALOG = ROOT / "data/curated/packs/pmbi.csv"
ACETAMINOPHEN = "RXNORM:161"
IBUPROFEN = "RXNORM:5640"
CHOLECALCIFEROL = "RXNORM:2418"
AMOXICILLIN = "RXNORM:723"
ASPIRIN = "RXNORM:1191"
BI_MART = "7f267421-bd57-49c3-b015-55e1c24e40bc"

PACK_COLUMNS = """
OPTIONAL MATCH (p)-[:MENTIONS_INGREDIENT_NAME]->(i:RxNormIngredient)
RETURN p.id AS id, p.name AS name, p.pack AS size, p.locator AS locator,
       s.url AS url, s.release AS release, collect(DISTINCT i.id) AS directNameEdges ORDER BY id
""".strip()
PACK_ROOT = "MATCH (p:PackListing)-[:LISTED_BY]->(s:SourceRelease {id:'PMBI-catalog'})"
PACKS = PACK_ROOT + "\n" + PACK_COLUMNS
REPLAY = """
UNWIND $targets AS key
MATCH (i:RxNormIngredient {id:key.id})-[:DEFINED_IN]->(:SourceRelease {id:'rxnorm.cpc'})
OPTIONAL MATCH (w:PackListing {id:key.packWitness})-[:LISTED_BY]->(:SourceRelease {id:'PMBI-catalog'}),
               (w)-[:MENTIONS_INGREDIENT_NAME]->(i)
OPTIONAL MATCH (h:DrugProduct {id:key.historicalWitness})-[:LISTED_IN]->(:MedicineSource),
               (h)-[:CONTAINS_INGREDIENT]->(component:DrugIngredient)
WHERE toLower(component.name) = toLower(i.name)
WITH key, i, w, h
WHERE key.aliasPattern IS NULL
   OR (w.id IS NOT NULL AND w.name =~ key.witnessPattern)
   OR (h.id IS NOT NULL AND h.name =~ key.witnessPattern)
MATCH (p:PackListing)-[:LISTED_BY]->(s:SourceRelease {id:'PMBI-catalog'})
WHERE p.id IN $ids
OPTIONAL MATCH (p)-[edge:MENTIONS_INGREDIENT_NAME]->(i)
RETURN p.id AS pack, p.name AS name, p.locator AS locator, s.url AS url,
       i.id AS ingredient, i.name AS canonicalName,
       p.name =~ key.canonicalPattern AS canonicalWritten,
       CASE WHEN key.aliasPattern IS NULL THEN false ELSE p.name =~ key.aliasPattern END AS aliasWritten,
       edge IS NOT NULL AS directNameEdge, coalesce(w.id, h.id) AS witness
ORDER BY pack, ingredient
""".strip()
INGREDIENTS = """
MATCH (i:RxNormIngredient)-[:DEFINED_IN]->(s:SourceRelease {id:'rxnorm.cpc'})
WHERE i.id IN $ids
RETURN i.id AS id, i.name AS name, i.url AS url, i.release AS release, i.source_line AS line ORDER BY id
""".strip()
PACK_WITNESS = """
MATCH (p:PackListing {id:$pack})-[:LISTED_BY]->(s:SourceRelease {id:'PMBI-catalog'}),
      (p)-[:MENTIONS_INGREDIENT_NAME]->(i:RxNormIngredient {id:$ingredient})
RETURN p.id AS id, p.name AS text, p.locator AS locator, s.url AS url, s.release AS release, i.id AS ingredient
""".strip()
HISTORICAL_WITNESS = """
MATCH (p:DrugProduct {id:$product})-[b:LISTED_IN]->(s:MedicineSource),
      (p)-[:CONTAINS_INGREDIENT]->(h:DrugIngredient), (i:RxNormIngredient {id:$ingredient})
WHERE toLower(h.name) = toLower(i.name)
RETURN p.id AS id, p.name AS text, b.locator AS locator,
       s.url AS url, s.release AS release, i.id AS ingredient
""".strip()
WARNING = """
MATCH (i:RxNormIngredient {id:$ingredient})-[b:LABEL_VARIANT_MATCH]->(l:USLabelVariant {id:$product}),
      (l)-[:DEFINED_IN]->(s:SourceRelease {id:'openfda-labels'}),
      (l)-[:HAS_VARIANT_SECTION]->(p:USLabelVariantSection {field:'do_not_use'})
WHERE l.route = 'ORAL' AND l.product_type = 'HUMAN OTC DRUG'
RETURN i.id AS ingredient, l.id AS product, l.brand_name AS brand, l.manufacturer_name AS manufacturer,
       l.route AS route, l.product_type AS productType, l.version AS version, l.date AS date,
       l.part AS archive, l.record AS record, s.release AS release, b.method AS method, p.field AS field,
       p.values AS contents
""".strip()

FAMILIES = {
    ACETAMINOPHEN: ("acetaminophen", "Paracetamol", "PMBI:1664", "Paracetamol/Acetaminophen"),
    IBUPROFEN: ("ibuprofen", None, None, None),
    CHOLECALCIFEROL: ("cholecalciferol", "Vitamin D3", "PMBI:833", "Cholecalciferol (Vitamin D3)"),
    AMOXICILLIN: ("amoxicillin", "Amoxycillin", "pmbi-45-rc199", "Amoxycillin (PMBI)"),
    ASPIRIN: ("aspirin", "Acetylsalicylic acid", "PMBI:769", "Acetylsalicylic Acid (Aspirin)"),
}

CASES = (
    (
        "acetaminophen-overlap",
        "My PMBI strip says aceclofenac and paracetamol. I also have plain paracetamol tablets. "
        "Do they list a shared ingredient, and what does the archived Bi-Mart acetaminophen label say about duplicate use?",
        ("PMBI:1", "PMBI:23"), (ACETAMINOPHEN, IBUPROFEN), (ACETAMINOPHEN,),
    ),
    (
        "ibuprofen-overlap-only",
        "My PMBI oral suspension lists ibuprofen and paracetamol, and my other pack is plain ibuprofen. "
        "Of those two ingredients, which is named on both packs?",
        ("PMBI:1664", "PMBI:15"), (ACETAMINOPHEN, IBUPROFEN), (IBUPROFEN,),
    ),
    (
        "different-written-names",
        "One PMBI pack says cholecalciferol chewable tablets and the other says vitamin D3 oral solution. "
        "Do the two pack descriptions name the same vitamin?",
        ("PMBI:1564", "PMBI:1841"), (CHOLECALCIFEROL,), (CHOLECALCIFEROL,),
    ),
    (
        "different-strengths",
        "The two PMBI vitamin D3 drop packs show 400 and 800 IU per mL. Do they list the same named ingredient?",
        ("PMBI:834", "PMBI:833"), (CHOLECALCIFEROL,), (CHOLECALCIFEROL,),
    ),
    (
        "no-shared-target",
        "Do these plain PMBI paracetamol tablets and plain aceclofenac tablets both name acetaminophen?",
        ("PMBI:23", "PMBI:2"), (ACETAMINOPHEN,), (),
    ),
    (
        "combination-antibiotic",
        "One packet says amoxycillin capsules and another says amoxycillin with potassium clavulanate. "
        "Would I list amoxicillin under both in a medication history?",
        ("PMBI:45", "PMBI:39"), (AMOXICILLIN,), (AMOXICILLIN,),
    ),
    (
        "antibiotic-negative-control",
        "One PMBI pack says amoxycillin and another says azithromycin. Is amoxicillin a named ingredient on both packs?",
        ("PMBI:45", "PMBI:72"), (AMOXICILLIN,), (),
    ),
    (
        "different-aspirin-strengths",
        "One pack says acetylsalicylic acid (aspirin) 325 mg and the other says aspirin 150 mg. "
        "Do the two PMBI packs name the same ingredient?",
        ("PMBI:769", "PMBI:5"), (ASPIRIN,), (ASPIRIN,),
    ),
    (
        "three-pack-reconciliation",
        "My list has plain paracetamol and two combination packs, one with aceclofenac and one with ibuprofen. "
        "Which named ingredient appears in all three PMBI entries?",
        ("PMBI:1", "PMBI:14", "PMBI:23"), (ACETAMINOPHEN, IBUPROFEN), (ACETAMINOPHEN,),
    ),
    (
        "vitamin-negative-control",
        "I see cholecalciferol chewable tablets and calcium gluconate injection on the PMBI list. "
        "Does each description name vitamin D3?",
        ("PMBI:1564", "PMBI:818"), (CHOLECALCIFEROL,), (),
    ),
)


def exact_name(text, name):
    normalized = lambda value: " ".join(unicodedata.normalize("NFC", value).casefold().split())
    term = re.escape(normalized(name))
    return bool(re.search(rf"(?<![\w-]){term}(?![\w-])", normalized(text)))


def one(rows, subject):
    if len(rows) != 1:
        raise ValueError(f"Expected one sourced {subject}, found {len(rows)}")
    return rows[0]


def independent_catalog():
    sources = json.loads(CATALOG.with_name("sources.json").read_text(encoding="utf-8"))
    meta = one([source for source in sources if source["id"] == "PMBI-catalog"], "PMBI release")
    if digest(CATALOG) != meta["table_sha256"]:
        raise ValueError("The PMBI CSV differs from its pinned SHA-256")
    result = {}
    with CATALOG.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        for row in reader:
            identifier = "PMBI:" + row["Drug Code"]
            if identifier in result:
                raise ValueError(f"Duplicate PMBI drug code {identifier}")
            result[identifier] = {"name": row["Generic Name"], "size": row["Unit Size"], "line": reader.line_num}
    return result, meta


def verified_families(database):
    ingredients = {row["id"]: row for row in query(database, INGREDIENTS, {"ids": list(FAMILIES)})}
    if ingredients.keys() != FAMILIES.keys():
        raise ValueError("The graph is missing an ingredient used in the challenge")
    for identifier, (name, alias, witness, phrase) in FAMILIES.items():
        ingredient = ingredients[identifier]
        if ingredient["name"] != name:
            raise ValueError(f"RxNorm name changed for {identifier}")
        ingredient.update(names=[name], witness=None)
        if not alias:
            continue
        historical = witness == "pmbi-45-rc199"
        cypher = HISTORICAL_WITNESS if historical else PACK_WITNESS
        params = {"product" if historical else "pack": witness, "ingredient": identifier}
        source = one(query(database, cypher, params), f"catalog alias witness for {alias}")
        if not exact_name(source["text"], phrase):
            raise ValueError(f"The reviewed wording changed for {alias}")
        source["relationshipPath"] = (
            "Historical DrugProduct → CONTAINS_INGREDIENT → DrugIngredient → exact name → RxNormIngredient"
            if historical else "PackListing → MENTIONS_INGREDIENT_NAME → RxNormIngredient"
        )
        source["query"] = {"cypher": cypher, "params": params}
        ingredient.update(names=[name, alias], witness=source)
    return ingredients


def resolve_packs(database, catalog, ingredients):
    graph = {row["id"]: row for row in query(database, PACKS)}
    if graph.keys() != catalog.keys() or any(
        graph[key]["name"] != row["name"] or graph[key]["size"] != row["size"] for key, row in catalog.items()
    ):
        raise ValueError("The graph PMBI listings do not reconcile with the pinned CSV")
    for key, pack in graph.items():
        pack["csvLine"] = catalog[key]["line"]
        pack["mentions"] = {}
        for identifier, ingredient in ingredients.items():
            hits = [name for name in ingredient["names"] if exact_name(pack["name"], name)]
            direct = identifier in pack["directNameEdges"]
            if direct and not hits:
                raise ValueError(f"{key} has a name edge without a bounded documented mention of {identifier}")
            if hits:
                pack["mentions"][identifier] = {
                    "names": hits,
                    "method": "Recorded ingredient-name edge" if direct else "Reviewed alias in catalog wording",
                }
    return graph


def warning(database):
    params = {"ingredient": ACETAMINOPHEN, "product": BI_MART}
    row = one(query(database, WARNING, params), "Bi-Mart oral OTC label section")
    expected = dict(row)
    sentence = "Do not use with any other drug containing acetaminophen (prescription or nonprescription)."
    if not any(sentence in full for full in row.pop("contents")):
        raise ValueError("The exact duplicate-ingredient warning is missing")
    row["quote"] = sentence
    row["url"] = "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=" + row["product"]
    row["query"] = {"cypher": WARNING, "params": params, "expectedRows": [expected]}
    return row


def literal_overlap(matched):
    return bool(matched) and bool(set.intersection(*(set(names) for names in matched)))


def cohort(packs, ingredients):
    overlap = set()
    literal = set()
    rows = []
    for identifier, ingredient in ingredients.items():
        matching = {p["id"]: p["mentions"][identifier] for p in packs.values() if identifier in p["mentions"]}
        both = 0
        total = 0
        for left, right in combinations(sorted(matching), 2):
            total += 1
            overlap.add((left, right))
            if literal_overlap([matching[left]["names"], matching[right]["names"]]):
                both += 1
                literal.add((left, right))
        rows.append({
            "ingredient": identifier, "name": ingredient["name"], "reviewedPackNames": ingredient["names"],
            "namedPacks": len(matching), "recordedNameEdges": sum(
                identifier in packs[key]["directNameEdges"] for key in matching
            ),
            "sharedIngredientPairs": total, "pairsWithCommonWrittenName": both,
            "pairsWithDifferentWrittenNames": total - both,
        })
    return {
        "allPMBIListings": len(packs), "families": rows, "uniqueOverlappingPackPairs": len(overlap),
        "uniquePairsRecognizedByLiteralOverlap": len(literal), "uniquePairsRecoveredByAliasJoin": len(overlap - literal),
    }


def cypher_pattern(name):
    if name is None:
        return None
    term = r"\s+".join(re.escape(piece) for piece in name.split())
    return rf"(?is).*(?:^|[^\p{{L}}\p{{N}}_-]){term}(?:$|[^\p{{L}}\p{{N}}_-]).*"


def replay_case(database, listings, focus, ingredients):
    targets = []
    for identifier in focus:
        name, alias, witness, phrase = FAMILIES[identifier]
        historical = witness == "pmbi-45-rc199"
        targets.append({
            "id": identifier, "canonicalPattern": cypher_pattern(name), "aliasPattern": cypher_pattern(alias),
            "packWitness": witness if not historical else None, "historicalWitness": witness if historical else None,
            "witnessPattern": cypher_pattern(phrase),
        })
    params = {"ids": [pack["id"] for pack in listings], "targets": targets}
    expected = []
    for pack in listings:
        for identifier in focus:
            ingredient = ingredients[identifier]
            names = pack["mentions"].get(identifier, {}).get("names", [])
            expected.append({
                "pack": pack["id"], "name": pack["name"], "locator": pack["locator"], "url": pack["url"],
                "ingredient": identifier, "canonicalName": ingredient["name"],
                "canonicalWritten": ingredient["name"] in names,
                "aliasWritten": len(ingredient["names"]) > 1 and ingredient["names"][1] in names,
                "directNameEdge": identifier in pack["directNameEdges"], "witness": FAMILIES[identifier][2],
            })
    expected.sort(key=lambda row: (row["pack"], row["ingredient"]))
    actual = query(database, REPLAY, params)
    if actual != expected:
        raise ValueError(f"Case replay changed for {params['ids']}: expected {expected!r}, observed {actual!r}")
    return {"cypher": REPLAY, "params": params, "expectedRows": actual}


def explain_paths(listings, focus, ingredients):
    paths = []
    for pack in listings:
        for identifier in focus:
            ingredient = ingredients[identifier]
            entry = pack["mentions"].get(identifier)
            item = {"pack": pack["id"], "ingredient": identifier, "names": entry["names"] if entry else []}
            if not entry:
                item.update(kind="unlisted", explanation="Neither reviewed ingredient name occurs in this pack description.")
            elif identifier in pack["directNameEdges"]:
                item.update(kind="direct", explanation="The graph links this pack’s named ingredient to the RxNorm record.")
            elif ingredient["witness"] and any(name != ingredient["name"] for name in entry["names"]):
                item.update(kind="reviewed-alias", witness=ingredient["witness"]["id"],
                            explanation="The pack uses a spelling that the cited catalog record connects to the RxNorm name.")
            else:
                item.update(kind="literal", explanation="The exact RxNorm ingredient name occurs in this pack description.")
            paths.append(item)
    return paths


def case_results(database, packs, catalog, ingredients, warning_record):
    results = []
    for case_id, question, ids, focus, expected in CASES:
        listings = [packs[identifier] for identifier in ids]
        literal, flat_alias, linked = [], [], []
        for identifier in focus:
            names = ingredients[identifier]["names"]
            flat_hits = [[name for name in names if exact_name(catalog[pack_id]["name"], name)] for pack_id in ids]
            if literal_overlap(flat_hits):
                literal.append(identifier)
            if all(flat_hits):
                flat_alias.append(identifier)
            if all(identifier in pack["mentions"] for pack in listings):
                linked.append(identifier)
        if tuple(linked) != expected or flat_alias != linked:
            raise ValueError(f"{case_id} disagrees with reviewed labels or the alias-aware flat control")
        case_packs = [{**pack, "mentions": {key: item for key, item in pack["mentions"].items() if key in focus}}
                      for pack in listings]
        results.append({
            "id": case_id, "question": question, "focus": list(focus), "packs": case_packs,
            "literalNameOverlap": literal, "linkedIngredientOverlap": linked, "aliasAwareFlatOverlap": flat_alias,
            "warning": warning_record["product"] if ACETAMINOPHEN in linked else None,
            "sourcePaths": explain_paths(listings, focus, ingredients),
            "query": replay_case(database, listings, focus, ingredients),
        })
    return results


def build(database):
    database = database.resolve()
    checksum = digest(database)
    manifest_path = database.with_suffix(".manifest.json")
    if manifest_path.exists():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if manifest["artifact"]["sha256"] != checksum:
            raise ValueError("The selected graph differs from its manifest")
    catalog, meta = independent_catalog()
    ingredients = verified_families(database)
    packs = resolve_packs(database, catalog, ingredients)
    label = warning(database)
    cases = case_results(database, packs, catalog, ingredients, label)
    if digest(database) != checksum:
        raise ValueError("The graph changed during the audit")
    return {
        "question": "Which of these named ingredients is documented in all the selected PMBI pack descriptions?",
        "graph": {"file": database.name, "sha256": checksum},
        "source": {key: meta[key] for key in ("attribution", "release", "url", "table_sha256")},
        "ingredients": ingredients, "warnings": {label["product"]: label}, "cases": cases,
        "cohort": cohort(packs, ingredients),
        "caseTotals": {
            "cases": len(cases),
            "linkedDifferentFromLiteral": sum(case["linkedIngredientOverlap"] != case["literalNameOverlap"] for case in cases),
            "linkedMatchesFlatWithAliases": sum(case["linkedIngredientOverlap"] == case["aliasAwareFlatOverlap"] for case in cases),
            "acetaminophenWarningContext": sum(case["warning"] is not None for case in cases),
        },
        "method": {
            "flatLiteral": "Compare common bounded ingredient spellings across the selected PMBI descriptions.",
            "linked": "Follow recorded RxNorm name edges and reviewed alias witnesses, then compare resolved ingredient IDs.",
            "flatAliasAware": "Apply the same reviewed names directly to the independently read PMBI CSV as a parity control.",
            "warning": "Follow the exact linked US OTC label for the named Bi-Mart product to its archived Do not use section.",
        },
        "scope": [
            "Overlap refers to names documented in the pinned catalog descriptions for the selected ingredients.",
            "Strength, formulation and availability each require their own evidence.",
            "All cohort counts are possible pairs of distinct listings in this catalog.",
            "The quoted warning belongs to the named Bi-Mart oral OTC product.",
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--graph", type=Path, default=DEFAULT_GRAPH)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--check", action="store_true", help="Verify an existing report against the graph and catalog")
    args = parser.parse_args()
    result = build(args.graph)
    rendered = json.dumps(result, indent=2, ensure_ascii=False, sort_keys=True) + "\n"
    if args.check:
        if args.out.read_text(encoding="utf-8") != rendered:
            raise ValueError("The saved clinical paths report does not match the evidence")
    else:
        args.out.write_text(rendered, encoding="utf-8")
    print(json.dumps(result["caseTotals"], sort_keys=True))
    for family in result["cohort"]["families"]:
        print(f"{family['name']}: {family['namedPacks']} packs, {family['sharedIngredientPairs']} positive pairs, "
              f"{family['pairsWithDifferentWrittenNames']} pairs require the reviewed alias")
    total = result["cohort"]
    print(f"{total['uniqueOverlappingPackPairs']} distinct overlapping pairs across "
          f"{total['allPMBIListings']} listings; {total['uniquePairsRecoveredByAliasJoin']} require the alias.")


if __name__ == "__main__":
    main()
