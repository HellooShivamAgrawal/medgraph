// A MONDO disease can have multiple source records. Keep s in the grouping
// key so evidence from separate records cannot jointly satisfy the pins.
const cohort = `UNWIND $ids AS pin
MATCH (p:Phenotype {id: pin})
MATCH (p)<-[a:ANNOTATED_WITH]-(s:SourceDisease)<-[:EXACT_MATCH]-(d:Disease)
WHERE s.id STARTS WITH 'ORPHA:' AND a.aspect = 'P' AND a.qualifier IS NULL
WITH d, s, count(DISTINCT p.id) AS hits WHERE hits = size($ids)
MATCH (s)-[b:ANNOTATED_WITH]->(f:Phenotype)
WHERE b.aspect = 'P' AND (b.qualifier IS NULL OR b.qualifier = 'NOT')`;

const individual = `// Count diseases with each selected finding.
UNWIND $terms AS term
MATCH (p:Phenotype {id: term})
OPTIONAL MATCH (p)<-[a:ANNOTATED_WITH]-(s:SourceDisease)
                  <-[:EXACT_MATCH]-(d:Disease)
WHERE s.id STARTS WITH 'ORPHA:' AND a.aspect = 'P' AND a.qualifier IS NULL
RETURN p.id AS id, p.name AS name, count(DISTINCT d.id) AS count
ORDER BY toLower(name), id`;

const annotations = `// Find Orphanet records that support every pinned finding.
${cohort}
  AND f.id IN $terms
WITH d, s, f, b ORDER BY b.source_line, f.id
RETURN d.id AS id, d.name AS name, s.id AS sourceId, s.name AS sourceName,
       collect({id: f.id, qualifier: b.qualifier, line: b.source_line,
                reference: b.reference, evidence: b.evidence,
                frequency: b.frequency}) AS annotations
ORDER BY toLower(name), id, sourceId`;

const release = `// Read the release metadata for the annotation file.
MATCH (r:SourceRelease {id:'phenotype.hpoa'})
RETURN r.id AS id, r.url AS url, r.release AS release, r.sha256 AS sha256`;

// First group by disease, source and finding so repeated annotations cannot
// inflate a split. An explicit NOT and a positive on one record count as both.
const splits = `// Count positive, negative, and conflicting records for other findings.
${cohort}
  AND NOT f.id IN $terms
WITH d, s, f, count(CASE WHEN b.qualifier IS NULL THEN 1 END) AS pos,
              count(CASE WHEN b.qualifier = 'NOT' THEN 1 END) AS neg
RETURN f.id AS id, f.name AS name,
       count(CASE WHEN pos > 0 AND neg = 0 THEN 1 END) AS yes,
       count(CASE WHEN pos = 0 AND neg > 0 THEN 1 END) AS no,
       count(CASE WHEN pos > 0 AND neg > 0 THEN 1 END) AS both
ORDER BY no DESC, yes DESC, both DESC, toLower(name), id`;

const steps = { findings: individual, records: annotations, release, comparisons: splits };
const pageSize = 10;

function selection(body) {
  const { ids, inspect = null } = body ?? {};
  if (!Array.isArray(ids) || !ids.length || ids.length > 5) throw new RangeError("Pin one to five findings.");
  const terms = inspect === null ? [...ids] : [...ids, inspect];
  if (terms.some(id => typeof id !== "string" || !/^HP:\d{7}$/.test(id)) || new Set(terms).size !== terms.length) {
    throw new RangeError("Choose distinct HPO findings for the pins and the extra clue.");
  }
  return { ids, inspect, terms };
}

function queryFor(step, ids, terms) {
  const params = step === "release" ? {} : step === "findings" ? { terms } : { ids, terms };
  return { step, cypher: steps[step], params };
}

function findingNames(terms, rows) {
  const names = new Map(rows.map(row => [row.id, row]));
  if (terms.some(id => !names.has(id))) throw new RangeError("Unknown HPO finding.");
  return names;
}

function cell(id, annotations) {
  const positive = [], negative = [];
  for (const { id: finding, qualifier, ...row } of annotations) {
    if (finding === id) (qualifier === "NOT" ? negative : positive).push(row);
  }
  const status = positive.length ? (negative.length ? "both" : "yes") : (negative.length ? "no" : "missing");
  return { id, status, positive, negative };
}

function suggestions(candidates, total) {
  // Prioritize balanced splits, with extra weight when both answers have
  // explicit support. Unrecorded evidence remains a separate category.
  const score = r => Math.min(r.yes, total - r.yes) + Math.min(r.yes, r.no);
  return candidates.filter(r => r.yes && r.yes < total)
    .sort((a, b) => score(b) - score(a) || b.no - a.no || a.name.length - b.name.length
      || a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id))
    .slice(0, 8).map(row => ({ ...row, missing: total - row.yes - row.no - row.both }));
}

export async function evidenceMatrix(body, run, bundle) {
  const { ids, inspect, terms } = selection(body);
  const queries = Object.keys(steps).map(step => queryFor(step, ids, terms));
  async function read(query) {
    const { rows, elapsed } = await run(query.cypher, query.params);
    Object.assign(query, { rows: rows.length, preview: rows.slice(0, pageSize), elapsed: elapsed ?? null });
    return rows;
  }
  const [findings, records, release, comparisons] = queries;
  const names = findingNames(terms, await read(findings));
  const pins = ids.map(id => names.get(id));
  const [pairs, [source], candidates] = await Promise.all([read(records), read(release), read(comparisons)]);
  const total = pairs.length;
  const diseases = new Set(pairs.map(row => row.id)).size;
  const counts = inspect ? { yes: 0, no: 0, missing: 0, both: 0 } : null;
  const rows = pairs.slice().sort((a, b) => a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id)
    || a.sourceId.localeCompare(b.sourceId)).map(({ annotations, ...pair }) => {
    const ordered = annotations.slice().sort((a, b) => a.line - b.line);
    const cells = terms.map(id => cell(id, ordered));
    if (inspect) counts[cells.at(-1).status]++;
    return { ...pair, url: "https://www.orpha.net/en/disease/detail/" + pair.sourceId.slice(6), cells };
  });
  return { ids, pins, inspect: names.get(inspect) ?? null, total, diseases, rows, counts,
    suggestions: suggestions(candidates, total), source, queries, bundle };
}

export async function runMatrixStep(body, run, bundle) {
  const allowed = ["ids", "inspect", "step", "offset", "filter"];
  if (!body || typeof body !== "object" || Array.isArray(body)
    || Object.keys(body).some(key => !allowed.includes(key))) {
    throw new RangeError("Provide findings, a query step, and an optional row offset.");
  }
  const { step, offset = 0, filter } = body;
  if (typeof step !== "string" || !Object.hasOwn(steps, step)) throw new RangeError("Choose a listed query step.");
  if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError("Use a nonnegative integer row offset.");
  const filtering = Object.hasOwn(body, "filter");
  if (filtering && (typeof filter !== "string" || filter.length > 100)) {
    throw new RangeError("Use a row filter up to 100 characters long.");
  }
  const { ids, terms } = selection(body);
  const query = queryFor(step, ids, terms);
  if (step !== "findings") {
    const check = queryFor("findings", ids, terms);
    findingNames(terms, (await run(check.cypher, check.params)).rows);
  }
  const { rows, elapsed } = await run(query.cypher, query.params, filtering ? undefined : { fresh: true });
  if (step === "findings") findingNames(terms, rows);
  if (filtering) {
    const needle = filter.toLowerCase();
    const matches = needle ? rows.filter(row => [row.id, row.name, row.sourceId, row.sourceName]
      .some(value => typeof value === "string" && value.toLowerCase().includes(needle))) : rows;
    return { ...query, rows: matches.slice(offset, offset + pageSize),
      total: rows.length, matched: matches.length, offset, elapsed, bundle };
  }
  return { ...query, rows: rows.slice(offset, offset + pageSize), total: rows.length, offset, elapsed, bundle };
}
