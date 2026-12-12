// Replay the production interview against synthetic TEST profiles. No HTTP server needed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterview, nextQuestion } from "../demo/interview.mjs";
import { buildModel, conditionTitle, rankCase } from "../demo/practice.mjs";

const root = new URL("../", import.meta.url);
const snapshot = new URL("demo/interview-evaluation.json", root);
const cache = new Map();
function run(query) {
  if (!cache.has(query)) {
    const output = execFileSync(".tools/relate", [
      "query", "--database", "data/derived/medicine-demo.rl", "--read-only", "--json", "--max-rows", "0", query,
    ], { cwd: root, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, RELATE_TELEMETRY: "off" } });
    cache.set(query, { rows: JSON.parse(output).data });
  }
  return cache.get(query);
}

// Use the importer's CSV and evidence decoders. Group by all modeled binary answers,
// ignoring the starter, demographics, diagnosis and non-binary fields for overlap.
const selectProfiles = String.raw`
import json, sys
from pathlib import Path
sys.path.insert(0, 'scripts')
from ddxplus import evidence_tokens, patient_records
from fetch_sources import digest

questions, starters, hashes = json.load(sys.stdin)
base = Path('data/raw/ddxplus')
for split in ('train.csv', 'test.csv'):
    if digest(base / split) != hashes['ddxplus/' + split]:
        raise ValueError('Raw split differs from the loaded training graph: ' + split)
bits = {key: 1 << index for index, key in enumerate(questions)}
def profile(tokens):
    return sum(bits.get(token, 0) for token in tokens)

profiles, conflicting = {}, set()
for test_rows, row in enumerate(patient_records(base / 'test.csv'), 1):
    tokens = evidence_tokens(row)
    key = profile(tokens)
    initial = row['INITIAL_EVIDENCE']
    label = row['PATHOLOGY']
    entry = profiles.setdefault(key, [label, None])
    if entry[0] != label:
        conflicting.add(key)
    if entry[1] is None and initial in starters and initial in tokens:
        entry[1] = initial

total = len(profiles)
for train_rows, row in enumerate(patient_records(base / 'train.csv'), 1):
    profiles.pop(profile(evidence_tokens(row)), None)
training = total - len(profiles)
ambiguous = len(profiles)
for key in conflicting:
    profiles.pop(key, None)
ambiguous -= len(profiles)
examples = len(profiles)
for case in json.loads(Path('data/derived/practice-cases.json').read_text()):
    profiles.pop(profile(set(case['positive'])), None)
examples -= len(profiles)
eligible = [[initial, label, [id for id, bit in bits.items() if key & bit]]
            for key, (label, initial) in profiles.items() if initial is not None]
audit = dict(trainRows=train_rows, testRows=test_rows, uniqueProfiles=total,
             trainingMatches=training, conflicting=ambiguous, practice=examples,
             unsupportedStarter=len(profiles)-len(eligible))
print(json.dumps([audit, eligible]))
`;

const model = await buildModel(run);
const interview = createInterview(run);
const { limit, model: info } = await interview({});
const starters = info.availableStarters.map(({ id }) => id);
assert.equal(limit, 8);
const checkpoints = [0, 1, 4, 8];
const policies = ["adaptive", "fixed", "frozen"];

// Precommit both baselines before reading TEST. A starter occupying one slot
// in the global order is skipped, so reserve one extra question.
const prior = rankCase(model, new Map());
const globalAnswers = new Map();
for (let i = 0; i <= limit; i++) {
  const next = nextQuestion(model, prior, globalAnswers);
  assert.ok(next && !globalAnswers.has(next.id));
  globalAnswers.set(next.id, "unknown");
}
const globalOrder = [...globalAnswers.keys()];
const frozenOrders = new Map();
for (const initial of starters) {
  const replies = [];
  for (let i = 0; i < limit; i++) {
    const { next } = await interview({ initial, replies });
    replies.push({ id: next.id, value: "unknown" });
  }
  frozenOrders.set(initial, replies.map(({ id }) => id));
}

const files = run(`MATCH (s:SourceRelease) WHERE s.id IN ['ddxplus/train.csv', 'ddxplus/test.csv']
  RETURN s.id AS id, s.sha256 AS hash`).rows;
const hashes = Object.fromEntries(files.map(({ id, hash }) => [id, hash]));
const [audit, cases] = JSON.parse(execFileSync("python3", ["-c", selectProfiles], {
  cwd: root, input: JSON.stringify([[...model.questions.keys()], starters, hashes]), maxBuffer: 16 * 1024 * 1024,
}));
assert.equal(audit.trainRows, info.cases);
assert.equal(cases.length + audit.trainingMatches + audit.conflicting + audit.practice + audit.unsupportedStarter,
  audit.uniqueProfiles);
assert.ok(cases.length >= 500);

// Cache by observable history only. Neither the target label nor future answers
// reach the production selector. Fixed policies update the identical ranking model.
const histories = new Map();
async function replay(policy, initial, positive) {
  const order = policy === "frozen" ? frozenOrders.get(initial) : globalOrder.filter((id) => id !== initial);
  const answers = new Map([[initial, "yes"]]);
  const replies = [];
  const trajectory = [];
  let key = policy + "/" + initial;
  for (let step = 0; step <= limit; step++) {
    if (!histories.has(key)) {
      if (policy === "adaptive") {
        const round = await interview({ initial, replies });
        histories.set(key, { top: round.ranked.map(({ id }) => id), next: round.next?.id });
      } else {
        const ranked = rankCase(model, answers);
        histories.set(key, { top: ranked.slice(0, 5).map(({ condition }) => condition.id), next: order[step] });
      }
    }
    const { top, next } = histories.get(key);
    if (checkpoints.includes(step)) trajectory.push(top);
    if (step === limit) break;
    assert.ok(next && !answers.has(next));
    const value = positive.has(next) ? "yes" : "no";
    answers.set(next, value);
    replies.push({ id: next, value });
    key += "/" + next + "=" + value;
  }
  return trajectory;
}

const counts = () => ({ top1: 0, top5: 0 });
const results = checkpoints.map((step) => ({ step, ...Object.fromEntries(policies.map((name) => [name, counts()])) }));
const byCondition = new Map();
const hit = (row, top, target) => {
  row.top1 += Number(top[0] === target);
  row.top5 += Number(top.includes(target));
};
const paired = { gained: 0, lost: 0, adaptiveOnly: 0, fixedOnly: 0 };
for (const [initial, target, yes] of cases) {
  const positive = new Set(yes);
  assert.ok(positive.has(initial));
  const paths = await Promise.all(policies.map((name) => replay(name, initial, positive)));
  const [adaptive, fixed, frozen] = paths;
  assert.deepEqual(adaptive[0], fixed[0]);
  assert.deepEqual(adaptive[1], frozen[1]);
  for (const [i, step] of results.entries()) {
    policies.forEach((name, j) => hit(step[name], paths[j][i], target));
  }
  const start = adaptive[0][0] === target;
  const end = adaptive.at(-1)[0] === target;
  const baseline = fixed.at(-1)[0] === target;
  if (!start && end) paired.gained++;
  if (start && !end) paired.lost++;
  if (end && !baseline) paired.adaptiveOnly++;
  if (!end && baseline) paired.fixedOnly++;
  if (!byCondition.has(target)) {
    byCondition.set(target, { id: target, name: conditionTitle(target), count: 0, ...counts(),
      initial: counts(), fixed: counts(), frozen: counts() });
  }
  const group = byCondition.get(target);
  group.count++;
  hit(group, adaptive.at(-1), target);
  hit(group.initial, adaptive[0], target);
  hit(group.fixed, fixed.at(-1), target);
  hit(group.frozen, frozen.at(-1), target);
}

const final = results.at(-1);
assert.equal(paired.gained - paired.lost, final.adaptive.top1 - results[0].adaptive.top1);
assert.equal(paired.adaptiveOnly - paired.fixedOnly, final.adaptive.top1 - final.fixed.top1);
for (const name of policies) {
  for (const metric of ["top1", "top5"]) {
    const total = [...byCondition.values()].reduce((sum, g) => sum + (name === "adaptive" ? g : g[name])[metric], 0);
    assert.equal(total, final[name][metric]);
  }
}
const snapshotData = {
  version: 2, count: cases.length, conditions: info.conditions, starters: starters.length,
  representedStarters: new Set(cases.map(([initial]) => initial)).size,
  questions: info.questions, standalone: info.standalone, followups: info.followups,
  audit, checkpoints: results, paired,
  byCondition: [...byCondition.values()].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id)),
  fixedOrder: globalOrder, hashes,
  cohortSha256: createHash("sha256").update(JSON.stringify(cases)).digest("hex"),
  notes: [
    "These synthetic DDXPlus TEST profiles have a supported starting symptom. No training row shares their full binary answer pattern.",
    "Each checkpoint counts the recorded label in first place and in the first five. The starting symptom costs no follow-up.",
    `Profile selection uses all ${info.questions} modeled binary fields. The selector can ask ${info.followups} of the ${info.standalone} standalone current-symptom questions. One prompt has conflicting source translations and is excluded.`,
    "All three policies use the same follow-up selector. Fixed holds the training prior constant. Frozen chooses an order for each starting symptom. Adaptive reselects after each answer.",
    "Missing evidence counts as No in this simulation. No uncertain replies were simulated. These scores cannot establish clinical accuracy.",
  ],
};
if (process.argv.includes("--check")) {
  assert.deepEqual(snapshotData, JSON.parse(readFileSync(snapshot)));
} else {
  writeFileSync(snapshot, JSON.stringify(snapshotData, null, 2) + "\n");
}
console.log(JSON.stringify({ count: cases.length, audit, checkpoints: results, paired }, null, 2));
