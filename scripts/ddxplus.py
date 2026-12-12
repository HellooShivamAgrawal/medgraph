"""DDXPlus ingestion and a train-only binary question model."""
from collections import Counter, defaultdict
import csv
from itertools import islice
import json
import re

# Reviewed against the pinned question text and HPO label. ASK_ABOUT denotes
# the question's subject and allows question wording to narrow the phenotype.
QUESTION_PHENOTYPES = {
    "E_45": "HP:0002105",   # coughing up blood
    "E_52": "HP:0000651",   # double vision
    "E_66": "HP:0002094",   # significant difficulty breathing
    "E_91": "HP:0001945",   # felt or measured fever
    "E_144": "HP:0003326",  # diffuse muscle pain
    "E_194": "HP:0010307",  # high-pitched inspiratory sound
    "E_201": "HP:0012735",  # cough
}


def patient_records(path):
    with path.open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        required = {"AGE", "DIFFERENTIAL_DIAGNOSIS", "SEX", "PATHOLOGY", "EVIDENCES", "INITIAL_EVIDENCE"}
        if set(reader.fieldnames or []) != required:
            raise ValueError(f"Unexpected DDXPlus columns in {path}")
        yield from reader


def evidence_tokens(row):
    # The mirror retains the original single-quoted array. Evidence IDs and
    # coded or numeric values contain no quote characters.
    tokens = json.loads(row["EVIDENCES"].replace("'", '"'))
    if not isinstance(tokens, list) or any(not isinstance(item, str) or not item.startswith("E_") for item in tokens):
        raise ValueError("Unexpected DDXPlus evidence list")
    return {item.partition("_@_")[0] for item in tokens}


def normalize_label(value):
    return " ".join(re.findall(r"\w+", value.casefold()))


def condition_matches(conditions, mondo):
    labels = defaultdict(set)
    codes = defaultdict(set)
    for key, term in mondo.items():
        for label in term.get("name", []):
            labels[normalize_label(label)].add(key)
        for synonym in term.get("synonym", []):
            match = re.match(r'"([^"]+)" EXACT\b', synonym)
            if match:
                labels[normalize_label(match[1])].add(key)
        for xref in term.get("property_value", []):
            match = re.fullmatch(r"skos:exactMatch ICD10(?:WHO|CM)?:(\S+)", xref, flags=re.IGNORECASE)
            if match:
                codes[match[1].upper()].add(key)
    matches = {}
    review = {}
    for key, row in conditions.items():
        icd = row["icd10-id"].strip().upper()
        by_label = labels[normalize_label(row["condition_name"])]
        by_code = codes[icd]
        candidates = by_label & by_code
        if len(candidates) == 1:
            matches[key] = next(iter(candidates)), icd
        else:
            review[key] = {"ddxplus_icd10": icd, "label_candidates": sorted(by_label),
                           "code_candidates": sorted(by_code), "intersection": sorted(candidates)}
    return matches, review


def export_ddxplus(directory, raw, mondo, write_csv):
    conditions = json.loads((raw / "release_conditions.json").read_text(encoding="utf-8"))
    evidence = json.loads((raw / "release_evidences.json").read_text(encoding="utf-8"))
    if (len(conditions), len(evidence)) != (49, 223):
        raise ValueError("DDXPlus did not contain the expected pathologies and evidence definitions")
    eligible = {
        key for key, meta in evidence.items()
        if meta["data_type"] == "B" and meta["code_question"] == key
    }

    matches, review = condition_matches(conditions, mondo)
    (directory / "ddx-mapping-review.json").write_text(
        json.dumps(review, indent=2, ensure_ascii=False) + "\n", encoding="utf-8",
    )
    splits = {}
    history = Counter()
    seen = defaultdict(Counter)
    samples = {
        "release_conditions.json": dict(islice(conditions.items(), 50)),
        "release_evidences.json": dict(islice(evidence.items(), 50)),
    }
    omitted = Counter()
    for split in ("train", "validate", "test"):
        count = 0
        sample = []
        for row in patient_records(raw / f"{split}.csv"):
            count += 1
            if count <= 50:
                sample.append(row)
            if row["PATHOLOGY"] not in conditions:
                raise ValueError(f"Unknown pathology in {split} record {count}")
            if split == "train":
                pathology = row["PATHOLOGY"]
                history[pathology] += 1
                tokens = evidence_tokens(row)
                omitted.update(tokens - evidence.keys())
                seen[pathology].update(tokens & eligible)
        if count < 50:
            raise ValueError(f"Unexpectedly short DDXPlus split: {split}")
        samples[f"ddxplus/{split}.csv"] = sample
        splits[split] = count
    print(f"Scanned DDXPlus splits {splits}", flush=True)
    if history.keys() != conditions.keys():
        raise ValueError("Training data did not cover all DDXPlus pathologies")

    missing_groups = {
        key: row["code_question"] for key, row in evidence.items()
        if row["code_question"] not in evidence
    }
    nodes = {
        "SyntheticCondition": write_csv(directory, "ddx-conditions", [
            "id:ID(SyntheticCondition)", "label:string", "icd10:string", "severity:int",
            "train_cases:int", "mapping_status:string",
        ], (
            (key, row["condition_name"], row["icd10-id"], row["severity"], history[key],
             "exact_label_and_code" if key in matches else "unmapped")
            for key, row in sorted(conditions.items())
        )),
        "Evidence": write_csv(directory, "ddx-evidence", [
            "id:ID(Evidence)", "question:string", "response_type:string", "group_code:string",
            "antecedent:boolean", "eligible_for_model:boolean", "default_value_json:string",
            "possible_values_json:string", "value_meaning_json:string",
        ], (
            (key, row["question_en"], row["data_type"], row["code_question"],
             str(row["is_antecedent"]).lower(), str(key in eligible).lower(),
             json.dumps(row["default_value"]), json.dumps(row["possible-values"]),
             json.dumps(row["value_meaning"], ensure_ascii=False))
            for key, row in sorted(evidence.items())
        )),
    }
    condition_headers = (":START_ID(SyntheticCondition)", ":END_ID(Evidence)")
    relationships = {
        "DDX_HAS_EVIDENCE": write_csv(directory, "ddx-declared-evidence", [
            *condition_headers, "role:string", "metadata_json:string",
        ], (
            (key, evidence_id, role, json.dumps(metadata, ensure_ascii=False))
            for key, row in sorted(conditions.items())
            for role in ("symptoms", "antecedents") for evidence_id, metadata in sorted(row[role].items())
        )),
        "DDX_MATCH": write_csv(directory, "ddx-mondo-matches", [
            ":START_ID(SyntheticCondition)", ":END_ID(Disease)", "icd10:string", "method:string",
        ], (
            (key, mondo_id, icd10, "exact label and MONDO exact ICD-10 cross-reference")
            for key, (mondo_id, icd10) in sorted(matches.items())
        )),
        "FOLLOW_UP_TO": write_csv(directory, "ddx-followups", [
            ":START_ID(Evidence)", ":END_ID(Evidence)",
        ], (
            (key, row["code_question"]) for key, row in sorted(evidence.items())
            if row["code_question"] != key and key not in missing_groups
        )),
        "ASKS_ABOUT": write_csv(directory, "ddx-hpo", [
            ":START_ID(Evidence)", ":END_ID(Phenotype)", "method:string",
        ], ((key, hp, "reviewed question subject") for key, hp in QUESTION_PHENOTYPES.items())),
        "DDX_TRAIN_RATE": write_csv(directory, "ddx-train-rates", [
            *condition_headers, "observed_yes:int", "train_cases:int", "p_yes:float",
        ], (
            (key, question, seen[key][question], history[key], (seen[key][question] + 1) / (history[key] + 2))
            for key in sorted(conditions) for question in sorted(eligible)
        )),
    }
    return nodes, relationships, samples, {
        "split_rows": splits,
        "condition_mondo_matches": len(matches),
        "condition_mondo_unmapped": sorted(conditions.keys() - matches.keys()),
        "evidence_response_types": dict(Counter(row["data_type"] for row in evidence.values())),
        "modeled_root_binary_evidences": len(eligible),
        "missing_question_group_targets": missing_groups,
        "unknown_train_evidence_ids": dict(omitted),
    }
