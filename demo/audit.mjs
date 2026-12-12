import {readFile} from "node:fs/promises";

// Start from the name match, never the stored flag. A missing Wikidata path
// can mean absence OR non-uniqueness in the property export.
const compare = predicate => `MATCH (r:RxNormIngredient)-[:RXNORM_CANDIDATE_FOR]->(d:PrimeDrug)
OPTIONAL MATCH (r)-[:WIKIDATA_ID]->(a:WikidataItem)
OPTIONAL MATCH (d)-[:WIKIDATA_ID]->(b:WikidataItem)
WITH r, d, a, b WHERE ${predicate}`;

const traversals = {
  same: compare("a.id = b.id"),
  conflict: compare("a.id <> b.id"),
  incomplete: compare("a IS NULL OR b IS NULL"),
  discovery: `MATCH (r:RxNormIngredient)-[:WIKIDATA_ID]->(w:WikidataItem)<-[:WIKIDATA_ID]-(d:PrimeDrug)
OPTIONAL MATCH (r)-[e:RXNORM_CANDIDATE_FOR]->(d)
WITH r, d, w AS a, w AS b, e WHERE e IS NULL`,
};

// Match a precise ingredient reached from the *other* Wikidata item back
// to this exact parent. A common name or a shared QID alone is insufficient.
const pathQuery = `${traversals.conflict}
OPTIONAL MATCH (b)<-[:WIKIDATA_ID]-(p:RxNormIngredient)-[f:RXNORM_FORM_OF]->(r)
RETURN r.id AS rx, d.id AS drug, p.id AS form, p.name AS formName,
       r.source_line AS rxLine, p.source_line AS formLine, f.source_line AS line,
       f.rui AS rui, f.inverse_line AS inverseLine, f.inverse_rui AS inverseRui
ORDER BY rx, drug`;

const codeQuery = `${traversals.conflict}
RETURN r.id AS rx, d.id AS drug, r.spl_unii AS codes, r.spl_lines AS lines,
       a.review_json AS rxSnapshot, b.review_json AS drugSnapshot
ORDER BY rx, drug`;

const poolQuery = `${traversals.conflict}
MATCH (r)-[:LABEL_NAME_MATCH]->(l:USPrescriptionLabel)
MATCH (d)-[e:PRIMEKG_INDICATION|PRIMEKG_CONTRAINDICATION|PRIMEKG_OFF_LABEL_USE]->(:Disease)
RETURN r.id AS rx, d.id AS drug, l.brand_name AS brand, l.id AS product,
       count(DISTINCT e) AS links ORDER BY rx, drug`;

function direct(item,property){
  const claims=item[property] || [];
  const rank=claims.some(c=>c.rank==="preferred")?"preferred":"normal";
  return [...new Set(claims.filter(c=>c.rank===rank && c.snaktype==="value").map(c=>c.value))].sort();
}

export function codeCheck(row,record,label) {
  if(!record?.rxSnapshot || !record.drugSnapshot) return null;
  const left=JSON.parse(record.rxSnapshot),right=JSON.parse(record.drugSnapshot);
  const maps=(item,property,id)=> {
    const ids=direct(item,property);
    return ids.length===1 && ids[0]===id.split(":")[1];
  };
  if(!maps(left,"P3345",row.rx)||!maps(right,"P715",row.drug)) throw Error("Item revision changed");
  const spl=record.codes?record.codes.split(","):[];
  const lines=record.lines?record.lines.split(",").map(Number):[];
  const wiki=direct(left,"P652");
  if(spl.length!==lines.length) throw Error("UNII locator missing");
  const status=!spl.length||!wiki.length?"missing":spl.length!==1||wiki.length!==1?"multiple":
    spl[0]===wiki[0]?"match":"different";
  // The supplemental label is shown only if its active ingredient code is
  // exactly the one in this RxNorm row. No fallback on drug names.
  const product=status==="different" && label?.ingredient?.unii===spl[0]?label:null;
  return {status,spl,lines,wiki,product,alternative:direct(right,"P3345"),
    left:{label:left.label,revision:left.revision},right:{label:right.label,revision:right.revision}};
}

const pair = row=>row.rx+"|"+row.drug;
const index = rows=>new Map(rows.map(r=>[pair(r),r]));
async function labels(){
  try {return JSON.parse(await readFile(new URL("../data/curated/identity-labels.json",import.meta.url),"utf8")).labels;}
  catch(error){if(error.code==="ENOENT") return {}; throw error;}
}

export async function identityAudit(run) {
  const groups = await Promise.all(Object.entries(traversals).map(async ([key, path]) => {
    const cypher = `${path}
RETURN r.id AS rx, r.name AS rxName, a.id AS rxItem,
       d.id AS drug, d.name AS drugName, b.id AS drugItem${key==="incomplete"?",\n       r.wikidata_resolution AS rxReason, d.wikidata_resolution AS drugReason":""}
ORDER BY rxName, rx, drug`;
    const { rows } = await run(cypher);
    return { key, rows, cypher };
  }));
  const flagged=groups.find(g=>g.key==="conflict").rows;
  if(!flagged.length) return {groups};
  const [paths,codes,pool,external]=await Promise.all([run(pathQuery),run(codeQuery),run(poolQuery),labels()]);
  const forms=index(paths.rows),byCode=index(codes.rows),pooled=index(pool.rows);
  if(forms.size!==paths.rows.length||byCode.size!==codes.rows.length||pooled.size!==pool.rows.length)
    throw Error("Non-unique medicine audit path");
  for(const row of flagged){
    row.path=forms.get(pair(row));
    row.check=codeCheck(row,byCode.get(pair(row)),external[row.rx.split(":")[1]]);
    row.pool=pooled.get(pair(row)) || null;
  }
  const queries=[["Form links",pathQuery,paths],["Substance codes",codeQuery,codes],["Label and research",poolQuery,pool]]
    .map(([label,cypher,data])=>({label,cypher,rows:data.rows.length}));
  return {groups,queries};
}
