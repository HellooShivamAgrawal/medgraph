// Smoke-test the running MedGraph server against the pinned research + demo releases.
import assert from "node:assert/strict";
import test from "node:test";

const base = "http://127.0.0.1:" + Number(process.env.MEDGRAPH_PORT || 4178);
async function get(path, params) {
  const response = await fetch(base + "/api/" + path + "?" + new URLSearchParams(params));
  const body = await response.json();
  assert.equal(response.status, 200, body.error);
  return body;
}

async function caseQuery(params) {
  const response = await fetch(base + "/api/case", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(params),
  });
  const body = await response.json();
  assert.equal(response.status, 200, body.error);
  return body;
}

async function record(id) {
  const { subject, sections, queries } = await get("connections", { id });
  const entries = Object.fromEntries(sections.map((s) => [s.key, s.items]));
  assert.equal(Object.keys(entries).length, sections.length);
  assert.ok(queries.length && queries.every((q) => q.cypher && q.params && Number.isInteger(q.rows)));
  for (const { items } of sections) {
    assert.ok(items.length && items.every((i) => i.name && i.source && i.url && i.locator));
  }
  return { subject, entries, trace: queries.map((q) => q.cypher).join("\n") };
}

test("isotretinoin resolves once and keeps products, reports and research links distinct", async () => {
  const { exact, subjects } = await get("search", { q: "isotretinoin" });
  assert.equal(exact, "DRUGBANK:DB00982");
  assert.equal(subjects.filter((r) => r.name.toLowerCase() === "isotretinoin").length, 1);
  const { subject, entries, trace } = await record(exact);
  assert.deepEqual((await record("RXNORM:6064")).subject, subject);
  assert.equal(entries.packs.length, 8);
  assert.deepEqual(entries.packs.filter((i) => i.pack.code).map((i) => i.pack.mrp).sort(), ["28.13", "46.88"]);
  assert.equal(entries.reactions.length, 354);
  assert.ok(entries.indications.find((i) => i.target.id === "MONDO:0005044").caution);
  assert.ok(entries.grouped.every((i) => i.target.type === "group"));
  assert.ok(entries.label.some((i) => i.name === "Boxed warning" && i.detail.length > 100));
  assert.ok(entries.label.every((i) => i.url.endsWith("9f1c8971-c6dc-4708-848b-5cee50b6c32a")));
  for (const path of ["RXNORM_CANDIDATE_FOR", "MENTIONS_INGREDIENT_NAME", "REPORTED_WITH_REACTION", "LABEL_NAME_MATCH"]) {
    assert.ok(trace.includes(path), path);
  }
  const pack = await record("Sun:38:1");
  assert.equal(pack.entries.medicines[0].target.id, "RXNORM:6064");
});

test("jaundice distinguishes HPO evidence from publication examples and disease-specific guidance", async () => {
  const { entries, trace } = await record("HP:0000952");
  assert.equal(new Set(entries.diseases.map((r) => r.target.id)).size, 221);
  assert.equal(entries.examples.length, 5);
  assert.ok(entries.coding.some((i) => i.name.startsWith("R17")));
  assert.ok(entries.guidance.some((i) => i.url.includes("icmr.gov.in")));
  assert.ok(entries.prevention.some((i) => i.via?.id === "MONDO:0005136"));
  assert.match(trace, /a\.qualifier IS NULL/);
  assert.ok(!entries.prevalence);
});

test("population estimates and coding remain attached to their disease and source", async () => {
  const { entries, trace } = await record("MONDO:0009688");
  assert.ok(entries.findings.some((i) => i.target.id === "HP:0000651"));
  assert.ok(entries.coding.some((i) => i.name.startsWith("G70.0")));
  const category = entries.coding.find(i => i.name.startsWith("G70.0 ·"));
  assert.match(category.detail, /Under G70 · /);
  assert.match(category.locator, /Parent line [0-9]+/);
  assert.ok(entries.prevalence.some((i) => i.locator.includes("ORPHA:589") && i.detail));
  assert.match(trace, /HAS_ESTIMATE/);
});

test("ingredient links work in both directions for reviewed catalog spelling and SIDER", async () => {
  const { entries } = await record("RXNORM:723");
  assert.ok(entries.packs.some((i) => i.target.id === "PMBI:45"));
  assert.ok((await record("PMBI:45")).entries.medicines.some((i) => i.target.id === "RXNORM:723"));
  const term = await record(entries.labelReactions[0].target.id);
  assert.ok(term.entries.labelReactions.some((i) => i.target.id === "CID100002171"));
});

test("Wikidata search points to the local record and preserves the identifier trail", async () => {
  for (const [q, id] of [["Q178194", "MONDO:0009061"], ["Q287029", "DRUGBANK:DB00982"]]) {
    const { exact, subjects } = await get("search", { q });
    assert.equal(exact, id);
    assert.deepEqual(subjects.map((s) => s.id), [id]);
    const { entries, trace } = await record(id);
    assert.ok(entries.wikidata.some((i) => i.url.endsWith("/" + q)));
    assert.match(trace, /WIKIDATA_ID/);
  }
});

test("different Wikidata items keep same-name medicines and their evidence separate", async () => {
  const rx = "RXNORM:29046", drug = "DRUGBANK:DB00722";
  const { exact, subjects } = await get("search", { q: "lisinopril" });
  assert.equal(exact, null);
  for (const [id, other] of [[rx, drug], [drug, rx]]) {
    assert.ok(subjects.some((s) => s.id === id));
    const { subject, entries } = await record(id);
    assert.equal(subject.id, id);
    assert.deepEqual(subject.ids, [id]);
    assert.ok(entries.wikidata.some((i) => i.caution && i.target?.id === other));
    assert.equal(Boolean(entries.label), id === rx);
    const { topic } = await caseQuery({ action: "topic", text: id });
    assert.deepEqual(topic.crosswalk, []);
    if (id === rx) {
      assert.equal(topic.labelEvidence.record.id, rx);
      assert.deepEqual(topic.assertions, []);
      assert.deepEqual(topic.grouped.rows, []);
    } else {
      assert.equal(topic.labelEvidence, null);
      assert.deepEqual(topic.reactions, []);
    }
  }
  for (const name of [rx, "lisinopril", drug]) {
    const { evidenceAnswer: answer } = await caseQuery({
      action: "question", text: "", question: `What is ${name} used for?`,
    });
    if (name === drug) {
      assert.equal(answer.status, "insufficient");
      assert.deepEqual(answer.citations, []);
    } else {
      assert.equal(answer.status, "grounded");
      assert.equal(answer.record.id, rx);
      assert.equal(answer.citations[0].ingredient, rx);
      assert.equal(answer.citations[0].id, "3451292b-7867-4dc2-afaa-da66b4016017");
    }
  }
});

test("unsupported identifiers cannot select a new query", async () => {
  for (const id of ["", "HP:unknown", "DRUGBANK:DB00982' RETURN 1", "MONDO:9999999"]) {
    const response = await fetch(base + "/api/connections?" + new URLSearchParams({ id }));
    assert.equal(response.status, 400);
  }
});
