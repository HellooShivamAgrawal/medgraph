"""Fetch the official PrimeKG graph and import its sourced drug–disease edges."""
import argparse
from collections import Counter, defaultdict
import csv
from hashlib import md5, sha256
from pathlib import Path
import re
import subprocess
import tempfile

from build_graph import RAW, query

URL = "https://dataverse.harvard.edu/api/access/datafile/6180620"
DOI = "https://doi.org/10.7910/DVN/IXA7BM"
FILE_ID = "primekg.kg.csv"
FILE_BYTES = 981751236
FILE_MD5 = "aac8191d4fbc5bf09cdf8c3c78b4e75f"
FILE_SHA256 = "0a5a010fcd88dcec572a573d98c26c1c244a11567092b6161d3ded611cfb5c69"
FILE = RAW / "primekg" / "kg.csv"
HEADER = (
    "relation", "display_relation", "x_index", "x_id", "x_type", "x_name", "x_source",
    "y_index", "y_id", "y_type", "y_name", "y_source",
)
RELATIONS = {
    "indication": "PRIMEKG_INDICATION",
    "contraindication": "PRIMEKG_CONTRAINDICATION",
    "off-label use": "PRIMEKG_OFF_LABEL_USE",
}
RELEASE = {
    "id": FILE_ID, "url": URL, "release": "Harvard Dataverse v2.1, kg.csv file 6180620 (2022-04-25)",
    "attribution": "Payal Chandak, Kexin Huang and Marinka Zitnik, Precision Medicine Knowledge Graph (PrimeKG)",
    "license": "CC0-1.0 (Dataverse deposit)", "terms_url": DOI,
    "publication_url": "https://doi.org/10.1038/s41597-023-01960-3",
}


def verify_file(path):
    if not path.is_file():
        raise ValueError(f"Missing PrimeKG graph at {path}. Run python3 scripts/primekg_overlay.py --fetch.")
    if path.stat().st_size != FILE_BYTES:
        raise ValueError(f"PrimeKG file size does not match the Dataverse release: {path}")
    published = md5(usedforsecurity=False)
    pinned = sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            published.update(block)
            pinned.update(block)
    if published.hexdigest() != FILE_MD5 or pinned.hexdigest() != FILE_SHA256:
        raise ValueError(f"PrimeKG file checksum does not match the pinned Dataverse release: {path}")


def fetch_primekg(path=FILE):
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=path.parent) as temporary:
            incoming = Path(temporary) / path.name
            subprocess.run([
                "curl", "-fsSL", "--connect-timeout", "15", "--max-time", "1200", "--retry", "1",
                URL, "-o", str(incoming),
            ], check=True)
            verify_file(incoming)
            incoming.replace(path)
    else:
        verify_file(path)
    return path


def source_rows(path, active_diseases):
    audit = Counter()
    by_relation = defaultdict(Counter)
    drugs = {}
    groups = {}
    connected = {}
    unmatched = defaultdict(set)
    with path.open(encoding="utf-8", newline="") as stream:
        reader = csv.reader(stream)
        if tuple(next(reader)) != HEADER:
            raise ValueError("Unexpected PrimeKG edge CSV header")
        for row in reader:
            audit["all_csv_records"] += 1
            relation = row[0]
            if relation not in RELATIONS:
                continue
            (_, display, x_index, x_id, x_type, x_name, x_source,
             y_index, y_id, y_type, y_name, y_source) = row
            counts = by_relation[relation]
            counts["input_rows"] += 1
            if (x_type, y_type) == ("drug", "disease"):
                drug_index, drug_id, drug_name, drug_source = x_index, x_id, x_name, x_source
                disease_index, disease_id, disease_name, disease_source = y_index, y_id, y_name, y_source
                orientation = "drug_to_disease"
            elif (x_type, y_type) == ("disease", "drug"):
                drug_index, drug_id, drug_name, drug_source = y_index, y_id, y_name, y_source
                disease_index, disease_id, disease_name, disease_source = x_index, x_id, x_name, x_source
                orientation = "disease_to_drug"
            else:
                raise ValueError(f"Unexpected PrimeKG endpoints for {relation} on line {reader.line_num}")
            if drug_source != "DrugBank" or not re.fullmatch(r"DB[0-9]+", drug_id):
                counts["unmapped_drug_rows"] += 1
                unmatched["drug"].add(f"{drug_source}:{drug_id}")
                continue
            if disease_source == "MONDO" and re.fullmatch(r"[0-9]{1,7}", disease_id):
                target = f"MONDO:{disease_id.zfill(7)}"
                if target not in active_diseases:
                    counts["inactive_mondo_rows"] += 1
                    unmatched["inactive_mondo"].add(target)
                    continue
                label = "Disease"
            elif disease_source == "MONDO_grouped" and re.fullmatch(r"[0-9]{1,7}(?:_[0-9]{1,7})+", disease_id):
                label = "PrimeDiseaseGroup"
                target = f"PRIMEKG:MONDO_GROUP:{disease_id}"
                members = sorted({f"MONDO:{part.zfill(7)}" for part in disease_id.split("_")})
                group = {"id": target, "name": disease_name, "prime_disease_id": disease_id,
                         "prime_index": int(disease_index), "member_ids": members}
                if groups.setdefault(target, group) != group:
                    raise ValueError(f"Inconsistent PrimeKG group record for {target}")
                unmatched["group_member"].update(set(members) - active_diseases)
            else:
                counts["unsupported_disease_rows"] += 1
                unmatched["unsupported_disease"].add(f"{disease_source}:{disease_id}")
                continue
            drug = f"DRUGBANK:{drug_id}"
            record = {"id": drug, "drugbank_id": drug_id, "name": drug_name, "prime_index": int(drug_index)}
            if drugs.setdefault(drug, record) != record:
                raise ValueError(f"Inconsistent PrimeKG drug record for {drug}")
            key = relation, label, drug, target
            assertion = connected.setdefault(key, {
                "drug": drug, "disease": target, "prime_disease_id": disease_id,
                "prime_disease_source": disease_source, "prime_disease_name": disease_name,
                "prime_disease_index": int(disease_index), "display_relation": display,
                "source_rows": [], "source_directions": [],
            })
            if (assertion["display_relation"], assertion["prime_disease_index"]) != (display, int(disease_index)):
                raise ValueError(f"Inconsistent PrimeKG source records for {key}")
            assertion["source_rows"].append(reader.line_num)
            assertion["source_directions"].append(orientation)
            counts["retained_source_rows"] += 1
    edges = defaultdict(list)
    for (relation, label, _, _), assertion in sorted(connected.items()):
        edges[relation, label].append(assertion)
    memberships = [
        {"group": item["id"], "member": member}
        for item in sorted(groups.values(), key=lambda record: record["id"])
        for member in item["member_ids"] if member in active_diseases
    ]
    for relation, counts in by_relation.items():
        if counts["input_rows"] != sum(count for name, count in counts.items() if name != "input_rows"):
            raise ValueError(f"PrimeKG row outcomes did not reconcile for {relation}")
    return drugs, groups, edges, memberships, {
        **audit, "relations": {relation: dict(counts) for relation, counts in sorted(by_relation.items())},
        "unmatched_identifiers": {name: {"count": len(ids), "sample": sorted(ids)[:20]}
                                  for name, ids in sorted(unmatched.items())},
    }


def import_primekg(database, payload, apply):
    verify_file(FILE)
    active = {row["id"] for row in query(database, "MATCH (d:Disease) RETURN d.id AS id")}
    drugs, groups, edges, memberships, audit = source_rows(FILE, active)
    source = {**RELEASE, "sha256": FILE_SHA256, "md5": FILE_MD5, "bytes": FILE_BYTES}
    apply(database, payload, [source], """
        UNWIND $rows AS row
        CREATE (:SourceRelease {
            id: row.id, url: row.url, release: row.release, attribution: row.attribution,
            license: row.license, terms_url: row.terms_url, publication_url: row.publication_url,
            bytes: row.bytes, sha256: row.sha256, md5: row.md5
        })
    """)
    apply(database, payload, list(drugs.values()), """
        UNWIND $rows AS row
        CREATE (:PrimeDrug {id: row.id, drugbank_id: row.drugbank_id, name: row.name, prime_index: row.prime_index})
    """)
    apply(database, payload, list(groups.values()), """
        UNWIND $rows AS row
        CREATE (:PrimeDiseaseGroup {id: row.id, prime_disease_id: row.prime_disease_id,
                name: row.name, prime_index: row.prime_index, member_ids: row.member_ids})
    """)
    apply(database, payload, [], "CREATE INDEX primekg_drug_id IF NOT EXISTS FOR (n:PrimeDrug) ON (n.id)")
    apply(database, payload, [], "CREATE INDEX primekg_group_id IF NOT EXISTS FOR (n:PrimeDiseaseGroup) ON (n.id)")
    apply(database, payload, memberships, """
        UNWIND $rows AS row
        MATCH (g:PrimeDiseaseGroup {id: row.group}), (d:Disease {id: row.member})
        CREATE (g)-[:PRIMEKG_GROUP_MEMBER {source_id: 'primekg.kg.csv', mapping: 'upstream MONDO group member'}]->(d)
    """)
    for (source_relation, label), rows in edges.items():
        relation = RELATIONS[source_relation]
        batch = [{**row, "source_relation": source_relation, "source_id": FILE_ID} for row in rows]
        apply(database, payload, batch, f"""
            UNWIND $rows AS row
            MATCH (drug:PrimeDrug {{id: row.drug}}), (disease:{label} {{id: row.disease}})
            CREATE (drug)-[:{relation} {{
                source_id: row.source_id, source_rows: row.source_rows, source_directions: row.source_directions,
                source_relation: row.source_relation, display_relation: row.display_relation,
                prime_disease_id: row.prime_disease_id, prime_disease_source: row.prime_disease_source,
                prime_disease_name: row.prime_disease_name, prime_disease_index: row.prime_disease_index
            }}]->(disease)
        """)
        seen = query(database, f"""
            MATCH (:PrimeDrug)-[r:{relation}]->(:{label})
            RETURN count(r) AS edges, sum(size(r.source_rows)) AS source_rows
        """)[0]
        expected = {"edges": len(rows), "source_rows": sum(len(row["source_rows"]) for row in rows)}
        if seen != expected:
            raise ValueError(f"PrimeKG {relation} {label} counts did not reconcile: {seen}")
        audit["relations"][source_relation][label] = seen
    counts = query(database, """
        MATCH (drug:PrimeDrug) WITH count(drug) AS drugs
        MATCH (g:PrimeDiseaseGroup) WITH drugs, count(g) AS groups
        MATCH (:PrimeDiseaseGroup)-[r:PRIMEKG_GROUP_MEMBER]->(:Disease)
        RETURN drugs, groups, count(r) AS memberships
    """)[0]
    if counts != {"drugs": len(drugs), "groups": len(groups), "memberships": len(memberships)}:
        raise ValueError(f"PrimeKG drug and group inventory did not reconcile: {counts}")
    return {"source": source, **audit, **counts}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true", required=True, help="download and verify the full official kg.csv")
    parser.parse_args()
    print(fetch_primekg())


if __name__ == "__main__":
    main()
