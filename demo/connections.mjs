import { crossReferences } from "./wikidata.mjs";
import { conditionTitle } from "./practice.mjs";
import { catalogIngredientAliases, ingredientNameKey, matchCatalogIngredient } from "./catalog-aliases.mjs";

// Read only known relationship paths. Each request records the statements and
// bindings it actually used, including the name joins between source vocabularies.
const section = (key, title, description, items) => ({ key, title, description, items });
const target = (id, name, type) => ({ id, name, type });
const join = (...values) => values.filter(Boolean).join(" · ");
const count = (n, unit) => n.toLocaleString("en-IN") + " " + unit + (n === 1 ? "" : "s");
const unique = (rows, key) => [...new Map(rows.map((row) => [row[key], row])).values()];
const primeEdges = "PRIMEKG_INDICATION|PRIMEKG_CONTRAINDICATION|PRIMEKG_OFF_LABEL_USE";
const edgeLabels = {
  PRIMEKG_INDICATION: ["indications", "Indication"],
  PRIMEKG_CONTRAINDICATION: ["contraindications", "Contraindication"],
  PRIMEKG_OFF_LABEL_USE: ["offLabel", "Off-label use"],
};
const primeSource = "MATCH (s:SourceRelease {id:'primekg.kg.csv'})";
const primeFields = "s.terms_url AS url, s.release AS release";
const caution = "The archived hypertension link for isotretinoin needs review. Do not use it as a treatment indication.";

const pairKey = row => row.drugId + "|" + row.conditionId;

// Keep a group's claim separate from any claim made for a particular member.
// Even an identical display name cannot substitute for the original endpoint ID.
function primeEvidence(row, sides) {
  const [key, label] = edgeLabels[row.relation];
  const { indications, contraindications } = sides.get(pairKey(row));
  const opposed = key !== "offLabel" && indications && contraindications;
  const flagged = key === "indications" && row.drugId === "DRUGBANK:DB00982" &&
    (row.conditionId === "MONDO:0005044" || row.condition === "hypertension");
  const review = (opposed || flagged) ? {
    kind: opposed ? "opposed" : "disputed", drugId: row.drugId, drug: row.drug,
    conditionId: row.conditionId, condition: row.condition, grouped: Boolean(row.members),
    indications, contraindications, release: row.release,
  } : null;
  return {
    key, relation: opposed ? "Conflicting entries" : flagged ? "Flagged for review" : label,
    locator: join(row.release, "kg.csv rows " + row.lines.join(", "), row.drugId, row.conditionId, row.relation),
    caution: Boolean(review), ...(review ? { review } : {}),
  };
}

async function primeGroups(read, rows, sides) {
  const grouped = rows.filter(row => row.members);
  const groups = new Map();
  if (!grouped.length) return groups;
  // One read for all groups, irrespective of how many medicines share them.
  // An inactive MONDO ID stays in the source total but has no local link.
  const members = await read(`UNWIND $groups AS groupId
MATCH (g:PrimeDiseaseGroup {id:groupId})-[membership:PRIMEKG_GROUP_MEMBER]->(d:Disease)
MATCH (s:SourceRelease {id:membership.source_id})
OPTIONAL MATCH (d)<-[e:${primeEdges}]-(m:PrimeDrug)
WHERE e.source_id=s.id AND m.id IN $drugs
RETURN g.id AS groupId, d.id AS conditionId, d.name AS condition,
       m.id AS drugId, m.name AS drug, type(e) AS relation, e.source_rows AS lines, s.release AS release
ORDER BY condition, conditionId, relation`, {
    groups: [...new Set(grouped.map(r => r.conditionId))],
    drugs: [...new Set(grouped.map(r => r.drugId))],
  });
  const byGroup = new Map(), direct = new Map();
  for (const row of members) {
    if (!byGroup.has(row.groupId)) byGroup.set(row.groupId, new Map());
    byGroup.get(row.groupId).set(row.conditionId, row.condition);
    if (!row.drugId) continue;
    const pair = pairKey(row);
    if (!direct.has(pair)) direct.set(pair, new Map());
    direct.get(pair).set(row.relation, row);
    if (!sides.has(pair)) sides.set(pair, {});
    sides.get(pair)[edgeLabels[row.relation][0]] = row.lines;
  }
  for (const row of grouped) {
    if (groups.has(pairKey(row))) continue;
    const group = byGroup.get(row.conditionId) || new Map();
    groups.set(pairKey(row), {
      id: row.conditionId, name: row.condition, total: row.members.length,
      missingIds: row.members.filter(id => !group.has(id)),
      members: [...group].map(([id, name]) => ({
        ...target(id, name, "disease"),
        direct: Array.from(direct.get(row.drugId + "|" + id)?.values() || [], r => primeEvidence(r, sides)),
      })),
    });
  }
  return groups;
}

async function primeLinks(read, subject) {
  const medicine = subject.type === "medicine";
  const group = subject.type === "group";
  const path = medicine ? `(m:PrimeDrug {id:$id})-[e:${primeEdges}]->(d)`
    : `(d:${group ? "PrimeDiseaseGroup" : "Disease"} {id:$id})<-[e:${primeEdges}]-(m:PrimeDrug)`;
  const columns = `m.id AS drugId, m.name AS drug, d.id AS conditionId, d.name AS condition,
       d.member_ids AS members, type(e) AS relation, e.source_rows AS lines, ${primeFields}`;
  const primary = await read(`MATCH ${path}
MATCH (s:SourceRelease {id:e.source_id})
RETURN ${columns} ORDER BY condition, drug, relation`, { id: subject.id });
  const memberOf = medicine || group ? [] : await read(`MATCH (:Disease {id:$id})<-[:PRIMEKG_GROUP_MEMBER]-(d:PrimeDiseaseGroup)
      <-[e:${primeEdges}]-(m:PrimeDrug)
MATCH (s:SourceRelease {id:e.source_id})
RETURN ${columns} ORDER BY condition, drug, relation`, { id: subject.id });
  const byKey = { indications: [], contraindications: [], offLabel: [], grouped: [] };
  const rows = [...primary, ...memberOf];
  const sides = new Map();
  for (const row of rows) {
    const pair = pairKey(row);
    if (!sides.has(pair)) sides.set(pair, {});
    sides.get(pair)[edgeLabels[row.relation][0]] = row.lines;
  }
  const groups = group ? null : await primeGroups(read, rows, sides);
  for (const row of rows) {
    const { key, ...evidence } = primeEvidence(row, sides);
    const grouped = Boolean(row.members);
    const link = medicine ? target(row.conditionId, row.condition, grouped ? "group" : "disease")
      : target(row.drugId, row.drug, "medicine");
    byKey[grouped && !group ? "grouped" : key].push({
      name: link.name, target: link, researchKey: key, ...evidence,
      detail: evidence.review?.kind === "opposed" ? "PrimeKG lists both an indication and a contraindication for this pair. Check the specific product label." :
        evidence.caution ? caution : grouped ? join(!medicine && row.condition, count(row.members.length, "group member")) : "",
      source: "PrimeKG", url: row.url,
      ...(grouped && !group ? { group: groups.get(pairKey(row)) } : {}),
      ...(grouped && !group && !medicine ? { via: target(row.conditionId, row.condition, "group") } : {}),
    });
  }
  const note = group ? "These research links apply to the group as a whole."
    : "These links come from the PrimeKG research dataset. Check the product label for prescribing information.";
  return [
    section("indications", "Indications in PrimeKG", note, byKey.indications),
    section("contraindications", "Contraindications in PrimeKG", note, byKey.contraindications),
    section("offLabel", "Off-label uses in PrimeKG", note, byKey.offLabel),
    section("grouped", "Disease group links", "PrimeKG links the medicine to a group. Individual members may differ.", byKey.grouped),
  ];
}

async function diseaseGroup(read, id) {
  const [record] = await read(`MATCH (g:PrimeDiseaseGroup {id:$id})
${primeSource}
OPTIONAL MATCH (g)-[:PRIMEKG_GROUP_MEMBER]->(d:Disease)
RETURN g.name AS name, g.member_ids AS ids, ${primeFields}, collect({id:d.id, name:d.name}) AS members`, { id });
  if (!record) throw new RangeError("Unknown disease group.");
  const subject = { ...target(id, record.name, "group"), source: "PrimeKG", url: record.url, locator: record.release,
    definition: "PrimeKG lists " + count(record.ids.length, "MONDO identifier") + " in this group." };
  const members = record.members.filter((d) => d.id).sort((a, b) => a.name.localeCompare(b.name)).map((d) => ({
    name: d.name, relation: "Group member", detail: "", source: "PrimeKG", url: record.url,
    locator: join(d.id, record.release), target: target(d.id, d.name, "disease"),
  }));
  return { subject, sections: [section("diseases", "Member diseases", "Members available in the local MONDO release.", members),
    ...await primeLinks(read, subject)] };
}

const amountPattern = /\d+(?:\.\d+)?\s*(?:mcg|mg|µg|gm?|kg|ml|iu|miu|au|units?|million|billion)\b|\d+(?:\.\d+)?\s*%/gi;
const ingredientWithAmount = /^[\p{L}][\p{L}\s/-]*\s*\(?\d/iu;
const dosageForm = /\b(?:tablets?|capsules?|infusion|drops?|suspension|syrup|injection|solution|cream|ointment|gel|powder|granules?|patch(?:es)?|spray)\b/gi;
const dosageTerms = /\b(?:ip|bp|usp|paediatric|pediatric|oral|topical|for|per|ml|dispersible|chewable|delayed|extended|sustained|release|film|coated|film-coated)\b/gi;

export function catalogPackComposition(pack) {
  const names = new Set(pack.ingredients.filter((i) => i.id).flatMap((i) => [i.name, i.alias].filter(Boolean).map(ingredientNameKey)));
  if (pack.generic) {
    const description = ingredientNameKey(pack.generic);
    if (names.has(description)) return "single";
    const parts = description.split(/\s*\+\s*/);
    return parts.length > 1 && parts.every((part) => /^\p{L}[\p{L}\p{N}\s-]*$/u.test(part)) ? "combination" : "unknown";
  }

  const description = ingredientNameKey(pack.name);
  const parts = description.split(/\s+(?:and|with)\s+|,(?=\s|\p{L})\s*|\s*\+\s*/u);
  if (parts.filter((part) => ingredientWithAmount.test(part) && part.match(amountPattern)).length > 1) return "combination";
  if (parts.length !== 1) return "unknown";

  // The PMBI description must reduce to a known ingredient after removing
  // dosage information. Unparsed words may name an unlinked ingredient.
  if (!description.match(amountPattern) || !description.match(dosageForm)) return "unknown";
  const ingredient = ingredientNameKey(description.replace(amountPattern, " ").replace(dosageForm, " ")
    .replace(dosageTerms, " ").replace(/[()]/g, " "));
  return names.has(ingredient) ? "single" : "unknown";
}

async function packAliases(read) {
  return catalogIngredientAliases(async (cypher, params) => ({ rows: await read(cypher, params) }));
}

function aliasEvidence({ alias, source, url, locator }) {
  return { name: alias, source, url, locator };
}

async function packRows(read, id, aliases, single = false) {
  const fields = `MATCH (p)-[:LISTED_BY]->(s:SourceRelease)
OPTIONAL MATCH (p)-[:MENTIONS_INGREDIENT_NAME]->(i:RxNormIngredient)
RETURN properties(p) AS pack, s.attribution AS publisher, s.release AS release, s.url AS url,
       collect(DISTINCT {id:i.id, name:i.name}) AS ingredients
ORDER BY pack.name, pack.id`;
  const pattern = single ? "(p:PackListing {id:$id})"
    : "(:RxNormIngredient {id:$id})<-[:MENTIONS_INGREDIENT_NAME]-(p:PackListing)";
  const spellings = single ? [] : aliases.filter((alias) => alias.id === id).map(({ alias }) => alias.toLowerCase());
  const [direct, candidates] = await Promise.all([
    read(`MATCH ${pattern}\n${fields}`, { id }),
    spellings.length ? read(`MATCH (p:PackListing)
WHERE any(spelling IN $spellings WHERE toLower(coalesce(p.generic,p.name)) CONTAINS spelling)
${fields}`, { spellings }) : [],
  ]);
  const rows = new Map([...candidates, ...direct].map((r) => [r.pack.id, r]));
  const items = [];
  for (const { pack, ingredients, ...source } of rows.values()) {
    const links = ingredients.filter((i) => i.id);
    const description = pack.generic || pack.name;
    for (const alias of aliases) {
      if (!links.some((i) => i.id === alias.id) && matchCatalogIngredient(description, alias.alias)) links.push(alias);
    }
    const ingredient = links.find((i) => i.id === id);
    if (!single && !ingredient) continue;
    const detail = join(pack.generic, pack.strength, pack.form, pack.pack && "Pack " + pack.pack,
      Number(pack.mrp) > 0 ? "MRP ₹" + Number(pack.mrp).toFixed(2) : "MRP unavailable", pack.category);
    const linkedPack = { ...pack, ...source, ingredients: links };
    items.push({
      name: pack.name, relation: ingredient?.alias ? "Catalog name · " + ingredient.alias : "Ingredient mentioned", detail,
      source: pack.code ? "Jan Aushadhi · PMBI" : "Sun Pharma India",
      locator: join(pack.id, pack.locator, source.release), url: source.url + (pack.page ? "#page=" + pack.page : ""),
      target: target(pack.id, pack.name, "pack"),
      pack: { ...linkedPack, composition: catalogPackComposition(linkedPack) },
      ...(ingredient?.alias ? { evidence: aliasEvidence(ingredient) } : {}),
    });
  }
  return items.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }) || a.target.id.localeCompare(b.target.id));
}

async function packRecord(read, id) {
  const [row] = await packRows(read, id, await packAliases(read), true);
  if (!row) throw new RangeError("Unknown pack listing.");
  const { source, url, locator, pack } = row;
  const subject = { ...row.target, source, url, locator, pack, definition: row.detail };
  const items = pack.ingredients.map((i) => ({
    name: i.name, relation: i.alias ? "Catalog name · " + i.alias : "Ingredient name", detail: pack.generic || pack.name,
    source, url, locator: join(locator, i.id), target: target(i.id, i.name, "medicine"),
    ...(i.alias ? { evidence: aliasEvidence(i) } : {}),
  }));
  return { subject, sections: [section("medicines", "Ingredient records",
    "Names matched in the catalog description. Check the original pack for its full composition.", items)] };
}

const fdaScope = "Reports name a primary suspect ingredient and a reaction together. Counts cannot establish cause or estimate risk.";
async function fdaReports(read, term) {
  const reverse = term.type !== "medicine";
  const refs = term.type === "finding" ? await read(`MATCH (:Phenotype {id:$id})<-[e:REACTION_TERM_XREF]-(t:FaersReaction)
RETURN t.id AS id, e.meddra_id AS code`, { id: term.id }) : [];
  const byName = term.type === "finding" && !refs.length;
  const path = refs.length ? "(:Phenotype {id:$id})<-[:REACTION_TERM_XREF]-(t:FaersReaction)"
    : byName ? "(t:FaersReaction) WHERE toLower(t.name) = $name"
    : reverse ? "(t:FaersReaction {id:$id})"
    : term.id.startsWith("AEMS:") ? "(i:FaersIngredient {id:$id})"
    : "(:RxNormIngredient {id:$id})<-[:INGREDIENT_NAME_MATCH]-(i:FaersIngredient)";
  const rows = await read(`MATCH ${path}
MATCH (i:FaersIngredient)-[e:REPORTED_WITH_REACTION]->(t:FaersReaction)
MATCH (s:SourceRelease {id:e.release_id})
${reverse ? "OPTIONAL MATCH (i)-[:INGREDIENT_NAME_MATCH]->(n:RxNormIngredient)" : ""}
RETURN i.id AS ingredient, t.id AS reaction, e.role_label AS role, e.report_count AS reports,
       ${reverse ? "n.id AS rx, " : ""}s.terms_url AS url, s.release AS release, s.id AS releaseId
ORDER BY reports DESC, ingredient, reaction`, byName ? { name: term.name.toLowerCase() } : { id: term.id.replace(/^(FAERS|AEMS):/, "") });
  const items = rows.map((r) => {
    const link = reverse ? target(r.rx ?? "AEMS:" + r.ingredient, r.ingredient, "medicine")
      : target("FAERS:" + r.reaction, r.reaction, "reaction");
    return {
      name: link.name, target: link, relation: count(r.reports, "report"), count: r.reports,
      detail: join(r.role, refs.length && r.reaction),
      source: "FDA AEMS · " + r.release, url: r.url,
      locator: join(r.releaseId, r.ingredient, r.reaction, refs.find((ref) => ref.id === r.reaction)?.code),
    };
  });
  return section("reactions", reverse ? "Medicines in FDA reports" : "Reported reactions",
    (byName ? "The FDA term matches the finding by name. " : refs.length ? "HPO links the reaction term through MedDRA. " : "") + fdaScope, items);
}

const siderScope = "SIDER indexed terms in historical medicine labels. Counts refer to archive rows.";
async function siderLinks(read, term) {
  const drug = term.type === "medicine";
  const byName = !/^C(?:ID)?\d+$/.test(term.id);
  const node = drug ? "d" : "t";
  const other = drug ? "t" : "d";
  const seed = byName ? `MATCH (${node}:SiderConcept {is_drug:${drug}, search:$name})
WITH collect(${node}) AS matches WHERE size(matches) = 1
UNWIND matches AS ${node}` : `MATCH (${node}:SiderConcept {id:$id})`;
  const rows = await read(`${seed}
MATCH (d:SiderConcept)-[e:LABEL_REACTION_MENTION|LABEL_INDICATION_MENTION]->(t:SiderConcept)
MATCH (s:SiderRelease {id:e.source_id})
RETURN ${node}.id AS matched, ${other}.id AS id, ${other}.name AS name, type(e) AS kind,
       count(e) AS mentions, min(e.archive_row) AS firstRow, s.version AS version, s.archive_url AS url
ORDER BY name, id`, byName ? { name: term.name.toLowerCase() } : { id: term.id });
  const description = (byName ? "One archive term matched by name. " : "") + siderScope;
  return ["LABEL_INDICATION_MENTION", "LABEL_REACTION_MENTION"].map((kind, index) => {
    const items = rows.filter((r) => r.kind === kind).map((r) => ({
      name: r.name || "Unnamed archive entry", relation: index ? "Reaction mention" : "Indication mention",
      count: r.mentions, detail: count(r.mentions, "archive row"), source: "SIDER " + r.version, url: r.url,
      locator: join(r.matched, r.id, "edges.csv row " + r.firstRow),
      target: target(r.id, r.name || "Unnamed archive entry", drug ? "reaction" : "medicine"),
    }));
    return section(index ? "labelReactions" : "labelUses",
      index ? "Archived reaction mentions" : "Archived indication mentions", description, items);
  });
}

async function archivedTerm(read, id) {
  const fda = id.startsWith("FAERS:") || id.startsWith("AEMS:");
  const drug = id.startsWith("AEMS:") || id.startsWith("CID");
  const [row] = fda ? await read(`MATCH (n:${drug ? "FaersIngredient" : "FaersReaction"} {id:$id})-[:OBSERVED_IN_RELEASE]->(s:SourceRelease)
RETURN n.name AS name, s.terms_url AS url, s.release AS version`, { id: id.slice(id.indexOf(":") + 1) })
    : await read(`MATCH (n:SiderConcept {id:$id})
OPTIONAL MATCH (n)-[:ATC_CODE_IN_SIDER]->(a:AtcCode)
RETURN n.name AS name, collect(a.code) AS atc`, { id });
  if (!row) throw new RangeError("Unknown archive record.");
  const source = fda ? "FDA AEMS" : "SIDER";
  const subject = { ...target(id, row.name || "Unnamed archive entry", drug ? "medicine" : "reaction"), source,
    definition: fda ? fdaScope : siderScope, locator: join(id, row.version, row.atc?.join(", ")) };
  const sections = fda ? [await fdaReports(read, subject)] : await siderLinks(read, subject);
  subject.url = row.url ?? sections.find((s) => s.items.length)?.items[0].url;
  const vocabularies = drug ? [["RxNormIngredient", "rxnorm.cpc", "RxNorm", "medicine"]]
    : [["Phenotype", "hp.obo", "HPO", "finding"], ["Disease", "mondo.obo", "MONDO", "disease"]];
  const links = [];
  if (fda && !drug) {
    const refs = await read(`MATCH (:FaersReaction {id:$id})-[r:REACTION_TERM_XREF]->(n:Phenotype)
MATCH (s:SourceRelease {id:'hp.obo'})
RETURN n.id AS id, n.name AS name, r.meddra_id AS code, n.source_line AS line, s.url AS url`, { id: row.name });
    for (const r of refs) links.push({ name: r.name, relation: "MedDRA reference", detail: "", source: "HPO", url: r.url,
      locator: join(r.id, "Line " + r.line, "MedDRA " + r.code), target: target(r.id, r.name, "finding") });
  }
  for (const [label, file, publisher, type] of vocabularies) {
    if (!row.name || links.some((r) => r.target.type === type)) continue;
    const rows = await read(`MATCH (n:${label}) WHERE toLower(n.name) = $name
MATCH (s:SourceRelease {id:$file})
RETURN n.id AS id, n.name AS name, coalesce(n.url,s.url) AS url, n.source_line AS line`, { name: row.name.toLowerCase(), file });
    for (const r of rows) links.push({ name: r.name, relation: "Same name", detail: "", source: publisher,
      locator: join(r.id, "Line " + r.line), url: r.url, target: target(r.id, r.name, type) });
  }
  sections.unshift(section("identity", "Related records", "A shared term can have different meanings across sources.", links));
  return { subject, sections };
}

async function labelWarnings(read, subject) {
  const medicine = subject.type === "medicine";
  const filter = medicine ? "MATCH (i:DrugIngredient) WHERE toLower(i.name) = $name"
    : subject.type === "finding" ? "MATCH (a:MedicineAssertion)-[:DESCRIBES_REACTION]->(:Phenotype {id:$id})"
    : "MATCH (a:MedicineAssertion)-[:HAS_CONTEXT]->(:MedicineHistory)-[:ABOUT_CONDITION]->(:Disease {id:$id})";
  const rows = await read(`${filter}
MATCH (i:DrugIngredient)<-[:CONTAINS_INGREDIENT]-(:DrugProduct)-[:HAS_FORMULATION]->(f:DrugFormulation)
      -[:HAS_LABEL_ASSERTION]->(a:MedicineAssertion)-[e:DOCUMENTED_IN]->(s:MedicineSource)
OPTIONAL MATCH (a)-[:DESCRIBES_REACTION]->(p:Phenotype)
OPTIONAL MATCH (a)-[:HAS_CONTEXT]->(:MedicineHistory)-[:ABOUT_CONDITION]->(d:Disease)
RETURN DISTINCT f.name AS formulation, a.id AS id, a.kind AS kind, a.summary AS summary,
       e.section AS section, s.publisher AS source, s.release AS release, s.url AS url,
       p.id AS findingId, p.name AS finding, d.id AS diseaseId, d.name AS disease
ORDER BY formulation, section`, medicine ? { name: subject.name.toLowerCase() } : { id: subject.id });
  const items = rows.map((r) => {
    const link = r.findingId ? target(r.findingId, r.finding, "finding") :
      r.diseaseId ? target(r.diseaseId, r.disease, "disease") : null;
    return { name: r.formulation, relation: r.kind, detail: r.summary, source: r.source, url: r.url,
      locator: join(r.id, r.section, r.release), ...(medicine && link ? { target: link } : {}) };
  });
  return section("medicines", "Formulation warnings", "Each warning refers to the cited US formulation and clinical context.", items);
}

async function ingredientForms(read, rx, precise) {
  // Display the actual RxNorm edge. Never use it to transfer product or research evidence.
  const rows=await read(`MATCH ${precise ?
    "(i:RxNormIngredient {id:$id})-[e:RXNORM_FORM_OF]->(other:RxNormIngredient)" :
    "(i:RxNormIngredient {id:$id})<-[e:RXNORM_FORM_OF]-(other:RxNormIngredient)"}
RETURN other.id AS id, other.name AS name, other.url AS url, other.release AS release,
       e.source_line AS line, e.rui AS rui ORDER BY name`,{id:rx.id});
  return rows.map(r=>({name:r.name,source:"RxNorm",relation:precise?"Parent ingredient":"Precise form",
    target:target(r.id,r.name,"medicine"),url:r.url,locator:join(rx.id,r.id,r.release,
      "RXNREL.RRF line "+r.line,"form_of · RUI "+r.rui)}));
}

async function medicineRecord(read, id) {
  const fromDrug = id.startsWith("DRUGBANK:");
  const rows = await read(`${fromDrug ? `MATCH (m:PrimeDrug {id:$id})
OPTIONAL MATCH (n:RxNormIngredient)-[e:RXNORM_CANDIDATE_FOR]->(m)`
    : `MATCH (n:RxNormIngredient {id:$id})
OPTIONAL MATCH (n)-[e:RXNORM_CANDIDATE_FOR]->(m:PrimeDrug)`}
OPTIONAL MATCH (s:SourceRelease {id:'primekg.kg.csv'})
RETURN m.id AS drugId, m.name AS drug, m.prime_index AS idx, e.method AS method, e.wikidata_status AS review,
       n.id AS ingredientId, n.name AS ingredient, n.tty AS form, n.source_line AS line,
       n.url AS rxUrl, n.release AS rxRelease, ${primeFields}`, { id });
  if (!rows.length) throw new RangeError("Unknown medicine.");
  // Only a unique, imported crosswalk can produce a combined subject.
  const row = rows[0];
  const safe = rows.length === 1 && row.review !== "conflict";
  const drug = fromDrug || safe && row.drugId ? target(row.drugId, row.drug, "medicine") : null;
  const rx = !fromDrug || safe && row.ingredientId ? target(row.ingredientId, row.ingredient, "medicine") : null;
  const identity = [];
  if (rx) identity.push({ name: rx.name, source: "RxNorm", relation: row.form === "PIN" ? "Precise ingredient" : "Ingredient",
    detail: drug ? row.method : "", locator: join(rx.id, row.rxRelease, "RXNCONSO.RRF line " + row.line), url: row.rxUrl });
  if (drug) identity.push({ name: drug.name, source: "PrimeKG", relation: "DrugBank reference", detail: "",
    locator: join(drug.id, row.release, "PrimeKG index " + row.idx), url: row.url });
  const subject = { ...(drug ?? rx), ids: [drug?.id, rx?.id].filter(Boolean),
    source: identity.map((i) => i.source).join(" · "), url: identity[0].url,
    locator: identity.map((i) => i.locator).join(" · "), definition: "" };
  if (row.review === "conflict") subject.conflict = fromDrug ? row.ingredientId : row.drugId;
  const aliasQuery = rx ? packAliases(read) : Promise.resolve([]);
  const [aliases, packs, warnings, links, reports, archive, forms] = await Promise.all([
    aliasQuery, rx ? aliasQuery.then((rows) => packRows(read, rx.id, rows)) : [],
    subject.conflict ? null : labelWarnings(read, subject),
    drug ? primeLinks(read, drug) : [], rx ? fdaReports(read, rx) : null, subject.conflict ? [] : siderLinks(read, subject),
    rx ? ingredientForms(read,rx,row.form==="PIN") : [],
  ]);
  identity.push(...forms);
  const terms = aliases.filter((alias) => alias.id === rx?.id);
  if (terms.length) subject.aliases = terms.map(({ alias, source, url, locator }) => ({ alias, source, url, locator }));
  return { subject, sections: [
    section("packs", "Indian packs", "The catalogs list this ingredient by name. Prices are listed MRPs and availability can change.", packs),
    warnings, ...links, reports, ...archive,
    section("identity", "Source records", drug && rx ? "A unique normalized name connects these records. Product formulations can differ." : "", identity),
  ] };
}

async function ontologyLinks(read, subject) {
  const disease = subject.type === "disease";
  const { id } = subject;
  const label = disease ? "Disease" : "Phenotype";
  const seed = disease ? "(d:Disease {id:$id})" : "(p:Phenotype {id:$id})";
  const other = disease ? "p" : "d";
  const opposite = disease ? "finding" : "disease";
  const [annotations, curated, statements, hierarchy] = await Promise.all([
    read(`MATCH ${seed}
MATCH (d:Disease)-[:EXACT_MATCH]->(s:SourceDisease)-[a:ANNOTATED_WITH]->(p:Phenotype)
WHERE a.aspect = 'P' AND a.qualifier IS NULL
MATCH (r:SourceRelease {id:'phenotype.hpoa'})
RETURN ${other}.id AS id, ${other}.name AS name, r.url AS url,
       count(DISTINCT a.id) AS annotations, collect(DISTINCT s.id) AS sources, collect(DISTINCT a.source_line) AS lines
ORDER BY annotations DESC, name, id`, { id }),
    read(`MATCH ${seed}
MATCH (d:Disease)-[e:SOURCE_EXAMPLE|HAS_PUBLIC_FINDING]-(p:Phenotype)
MATCH (r:TopicReference {id:e.reference_id})
RETURN ${other}.id AS id, ${other}.name AS name, e.name AS example, e.family AS family,
       r.publisher AS publisher, r.url AS url, r.title AS title, r.id AS ref, type(e) AS kind
ORDER BY e.position, example`, { id }),
    read(`MATCH ${seed}
MATCH (d:Disease)-[r:MONDO_PHENOTYPE_RELATION]->(p:Phenotype)
MATCH (s:SourceRelease {id:'mondo.obo'})
RETURN ${other}.id AS id, ${other}.name AS name, d.name AS disease, p.name AS finding,
       r.predicate AS predicate, r.obo_statement AS statement, d.source_line AS line, s.url AS url ORDER BY name`, { id }),
    read(`MATCH (n:${label} {id:$id})-[r:${disease ? "DISEASE_IS_A" : "IS_A"}]-(m:${label})
RETURN DISTINCT m.id AS id, m.name AS name, startNode(r).id = n.id AS broader, m.source_line AS line
ORDER BY broader DESC, name`, { id }),
  ]);
  return [
    section("examples", disease ? "Findings in publications" : "Conditions in publications",
      "The cited sources describe these examples.", curated.map((r) => ({
        name: !disease && r.kind === "SOURCE_EXAMPLE" ? r.example : r.name, relation: r.family || "Reported finding",
        detail: disease && r.family ? r.example : r.title, source: r.publisher, locator: join(r.ref, r.id),
        url: r.url, target: target(r.id, r.name, opposite),
      }))),
    section(disease ? "findings" : "diseases", disease ? "Recorded findings" : "Conditions with this finding",
      "Positive HPO annotations from exact disease mappings. Record counts do not measure likelihood.", annotations.map((r) => ({
        name: r.name, relation: count(r.annotations, "annotation"), detail: count(r.sources.length, "source record"),
        count: r.annotations, sourceCount: r.sources.length, sourceIds: r.sources,
        source: "HPO annotations", url: r.url, locator: join(r.id, r.sources.join(", "), "phenotype.hpoa lines " + r.lines.join(", ")),
        target: target(r.id, r.name, opposite),
      }))),
    section("statements", "MONDO relationships", "Direct statements in the disease ontology.", statements.map((r) => ({
      name: r.name, relation: r.predicate.replaceAll("_", " "), detail: r.disease + " → " + r.finding,
      source: "MONDO", url: r.url, locator: join("mondo.obo line " + r.line, r.statement), target: target(r.id, r.name, opposite),
    }))),
    section("hierarchy", "Broader and narrower terms", "", hierarchy.map((r) => ({
      name: r.name, relation: r.broader ? "Broader term" : "More specific term", detail: "",
      source: subject.source, url: subject.url, locator: join(r.id, "Line " + r.line), target: target(r.id, r.name, subject.type),
    }))),
  ];
}

async function coding(read, subject) {
  const disease = subject.type === "disease";
  const [rows, alignments] = await Promise.all([
    read(`MATCH (n:${disease ? "Disease" : "Phenotype"} {id:$id})-[r:MONDO_CODE_CROSSREF|HAS_CODING_REFERENCE]->(c:CodingEntry)
MATCH (c)-[:DEFINED_IN]->(s:SourceRelease)
OPTIONAL MATCH (c)<-[:HAS_CODE_DETAIL]-(parent:CodingEntry)
OPTIONAL MATCH (c)-[:HAS_CODE_DETAIL]->(child:CodingEntry)
RETURN properties(c) AS code, r.method AS method, r.mondo_line AS line,
       parent.code AS parentCode, parent.title AS parentTitle, parent.source_line AS parentLine,
       s.url AS url, collect(properties(child)) AS children ORDER BY code.code`, { id: subject.id }),
    disease ? read(`MATCH (:Disease {id:$id})-[:EXACT_MATCH]->(n:SourceDisease)
      -[:PUBLISHED_ALIGNMENT]->(a:PublishedAlignment)-[:DEFINED_IN]->(s:SourceRelease)
RETURN n.id AS record, a.id AS id, a.code AS code, a.system AS system, a.relation AS relation,
       a.release AS release, s.url AS url ORDER BY code`, { id: subject.id }) : [],
  ]);
  const items = rows.flatMap((r) => [r.code, ...r.children.filter((c) => c?.code)].map((c, index) => ({
    name: c.code + " · " + c.title, source: join(c.system, c.release), url: r.url,
    code: c.code, title: c.title, reportable: c.reportable, subcode: Boolean(index),
    parentCode: index ? r.code.code : r.parentCode, parentTitle: index ? r.code.title : r.parentTitle,
    relation: index ? "Detail of " + r.code.code : r.method || "Coding reference",
    detail: join(c.reportable ? "Reportable in this release" : "Parent category",
      !index && r.parentCode && "Under " + r.parentCode + " · " + r.parentTitle),
    locator: join("Line " + c.source_line, !index && r.parentLine && "Parent line " + r.parentLine,
      index && "Via " + r.code.code, r.line && "MONDO line " + r.line),
  })));
  for (const a of alignments) items.push({ name: a.system + " " + a.code, source: "Orphadata", url: a.url,
    relation: "Published alignment", detail: "Mapping relation " + a.relation, locator: join(a.record, a.id, a.release) });
  return section("coding", "Coding references", "These source mappings do not assign a code to a patient.", items);
}

async function resources(read, subject) {
  const disease = subject.type === "disease";
  const { id, name } = subject;
  const [refs, docs, topics, related] = await Promise.all([
    read(`MATCH (n:${disease ? "Disease" : "Phenotype"} {id:$id})-[:HAS_TOPIC_REFERENCE|HAS_GUIDELINE_REFERENCE]->(r)
RETURN r.id AS id, r.kind AS kind, r.title AS title, r.summary AS summary,
       r.publisher AS publisher, r.date AS date, r.url AS url ORDER BY title`, { id }),
    read(`MATCH (d:ClinicalDocument) WHERE toLower(d.title) = $name
RETURN d.id AS id, d.source AS publisher, d.release AS release, d.title AS title, d.url AS url`, { name: name.toLowerCase() }),
    read(`${disease ? `MATCH (:Disease {id:$id})-[e:INDEXED_HEALTH_TOPIC|HAS_GENETICS_REFERENCE]->(t:MedlineTopic {language:'English'})`
      : `MATCH (t:MedlineTopic {language:'English'}) WHERE toLower(t.title) = $name`}
MATCH (t)-[:DEFINED_IN]->(s:SourceRelease)
OPTIONAL MATCH (t)-[l:LISTS_RESOURCE]->(r:MedlineResource)
RETURN t.id AS topic, t.title AS title, t.url AS url, t.summary_description AS summary, s.release AS release,
       ${disease ? "e.mesh_descriptor AS mesh, e.omim AS omim," : ""}
       r.title AS resource, r.url AS link, r.publisher AS publisher, l.category AS category, l.position AS position
ORDER BY title, position`, disease ? { id } : { name: name.toLowerCase() }),
    disease ? [] : read(`MATCH (:Phenotype {id:$id})-[e:SOURCE_EXAMPLE|MONDO_PHENOTYPE_RELATION|HAS_PUBLIC_FINDING]-(d:Disease)
      -[:HAS_TOPIC_REFERENCE|HAS_GUIDELINE_REFERENCE]->(r)
WHERE type(e) <> 'MONDO_PHENOTYPE_RELATION' OR e.predicate IN ['disease_has_feature','disease_has_major_feature']
RETURN DISTINCT d.id AS diseaseId, d.name AS disease, r.id AS id, r.kind AS kind, r.title AS title,
       r.publisher AS publisher, r.date AS date, r.url AS url, type(e) AS link ORDER BY title`, { id }),
  ]);
  const guidance = [], prevention = [], directory = [];
  for (const r of refs) {
    const items = r.kind === "Prevention" ? prevention : guidance;
    items.push({ name: r.title, relation: r.kind || "Guideline", detail: r.summary || "", source: r.publisher,
      locator: join(r.id, r.date), url: r.url });
  }
  for (const r of docs) {
    if (refs.some((ref) => ref.url.split("#")[0] === r.url)) continue;
    guidance.push({ name: r.title, relation: "Matching document title", detail: "", source: r.publisher.toUpperCase(),
      locator: join(r.id, r.release), url: r.url });
  }
  for (const t of unique(topics, "topic")) {
    guidance.push({ name: t.title, relation: disease ? (t.mesh ? "MeSH topic" : "Genetics reference") : "Matching topic title",
      detail: t.summary || "", source: "MedlinePlus", url: t.url, locator: join(t.topic, t.mesh, t.omim, t.release) });
  }
  for (const r of unique(related, "url")) {
    if (refs.some((ref) => ref.url === r.url)) continue;
    const items = r.kind === "Prevention" ? prevention : guidance;
    items.push({ name: r.title, relation: r.kind || "Guideline", detail: "For " + r.disease,
      source: r.publisher, locator: join(r.diseaseId, r.link, r.id, r.date), url: r.url,
      via: target(r.diseaseId, r.disease, "disease") });
  }
  const known = new Set([...guidance, ...prevention].map((r) => r.url));
  for (const r of topics) {
    if (!r.link || known.has(r.link) || !/^https?:\/\//i.test(r.link) || r.category?.startsWith("NON-DISPLAY")) continue;
    known.add(r.link);
    const items = r.category === "Prevention and Risk Factors" ? prevention : directory;
    items.push({ name: r.resource, relation: r.category, detail: "Listed under " + r.title, source: r.publisher || "MedlinePlus",
      locator: join("MedlinePlus", r.topic, "Item " + r.position, r.release), url: r.link });
  }
  return [
    section("guidance", "Guidance and overviews", "", guidance),
    section("prevention", "Prevention and risk factors", "", prevention),
    section("resources", "Further reading", "Resources listed by MedlinePlus.", directory),
  ];
}

const ddxLinks = "DDX_MATCH|LABEL_CANDIDATE|CODE_CANDIDATE";
const ddxRelation = { DDX_MATCH: "Name and code agree", LABEL_CANDIDATE: "Name candidate", CODE_CANDIDATE: "Code candidate" };

async function syntheticLinks(read, id) {
  const reverse = id.startsWith("MONDO:");
  // Read every candidate for the condition even on reverse navigation. A
  // single disease can conceal a disagreement with the other candidate.
  const seed = reverse ? `(c:SyntheticCondition)-[:${ddxLinks}]->(:Disease {id:$id})` : "(c:SyntheticCondition {id:$id})";
  const rows = await read(`MATCH ${seed}
OPTIONAL MATCH (c)-[e:${ddxLinks}]->(d:Disease)
MATCH (s:SourceRelease {id:'ddxplus/release_conditions.json'})
RETURN c.id AS condition, c.icd10 AS code, c.train_cases AS cases, s.id AS file, s.url AS url,
       collect(DISTINCT {id:d.id, name:d.name, line:d.source_line, kind:type(e)}) AS terms
ORDER BY condition`, { id: reverse ? id : id.slice(4) });
  const items = [];
  for (const r of rows) {
    const terms = r.terms.filter((d) => d.id);
    const conflict = terms.some((d) => d.kind === "LABEL_CANDIDATE") && terms.some((d) => d.kind === "CODE_CANDIDATE");
    for (const d of terms) {
      if (reverse && d.id !== id) continue;
      const link = reverse ? target("DDX:" + r.condition, conditionTitle(r.condition), "synthetic")
        : target(d.id, d.name, "disease");
      const note = conflict ? "The name and code point to different diseases." :
        d.kind !== "DDX_MATCH" ? "This candidate has no confirmed match." : "";
      items.push({ name: link.name, target: link, source: "DDXPlus · MONDO", url: r.url, caution: conflict,
        relation: ddxRelation[d.kind], detail: join("DDXPlus code " + r.code, note),
        locator: join(r.file, r.condition, d.kind, d.id, "mondo.obo line " + d.line) });
    }
  }
  if (reverse) return section("synthetic", "Synthetic interview labels",
    "DDXPlus labels describe simulated cases. A candidate shares only a name or code.", items);
  const [record] = rows;
  if (!record) throw new RangeError("Unknown DDXPlus condition.");
  const subject = { ...target(id, conditionTitle(record.condition), "synthetic"), source: "DDXPlus", url: record.url,
    locator: join(record.file, record.condition, "ICD-10 field " + record.code),
    definition: join(count(record.cases, "synthetic training case"), "DDXPlus code " + record.code,
      !items.length && "No matching disease name or code in the local mappings.") };
  const questions = await read(`MATCH (c:SyntheticCondition {id:$id})-[a:DDX_HAS_EVIDENCE]->(q:Evidence)
      <-[r:DDX_TRAIN_RATE]-(c)
OPTIONAL MATCH (q)-[:ASKS_ABOUT]->(p:Phenotype)
MATCH (s:SourceRelease {id:'ddxplus/release_evidences.json'}), (t:SourceRelease {id:'ddxplus/train.csv'})
RETURN q.id AS question, q.question AS text, a.role AS role, r.observed_yes AS yes, r.train_cases AS total,
       p.id AS hp, p.name AS finding, s.id AS file, s.url AS url, t.id AS training
ORDER BY yes DESC, question`, { id: record.condition });
  return { subject, sections: [
    section("mappings", "Disease mappings", "A confirmed link requires the name and code to identify the same disease.", items),
    section("questions", "Questions in the training cases",
      "Each percentage counts Yes answers for one question in synthetic cases with this label. It does not estimate a person’s risk.",
      questions.map((q) => ({
        name: q.text, relation: (100 * q.yes / q.total).toLocaleString("en-US", { maximumFractionDigits: 2 }) + "% Yes",
        detail: join(q.yes.toLocaleString("en-US") + " of " + count(q.total, "case"), q.finding),
        observedYes: q.yes, trainCases: q.total, source: "DDXPlus", url: q.url,
        locator: join(q.file, q.question, q.role, q.training, record.condition, q.hp),
        ...(q.hp ? { target: target(q.hp, q.finding, "finding") } : {}),
      }))),
  ] };
}

async function ontologyRecord(read, id) {
  const disease = id.startsWith("MONDO:");
  const [row] = await read(`MATCH (n:${disease ? "Disease" : "Phenotype"} {id:$id})
MATCH (s:SourceRelease {id:'${disease ? "mondo.obo" : "hp.obo"}'})
RETURN n.name AS name, n.definition AS definition, n.source_line AS line, s.id AS file, s.url AS url`, { id });
  if (!row) throw new RangeError("Unknown ontology term.");
  const subject = { ...target(id, row.name, disease ? "disease" : "finding"),
    source: disease ? "MONDO" : "HPO", url: row.url, locator: join(id, row.file + " line " + row.line),
    definition: (row.definition ?? "").replace(/^"(.*)"\s*\[.*\]$/s, "$1").replaceAll('\\"', '"') };
  const [links, references, codes, warnings, research, reports, archive, synthetic] = await Promise.all([
    ontologyLinks(read, subject), resources(read, subject), coding(read, subject), labelWarnings(read, subject),
    disease ? primeLinks(read, subject) : [], disease ? null : fdaReports(read, subject), siderLinks(read, subject),
    disease ? syntheticLinks(read, id) : null,
  ]);
  return { subject, sections: [...links.slice(0, 3), ...references, codes, warnings, ...research, reports, ...archive, synthetic, ...links.slice(3)] };
}

export async function connectionsApi(url, run) {
  const id = (url.searchParams.get("id") || "").trim().replace(/^DB(?=\d+$)/, "DRUGBANK:DB");
  if (!id || id.length > 1024) throw new RangeError("Choose a graph record.");
  const queries = [];
  async function read(cypher, params) {
    const trace = { cypher, params };
    queries.push(trace);
    const { rows, elapsed } = await run(cypher, params);
    trace.elapsed = elapsed;
    trace.rows = rows.length;
    return rows;
  }
  const record = /^(?:HP|MONDO):\d{7}$/.test(id) ? ontologyRecord
    : /^DDX:.{1,100}$/.test(id) ? syntheticLinks
    : /^(?:DRUGBANK:DB|RXNORM:)\d+$/.test(id) ? medicineRecord
    : /^(?:PMBI:\d+|Sun:\d+:\d+)$/.test(id) ? packRecord
    : /^PRIMEKG:MONDO_GROUP:\d+(?:_\d+)+$/.test(id) ? diseaseGroup
    : /^(?:CID\d{9}|C\d{7}|(?:AEMS|FAERS):.{1,240})$/.test(id) ? archivedTerm : null;
  if (!record) throw new RangeError("Choose a known graph identifier.");
  const { subject, sections } = await record(read, id);
  subject.ids ??= [subject.id];
  const related = await crossReferences(read, subject, subject.conflict);
  if (related) sections.push(related);
  return { subject, sections: sections.filter((s) => s?.items.length), queries };
}
