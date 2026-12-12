// Exercise the read-only research server against the pinned PrimeKG release.
import assert from "node:assert/strict";
import test from "node:test";

async function record(id) {
  const url = new URL("/api/connections", "http://127.0.0.1:" + (process.env.MEDGRAPH_PORT || 4178));
  url.searchParams.set("id", id);
  const response = await fetch(url);
  const data = await response.json();
  assert.equal(response.status, 200, data.error);
  const items = Object.fromEntries(data.sections.map(s => [s.key, s.items]));
  const batches = data.queries.filter(q => q.cypher.includes("membership:PRIMEKG_GROUP_MEMBER"));
  assert.equal(batches.length, items.grouped ? 1 : 0);
  for (const {group, target, via} of items.grouped || []) {
    assert.equal(group.id, (via || target).id);
    assert.equal(new Set([...group.members.map(m => m.id), ...group.missingIds]).size, group.total);
  }
  return items;
}

test("the disputed group and the individually disputed record have different endpoints", async () => {
  const {grouped, indications} = await record("DRUGBANK:DB00982");
  assert.equal(grouped.length, 13);
  const {group, researchKey, review} = grouped.find(item => item.name === "hypertension");
  assert.equal(researchKey, "indications");
  assert.equal(review.kind, "disputed");
  assert.equal(group.total, 5);
  assert.deepEqual(group.missingIds, ["MONDO:0015512"]);
  assert.equal(group.members.length, 4);
  assert.ok(group.members.every(m => m.type === "disease" && m.direct.length === 0));
  const direct = indications.find(item => item.target.id === "MONDO:0005044");
  assert.equal(direct.review.kind, "disputed");
  assert.ok(!group.members.some(m => m.id === direct.target.id));
  const reverse = await record("MONDO:0001200");
  assert.deepEqual(reverse.grouped.find(i => i.target.id === "DRUGBANK:DB00982").group, group);
  assert.ok(!reverse.indications?.some(i => i.target.id === "DRUGBANK:DB00982"));
  assert.equal((await record(group.id)).diseases.length, 4);
});

test("one member query covers medicines sharing a large group and preserves opposing claims", async () => {
  const {grouped} = await record("MONDO:0009960");
  assert.equal(grouped.length, 152);
  assert.equal(new Set(grouped.map(i => i.target.id)).size, 149);
  assert.ok(grouped.every(item => item.group.members.length === 31));
  const {indications, contraindications} = await record("DRUGBANK:DB00136");
  const opposed = indications.find(i => i.review?.kind === "opposed");
  assert.ok(opposed);
  const keys = [...indications, ...contraindications].filter(i => i.target.id === opposed.target.id).map(i => i.researchKey);
  assert.ok(keys.includes("indications") && keys.includes("contraindications"));
  assert.equal((await record("MONDO:0005281")).grouped.length, 654);
});
