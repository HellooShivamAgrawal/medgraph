// node scripts/check_bridges.mjs
// Read-only local checks. Use --starter to check just the portable edition.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { findBridges } from "../demo/bridges.mjs";
import { openRelate } from "../demo/relate.mjs";

const file = name => fileURLToPath(new URL("../" + name, import.meta.url));
const binary = process.env.RELATE_BIN || (existsSync(file(".tools/relate")) ? file(".tools/relate") : "relate");
const port = Number(process.env.MEDGRAPH_CHECK_PORT || 49743);

async function checkEdition(starter) {
  const db = starter ? "starter/medgraph.rl" : "data/derived/medicine-demo.rl";
  const run = await openRelate(binary, file(db), port + Number(starter));
  const lookup = text => findBridges(text, run);
  const started = performance.now();
  const direct = await lookup("How are double vision and myasthenia gravis connected?");
  const loaded = performance.now();
  assert.deepEqual(direct.entities.map(t => t.id), ["HP:0000651", "MONDO:0009688"]);
  assert.equal(direct.paths.length, starter ? 1 : 2);
  assert.ok(direct.paths.some(p => p.locator.includes("ORPHA:589")));
  assert.ok(direct.paths.every(p => /a\.qualifier IS NULL/.test(p.cypher)));
  assert.deepEqual((await lookup("MONDO:0009688 + HP:0000651")).paths, direct.paths);
  const hierarchy = await lookup("diabetes mellitus and type 2 diabetes mellitus");
  assert.equal(hierarchy.paths[0].nodes[0].id, "MONDO:0005148");
  assert.equal(hierarchy.paths[0].nodes[1].id, "MONDO:0005015");
  const shared = await lookup("cough + fever");
  assert.ok(shared.paths.length >= 1 && shared.paths.length <= 4);
  assert.ok(shared.paths.every(p => p.nodes[1].type === "disease" && p.nodes.length === 3));
  assert.ok(shared.paths.filter(p => p.source === "HPO annotations").every(p => /b\.qualifier IS NULL/.test(p.cypher)));
  assert.equal((await lookup("cough, coughing, cough")).entities.length, 1);
  assert.equal((await lookup("the severe common disease and its symptoms")).entities.length, 0);
  const samples = [direct, shared, hierarchy];
  if (starter) {
    assert.equal((await lookup("aspirin and rash")).paths.length, 0);
  } else {
    assert.equal(shared.paths[0].source, "NHS");
    assert.ok(shared.truncated);
    const fda = await lookup("Were rash and aspirin reported together?");
    assert.deepEqual(fda.entities.map(t => t.id), ["HP:0000988", "RXNORM:1191"]);
    assert.equal(fda.paths[0].title, "2 FDA reports");
    assert.match(fda.paths[0].locator, /MedDRA 10037844/);
    assert.match(fda.paths[0].detail, /cannot establish cause/);
    const reverse = await lookup("Amoxicillin and rash");
    assert.match(reverse.paths[0].cypher, /wikidata_status/);
    assert.equal(reverse.paths[0].title, "17 FDA reports");
    const spelling = await lookup("Amoxicillin and diarrhea");
    assert.match(spelling.paths[0].locator, /Diarrhoea · HPO UK spelling/);
    assert.equal(spelling.paths[0].title, "15 FDA reports");
    const terms = await lookup("aspirin + ibuprofen");
    assert.equal(terms.paths.length, 4);
    assert.ok(terms.truncated);
    assert.ok(terms.paths.every(p => p.nodes[1].type === "reaction" && p.detail.includes("interaction")));
    const liver = await lookup("jaundice with hepatitis A");
    assert.deepEqual(liver.entities.map(t => t.id), ["HP:0000952", "MONDO:0005790"]);
    assert.match(liver.paths[0].locator, /disease_has_feature/);
    const prime = await lookup("type 2 diabetes and metformin");
    assert.equal(prime.paths[0].source, "PrimeKG");
    assert.equal(prime.entities[0].id, "MONDO:0005148");
    assert.equal((await lookup("isotretinoin and hypertensive disorder")).paths.length, 0);
    assert.equal((await lookup("lisinopril and cough")).paths.length, 0);
    const weak = await lookup("myasthenia and diplopia");
    assert.equal(weak.entities[0].id, "HP:0003473");
    assert.ok(weak.paths.some(p => p.nodes[1].id === "MONDO:0009688"));
    const multi = await lookup("aspirin, amoxicillin and rash");
    assert.equal(multi.entities.length, 3);
    assert.equal(multi.paths.filter(p => p.nodes.length === 2).length, 2);
    assert.equal(multi.paths[0].title, "2 FDA reports");
    samples.push(fda, reverse, terms, liver, prime, weak, multi, spelling);
  }
  for (const sample of samples) {
    for (const path of sample.paths) {
      assert.ok(path.locator && path.source && path.title && path.detail);
      assert.match(path.url, /^https:\/\//);
      assert.ok(path.nodes.every(t => t.id && t.name && t.type));
      // Whitespace changes the cache key so this actually executes the query again.
      const { rows } = await run(path.cypher + "\n", path.params);
      assert.ok(rows.some(row => row.url === path.url));
    }
  }
  console.log(`${db} passed. First lookup ${Math.round(loaded-started)} ms. Remaining checks ${Math.round(performance.now()-loaded)} ms.`);
}

try {
  for (const text of ["No rash after aspirin", "Aspirin without rash", "Cough denied, fever present",
    "What dose of aspirin for fever?", "Abstract: aspirin and rash", "Aspirin and rash [14].",
    "Doesn’t aspirin cause rash?", "A patient presents with cough and fever"]) {
    const blocked = await findBridges(text, () => assert.fail("Unexpected query for " + text));
    assert.deepEqual(blocked, { entities: [], paths: [], truncated: false });
  }
  await checkEdition(true);
  if (!process.argv.includes("--starter")) await checkEdition(false);
  // openRelate tears down its loopback child in the exit handler.
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
