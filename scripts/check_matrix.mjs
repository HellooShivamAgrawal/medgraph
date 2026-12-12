// Run against either edition with MEDGRAPH_PORT=... node --test scripts/check_matrix.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { evidenceMatrix, runMatrixStep } from "../demo/matrix.mjs";

const endpoint = "http://127.0.0.1:" + Number(process.env.MEDGRAPH_PORT || 4178) + "/api/matrix";
const urine = "HP:0040319", fever = "HP:0001945", pain = "HP:0002027";

async function post(path, payload, expected) {
  const response = await fetch(endpoint + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  const body = await response.json();
  assert.equal(response.status, expected, body.error);
  return body;
}

function matrix(ids, inspect, expected = 200) {
  return post("", { ids, inspect }, expected);
}

function runStep(payload, expected = 200) {
  return post("/run", payload, expected);
}

test("dark urine and fever distinguish explicit NOT from an unrecorded finding", async () => {
  const data = await matrix([urine], fever);
  assert.equal(data.total, 8);
  assert.equal(data.diseases, 8);
  assert.deepEqual(data.counts, { yes: 4, no: 1, missing: 3, both: 0 });
  assert.equal(data.inspect.name, "Fever");
  assert.equal(data.pins[0].count, 8);
  assert.ok(data.source.url.endsWith("/phenotype.hpoa"));
  assert.ok(data.queries.some(q => q.cypher.includes("ANNOTATED_WITH") && q.params.ids?.includes(urine)));
  assert.deepEqual(data.rows.map(r => r.name), data.rows.map(r => r.name).sort((a, b) => a.localeCompare(b, "en")));
  const row = data.rows.find(r => r.sourceId === "ORPHA:79273");
  assert.equal(row.id, "MONDO:0007369");
  assert.ok(row.url.endsWith("/79273"));
  assert.deepEqual(row.cells.map(c => [c.id, c.status]), [[urine, "yes"], [fever, "no"]]);
  assert.equal(row.cells[0].positive[0].line, 286420);
  assert.equal(row.cells[1].negative[0].line, 286439);
  assert.deepEqual(row.cells[1].positive, []);
  const missing = data.rows.find(r => r.sourceId === "ORPHA:56");
  assert.deepEqual(missing.cells[1], { id: fever, status: "missing", positive: [], negative: [] });
  for (const entry of data.rows) {
    assert.match(entry.sourceId, /^ORPHA:\d+$/);
    for (const cell of entry.cells) {
      for (const line of [...cell.positive, ...cell.negative]) {
        assert.equal(line.reference, entry.sourceId);
        assert.ok(line.line && line.evidence);
      }
    }
  }
});

test("inspecting a clue leaves the cohort intact, pinning it requires a positive entry", async () => {
  const first = await matrix([urine]);
  assert.equal(first.total, 8);
  assert.equal(first.inspect, null);
  assert.equal(first.counts, null);
  assert.equal(first.suggestions[0].id, fever);
  assert.equal(first.suggestions[0].no, 1);
  const pair = await matrix([urine, pain], fever);
  assert.deepEqual(pair.pins.map(p => p.count), [8, 245]);
  assert.equal(pair.total, 4);
  assert.deepEqual(pair.counts, { yes: 3, no: 1, missing: 0, both: 0 });
  const narrowed = await matrix([urine, pain, fever]);
  assert.equal(narrowed.total, 3);
  assert.deepEqual(narrowed.rows.map(r => r.sourceId),
    pair.rows.filter(r => r.cells[2].status === "yes").map(r => r.sourceId));
});

test("dark urine with back pain yields each fever status from the same source record", async () => {
  const data = await matrix([urine, "HP:0003418"], fever);
  assert.equal(data.total, 3);
  assert.deepEqual(data.counts, { yes: 1, no: 1, missing: 1, both: 0 });
  assert.deepEqual(data.rows.map(({ id, sourceId, cells }) => [
    id, sourceId, cells[2].status, ...cells.flatMap(c => [...c.positive, ...c.negative].map(a => a.line)),
  ]), [
    ["MONDO:0008294", "ORPHA:79276", "yes", 286481, 286451, 286464],
    ["MONDO:0008753", "ORPHA:56", "missing", 183935, 183930],
    ["MONDO:0007369", "ORPHA:79273", "no", 286420, 286430, 286439],
  ]);
});

test("two Orphanet records for one MONDO disease cannot supply each other's evidence", async () => {
  const macrotia = "HP:0000400", acanthosis = "HP:0000956", disease = "MONDO:0010535";
  for (const [pin, other, source] of [[macrotia, acanthosis, "ORPHA:113"], [acanthosis, macrotia, "ORPHA:166113"]]) {
    const row = (await matrix([pin], other)).rows.find(r => r.id === disease);
    assert.equal(row.sourceId, source);
    assert.equal(row.cells[1].status, "missing");
  }
  assert.ok(!(await matrix([macrotia, acanthosis])).rows.some(r => r.id === disease));
});

test("all source pairs remain available for filtering, with separate distinct disease counts", async () => {
  const data = await matrix(["HP:0001250"], "HP:0000508");
  assert.equal(data.total, 1039);
  assert.equal(data.diseases, 1038);
  assert.equal(data.pins[0].count, data.diseases);
  assert.equal(data.rows.length, data.total);
  assert.equal(new Set(data.rows.map(r => r.id + "/" + r.sourceId)).size, data.total);
  assert.deepEqual(data.counts, { yes: 100, no: 0, missing: 939, both: 0 });
  for (const clue of data.suggestions) {
    assert.equal(clue.yes + clue.no + clue.missing + clue.both, data.total);
    assert.ok(![...data.ids, data.inspect.id].includes(clue.id));
  }
  const empty = await matrix(["HP:0000001"], fever);
  assert.equal(empty.pins[0].count, 0);
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.rows, []);
  assert.deepEqual(empty.suggestions, []);
  assert.deepEqual(empty.queries.map(({ step, rows }) => [step, rows]),
    [["findings", 2], ["records", 0], ["release", 1], ["comparisons", 0]]);
});

test("a contradictory entry retains both source lines", async () => {
  // This edge case is absent from the pinned Orphanet release.
  const fixture = async cypher => {
    if (cypher.includes("SourceRelease")) return { rows: [{ url: "https://example.org/phenotype.hpoa" }] };
    if (cypher.includes("count(DISTINCT d.id)")) return { rows: [{ id: urine }, { id: fever }] };
    if (cypher.includes("AS both")) return { rows: [] };
    return { rows: [{ sourceId: "ORPHA:1", annotations: [
      { id: urine, line: 1 }, { id: fever, line: 3, qualifier: "NOT" }, { id: fever, line: 2 },
    ] }] };
  };
  const data = await evidenceMatrix({ ids: [urine], inspect: fever }, fixture);
  assert.deepEqual(data.counts, { yes: 0, no: 0, missing: 0, both: 1 });
  assert.deepEqual(data.rows[0].cells[1], {
    id: fever, status: "both", positive: [{ line: 2 }], negative: [{ line: 3 }],
  });
});

test("reject empty, excessive, duplicate, malformed and unknown selections", async () => {
  for (const ids of [[], [urine, urine], [urine, pain, fever, "HP:0000001", "HP:0000400", "HP:0001250"],
    ["MONDO:0010535"], ["HP:9999999"], ["HP:0040319' RETURN 1"], null]) {
    await matrix(ids, null, 400);
  }
  await matrix([urine], urine, 400);
  await matrix([urine], "HP:9999999", 400);
});

test("each listed query returns the same ordered preview when run, with snapshot metadata", async () => {
  const ids = [urine];
  const inspect = fever;
  const data = await matrix(ids, inspect);
  assert.deepEqual(data.queries.map(query => query.step), ["findings", "records", "release", "comparisons"]);
  assert.match(data.bundle.sha256, /^[a-f0-9]{64}$/);
  assert.ok(data.bundle.name.endsWith(".rl") && data.bundle.bytes > 0);
  for (const query of data.queries) {
    const result = await runStep({ ids, inspect, step: query.step });
    assert.deepEqual(result.params, query.params);
    assert.equal(result.cypher, query.cypher);
    assert.match(result.cypher, /^\/\/ /);
    assert.deepEqual(result.rows, query.preview);
    assert.equal(result.total, query.rows);
    assert.equal(result.offset, 0);
    assert.deepEqual(result.bundle, data.bundle);
    for (const elapsed of [query.elapsed, result.elapsed]) {
      assert.ok(Number.isFinite(elapsed) && elapsed >= 0);
    }
  }
  assert.equal(data.source.id, "phenotype.hpoa");
  assert.match(data.source.sha256, /^[a-f0-9]{64}$/);
  assert.ok(Object.hasOwn(data.source, "release"));
  if (data.bundle.starter) assert.ok(data.source.release);
  const records = data.queries.find(query => query.step === "records").preview;
  const record = records.find(row => row.sourceId === "ORPHA:79273");
  assert.ok(record.id && record.name && record.sourceName);
  assert.ok(record.annotations.some(row => row.id === fever && row.qualifier === "NOT" && row.line === 286439));
  const comparisons = data.queries.find(query => query.step === "comparisons").preview;
  assert.ok(comparisons.every(row => Number.isInteger(row.yes) && Number.isInteger(row.no) && Number.isInteger(row.both)));
});

test("query pages cap results at ten rows and reject modified queries and bad inputs", async () => {
  const input = { ids: ["HP:0001250"], inspect: null, step: "records" };
  const first = await runStep(input);
  const next = await runStep({ ...input, offset: 10 });
  const last = await runStep({ ...input, offset: first.total - 2 });
  const past = await runStep({ ...input, offset: first.total });
  assert.equal(first.rows.length, 10);
  assert.equal(next.rows.length, 10);
  assert.equal(next.total, first.total);
  assert.equal(last.rows.length, 2);
  assert.deepEqual(past.rows, []);
  assert.equal(new Set([...first.rows, ...next.rows].map(row => row.id + "/" + row.sourceId)).size, 20);
  for (const change of [
    { cypher: "RETURN 1" }, { params: {} }, { step: "toString" }, { offset: -1 }, { offset: 1.5 },
    { offset: "1" }, { offset: 2 ** 53 }, { ids: ["HP:9999999"] }, { inspect: "HP:9999999" },
  ]) await runStep({ ...input, ...change }, 400);
});

test("a manual run bypasses the cache for the active step only", async () => {
  const calls = [];
  const run = async (cypher, params, options) => {
    calls.push({ cypher, params, options });
    return { rows: [{ id: urine }], elapsed: 1 };
  };
  const ids = [urine];
  const result = await runMatrixStep({ ids, step: "records" }, run);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].params, { terms: ids });
  assert.equal(calls[0].options, undefined);
  assert.equal(calls[1].cypher, result.cypher);
  assert.deepEqual(calls[1].options, { fresh: true });
  calls.length = 0;
  await runMatrixStep({ ids, step: "findings" }, run);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].options, { fresh: true });
  calls.length = 0;
  await runMatrixStep({ ids, step: "findings", filter: "" }, run);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options, undefined);
});

test("ataxia comparisons support filtering across the full query result", async () => {
  const ids = ["HP:0001251"], inspect = "HP:0001249";
  const data = await matrix(ids, inspect);
  assert.equal(data.total, 403);
  assert.deepEqual(data.counts, { yes: 139, no: 2, missing: 262, both: 0 });
  assert.deepEqual(data.queries.map(query => query.rows), [2, 403, 1, 3088]);

  const input = { ids, inspect, step: "comparisons" };
  const manual = await runStep(input);
  assert.equal(Object.hasOwn(manual, "matched"), false);
  const all = await runStep({ ...input, filter: "" });
  assert.deepEqual(all.rows, manual.rows);
  assert.equal(all.total, 3088);
  assert.equal(all.matched, 3088);

  const first = await runStep({ ...input, filter: "hP:" });
  const next = await runStep({ ...input, filter: "hP:", offset: 10 });
  const late = next.rows[0];
  assert.ok(late && !first.rows.some(row => row.id === late.id));
  const only = await runStep({ ...input, filter: late.id.toLowerCase() });
  assert.deepEqual(only.rows, [late]);
  assert.equal(only.total, 3088);
  assert.equal(only.matched, 1);
  const byName = await runStep({ ...input, filter: late.name.toUpperCase() });
  assert.ok(byName.rows.some(row => row.id === late.id));

  const record = data.queries.find(query => query.step === "records").preview[0];
  for (const filter of [record.sourceId.toLowerCase(), record.sourceName.toUpperCase()]) {
    const sources = await runStep({ ...input, step: "records", filter });
    assert.ok(sources.rows.some(row => row.sourceId === record.sourceId));
  }
  const literal = await runStep({ ...input, filter: ".*" });
  assert.deepEqual(literal.rows, []);
  assert.equal(literal.matched, 0);
  assert.equal(literal.total, 3088);
  for (const filter of [null, 42, {}, ["ataxia"], "x".repeat(101)]) {
    await runStep({ ...input, filter }, 400);
  }
});
