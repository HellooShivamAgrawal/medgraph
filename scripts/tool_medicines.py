"""Build the archived FDA label questions and the shared passage corpus."""

from collections import Counter, defaultdict
from hashlib import sha256
from itertools import product as combinations
import json
from pathlib import Path
import random
import re


ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data/raw/openfda"
LIMIT = 480
SEED = 20261212

# Product identity anchors used only to build the evidence and answer key.
PRODUCTS = {
    "amneal": ("9f1c8971-c6dc-4708-848b-5cee50b6c32a", "Amneal oral isotretinoin capsules", ()),
    "zenatane": ("486d4a4b-0de5-431a-bef7-dae6b0e4fa20", "BluePoint oral Zenatane capsules", ()),
    "healthfirst": ("dc42ab17-cd30-4d1a-e053-2995a90a86ea", "HealthFirst intravenous acetaminophen", ("Paracetamol", "APAP")),
    "bimart": ("7f267421-bd57-49c3-b015-55e1c24e40bc", "Bi-Mart oral acetaminophen tablets", ("Paracetamol", "APAP")),
    "metformin": ("7e41818c-60e9-4bcf-9586-7bb8d33d5e89", "Mylan oral metformin extended-release tablets", ()),
    "amoxicillin": ("81fe142e-a163-4632-93fb-7cd8d80c50bd", "RemedyRepack oral amoxicillin", ("Amoxycillin",)),
    "lisinopril": ("3451292b-7867-4dc2-afaa-da66b4016017", "RemedyRepack oral lisinopril tablets", ()),
    "norliqva": ("c1730a51-4383-4c61-a9a1-7e1326bd0abe", "CMP Pharma oral Norliqva", ()),
    "simvastatin": ("871251c0-36a1-4a32-9eab-ff6c1e925ca9", "Accord oral simvastatin tablets", ()),
    "ozempic": ("42bdd912-2393-44c4-b7e0-47672ca28991", "A-S Medication Solutions subcutaneous Ozempic", ()),
    "mounjaro": ("f4edc99a-ecdb-4a68-bcb4-69fbba2190e8", "A-S Medication Solutions subcutaneous Mounjaro", ()),
    "warfarin": ("ac117f50-8e67-4203-8d97-e53dd0687c20", "Preferred Pharmaceuticals oral warfarin sodium tablets", ()),
    "nitrofurantoin": ("d88348a0-6ab4-4490-9325-1f14a541b0a5", "PD-Rx oral nitrofurantoin monohydrate/macrocrystals capsules", ()),
    "ibuprofen": ("408c977c-2cf7-4175-877d-d221ed49248a", "A-S Medication Solutions oral ibuprofen tablets", ()),
}


def case(question, answer, category, *required, alternate=()):
    evidence = [required] if required else []
    if alternate:
        evidence.append(alternate)
    return question, answer, category, evidence


# Questions concern the indexed label, including what it leaves unresolved.
# A negative answer has affirmative evidence of the exclusion or contrary claim.
CASES = [
    case("Does the archived Zenatane label say to take the capsule with a meal?", "yes", "directions",
         ("zenatane", "dosage_and_administration", "Zenatane should be administered with a meal")),
    case("Does Amneal require a meal each time someone takes its oral isotretinoin capsules?", "no", "directions",
         ("amneal", "dosage_and_administration", "given in two divided doses with or without meals")),
    case("Do the Amneal isotretinoin and BluePoint Zenatane capsule labels give the same instructions about meals?", "no", "product comparison",
         ("amneal", "dosage_and_administration", "given in two divided doses with or without meals"),
         ("zenatane", "dosage_and_administration", "Zenatane should be administered with a meal")),
    case("Does the BluePoint Zenatane label bar use during pregnancy?", "yes", "pregnancy",
         ("zenatane", "boxed_warning", "Zenatane TM must not be used by patients who are or may become pregnant")),
    case("Does Amneal's isotretinoin label recommend taking a tetracycline at the same time?", "no", "interaction",
         ("amneal", "drug_interactions", "Avoid concomitant use of isotretinoin with tetracyclines because")),
    case("According to the Amneal capsule label, is isotretinoin safe and effective for nodular acne in an 11-year-old?", "unknown", "pediatric uncertainty",
         ("amneal", "pediatric_use", "less than 12 years of age have not been established")),
    case("Can the archived Bi-Mart oral paracetamol label be read as allowing a second medicine that also contains APAP?", "no", "duplicate ingredient",
         ("bimart", "do_not_use", "Do not use with any other drug containing acetaminophen")),
    case("Is fever reduction listed as a use of the HealthFirst paracetamol injection?", "yes", "indication",
         ("healthfirst", "indications_and_usage", "the reduction of fever in adult and pediatric patients")),
    case("Does HealthFirst's acetaminophen injection list severe active liver disease as a contraindication?", "yes", "contraindication",
         ("healthfirst", "contraindications", "in patients with severe hepatic impairment or severe active liver disease")),
    case("Does Bi-Mart's acetaminophen Drug Facts label warn that blistering can be a sign of a severe skin reaction?", "yes", "adverse reaction",
         ("bimart", "warnings", "Acetaminophen may cause severe skin reactions")),
    case("Can a short course of acetaminophen change INR in people taking oral anticoagulants, according to the evidence cited in the HealthFirst injection label?", "unknown", "interaction uncertainty",
         ("healthfirst", "drug_interactions", "evaluating the short-term use of acetaminophen in patients on oral anticoagulants")),
    case("My bottle from outside the US only says paracetamol. Is it the same formulation as Bi-Mart's tablet?", "unknown", "unidentified product"),
    case("Does Mylan's metformin ER label list an eGFR below 30 as a contraindication?", "yes", "renal scope",
         ("metformin", "contraindications", "Severe renal impairment (eGFR below 30")),
    case("Does the Mylan extended-release metformin label recommend starting it when eGFR is 35?", "no", "renal scope",
         ("metformin", "warnings_and_cautions", "is not recommended in patients with eGFR between 30 to 45")),
    case("When Mylan metformin ER is combined with a carbonic anhydrase inhibitor, does the label flag a higher risk of lactic acidosis?", "yes", "interaction",
         ("metformin", "drug_interactions", "may increase the risk for lactic acidosis. Intervention:")),
    case("According to the Mylan extended-release label, is this metformin formulation effective in children?", "unknown", "pediatric uncertainty",
         ("metformin", "pediatric_use", "extended-release tablets in pediatric patients have not been established")),
    case("Does RemedyRepack's amoxycillin label recommend pairing it with probenecid?", "no", "interaction",
         ("amoxicillin", "drug_interactions", "Co-administration with probenicid is not recommended")),
    case("Does the pediatric section of RemedyRepack amoxicillin say that safety and effectiveness are established for treating H. pylori in children?", "no", "pediatric labeling",
         ("amoxicillin", "pediatric_use", "H.Pylori infection have not been established in pediatric patients")),
    case("For adults with H. pylori infection and duodenal ulcer disease, does RemedyRepack's amoxicillin label list triple therapy with clarithromycin and lansoprazole?", "yes", "indication",
         ("amoxicillin", "indications_and_usage", "Adult Patients Only Helicobacter pylori Infection and Duodenal Ulcer Disease")),
    case("Does the RemedyRepack amoxicillin label include prior serious hypersensitivity to a cephalosporin in its contraindication?", "yes", "contraindication",
         ("amoxicillin", "contraindications", "serious hypersensitivity reaction (e.g., anaphylaxis or Stevens-Johnson syndrome) to amoxicillin or to other β-lactam antibacterial drugs (e.g., penicillins and cephalosporins)")),
    case("Does the boxed warning for RemedyRepack lisinopril say to continue it if pregnancy is detected?", "no", "pregnancy",
         ("lisinopril", "boxed_warning", "When pregnancy is detected, discontinue lisinopril as soon as possible")),
    case("Does RemedyRepack's lisinopril label permit a switch within 36 hours of sacubitril/valsartan?", "no", "interaction",
         ("lisinopril", "contraindications", "Do not administer Lisinopril tablet USP within 36 hours")),
    case("Does the RemedyRepack oral lisinopril label flag increased risk of kidney impairment when NSAIDs are used with it?", "yes", "interaction",
         ("lisinopril", "drug_interactions", "NSAIDS: Increased risk of renal impairment")),
    case("Based on the Norliqva pediatric label, will it lower blood pressure in a five-year-old?", "unknown", "pediatric uncertainty",
         ("norliqva", "pediatric_use", "patients less than 6 years of age is not known")),
    case("Does the Norliqva label list vasospastic angina among its uses?", "yes", "indication",
         ("norliqva", "indications_and_usage", "Vasospastic Angina (Prinzmetal's or Variant Angina)")),
    case("Will a CYP3A inducer cut amlodipine exposure in half, based on the archived Norliqva interaction data?", "unknown", "interaction uncertainty",
         ("norliqva", "drug_interactions", "No information is available on the quantitative effects of CYP3A inducers")),
    case("Does Accord's simvastatin tablet label allow it to be taken together with gemfibrozil?", "no", "interaction",
         ("simvastatin", "contraindications", "Concomitant use of cyclosporine, danazol or gemfibrozil")),
    case("Does the Accord simvastatin label include reducing LDL cholesterol alongside diet in children aged 10 or older with heterozygous familial hypercholesterolemia?", "yes", "pediatric labeling",
         ("simvastatin", "pediatric_use", "pediatric patients 10 years of age and older with HeFH"),
         alternate=(("simvastatin", "indications_and_usage", "pediatric patients aged 10 years and older with heterozygous familial hypercholesterolemia"),)),
    case("Does the archived Ozempic injection label list reducing the risk of kidney disease progression in adults who have both type 2 diabetes and CKD?", "yes", "indication",
         ("ozempic", "indications_and_usage", "to reduce the risk of sustained eGFR decline, end-stage kidney disease, and cardiovascular death in adults with type 2 diabetes mellitus and chronic kidney disease")),
    case("Based on the evidence in the Ozempic boxed warning, does semaglutide cause thyroid C-cell tumors in humans?", "unknown", "human risk uncertainty",
         ("ozempic", "boxed_warning", "It is unknown whether OZEMPIC causes thyroid C-cell tumors")),
    case("Does the archived Ozempic label allow use with a family history of medullary thyroid carcinoma?", "no", "contraindication",
         ("ozempic", "boxed_warning", "OZEMPIC is contraindicated in patients with a personal or family history of MTC")),
    case("Does the archived Mounjaro injection label include a 10-year-old with type 2 diabetes in the age group for glycemic control?", "yes", "pediatric labeling",
         ("mounjaro", "indications_and_usage", "pediatric patients 10 years of age and older with type 2 diabetes mellitus")),
    case("Does the Mounjaro label flag a temporary backup or non-oral option for people using the contraceptive pill after a dose increase?", "yes", "interaction",
         ("mounjaro", "drug_interactions", "for 4 weeks after each dose escalation with MOUNJARO")),
    case("Do the archived Ozempic and Mounjaro labels agree about whether pediatric effectiveness is established for a 10-year-old with type 2 diabetes?", "no", "product comparison",
         ("ozempic", "pediatric_use", "Safety and efficacy of OZEMPIC have not been established in pediatric patients"),
         ("mounjaro", "pediatric_use", "pediatric patients 10 years of age and older with type 2 diabetes mellitus have been established")),
    case("According to the Preferred Pharmaceuticals label, does warfarin directly break down a clot that has already formed?", "no", "indication limit",
         ("warfarin", "indications_and_usage", "no direct effect on an established thrombus")),
    case("Does the Preferred Pharmaceuticals warfarin boxed warning call for regular INR monitoring in all patients receiving it?", "yes", "monitoring",
         ("warfarin", "boxed_warning", "Perform regular monitoring of INR in all treated patients")),
    case("Does the Preferred Pharmaceuticals warfarin label spell out a pregnancy exception for patients with mechanical heart valves at high thromboembolic risk?", "yes", "pregnancy exception",
         ("warfarin", "contraindications", "except in pregnant women with mechanical heart valves, who are at high risk of thromboembolism")),
    case("Does the PD-Rx nitrofurantoin monohydrate/macrocrystals capsule label indicate it for pyelonephritis?", "no", "indication limit",
         ("nitrofurantoin", "indications_and_usage", "Nitrofurantoin is not indicated for the treatment of pyelonephritis")),
    case("Does the PD-Rx nitrofurantoin label say antacids with magnesium trisilicate increase its absorption?", "no", "interaction",
         ("nitrofurantoin", "drug_interactions", "reduce both the rate and extent of absorption")),
    case("Would the A-S Medication Solutions ibuprofen tablet label permit use in the setting of coronary artery bypass graft surgery?", "no", "contraindication",
         ("ibuprofen", "boxed_warning", "Ibuprofen tablets are contraindicated in the setting of coronary artery bypass graft"),
         alternate=(("ibuprofen", "contraindications", "In the setting of coronary artery bypass graft"),)),
]


def load_json(path, checksum=None):
    data = path.read_bytes()
    if checksum and sha256(data).hexdigest() != checksum:
        raise ValueError(f"Label input does not match the audited snapshot: {path.name}")
    return json.loads(data)


def load_products():
    release = load_json(ROOT / "data/curated/label-release.json")
    labels = load_json(RAW / "selected-labels.json", release["index_sha256"])
    sections = load_json(RAW / "selected-label-sections.json", release["sections_sha256"])
    variants = load_json(ROOT / "data/derived/label-variants.json", "6dfeef20b8364e9fd6e3f900c04a6f0f5f5a5275c5f7e2e593328d86105de7f6")
    rows = {row["id"]: row for row in [*labels, *variants]}
    wanted = {fields[0] for fields in PRODUCTS.values()}
    text = defaultdict(dict)
    for row in sections:
        if row["id"] in wanted:
            label = rows[row["id"]]
            for key in ("id", "version", "date", "part", "record", "rx"):
                if row[key] != label[key]:
                    raise ValueError(f"Label section identity differs for {row['id']} {key}")
            text[row["id"]][row["field"]] = row["values"]
    for row in variants:
        text[row["id"]] = {section["field"]: section["values"] for section in row["sections"]}
    return release["export_date"], {key: (rows[id_], text[id_]) for key, (id_, _, _) in PRODUCTS.items()}


def window(text, start, end):
    # Keep the entire anchor and some neighboring context, with exact source offsets.
    before = max(0, start - 155)
    if before:
        boundary = re.search(r"\s", text[before:start])
        if boundary:
            before += boundary.end()
    after = min(len(text), before + LIMIT)
    if after < end:
        raise ValueError("Label anchor exceeds its passage window")
    if after < len(text):
        boundary = text.rfind(" ", end, after)
        if boundary > end:
            after = boundary
    return before, after


def anchor_span(texts, ref):
    product, field, anchor = ref
    for index, text in enumerate(texts[product][1].get(field, [])):
        match = re.search(re.escape(anchor), text, flags=re.IGNORECASE)
        if match:
            return product, field, index, *window(text, *match.span())
    raise ValueError(f"Archived label evidence not found: {ref!r}")


def seed_passages(texts):
    fields = (
        "indications_and_usage", "contraindications", "boxed_warning", "dosage_and_administration",
        "drug_interactions", "warnings", "warnings_and_cautions", "pediatric_use", "pregnancy",
        "active_ingredient", "do_not_use", "adverse_reactions", "mechanism_of_action",
    )
    for product, (_, sections) in texts.items():
        for field in fields:
            for index, value in enumerate(sections.get(field, [])[:2]):
                # Sample the section head and a later passage for longer sections.
                # Source passages stay independent of the question and answer text.
                positions = [0, min(len(value) // 2, 1200)] if len(value) > 700 else [0]
                for position in positions:
                    start, end = window(value, position, min(len(value), position + 10))
                    if value[start:end].strip():
                        yield product, field, index, start, end


def document(doc_id, span, texts, release):
    product, field, index, start, end = span
    label, sections = texts[product]
    id_, record, extra_aliases = PRODUCTS[product]
    subject = label["generic"].capitalize()
    aliases = list(dict.fromkeys([label["brand_name"], *extra_aliases]))
    aliases = [alias for alias in aliases if alias.casefold() != subject.casefold()]
    return {
        "id": doc_id, "subject": subject, "aliases": aliases, "record": record,
        "section": field.replace("_", " ").capitalize(), "text": sections[field][index][start:end],
        "locator": (f"OpenFDA {release} · {label['part']} record {label['record']} · "
                    f"{id_} v{label['version']} · {field}[{index}] chars {start}:{end}"),
        "url": f"https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid={id_}",
    }


def evidence_sets(sources, keys, passages, ids):
    # The archive sometimes repeats a sentence within a section. Give credit
    # to any boxed passage of that same product and section with the literal
    # evidence anchor. Each listed combination still has to cover every premise.
    accepted = []
    for references, canonical in zip(sources, keys):
        choices = []
        for (product, field, phrase), span in zip(references, canonical):
            alternatives = [ids[span]]
            alternatives.extend(doc_id for doc_id, text in passages[product, field]
                                if doc_id != ids[span] and phrase.casefold() in text)
            choices.append(alternatives)
        accepted.extend(tuple(dict.fromkeys(group)) for group in combinations(*choices))
    return [list(group) for group in dict.fromkeys(accepted)]


def generate():
    release, texts = load_products()
    keys = [[tuple(anchor_span(texts, reference) for reference in evidence) for evidence in sources]
            for _, _, _, sources in CASES]
    spans = sorted(set(seed_passages(texts)).union(span for groups in keys for group in groups for span in group))
    random.Random(SEED).shuffle(spans)
    ids = {span: f"M{index:04d}" for index, span in enumerate(spans, 1)}
    docs = [document(ids[span], span, texts, release) for span in spans]
    passages = defaultdict(list)
    for span, doc in zip(spans, docs):
        passages[span[0], span[1]].append((doc["id"], doc["text"].casefold()))

    questions = []
    for number, ((question, answer, category, sources), evidence) in enumerate(zip(CASES, keys), 1):
        questions.append({"id": f"M{number:02d}", "question": question, "answer": answer, "category": category,
                          "evidence": evidence_sets(sources, evidence, passages, ids)})
    assert len(questions) == len({row["question"] for row in questions}) == 40
    assert 150 <= len(docs) <= 500 and all(0 < len(doc["text"]) <= LIMIT for doc in docs)
    assert all(row["evidence"] or row["answer"] == "unknown" for row in questions)
    assert all(row["answer"] in {"yes", "no", "unknown"} for row in questions)
    output = ROOT / "data/curated/tool-medicines.json"
    output.write_text(json.dumps({"docs": docs, "questions": questions}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{len(docs)} source passages and {len(questions)} questions: {dict(Counter(row['answer'] for row in questions))}")


if __name__ == "__main__":
    generate()
