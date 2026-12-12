"""Add RxNorm form relationships and identifier audit evidence to a fresh copy of a research graph."""
import argparse
from collections import defaultdict
import json
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from build_demo import apply
from build_graph import DERIVED, RELATE, query, write_json
from fetch_sources import ROOT, digest
from rxnorm_overlay import CACHE, SHA256, verify_archive, ingredient_rows
from verify_bundle import inspect_copy
from wikidata_overlay import read_snapshot


def read_forms():
    """RXNREL expresses the relationship of CUI2 to CUI1. Check both source directions."""
    verify_archive(CACHE)
    rx = {i["rxcui"]: i for i in ingredient_rows(CACHE)}
    forward, inverse, units = {}, {}, defaultdict(dict)
    with ZipFile(CACHE) as archive:
        with archive.open("rrf/RXNREL.RRF") as f:
            for line, raw in enumerate(f, 1):
                if b"|form_of|" not in raw and b"|has_form|" not in raw:
                    continue
                fields = raw.decode().split("|")
                a, b, rel, rui = fields[0], fields[4], fields[7], fields[8]
                if fields[10] != "RXNORM" or fields[14] not in ("", "N") or a not in rx or b not in rx:
                    continue
                store, pin, parent = (forward, b, a) if rel == "form_of" else (inverse, a, b)
                if (rx[pin]["tty"], rx[parent]["tty"]) != ("PIN", "IN"):
                    raise ValueError("Unexpected form type at RXNREL line %d" % line)
                if not rui or (pin, parent) in store:
                    raise ValueError("Ambiguous relationship at RXNREL line %d" % line)
                store[pin, parent] = (line, rui)
        with archive.open("rrf/RXNCONSO.RRF") as f:
            for line, raw in enumerate(f, 1):
                if b"|MTHSPL|SU|" not in raw:
                    continue
                fields = raw.decode().split("|")
                cui, unii = fields[0], fields[13]
                if cui in rx and fields[16] == "N" and re.fullmatch("[A-Z0-9]{10}", unii):
                    units[cui].setdefault(unii, line)
    if not forward or forward.keys() != inverse.keys():
        raise ValueError("The two RxNorm directions do not reconcile")
    edges = []
    for pin, parent in sorted(forward):
        line, rui = forward[pin, parent]
        inverse_line, inverse_rui = inverse[pin, parent]
        edges.append({"pin": rx[pin]["id"], "parent": rx[parent]["id"], "line": line, "rui": rui,
                      "inverse_line": inverse_line, "inverse_rui": inverse_rui})
    return rx, units, edges


def classify(records):
    items, values = defaultdict(set), defaultdict(set)
    for value, item in records:
        items[value].add(item)
        values[item].add(value)

    def reason(value):
        if not items[value]:
            return "absent"
        if len(items[value]) > 1:
            return "multiple_items"
        if len(values[next(iter(items[value]))]) > 1:
            return "multiple_values"
        return "unique"
    return reason


READ_EDGES = """
MATCH (p:RxNormIngredient {tty:'PIN'})-[f:RXNORM_FORM_OF]->(r:RxNormIngredient {tty:'IN'})
WHERE f.source_id='rxnorm.cpc' AND f.source_file='rrf/RXNREL.RRF'
RETURN p.id AS pin, r.id AS parent, f.source_line AS line, f.rui AS rui,
       f.inverse_line AS inverse_line, f.inverse_rui AS inverse_rui
ORDER BY pin, parent
"""
READ_NODES = """
MATCH (i:RxNormIngredient)
RETURN i.id AS id, i.wikidata_resolution AS resolution, i.spl_unii AS codes, i.spl_lines AS lines
UNION ALL
MATCH (d:PrimeDrug)
RETURN d.id AS id, d.wikidata_resolution AS resolution, '' AS codes, '' AS lines
"""


def build(source, destination):
    if (source == destination or destination.exists() or destination.with_suffix(".manifest.json").exists()
            or destination.name != "medicine-demo.rl"):
        raise ValueError("Specify an unused directory for medicine-demo.rl")
    manifest = json.loads(source.with_suffix(".manifest.json").read_text())
    wd, records = read_snapshot()
    sources = {r["id"]: r.get("sha256") for r in manifest["sources"]}
    if (digest(source) != manifest["artifact"]["sha256"] or "RXNORM_FORM_OF" in manifest["counts"]["relationships"]
            or SHA256 != sources["rxnorm.cpc"] or wd["sha256"] != sources[wd["id"]]):
        raise ValueError("Unrecognized research graph or source checksums")
    rx, units, edges = read_forms()
    review_path = ROOT / "data/curated/identity-revisions.json"
    snapshot = json.loads(review_path.read_text())
    if snapshot["wdqs_sha256"] != wd["sha256"]:
        raise ValueError("Item revisions belong to a different Wikidata export")
    revisions = [{"id": key, "content": json.dumps(value, sort_keys=True)}
                 for key, value in sorted(snapshot["items"].items())]
    resolve_rx, resolve_db = classify(records["P3345"]), classify(records["P715"])
    print(len(edges), "bidirectionally checked form relationships", flush=True)
    nodes = []
    for cui, row in rx.items():
        codes = sorted(units.get(cui, {}))
        nodes.append({"id": row["id"], "resolution": resolve_rx(cui), "codes": ",".join(codes),
                      "lines": ",".join(str(units[cui][k]) for k in codes)})
    drugs = [{"id": r["id"], "resolution": resolve_db(r["id"].split(":")[1]), "codes": "", "lines": ""}
             for r in query(source, "MATCH (d:PrimeDrug) RETURN d.id AS id")]
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=destination.parent) as temp:
        work = Path(temp) / "draft.rl"
        payload = Path(temp) / "rows.json"
        final = Path(temp) / destination.name
        subprocess.run([str(RELATE), "clone", source, work], check=True)
        apply(work, payload, [], "CREATE INDEX identity_rx_id FOR (i:RxNormIngredient) ON (i.id)")
        apply(work, payload, revisions, """
          UNWIND $rows AS row MATCH (w:WikidataItem {id:row.id})
          SET w.review_json=row.content
        """)
        apply(work, payload, nodes, """
          UNWIND $rows AS row
          MATCH (i:RxNormIngredient {id:row.id})
          SET i.wikidata_resolution=row.resolution, i.spl_unii=row.codes, i.spl_lines=row.lines
        """)
        apply(work, payload, drugs, """
          UNWIND $rows AS row MATCH (i:PrimeDrug {id:row.id})
          SET i.wikidata_resolution=row.resolution
        """)
        apply(work, payload, edges, """
          UNWIND $rows AS row
          MATCH (p:RxNormIngredient {id:row.pin, tty:'PIN'}), (r:RxNormIngredient {id:row.parent, tty:'IN'})
          CREATE (p)-[:RXNORM_FORM_OF {source_id:'rxnorm.cpc', source_file:'rrf/RXNREL.RRF',
                source_line:row.line, rui:row.rui, inverse_line:row.inverse_line, inverse_rui:row.inverse_rui}]->(r)
        """)
        subprocess.run([str(RELATE), "clone", work, final], check=True)
        if query(final, READ_EDGES) != edges:
            raise ValueError("Form edges or source lines differ after reopen")
        if query(final, """MATCH (w:WikidataItem) WHERE w.review_json IS NOT NULL
                           RETURN w.id AS id, w.review_json AS content ORDER BY id""") != revisions:
            raise ValueError("Wikidata statement evidence differs after reopen")
        if sorted(query(final, READ_NODES), key=lambda r:r["id"]) != sorted(nodes + drugs, key=lambda r:r["id"]):
            raise ValueError("Node annotations differ after reopen")
        print("All new edges and identifier annotations reproduced on reopening.", flush=True)
        observed = inspect_copy(final, RELATE)
        manifest["counts"]["relationships"]["RXNORM_FORM_OF"] = len(edges)
        if observed["counts"] != manifest["counts"] or observed["sources"] != manifest["sources"]:
            raise ValueError("Unrelated graph counts or releases changed")
        manifest["verification"]["rxnorm_identity"] = {
            "input": manifest["artifact"]["sha256"], "forms": len(edges), "rxnorm_sha256": SHA256,
            "revisions": len(revisions), "revision_file_sha256": digest(review_path),
            "with_spl_code": sum(bool(row["codes"]) for row in nodes),
            "wd_sha256": wd["sha256"], "resolution_checked": len(nodes)+len(drugs)}
        manifest.update(observed)
        manifest["dependencies"]["rebuild"].append("scripts/expand_identity.py with pinned RxNorm and Wikidata exports")
        descriptor = final.with_suffix(".manifest.json")
        write_json(descriptor, manifest)
        final.replace(destination)
        descriptor.replace(destination.with_suffix(".manifest.json"))
        print(destination, manifest["artifact"]["sha256"], flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=DERIVED / "medicine-demo.rl")
    parser.add_argument("--out", type=Path, default=DERIVED / "identity" / "medicine-demo.rl")
    args = parser.parse_args()
    build(args.source.resolve(), args.out.resolve())
