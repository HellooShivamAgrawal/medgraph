"""Add a sourced coding and guideline pilot to a copy of the MedGraph bundle."""
import argparse
import csv
import json
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
import zipfile

from build_graph import DERIVED, RAW, RELATE, query, terms, write_json
from fetch_sources import ROOT, digest, download
from ddxplus import evidence_tokens, patient_records
from pack_catalog import import_packs
from wikidata_overlay import import_wikidata
from medicine_overlay import import_medicine, verify_medicine
from sider_overlay import import_sider
from verify_bundle import build_manifest

ASSETS = {
    "icd10cm-code-descriptions-2027.zip": (
        "https://ftp.cdc.gov/pub/Health_Statistics/NCHS/Publications/ICD10CM/2027/icd10cm-code-descriptions-2027.zip",
        "93e3ad6004badf470c55bfe679b748ae88fd9b2b421851e409eec382c7713b9a",
    ),
    "orphadata-en-product1.tar.gz": (
        "https://www.orphadata.com/data/json/en_product1.json.tar.gz",
        "b3691511af69261c8eede0ae8bed74a0def006f8a67010ed267a02d0f94f6fb3",
    ),
}
CDC = "icd10cm-code-descriptions-2027.zip"
ORPHA = "orphadata-en-product1.tar.gz"
RARE_DISEASES = {"589": "MONDO:0009688", "586": "MONDO:0009061", "244": "MONDO:0016575"}
PRACTICE_CASES = {
    1: ("cough", "The persistent cough"),
    65: ("cough-2", "Another case starting with cough"),
    324: ("breathing", "A change in breathing"),
}


def practice_cases():
    cases = []
    for number, row in enumerate(patient_records(RAW / "ddxplus/test.csv"), 1):
        if number in PRACTICE_CASES:
            case_id, title = PRACTICE_CASES[number]
            cases.append({
                "id": case_id, "title": title, "row": number, "condition": row["PATHOLOGY"],
                "initial": row["INITIAL_EVIDENCE"], "positive": sorted(evidence_tokens(row)),
            })
        if number == max(PRACTICE_CASES):
            break
    if len(cases) != len(PRACTICE_CASES):
        raise ValueError("Expected all DDXPlus practice rows")
    return cases


def fetch_assets(fetch):
    sources = []
    for name, (url, checksum) in ASSETS.items():
        path = RAW / "demo" / name
        if fetch:
            download(url, path)
        if digest(path) != checksum:
            raise ValueError(f"Unexpected source checksum for {path}")
        sources.append({"id": name, "url": url, "sha256": checksum, "bytes": path.stat().st_size})
    return sources


def dotted(code):
    return f"{code[:3]}.{code[3:]}" if len(code) > 3 else code


def coding_rows():
    roots = ("G700", "M32", "M34", "I10", "R17", "J18")
    linked = {row["code"] for row in mondo_icd_matches()}
    with zipfile.ZipFile(RAW / "demo" / CDC) as archive:
        with archive.open("icd10cm-code-descriptions-2027/icd10cm-order-2027.txt") as stream:
            rows = []
            sample = []
            for number, content in enumerate(stream, 1):
                line = content.decode("utf-8")
                raw_code = line[6:13].strip()
                row = {"code": dotted(raw_code), "title": line[77:].strip(),
                       "reportable": line[14] == "1", "line": number}
                if number <= 25:
                    sample.append(row)
                if row["code"] in linked or raw_code.startswith(roots):
                    rows.append(row)
    return rows, sample


def named(mapping, field):
    return mapping[field][0]["Name"][0]["label"] if mapping.get(field) else ""


def orpha_rows():
    with tarfile.open(RAW / "demo" / ORPHA) as archive:
        with archive.extractfile("en_product1.json") as stream:
            release = json.load(stream)["JDBOR"][0]
    mappings = []
    sample = []
    # Require agreement in both directions before importing the published ICD-10 alignment.
    matched = {}
    with (DERIVED / "exact_match.csv").open(newline="") as stream:
        for mondo, original, _ in csv.reader(stream):
            if original.startswith("ORPHA:"):
                matched.setdefault(original.split(":")[1], set()).add(mondo.split(":")[1])
    records = release["DisorderList"][0]["Disorder"]
    for record in records:
        orpha = record["OrphaCode"]
        if orpha not in matched and len(sample) >= 25:
            continue
        refs = record.get("ExternalReferenceList", [])
        refs = refs[0].get("ExternalReference", []) if refs else []
        if len(sample) < 25:
            sample.append({"OrphaCode": orpha, "name": record["Name"][0]["label"],
                           "alignment_sources": [ref["Source"] for ref in refs]})
        if orpha not in matched:
            continue
        if not any(ref["Source"] == "MONDO" and ref["Reference"] in matched[orpha]
                   and named(ref, "DisorderMappingRelation").startswith("E (") for ref in refs):
            if orpha in RARE_DISEASES:
                raise ValueError(f"Orphadata does not corroborate MONDO mapping {orpha}")
            continue
        for ref in refs:
            if ref["Source"] != "ICD-10":
                continue
            relation = named(ref, "DisorderMappingRelation").split(" ", 1)[0]
            mappings.append({
                "id": ref["id"], "orpha": f"ORPHA:{orpha}", "target": ref["Reference"],
                "relation": relation, "status": named(ref, "DisorderMappingValidationStatus"),
                "version": release["date"][:10],
            })
    return mappings, sample


def mondo_icd_matches(codes=None):
    allowed = {row["code"] for row in codes} if codes is not None else None
    rows = []
    for term in terms(RAW / "mondo.obo"):
        identifier = term["id"][0]
        if not identifier.startswith("MONDO:") or term.get("is_obsolete") == ["true"]:
            continue
        for value in term.get("property_value", []):
            match = re.fullmatch(r"skos:exactMatch icd10cm:(\S+)", value, flags=re.IGNORECASE)
            if match and (allowed is None or match[1] in allowed):
                rows.append({"mondo": identifier, "code": match[1], "line": term["source_line"][0]})
    return rows


def apply(database, file, rows, cypher):
    write_json(file, rows)
    result = subprocess.run([
        str(RELATE), "query", "-d", str(database), "--mode", "json",
        "--fetch-params", f"rows={file}", cypher,
    ], check=True, text=True, stdout=subprocess.PIPE)
    return json.loads(result.stdout)["data"]


def import_label_overlays(bundle, payload):
    counts = query(bundle, """
        MATCH (l:USPrescriptionLabel)
        OPTIONAL MATCH (l)-[:HAS_LABEL_SECTION]->(s:USLabelSection)
        RETURN count(DISTINCT l) AS labels, count(s) AS sections
    """)[0]
    if not counts["labels"]:
        return {}

    from clinical_links import MANIFEST, import_label_sections, verified_labels
    from label_variants import INDEX, INDEX_SHA256, import_variants, variant_index

    release = json.loads(MANIFEST.read_text(encoding="utf-8"))
    audits = {}
    if not counts["sections"]:
        audits["label_sections"] = import_label_sections(bundle, payload, apply, release, verified_labels(release))
    variants = variant_index(release, INDEX)
    audits["label_variants"] = {
        **import_variants(bundle, payload, apply, variants), "variants_sha256": INDEX_SHA256,
    }
    return audits


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true")
    parser.add_argument("--sider", action="store_true", help="Include the full SIDER reactions and indications overlay")
    args = parser.parse_args()
    sources = fetch_assets(args.fetch)
    codes, cdc_sample = coding_rows()
    orpha, orpha_sample = orpha_rows()
    guidelines = json.loads((ROOT / "demo/guidelines.json").read_text(encoding="utf-8"))
    review = json.loads((DERIVED / "ddx-mapping-review.json").read_text(encoding="utf-8"))
    core_verification = json.loads((DERIVED / "verification.json").read_text(encoding="utf-8"))
    if not codes or not orpha:
        raise ValueError("Expected both official pilot sources")
    with tempfile.TemporaryDirectory(dir=DERIVED) as temporary:
        directory = Path(temporary)
        bundle = directory / "medicine-demo.rl"
        payload = directory / "parameters.json"
        subprocess.run([str(RELATE), "clone", str(DERIVED / "medicine.rl"), str(bundle)], check=True)
        apply(bundle, payload, sources, """
            UNWIND $rows AS row
            CREATE (:SourceRelease {id: row.id, url: row.url, sha256: row.sha256, bytes: row.bytes})
        """)
        apply(bundle, payload, codes, """
            MATCH (s:SourceRelease {id: 'icd10cm-code-descriptions-2027.zip'})
            UNWIND $rows AS row
            CREATE (c:CodingEntry {code: row.code, system: 'ICD-10-CM', release: 'FY2027',
                                  title: row.title, reportable: row.reportable, source_line: row.line})
            CREATE (c)-[:DEFINED_IN]->(s)
        """)
        apply(bundle, payload, mondo_icd_matches(codes), """
            UNWIND $rows AS row
            MATCH (d:Disease {id: row.mondo}), (c:CodingEntry {code: row.code})
            CREATE (d)-[:MONDO_CODE_CROSSREF {method: 'skos:exactMatch', mondo_line: row.line}]->(c)
        """)
        apply(bundle, payload, [r for r in codes if r["code"] in {"G70.00", "G70.01"}], """
            UNWIND $rows AS row
            MATCH (p:CodingEntry {code: 'G70.0'}), (c:CodingEntry {code: row.code})
            CREATE (p)-[:HAS_CODE_DETAIL]->(c)
        """)
        apply(bundle, payload, orpha, """
            UNWIND $rows AS row
            MATCH (s:SourceDisease {id: row.orpha}), (release:SourceRelease {id: 'orphadata-en-product1.tar.gz'})
            CREATE (s)-[:PUBLISHED_ALIGNMENT]->(a:PublishedAlignment {
                id: row.id, system: 'ICD-10', code: row.target, relation: row.relation,
                validation: row.status, release: row.version
            })
            CREATE (a)-[:DEFINED_IN]->(release)
        """)
        for field, kind in (("label_candidates", "LABEL_CANDIDATE"), ("code_candidates", "CODE_CANDIDATE")):
            links = [{"condition": key, "mondo": value} for key, data in review.items() for value in data[field]]
            apply(bundle, payload, links, f"""
                UNWIND $rows AS row
                MATCH (c:SyntheticCondition {{id: row.condition}}), (d:Disease {{id: row.mondo}})
                CREATE (c)-[:{kind}]->(d)
            """)
        apply(bundle, payload, guidelines, """
            UNWIND $rows AS row
            MATCH (d:Disease {id: row.disease})
            CREATE (d)-[:HAS_GUIDELINE_REFERENCE]->(:GuidelineReference {
                id: row.id, title: row.title, publisher: row.publisher, date: row.date, url: row.url
            })
        """)
        criteria = [{**rule, "guideline": g["id"], "order": i} for g in guidelines for i, rule in enumerate(g["criteria"])]
        apply(bundle, payload, criteria, """
            UNWIND $rows AS row
            MATCH (g:GuidelineReference {id: row.guideline})
            CREATE (g)-[:HAS_SCOPE_CRITERION]->(:PopulationCriterion {
                id: row.id, label: row.label, detail: row.detail, position: row.order
            })
        """)
        topics = json.loads((ROOT / "demo/topics.json").read_text(encoding="utf-8"))
        apply(bundle, payload, topics["references"], """
            UNWIND $rows AS row
            MATCH (topic {id: row.topic})
            WHERE topic:Phenotype OR topic:Disease
            CREATE (topic)-[:HAS_TOPIC_REFERENCE]->(:TopicReference {
                id: row.id, kind: row.kind, title: row.title, publisher: row.publisher,
                url: row.url, summary: row.summary
            })
        """)
        for case in topics["teaching_cases"]:
            if case["choices"].count(case["answer"]) != 1:
                raise ValueError("A teaching case requires exactly one supported answer")
        apply(bundle, payload, topics["teaching_cases"], """
            UNWIND $rows AS row
            MATCH (d:Disease {id: row.topic})-[:HAS_TOPIC_REFERENCE]->(g:TopicReference {id: row.reference}),
                  (d)-[:HAS_TOPIC_REFERENCE]->(r:TopicReference {id: row.diagnostic_reference})
            CREATE (c:TeachingCase {id: row.id, title: row.title, vignette: row.vignette,
                question: row.question, choices: row.choices, answer: row.answer, rationale: row.rationale})
            CREATE (c)-[:ILLUSTRATES]->(d)
            CREATE (c)-[:ANSWER_SUPPORTED_BY]->(g)
            CREATE (c)-[:FINDINGS_SUPPORTED_BY]->(r)
        """)
        apply(bundle, payload, topics["examples"], """
            UNWIND $rows AS row
            MATCH (topic:Phenotype {id: row.topic}), (d:Disease {id: row.condition}),
                  (reference:TopicReference {id: row.reference})
            CREATE (topic)-[:SOURCE_EXAMPLE {name: row.name, family: row.family,
                                            reference_id: reference.id}]->(d)
        """)
        apply(bundle, payload, topics["codes"], """
            UNWIND $rows AS row
            MATCH (topic:Phenotype {id: row.topic}), (code:CodingEntry {code: row.code})
            CREATE (topic)-[:HAS_CODING_REFERENCE]->(code)
        """)
        apply(bundle, payload, topics["findings"], """
            UNWIND $rows AS row
            MATCH (d:Disease {id: row.topic})-[:HAS_TOPIC_REFERENCE]->(r:TopicReference {id: row.reference}),
                  (p:Phenotype {id: row.phenotype})
            CREATE (d)-[:HAS_PUBLIC_FINDING {reference_id: r.id, name: row.name, position: row.position}]->(p)
        """)
        apply(bundle, payload, topics["context"], """
            UNWIND $rows AS row
            MATCH (d:Disease {id: row.topic})-[:HAS_TOPIC_REFERENCE]->(r:TopicReference {id: row.reference})
            CREATE (d)-[:HAS_PUBLIC_CONTEXT]->(c:TopicContext {
                label: row.label, minimum_age: row.minimum_age, maximum_age: row.maximum_age
            })-[:DOCUMENTED_IN]->(r)
            WITH c, row
            MATCH (condition:Disease {id: row.condition})
            CREATE (c)-[:ABOUT_CONDITION]->(condition)
        """)
        medicine, medicine_digest = import_medicine(bundle, payload, apply)
        packs = import_packs(bundle, payload, apply)
        sider_audit = import_sider(bundle, payload, apply, args.fetch) if args.sider else {}
        label_audits = import_label_overlays(bundle, payload)
        wikidata = import_wikidata(bundle, payload, apply)
        portable = directory / "portable" / bundle.name
        portable.parent.mkdir()
        subprocess.run([str(RELATE), "clone", str(bundle), str(portable)], check=True)
        check = query(portable, """
            MATCH (:Disease {id: 'MONDO:0009688'})-[:MONDO_CODE_CROSSREF]->
                  (:CodingEntry {code: 'G70.0'})-[:HAS_CODE_DETAIL]->(child:CodingEntry)
            RETURN child.code AS code ORDER BY code
        """)
        if [row["code"] for row in check] != ["G70.00", "G70.01"]:
            raise ValueError("Expected myasthenia ICD-10-CM detail in the pilot graph")
        registered = query(portable, """
            MATCH (p:Phenotype {id: 'HP:0000952'})
            OPTIONAL MATCH (p)-[:SOURCE_EXAMPLE]->(d:Disease)
            OPTIONAL MATCH (p)-[:HAS_CODING_REFERENCE]->(code:CodingEntry)
            RETURN count(DISTINCT d) AS examples, collect(DISTINCT code.code) AS codes
        """)
        if registered != [{"examples": len(topics["examples"]), "codes": ["R17"]}]:
            raise ValueError("Expected source-linked jaundice examples and code")
        pneumonia = query(portable, """
            MATCH (d:Disease {id: 'MONDO:0005249'})
            OPTIONAL MATCH (d)-[:HAS_PUBLIC_FINDING]->(p:Phenotype)
            OPTIONAL MATCH (d)-[:MONDO_CODE_CROSSREF]->(c:CodingEntry)
            OPTIONAL MATCH (d)-[:HAS_PUBLIC_CONTEXT]->(context:TopicContext)
            RETURN count(DISTINCT p) AS findings, collect(DISTINCT c.code) AS codes,
                   count(DISTINCT context) AS contexts
        """)
        if pneumonia != [{"findings": sum(f["topic"] == "MONDO:0005249" for f in topics["findings"]), "codes": ["J18.9"], "contexts": len(topics["context"])}]:
            raise ValueError("Pneumonia findings, coding cross-reference or source context missing")
        linked = query(portable, """
            MATCH (d:Disease)-[f:HAS_PUBLIC_FINDING]->(p:Phenotype),
                  (d)-[:HAS_TOPIC_REFERENCE]->(r:TopicReference)
            WHERE f.reference_id = r.id
            RETURN d.id AS topic, p.id AS phenotype, r.id AS reference ORDER BY topic, phenotype, reference
        """)
        keys = ("topic", "phenotype", "reference")
        if sorted(tuple(row[k] for k in keys) for row in linked) != sorted(
                tuple(row[k] for k in keys) for row in topics["findings"]):
            raise ValueError("The built graph did not preserve the sourced topic findings")
        cases = query(portable, """
            MATCH (c:TeachingCase)-[:ILLUSTRATES]->(d:Disease),
                  (c)-[:ANSWER_SUPPORTED_BY]->(g:TopicReference),
                  (c)-[:FINDINGS_SUPPORTED_BY]->(r:TopicReference)
            RETURN c.id AS id, d.id AS topic, g.id AS reference, r.id AS diagnostic_reference,
                   c.choices AS choices, c.answer AS answer ORDER BY id
        """)
        if cases != sorted([{key: row[key] for key in ("id", "topic", "reference", "diagnostic_reference", "choices", "answer")}
                            for row in topics["teaching_cases"]], key=lambda row: row["id"]):
            raise ValueError("Teaching case did not reproduce its answer and source links")
        verify_medicine(portable, medicine)
        audit = {
            "sider": sider_audit, "pack_catalog": packs, "wikidata": wikidata,
            "medicine_snapshot": {"version": medicine["version"], "sha256": medicine_digest,
                                  "products": len(medicine["products"]), "assertions": len(medicine["assertions"])},
            "cdc_sample": cdc_sample, "orphadata_sample": orpha_sample,
            "source_releases": sources, "coding_entries": len(codes), "orpha_alignments": len(orpha),
        }
        manifest = portable.with_suffix(".manifest.json")
        report = build_manifest(portable, core_verification, audit)
        report["verification"].update(label_audits)
        write_json(manifest, report)
        write_json(directory / "demo-source-audit.json", audit)
        write_json(directory / "practice-cases.json", practice_cases())
        for artifact in (manifest, directory / "demo-source-audit.json", directory / "practice-cases.json"):
            artifact.replace(DERIVED / artifact.name)
        portable.replace(DERIVED / bundle.name)


if __name__ == "__main__":
    main()
