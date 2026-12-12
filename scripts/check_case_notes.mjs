// Run against a local MedGraph server with the teaching or research graph.
import assert from "node:assert/strict";
import test from "node:test";
import { completedYears, readCaseAge, readCaseVitals } from "../demo/case-vitals.mjs";

const base = "http://127.0.0.1:" + Number(process.env.MEDGRAPH_PORT || 4178);
const text = "67-year-old with cough, fever and shortness of breath. History of COPD and type 2 diabetes.\n"
  + "Vitals: BP 138/84 mmHg; pulse 102 bpm; RR 24/min; SpO₂ 93%; temp 38.2°C; weight 75 kg.";

async function post(data, status = 200) {
  const response = await fetch(base + "/api/case", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify(data),
  });
  const body = await response.json();
  assert.equal(response.status, status, body.error);
  return body;
}

test("labeled measurements preserve what was written and keep repeat readings", () => {
  const byId = Object.fromEntries(readCaseVitals(text + " BP 132 over 76 mm Hg. Goal BP 120/80. Mother's pulse 65.")
    .map(({ id, readings }) => [id, readings]));
  assert.deepEqual(byId["blood-pressure"].map(({ value, unit }) => [value, unit]), [["138/84", "mmHg"], ["132/76", "mm Hg"]]);
  assert.deepEqual(byId.pulse.map(({ value }) => value), ["102"]);
  assert.equal(byId.oxygen[0].excerpt, "SpO₂ 93%");
  assert.equal(byId.temperature[0].unit, "°C");
  assert.equal(byId["respiratory-rate"][0].value, "24");
  assert.equal(byId.weight[0].value, "75");
  assert.deepEqual(readCaseVitals("Cough for 5 days. Temperature unknown. T: 25. BP missing."), []);
  assert.deepEqual(readCaseAge("8‑month‑old with cough"), { age: 8, ageUnit: "months", ageExcerpt: "8‑month‑old" });
  assert.deepEqual(readCaseAge("Patient age: 2 weeks"), { age: 2, ageUnit: "weeks", ageExcerpt: "age: 2 weeks" });
  assert.equal(completedYears(8, "weeks"), 0);
  assert.equal(readCaseAge("Cough for 2 months. The 32-year-old mother reports it.").age, null);
});

test("review separates history from current findings and excludes HPO modifiers", async () => {
  for (const [side, separator] of [["right", " "], ["right-sided", "\n"]]) {
    const text = ["A 58-year-old with shortness of breath, productive cough and " + side + " pleuritic chest pain.",
      "Past medical history: type 2 diabetes.", "Pleural effusion."].join(separator);
    const { casePlan } = await post({ action: "review", text });
    assert.deepEqual(casePlan.observed.map(({ id }) => id), ["HP:0002094", "HP:0031245", "HP:0033771", "HP:0002202"]);
    assert.deepEqual(casePlan.history.map(({ id, wording }) => [id, wording]), [["MONDO:0005015", "type 2 diabetes"]]);
  }
  const { casePlan } = await post({ action: "review", text: "Past medical history:\nType 2 diabetes\nSymptoms: Right, left, productive cough." });
  assert.deepEqual(casePlan.observed.map(({ id }) => id), ["HP:0031245"]);
  assert.deepEqual(casePlan.history.map(({ id }) => id), ["MONDO:0005015"]);
});

test("a broader term gets its own status only when mentioned separately", async () => {
  const { casePlan } = await post({ action: "review", text: "Productive cough but no cough." });
  assert.deepEqual(casePlan.observed.map(({ id, value, wording }) => [id, value, wording]), [
    ["HP:0031245", "yes", "Productive cough"], ["HP:0012735", "no", "no cough"],
  ]);
});

test("reviewed measurements stay separate from graph findings and follow-ups", async () => {
  const review = await post({ action: "review", text });
  assert.equal(review.casePlan.age, 67);
  assert.equal(review.casePlan.vitals.length, 6);
  assert.ok(review.casePlan.observed.some(({ label, value }) => label === "Cough" && value === "yes"));
  assert.ok(review.casePlan.observed.every(({ label }) => !/pressure|rate|oxygen saturation/i.test(label)));

  const reviewed = { includeAge: true, includeVitals: ["blood-pressure", "pulse"],
    items: [...review.casePlan.observed, ...review.casePlan.history].map(({ id, value }) => ({ id, value })) };
  const baseRequest = { action: "intake", text, reviewed };
  const { casePlan, round } = await post(baseRequest);
  assert.deepEqual(casePlan.vitals.map(({ id }) => id), reviewed.includeVitals);
  assert.ok(round.count && round.options.length >= 2);
  assert.deepEqual(round.next, round.options[0]);
  assert.ok(round.matches.every(({ source, evidence }) => source && evidence.length &&
    evidence.every(({ source: origin, line }) => source === origin && Number.isInteger(line))));
  const option = round.options[1];
  assert.equal(option.yes + option.no + option.conflict, round.count);
  assert.equal(option.explicitNo + option.unrecorded, option.no);

  for (const [value, count] of [["yes", option.yes], ["no", option.no], ["unknown", round.count]]) {
    const result = await post({ ...baseRequest, replies: [{ id: option.id, value }] });
    assert.equal(result.round.count, count);
    assert.equal(result.round.previousStep.id, option.id);
    assert.ok(!result.round.options.some(({ id }) => id === option.id));
  }
  await post({ ...baseRequest, replies: [{ id: "HP:9999999", value: "yes" }] }, 400);
  await post({ ...baseRequest, reviewed: { ...reviewed, includeVitals: ["unknown-reading"] } }, 400);

  const measurementsOnly = await post({ action: "intake", text: "Age 52.\nPMH: Diabetes mellitus\nVital signs: BP 134/84; HR 91 bpm." });
  assert.equal(measurementsOnly.round, null);
  assert.equal(measurementsOnly.casePlan.vitals.length, 2);
});

test("the Bazex edema and milia example does not pool source records", async () => {
  const observations = async (text) => post({ action: "intake", text: "Symptoms: " + text });
  const split = await observations("Edema, Milia.");
  assert.equal(split.casePlan.observed.length, 2);
  assert.equal(split.round.count, 0);
  const together = await observations("Edema, Anemia.");
  assert.ok(together.round.count > 0);
  assert.ok(together.round.matches.every(({ source, evidence }) => evidence.length === 2 &&
    evidence.every((row) => row.source === source && row.qualifier === null)));
  const partial = await observations("Edema, Anemia, Milia.");
  assert.equal(partial.round.count, 0);
  assert.ok(partial.partialMatches.length && partial.partialMatches.every(({ source, matched }) => source &&
    matched.length === 2 && matched.includes("Edema") && matched.includes("Anemia")));
});

test("the research edition can match a public reference even with zero HPO rows", async () => {
  const text = "A young adult develops sharp chest pain after a respiratory illness. It worsens with inspiration and lying flat and improves on leaning forward. The ECG shows widespread concave ST elevation and PR depression.";
  const { round, publicTopics } = await post({ action: "intake", text });
  assert.equal(round.count, 0);
  const { bundle } = await (await fetch(base + "/api/replay")).json();
  if (bundle.starter) assert.deepEqual(publicTopics, []);
  else assert.ok(publicTopics.some(({ id, title, url }) => id === "MONDO:0005904" && title === "Diagnosis of acute pericarditis" && url.startsWith("https://")));
});
