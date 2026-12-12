// Run against the demo server with the pinned medicine-demo graph.
import assert from "node:assert/strict";
import test from "node:test";
import { attachMentions } from "../demo/label-mentions.mjs";

const base = "http://127.0.0.1:" + Number(process.env.MEDGRAPH_PORT || 4178);

async function labelFor(id) {
  const response = await fetch(base + "/api/connections?" + new URLSearchParams({ id }));
  const data = await response.json();
  assert.equal(response.status, 200, data.error);
  const items = data.sections.find(({ key }) => key === "label").items;
  const links = Object.fromEntries(items.map(({ name, mentions }) => [name, mentions]));
  assert.ok(data.queries.some(({ cypher, params }) => cypher.includes("UNWIND $findings AS id") &&
    params.findings.length + params.diseases.length <= 192));
  assert.ok(items.every(({ url, detail, mentions }) => url.startsWith("https://dailymed.nlm.nih.gov/") &&
    (mentions ?? []).every(({ name }) => detail.toLowerCase().replace(/\s+/g, " ").includes(name.toLowerCase()))));
  assert.ok(items.filter(({ field }) => field?.endsWith("_table")).every(({ mentions }) => mentions == null));
  return links;
}

test("prescription label links retain the source section and selected ontology", async () => {
  const isotretinoin = await labelFor("DRUGBANK:DB00982");
  assert.deepEqual(isotretinoin["Indications and usage"], [{ id: "MONDO:0011438", name: "acne", type: "disease" }]);
  assert.deepEqual(isotretinoin["Boxed warning"], []);
  assert.ok(isotretinoin.Contraindications.some(({ id }) => id === "MONDO:0100053"));

  const acetaminophen = await labelFor("RXNORM:161");
  assert.deepEqual(acetaminophen["Indications and usage"], [
    { id: "HP:0012531", name: "Pain", type: "finding" },
    { id: "HP:0001945", name: "Fever", type: "finding" },
  ]);
  const amoxicillin = await labelFor("RXNORM:723");
  assert.ok(amoxicillin.Contraindications.some(({ id }) => id === "MONDO:0018229"));
  assert.ok(!amoxicillin["Indications and usage"].some(({ name }) => name === "ulcer disease"));
});

test("whole spans suppress embedded, table-only and ambiguous names", async () => {
  const records = [
    { id: "MONDO:0006810", name: "intracranial hypertension", type: "disease" },
    { id: "MONDO:0000001", name: "pulmonary hypertension", type: "disease" },
    { id: "MONDO:0000002", name: "pulmonary hypertension", type: "disease" },
    { id: "HP:0000822", name: "Hypertension", type: "finding" },
    { id: "HP:0002018", name: "Nausea", type: "finding" },
    { id: "HP:0001945", name: "Fever", type: "finding" },
    { id: "HP:0000001", name: "Adult", type: "finding" },
  ];
  let catalogReads = 0;
  const run = async (cypher, params) => {
    if (params.findings) return { rows: records.filter(({ id }) => [...params.findings, ...params.diseases].includes(id)), elapsed: 1 };
    catalogReads++;
    const type = cypher.includes("n:Phenotype") ? "finding" : "disease";
    const names = records.filter((record) => record.type === type).map(({ id, name }) => ({ id, name: name.toLowerCase() }));
    return { rows: names.filter(({ name }) => name.includes(" ") || params.singleTerms.includes(name)) };
  };
  const demo = (detail) => ({ subject: { type: "medicine" }, sections: [{ key: "label", items: [{ name: "Boxed warning", detail }] }], queries: [] });
  const data = demo("An adult with intracranial hypertension or pulmonary hypertension. Antihypertension. <table><tr><td>Nausea</td></tr></table>");
  data.sections[0].items.push({ name: "Usage tables", field: "indications_and_usage_table", detail: "Fever" });
  data.sections[0].variants = [{ items: [{ name: "Adverse reactions", field: "adverse_reactions", detail: "Nausea." }] }];
  await attachMentions(data, run);
  assert.deepEqual(data.sections[0].items[0].mentions, [records[0]]);
  assert.equal(data.sections[0].items[1].mentions, undefined);
  assert.deepEqual(data.sections[0].variants[0].items[0].mentions, [records[4]]);
  assert.equal(data.queries.length, 1);
  assert.deepEqual(data.queries[0].params.findings, [records[3].id, records[4].id]);
  assert.deepEqual(data.queries[0].params.diseases.sort(), records.slice(0, 3).map(({ id }) => id).sort());

  const other = demo("Hypertension or fever.");
  await attachMentions(other, run);
  assert.deepEqual(other.sections[0].items[0].mentions, [records[3], records[5]]);
  assert.equal(catalogReads, 2);
});
