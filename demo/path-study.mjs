import {readFile} from "node:fs/promises";

export const study = JSON.parse(await readFile(new URL("./path-evaluation.json", import.meta.url)));

// Match the saved questions by graph identifiers, independent of the example order.
const trialIds = new Map([
  ["MONDO:0012853|HP:0000286|HP:0000639", "CH29"],
  ["MONDO:0012853|HP:0000286|HP:0000486", "CH30"],
]);
const clinical = await readFile(new URL("./clinical-evaluation.json", import.meta.url), "utf8")
  .then(JSON.parse).catch(() => null);

export function citationTrial(report, {disease, first, second}, rows) {
  const id = trialIds.get([disease, ...[first, second].sort()].join("|"));
  if (!id || !Array.isArray(report?.rows)) return;
  const trials = report.rows.filter(r => r?.id === id && r.model === "openai/gpt-oss-120b" && r.backend === "relate");
  const trial = trials[0];
  if (trials.length !== 1 || trial.error || !["yes", "no", "unknown"].includes(trial.answer)
    || !Array.isArray(trial.citations) || trial.citations.length !== 2 || new Set(trial.citations).size !== 2
    || !Array.isArray(trial.hits) || !Array.isArray(trial.searches)) return;
  const citations = [];
  for (const key of trial.citations) {
    if (typeof key !== "string" || !/^H\d+$/.test(key)) return;
    const doc = report.docs?.[key];
    if (doc?.id !== key || typeof doc.locator !== "string" || typeof doc.record !== "string") return;
    const location = /^phenotype\.hpoa \d{4}-\d{2}-\d{2} · (ORPHA:\d+) · line ([1-9]\d*)$/.exec(doc.locator);
    if (!location || !doc.record.endsWith("(" + location[1] + ")") || !Number.isSafeInteger(+location[2])) return;
    citations.push({id:key, record:location[1], line:Number(location[2])});
  }
  const retrieved = citations.every(c => trial.hits.includes(c.id) &&
    trial.searches.some(s => Array.isArray(s?.hits) && s.hits.includes(c.id)));
  // A citation match establishes provenance. Only the strict query tests shared identity.
  const same = (r, side, c) => r[side+"Id"] === c.record && r[side+"Line"] === c.line;
  const matched = retrieved && rows.some(r =>
    (same(r, "left", citations[0]) && same(r, "right", citations[1])) ||
    (same(r, "left", citations[1]) && same(r, "right", citations[0])));
  return {id, model:trial.model, answer:trial.answer, backend:trial.backend, citations, matched};
}

const match = `MATCH (d:Disease {id:$disease})-[:EXACT_MATCH]->(s:SourceDisease)-[a:ANNOTATED_WITH]->(p:Phenotype {id:$first})
MATCH (d)-[:EXACT_MATCH]->(t:SourceDisease)-[b:ANNOTATED_WITH]->(q:Phenotype {id:$second})
WHERE s.id STARTS WITH 'ORPHA:' AND t.id STARTS WITH 'ORPHA:'
  AND a.aspect = 'P' AND b.aspect = 'P'
  AND a.qualifier IS NULL AND b.qualifier IS NULL`;
const output = `
RETURN s.id AS leftId, s.name AS leftName, a.source_line AS leftLine,
       t.id AS rightId, t.name AS rightName, b.source_line AS rightLine
ORDER BY leftId, rightId, leftLine, rightLine`;

export async function verifyPath(url, run) {
  const key = url.searchParams.get("example");
  if (!/^\d{1,2}$/.test(key) || !study.examples[Number(key)]) throw new RangeError("Choose a path study example.");
  const {disease,findings} = study.examples[Number(key)];
  const params = {disease:disease.id, first:findings[0].id, second:findings[1].id};
  const execute = async extra => ({...await run(match + extra + output, params, {fresh:true}), params});
  const [pooled,strict] = await Promise.all([execute(""),execute("\n  AND s.id = t.id")]);
  const trial = citationTrial(clinical, params, pooled.rows);
  return trial ? {pooled,strict,trial} : {pooled,strict};
}
