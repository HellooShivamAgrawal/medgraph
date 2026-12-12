import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const base = "http://127.0.0.1:" + Number(process.env.MEDGRAPH_PORT || 4178);
const index = JSON.parse(await readFile(new URL("../data/raw/openfda/selected-label-sections.json", import.meta.url), "utf8"));

async function request(path, options) {
  const response = await fetch(base + path, options);
  const body = await response.json();
  assert.equal(response.status, 200, body.error);
  return body;
}

const record = id => request("/api/connections?" + new URLSearchParams({ id }));
const ask = text => request("/api/ask", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }),
});

test("label sections and tables reproduce the pinned product's complete archived text", async () => {
  for (const [id, rx, route, setId] of [
    ["DRUGBANK:DB00316", "RXNORM:161", "INTRAVENOUS", "dc42ab17-cd30-4d1a-e053-2995a90a86ea"],
    ["DRUGBANK:DB00982", "RXNORM:6064", "ORAL", "9f1c8971-c6dc-4708-848b-5cee50b6c32a"],
    ["RXNORM:29046", "RXNORM:29046", "ORAL", "3451292b-7867-4dc2-afaa-da66b4016017"],
  ]) {
    const data = await record(id);
    const section = data.sections.find(({ key }) => key === "label");
    assert.ok(section, id);
    const documents = index.filter(row => row.rx === rx);
    assert.equal(section.label.id, setId);
    assert.equal(section.label.route, route);
    assert.equal(section.label.ingredientId, rx);
    assert.equal(section.label.version, documents[0].version);
    assert.equal(section.label.date.replaceAll("-", ""), documents[0].date);
    assert.equal(section.label.part, documents[0].part);
    assert.equal(section.label.record, documents[0].record);
    assert.deepEqual(Object.fromEntries(section.items.map(({ field, detail }) => [field, detail])),
      Object.fromEntries(documents.map(({ field, values }) => [field, values.join("\n")])), id);
    assert.ok(section.items.some(({ field }) => field === "dosage_and_administration"));
    if (route === "ORAL") assert.ok(section.items.some(({ field }) => field.endsWith("_table")));
    assert.ok(section.items.every(item => item.locator.includes(setId) && item.url.endsWith(setId)));
  }
});

test("specific label requests open the source section without answering dosing decisions", async () => {
  for (const [phrase, field] of [
    ["isotretinoin dosage", "dosage_and_administration"],
    ["What are the side effects of isotretinoin?", "adverse_reactions"],
    ["Contraindications of isotretinoin", "contraindications"],
    ["paediatric use of isotretinoin", "pediatric_use"],
    ["Isotretinoin warnings", "warnings_and_cautions"],
  ]) {
    assert.deepEqual(await ask(phrase), { kind: "record", id: "DRUGBANK:DB00982", section: "label", field });
  }
  const intended = await ask("Dose of paracetamol");
  assert.deepEqual(intended, { kind: "record", id: "DRUGBANK:DB00316", section: "label", field: "dosage_and_administration" });
  const decision = await ask("How much paracetamol should I take?");
  assert.equal(decision.kind, "case");
  assert.equal(decision.data.evidenceAnswer.status, "insufficient");
  assert.deepEqual(decision.data.evidenceAnswer.citations, []);

  const ambiguous = await ask("APAP dosage");
  assert.equal(ambiguous.kind, "choices");
  assert.ok(ambiguous.subjects.some(row => row.id === "MONDO:0012579"));
});
