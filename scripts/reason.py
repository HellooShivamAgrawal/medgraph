"""Graph-backed question selection and an offline DDXPlus benchmark."""
import argparse
from hashlib import blake2b
import json
import os
from itertools import islice
from pathlib import Path

os.environ.setdefault("OPENBLAS_NUM_THREADS", "2")
os.environ.setdefault("VECLIB_MAXIMUM_THREADS", "2")
import numpy as np

from build_graph import DERIVED, ROOT, query, write_json
from ddxplus import evidence_tokens, patient_records

DEFAULT_DATABASE = DERIVED / "medicine.rl"
POLICIES = ("graph_aware", "adaptive", "fixed", "random")
CHECKPOINTS = (0, 3, 5, 8)


def binary_entropy(p):
    p = np.clip(p, 1e-12, 1 - 1e-12)
    return -(p * np.log2(p) + (1 - p) * np.log2(1 - p))


class GraphModel:
    def __init__(self, database):
        rows = query(database, """
            MATCH (d:SyntheticCondition)-[r:DDX_TRAIN_RATE]->(q:Evidence)
            RETURN d.id AS condition, d.train_cases AS training_count,
                   q.id AS evidence, q.question AS question, r.p_yes AS p_yes
            ORDER BY condition, evidence
        """)
        if not rows:
            raise ValueError("This Relate bundle has no trained DDXPlus model")
        self.conditions = sorted({row["condition"] for row in rows})
        self.questions = sorted({row["evidence"] for row in rows})
        self.condition_index = {value: index for index, value in enumerate(self.conditions)}
        self.question_index = {value: index for index, value in enumerate(self.questions)}
        self.question_text = {row["evidence"]: row["question"] for row in rows}
        self.p_yes = np.full((len(self.conditions), len(self.questions)), np.nan, dtype=np.float64)
        counts = np.zeros(len(self.conditions))
        for row in rows:
            di, qi = self.condition_index[row["condition"]], self.question_index[row["evidence"]]
            self.p_yes[di, qi] = row["p_yes"]
            counts[di] = row["training_count"]
        if any(counts <= 0) or not np.all((self.p_yes > 0) & (self.p_yes < 1)):
            raise ValueError("The Relate model contains a missing or invalid rate")
        self.prior = counts / counts.sum()
        self.log_prior = np.log(self.prior)
        self.log_yes = np.log(self.p_yes.T)
        self.log_no = np.log1p(-self.p_yes.T)
        self.answer_entropy = binary_entropy(self.p_yes)
        self.fixed_scores = self.gain(self.prior)
        self.declared = np.zeros_like(self.p_yes, dtype=bool)
        for row in query(database, """
            MATCH (d:SyntheticCondition)-[:DDX_HAS_EVIDENCE]->(q:Evidence)
            WHERE q.eligible_for_model = true
            RETURN DISTINCT d.id AS condition, q.id AS evidence
        """):
            self.declared[self.condition_index[row["condition"]], self.question_index[row["evidence"]]] = True
        if not self.declared.any(axis=1).all():
            raise ValueError("Every DDXPlus condition must have a declared binary evidence neighbor")

    def posterior(self, log_score):
        scaled = np.exp(log_score - log_score.max(axis=-1, keepdims=True))
        return scaled / scaled.sum(axis=-1, keepdims=True)

    def gain(self, posterior):
        return binary_entropy(posterior @ self.p_yes) - posterior @ self.answer_entropy

    def graph_scores(self, posterior, asked):
        gain = self.gain(posterior)
        leaders = np.argsort(-posterior, axis=-1, kind="stable")[..., :5]
        adjacent = self.declared[leaders].any(axis=-2) & ~asked
        # Fall back to every eligible question after the local neighborhood is exhausted.
        return np.where(adjacent.any(axis=-1, keepdims=True) & ~adjacent, -np.inf, gain)


def demo(database, model, args):
    yes, no = set(args.yes), set(args.no)
    unknown = (yes | no) - model.question_index.keys()
    if yes & no or unknown:
        raise ValueError(f"Contradictory or ineligible evidence. Ineligible IDs: {sorted(unknown)}")
    asked = {model.question_index[evidence] for evidence in yes | no}
    log_score = model.log_prior.copy()
    for evidence in sorted(yes):
        log_score += model.log_yes[model.question_index[evidence]]
    for evidence in sorted(no):
        log_score += model.log_no[model.question_index[evidence]]
    posterior = model.posterior(log_score)
    if len(asked) == len(model.questions):
        raise ValueError("All eligible questions have been answered")
    mask = np.zeros(len(model.questions), dtype=bool)
    mask[list(asked)] = True
    scores = np.where(mask, -np.inf, model.graph_scores(posterior, mask))
    question_index = int(scores.argmax())
    evidence = model.questions[question_index]
    ranking = sorted(range(len(posterior)), key=lambda row: (-posterior[row], model.conditions[row]))[:5]
    graph_context = query(database, (ROOT / "queries/question-provenance.cypher").read_text(encoding="utf-8"), {
        "evidence": evidence,
    })
    return {
        "model": "DDXPlus synthetic case exercise",
        "answers": {"yes": sorted(yes), "no": sorted(no)},
        "next_question": {
            "evidence": evidence, "text": model.question_text[evidence],
            "expected_information_gain_bits": round(float(scores[question_index]), 6),
            "predicted_yes_probability": round(float(posterior @ model.p_yes[:, question_index]), 6),
        },
        "ranking": [
            {
                "condition": model.conditions[di],
                "model_probability": round(float(posterior[di]), 6),
                "training_probability_of_yes": round(float(model.p_yes[di, question_index]), 6),
                "declared_evidence_neighbor": bool(model.declared[di, question_index]),
            }
            for di in ranking
        ],
        "graph_context": graph_context,
    }


def fingerprint(row):
    return blake2b("\0".join(row.values()).encode("utf-8"), digest_size=16).digest()


def independent_cases(train, test, audit):
    train_rows = set()
    for row in patient_records(train):
        train_rows.add(fingerprint(row))
    seen = set()
    for row in patient_records(test):
        key = fingerprint(row)
        if key in train_rows:
            audit["training_overlaps_removed"] += 1
        elif key in seen:
            audit["repeated_test_rows_removed"] += 1
        else:
            seen.add(key)
            yield row


def unseen_profiles(train, test, model, audit):
    """Score each unambiguous test observation once, excluding observations seen in training."""
    bits = {evidence: 1 << index for evidence, index in model.question_index.items()}

    def profile(row):
        tokens = evidence_tokens(row)
        start = row["INITIAL_EVIDENCE"]
        initial = model.question_index.get(start, -1) if start in tokens else -1
        return initial, sum(bits.get(token, 0) for token in tokens)

    representatives = {}
    counts = {}
    ambiguous = set()
    for row in patient_records(test):
        key = profile(row)
        counts[key] = counts.get(key, 0) + 1
        first = representatives.setdefault(key, row)
        if first["PATHOLOGY"] != row["PATHOLOGY"]:
            ambiguous.add(key)
    seen = set()
    for row in patient_records(train):
        key = profile(row)
        if key in counts:
            seen.add(key)
    unseen = counts.keys() - seen
    audit.update({
        "test_rows": sum(counts.values()),
        "test_profiles": len(counts),
        "training_matched_test_rows": sum(counts[key] for key in seen),
        "unseen_test_rows": sum(counts[key] for key in unseen),
        "unseen_profiles": len(unseen),
        "unseen_profiles_with_conflicting_labels": len(ambiguous & unseen),
        "unseen_profiles_with_multiple_rows": sum(counts[key] > 1 for key in unseen),
        "scorable_profiles": len(unseen - ambiguous),
    })
    for key, row in representatives.items():
        if key in unseen and key not in ambiguous:
            yield row


def batches(records, model, limit):
    records = islice(records, limit)
    while True:
        cases = list(islice(records, 1536))
        if not cases:
            return
        answers = np.zeros((len(cases), len(model.questions)), dtype=bool)
        actual = np.array([model.condition_index[row["PATHOLOGY"]] for row in cases])
        initial = np.full(len(cases), -1, dtype=int)
        for index, row in enumerate(cases):
            evidence = evidence_tokens(row)
            for token in evidence & model.question_index.keys():
                answers[index, model.question_index[token]] = True
            start = model.question_index.get(row["INITIAL_EVIDENCE"], -1)
            if start >= 0 and answers[index, start]:
                initial[index] = start
        yield answers, actual, initial


def record_metrics(metrics, posterior, actual, hit5):
    rows = np.arange(len(actual))
    top1 = posterior.argmax(axis=1)
    correct = top1 == actual
    confidence = posterior[rows, top1]
    target_probability = posterior[rows, actual]
    metrics["top1_count"] += correct.sum()
    metrics["top5_count"] += hit5.sum()
    metrics["log_loss"] -= np.log(np.maximum(target_probability, 1e-15)).sum()
    metrics["brier"] += ((posterior ** 2).sum(axis=1) - 2 * target_probability + 1).sum()
    bucket = np.minimum((confidence * 10).astype(int), 9)
    for name, values in (("bin_count", None), ("bin_correct", correct), ("bin_confidence", confidence)):
        metrics[name] += np.bincount(bucket, weights=values, minlength=10)


def evaluate(model, limit, exclude_training_overlap, profile_unseen=False):
    metrics = {
        policy: {
            step: {
                "top1_count": 0, "top5_count": 0, "log_loss": 0.0, "brier": 0.0,
                "bin_count": np.zeros(10), "bin_correct": np.zeros(10), "bin_confidence": np.zeros(10),
            }
            for step in CHECKPOINTS
        }
        for policy in POLICIES
    }
    first_hits = {policy: np.zeros(CHECKPOINTS[-1] + 2, dtype=np.int64) for policy in POLICIES}
    rng = np.random.default_rng(20261210)
    size = 0
    starts = 0
    split_dir = ROOT / "data/raw/ddxplus"
    audit = {"training_overlaps_removed": 0, "repeated_test_rows_removed": 0}
    if profile_unseen:
        audit = {}
        records = unseen_profiles(split_dir / "train.csv", split_dir / "test.csv", model, audit)
    elif exclude_training_overlap:
        records = independent_cases(split_dir / "train.csv", split_dir / "test.csv", audit)
    else:
        records = patient_records(split_dir / "test.csv")
    for answers, actual, initial in batches(records, model, limit):
        rows = np.arange(len(actual))
        starts += (initial >= 0).sum()
        size += len(actual)
        for policy in POLICIES:
            asked = np.zeros_like(answers)
            log_score = np.broadcast_to(model.log_prior, (len(actual), len(model.conditions))).copy()
            initial_rows = rows[initial >= 0]
            asked[initial_rows, initial[initial_rows]] = True
            log_score[initial_rows] += model.log_yes[initial[initial_rows]]
            first = np.full(len(actual), CHECKPOINTS[-1] + 1)
            for step in range(CHECKPOINTS[-1] + 1):
                posterior = model.posterior(log_score)
                # Use the same tie order as the demo, whose condition IDs are sorted.
                target = posterior[rows, actual, None]
                higher = (posterior > target) | ((posterior == target) & (np.arange(len(model.conditions)) < actual[:, None]))
                hit5 = higher.sum(axis=1) < 5
                first[(first > CHECKPOINTS[-1]) & hit5] = step
                if step in CHECKPOINTS:
                    record_metrics(metrics[policy][step], posterior, actual, hit5)
                if step == CHECKPOINTS[-1]:
                    break
                if policy == "graph_aware":
                    scores = model.graph_scores(posterior, asked)
                elif policy == "adaptive":
                    scores = model.gain(posterior)
                elif policy == "fixed":
                    scores = np.broadcast_to(model.fixed_scores, asked.shape)
                else:
                    scores = rng.random(asked.shape)
                selected = np.where(asked, -np.inf, scores).argmax(axis=1)
                asked[rows, selected] = True
                log_score += np.where(answers[rows, selected, None], model.log_yes[selected], model.log_no[selected])
            first_hits[policy] += np.bincount(first, minlength=len(first_hits[policy]))

    if not size:
        raise ValueError("The held-out file had no rows")
    results = {}
    for policy in POLICIES:
        steps = {}
        for step, values in metrics[policy].items():
            steps[str(step)] = {
                "top1": float(values["top1_count"] / size),
                "top5": float(values["top5_count"] / size),
                "log_loss": float(values["log_loss"] / size),
                "multiclass_brier": float(values["brier"] / size),
                "ece_10_equal_width_bins": float(np.abs(values["bin_correct"] - values["bin_confidence"]).sum() / size),
            }
        hit_counts = first_hits[policy][:-1]
        results[policy] = {
            "checkpoints": steps,
            "first_top5_histogram": hit_counts.tolist(),
            "never_top5_within_budget": int(first_hits[policy][-1]),
            "mean_first_top5_step_among_hits": (
                float(hit_counts @ np.arange(len(hit_counts)) / hit_counts.sum()) if hit_counts.sum() else None
            ),
        }
    return {
        "held_out_cases": size,
        "cases_with_supported_initial_evidence": int(starts),
        "question_budget_excludes_initial_evidence": True,
        "seed": 20261210,
        "conditions": len(model.conditions),
        "eligible_questions": len(model.questions),
        "graph_aware_rule": "prefer unasked DDX_HAS_EVIDENCE neighbors of the five leading conditions",
        "exclude_training_overlap": exclude_training_overlap,
        "split": "profile-unseen" if profile_unseen else "exact-row-unseen" if exclude_training_overlap else "original",
        "test_row_audit": audit,
        "policies": results,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, default=DEFAULT_DATABASE)
    commands = parser.add_subparsers(dest="command", required=True)
    demo_args = commands.add_parser("demo")
    demo_args.add_argument("--yes", action="append", default=[])
    demo_args.add_argument("--no", action="append", default=[])
    benchmark = commands.add_parser("benchmark")
    benchmark.add_argument("--limit", type=int)
    benchmark.add_argument("--out", type=Path)
    splits = benchmark.add_mutually_exclusive_group()
    splits.add_argument("--exclude-training-overlap", action="store_true")
    splits.add_argument("--profile-unseen", action="store_true",
                        help="Score one case per unambiguous observable profile absent from training")
    args = parser.parse_args()
    if getattr(args, "limit", None) is not None and args.limit <= 0:
        parser.error("--limit must be positive")
    model = GraphModel(args.database)
    if args.command == "demo":
        result = demo(args.database, model, args)
    else:
        result = evaluate(model, args.limit, args.exclude_training_overlap, args.profile_unseen)
        if args.out:
            write_json(args.out, result)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
