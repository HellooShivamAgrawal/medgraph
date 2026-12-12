"""Smoke-test the live case workspace with fixed de-identified examples."""

import argparse
import json
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from urllib.parse import urlencode


def check(port, require_model):
    def query(**body):
        request = Request(f"http://127.0.0.1:{port}/api/case",
                          headers={"Content-Type": "application/json"},
                          data=json.dumps(body).encode())
        with urlopen(request, timeout=20) as response:
            return json.load(response)

    def packs(text, offset=0):
        args = urlencode({"q": text, "offset": offset})
        with urlopen(f"http://127.0.0.1:{port}/api/medicine/packs?{args}", timeout=20) as response:
            return json.load(response)

    ingredient = packs("isotretinoin")
    assert ingredient["ingredient"]["id"] == "DRUGBANK:DB00982"
    assert ingredient["total"] == 8 and len(ingredient["packs"]) == 8
    assert {row["mrp"] for row in ingredient["packs"] if row["source"] == "PMBI-catalog"} == {"28.13", "46.88"}
    assert packs("sotret nf")["total"] == 3
    assert packs("2111")["packs"][0]["pack"] == "10's"
    assert packs("unlisted-test-name")["total"] == 0
    first, second = packs("tablet"), packs("tablet", 25)
    assert len(first["packs"]) == len(second["packs"]) == 25
    assert not ({r["id"] for r in first["packs"]} & {r["id"] for r in second["packs"]})

    note = "48-year-old with yellow eyes and dark urine. History of hepatitis B."
    initial = query(action="intake", text=note)
    assert initial["casePlan"]["age"] == 48 and initial["casePlan"]["ageUnit"] == "years"
    assert initial["casePlan"]["history"][0]["label"] == "Hepatitis B"
    assert (initial["round"]["total"], initial["round"]["count"]) == (240, 5)
    next_id = initial["round"]["next"]["id"]
    answers = {value: query(action="intake", text=note, replies=[{"id": next_id, "value": value}])["round"]
               for value in ("yes", "no", "unknown")}
    assert [answers[value]["count"] for value in answers] == [3, 2, 5]
    assert answers["yes"]["matches"] != answers["no"]["matches"]
    try:
        wrong_id = "HP:9999999"
        query(action="intake", text=note, replies=[{"id": wrong_id, "value": "no"}])
    except HTTPError as error:
        assert error.code == 400
    else:
        raise AssertionError("The case accepted a reply to a question outside the current step.")

    vignette = 'A 34-year-old man presents to the emergency department with a 2-day history of sharp, retrosternal chest pain that began 1 week after an upper respiratory tract infection. The pain worsens with deep inspiration and lying supine, and it improves when he sits upright and leans forward. Temperature is 37.9°C (100.2°F), pulse is 98/min, and blood pressure is 124/76 mm Hg. An ECG shows diffuse concave ST-segment elevations and PR-segment depressions across multiple leads.'
    reviewed_chest = query(action="review", text=vignette)["casePlan"]
    ids = {row["id"] for row in reviewed_chest["observed"] if row["value"] == "yes"}
    assert ids == {"HP:0100749", "HP:0033771", "HP:0012251", "HP:0031594"}
    reviewed = {"includeAge": True, "items": [{"id": id_, "value": "yes"} for id_ in sorted(ids)]}
    result = query(action="intake", text=vignette, reviewed=reviewed)
    assert result["publicTopics"][0]["id"] == "MONDO:0005904"
    assert result["publicTopics"][0]["overlap"] == 4 and "escardio.org/" in result["publicTopics"][0]["url"]
    automatic = query(action="intake", text=vignette)
    assert automatic["publicTopics"] == result["publicTopics"]
    checklist = {r["id"]: r for r in automatic["answers"]}
    assert all(checklist[id_]["value"] == "yes" and checklist[id_]["excerpt"] for id_ in ids)
    assert checklist["HP:0034788"]["value"] == checklist["HP:0001698"]["value"] == "unknown"
    qualified = query(action="intake", text="Chest pain. No cough. Possible fever. Muscle weakness.")
    marks = {r["label"]: r["value"] for r in qualified["answers"]}
    assert (marks["Chest pain"], marks["Cough"], marks["Fever"], marks["Muscle weakness"]) == ("yes", "no", "unknown", "yes")
    assert len(marks) == len(qualified["answers"])
    exam_question = "Which of the following is the most appropriate initial pharmacologic therapy?"
    choices = ["Heparin plus clopidogrel", "Ceftriaxone plus vancomycin", "Prednisone monotherapy", "Ibuprofen plus colchicine"]
    def lettered(options):
        return exam_question + "\n" + "\n\n".join(f"{chr(65+i)}.\n{value}" for i, value in enumerate(options))
    full = query(action="intake", text=vignette + "\n" + lettered(choices))
    assert full["answers"] == automatic["answers"]
    solved = full["evidenceAnswer"]
    assert solved["status"] == "grounded" and solved["answer"].startswith("D. " + choices[3])
    assert "academic.oup.com/" in solved["citations"][0]["url"]
    rotated = query(action="intake", text=vignette, question=lettered(choices[::-1]))["evidenceAnswer"]
    assert rotated["answer"].startswith("A. " + choices[3])
    different = query(action="intake", text=vignette, question=lettered(choices[:3] + ["Ibuprofen alone"]))
    assert different["evidenceAnswer"]["status"] == "insufficient"
    alone = query(action="intake", text=lettered(choices))
    assert alone["evidenceAnswer"]["status"] == "insufficient"
    unrelated = query(action="intake", text="Yellow eyes and dark urine.", question=lettered(choices))
    assert unrelated["evidenceAnswer"]["status"] == "insufficient"

    unseen = "Child has recurrent ear infections and nasal congestion. No hearing loss. Possibly facial weakness."
    triage = query(action="question", text=unseen, question="Does the patient have hearing loss?")
    assert {row["value"] for row in triage["casePlan"]["observed"]} == {"yes", "no", "unknown"}
    assert triage["evidenceAnswer"]["answer"].endswith("as absent.")
    assert triage["evidenceAnswer"]["citations"][0]["excerpt"] == "No hearing loss."
    missing = query(action="question", text=unseen, question="Does the note mention fever?")
    assert missing["evidenceAnswer"]["status"] == "insufficient"
    pronoun = query(action="question", text="She denies fever.", question="Does she have fever?")
    assert pronoun["evidenceAnswer"]["citations"][0]["excerpt"] == "She denies fever."
    inferred = query(action="question", text="Patient has Lyme disease.", question="What symptoms can occur?")
    assert inferred["evidenceAnswer"]["status"] == "grounded"
    assert any(row["url"] == "https://medlineplus.gov/lymedisease.html" for row in inferred["evidenceAnswer"]["citations"])
    unconfirmed = query(action="question", text="Patient may have Lyme disease.", question="What are typical symptoms?")
    assert unconfirmed["evidenceAnswer"]["status"] == "insufficient"
    guideline = query(action="question", text="An adult has confirmed chlamydia.", question="Which guideline describes treatment?")
    assert any(row["heading"].endswith("Among Adolescents and Adults") for row in guideline["evidenceAnswer"]["guidelineRecords"])
    pasted = "She denies fever.\nDoes she have fever?"
    pasted_review = query(action="review", text=pasted)
    assert pasted_review["question"] == "Does she have fever?"
    assert not pasted_review["casePlan"]["unlinked"]
    pasted_answer = query(action="intake", text=pasted)["evidenceAnswer"]
    assert pasted_answer["citations"][0]["excerpt"] == "She denies fever."
    standalone = query(action="intake", text="What is amoxicillin used for?")
    assert not standalone["casePlan"]["observed"] and standalone["evidenceAnswer"]["status"] == "grounded"
    overlap = query(action="question", text="Cough, fever and sore throat.", question="Which conditions share these findings?")
    assert overlap["evidenceAnswer"]["status"] == "grounded" and overlap["evidenceAnswer"]["citations"]
    def medicine_answer(question):
        return query(action="question", text="", question=question)["evidenceAnswer"]

    for question, expected, rx in (
        ("What is amoxicillin used for?", "DRUGBANK:DB01060", "RXNORM:723"),
        ("What does isotretinoin treat?", "DRUGBANK:DB00982", "RXNORM:6064"),
        ("What are the indications for apixaban?", "RXNORM:1364430", "RXNORM:1364430"),
    ):
        answer = medicine_answer(question)
        assert answer["status"] == "grounded" and answer["record"]["id"] == expected
        citation, = answer["citations"]
        assert "openFDA" in citation["title"] and citation["ingredient"] == rx
        assert citation["url"] == "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=" + citation["id"]
        assert citation["excerpt"] in answer["answer"] and citation["version"] and citation["position"]
        topic = query(action="topic", text=rx)["topic"]
        assert citation["excerpt"] in topic["labelEvidence"]["indications"]
        if rx == "RXNORM:6064":
            assert "nodular acne" in citation["excerpt"] and "hypertension" not in answer["answer"].lower()
            assert all(r["id"] != "MONDO:0005044" for g in topic["assertions"] for r in g["rows"])
            assert all(r["group"] != "hypertension" for r in topic["grouped"]["rows"])
    for question in ("What is unknown-medicine-x used for?", "Should I take isotretinoin?",
                     "Is isotretinoin used for hypertension?", "What is amoxicillin used for in my child?"):
        answer = medicine_answer(question)
        assert answer["status"] == "insufficient" and not answer["citations"]

    reviewed["items"] = [{"id": "HP:0100749", "value": "yes"}]
    assert not query(action="intake", text=vignette, reviewed=reviewed)["publicTopics"]
    past = query(action="review", text="Past history of chest pain. ECG: no ST elevation or PR depression.")
    assert all(row["value"] == "no" for row in past["casePlan"]["observed"])
    assert len(past["casePlan"]["observed"]) == 2

    breathing = query(action="intake", text="67-year-old with cough, fever and shortness of breath. History of COPD and type 2 diabetes.")
    assert breathing["publicTopics"][0]["id"] == "MONDO:0005249"
    assert [row["label"] for row in breathing["publicContexts"]] == ["Age 65 or older", "Diabetes"]
    infant = "A 6-month-old infant has fever, cough and wheezing. Mother has asthma."
    young = query(action="intake", text=infant)
    assert (young["casePlan"]["age"], young["casePlan"]["ageUnit"]) == (6, "months")
    assert [row["id"] for row in young["casePlan"]["observed"]] == ["HP:0001945", "HP:0012735", "HP:0030828"]
    assert young["round"]["count"] > 0 and not young["casePlan"]["history"]
    assert [row["label"] for row in young["publicContexts"]] == ["Age younger than 5"]
    for months, expected in [(59, ["Age younger than 5"]), (60, []), (67, [])]:
        child = query(action="intake", text=f"Age {months} months. Cough and fever.")
        assert (child["casePlan"]["age"], child["casePlan"]["ageUnit"]) == (months, "months")
        assert [row["label"] for row in child["publicContexts"]] == expected
    kept = [{"id": row["id"], "value": "yes"} for row in young["casePlan"]["observed"]]
    hidden = query(action="intake", text=infant, reviewed={"includeAge": False, "items": kept})
    assert hidden["casePlan"]["age"] is None and hidden["casePlan"]["ageUnit"] is None
    assert not hidden["publicContexts"] and hidden["round"]["count"] == young["round"]["count"]
    duration = query(action="review", text="Palpitations and dizziness for 6 months.")["casePlan"]
    assert duration["age"] is None and duration["ageUnit"] is None
    # The HPO release marks "dizziness" as a related term, not an exact synonym for vertigo.
    assert [entry["id"] for entry in duration["observed"]] == ["HP:0001962"]
    double = query(action="intake", text="37F with diplopia and ptosis. No dyspnoea.")
    assert (double["casePlan"]["age"], double["casePlan"]["ageUnit"]) == (37, "years")
    assert {r["id"]: r["value"] for r in double["casePlan"]["observed"]} == {
        "HP:0000651": "yes", "HP:0000508": "yes", "HP:0002094": "no",
    }
    assert double["round"]["count"] > 0
    symptoms = query(action="review", text="68M, rhinorrhea and sore throat. Possible myalgia.")["casePlan"]
    assert symptoms["age"] == 68
    assert {r["label"]: r["value"] for r in symptoms["observed"]} == {
        "Runny nose": "yes", "Sore throat": "yes", "Muscle pain": "unknown",
    }
    assert not query(action="intake", text="I want a book about baseball.")["suggestion"]
    negative = query(action="intake", text="No cough or fever. Possibly shortness of breath.")
    assert not negative["round"] and not negative["suggestion"]
    explicit = query(action="review", text="Symptoms: No cough, fever present.")
    assert {row["label"]: row["value"] for row in explicit["casePlan"]["observed"]} == {
        "Cough": "no", "Fever": "yes",
    }
    attribution = query(action="review", text="Family history of fever. Mother is 72 years old and has diabetes. "
                        "Taking cough medicine. Concern for hepatitis B. "
                        "Patient is 48 years old and reports dark urine.")["casePlan"]
    assert attribution["age"] == 48 and not attribution["history"]
    assert [row["label"] for row in attribution["observed"]] == ["Dark urine"]
    negated_history = query(action="review", text="No history of hepatitis B.")["casePlan"]["history"]
    assert [(row["label"], row["value"]) for row in negated_history] == [("Hepatitis B", "no")]

    history = ("Case review. " + "Previous records were consulted. " * 44 + "\n"
               "Symptoms: yellow eyes, dark urine, blurred vision, Fever: no.\n"
               "History: hepatitis B.\nFamily history: diabetes.\nMedications: not listed.")
    review = query(action="review", text=history)
    assert "round" not in review
    plan = review["casePlan"]
    assert {row["label"]: row["value"] for row in plan["observed"]} == {
        "Jaundice": "yes", "Dark urine": "yes", "Fever": "no", "Blurred vision": "yes",
    }
    assert [row["label"] for row in plan["history"]] == ["Hepatitis B"]
    included = [{"id": row["id"], "value": "yes"} for row in plan["observed"] if row["label"] in ("Jaundice", "Dark urine")]
    reviewed = query(action="intake", text=history, reviewed={"includeAge": False, "items": included})
    assert reviewed["round"]["count"] == 5
    assert {side: len(rows) for side, rows in reviewed["round"]["next"]["branches"].items()} == {"yes": 2, "no": 2}
    assert not set(row["id"] for row in reviewed["round"]["next"]["branches"]["yes"]).intersection(
        row["id"] for row in reviewed["round"]["next"]["branches"]["no"])
    coding = query(action="topic", text="neumonia", question="Which codes are linked?")["topic"]
    code = coding["codes"][0]
    assert code["code"] == "J18.9" and code["code_method"] == "skos:exactMatch"
    assert code["code_source_line"] > 0 and "cdc.gov/" in code["code_url"]
    viral = query(action="topic", text="viral pneumonia")["topic"]
    assert viral["id"] == "MONDO:0006012"
    viral_prevention = query(action="topic", text="How is viral pneumonia prevented?")["topic"]
    assert (viral_prevention["id"], viral_prevention["intent"]) == ("MONDO:0006012", "prevention")
    unknown_specific = query(action="topic", text="How is unidentified pneumonia strain prevented?")
    assert unknown_specific.get("topic") is None
    hypertension = query(action="topic", text="hypertension")["topic"]
    assert hypertension["id"] == "MONDO:0005044"
    ambiguous = query(action="topic", text="bronchiectasis")
    assert {row["type"] for row in ambiguous["suggestions"] if row["rank"] == 0} == {"disease", "finding"}
    cough = query(action="topic", text="pneumonia", question="Does it mention cough?")["topic"]
    assert cough["focusedFindings"][0]["name"] == "Cough" and "nhs.uk/" in cough["focusedFindings"][0]["url"]
    myasthenia = query(action="topic", text="myasthenia gravis", question="Does it mention bulbar palsy?")["topic"]
    assert myasthenia["focusedFindings"][0]["id"] == "HP:0001283"
    assert myasthenia["focusedFindings"][0]["url"].endswith("/phenotype.hpoa")
    assert any(row["kind"] == "Guideline reference" and row["publisher"] == "Neurology"
               for row in myasthenia["references"])
    unsupported = query(action="topic", text="myasthenia gravis", question="Does it mention dusk?")["topic"]
    assert unsupported["focusedFindings"] == []
    jaundice = query(action="topic", text="jaundice", question="Which causes are in the workflow?")["topic"]
    assert jaundice["intent"] == "findings" and len(jaundice["examples"]) == 5
    ask = query(action="topic", text="pneumonia", question="How might someone avoid getting it?")["topic"]
    assert ask["intent"] == "prevention" and any(row["kind"] == "Prevention" for row in ask["references"])
    if require_model:
        assert ask["interpreter"] == "Local LLM + graph"
        paraphrase = query(action="intake", text="There is a yellow tint in the whites of the eyes.")
        assert not paraphrase["round"] and paraphrase["suggestion"]["id"] == "HP:0000952"
        relative = query(action="review", text="Mother reports a yellow tint in the whites of the eyes.")
        assert not relative["suggestion"]
        long_note = query(action="review", text=("Previous records were consulted. " * 300
                                                + "No fever. There is a yellow tint in the whites of the eyes."))
        assert long_note["suggestion"]["id"] == "HP:0000952"
        confirmed = query(action="intake", text="There is a yellow tint in the whites of the eyes.",
                          confirmedFinding=paraphrase["suggestion"]["id"])
        assert confirmed["round"]["count"] == 240
    print("Verified case branches, source-backed topics, and safe empty/negated inputs."
          + (" Verified on-device model routing and clue confirmation." if require_model else ""))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=4178)
    parser.add_argument("--require-model", action="store_true")
    args = parser.parse_args()
    check(args.port, args.require_model)
