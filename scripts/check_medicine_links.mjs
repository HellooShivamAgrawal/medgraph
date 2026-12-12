// Run against the demo server with the pinned medicine-demo graph.
import assert from "node:assert/strict";
import test from "node:test";
import { catalogPackComposition } from "../demo/connections.mjs";

const base = "http://127.0.0.1:" + Number(process.env.MEDGRAPH_PORT || 4178);

async function record(id) {
  const response = await fetch(base + "/api/connections?" + new URLSearchParams({ id }));
  const body = await response.json();
  assert.equal(response.status, 200, body.error);
  return { ...body, entries: Object.fromEntries(body.sections.map(({ key, items }) => [key, items])) };
}

test("acetaminophen preserves one canonical ingredient with its reviewed Indian catalog name", async () => {
  const { subject, entries, queries } = await record("DRUGBANK:DB00316");
  assert.deepEqual(subject, (await record("RXNORM:161")).subject);
  assert.deepEqual(subject.ids, ["DRUGBANK:DB00316", "RXNORM:161"]);
  const alias = subject.aliases.find(({ alias }) => alias === "Paracetamol");
  assert.match(alias.locator, /Drug code 1664.*Paracetamol\/Acetaminophen/);
  assert.match(alias.url, /^https:\/\/janaushadhi\.gov\.in\//);

  const { packs } = entries;
  assert.equal(new Set(packs.map(({ target }) => target.id)).size, 45);
  assert.equal(packs.length, 45);
  assert.equal(packs.filter(({ pack }) => pack.id.startsWith("PMBI:")).length, 43);
  assert.deepEqual(packs.filter(({ pack }) => pack.composition === "single").map(({ pack }) => pack.id).sort(),
    ["PMBI:1742", "PMBI:1743", "PMBI:1755", "PMBI:2060", "PMBI:22", "PMBI:23", "PMBI:511", "PMBI:712"]);
  assert.equal(packs.filter(({ pack }) => pack.composition === "combination").length, 37);
  assert.deepEqual(packs.filter(({ relation }) => relation === "Ingredient mentioned").map(({ pack }) => pack.id), ["PMBI:1664"]);
  const inferred = packs.filter(({ evidence }) => evidence);
  assert.equal(inferred.length, 44);
  assert.ok(inferred.every(({ pack, evidence, locator }) => locator.includes(pack.id) && evidence.locator === alias.locator));
  assert.ok(queries.some(({ cypher }) => cypher.includes("MENTIONS_INGREDIENT_NAME")));
  assert.ok(queries.some(({ params }) => params.spellings?.includes("paracetamol")));

  assert.ok(entries.label.every(({ url, relation }) => url.endsWith("dc42ab17-cd30-4d1a-e053-2995a90a86ea")
    && relation.includes("INTRAVENOUS")));
  assert.ok(entries.indications.every(({ source, locator }) => source === "PrimeKG" && locator.includes("kg.csv rows")));
  assert.ok(entries.reactions.every(({ source, locator }) => source.startsWith("FDA AEMS") && locator.includes("acetaminophen")));
  assert.ok(entries.labelReactions.every(({ source, locator }) => source.startsWith("SIDER") && locator.includes("CID100001983")));
});

test("pack records link back with the catalog row and its name evidence", async () => {
  for (const id of ["PMBI:1", "PMBI:23", "Sun:24:9"]) {
    const { entries, subject } = await record(id);
    const ingredient = entries.medicines.find(({ target }) => target.id === "RXNORM:161");
    assert.equal(ingredient.relation, "Catalog name · Paracetamol");
    assert.ok(ingredient.locator.includes(subject.id));
    if (id.startsWith("Sun:")) assert.match(ingredient.url, /#page=24$/);
    assert.match(ingredient.evidence.locator, /Drug code 1664/);
  }

  const { entries } = await record("PMBI:1664");
  assert.deepEqual(entries.medicines.map(({ target }) => target.id).sort(), ["RXNORM:161", "RXNORM:5640"]);
  assert.ok(entries.medicines.every(({ evidence }) => !evidence));

  const amoxicillin = await record("RXNORM:723");
  assert.ok(amoxicillin.entries.packs.some(({ target }) => target.id === "PMBI:45"));
  const amoxycillin = (await record("PMBI:45")).entries.medicines.find(({ target }) => target.id === "RXNORM:723");
  assert.match(amoxycillin.evidence.locator, /drug code 45/);
});

test("a catalog name link alone cannot determine the full composition", () => {
  const ingredients = [{ id: "RXNORM:161", name: "acetaminophen", alias: "Paracetamol" }];
  assert.equal(catalogPackComposition({ name: "Paracetamol 500 mg Tablets with unspecified blend", ingredients }), "unknown");
  assert.equal(catalogPackComposition({ name: "Paracetamol 500 mg and Caffeine 50 mg Tablets", ingredients }), "combination");
  assert.equal(catalogPackComposition({ name: "Paracetamol Tablets IP 500 mg", ingredients }), "single");
});
