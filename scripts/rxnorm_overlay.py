"""Cache the public NLM RxNorm subset and link unambiguous ingredient names."""

import argparse
from collections import defaultdict
from hashlib import md5
import io
from pathlib import Path
import subprocess
import tempfile
import unicodedata
import zipfile

from build_graph import RAW, query
from fetch_sources import digest


RELEASE = "2026-12-07"
SOURCE_ID = "rxnorm.cpc"
ARCHIVE = "RxNorm_full_prescribe_12072026.zip"
URL = f"https://download.nlm.nih.gov/rxnorm/{ARCHIVE}"
TERMS_URL = "https://www.nlm.nih.gov/research/umls/rxnorm/docs/prescribe.html"
NLM_MD5 = "39d54c59bc981c02b063b8f053d0bcc4"
SHA256 = "aed29ece757239fb5fab943ae4ac779576b781c13631b497ad0f370885389487"
CACHE = RAW / "rxnorm" / ARCHIVE


def verify_archive(path):
    if not path.is_file():
        raise ValueError(f"Missing RxNorm archive at {path}. Run scripts/rxnorm_overlay.py --fetch.")
    checksum = md5(usedforsecurity=False)
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            checksum.update(chunk)
    if checksum.hexdigest() != NLM_MD5:
        raise ValueError(f"RxNorm archive does not match the published NLM checksum: {path}")
    sha256 = digest(path)
    if sha256 != SHA256:
        raise ValueError(f"RxNorm archive does not match the pinned project SHA-256: {path}")
    return sha256


def fetch_release():
    """Verify existing cache or atomically publish a verified official download."""
    if CACHE.is_file():
        return verify_archive(CACHE)
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=CACHE.parent) as directory:
        staged = Path(directory) / ARCHIVE
        subprocess.run([
            "curl", "-fsSL", "--connect-timeout", "15", "--max-time", "900", "--retry", "1",
            URL, "-o", str(staged),
        ], check=True)
        checksum = verify_archive(staged)
        staged.replace(CACHE)
    return checksum


def name_key(name):
    return " ".join(unicodedata.normalize("NFC", name).casefold().split())


def ingredient_rows(archive):
    """Read active English RXNORM ingredient and precise ingredient atoms."""
    rows = {}
    with zipfile.ZipFile(archive) as release:
        members = [name for name in release.namelist()
                   if name.rsplit("/", 1)[-1] == "RXNCONSO.RRF"]
        if len(members) != 1:
            raise ValueError("Expected precisely one RXNCONSO.RRF in the official RxNorm archive")
        with release.open(members[0]) as raw, io.TextIOWrapper(raw, encoding="utf-8") as stream:
            for line, text in enumerate(stream, 1):
                fields = text.rstrip("\r\n").split("|")
                if len(fields) != 19 or fields[-1]:
                    raise ValueError(f"Unexpected RXNCONSO.RRF field count at line {line}")
                rxcui, language, atom = fields[0], fields[1], fields[7]
                vocabulary, tty, name, suppress = fields[11], fields[12], fields[14], fields[16]
                if vocabulary != "RXNORM" or tty not in {"IN", "PIN"} or suppress != "N" or language != "ENG":
                    continue
                if not rxcui.isascii() or not rxcui.isdecimal() or not name.strip() or not atom:
                    raise ValueError(f"Malformed active RxNorm ingredient at line {line}")
                if rxcui in rows:
                    old = rows[rxcui]
                    if (old["name"], old["tty"]) != (name, tty):
                        raise ValueError(f"Conflicting normalized ingredient atoms for RxCUI {rxcui}")
                    continue
                rows[rxcui] = {
                    "id": f"RXNORM:{rxcui}", "rxcui": rxcui, "name": name, "tty": tty,
                    "release": RELEASE, "atom": atom, "source_line": line, "source_file": members[0],
                    "url": f"https://rxnav.nlm.nih.gov/REST/rxcui/{rxcui}/properties.json",
                }
    if not rows:
        raise ValueError("The RxNorm release did not contain active ingredient atoms")
    return list(rows.values())


def candidate_links(ingredients, drugs):
    """Require one name on each side after NFC, case and whitespace normalization."""
    by_ingredient = defaultdict(list)
    by_drug = defaultdict(list)
    for row in ingredients:
        by_ingredient[name_key(row["name"])].append(row)
    for row in drugs:
        if row["name"]:
            by_drug[name_key(row["name"])].append(row)
    return [
        {"ingredient": rows[0]["id"], "drug": by_drug[key][0]["id"]}
        for key, rows in sorted(by_ingredient.items())
        if len(rows) == 1 and len(by_drug.get(key, ())) == 1
    ]


def import_rxnorm(database, payload, apply):
    """Load from the pinned local archive. Requires a previously imported PrimeKG overlay."""
    checksum = verify_archive(CACHE)
    ingredients = ingredient_rows(CACHE)
    drugs = query(database, "MATCH (d:PrimeDrug) RETURN d.id AS id, d.name AS name ORDER BY id")
    if not drugs:
        raise ValueError("Import the PrimeKG medication overlay before the RxNorm crosswalk.")
    candidates = candidate_links(ingredients, drugs)
    if not candidates:
        raise ValueError("No unique exact ingredient name correspondences were found in PrimeKG")
    metadata = {
        "id": SOURCE_ID, "release": RELEASE, "url": URL, "sha256": checksum, "md5": NLM_MD5,
        "bytes": CACHE.stat().st_size, "license": "Public domain", "terms_url": TERMS_URL,
        "attribution": "U.S. National Library of Medicine, RxNorm Current Prescribable Content",
    }
    apply(database, payload, [metadata], """
        UNWIND $rows AS row
        MERGE (s:SourceRelease {id: row.id})
        SET s.release = row.release, s.url = row.url, s.sha256 = row.sha256, s.md5 = row.md5,
            s.bytes = row.bytes, s.license = row.license, s.terms_url = row.terms_url,
            s.attribution = row.attribution
    """)
    apply(database, payload, ingredients, """
        MATCH (s:SourceRelease {id: 'rxnorm.cpc'})
        UNWIND $rows AS row
        MERGE (i:RxNormIngredient {id: row.id})
        SET i.rxcui = row.rxcui, i.name = row.name, i.tty = row.tty, i.release = row.release,
            i.url = row.url, i.atom = row.atom, i.source_file = row.source_file, i.source_line = row.source_line
        MERGE (i)-[:DEFINED_IN]->(s)
    """)
    apply(database, payload, candidates, """
        UNWIND $rows AS row
        MATCH (i:RxNormIngredient {id: row.ingredient}), (d:PrimeDrug {id: row.drug})
        MERGE (i)-[r:RXNORM_CANDIDATE_FOR]->(d)
        SET r.method = 'Unique exact normalized ingredient name',
            r.source_line = i.source_line, r.release = i.release, r.source_id = 'rxnorm.cpc'
    """)
    observed = query(database, """
        MATCH (i:RxNormIngredient)-[:DEFINED_IN]->(:SourceRelease {id: 'rxnorm.cpc'})
        OPTIONAL MATCH (i)-[r:RXNORM_CANDIDATE_FOR]->(:PrimeDrug)
        RETURN count(DISTINCT i) AS ingredients, count(r) AS candidate_links
    """)[0]
    if observed != {"ingredients": len(ingredients), "candidate_links": len(candidates)}:
        raise ValueError(f"RxNorm overlay did not reconcile offline: {observed}")
    return {**metadata, **observed, "prime_drugs_without_candidate": len(drugs) - len(candidates)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true", help="Download and verify the pinned archive")
    args = parser.parse_args()
    checksum = fetch_release() if args.fetch else verify_archive(CACHE)
    print(f"{CACHE.name} SHA-256 {checksum}")
