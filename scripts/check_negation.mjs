// Run against the full demo with MEDGRAPH_PORT=... node --test scripts/check_negation.mjs
import assert from "node:assert/strict";
import test from "node:test";

const base = "http://127.0.0.1:" + Number(process.env.MEDGRAPH_PORT || 4178);
const question = "Does the patient have fever?";
async function post(path, body) {
  const response = await fetch(base + "/api/" + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.status, 200, data.error);
  return data;
}

function check(data, text, expected) {
  const values = Object.fromEntries(data.casePlan.observed.map(r => [r.label, r.value]));
  assert.deepEqual(values, expected, text);
  const answer = data.evidenceAnswer;
  assert.equal(answer.status, expected.Fever === "unknown" ? "insufficient" : "grounded", text);
  const state = { yes: "present", no: "absent", unknown: "uncertain" }[expected.Fever];
  assert.ok(answer.answer.endsWith("as " + state + "."), text);
  assert.ok(answer.citations.some(c => text.includes(c.excerpt)), text);
}

test("coordinated negatives do not seed a positive graph search in either reader", async () => {
  for (const text of [
    "Fever and cough are absent.",
    "She has neither fever nor cough.",
    "Fever and cough aren't present.",
    "No fever or cough present.",
  ]) {
    const asked = await post("ask", { text: text + " " + question });
    assert.equal(asked.kind, "case", text);
    assert.equal(asked.data.round, null, text);
    check(asked.data, text, { Fever: "no", Cough: "no" });
    check(await post("case", { action: "question", text, question }), text, { Fever: "no", Cough: "no" });
  }
  const list = "Fever, chills, and cough were absent.";
  check(await post("case", { action: "question", text: list, question }), list,
    { Fever: "no", Chills: "no", Cough: "no" });
});

test("contractions, postposed absence and negated presentation remain negative", async () => {
  for (const text of [
    "She hasn't had a fever.", "She hasn’t had a fever.", "Fever isn’t present.",
    "The patient does not present with fever.", "The patient is free of fever.",
    "Fever was ruled out.", "Fever denied.", "She never experienced fever.",
  ]) {
    check(await post("case", { action: "question", text, question }), text, { Fever: "no" });
  }
});

test("a new affirmative clause can still seed the search", async () => {
  for (const text of [
    "No fever but does have cough.", "Fever was ruled out. Cough persists.",
    "She denied fever and reports cough.", "No fever, cough present.",
  ]) {
    const data = await post("case", { action: "intake", text, question });
    check(data, text, { Fever: "no", Cough: "yes" });
    assert.equal(data.round.start.label, "Cough", text);
  }
  for (const text of ["No cough, fever present.", "She has no cough and has fever."]) {
    check(await post("case", { action: "question", text, question }), text, { Fever: "yes", Cough: "no" });
  }
});

test("uncertain, resolved or contradictory wording cannot ground a current positive", async () => {
  for (const text of [
    "Fever is unlikely.", "Fever may be present.", "Fever was not ruled out.",
    "Fever cannot be excluded.", "Fever has resolved.", "Fever present. No fever.",
  ]) {
    check(await post("case", { action: "question", text, question }), text, { Fever: "unknown" });
  }
});
