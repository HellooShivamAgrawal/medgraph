"""Import full pinned ontology releases and the DDXPlus model into Relate."""
import argparse
from collections import Counter, defaultdict
import csv
from itertools import islice
import json
from pathlib import Path
import re
import subprocess
import tempfile

from ddxplus import export_ddxplus
from fetch_sources import DDXPLUS, DDX_FILES, ONTOLOGIES, ROOT, SOURCE_HASHES, digest
from verify_bundle import build_manifest

RAW = ROOT / "data/raw"
DERIVED = ROOT / "data/derived"
RELATE = ROOT / ".tools/relate"
ASSERTION_FIELDS = (
    "qualifier", "reference", "evidence", "onset", "frequency", "sex", "modifier", "aspect", "biocuration",
)


def terms(path):
    fields = None
    with path.open(encoding="utf-8") as stream:
        for number, line in enumerate(stream, 1):
            line = line.rstrip("\r\n")
            if line.startswith("[") and line.endswith("]"):
                if fields and "id" in fields:
                    yield fields
                fields = defaultdict(list) if line == "[Term]" else None
            elif fields is not None and ": " in line and not line.startswith("!"):
                key, value = line.split(": ", 1)
                fields[key].append(value)
                if key == "id":
                    fields["source_line"] = [number]
    if fields and "id" in fields:
        yield fields


def first(term, field):
    return term.get(field, [""])[0]


def annotations(path):
    with path.open(encoding="utf-8", newline="") as stream:
        header_line = 1
        header = stream.readline()
        while header.startswith("#"):
            header_line += 1
            header = stream.readline()
        reader = csv.DictReader(stream, fieldnames=header.rstrip("\r\n").split("\t"), delimiter="\t")
        required = {"database_id", "disease_name", "hpo_id", *ASSERTION_FIELDS}
        if not required.issubset(reader.fieldnames):
            raise ValueError("Unexpected phenotype.hpoa header")
        for row in reader:
            yield {"source_line": header_line + reader.line_num, **row}


def write_csv(directory, name, headers, rows):
    path = directory / f"{name}.csv"
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(headers)
        writer.writerows(rows)
    return path


def write_json(path, data):
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def source_summary():
    sources = dict(ONTOLOGIES)
    sources.update({f"ddxplus/{name}": f"{DDXPLUS}/{name}" for name in DDX_FILES})
    summary = {}
    for name, url in sources.items():
        path = RAW / name
        actual = digest(path)
        if actual != SOURCE_HASHES[path.name]:
            raise ValueError(f"Source checksum mismatch: {path}")
        summary[name] = {"url": url, "bytes": path.stat().st_size, "sha256": actual}
    return summary


def ontology(path, namespace):
    counts = Counter()
    all_terms = {}
    for term in terms(path):
        identifier = first(term, "id")
        if not identifier.startswith(namespace):
            counts["imported_namespace_stanzas_excluded"] += 1
            continue
        if identifier in all_terms:
            raise ValueError(f"Repeated identifier: {identifier}")
        all_terms[identifier] = term
        counts["obsolete_stanzas" if first(term, "is_obsolete") == "true" else "active_stanzas"] += 1
    return all_terms, counts


def parents(active, stats):
    for key, term in active.items():
        for parent in sorted({field.split()[0] for field in term.get("is_a", [])}):
            if parent not in active:
                stats["parent_outside_active_namespace"] += 1
            else:
                yield key, parent


def mondo_relations(mondo, hpo):
    groups = {"Disease": [], "Phenotype": []}
    excluded = Counter()
    for disease, term in mondo.items():
        for statement in dict.fromkeys(term.get("relationship", [])):
            predicate, target, *_ = statement.split()
            if target in mondo:
                groups["Disease"].append((disease, target, predicate, statement))
            elif target in hpo:
                groups["Phenotype"].append((disease, target, predicate, statement))
            else:
                excluded[target.split(":", 1)[0]] += 1
    return groups, excluded


def exact_mappings(mondo):
    owners = defaultdict(set)
    for disease_id, term in mondo.items():
        for value in term.get("property_value", []):
            match = re.fullmatch(r"skos:exactMatch (OMIM|Orphanet|DECIPHER):(\d+)", value, flags=re.IGNORECASE)
            if match:
                namespace = "ORPHA" if match[1].lower() == "orphanet" else match[1].upper()
                owners[f"{namespace}:{match[2]}"].add(disease_id)
    return owners


def ontology_export(directory):
    mondo_all, mondo_counts = ontology(RAW / "mondo.obo", "MONDO:")
    hpo_all, hpo_counts = ontology(RAW / "hp.obo", "HP:")
    mondo = {key: term for key, term in mondo_all.items() if first(term, "is_obsolete") != "true"}
    hpo = {key: term for key, term in hpo_all.items() if first(term, "is_obsolete") != "true"}
    aliases = {
        alias: key for key, term in hpo.items() for alias in term.get("alt_id", [])
    }
    samples = {
        "mondo.obo": list(islice(terms(RAW / "mondo.obo"), 25)) + list(islice(mondo.values(), 25)),
        "hp.obo": list(islice(hpo_all.values(), 50)),
        "phenotype.hpoa": list(islice(annotations(RAW / "phenotype.hpoa"), 50)),
    }

    owners = exact_mappings(mondo)
    source_diseases = {}
    seen_assertions = set()
    hpoa_counts = Counter()
    exceptions = []
    nodes = {}
    relationships = {}
    for label, active, counts in (("Disease", mondo, mondo_counts), ("Phenotype", hpo, hpo_counts)):
        nodes[label] = write_csv(directory, label.lower(), [
            f"id:ID({label})", "name:string", "definition:string", "comment:string",
            "synonyms_obo:string", "xrefs_obo:string", "source_line:int",
        ], (
            (key, first(term, "name"), first(term, "def"), first(term, "comment"),
             json.dumps(term.get("synonym", []), ensure_ascii=False),
             json.dumps(term.get("xref", []), ensure_ascii=False), first(term, "source_line"))
            for key, term in active.items()
        ))
        relation = "DISEASE_IS_A" if label == "Disease" else "IS_A"
        relationships[relation] = write_csv(directory, relation.lower(), [
            f":START_ID({label})", f":END_ID({label})",
        ], parents(active, counts))
    asserted_relations, external = mondo_relations(mondo, hpo)
    for label, rows in asserted_relations.items():
        relation = "MONDO_DISEASE_RELATION" if label == "Disease" else "MONDO_PHENOTYPE_RELATION"
        relationships[relation] = write_csv(directory, relation.lower(), [
            ":START_ID(Disease)", f":END_ID({label})", "predicate:string", "obo_statement:string",
        ], rows)

    def assertion_rows():
        for row in annotations(RAW / "phenotype.hpoa"):
            hpoa_counts["original_rows"] += 1
            source, original = row["database_id"], row["hpo_id"]
            source_diseases.setdefault(source, row["disease_name"])
            key = original if original in hpo else aliases.get(original)
            if key is None and original in hpo_all:
                replacements = hpo_all[original].get("replaced_by", [])
                if len(replacements) == 1 and replacements[0] in hpo:
                    key = replacements[0]
            if key is None:
                hpoa_counts["unresolved_phenotype_rows"] += 1
                exceptions.append(row)
                continue
            columns = tuple(row[field] for field in ASSERTION_FIELDS)
            identity = (source, key, original, *columns)
            if identity in seen_assertions:
                hpoa_counts["duplicate_rows"] += 1
                continue
            seen_assertions.add(identity)
            hpoa_counts["imported_rows"] += 1
            hpoa_counts[f"aspect_{row['aspect']}"] += 1
            hpoa_counts["remapped_phenotype_rows"] += key != original
            hpoa_counts["explicit_NOT_rows"] += row["qualifier"] == "NOT"
            yield source, key, f"HPOA:{row['source_line']}", row["source_line"], original, *columns

    relationships["ANNOTATED_WITH"] = write_csv(directory, "annotations", [
        ":START_ID(SourceDisease)", ":END_ID(Phenotype)", "id:string", "source_line:int",
        "original_hpo_id:string", *(f"{field}:string" for field in ASSERTION_FIELDS),
    ], assertion_rows())
    write_json(directory / "unresolved-annotations.json", exceptions)

    nodes["SourceDisease"] = write_csv(directory, "source-diseases", [
        "id:ID(SourceDisease)", "name:string", "mapping_status:string",
    ], (
        (key, name, "exact" if len(owners[key]) == 1 else "ambiguous" if owners[key] else "unmapped")
        for key, name in source_diseases.items()
    ))
    for kind, label in (("EXACT_MATCH", "exact"), ("AMBIGUOUS_MATCH", "ambiguous")):
        relationships[kind] = write_csv(directory, kind.lower(), [
            ":START_ID(Disease)", ":END_ID(SourceDisease)", "mapping:string",
        ], (
            (owner, key, "MONDO skos:exactMatch")
            for key in source_diseases
            if (len(owners[key]) == 1 if label == "exact" else len(owners[key]) > 1)
            for owner in sorted(owners[key])
        ))

    mappings = Counter("exact" if len(owners[key]) == 1 else "ambiguous" if owners[key] else "unmapped" for key in source_diseases)
    rows = hpoa_counts
    if rows["original_rows"] != rows["imported_rows"] + rows["duplicate_rows"] + rows["unresolved_phenotype_rows"]:
        raise ValueError("HPOA annotation row totals do not reconcile")
    return nodes, relationships, samples, {
        "mondo": dict(mondo_counts), "hpo": dict(hpo_counts), "hpoa": dict(hpoa_counts),
        "hpoa_disease_mapping": dict(mappings),
        "mondo_relationship_targets_outside_graph": dict(external),
    }, mondo


def query(database, cypher, params=None):
    command = [
        str(RELATE), "query", "--database", str(database), "--read-only",
        "--max-rows", "0", "--mode", "json", "--timeout", "60",
    ]
    for key, value in (params or {}).items():
        command.extend(("--param", f"{key}={json.dumps(value)}"))
    result = subprocess.run(command + [cypher], check=True, text=True, stdout=subprocess.PIPE)
    return json.loads(result.stdout)["data"]


def verify(database, nodes, relationships, report):
    counts = {}
    for group, files, suffix in (("nodes", nodes, "label"), ("relationships", relationships, "type")):
        counts[group] = {}
        for name, file in files.items():
            with file.open(encoding="utf-8", newline="") as stream:
                expected = sum(1 for _ in csv.reader(stream)) - 1
            actual = report[f"{group}_by_{suffix}"].get(name, 0)
            if actual != expected:
                raise ValueError(f"{name}: expected {expected}, imported {actual}")
            counts[group][name] = actual
    for group, pattern in (("nodes", "(item)"), ("relationships", "()-[item]->()")):
        actual = query(database, f"MATCH {pattern} RETURN count(item) AS count")[0]["count"]
        if actual != sum(counts[group].values()):
            raise ValueError(f"{group}: full-store count did not match the import report")

    trace = query(database, (ROOT / "queries/bronchiectasis.cypher").read_text(encoding="utf-8"))
    required = {
        ("MONDO:0009061", "OMIM:219700"),
        ("MONDO:0009061", "ORPHA:586"),
        ("MONDO:0016575", "ORPHA:244"),
    }
    if not required.issubset((row["mondo_id"], row["source_id"]) for row in trace):
        raise ValueError("Bronchiectasis provenance trace did not match the pinned sources")
    source_lines = {row["source_line"] for row in trace}
    originals = {
        row["source_line"]: row for row in annotations(RAW / "phenotype.hpoa")
        if row["source_line"] in source_lines
    }
    for row in trace:
        raw = originals[row["source_line"]]
        if any((row[field] or "") != raw[field] for field in ("reference", "frequency", "biocuration")):
            raise ValueError("Provenance fields did not match their original HPOA row")
        if raw["database_id"] != row["source_id"] or raw["hpo_id"] != row["original_hpo_id"]:
            raise ValueError("Provenance source row pointed to a different association")

    comparison = query(database, (ROOT / "queries/compare.cypher").read_text(encoding="utf-8"))
    hierarchy = query(database, (ROOT / "queries/phenotype-parent.cypher").read_text(encoding="utf-8"))
    if not comparison or not any(row["parent_id"] == "HP:0025426" for row in hierarchy):
        raise ValueError("Expected disease contrast and HPO phenotype hierarchy")
    cross_source = query(database, (ROOT / "queries/cross-source.cypher").read_text(encoding="utf-8"))
    if not {"OMIM:254200", "ORPHA:589"}.issubset(row["source_id"] for row in cross_source):
        raise ValueError("Expected a DDXPlus–MONDO–HPOA traverse for diplopia in myasthenia gravis")
    return {"counts": counts, "bronchiectasis": trace, "comparison": comparison,
            "hierarchy": hierarchy, "cross_source": cross_source}


def import_research(database, stage, report):
    from build_demo import apply
    from clinical_links import import_clinical_links
    from icmr_overlay import import_icmr
    from primekg_overlay import import_primekg
    from rxnorm_overlay import import_rxnorm
    from faers_overlay import import_faers
    from medlineplus_overlay import import_genetics, import_medlineplus

    audits = {}
    with tempfile.TemporaryDirectory(dir=stage) as temporary:
        payload = Path(temporary) / "parameters.json"
        for name, importer in (("primekg", import_primekg), ("rxnorm", import_rxnorm),
                               ("faers", import_faers), ("medlineplus", import_medlineplus),
                               ("medlineplus_genetics", import_genetics), ("icmr", import_icmr),
                               ("clinical_links", import_clinical_links)):
            print(f"Connecting {name} to {database.name}", flush=True)
            audits[name] = importer(database, payload, apply)
    report["research_imports"] = audits
    # Compare the checkpoint taken after all verified imports with the standalone clone.
    report["base_counts"] = report["counts"]
    update_research_counts(database, report)


def update_research_counts(database, report):
    report["counts"] = {
        "nodes": {row["key"]: row["n"] for row in query(database,
                  "MATCH (n) UNWIND labels(n) AS key RETURN key, count(n) AS n")},
        "relationships": {row["key"]: row["n"] for row in query(database,
                          "MATCH ()-[r]->() RETURN type(r) AS key, count(r) AS n")},
    }
    for group, expected in report["base_counts"].items():
        if any(report["counts"][group].get(key, 0) < n for key, n in expected.items()):
            raise ValueError(f"Lost base {group} during research import")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--research", action="store_true",
                        help="Include the pinned drug, MedlinePlus and clinical guidance releases")
    args = parser.parse_args()
    DERIVED.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=DERIVED) as directory:
        stage = Path(directory)
        database = stage / "medicine.rl"
        sources = source_summary()
        write_json(stage / "sources.json", sources)
        nodes, relationships, samples, audits, mondo = ontology_export(stage)
        nodes["SourceRelease"] = write_csv(stage, "source-releases", [
            "id:ID(SourceRelease)", "url:string", "sha256:string", "bytes:int",
        ], ((name, meta["url"], meta["sha256"], meta["bytes"]) for name, meta in sources.items()))
        ddx_nodes, ddx_rels, ddx_samples, ddx_audit = export_ddxplus(stage, RAW / "ddxplus", mondo, write_csv)
        nodes.update(ddx_nodes)
        relationships.update(ddx_rels)
        samples.update(ddx_samples)
        audits["ddxplus"] = ddx_audit
        write_json(stage / "source-samples.json", samples)

        command = [str(RELATE), "import", "--database", str(database), "--on-error", "fail", "--json"]
        for flag, files in (("--nodes", nodes), ("--relationships", relationships)):
            for name, path in files.items():
                with path.open(encoding="utf-8", newline="") as stream:
                    reader = csv.reader(stream)
                    next(reader)
                    if next(reader, None) is not None:
                        command.extend((flag, f"{name}={path}"))
        result = subprocess.run(command, text=True, stdout=subprocess.PIPE)
        if result.returncode:
            raise RuntimeError(result.stdout or "Relate import failed without a report")
        report = verify(database, nodes, relationships, json.loads(result.stdout))
        report["source_audit"] = audits
        if args.research:
            import_research(database, stage, report)
        write_json(stage / "verification.json", report)
        write_json(database.with_suffix(".manifest.json"), build_manifest(database, report))
        for artifact in sorted(stage.iterdir()):
            if artifact.is_file() and artifact != database:
                artifact.replace(DERIVED / artifact.name)
        database.replace(DERIVED / database.name)
        print(json.dumps({"counts": report["counts"], "audit": audits}, indent=2))


if __name__ == "__main__":
    main()
