"""Join the verified product overlay to substance, coding and interview paths in a new research bundle."""
import argparse
import json
from pathlib import Path
from shutil import copy2
import subprocess
from tempfile import TemporaryDirectory

from build_demo import apply
from build_graph import DERIVED, RELATE, query, write_json
from expand_coding import import_coding_details
from expand_findings import IMPORT, audited_rows
from fetch_sources import digest
from label_substances import import_substances
from verify_bundle import inspect_copy


def finalize(source, destination):
    if not source.is_file() or destination.exists() or destination.with_suffix(".manifest.json").exists():
        raise ValueError("Use the expanded product file and a new destination")
    manifest = json.loads(source.with_suffix(".manifest.json").read_text())
    if digest(source) != manifest["artifact"]["sha256"] or not manifest["verification"].get("product_label_expansion"):
        raise ValueError("Unrecognized product overlay")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=destination.parent) as td:
        work = Path(td) / "draft.rl"
        output = Path(td) / destination.name
        payload = Path(td) / "import.json"
        subprocess.run([str(RELATE), "clone", source, work], check=True)
        findings, present = audited_rows(work)
        written = apply(work, payload, findings, IMPORT)
        if len(written) != len(findings):
            raise ValueError("Interview edge count mismatch")
        print("Interview links", len(written), flush=True)
        stats = {"reviewed_interview_links": {"source": "scripts/expand_findings.py", "reviewed": len(written),
                                              "added": len(written) - present}}
        stats["label_substances"] = import_substances(work, payload, apply)
        print(stats["label_substances"], flush=True)
        stats["coding_details"] = import_coding_details(work, payload, apply)
        print(stats["coding_details"], flush=True)
        subprocess.run([str(RELATE), "clone", work, output], check=True)
        if audited_rows(output)[1] != len(findings):
            raise ValueError("Interview evidence not reproducible after cloning")
        observed = inspect_copy(output, RELATE)
        expected = manifest["counts"]
        added_codes = stats["coding_details"]["addedEntries"]
        expected["nodes"]["CodingEntry"] += added_codes
        for name, n in {
            "DEFINED_IN": added_codes,
            "CONTAINS_INGREDIENT": stats["label_substances"]["verified"],
            "HAS_CODE_DETAIL": stats["coding_details"]["addedEdges"],
            "ASKS_ABOUT": len(written) - present,
        }.items():
            expected["relationships"][name] += n
        if observed["counts"] != expected or observed["sources"] != manifest["sources"]:
            raise ValueError("Unexpected node, source or relationship drift")
        totals = query(output, """
            MATCH (p)-[:HAS_FORMULATION]->(f:DrugFormulation)-[edge:CONTAINS_INGREDIENT]->(i:RxNormIngredient)
            WHERE f.scope='openfda-label-edition' AND edge.source_field='openfda.substance_name'
              AND p.rx=i.id AND p.id=f.product_id AND p.version=f.product_version
            RETURN count(DISTINCT f) AS verified
        """)[0]
        if totals["verified"] != stats["label_substances"]["verified"]:
            raise ValueError("Substance paths changed on reload")
        manifest.update(observed)
        manifest["verification"].update(stats)
        manifest["dependencies"]["rebuild"].append("scripts/finish_graph.py with pinned label archives, CDC, HPO and DDXPlus")
        descriptor = output.with_suffix(".manifest.json")
        write_json(descriptor, manifest)
        output.replace(destination)
        descriptor.replace(destination.with_suffix(".manifest.json"))
        print(destination, observed["artifact"]["sha256"], flush=True)


def activate(bundle):
    """Install a completed expansion over its own base and retain the original pair."""
    active = DERIVED / "medicine-demo.rl"
    active_info = active.with_suffix(".manifest.json")
    incoming_info = bundle.with_suffix(".manifest.json")
    meta = json.loads(incoming_info.read_text())
    verification = meta["verification"]
    sha = digest(bundle)
    if (sha != meta["artifact"]["sha256"] or meta["artifact"]["file"] != active.name
            or not all(verification.get(key) for key in ("coding_details", "label_substances", "reviewed_interview_links"))):
        raise ValueError("Invalid final graph or missing verification")
    previous = digest(active)
    current = json.loads(active_info.read_text())
    if previous != current["artifact"]["sha256"]:
        raise ValueError("Active manifest mismatch")
    if sha == previous:
        print("Already active", sha)
        return
    prefix = "pre-formulations-"
    if previous != verification["product_label_expansion"]["base_sha256"]:
        existing = current["verification"]
        if (any(existing.get(k) != verification[k] for k in (
                "product_label_expansion", "reviewed_interview_links", "label_substances"))
                or current["sources"] != meta["sources"]
                or any(n > meta["counts"][key].get(label, 0)
                       for key, rows in current["counts"].items() for label, n in rows.items())):
            raise ValueError("The expansion was built on a different base or removes existing links")
        identity = verification.get("rxnorm_identity")
        if identity and identity["input"] != previous:
            raise ValueError("Identity expansion requires the exact original research graph")
        prefix = "pre-identity-" if identity else "pre-coding-"
    backup = DERIVED / (prefix + previous[:10])
    with TemporaryDirectory(dir=DERIVED) as td:
        stage = Path(td)
        copy2(bundle, stage / active.name)
        copy2(incoming_info, stage / active_info.name)
        if digest(stage / active.name) != sha:
            raise ValueError("The staged copy failed verification")
        if not backup.exists():
            saved = stage / backup.name
            saved.mkdir()
            for path in (active, active_info):
                copy2(path, saved / path.name)
            saved.rename(backup)
        if digest(backup / active.name) != previous or digest(backup / active_info.name) != digest(active_info):
            raise ValueError("The saved original failed verification")
        (stage / active.name).replace(active)
        try:
            (stage / active_info.name).replace(active_info)
        except OSError:
            copy2(backup / active.name, stage / active.name)
            (stage / active.name).replace(active)
            raise
        print("Active", sha, "previous pair in", backup)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=DERIVED / "medicine-expanded.rl")
    parser.add_argument("--out", type=Path, default=DERIVED / "enriched" / "medicine-demo.rl")
    parser.add_argument("--activate", action="store_true", help="Install an already verified --out file and keep the original")
    options = parser.parse_args()
    if options.activate:
        activate(options.out.resolve())
    else:
        finalize(options.source.resolve(), options.out.resolve())
