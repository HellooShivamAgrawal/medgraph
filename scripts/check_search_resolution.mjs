import assert from "node:assert/strict";
import test from "node:test";

const base = "http://127.0.0.1:" + Number(process.env.MEDGRAPH_PORT || 4178);
const acetaminophen = "DRUGBANK:DB00316";
const poisoning = "MONDO:0018741";
const bloodTest = "HP:0410283";

async function request(path, options) {
  const response = await fetch(base + path, options);
  const body = await response.json();
  assert.equal(response.status, 200, body.error);
  return body;
}

const search = (q, offset = 0) => request("/api/search?" + new URLSearchParams({ q, offset }));
const ask = text => request("/api/ask", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }),
});
const packIds = result => result.packs.map(({ id }) => id);

test("reviewed medicine names find the same canonical record and packs", async () => {
  const [alias, canonical, next, nextCanonical] = await Promise.all([
    search("Paracetamol"), search("acetaminophen"), search("Paracetamol", 25), search("acetaminophen", 25),
  ]);
  for (const result of [alias, canonical]) {
    assert.equal(result.exact, acetaminophen);
    assert.equal(result.subjects[0].id, acetaminophen);
    assert.equal(result.subjects[0].type, "medicine");
    assert.equal(result.subjects.filter(row => row.id === acetaminophen).length, 1);
    assert.ok(result.total > 25);
  }
  assert.equal(alias.subjects[0].alias, "Paracetamol");
  assert.match(alias.subjects[0].aliasSource.locator, /Drug code 1664.*Paracetamol\/Acetaminophen/);
  assert.equal(alias.total, canonical.total);
  assert.deepEqual(packIds(alias), packIds(canonical));
  assert.deepEqual(packIds(next), packIds(nextCanonical));
  assert.equal(new Set([...packIds(alias), ...packIds(next)]).size, alias.total);

  const amox = await search("Amoxycillin");
  assert.equal(amox.exact, "DRUGBANK:DB01060");
  assert.match(amox.subjects[0].aliasSource.locator, /drug code 45/);
  assert.deepEqual(packIds(amox), packIds(await search("amoxicillin")));

  for (const phrase of ["Paracetamol", "What is acetaminophen?", "Tell me about paracetamol."]) {
    const result = await ask(phrase);
    assert.equal(result.kind, "record", phrase);
    assert.equal(result.id, acetaminophen, phrase);
  }
  const prices = await ask("Which strengths are available for Paracetamol?");
  assert.equal(prices.id, acetaminophen);
  assert.equal(prices.section, "packs");
});

test("named conditions, exact identifiers, and ambiguous terms retain their own outcomes", async () => {
  for (const [query, id] of [
    ["RXNORM:161", "RXNORM:161"], ["DB00316", acetaminophen], ["PMBI:1664", "PMBI:1664"],
    ["Paracetamol poisoning", poisoning], ["acetaminophen poisoning", poisoning],
    ["Positive blood paracetamol test", bloodTest],
  ]) {
    assert.equal((await search(query)).exact, id, query);
    assert.equal((await ask(query)).id, id, query);
  }

  const abbreviation = await search("APAP");
  assert.equal(abbreviation.exact, null);
  assert.equal(abbreviation.subjects[0].id, acetaminophen);
  assert.match(abbreviation.subjects[0].aliasSource.url, /cancer\.gov/);
  assert.ok(abbreviation.subjects.some(row => row.id === "MONDO:0012579" && row.alias === "APAP"));
  assert.equal((await ask("APAP")).kind, "choices");
  assert.notEqual((await ask("APAP and rash")).kind, "connections");

  const conflict = await search("lisinopril");
  assert.equal(conflict.exact, null);
  assert.ok(conflict.subjects.some(row => row.id === "DRUGBANK:DB00722"));
  assert.ok(conflict.subjects.some(row => row.id === "RXNORM:29046"));
});

test("every split Wikidata pair stays separate in search and in both directions of evidence retrieval", async () => {
  const { groups } = await request("/api/audit");
  const pairs = groups.find(g => g.key === "conflict").rows;
  assert.equal(pairs.length, 36, "pinned research snapshot");
  const record = id => request("/api/connections?" + new URLSearchParams({ id }));
  const rxEvidence = ["label", "packs", "reactions"];
  const direct = ["indications", "contraindications", "offLabel"];
  const primeEvidence = [...direct, "grouped"];
  const has = (result, keys) => result.sections.some(s => keys.includes(s.key) && s.items.length);
  let contentOnBothSides = 0, labelAndDirectResearch = 0;
  for (const { rx, rxName, drug, rxItem, drugItem } of pairs) {
    assert.ok(rxItem && drugItem && rxItem !== drugItem, rx);
    const [result, ingredient, research] = await Promise.all([search(rxName), record(rx), record(drug)]);
    assert.equal(result.exact, null, rxName);
    for (const id of [rx, drug]) assert.ok(result.subjects.some(row => row.id === id), id);
    assert.deepEqual(ingredient.subject.ids, [rx]);
    assert.deepEqual(research.subject.ids, [drug]);
    assert.equal(ingredient.subject.conflict, drug);
    assert.equal(research.subject.conflict, rx);
    assert.ok(!has(ingredient, primeEvidence), rx);
    assert.ok(!has(research, rxEvidence), drug);
    if (has(ingredient, rxEvidence) && has(research, primeEvidence)) contentOnBothSides++;
    if (has(ingredient, ["label"]) && has(research, direct)) labelAndDirectResearch++;
  }
  // An empty response would pass only the isolation checks. Also count
  // the distinct pairs whose evidence a name-only merge would pool.
  assert.equal(contentOnBothSides, 30);
  assert.equal(labelAndDirectResearch, 25);
});

test("partial, misspelled and product queries never auto-open an ingredient or listing", async () => {
  const partial = await search("Parac");
  assert.equal(partial.exact, null);
  assert.ok(partial.subjects.some(row => row.id === acetaminophen));
  const typo = await search("paracetmol");
  assert.equal(typo.exact, null);
  assert.ok(typo.spelling && typo.subjects.some(row => row.id === acetaminophen));
  assert.equal((await ask("paracetmol")).kind, "choices");
  assert.equal((await search("Tylenol")).exact, null);

  const brand = await ask("DOLAMIDE 100/325 MG");
  assert.equal(brand.kind, "choices");
  assert.ok(brand.packs.some(row => /DOLAMIDE/i.test(row.name)));
});

test("alias evidence supports a co-report question without answering a dosing question", async () => {
  for (const text of ["paracetamol and rash", "paracetamol rash", "Were rash and paracetamol reported together?"]) {
    const result = await ask(text);
    assert.equal(result.kind, "connections", text);
    assert.deepEqual(new Set(result.entities.map(row => row.id)), new Set([acetaminophen, "HP:0000988"]));
    const report = result.paths.find(path => path.source === "FDA AEMS");
    assert.match(report.detail, /cannot establish cause/);
  }
  const dose = await ask("How much paracetamol should I take?");
  assert.equal(dose.kind, "case");
  assert.equal(dose.data.evidenceAnswer.status, "insufficient");
  assert.deepEqual(dose.data.evidenceAnswer.citations, []);
});
