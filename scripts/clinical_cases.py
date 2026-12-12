"""Author and audit fictional chart-review questions against the frozen tool corpus."""

import argparse
from collections import Counter
from hashlib import sha256
from itertools import product
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "data/derived/clinical-cases.json"
CURATED = ROOT / "data/curated"
KINDS = ("medicines", "phenotypes", "packs")

# Each natural-language case below preserves the scoped proposition of its
# corresponding archive key. The fictional chart context supplies the intent.
MEDICATION = {
    "M01": "A caller confirms the bottle is Zenatane and says their dosing handout left out when to take it relative to meals. Does the archived capsule label call for taking it with a meal?",
    "M02": "A shift worker has Amneal isotretinoin capsules and rarely eats at the same time each day. The clinician is checking whether the archived directions require a meal with every dose. Do they?",
    "M03": "The dermatology clinic is updating a patient's oral isotretinoin handout after the dispensed product changed from Amneal capsules to BluePoint Zenatane. Based on both archived labels, can the meal instructions be copied across as equivalent?",
    "M04": "A patient with a new positive pregnancy test brings a bottle of Zenatane to medication reconciliation. Does the archived product warning explicitly bar use during pregnancy?",
    "M05": "A prescriber sees doxycycline is still active in the medication list before signing Amneal isotretinoin capsules. Does the archived isotretinoin label support using it concurrently with a tetracycline?",
    "M06": "A dermatology referral asks about an 11-year-old with severe nodular acne. Can the team determine from the archived Amneal isotretinoin capsule label whether treatment is safe and effective at that age?",
    "M07": "During a home medication review, someone has Bi-Mart pain reliever in one bottle and a cold product marked APAP in another. Does the archived Bi-Mart oral acetaminophen label allow combining it with another acetaminophen-containing drug?",
    "M08": "An inpatient's oral medicines are on hold and the chart lists fever as the reason for a HealthFirst intravenous paracetamol order. Is fever reduction an indication in the archived injection label?",
    "M09": "An admission medication check finds a proposed HealthFirst IV acetaminophen order and a chart diagnosis of severe active liver disease. Does that exact label list the liver condition as a contraindication?",
    "M10": "A patient mentions blisters after taking Bi-Mart acetaminophen. While reviewing the report, the nurse wants to know if blistering is named in that Drug Facts label as a possible sign of a severe skin reaction. Is it?",
    "M11": "An inpatient stabilized on warfarin is being considered for a brief course of HealthFirst IV acetaminophen. Can short-term study data in the injection label establish whether this will change their INR?",
    "M12": "A family brings tablets from abroad in a bottle marked only “paracetamol”, without a manufacturer, formulation or strength. Can the archived Bi-Mart label establish that these are the same formulation as its tablets?",
    "M13": "A refill review shows a recent eGFR of 26 mL/min/1.73 m² in a patient whose bottle is Mylan metformin ER. Is an eGFR below 30 a contraindication in the archived label for that formulation?",
    "M14": "A new order would start Mylan metformin extended-release in someone whose eGFR is 35 mL/min/1.73 m². Does the archived label recommend initiation at that level?",
    "M15": "A patient taking Mylan metformin ER has topiramate on a recently updated medication list. Does the archived metformin label flag a higher risk of lactic acidosis with a carbonic anhydrase inhibitor such as topiramate?",
    "M16": "A pediatric clinic receives a refill request for the Mylan extended-release metformin tablets on a 13-year-old's medication list. Can the archived label establish whether the formulation is effective in children?",
    "M17": "A patient kept taking probenecid when a new RemedyRepack amoxicillin prescription appeared in the chart. In a pharmacist's review, does the archived amoxicillin label recommend giving these together?",
    "M18": "A child with confirmed H. pylori is referred after a clinician noticed that the RemedyRepack amoxicillin label discusses several pediatric infections. Does its pediatric section say that safety and effectiveness are established for treating H. pylori in children?",
    "M19": "An adult has confirmed H. pylori and a documented duodenal ulcer. The chart review is checking the provenance of an older order for amoxicillin, clarithromycin and lansoprazole. Is that triple regimen listed for the adult scenario in the archived RemedyRepack amoxicillin label?",
    "M20": "An allergy entry documents anaphylaxis to a cephalosporin. Before dispensing RemedyRepack amoxicillin, the pharmacist checks whether that serious reaction falls under the archived label's contraindications. Does it?",
    "M21": "A prenatal intake confirms pregnancy in a patient still listed as taking RemedyRepack lisinopril. Does its archived boxed warning instruct the care team to continue lisinopril after pregnancy is detected?",
    "M22": "A transition-of-care note shows the last sacubitril/valsartan dose was 24 hours before planned RemedyRepack lisinopril. Is that interval allowed under the archived lisinopril label?",
    "M23": "A patient on RemedyRepack lisinopril reports taking an over-the-counter NSAID most days. Does the archived lisinopril interaction section flag increased risk of kidney impairment with that combination?",
    "M24": "A parent asks whether Norliqva will lower blood pressure in their five-year-old. Can that effect at age five be determined from the pediatric evidence in the archived Norliqva label?",
    "M25": "A referral lists vasospastic angina and a current bottle of Norliqva. Is this diagnosis among the uses named in the archived Norliqva label?",
    "M26": "A clinician is checking two medicines on a chart and finds that one is a CYP3A inducer while the patient takes Norliqva. Does the archived interaction evidence establish that amlodipine exposure will fall by half?",
    "M27": "A medication list for a patient transferring practices has both Accord simvastatin and gemfibrozil active. Does the archived simvastatin tablet label allow taking both together?",
    "M28": "A lipid clinic is reviewing whether an 11-year-old with heterozygous familial hypercholesterolemia fits the age and condition in the Accord simvastatin label. Does the archived label cover adding the tablets to diet to lower LDL cholesterol in this group?",
    "M29": "An adult with type 2 diabetes and chronic kidney disease asks why an Ozempic discussion mentions the kidneys. Does the archived injection label list reducing the risk of kidney disease progression for adults with both conditions?",
    "M30": "A patient reads that thyroid C-cell tumors were seen in animals and asks whether the archived Ozempic warning establishes that semaglutide causes those tumors in humans. Can human causation be determined from that warning?",
    "M31": "A potential Ozempic recipient reports that a first-degree relative had medullary thyroid carcinoma. Does the archived injection label permit use with that family history?",
    "M32": "A pediatric diabetes team is checking an insurance form for a 10-year-old with type 2 diabetes. Is age ten within the glycemic-control population on the archived Mounjaro injection label?",
    "M33": "At follow-up after a Mounjaro dose increase, the medication list shows oral hormonal contraception. Does the archived Mounjaro label flag the need for a temporary barrier or non-oral alternative after each dose escalation?",
    "M34": "A dispensing callback proposes switching a 10-year-old with type 2 diabetes from Mounjaro to Ozempic. Do the two archived injection labels agree on whether pediatric effectiveness is established at this age?",
    "M35": "A discharge summary says warfarin was prescribed for a documented clot, and a family member reads this as meaning the tablets dissolve the existing clot. Does the archived Preferred Pharmaceuticals label support a direct clot-dissolving effect?",
    "M36": "A newly transferred patient takes Preferred Pharmaceuticals warfarin and has no INR follow-up listed. Does that archived boxed warning call for regular INR monitoring in all treated patients?",
    "M37": "A high-risk obstetric consult reviews warfarin in a pregnant patient with a mechanical heart valve and high thromboembolic risk. Does the archived Preferred Pharmaceuticals label explicitly describe this situation as an exception to the pregnancy contraindication?",
    "M38": "The chart diagnosis changed from lower urinary tract infection to pyelonephritis after PD-Rx nitrofurantoin monohydrate/macrocrystals was ordered. Does the archived capsule label include pyelonephritis as an indication?",
    "M39": "A patient taking PD-Rx nitrofurantoin monohydrate/macrocrystals mentions taking a magnesium trisilicate antacid at the same time. Does the archived label say the antacid increases nitrofurantoin absorption?",
    "M40": "A surgical medication reconciliation flags an A-S Medication Solutions ibuprofen order around coronary artery bypass graft surgery. Does the archived tablet label permit use in that setting?",
}

PHENOTYPE = {
    "H01": "A genetics fellow reviews a child with Legius syndrome and café-au-lait spots. Can the fellow cite a positive HPOA entry for the spots for this diagnosis?",
    "H02": "An abstraction from a tertiary referral added optic nerve glioma to the expected findings for Legius syndrome. Do the linked HPOA entries support a positive tag for that specific finding?",
    "H03": "A registry reviewer wants to collapse neurofibroma under a single status for Legius syndrome. Across the linked HPOA records, is neurofibroma positively annotated for Legius syndrome?",
    "H04": "A report just says glioma, with no tumor site specified, for a child already diagnosed with Legius syndrome. Can the archive supply a positive HPOA entry for the exact finding glioma for this diagnosis?",
    "H05": "A hepatology case has neutral lipid storage myopathy and hepatic steatosis on imaging. Is hepatic steatosis positively annotated for this condition in the linked HPOA archive?",
    "H06": "A reviewer is checking whether an obesity entry copied from a problem list is an established archive feature of neutral lipid storage myopathy. Does HPOA positively annotate obesity for it?",
    "H07": "A patient with neutral lipid storage myopathy is referred to dermatology for ichthyosis. Across the condition's linked HPOA records, is ichthyosis a positive annotation?",
    "H08": "The dermatology referral specifies congenital nonbullous ichthyosiform erythroderma. Can a reviewer find this exact finding positively annotated for neutral lipid storage myopathy in its linked HPOA entries?",
    "H09": "During chart coding for acrokeratosis verruciformis, a reviewer wants to attach the phenotype term acrokeratosis. Is it explicitly positive in HPOA for this diagnosis?",
    "H10": "A pathology note for acrokeratosis verruciformis names parakeratosis. Does the linked HPOA archive support treating parakeratosis as positively recorded for this diagnosis?",
    "H11": "A pathology report mentions acantholysis in a patient with acrokeratosis verruciformis. Is there a positive annotation for it across the linked HPOA records for the condition?",
    "H12": "A chart reviewer sees palmoplantar blistering and acrokeratosis verruciformis on the same chart. Is there a positive HPOA entry for that exact blistering finding under this diagnosis?",
    "H13": "A physical therapist describes a steppage gait in a patient followed for tibial muscular dystrophy. Does the linked HPOA archive record that gait finding positively for this condition?",
    "H14": "A transfer summary for tibial muscular dystrophy has respiratory failure copied into a list of expected syndrome features. Does the linked HPOA archive positively annotate respiratory failure for this diagnosis?",
    "H15": "An adult with tibial muscular dystrophy has a separate cardiology referral. Before summarizing the archive, can the reviewer mark cardiomyopathy as a positive HPOA annotation across the linked records?",
    "H16": "A neuromuscular consult describes intrinsic hand muscle atrophy in a patient with tibial muscular dystrophy. Can the exact hand finding be cited as positively recorded on one of this diagnosis's linked HPOA records?",
    "H17": "A pediatric genetics visit for RAPADILINO syndrome documents recurrent diarrhea. Does the condition's linked HPOA archive include diarrhea as a positive finding?",
    "H18": "A template for RAPADILINO syndrome prepopulates intellectual disability. Is that feature positively annotated in the diagnosis's HPOA entries?",
    "H19": "Skin findings are under review for a child with RAPADILINO syndrome. Does the linked HPOA archive positively annotate poikiloderma for the syndrome?",
    "H20": "On exam a specialist documents absent eyelashes in a patient with RAPADILINO syndrome. Is this exact observation positively annotated for that syndrome in HPOA?",
    "H25": "The case conference slide for Bazex-Dupre-Christol syndrome lists edema and milia as evidence from one Orphanet entry. Can the linked archive supply two positive annotations on the same Orphanet record for that pair?",
    "H26": "A second draft of the Bazex-Dupre-Christol case slide lists edema and anemia. Can both findings be cited positively from one linked Orphanet HPOA record?",
    "H27": "An intake summary for syndromic X-linked intellectual disability 5 groups strabismus and myopathy under one Orphanet citation. Is there a linked Orphanet HPOA record that positively documents both?",
    "H28": "The case presenter checks a revised combination of long face and myopathy for syndromic X-linked intellectual disability 5. Can both positive findings be traced to one linked Orphanet record?",
    "H29": "A registrar is validating a cohort rule for Fontaine progeroid syndrome. Would one linked Orphanet HPOA record supply both positive annotations for epicanthus and nystagmus?",
    "H30": "A trainee checks whether the combination of epicanthus and strabismus can be sourced together when discussing Fontaine progeroid syndrome. Does one linked Orphanet record positively annotate both?",
    "H37": "A genetics conference slide cites Orphanet for neurofibroma in Legius syndrome. Looking only at the linked Orphanet record, does its HPOA annotation mark neurofibroma as present?",
    "H38": "A neuromuscular author needs an OMIM-specific citation for cardiomyopathy in tibial muscular dystrophy. Does the linked OMIM record have a positive HPOA annotation for it?",
    "H39": "An endocrine note points the reader specifically to Orphanet for hypothyroidism due to TSH receptor mutations. Does that linked Orphanet HPOA record positively annotate goiter?",
    "H40": "A pathology review needs the OMIM side of the acrokeratosis verruciformis annotation. Does the linked OMIM record carry a positive acantholysis finding in HPOA?",
}

DISPENSING = {
    "P01": "A caregiver reading a discharge note uses the name acetaminophen. The dispensary needs to know whether the Jan Aushadhi catalog has an oral suspension listing acetaminophen with ibuprofen. Is there such an entry?",
    "P02": "A medication list uses the name acetylsalicylic acid, while the pharmacy shelf card says aspirin 325 mg. Does the plain 325 mg listing in the Jan Aushadhi catalog spell out acetylsalicylic acid?",
    "P03": "A pharmacy assistant is counting packages after a refill order for plain gastro-resistant aspirin 150 mg. Does the archived Jan Aushadhi catalog specify ten tablets in each pack?",
    "P04": "A procurement sheet lists plain amoxicillin 250 mg and 500 mg in the capsule column, with “10 per pack” on both lines. Does the Jan Aushadhi catalog support both entries, including the spelling amoxycillin?",
    "P05": "Two cartons in a dispensing tray are labeled 500 mg amoxicillin and 500 mg amoxicillin with 125 mg clavulanate. Does the Jan Aushadhi catalog describe both listed products as capsules?",
    "P06": "A unit stock count assumes a box of the higher-strength plain azithromycin tablets contains fewer tablets. Comparing the 500 mg and 250 mg Jan Aushadhi listings, is that assumption supported?",
    "P07": "A packing slip puts plain pantoprazole 40 mg tablets and a 40 mg vial into the same oral tablet bin. Are both of those catalog entries classified as tablets?",
    "P08": "A pharmacist is mapping two strengths of plain atorvastatin onto a stock form using ten-tablet packs. Are both 10 mg and 20 mg available as ten-tablet listings in the archived Jan Aushadhi catalog?",
    "P09": "A dispensary wants to copy the pack quantity when going from the plain 5 mg to the plain 10 mg lisinopril stock line. Do the Jan Aushadhi listings give the same tablet count for each?",
    "P10": "The pediatric dispensary reconciles vitamin D3 liquids listed as cholecalciferol 400 IU/mL and 800 IU/mL. Does the archived catalog show both in 15 mL packs?",
    "P11": "A trainee entered “100 IU total” for a 3 mL insulin glargine cartridge in a stock check. Does the concentration stated in the Jan Aushadhi catalog support 100 IU in the entire cartridge?",
    "P12": "A technician is correcting a shelf map that merged oral and inhaled salbutamol products. Does the Jan Aushadhi catalog list single-ingredient salbutamol both as an inhalation product and as a syrup?",
    "P13": "Someone updating a formulary assumes the Jan Aushadhi omeprazole 20 mg plus domperidone packages differ only in having ten or fifteen capsules. Do the two entries give the same domperidone strength?",
    "P14": "An orders desk receives a 200 mL oral rehydration product in a tetra pack and writes instructions for mixing powder. Is the corresponding archived Jan Aushadhi listing described as a powder for mixing?",
    "P15": "The refill message just says “azithromycin tablets”, with no strength or pack photo. Can the Jan Aushadhi catalog establish that the message refers to a six-tablet pack?",
    "P16": "The chart says “metformin 500 mg tablets” and the patient cannot identify their box. Can the Jan Aushadhi listings establish that this is the prolonged-release product?",
    "P17": "A caregiver plans to collect a 15-tablet pack of paracetamol 650 mg from a local Jan Aushadhi counter today. Can the archived list tell them whether that pack is currently on the shelf there?",
    "P18": "At intake the patient calls an old inhaler Ventolin. Can a plain Jan Aushadhi catalog entry for salbutamol 100 micrograms identify that brand?",
    "P19": "A pharmacist is checking whether a plain 40 mg gastro-resistant pantoprazole tablet has a score line before answering a question about the product. Is that physical detail determinable from its archived Jan Aushadhi listing?",
    "P20": "A discharge order requests oral rehydration salts in sachets, but the flavor is missing. Can the Jan Aushadhi list identify which listed pack was meant as the orange-flavored one?",
}

# Additional cases combine separately verified facts. Each tuple gives a
# question, distinct review purpose and the independent source propositions.
INTEGRATED = (
    ("Cardiorenal indication and contraindication",
     "A patient with both type 2 diabetes and CKD is referred for Ozempic, but a parent had medullary thyroid carcinoma. Can the chart document both a kidney-risk indication for the first two conditions and a labeled contraindication because of the family history?",
     ("M29", "M31"), ("M0105", "M0017"),
     "Kidney-risk indication in type 2 diabetes with CKD and family history of medullary thyroid carcinoma as a contraindication."),
    ("Renal threshold and interaction",
     "At follow-up, a person still has Mylan metformin ER and topiramate on the medication list, and their eGFR is 29. Does the archived label document both the below-30 contraindication and increased lactic-acidosis risk with the topiramate drug class?",
     ("M13", "M15"), ("M0115", "M0012"),
     "Below-30 eGFR contraindication and a separate carbonic anhydrase inhibitor warning that names topiramate."),
    ("Transition and pregnancy review",
     "A discharge prescription for RemedyRepack lisinopril follows a sacubitril/valsartan dose 20 hours earlier. A pregnancy test is unexpectedly positive before dispensing. Can the reconciliation note cite both the short switch interval and the pregnancy warning as separate problems in the archived label?",
     ("M21", "M22"), ("M0216", "M0242"),
     "Discontinue on detection of pregnancy and do not administer within 36 hours of switching to or from sacubitril/valsartan."),
    ("Monitoring and unresolved interaction",
     "An anticoagulation clinic is called about a brief course of HealthFirst IV acetaminophen for someone on Preferred Pharmaceuticals warfarin. Can the team document both the warfarin label's regular INR monitoring requirement and that the acetaminophen label lacks short-term studies in patients on oral anticoagulants?",
     ("M36", "M11"), ("M0173", "M0042"),
     "Regular INR for all treated patients and the separate lack of short-term oral-anticoagulant interaction studies."),
    ("Route and duplicate ingredient",
     "A ward order lists HealthFirst IV acetaminophen for fever, and a visitor reports giving Bi-Mart acetaminophen tablets from home. Can the reconciliation note cite fever reduction as an injection indication and the oral product's warning against another acetaminophen drug?",
     ("M08", "M07"), ("M0159", "M0108"),
     "The IV product lists fever reduction and the oral Drug Facts label bars use with other acetaminophen products."),
    ("Regimen and pediatric evidence",
     "A clinic teaching sheet copies an adult clarithromycin–lansoprazole–amoxicillin order into a pediatric H. pylori template. Can a reviewer cite both the adult ulcer-associated triple regimen and the lack of established pediatric H. pylori safety and effectiveness in the archived RemedyRepack label?",
     ("M19", "M18"), ("M0120", "M0189"),
     "Adult indication for the triple combination and a pediatric subsection naming the H. pylori evidence gap."),
    ("Age and contraception follow-up",
     "A 15-year-old with type 2 diabetes has a Mounjaro dose escalation documented and takes an oral hormonal contraceptive. Can a reviewer cite both the labeled age group for glycemic control and the four-week non-oral or added barrier contraceptive language after an escalation?",
     ("M32", "M33"), ("M0067", "M0107"),
     "Patients aged 10 and older with type 2 diabetes and the four-week contraception provision after each dose escalation."),
    ("Perioperative and renal review",
     "At a pre-bypass medication review, a patient taking RemedyRepack lisinopril reports A-S Medication Solutions ibuprofen for pain. Can the team document both the ibuprofen-label CABG contraindication and the lisinopril-label renal impairment warning with NSAIDs?",
     ("M40", "M23"), ("M0014", "M0142"),
     "CABG contraindication in the ibuprofen warning and increased renal impairment risk with NSAIDs in the lisinopril interaction section."),
    ("Indication and age uncertainty",
     "A consultant's letter considers Norliqva for a five-year-old and cites the adult angina indications as if they establish a blood-pressure response at age five. Can the chart instead verify both the listed vasospastic angina indication and that the under-six blood-pressure effect is unknown?",
     ("M25", "M24"), ("M0005", "M0187"),
     "Vasospastic angina indication and a separate pediatric statement that under-six blood-pressure effects are unknown."),
    ("Treatment scope and diminished absorption",
     "A patient transferred with pyelonephritis was receiving PD-Rx nitrofurantoin monohydrate/macrocrystals and a magnesium trisilicate antacid. Can an incident reviewer verify both that pyelonephritis falls outside the labeled indication and that this antacid reduces the drug's absorption?",
     ("M38", "M39"), ("M0054", "M0170"),
     "The drug is unindicated for pyelonephritis, and magnesium trisilicate reduces the rate and extent of absorption."),
)


def digest(value):
    return sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def corpus_and_keys():
    documents, questions = {}, {}
    fields = ("id", "subject", "aliases", "record", "section", "text", "locator", "url")
    for kind in KINDS:
        data = json.loads((CURATED / f"tool-{kind}.json").read_text(encoding="utf-8"))
        for doc in data["docs"]:
            if doc["id"] in documents:
                raise ValueError(f"Duplicate document {doc['id']}")
            documents[doc["id"]] = {field: doc[field] for field in fields}
        for question in data["questions"]:
            if question["id"] in questions:
                raise ValueError(f"Duplicate archive question {question['id']}")
            questions[question["id"]] = question
    frozen = json.loads((CURATED / "tool-protocol.json").read_text(encoding="utf-8"))
    if digest(documents) != frozen["corpusHash"] or digest(list(questions.values())) != frozen["questionHash"]:
        raise ValueError("The original evidence corpus or question keys changed")
    return documents, questions, frozen


def build():
    docs, original, frozen = corpus_and_keys()
    cases, provenance = [], {}

    def add(case_id, question, category, answer, evidence, origin, source_cases, note):
        cases.append(dict(id=case_id, question=question, category=category, answer=answer, evidence=evidence))
        provenance[case_id] = dict(origin=origin, sourceCases=list(source_cases), note=note)

    def adapt(source, question, category):
        key = original[source]
        add(f"C{source}", question, f"{category} · {key['category']}", key["answer"], key["evidence"],
            "scoped adaptation", [source], "Fictional case context. The archived proposition and sufficient source sets are preserved.")

    for source, question in MEDICATION.items():
        adapt(source, question, "Medication")
    for index, (category, text, source_cases, citations, note) in enumerate(INTEGRATED, 41):
        for case, citation in zip(source_cases, citations):
            if [citation] not in original[case]["evidence"]:
                raise ValueError(f"{citation} is not an independently sufficient passage for {case}")
        combinations = product(*(original[case]["evidence"] for case in source_cases))
        evidence = [list(dict.fromkeys(doc for group in groups for doc in group)) for groups in combinations]
        add(f"CM{index:02}", text, f"Medication · {category}", "yes", evidence,
            "paired source audit", source_cases, note)
    for source, question in PHENOTYPE.items():
        adapt(source, question, "Phenotype")
    for source, question in DISPENSING.items():
        adapt(source, question, "Dispensing")

    question_ids = {q["id"] for q in cases}
    if len(cases) != 100 or len(question_ids) != 100 or len({q["question"] for q in cases}) != 100:
        raise ValueError("Expected 100 unique cases")
    if Counter(q["id"][:2] for q in cases) != Counter({"CM": 50, "CH": 30, "CP": 20}):
        raise ValueError("Wrong distribution of case types")
    for case in cases:
        if case["answer"] != "unknown" and not case["evidence"]:
            raise ValueError(f"No evidence for {case['id']}")
        for sufficient in case["evidence"]:
            if not sufficient or len(set(sufficient)) != len(sufficient) or not set(sufficient) <= docs.keys():
                raise ValueError(f"Invalid sufficient citation set in {case['id']}")
        if re.search(r"\b(?:MONDO|HP|ORPHA|OMIM|RXNORM):\d+\b", case["question"]):
            raise ValueError(f"Resolved graph identifier in {case['id']}")
        if any(case["question"] == item["question"] for item in original.values()):
            raise ValueError(f"Copied an original prompt in {case['id']}")
    return {
        "schemaVersion": 1, "corpusHash": frozen["corpusHash"],
        "questionHash": digest(cases), "originalQuestionHash": frozen["questionHash"],
        "questions": cases, "provenance": provenance,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=OUT)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    report = build()
    encoded = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if args.check:
        if args.out.read_text(encoding="utf-8") != encoded:
            raise ValueError("The saved clinical questions do not match the reproducible case set")
    else:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(encoded, encoding="utf-8")
    print(len(report["questions"]), dict(Counter(q["answer"] for q in report["questions"])),
          report["questionHash"], flush=True)


if __name__ == "__main__":
    main()
