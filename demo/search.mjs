import { oneEdit, spelling } from "./spelling.mjs";
import { caseVocabulary } from "./case-workspace.mjs";
import { byItem } from "./wikidata.mjs";
import { exploreApi } from "./explorer.mjs";
import { searchPacks } from "./medicine.mjs";
import { isMedicineId, resolveMedicine } from "./research-topics.mjs";
import { catalogIngredientAliases, ingredientNameKey } from "./catalog-aliases.mjs";

// Reviewed synonyms are an entry point to the same medicine records. The
// standard ingredient name lookup still decides whether a name bridge is usable.
export async function resolveSearchMedicine(text, run) {
  if (isMedicineId(text)) return resolveMedicine(text, run);
  const key = ingredientNameKey(text);
  const [literal, aliases] = await Promise.all([resolveMedicine(key, run), catalogIngredientAliases(run)]);
  const matchingNames = aliases.filter(({ alias }) => {
    const name = ingredientNameKey(alias);
    return name === key || (key.length >= 3 && name.startsWith(key));
  });
  const alternate = await Promise.all(matchingNames.map(async ({ alias, id, name, ...source }) => {
    const match = await resolveMedicine(name, run);
    const ingredient = match.rows.find(row => row.id === id) ?? (await resolveMedicine(id, run)).term;
    const record = match.term && match.rows.some(row => row.id === id && row.rank === 0)
      ? match.term : ingredient;
    if (!record) return null;
    return { ...record, rank: Number(ingredientNameKey(alias) !== key), alias, aliasSource: source };
  }));
  const rows = [...literal.rows];
  for (const row of alternate.filter(Boolean)) {
    const previous = rows.findIndex(item => item.id === row.id);
    if (previous === -1) rows.push(row);
    else if (rows[previous].rank > row.rank) rows[previous] = row;
  }
  const exactIds = new Set([
    ...literal.rows.filter(row => row.rank === 0).map(row => literal.term?.id ?? row.id),
    ...alternate.filter(row => row?.rank === 0).map(row => row.id),
  ]);
  return { rows, term: exactIds.size === 1 ? rows.find(row => exactIds.has(row.id)) : null };
}

async function exactLabelBrand(key, run) {
  if (isMedicineId(key)) return null;
  // A split Wikidata match disqualifies the optional PrimeKG shortcut.
  // Keep the direct RxNorm → label route when the exact brand is unique.
  const { rows } = await run(`
    MATCH (i:RxNormIngredient)-[:LABEL_NAME_MATCH|LABEL_VARIANT_MATCH]->(l)
      -[:DEFINED_IN]->(:SourceRelease {id:'openfda-labels'})
    WHERE (l:USPrescriptionLabel OR l:USLabelVariant)
      AND i.id = l.rx AND toLower(trim(l.brand_name)) = $key
    OPTIONAL MATCH (i)-[bridge:RXNORM_CANDIDATE_FOR]->(m:PrimeDrug)
    WHERE coalesce(bridge.wikidata_status,'') <> 'conflict'
    RETURN DISTINCT i.id AS ingredientId, i.name AS ingredient, l.generic AS generic, m.id AS drugId,
      m.name AS drug, l.id AS product, l.brand_name AS brand,
      l.version AS version, l.part AS part, l.record AS record
    LIMIT 2`, { key });
  if (rows.length !== 1) return null;
  const { ingredientId, ingredient, generic, drugId, drug, product, brand, version, part, record } = rows[0];
  if ([ingredient, generic, drug].some(name => ingredientNameKey(name) === key)) return null;
  if (drugId) {
    const reverse = await run(`MATCH (i:RxNormIngredient)-[:RXNORM_CANDIDATE_FOR]->(:PrimeDrug {id:$id})
      RETURN DISTINCT i.id AS id LIMIT 2`, { id: drugId });
    if (reverse.rows.length !== 1 || reverse.rows[0].id !== ingredientId) return null;
  }
  return {
    id: drugId || ingredientId, name: drug || ingredient, type: "medicine", system: drugId ? "DrugBank" : "RxNorm",
    alias: brand, product, aliasSource: {
      source: "openFDA · DailyMed", url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=" + encodeURIComponent(product),
      locator: [product, "Version " + version, part, "Record " + record].join(" · "),
    },
  };
}

// One search surface for identifiers, ontology aliases, ingredients and catalog listings.
// Only collapse an RxNorm / PrimeKG pair if the graph contains its explicit name link.
export async function searchAtlas(url, run) {
  const q = (url.searchParams.get("q") || "").trim();
  if (q.length < 2 || q.length > 100) throw new RangeError("Search using 2 to 100 characters.");
  const key = ingredientNameKey(q);
  const endpoint = new URL(url);
  endpoint.pathname = "/api/explore/search";
  endpoint.searchParams.set("q", key);
  const wikidata = /^Q[1-9]\d{0,14}$/i.test(q);
  const [termsResult, medicines, brand] = wikidata
    ? [{ rows: [] }, { medicines: await byItem(q.toUpperCase(), run), packs: [], total: 0 }, null]
    : await Promise.all([exploreApi(endpoint, run), searchPacks(url, run, resolveSearchMedicine), exactLabelBrand(key, run)]);
  const terms = {...termsResult,rows:termsResult.rows.map(row => ({ ...row }))};
  const sourceId = /^(?:OMIM|ORPHA):[0-9]+$/i.test(q);
  const code = /^[A-Z][0-9][A-Z0-9](?:\.[A-Z0-9]{1,4})?$/i.test(q);
  if (sourceId || code) {
    const redirect=await run(sourceId ?
      "MATCH (n:Disease)-[:EXACT_MATCH]->(:SourceDisease {id:$id}) RETURN DISTINCT n.id AS id, n.name AS name" :
      "MATCH (n)-[:MONDO_CODE_CROSSREF|HAS_CODING_REFERENCE]->(:CodingEntry {code:$id}) RETURN DISTINCT n.id AS id,n.name AS name",
      {id:q.toUpperCase()});
    if (redirect.rows.length) {
      const subjects=redirect.rows.map(r=>({...r,type:r.id.startsWith("HP:")?"finding":"disease",system:sourceId?"Source ID":"ICD-10-CM"}));
      return {subjects,exact:subjects.length===1 ? subjects[0].id : null,section:code?"coding":null,packs:[],total:0};
    }
  }
  const aliases = caseVocabulary.filter(([, ...names])=>names.some(name=>name.toLowerCase()===key));
  const aliasIds = new Set(aliases.map(([id])=>id));
  const synonymCandidates = terms.rows.filter(row => row.rank === 3).map(row => row.id);
  if (synonymCandidates.length) {
    const { rows } = await run(`MATCH (n) WHERE n.id IN $ids
      RETURN n.id AS id, n.synonyms_obo AS synonyms`, { ids: synonymCandidates });
    for (const { id, synonyms } of rows) {
      const alias = JSON.parse(synonyms || "[]")
        .map(value => value.match(/^"([^"]+)" EXACT\b(?! DEPRECATED)/)?.[1])
        .find(value => ingredientNameKey(value) === key);
      if (!alias) continue;
      aliasIds.add(id);
      const row = terms.rows.find(term => term.id === id);
      Object.assign(row, { alias, rank: 0 });
    }
  }
  if (key === "dizziness") aliases.push(["HP:0002321","Vertigo"]);
  if (aliases.length) {
    const {rows} = await run(`MATCH (p:Phenotype) WHERE p.id IN $ids RETURN p.id AS id, p.name AS name`,
      {ids:aliases.map(([id])=>id)});
    for (const row of rows) {
      const label = aliases.find(([id])=>id===row.id)[1];
      terms.rows = terms.rows.filter(x=>x.id!==row.id);
      terms.rows.unshift({...row,type:"finding",rank:-1,alias:key==="dizziness"?"Related term":label});
    }
  }
  let suggestions=false;
  if (!terms.rows.length && !medicines.medicines.length && !medicines.total && !wikidata && !brand) {
    const similar = await spelling(q, run);
    if (key.length >= 5) {
      const reviewed = await catalogIngredientAliases(run);
      for (const { alias } of reviewed.filter(row => oneEdit(key, ingredientNameKey(row.alias)))) {
        const { term } = await resolveSearchMedicine(alias, run);
        if (term && !similar.some(row => row.id === term.id)) similar.push({ ...term, rank: 1 });
      }
    }
    suggestions=similar.length>0;
    for(const hit of similar) {
      if(hit.type==="medicine") medicines.medicines.push(hit);
      else terms.rows.push({...hit,system:null});
    }
  }
  const ids = medicines.medicines.map(m => m.id);
  const pairs = ids.length > 1 ? (await run(`MATCH (i:RxNormIngredient)-[bridge:RXNORM_CANDIDATE_FOR]->(m:PrimeDrug)
    WHERE m.id IN $ids AND i.id IN $ids AND coalesce(bridge.wikidata_status,'') <> 'conflict' RETURN m.id AS drug, i.id AS ingredient`, { ids })).rows : [];
  const merged = new Set(pairs.filter(a => pairs.filter(b => b.ingredient === a.ingredient || b.drug === a.drug).length === 1)
    .map(a => a.ingredient));
  const hits = [...terms.rows, ...medicines.medicines.filter(m => !merged.has(m.id))];
  const exact = r => aliasIds.has(r.id) ||
    [r.name, r.id, r.id.replace(/^DRUGBANK:/,""), r.aliasSource ? r.alias : null].some(value => ingredientNameKey(value) === key);
  const subjects = hits.sort((a,b) => Number(exact(b))-Number(exact(a)) || a.rank-b.rank || a.name.length-b.name.length)
    .map(({name,id,type,system,alias,aliasSource}) => ({name,id,type,system,alias,aliasSource}));
  const packs = medicines.packs.map(({name,id,code,pack,strength,source,mrp,generic}) =>
    ({id,name,code,pack,strength,source,mrp,generic,type:"pack"}));
  const matches = suggestions ? [] : wikidata ? subjects : subjects.filter(exact);
  const direct = packs.filter(p => p.code === q || p.id.toLowerCase() === q.toLowerCase());
  if (brand && !matches.length && !direct.length) {
    return { subjects: [brand, ...subjects.filter(row => row.id !== brand.id)], packs, spelling: false,
      total: medicines.total, exact: brand.id, section: "label", product: brand.product };
  }
  return { subjects, packs, spelling:suggestions, total: medicines.total,
    exact: matches.length === 1 ? matches[0].id : !matches.length && direct.length === 1 ? direct[0].id : null };
}
