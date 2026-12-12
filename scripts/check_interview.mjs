// Run with node --test scripts/check_interview.mjs. No HTTP listener or network is needed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createInterview, nextQuestion } from "../demo/interview.mjs";
import { createPractice } from "../demo/practice.mjs";

const root = new URL("../", import.meta.url);
const samples = new URL("data/derived/practice-cases.json", root);
const cache = new Map();
function run(query) {
  if (cache.has(query)) return cache.get(query);
  const output = execFileSync(".tools/relate", [
    "query", "--database", "data/derived/medicine-demo.rl", "--read-only", "--json", "--max-rows", "0", query,
  ], { cwd: root, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, RELATE_TELEMETRY: "off" } });
  cache.set(query, { rows: JSON.parse(output).data });
  return cache.get(query);
}
const interview = createInterview(run);
const practice = createPractice(run, samples);

const reply = (round, value) => interview({
  initial: round.initial?.id,
  findings: round.findings,
  replies: [...round.history, { id: round.next.id, value }],
});
const scores = (round) => round.ranked.map(({ id, score }) => [id, score]);
const coughDetails = ["E_45", "E_77", "E_112", "E_166", "E_203"];

function standaloneQuestions(round) {
  const { rows } = run(round.model.queries.find(({ label }) => label === "Question links").cypher);
  const standalone = new Set(rows.filter(row => row.role === "symptoms" && row.history === false && row.details === 0)
    .map(({ evidence }) => evidence));
  assert.equal(standalone.size, round.model.standalone);
  return standalone;
}

test("a general round has no preselected symptoms or responses and reports the graph scope", async () => {
  const round = await interview({});
  assert.equal(round.initial, null);
  assert.equal(round.last, null);
  assert.deepEqual(round.findings, []);
  assert.deepEqual(round.history, []);
  assert.equal(round.model.conditions, 49);
  assert.equal(round.model.questions, 203);
  assert.equal(round.model.standalone, 93);
  assert.equal(round.model.followups, 92);
  assert.equal(round.model.cases, 1025602);
  assert.deepEqual(round.model.queries.map(({ label, rows }) => [label, rows]), [
    ["Question links", 549], ["Response counts", 49 * 203], ["Reviewed links", 12 + 9],
  ]);
  const reviewed = run(round.model.queries.find(q => q.label === "Reviewed links").cypher).rows;
  const subjects = new Map(reviewed.filter(row => row.term.startsWith("HP:")).map(row => [row.id, row.term]));
  assert.equal(subjects.size, 12);
  for (const [id, expected] of Object.entries({
    E_50:"HP:0000975", E_97:"HP:0033050", E_103:"HP:0000458", E_159:"HP:0007185", E_214:"HP:0030828",
  })) assert.equal(subjects.get(id), expected);
  assert.equal(round.supportedConditions, 49);
  assert.ok(round.next.gain > 0);
  assert.ok(Math.abs(round.ranked[0].score - round.ranked[0].count / round.model.cases) < 1e-10);
});

test("all starter paths with uncertain replies stay within the standalone symptom pool", async () => {
  const round = await interview({});
  const standalone = standaloneQuestions(round);
  for (const { id, term } of round.model.availableStarters) {
    let start = await interview({ initial: id });
    assert.notEqual(start.next.id, id);
    assert.ok(start.next.gain > 0 && start.next.gain <= 1);
    assert.ok(start.supportedConditions > 0);
    if (term) assert.deepEqual(await interview({ initial: term }), start);
    while (start.next) {
      for (const { id: candidate } of [start.next, ...start.next.contenders]) {
        assert.ok(standalone.has(candidate), `${id} offered a non-standalone symptom: ${candidate}`);
        assert.ok(!["E_129", "E_202"].includes(candidate), `${id} offered ${candidate}`);
        if (id !== "E_201" && id !== "E_45") assert.ok(!coughDetails.includes(candidate), `${id} offered cough detail ${candidate}`);
      }
      start = await reply(start, "unknown");
    }
    assert.equal(start.history.length, start.limit);
  }
});

test("cough skips advance by gain without changing weights", async () => {
  const start = await interview({ initial: "E_201" });
  const contenders = start.next.contenders;
  assert.equal(start.next.candidateCount, 15);
  assert.equal(start.next.local, true);
  assert.deepEqual(start.next.linked, ["Bronchitis", "Pneumonia"]);
  assert.equal(start.next.sourceText, "Are you experiencing shortness of breath or difficulty breathing in a significant way?");
  assert.deepEqual(contenders.map(({ id }) => id), ["E_66", "E_77", "E_97"]);
  assert.equal(start.next.gain, contenders[0].gain);
  assert.ok(contenders[0].gain > contenders[1].gain && contenders[1].gain > contenders[2].gain);
  assert.ok(contenders.every(({ label, text }) => label && text.endsWith("?")));
  let round = start;
  for (const id of ["E_66", "E_77", "E_97"]) {
    assert.equal(round.next.id, id);
    const previous = round;
    round = await reply(round, "unknown");
    assert.deepEqual(scores(round), scores(start));
    assert.equal(round.next.candidateCount, previous.next.candidateCount - 1);
    assert.equal(round.last.value, "unknown");
  }
});

test("branch previews, rank movement and undo agree with replay", async () => {
  const start = await interview({ initial: "E_201" });
  const [yes, no] = await Promise.all(["yes", "no"].map((value) => reply(start, value)));
  for (const [value, branch] of [["yes", yes], ["no", no]]) {
    const lead = branch.ranked[0];
    const previousIndex = start.ranked.findIndex(({ id }) => lead.id === id);
    assert.ok(previousIndex >= 0);
    assert.equal(lead.previousRank, previousIndex + 1);
    assert.equal(lead.previousScore, start.ranked[previousIndex].score);
    assert.equal(lead.lastObservedYes, start.ranked[previousIndex].observedYes);
    assert.equal(lead.name, start.next[value]);
    assert.equal(lead.score, start.next.alternatives[value].score);
  }
  assert.notEqual(yes.ranked[0].id, no.ranked[0].id);
  assert.notEqual(yes.next.id, no.next.id);
  assert.ok(yes.ranked[0].previousRank > 1);
  const further = await reply(yes, "no");
  assert.deepEqual(await interview({ initial: start.initial.id, replies: further.history.slice(0, -1) }), yes);
});

test("pinned cross-source counts and contradictory evidence stay visible despite smoothing", async () => {
  const vision = await interview({ initial: "HP:0000651" });
  const lead = vision.ranked[0];
  assert.deepEqual([lead.term, lead.lastObservedYes, lead.count], ["MONDO:0009688", 13882, 18566]);
  assert.equal(vision.supportedConditions, 1);
  const conflict = await interview({ initial: "HP:0000651", findings: [{ id: "HP:0012735", value: "yes" }] });
  assert.equal(conflict.supportedConditions, 0);
  assert.ok(conflict.ranked.every((row) => row.unsupported));
  assert.equal(conflict.next.local, false);
  assert.deepEqual(conflict.next.linked, []);
});

test("follow-ups with prerequisites require known positive evidence", async () => {
  for (const value of ["no", "unknown"]) {
    let round = await interview({ findings: [{ id: "E_201", value }] });
    while (round.next) {
      assert.ok(round.next.contenders.every(({ id }) => !coughDetails.includes(id)));
      round = await reply(round, "unknown");
    }
    assert.equal(round.history.length, round.limit);
  }
  const blood = await interview({ initial: "E_45" });
  assert.equal(blood.next.id, "E_77");
  assert.ok(blood.next.contenders.every(({ id }) => id !== "E_201"));
  for (const [detail, prerequisite] of [["E_90", "E_84"], ["E_150", "E_13"]]) {
    const model = { standalone: new Set([detail]), questions: new Map([[detail, { id: detail }]]) };
    assert.equal(nextQuestion(model, [], new Map()), null);
    assert.equal(nextQuestion(model, [], new Map([[prerequisite, "no"]])), null);
    assert.equal(nextQuestion(model, [], new Map([[prerequisite, "unknown"]])), null);
    assert.equal(nextQuestion(model, [], new Map([[prerequisite, "yes"]])).id, detail);
  }
});

test("bundled fictional cases finish without repeats and match practice weights for the same answers", async () => {
  const standalone = standaloneQuestions(await interview({}));
  for (const { id: caseId, initial, positive, condition } of JSON.parse(await readFile(samples))) {
    let round = await interview({ initial });
    const asked = new Set([initial]);
    while (round.next) {
      const { id } = round.next;
      assert.ok(!asked.has(id));
      assert.ok(standalone.has(id) && !["E_129", "E_202"].includes(id), `${caseId} offered ${id}`);
      if (coughDetails.includes(id)) assert.ok(["E_201", "E_45"].some(key => asked.has(key) && positive.includes(key)));
      asked.add(id);
      round = await reply(round, positive.includes(id) ? "yes" : "no");
    }
    assert.equal(round.history.length, round.limit);
    assert.equal(round.reason, "limit");
    if (initial === "E_201") assert.equal(round.ranked[0].id, condition);
    assert.equal(round.ranked[0].observedYes, null);
    // The interview can skip redundant prompts, but only actual answers should affect weights.
    const url = new URL(`http://localhost/api/practice/round?case=${caseId}`);
    for (const { id, value } of round.history) url.searchParams.append(value, id);
    const sameAnswers = await practice(url);
    assert.deepEqual(sameAnswers.ranked.map((row) => row.name), round.ranked.map((row) => row.name));
    sameAnswers.ranked.forEach(({ score }, i) => assert.ok(Math.abs(score - round.ranked[i].score) < 1e-10));
  }
});

test("the original practice game still ranks each fixture's recorded label first after eight answers", async () => {
  for (const { id, condition, positive } of JSON.parse(await readFile(samples))) {
    const url = new URL(`http://localhost/api/practice/round?case=${id}`);
    for (let i = 0; i < 8; i++) {
      const { next } = await practice(url);
      url.searchParams.append(positive.includes(next.id) ? "yes" : "no", next.id);
    }
    url.searchParams.set("reveal", "1");
    const { reveal } = await practice(url);
    assert.equal(reveal.rank, 1, condition);
  }
});

test("reject unknown or stale replies, invalid starters and histories past the limit", async () => {
  const start = await interview({});
  const answer = { id: start.next.id, value: "no" };
  for (const body of [
    null, [], { initial: "HP:0000952" }, { replies: null }, { replies: [null] },
    { replies: [{ ...answer, value: "maybe" }] }, { replies: [answer, answer] },
    { replies: Array(start.limit + 1).fill(answer) },
  ]) await assert.rejects(interview(body), RangeError);
});

test("reviewed case findings seed one interview, including absence and uncertainty", async () => {
  const base = await interview({initial:"HP:0012735"});
  const withFever = await interview({initial:"HP:0012735",findings:[
    {id:"HP:0001945",value:"yes"},{id:"HP:0002094",value:"no"}]});
  assert.notDeepEqual(scores(base),scores(withFever));
  const equivalent = await interview({initial:"E_201",findings:[
    {id:"E_91",value:"yes"},{id:"E_66",value:"no"}]});
  assert.deepEqual(equivalent,withFever);
  assert.ok(!["E_201","E_91","E_66"].includes(withFever.next.id));
  const unknown = await interview({initial:"E_201",findings:[{id:"E_91",value:"unknown"}]});
  assert.deepEqual(scores(unknown),scores(base));
  for (const findings of [[{id:"E_201",value:"no"}],[{id:"E_999",value:"yes"}],[{id:"E_91",value:"maybe"}]]) {
    await assert.rejects(interview({initial:"E_201",findings}),RangeError);
  }
});
