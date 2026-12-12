const primeRelations = [
  ["PRIMEKG_INDICATION", "Indication"],
  ["PRIMEKG_CONTRAINDICATION", "Contraindication"],
  ["PRIMEKG_OFF_LABEL_USE", "Off-label use"],
];
const drugId = /^(?:DRUGBANK:)?DB[0-9]+$/i;
const rxnormId = /^RXNORM:[0-9]+$/i;
const limit = 6;
const usableBridge = "coalesce(e.wikidata_status,'') <> 'conflict'";

export const isMedicineId = (text) => drugId.test(text) || rxnormId.test(text);

// Only the imported, unique RxNorm name bridge identifies a US label. A
// research association or an Indian catalog listing cannot supply this text.
export async function prescriptionLabel(text, run) {
  const byDrug = drugId.test(text);
  const byId = rxnormId.test(text);
  const value = byDrug ? "DRUGBANK:" + text.replace(/^DRUGBANK:/i, "").toUpperCase()
    : byId ? text.toUpperCase() : text.toLowerCase();
  // The filter belongs to the optional match for an ingredient. A blocked
  // DrugBank alias must leave the direct RxNorm label reachable.
  const seed = byDrug ? "(m:PrimeDrug {id:$value})<-[e:RXNORM_CANDIDATE_FOR]-(n:RxNormIngredient)"
    : `(n:RxNormIngredient) WHERE ${byId ? "n.id" : "toLower(n.name)"} = $value
OPTIONAL MATCH (n)-[e:RXNORM_CANDIDATE_FOR]->(m:PrimeDrug)`;
  const { rows } = await run(`MATCH ${seed}
WHERE ${usableBridge}
MATCH (n)-[b:LABEL_NAME_MATCH]->(l:USPrescriptionLabel)-[:DEFINED_IN]->(s:SourceRelease)
RETURN n.id AS rx, n.name AS ingredient, m.id AS drug, m.name AS drugName,
       l.id AS id, l.version AS version, l.date AS date, l.brand_name AS brand,
       l.manufacturer_name AS manufacturer, l.route AS route, b.method AS method,
       l.indications_and_usage AS indications, l.contraindications AS contraindications,
       s.release AS release, l.part AS archive, l.record AS position LIMIT 2`, { value });
  if (rows.length !== 1) return null;
  const row = rows[0];
  return { ...row, date: row.date.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3"),
    record: { id: row.drug || row.rx, name: row.drugName || row.ingredient },
    url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=" + encodeURIComponent(row.id) };
}

export async function resolveMedicine(text, run) {
  const id = drugId.test(text) ? `DRUGBANK:${text.replace(/^DRUGBANK:/i, "").toUpperCase()}`
    : rxnormId.test(text) ? text.toUpperCase() : null;
  const name = text.trim().toLowerCase();
  const search = id ? "n.id = $value" : "toLower(n.name) STARTS WITH $value";
  const searches = await Promise.all([["PrimeDrug", "DrugBank"], ["RxNormIngredient", "RxNorm"]].map(async ([label, system]) => {
    const { rows } = await run(`
      MATCH (n:${label}) WHERE ${search}
      RETURN n.id AS id, n.name AS name, n.release AS release, n.url AS url, n.source_line AS sourceLine,
        CASE WHEN toLower(n.name) = $name THEN 0 ELSE 1 END AS rank
      ORDER BY rank, name, id LIMIT 6
    `, { value: id ?? name, name });
    return rows.map((row) => ({ ...row, type: "medicine", system }));
  }));
  const [drugs, ingredients] = searches;
  const candidates = [...drugs, ...ingredients];
  const exactDrugs = drugs.filter((row) => row.rank === 0);
  const exactIngredients = ingredients.filter((row) => row.rank === 0);
  let term = id ? candidates[0] : exactDrugs.length === 1 ? exactDrugs[0]
    : !exactDrugs.length && exactIngredients.length === 1 ? exactIngredients[0] : null;
  if (!id && term && exactDrugs.length && exactIngredients.length) {
    const { rows } = await run(`MATCH (n:RxNormIngredient {id:$rx})-[e:RXNORM_CANDIDATE_FOR]->(m:PrimeDrug {id:$drug})
      WHERE ${usableBridge} RETURN m.id AS id`, { rx: exactIngredients[0].id, drug: term.id });
    if (exactIngredients.length !== 1 || rows.length !== 1) term = null;
  }
  return { term, rows: candidates.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name)).slice(0, limit) };
}

async function primeAssertions(id, direction, run) {
  const medicine = direction === "medicine";
  const condition = medicine ? "(d:Disease)" : "(d:Disease {id: $id})";
  const drug = medicine ? "(m:PrimeDrug {id: $id})" : "(m:PrimeDrug)";
  const result = await Promise.all(primeRelations.map(async ([relation, label]) => {
    const opposite = relation === "PRIMEKG_INDICATION" ? "PRIMEKG_CONTRAINDICATION"
      : relation === "PRIMEKG_CONTRAINDICATION" ? "PRIMEKG_INDICATION" : null;
    const { rows } = await run(`
      MATCH ${drug}-[e:${relation}]->${condition}
      WHERE NOT (type(e) = 'PRIMEKG_INDICATION' AND m.id = 'DRUGBANK:DB00982' AND d.id = 'MONDO:0005044')
      ${opposite ? `OPTIONAL MATCH (m)-[other:${opposite}]->(d)
      WITH m,d,e,other WHERE other IS NULL` : ""}
      MATCH (s:SourceRelease {id: e.source_id})
      WITH ${medicine ? "d" : "m"} AS term, e, s
      RETURN term.id AS id, term.name AS name, e.source_rows AS sourceRows, s.release AS release,
        s.terms_url AS url, s.url AS fileUrl
      ORDER BY name, id LIMIT 7
    `, { id });
    return { label, rows: rows.slice(0, limit), more: rows.length > limit };
  }));
  return result.filter(({ rows }) => rows.length);
}

async function groupedAssertions(id, direction, run) {
  const path = direction === "medicine"
    ? "(drug:PrimeDrug {id: $id})-[e]->(g:PrimeDiseaseGroup)"
    : "(drug:PrimeDrug)-[e]->(g:PrimeDiseaseGroup)-[:PRIMEKG_GROUP_MEMBER]->(:Disease {id: $id})";
  const { rows } = await run(`
    MATCH ${path}
    WHERE type(e) IN $types
      AND NOT (type(e) = 'PRIMEKG_INDICATION' AND drug.id = 'DRUGBANK:DB00982' AND g.name = 'hypertension')
    OPTIONAL MATCH (drug)-[other:PRIMEKG_INDICATION|PRIMEKG_CONTRAINDICATION]->(g)
    WHERE type(e) <> 'PRIMEKG_OFF_LABEL_USE' AND type(other) <> type(e)
    WITH drug, g, e, other WHERE other IS NULL
    MATCH (s:SourceRelease {id: e.source_id})
    RETURN drug.id AS drugId, drug.name AS drug, g.name AS group, g.member_ids AS memberIds,
      type(e) AS relation, e.source_rows AS sourceRows, s.release AS release, s.terms_url AS url, s.url AS fileUrl
    ORDER BY group, relation, drug, drugId LIMIT 7
  `, { id, types: primeRelations.map(([type]) => type) });
  const labels = new Map(primeRelations);
  return { rows: rows.slice(0, limit).map((row) => ({ ...row, label: labels.get(row.relation) })), more: rows.length > limit };
}

export async function researchDisease(id, run) {
  const [assertions, grouped, { rows: healthResources }] = await Promise.all([
    primeAssertions(id, "disease", run),
    groupedAssertions(id, "disease", run),
    run(`
      MATCH (:Disease {id: $id})-[b:INDEXED_HEALTH_TOPIC]->(t:MedlineTopic {language: 'English'})
        -[e:LISTS_RESOURCE]->(r:MedlineResource)
      MATCH (t)-[:DEFINED_IN]->(s:SourceRelease)
      RETURN r.title AS title, r.publisher AS publisher, r.url AS url, e.category AS category,
        t.title AS topic, t.url AS topicUrl, b.mesh_descriptor AS mesh, s.release AS release,
        e.position AS position
      ORDER BY position, topic, title LIMIT 8
    `, { id }),
  ]);
  return { assertions, grouped, healthResources };
}

export async function researchMedicine(term, run) {
  const isDrug = drugId.test(term.id);
  const { rows: crosswalk } = await run(`
    MATCH ${isDrug ? "(n:RxNormIngredient)" : "(n:RxNormIngredient {id: $id})"}
      -[e:RXNORM_CANDIDATE_FOR]->${isDrug ? "(m:PrimeDrug {id: $id})" : "(m:PrimeDrug)"}
    WHERE ${usableBridge}
    RETURN ${isDrug ? "n.id" : "m.id"} AS otherId, ${isDrug ? "n.name" : "m.name"} AS otherName,
      n.id AS rxnormId, n.source_line AS sourceLine, n.url AS url, e.release AS release, e.method AS method
    ORDER BY otherName, otherId LIMIT 3
  `, { id: term.id });
  const ids = isDrug ? crosswalk.map(({ rxnormId }) => rxnormId) : [term.id];
  const matchedDrug = !isDrug && crosswalk.length === 1 ? crosswalk[0] : null;
  const primeId = isDrug ? term.id : matchedDrug?.otherId;
  const [assertions, grouped, labelEvidence, { rows: reactions }] = await Promise.all([
    primeId ? primeAssertions(primeId, "medicine", run) : [],
    primeId ? groupedAssertions(primeId, "medicine", run) : { rows: [], more: false },
    prescriptionLabel(term.id, run),
    ids.length ? run(`
      MATCH (n:RxNormIngredient) WHERE n.id IN $ids
      MATCH (i:FaersIngredient)-[b:INGREDIENT_NAME_MATCH]->(n)
      MATCH (i)-[e:REPORTED_WITH_REACTION]->(t:FaersReaction)
      MATCH (s:SourceRelease {id: e.release_id})
      RETURN DISTINCT t.name AS name, e.report_count AS count, e.role_label AS role, s.release AS release,
        s.terms_url AS url, i.name AS reportedIngredient, b.method AS method
      ORDER BY count DESC, name, reportedIngredient LIMIT 8
    `, { ids }) : { rows: [] },
  ]);
  return { id: term.id, label: term.name, type: "medicine", system: term.system,
    interpreter: "Local graph", references: [], assertions, grouped, labelEvidence, matchedDrug, crosswalk, reactions, record: term };
}
