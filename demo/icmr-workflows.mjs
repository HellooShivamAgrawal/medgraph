// The PDF page index is for navigation. Only the original page preserves the flowchart's branches.
const common = new Set(("and with without the among this that does what which have please for treatment management " +
  "standard clinical disease diseases infections infection acute chronic adult adults adolescent adolescents " +
  "pediatric paediatric children women child during persons primary secondary recommended regimen regimens " +
  "guideline guidelines patient should findings therapy initial presenting diagnosed cases related in of").split(/\s+/));

function tokens(text) {
  return [...new Set(String(text).toLowerCase().normalize("NFKC").match(/[a-z][a-z0-9]*/g) ?? [])];
}

function keys(text) {
  return tokens(text).filter((word) => word.length > 2 && !common.has(word))
    .map((word) => word.replace(/^chlamydial$/, "chlamydia").replace(/^gonococcal$/, "gonorrhea"));
}

function matchTitle(title, terms) {
  const titleKeys = keys(title);
  const commonKeys = titleKeys.filter((key) => terms.has(key)).length;
  if (!commonKeys) return 0;
  const single = commonKeys === 1 && titleKeys.length > 1;
  if (single && titleKeys.every((key) => !terms.has(key) || key.length < 7)) return 0;
  return commonKeys / titleKeys.length + Math.min(commonKeys, 4);
}

export async function findWorkflows(run, text, diseaseNames = []) {
  const terms = new Set(keys([text, ...diseaseNames].join(" ")));
  if (!terms.size) return [];
  const response = await run(`MATCH (d:ClinicalDocument {source:'icmr'})-[:HAS_WORKFLOW_PAGE]->(p:WorkflowPage)
    RETURN collect({id:d.id, title:d.title, url:d.url, page:p.page, terms:p.terms}) AS pages`);
  const rows = response.rows[0]?.pages ?? [];
  const best = new Map();
  for (const row of rows) {
    const titleScore = matchTitle(row.title, terms);
    if (!titleScore) continue;
    const overlap = row.terms.split(" ").filter((term) => terms.has(term)).length;
    const score = titleScore + Math.min(overlap, 6) / 50;
    if (score > (best.get(row.id)?.score ?? 0)) best.set(row.id, {row, score});
  }
  return [...best.values()].sort((a,b) => b.score-a.score).slice(0,3).map(({row}) => ({
    id: row.id, title: row.title, url: row.url + "#page=" + row.page, page: row.page,
    publisher: "Indian Council of Medical Research", excerpt: "",
  }));
}

export async function fetchCdcGuidance(run, text, diseaseNames = []) {
  const terms = new Set(keys([text, ...diseaseNames].join(" ")));
  if (!terms.size) return [];
  const {rows} = await run(`MATCH (d:ClinicalDocument)-[:HAS_REGIMEN_CARD]->(c:GuidelineCard)
    RETURN c.id AS id, c.title AS title, c.heading AS heading, c.text AS text, d.url AS url
    ORDER BY d.id, c.position`);
  return rows.map((row) => ({ row, score: matchTitle(row.title, terms),
    headingScore: matchTitle(row.heading, terms) }))
    .filter(({score}) => score > 0)
    .sort((a,b) => b.score - a.score || b.headingScore - a.headingScore)
    .slice(0,6).map(({row}) => ({...row, publisher: "US Centers for Disease Control and Prevention"}));
}
