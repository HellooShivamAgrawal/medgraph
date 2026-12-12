"""Build the patient pack-search fixture from the pinned public PMBI export."""

import argparse
import csv
import hashlib
import json
from collections import Counter
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
CURATED = ROOT / "data" / "curated"
CATALOG = CURATED / "packs" / "pmbi.csv"
OUTPUT = CURATED / "tool-packs.json"

# The aliases below are explicit in the PMBI descriptions. Other names are
# kept as printed, including the catalog's spelling of Amoxycillin.
FAMILIES = (
    ("Paracetamol", r"\b(?:paracetamol|acetaminophen)\b", ["Acetaminophen"]),
    ("Aspirin", r"\b(?:aspirin|acetylsalicylic acid)\b", ["Acetylsalicylic acid"]),
    ("Amoxycillin", r"\bamoxycillin\b", []),
    ("Azithromycin", r"\bazithromycin\b", []),
    ("Pantoprazole", r"\bpantoprazole\b", []),
    ("Atorvastatin", r"\batorvastatin\b", []),
    ("Lisinopril", r"\blisinopril\b", []),
    ("Vitamin D3", r"\b(?:vitamin d3|cholecalciferol)\b", ["Cholecalciferol"]),
    ("Insulin", r"\binsulin\b", []),
    ("Salbutamol", r"\bsalbutamol\b", []),
    ("Levosalbutamol", r"\blevosalbutamol\b", []),
    ("Omeprazole", r"\bomeprazole\b", []),
    ("Esomeprazole", r"\besomeprazole\b", []),
    ("Oral rehydration salts", r"\boral rehydration salts?\b", []),
    ("Metformin", r"\bmetformin\b", []),
    ("Ibuprofen", r"\bibuprofen\b", []),
    ("Cetirizine", r"\bcetirizine\b", []),
    ("Levocetirizine", r"\blevocetirizine\b", []),
    ("Clopidogrel", r"\bclopidogrel\b", []),
    ("Diclofenac", r"\bdiclofenac\b", []),
    ("Rosuvastatin", r"\brosuvastatin\b", []),
)


def load_catalog():
    sources = json.loads((CATALOG.parent / "sources.json").read_text(encoding="utf-8"))
    source = next(item for item in sources if item["id"] == "PMBI-catalog")
    checksum = hashlib.sha256(CATALOG.read_bytes()).hexdigest()
    if checksum != source["table_sha256"]:
        raise ValueError("PMBI CSV does not match the pinned source")
    catalog = {}
    with CATALOG.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        for row in reader:
            code = row["Drug Code"]
            if code in catalog:
                raise ValueError("Duplicate PMBI drug code " + code)
            catalog[code] = (row["Generic Name"].strip(), row["Unit Size"].strip(), reader.line_num)
    return catalog, source


def build_documents(catalog, source):
    documents = []
    by_code = {}
    for code, (name, pack, line) in catalog.items():
        family = next((entry for entry in FAMILIES if re.search(entry[1], name, re.I)), None)
        if not family:
            continue
        subject, _, aliases = family
        doc_id = f"P{len(documents) + 1:04d}"
        by_code[code] = doc_id
        documents.append({
            "id": doc_id, "subject": subject, "aliases": aliases, "record": name, "section": "PMBI pack",
            "text": f"Listed product: {name.rstrip('.')}. Pack size: {pack}.",
            "locator": f"PMBI drug code {code} · CSV line {line}", "url": source["url"],
        })
    return documents, by_code


def build_questions(catalog, by_code):
    questions = []

    def name(code):
        return catalog[code][0].casefold()

    def pack(code):
        return catalog[code][1].casefold()

    def add(question, category, answer, *equivalent_sets):
        questions.append({
            "id": f"P{len(questions) + 1:02d}", "question": question, "answer": answer,
            "evidence": [[by_code[code] for code in codes] for codes in equivalent_sets],
            "category": category,
        })

    def check(question, category, fact, *equivalent_sets):
        add(question, category, "yes" if fact else "no", *equivalent_sets)

    check("I know it as acetaminophen. Does the Jan Aushadhi list show it combined with ibuprofen in an oral suspension?",
          "Ingredient alias", all(term in name("1664") for term in ("paracetamol/acetaminophen", "ibuprofen", "oral suspension")), ("1664",))
    check("Does the plain 325 mg aspirin listing actually spell out acetylsalicylic acid?",
          "Ingredient alias", "acetylsalicylic acid (aspirin)" in name("769") and "325mg" in name("769"), ("769",))
    check("I'm looking at the plain 150 mg gastro-resistant aspirin. Does the catalog put ten tablets in the pack?",
          "Pack size", pack("5") == "10's", ("5",))
    check("I see the spelling amoxycillin on the list. Are there plain 250 mg and 500 mg capsule packs with ten in each?",
          "Strength comparison", all("amoxycillin capsules" in name(code) and strength in name(code) and pack(code) == "10's"
                                     for code, strength in (("44", "250mg"), ("45", "500mg"))), ("44", "45"))
    check("Are the plain 500 mg amoxycillin and the 500 mg amoxycillin with 125 mg clavulanate both listed as capsules?",
          "Form comparison", all("capsules" in name(code) for code in ("45", "39")), ("45", "39"))
    check("For the plain azithromycin tablets on the list, does a pack of the 500 mg strength have fewer tablets than the 250 mg pack?",
          "Pack comparison", int(pack("72").split("'")[0]) < int(pack("18").split("'")[0]), ("18", "72"))
    check("Are the plain 40 mg pantoprazole tablet and the plain 40 mg pantoprazole vial both listed as tablets?",
          "Form comparison", all("tablets" in name(code) for code in ("212", "213")), ("212", "213"))
    check("Can I find both plain 10 mg and plain 20 mg atorvastatin tablets in ten-tablet packs on the list?",
          "Strength comparison", all("atorvastatin tablets" in name(code) and strength in name(code) and pack(code) == "10's"
                                     for code, strength in (("266", "10mg"), ("267", "20mg"))), ("266", "267"))
    check("Do the plain 5 mg and 10 mg lisinopril tablets have the same number in a pack?",
          "Pack comparison", pack("286") == pack("1149"), ("286", "1149"))
    check("I call these vitamin D3 drops. Are the 400 and 800 IU-per-mL cholecalciferol listings both 15 mL packs?",
          "Ingredient alias and strength", all("cholecalciferol (vitamin d3) drops" in name(code)
                                              and strength in name(code) and pack(code) == "15 ml"
                                              for code, strength in (("834", "400 iu per ml"), ("833", "800 iu per ml"))), ("834", "833"))
    total_units = int(re.search(r"(\d+) iu per ml", name("363"))[1]) * int(re.search(r"(\d+) ml", pack("363"))[1])
    check("The listed insulin glargine cartridge is 3 mL. Does that whole cartridge contain 100 IU?",
          "Strength unit", total_units == 100, ("363",))
    check("Does the list show salbutamol on its own as both an inhalation product and a syrup?",
          "Form comparison", "salbutamol inhalation" in name("255") and "salbutamol syrup" in name("259"), ("255", "259"))
    check("For the two omeprazole 20 mg and domperidone capsule listings, do the ten- and fifteen-capsule packs have the same domperidone strength?",
          "Combination strength", re.search(r"domperidone (?:sustained release )?(\d+)mg", name("206"))[1]
          == re.search(r"domperidone (?:sustained release )?(\d+)mg", name("1733"))[1], ("206", "1733"))
    listed_form = re.search(r"\((liquid form|powder)\)", name("2243"))[1]
    check("Does the oral rehydration salt in the 200 mL tetra pack come as a powder to mix with water?",
          "Form comparison", listed_form == "powder", ("2243",))

    add("My note just says 'azithromycin tablets' with no strength. Is the pack I meant the one with six tablets?",
        "Ambiguous pack", "unknown", ("18", "72"))
    add("My reminder only says 'metformin 500 mg tablets'. Is the pack I meant the prolonged-release one?",
        "Ambiguous release", "unknown", ("145", "372"))
    add("Is the listed 15-tablet pack of paracetamol 650 mg on the shelf at my local Jan Aushadhi today?",
        "Unrecorded availability", "unknown")
    add("Is the plain 100 microgram salbutamol inhalation entry the Ventolin brand?",
        "Unrecorded brand", "unknown")
    add("Does the plain 40 mg pantoprazole gastro-resistant tablet have a score line?",
        "Unrecorded tablet detail", "unknown")
    add("My shopping note only says 'oral rehydration salts sachet'. Is that the orange-flavour pack?",
        "Ambiguous product", "unknown", ("312", "2449"))
    return questions


def build_fixture():
    catalog, source = load_catalog()
    documents, by_code = build_documents(catalog, source)
    questions = build_questions(catalog, by_code)
    if not 120 <= len(documents) <= 500 or any(len(doc["text"]) > 480 for doc in documents):
        raise ValueError("PMBI document coverage or length falls outside the fixture limits")
    if Counter(q["answer"] for q in questions) != {"yes": 7, "no": 7, "unknown": 6}:
        raise ValueError("PMBI answer distribution differs from the reviewed keys")
    if len({q["question"] for q in questions}) != 20:
        raise ValueError("Expected 20 distinct patient questions")
    return {"docs": documents, "questions": questions}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=OUTPUT)
    parser.add_argument("--check", action="store_true", help="Verify the checked-in fixture against the source")
    args = parser.parse_args()
    fixture = build_fixture()
    rendered = json.dumps(fixture, ensure_ascii=False, indent=2) + "\n"
    if args.check:
        if args.out.read_text(encoding="utf-8") != rendered:
            raise ValueError("PMBI fixture differs from the audited source and questions")
    else:
        args.out.write_text(rendered, encoding="utf-8")
    sizes = len(fixture["docs"]), len(fixture["questions"])
    print(f"Verified {sizes[0]} public PMBI pack documents and {sizes[1]} patient questions.")


if __name__ == "__main__":
    main()
