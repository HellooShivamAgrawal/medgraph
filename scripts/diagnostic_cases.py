"""Build a stratified DDXPlus diagnostic replay from observed held-out findings."""

import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
import random
import re
import subprocess

from ddxplus import patient_records
from fetch_sources import ROOT, SOURCE_HASHES, digest

BASE = ROOT / "data/raw/ddxplus"
OUT = ROOT / "data/derived/diagnostic-cases.json"
SEED = 20261212
FILES = ("train.csv", "test.csv", "release_conditions.json", "release_evidences.json")
PUBLIC_ROWS = {1, 65, 324}
EXTRA_PROMPTS = {
    "E_53": {"label": "Pain related to the symptoms", "text": "Is there any pain related to these symptoms?"},
    "E_129": {"label": "Skin changes such as redness or sores", "text": "Are there any related skin changes such as redness or sores?"},
}
OBSERVED_NEGATIVES = {
    "E_131": ("Do the skin lesions peel?", "recorded categorical no"),
    "E_135": ("Are any of the skin lesions larger than 1 cm?", "recorded categorical no"),
    "E_204": ("Has the person traveled out of the country in the last four weeks?", "recorded categorical no"),
}


def hash_json(value):
    return sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def load():
    hashes = {name: digest(BASE / name) for name in FILES}
    if hashes != {name: SOURCE_HASHES[name] for name in FILES}:
        # These files use unprefixed keys in the project source pin table.
        raise ValueError("The DDXPlus release differs from the pinned source files")
    conditions = json.loads((BASE / "release_conditions.json").read_text())
    definitions = json.loads((BASE / "release_evidences.json").read_text())
    raw = subprocess.check_output(["node", "--input-type=module", "-e", """
        import { conditionTitle } from './demo/practice.mjs';
        import { interviewPrompts } from './demo/interview-prompts.mjs';
        const ids = JSON.parse(process.argv[1]);
        console.log(JSON.stringify({prompts:interviewPrompts, displays:ids.map(conditionTitle)}));
    """, json.dumps(sorted(conditions))], cwd=ROOT, text=True)
    frontend = json.loads(raw)
    labels = [
        {"modelId": key, "condition": conditions[key]["condition_name"], "display": display}
        for key, display in zip(sorted(conditions), frontend["displays"])
    ]
    binary = {
        code for code, definition in definitions.items()
        if definition["data_type"] == "B" and definition["code_question"] == code
    }
    if len(labels) != 49 or len(binary) != 203:
        raise ValueError("DDXPlus conditions or modeled binary evidence changed")
    return labels, definitions, {**frontend["prompts"], **EXTRA_PROMPTS}, binary, hashes


def tokens(row):
    return tuple(sorted(json.loads(row["EVIDENCES"].replace("'", '"'))))


def study_candidates(binary):
    test, conflicted, starters, practice = {}, set(), {}, set()
    for line, row in enumerate(patient_records(BASE / "test.csv"), 1):
        full = tokens(row)
        current = test.get(full)
        if current and current["target"] != row["PATHOLOGY"]:
            conflicted.add(full)
        if current is None:
            test[full] = {
                "row": line, "age": int(row["AGE"]), "sex": row["SEX"],
                "target": row["PATHOLOGY"], "initial": row["INITIAL_EVIDENCE"],
                "positive": tuple(code for code in full if code in binary),
            }
        if line in PUBLIC_ROWS:
            practice.add(tuple(code for code in full if code in binary))
            starters[full] = line
    test_rows = line
    unique_test = len(test)
    for signature in conflicted | starters.keys():
        test.pop(signature, None)
    before = len(test)

    # The held-out test split may repeat training presentations. Check both
    # the complete recorded evidence vector and the model's binary projection.
    train_binary = set()
    for train_rows, row in enumerate(patient_records(BASE / "train.csv"), 1):
        full = tokens(row)
        test.pop(full, None)
        train_binary.add(tuple(code for code in full if code in binary))

    candidates = defaultdict(list)
    for full, profile in test.items():
        positive = profile["positive"]
        if positive in practice:
            continue
        profile["binaryUnseen"] = positive not in train_binary
        profile["tokens"] = full
        candidates[profile["target"]].append(profile)
    return candidates, {
        "testRows": test_rows, "trainRows": train_rows, "uniqueFullTestProfiles": unique_test,
        "excludedConflictingTestProfiles": len(conflicted), "excludedKnownDemoRows": sorted(PUBLIC_ROWS),
        "excludedTrainProfiles": before - len(test), "remainingProfiles": sum(map(len, candidates.values())),
        "binaryUnseenProfiles": sum(p["binaryUnseen"] for group in candidates.values() for p in group),
    }


def words(value):
    return " ".join(re.findall(r"[\w]+", value.casefold()))


def select(labels, definitions, prompts, candidates):
    # Omit the known bark/whoop translation discrepancy. The note and shown
    # follow-ups use neutral symptom phrasing, never condition names or histories.
    blacklist = {
        words(phrase)
        for label in labels
        for name in (label["condition"], label["display"], label["modelId"])
        for phrase in re.split(r"[()/]", name)
        if len(words(phrase)) > 2
    }
    safe_prompts = {
        code: prompt for code, prompt in prompts.items()
        if definitions[code]["data_type"] == "B" and definitions[code]["code_question"] == code
        and not definitions[code]["is_antecedent"] and code != "E_202"
        and not any(f" {label} " in f" {words(prompt['label'])} " for label in blacklist)
    }
    prevalence = Counter(
        code for group in candidates.values() for case in group for code in case["positive"]
        if code in safe_prompts
    )
    rng = random.Random(SEED)
    candidates = {
        label: [profile for profile in group if profile["binaryUnseen"]]
        for label, group in candidates.items() if any(profile["binaryUnseen"] for profile in group)
    }
    target_ids = set(candidates)

    picked, used_binary, used_notes = [], set(), set()
    by_label = {label["modelId"]: label for label in labels}
    for key in sorted(target_ids):
        for profile in candidates[key]:
            profile["use"] = sorted((code for code in profile["positive"] if code in safe_prompts),
                                    key=lambda code: (-prevalence[code], code))
        rng.shuffle(candidates[key])
        candidates[key].sort(key=lambda p: (len(p["use"]) < 2, not p["binaryUnseen"], len(p["use"]) < 4))

    def take(key):
        for profile in candidates[key]:
            available = profile["use"]
            if not available or profile["positive"] in used_binary:
                continue
            count = min(3, max(1, len(available) - 2))
            initial = profile["initial"]
            shown = ([initial] if initial in available else [])
            shown += [code for code in available if code not in shown][:count - len(shown)]
            texts = [safe_prompts[code]["label"].lower() for code in shown]
            findings = ", ".join(texts[:-1]) + f" and {texts[-1]}" if len(texts) > 1 else texts[0]
            age = profile["age"]
            age_text = f"{age}-year-old" if age else "infant younger than one year"
            sex = {"F": "female", "M": "male"}[profile["sex"]]
            note = f"{age_text.capitalize()} patient with recorded sex {sex}. Reports {findings}."
            if note in used_notes or any(f" {name} " in f" {words(note)} " for name in blacklist):
                continue
            hidden = [{
                "id": code, "question": safe_prompts[code]["text"], "answer": "yes",
                "source": "recorded binary positive",
            } for code in reversed(available) if code not in shown][:3]
            if len(hidden) < 3:
                for code, (question, source) in OBSERVED_NEGATIVES.items():
                    if code + "_@_V_10" in profile["tokens"]:
                        hidden.append({"id": code, "question": question, "answer": "no", "source": source})
                        if len(hidden) == 3:
                            break
            used_binary.add(profile["positive"])
            used_notes.add(note)
            picked.append({
                "note": note,
                "observed": [{"id": code, "text": safe_prompts[code]["label"], "value": "yes"} for code in shown],
                "positive": list(profile["positive"]), "followUps": hidden, "target": by_label[key],
                "sourceRow": profile["row"], "trainBinaryUnseen": profile["binaryUnseen"],
            })
            return True
        return False

    order = sorted(target_ids)
    for _ in range(2):
        for key in order:
            take(key)
    rng.shuffle(order)
    while len(picked) < 100:
        before = len(picked)
        for key in order:
            if take(key) and len(picked) == 100:
                break
        if len(picked) == before:
            raise ValueError("Ran out of distinct eligible diagnostic notes")
    rng.shuffle(picked)
    return [{"id": f"DX{index:03}", **case} for index, case in enumerate(picked, 1)]


def build():
    labels, definitions, prompts, binary, hashes = load()
    candidates, audit = study_candidates(binary)
    cases = select(labels, definitions, prompts, candidates)
    if len(cases) != 100 or not all(case["trainBinaryUnseen"] for case in cases):
        raise ValueError("The suite must have 100 binary-pattern-held-out cases")
    for case in cases:
        if {item["id"] for item in case["observed"]} - set(case["positive"]) or set(case["positive"]) - binary:
            raise ValueError(f"Observed fields are not modeled positive answers: {case['id']}")
    audit.update({
        "caseCount": len(cases), "trainBinaryUnseenCases": sum(c["trainBinaryUnseen"] for c in cases),
        "caseCountsByLabel": dict(sorted(Counter(c["target"]["modelId"] for c in cases).items())),
        "excludedCaseTargets": sorted({label["modelId"] for label in labels} - {c["target"]["modelId"] for c in cases}),
        "casesWithAtLeastTwoRecordedHiddenPositives": sum(sum(f["answer"] == "yes" for f in c["followUps"]) >= 2 for c in cases),
    })
    return {
        "schemaVersion": 1, "source": {"name": "DDXPlus", "split": "test", "hashes": hashes,
        "profile": "Both the recorded evidence-token set and the 203-field model projection are absent from train. Demographics and the initial question are excluded from overlap keys.",
        "binarySimulation": "For modeled binary follow-ups, recorded positive code means yes; an omitted code means no only in the closed-world simulation.",
        "targetPolicy": "Recorded synthetic test pathology. The original differential distribution is not used."},
        "audit": audit, "labels": labels, "cases": cases, "caseHash": hash_json(cases),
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
            raise ValueError("The saved diagnostic cases differ from the pinned replay")
    else:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(encoded, encoding="utf-8")
    print(json.dumps({"caseHash": report["caseHash"], **report["audit"]}, indent=2), flush=True)


if __name__ == "__main__":
    main()
