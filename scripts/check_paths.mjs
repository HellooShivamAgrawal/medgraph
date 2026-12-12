// Run against either edition with MEDGRAPH_PORT=... node --test scripts/check_paths.mjs.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { citationTrial, verifyPath } from "../demo/path-study.mjs";

const base = "http://127.0.0.1:" + Number(process.env.MEDGRAPH_PORT || 4178);
const recorded = JSON.parse(await readFile(new URL("../demo/path-evaluation.json", import.meta.url)));

const replay = {
  4: {id:"CH29", citations:[{id:"H0704", record:"ORPHA:2963", line:260541}, {id:"H0685", record:"ORPHA:2095", line:266075}]},
  5: {id:"CH30", citations:[{id:"H0704", record:"ORPHA:2963", line:260541}, {id:"H0708", record:"ORPHA:2963", line:260544}]},
};

test("citation replay checks both retrieved lines on one pooled row in either order", async () => {
  const report = JSON.parse(await readFile(new URL("../demo/clinical-evaluation.json", import.meta.url)));
  for (const [index, expected] of Object.entries(replay)) {
    const [a,b] = expected.citations;
    const row = {leftId:b.record, leftLine:b.line, rightId:a.record, rightLine:a.line};
    const result = await verifyPath(new URL("http://localhost/?example="+index), async cypher => ({
      rows: cypher.includes("AND s.id = t.id") && a.record !== b.record ? [] : [row],
    }));
    const saved = report.rows.find(r => r.id === expected.id && r.backend === "relate" && r.model === "openai/gpt-oss-120b");
    assert.deepEqual(result.trial, {...expected, model:saved.model, answer:saved.answer, backend:saved.backend, matched:true});
    const check = (data, rows=[row]) => citationTrial(data, result.pooled.params, rows);
    assert.equal(check(report, [{...row, leftLine:1}, {...row, rightLine:1}]).matched, false);
    assert.equal(check(report, [{...row, rightId:"ORPHA:999"}]).matched, false);
    assert.equal(check({...report, rows:[{...saved, hits:[a.id]}]}).matched, false);
    assert.equal(check({...report, rows:[{...saved, searches:[{hits:[a.id]}]}]}).matched, false);
    for (const bad of [null, {}, {rows:[saved]}, {...report, docs:{[a.id]:{id:a.id, locator:42}}},
      {...report, rows:[saved,saved]}, {...report, rows:[{...saved, citations:[a.id,a.id]}]}]) {
      assert.equal(check(bad), undefined);
    }
  }
});

async function get(path, status = 200) {
  const response = await fetch(base + "/api/" + path, { signal: AbortSignal.timeout(12000) });
  const data = await response.json();
  assert.equal(response.status, status, data.error ?? path);
  return data;
}

test("per-disease finding pairs reconcile to the pinned totals without counting controls twice", () => {
  const affected = recorded.examples.filter(e => !e.together);
  assert.equal(new Set(affected.map(e => e.disease.id)).size, recorded.counts.splitDiseases);
  let total = 0, splitOnlyTotal = 0;
  for (const example of affected) {
    const control = recorded.examples.find(e => e.together && e.disease.id === example.disease.id);
    assert.deepEqual(control.pairCounts, example.pairCounts);
    const { pooled, supported, splitOnly, records } = example.pairCounts;
    const ids = records.map(r => r.id);
    assert.deepEqual(ids, [...new Set(ids)].sort());
    assert.ok(records.length >= 2 && records.every(r => r.name && Number.isInteger(r.count) && r.count >= 0));
    assert.equal(pooled, supported + splitOnly);
    assert.ok(splitOnly > 0);
    total += pooled;
    splitOnlyTotal += splitOnly;
  }
  assert.equal(total, recorded.counts.pooledMulti);
  assert.equal(splitOnlyTotal, recorded.counts.splitOnly);
  assert.deepEqual(affected.find(e => e.disease.id === "MONDO:0010535").pairCounts, {
    pooled: 435, supported: 210, splitOnly: 225,
    records: [
      { id: "ORPHA:113", name: "Bazex-Dupré-Christol syndrome", count: 15 },
      { id: "ORPHA:166113", name: "Bazex syndrome", count: 15 },
    ],
  });
});

test("path-study download matches the pinned report", async () => {
  assert.deepEqual(await get("path-study"), recorded);
  assert.equal(recorded.verifiedLines, 115515);
  assert.equal(recorded.duplicateLines, 31);
  assert.equal(recorded.examples.length, 16);
  for (let index = 0; index < recorded.examples.length; index += 2) {
    const [split, control] = recorded.examples.slice(index, index + 2);
    assert.equal(split.together, false);
    assert.equal(control.together, true);
    assert.deepEqual(split.disease, control.disease);
  }
});

test("each live path query reproduces the recorded match and supplies source lines", async (t) => {
  const timings = { pooled: [], strict: [] };
  for (const [index, example] of recorded.examples.entries()) {
    const { pooled, strict, trial } = await get("path-verify?example=" + index);
    if (replay[index]) {
      assert.equal(trial?.id, replay[index].id);
      assert.equal(trial.matched, true);
      assert.deepEqual(trial.citations, replay[index].citations);
    } else assert.equal(trial, undefined);
    const params = {
      disease: example.disease.id, first: example.findings[0].id, second: example.findings[1].id,
    };
    for (const [mode, query] of Object.entries({ pooled, strict })) {
      assert.deepEqual(query.params, params, "Parameters for example " + index);
      assert.ok(Number.isFinite(query.elapsed) && query.elapsed >= 0, "Elapsed time for " + mode);
      timings[mode].push(query.elapsed);
      assert.match(query.cypher, /a\.qualifier IS NULL AND b\.qualifier IS NULL/);
    }
    assert.equal(strict.cypher.replace("\n  AND s.id = t.id", ""), pooled.cypher);
    assert.ok(pooled.rows.length, "Expected pooled evidence for example " + index);
    for (const row of pooled.rows) {
      for (const side of ["left", "right"]) {
        assert.match(row[side + "Id"], /^ORPHA:\d+$/);
        assert.ok(row[side + "Name"]);
        assert.ok(Number.isInteger(row[side + "Line"]) && row[side + "Line"] > 1);
      }
    }
    assert.deepEqual(strict.rows, pooled.rows.filter(row => row.leftId === row.rightId));
    assert.equal(Boolean(strict.rows.length), example.together, "Recorded outcome for example " + index);
    if (index === 0) {
      assert.deepEqual(pooled.rows.map(row => [row.leftId, row.leftLine, row.rightId, row.rightLine]),
        [["ORPHA:166113", 218273, "ORPHA:113", 204857]]);
    }
  }
  for (const [mode, samples] of Object.entries(timings)) {
    t.diagnostic(`${mode} elapsed across ${samples.length} queries, ${Math.min(...samples)}–${Math.max(...samples)} ms`);
  }
});

test("path verification rejects malformed and out-of-range example indices", async () => {
  const invalid = [undefined, "", "-1", "1.5", String(recorded.examples.length), "100", "0 RETURN 1"];
  for (const example of invalid) {
    const query = example === undefined ? "" : "?" + new URLSearchParams({ example });
    assert.equal((await get("path-verify" + query, 400)).error, "Choose a path study example.");
  }
});
