"""Import both complete SIDER 4.1 label-derived networks into the Relate demo."""

import csv
import io
import re
from itertools import islice
import subprocess
import zipfile

from build_graph import RAW, RELATE, query
from fetch_sources import digest, download

BASE_URL = "https://networks.skewed.de/net/sider/files"
ARCHIVES = {
    "side_effects": ("LABEL_REACTION_MENTION", 309849, "c5227b833e8c41c7eef318f836a1310fb136998ffafd53f18a88f6676fb29a5b"),
    "indications": ("LABEL_INDICATION_MENTION", 30835, "e8548cdc50a1a622f73ded136c50d580e3c296a511dfdf294eb670d028fabdab"),
}


def records(archive, name):
    with archive.open(name) as raw, io.TextIOWrapper(raw, encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        reader.fieldnames = [name.lstrip("# ").strip() for name in reader.fieldnames]
        yield from reader


def in_batches(records, size=25000):
    iterator = iter(records)
    while True:
        batch = list(islice(iterator, size))
        if not batch:
            return
        yield batch


def import_sider(bundle, payload, apply, fetch):
    import_audit = {}
    classifications = set()
    for dataset, (relation, expected, checksum) in ARCHIVES.items():
        archive_name = f"{dataset}.csv.zip"
        url = f"{BASE_URL}/{archive_name}"
        path = RAW / "sider" / archive_name
        if fetch:
            download(url, path)
        if not path.exists():
            raise ValueError(f"Missing {path}. Re-run with --fetch or omit --sider.")
        if digest(path) != checksum:
            raise ValueError(f"SIDER archive checksum mismatch: {path}")
        with zipfile.ZipFile(path) as archive:
            source = f"SIDER-4.1-{dataset}"
            nodes = list(records(archive, "nodes.csv"))
            indexed = {r["index"]: r["id"] for r in nodes}
            if len(indexed) != len(nodes) or len(set(indexed.values())) != len(nodes):
                raise ValueError(f"SIDER {dataset} has duplicate node IDs")
            apply(bundle, payload, [{"id": source, "url": url, "sha": checksum}], """
                UNWIND $rows AS row
                CREATE (:SiderRelease {id: row.id, archive_url: row.url, sha256: row.sha,
                    publisher: 'EMBL SIDER', version: '4.1 (2015)', license: 'CC BY-SA 4.0',
                    processed_by: 'Netzschleuder'})
            """)
            apply(bundle, payload, [
                {"id": r["id"], "name": r["name"], "search": r["name"].casefold(),
                 "pubchem": int(r["pubchem_cid"]), "atc": r["atc"], "meddra": r["meddra_ids"],
                 "drug": r["is_drug"] == "1"}
                for r in nodes
            ], """
                UNWIND $rows AS row
                MERGE (n:SiderConcept {id: row.id})
                ON CREATE SET n.name = row.name, n.search = row.search, n.pubchem = row.pubchem,
                              n.is_drug = row.drug, n.sider_atc = row.atc, n.sider_meddra = row.meddra
            """)
            classifications.update((r["id"], code) for r in nodes if r["is_drug"] == "1"
                                   for code in re.findall(r"[A-Z][0-9]{2}[A-Z]{2}[0-9]{2}", r["atc"]))
            if not import_audit:
                subprocess.run([str(RELATE), "query", "-d", str(bundle),
                                "CREATE INDEX sider_concept_id IF NOT EXISTS FOR (n:SiderConcept) ON (n.id)"],
                               check=True, stdout=subprocess.DEVNULL)
            row_count = 0
            for batch in in_batches(records(archive, "edges.csv")):
                rows = [{"drug": indexed[row["source"]], "term": indexed[row["target"]],
                         "archive_row": row_count + number, "level": row["meddra_type"],
                         "label_concept": row["label_concept"], "stereo": row.get("stereo_id", ""),
                         "method": row.get("method", ""),
                         "label_name": row.get("label_concept_name", ""), "source": source}
                        for number, row in enumerate(batch, 2)]
                apply(bundle, payload, rows, f"""
                    UNWIND $rows AS row
                    MATCH (drug:SiderConcept {{id: row.drug}}), (term:SiderConcept {{id: row.term}})
                    CREATE (drug)-[:{relation} {{archive_row: row.archive_row, level: row.level,
                        label_concept: row.label_concept, stereo_id: row.stereo,
                        method: row.method, label_term: row.label_name, source_id: row.source}}]->(term)
                """)
                row_count += len(rows)
        observed = query(bundle, f"""
            MATCH (drug:SiderConcept)-[edge:{relation}]->(term:SiderConcept)
            RETURN count(edge) AS mentions, count(DISTINCT drug) AS drugs,
                   count(DISTINCT term) AS terms, count(DISTINCT edge.archive_row) AS source_rows
        """)[0]
        if observed["mentions"] != expected or observed["source_rows"] != expected or row_count != expected:
            raise ValueError(f"SIDER {dataset} did not reconcile: {observed}")
        import_audit[dataset] = {**observed, "url": url, "sha256": checksum}
    apply(bundle, payload, [{"drug": drug, "code": code} for drug, code in sorted(classifications)], """
        UNWIND $rows AS row
        MATCH (drug:SiderConcept {id: row.drug})
        MERGE (code:AtcCode {code: row.code})
        CREATE (drug)-[:ATC_CODE_IN_SIDER]->(code)
    """)
    count = query(bundle, """
        MATCH (:SiderConcept)-[r:ATC_CODE_IN_SIDER]->(:AtcCode)
        RETURN count(r) AS total
    """)[0]["total"]
    if count != len(classifications):
        raise ValueError("SIDER ATC code links did not reconcile")
    import_audit["classification"] = {"drug_code_links": count,
                                      "codes": len({code for _, code in classifications})}
    apply(bundle, payload, [{"ingredient": "amoxicillin", "coded": "CID100002171"}], """
        UNWIND $rows AS row
        MATCH (i:DrugIngredient {id: row.ingredient}),
              (n:SiderConcept {id: row.coded})-[:ATC_CODE_IN_SIDER]->(:AtcCode {code: 'J01CA04'})
        WHERE n.search = 'amoxicillin'
        CREATE (i)-[:SAME_ACTIVE_INGREDIENT {basis: 'Reviewed ingredient name and ATC J01CA04',
                  reference: 'https://atcddd.fhi.no/atc_ddd_index/?code=J01CA04'}]->(n)
    """)
    bridge = query(bundle, """
        MATCH (:DrugIngredient {id: 'amoxicillin'})-[:SAME_ACTIVE_INGREDIENT]->(n:SiderConcept)
        RETURN n.id AS id
    """)
    if bridge != [{"id": "CID100002171"}]:
        raise ValueError("Expected the reviewed amoxicillin bridge to SIDER")
    return import_audit
