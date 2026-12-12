import { catalogIngredientAliases, ingredientNameKey, matchCatalogIngredient } from "./catalog-aliases.mjs";

const compositions = `MATCH (p:DrugProduct)-[entry:LISTED_IN]->(s:MedicineSource),
      (p)-[edge:CONTAINS_INGREDIENT]->(i:DrugIngredient)
RETURN p.id AS product, p.name AS name, p.detail AS detail, s.publisher AS publisher,
       s.url AS url, s.release AS release, entry.locator AS locator,
       i.id AS ingredient, i.name AS ingredient_name, edge.strength AS strength
ORDER BY product, ingredient`;

const assertions = `MATCH (p:DrugProduct)-[:HAS_FORMULATION]->(f:DrugFormulation)
      -[:HAS_LABEL_ASSERTION]->(a:MedicineAssertion)-[:HAS_CONTEXT]->(h:MedicineHistory),
      (a)-[edge:DOCUMENTED_IN]->(s:MedicineSource)
OPTIONAL MATCH (h)-[:ABOUT_CONDITION]->(condition:Disease)
OPTIONAL MATCH (a)-[:DESCRIBES_REACTION]->(reaction:Phenotype)
RETURN p.id AS product, f.name AS formulation, h.id AS history, a.kind AS kind,
       a.summary AS summary, edge.section AS section, s.url AS url, s.release AS release,
       condition.id AS condition, condition.name AS condition_name,
       reaction.id AS reaction, reaction.name AS reaction_name
ORDER BY product, history, section`;

const ingredientLibrary = `MATCH (i:DrugIngredient)-[:SAME_ACTIVE_INGREDIENT]->(d:SiderConcept)
RETURN i.id AS ingredient, d.id AS id`;

const histories = `MATCH (h:MedicineHistory)
RETURN h.id AS id, h.name AS name, h.detail AS detail ORDER BY id`;

export async function medicineApi(run) {
  const [products, evidence, context, library] = await Promise.all([
    run(compositions), run(assertions), run(histories), run(ingredientLibrary),
  ]);
  return { products: products.rows, evidence: evidence.rows, histories: context.rows, library: library.rows,
    queries: [products.cypher, evidence.cypher] };
}

const packCatalogQuery = `MATCH (p:PackListing)-[:LISTED_BY]->(s:SourceRelease)
  OPTIONAL MATCH (p)-[:MENTIONS_INGREDIENT_NAME]->(i:RxNormIngredient)
  WITH p, s, collect(DISTINCT {id:i.id,name:i.name}) AS ingredients
  RETURN collect({id:p.id,name:p.name,code:p.code,pack:p.pack,mrp:p.mrp,category:p.category,
    generic:p.generic,strength:p.strength,form:p.form,page:p.page,locator:p.locator,
    source:s.id,publisher:s.attribution,release:s.release,url:s.url,ingredients:ingredients}) AS catalog`;

const normalize = (text) => String(text ?? "").normalize("NFKC").toLowerCase()
  .replace(/(\d)\s+(?=mg|mcg|ml|gm|kg|g\b)/g, "$1").replace(/[^a-z0-9.]+/g, " ").trim();

export async function searchPacks(url, run, resolveMedicine) {
  const q = (url.searchParams.get("q") ?? "").trim();
  if (q.length > 120) throw new RangeError("Use up to 120 characters for a medicine search.");
  const offset = Number(url.searchParams.get("offset") ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError("Invalid results page.");
  const [{rows}, medicines, aliases] = await Promise.all([
    run(packCatalogQuery), q.length >= 2 ? resolveMedicine(q, run) : {rows:[],term:null},
    q.length >= 2 ? catalogIngredientAliases(run) : [],
  ]);
  const all = rows[0]?.catalog ?? [];
  const counts = {};
  for (const row of all) counts[row.source] = (counts[row.source] ?? 0) + 1;
  const base = { counts, total:0, packs:[], medicines:medicines.rows, ingredient:medicines.term };
  if (q.length < 2) return base;
  const words = normalize(q).split(" ").filter(Boolean);
  if (!words.length) return base;
  const key = ingredientNameKey(q);
  const ingredientIds = new Set(aliases.filter(({ name, alias }) =>
    [name, alias].some(value => ingredientNameKey(value) === key)).map(({ id }) => id));
  const ingredientNames = new Set(aliases.filter(({ id }) => ingredientIds.has(id)).flatMap(({ name, alias }) => [name, alias]));
  const matches = all.filter((p) => {
    if (ingredientIds.size) {
      return p.ingredients.some(({ id }) => ingredientIds.has(id)) ||
        [...ingredientNames].some(name => matchCatalogIngredient(p.generic || p.name, name));
    }
    const text = normalize([p.id,p.name,p.generic,p.code,p.strength,p.form,...p.ingredients.map(i=>i.name),...p.ingredients.map(i=>i.id)].join(" "));
    const fields = text.split(" ");
    return words.every(word => fields.some(token => token.startsWith(word)));
  }).sort((a,b)=>Number(b.code===q)-Number(a.code===q) || a.name.localeCompare(b.name, "en", {numeric:true}) || a.id.localeCompare(b.id));
  const unique = new Map(matches.flatMap(p => p.ingredients.filter(i=>i.id).map(i => [i.id,i])));
  if (!base.ingredient && unique.size===1) base.ingredient = {...unique.values().next().value,system:"RxNorm"};
  return {...base,total:matches.length,packs:matches.slice(offset,offset+25)};
}
