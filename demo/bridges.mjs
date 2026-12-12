// Connections between explicit names in a short selection. Never send the
// selection to Cypher, a text model or a source site.
import { caseVocabulary } from "./case-workspace.mjs";
import { catalogIngredientAliases } from "./catalog-aliases.mjs";
import { resolveSearchMedicine } from "./search.mjs";

const dictionaries = new WeakMap();
const node = (id, name, type) => ({ id, name, type });
const words = text => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const normalize = text => words(text).join(" ");
const join = (...values) => values.filter(Boolean).join(" · ");
const ignored = new Set(("a about after age along an and are between but can cause causes common could day days disease does drug drugs " +
  "effect effects event events evidence finding findings for from has have health how illness in into is it link links " +
  "medical medicine medicines mild moderate name new normal of on or other patient patients people reaction reactions related " +
  "report reports severe side signs study symptom symptoms the therapy this time to treatment use was were what when which with " +
  "would years risk high low blood body skin person positive adult onset acute chronic rare disorder infection condition " +
  "loss pain unknown question water oxygen air increased decreased left right sudden change changes recurrent abnormal family").split(" "));

function eligible(text) {
  // A note or article deserves its own context-aware reader. Do not turn a
  // denial or a request for a treatment decision into a positive association.
  return text.length <= 600 && (text.match(/[.!?](?:\s|$)/g) ?? []).length < 3 &&
    !/https?:\/\/|\[\d+\]|\b(?:abstract|pmid|doi|bibliography|et al|clinical trial|in this study|placebo|cohort|meta.analysis|randomi[sz]ed)\b/i.test(text) &&
    !/\b(?:introduction|conclusions?|references|methods|results|discussion|participants)\s*[:\n]|\b(?:patients? (?:reports?|presents?|presented|denies)|history of|on examination|case report)\b/i.test(text) &&
    !/\b(?:no|not|never|without|den(?:y|ies|ied)|absent|negative|ruled? out|neither|uncertain|unlikely|unknown|unrelated|lack(?:s|ing)?|free of|cannot|\w+n['’]t)\b|\w-free\b/i.test(text) &&
    !/\b(?:dos(?:e|es|ing|age)|prescri\w*|should i|should we|safe to|how much|diagnos\w*|most likely|recommend\w*|what to take)\b|\d\s*(?:mcg|mg|ml|µg|iu)\b/i.test(text);
}

// Reuse the same two read-only ontology snapshots cached by case-evidence.
// The starter edition lacks OBO aliases. Its labels and the app's reviewed
// finding aliases remain available, only for IDs actually present in the file.
async function dictionary(run) {
  const index = new Map();
  function add(raw, term, rank) {
    const key = normalize(raw);
    if (key.length < 4 || key.length > 120 || ignored.has(key)) return;
    const old = index.get(key);
    if (old && old.rank > rank) return;
    if (!old || old.rank < rank) index.set(key, { rank, terms: [term] });
    else if (!old.terms.some(row => row.id === term.id)) old.terms.push(term);
  }
  const aliases = new Map(caseVocabulary.map(([id,...names]) => [id, names]));
  await Promise.all([
    ["Phenotype", "finding", 3], ["Disease", "disease", 4],
    ["PrimeDrug", "medicine", 5], ["RxNormIngredient", "medicine", 5],
    ["FaersReaction", "reaction", 1],
  ].map(async ([label, type, rank]) => {
    const ontology = type === "finding" || type === "disease";
    const { rows } = await run(`MATCH (n:${label})
    RETURN collect({id: n.id, name: n.name${ontology ? ", synonyms: n.synonyms_obo" : ""}}) AS items`);
    for (const item of rows[0]?.items ?? []) {
      const term = node(type === "reaction" ? "FAERS:" + item.id : item.id, item.name, type);
      add(term.name, term, rank);
      if (type !== "reaction") add(term.id, term, 9);
      for (const name of aliases.get(item.id) ?? []) add(name, term, 5);
      if (!item.synonyms) continue;
      for (const synonym of JSON.parse(item.synonyms)) {
        const alias = synonym.match(/^"([^"]+)" EXACT\b(?! DEPRECATED)/)?.[1];
        if (alias) add(alias, term, type === "disease" ? 3.5 : 2);
      }
    }
  }));
  for (const { alias } of await catalogIngredientAliases(run)) {
    const { rows } = await resolveSearchMedicine(alias, run);
    const rank = index.get(normalize(alias))?.rank ?? 5;
    for (const row of rows.filter(row => row.rank === 0)) add(alias, node(row.id, row.name, "medicine"), rank);
  }
  return index;
}

async function extract(text, run) {
  if (!dictionaries.has(run)) {
    const promise = dictionary(run).catch(error => { dictionaries.delete(run); throw error; });
    dictionaries.set(run, promise);
  }
  const index = await dictionaries.get(run);
  const found = new Map();
  for (const clause of text.split(/[,;.!?+\n/]/)) {
    const tokens = words(clause);
    for (let i = 0; i < tokens.length; ++i) {
      for (let end = Math.min(i + 9, tokens.length); end > i; --end) {
        const key = tokens.slice(i, end).join(" ");
        const hit = index.get(key);
        if (!hit) continue;
        let term = hit.terms.length === 1 ? hit.terms[0] : null;
        if (!term && hit.terms.every(t => t.type === "medicine")) {
          // The atlas only accepts an unambiguous RxNorm/DrugBank bridge
          // after rejecting Wikidata conflicts.
          const result = await resolveSearchMedicine(key, run);
          term = hit.terms.find(t => t.id === result.term?.id);
        }
        if (term) found.set(term.id, term);
        i = end - 1;
        break;
      }
    }
  }
  const terms = [...found.values()];
  return terms.some(t => t.type === "medicine") ? terms : terms.filter(t => t.type !== "reaction");
}

// Each returned statement is executable with exactly the attached bindings.
async function pathsFor(run, first, second) {
  const queries = [];
  function read(cypher, params, describe) {
    queries.push(Promise.resolve(run(cypher, params)).then(({rows}) =>
      rows.map(row => ({ ...describe(row), url: row.url, cypher, params }))));
  }
  const get = type => [first, second].find(term => term.type === type);
  const disease = get("disease"), finding = get("finding"), drug = get("medicine");
  const pair = { first: first.id, second: second.id };
  const shared = middle => [first, middle, second];

  if (first.type === "disease" && second.type === "disease") {
    read(`MATCH (:Disease {id:$first})-[a:DISEASE_IS_A|MONDO_DISEASE_RELATION]-(:Disease {id:$second})
MATCH (s:SourceRelease {id:'mondo.obo'})
RETURN startNode(a).id AS start, startNode(a).source_line AS line, type(a) AS kind,
       a.predicate AS predicate, a.obo_statement AS statement, s.url AS url`, pair, row => {
      const [from, to] = row.start === first.id ? [first, second] : [second, first];
      const parent = row.kind === "DISEASE_IS_A";
      return {
        title: parent ? "Disease hierarchy" : "MONDO relationship", nodes: [from, to], source: "MONDO",
        detail: parent ? `MONDO classifies ${from.name} as a type of ${to.name}.`
          : `MONDO links ${from.name} to ${to.name} with “${row.predicate.replaceAll("_", " ")}”.`,
        locator: join("mondo.obo entry at line " + row.line, row.statement || "is_a " + to.id),
      };
    });
  } else if (disease && finding) {
    const ids = { disease: disease.id, finding: finding.id };
    const nodes = [disease, finding];
    read(`MATCH (d:Disease {id:$disease})-[a:HAS_PUBLIC_FINDING|SOURCE_EXAMPLE]-(p:Phenotype {id:$finding})
MATCH (s:TopicReference {id:a.reference_id})
RETURN s.title AS title, s.id AS id, s.publisher AS publisher, s.url AS url, a.family AS family, a.name AS example`, ids, row => ({
      title: row.title, nodes, source: row.publisher, locator: join(row.id, row.example, row.family),
      detail: `This publication discusses ${disease.name} and ${finding.name.toLowerCase()} together.`,
    }));
    read(`MATCH (d:Disease {id:$disease})-[a:MONDO_PHENOTYPE_RELATION]->(:Phenotype {id:$finding})
MATCH (s:SourceRelease {id:'mondo.obo'})
RETURN a.predicate AS predicate, a.obo_statement AS statement, d.source_line AS line, s.url AS url`, ids, row => ({
      title: "MONDO relationship", nodes, source: "MONDO",
      detail: `The disease ontology links ${disease.name} to ${finding.name} with “${row.predicate.replaceAll("_"," ")}”.`,
      locator: join("mondo.obo entry at line " + row.line, row.statement),
    }));
    read(`MATCH (:Disease {id:$disease})-[:EXACT_MATCH]->(s:SourceDisease)-[a:ANNOTATED_WITH]->(:Phenotype {id:$finding})
WHERE a.aspect = 'P' AND a.qualifier IS NULL
MATCH (r:SourceRelease {id:'phenotype.hpoa'})
RETURN s.id AS id, a.source_line AS line, r.url AS url ORDER BY id, line LIMIT 5`, ids, row => ({
      title: "Positive HPO annotation", nodes, source: "HPO annotations",
      detail: `The ${row.id} record for ${disease.name} lists “${finding.name}”. An annotation cannot estimate likelihood.`,
      locator: join(row.id, "phenotype.hpoa line " + row.line),
    }));
  } else if (first.type === "finding" && second.type === "finding") {
    read(`MATCH (:Phenotype {id:$first})<-[a:HAS_PUBLIC_FINDING]-(d:Disease)-[b:HAS_PUBLIC_FINDING]->(:Phenotype {id:$second})
WHERE a.reference_id = b.reference_id
MATCH (s:TopicReference {id:a.reference_id})
RETURN d.id AS id, d.name AS name, s.id AS reference, s.title AS title, s.publisher AS publisher, s.url AS url
ORDER BY name, id LIMIT 5`, pair, row => ({
      title: row.title, source: row.publisher, locator: row.reference,
      nodes: shared(node(row.id, row.name, "disease")),
      detail: `This publication lists both findings in its material on ${row.name}.`,
    }));
    read(`MATCH (:Phenotype {id:$first})<-[a:ANNOTATED_WITH]-(s:SourceDisease)-[b:ANNOTATED_WITH]->(:Phenotype {id:$second})
WHERE a.aspect = 'P' AND a.qualifier IS NULL AND b.aspect = 'P' AND b.qualifier IS NULL
MATCH (s)<-[:EXACT_MATCH]-(d:Disease)
MATCH (r:SourceRelease {id:'phenotype.hpoa'})
RETURN d.id AS id, d.name AS name, r.url AS url, collect(DISTINCT s.id) AS records,
       collect(DISTINCT a.source_line) AS firstLines, collect(DISTINCT b.source_line) AS secondLines
ORDER BY toLower(name), id LIMIT 5`, pair, row => ({
      title: row.name, nodes: shared(node(row.id, row.name, "disease")), source: "HPO annotations",
      detail: "Both findings appear in the same disease record. HPO examples are alphabetical and do not estimate likelihood.",
      locator: join(row.records.join(", "), "phenotype.hpoa lines " + [...row.firstLines,...row.secondLines].join(", ")),
    }));
  } else if (drug && disease) {
    const start = drug.id.startsWith("RXNORM:")
      ? `MATCH (:RxNormIngredient {id:$drug})-[x:RXNORM_CANDIDATE_FOR]->(m:PrimeDrug)
WHERE coalesce(x.wikidata_status,'') <> 'conflict'` : "MATCH (m:PrimeDrug {id:$drug})";
    // The archived isotretinoin/hypertension indication is quarantined by
    // research-topics. Never reintroduce it as an ordinary treatment link.
    read(`${start}
MATCH (m)-[e:PRIMEKG_INDICATION|PRIMEKG_CONTRAINDICATION|PRIMEKG_OFF_LABEL_USE]->(d:Disease {id:$disease})
WHERE NOT (type(e) = 'PRIMEKG_INDICATION' AND m.id = 'DRUGBANK:DB00982' AND d.id = 'MONDO:0005044')
MATCH (s:SourceRelease {id:e.source_id})
WITH s, collect({kind:type(e), lines:e.source_rows}) AS edges
RETURN edges, s.terms_url AS url, s.release AS release`,
    {drug: drug.id, disease: disease.id}, row => ({
      title: ["PRIMEKG_INDICATION","PRIMEKG_CONTRAINDICATION"].every(k=>row.edges.some(e=>e.kind===k))
        ? "Conflicting PrimeKG entries" : "PrimeKG research link", nodes: [drug, disease], source: "PrimeKG",
      detail: `PrimeKG indexes ${row.edges.map(e=>"“"+e.kind.slice(8).toLowerCase().replaceAll("_"," ")+"”").join(" and ")} for this pair. Research links cannot establish a prescribing indication.`,
      locator: join(row.release,...row.edges.map(e=>e.kind+" · kg.csv rows "+e.lines.join(", "))),
    }));
  } else if (drug) {
    const ingredient = (term, key) => {
      const id = "{id:$" + key + "}";
      const rx = term.id.startsWith("RXNORM:");
      return `MATCH ${rx ? "" : `(:PrimeDrug ${id})<-[x${key}:RXNORM_CANDIDATE_FOR]-`}(:RxNormIngredient${rx ? " " + id : ""})
      <-[:INGREDIENT_NAME_MATCH]-(${key}:FaersIngredient)${rx ? "" : "\nWHERE coalesce(x" + key + ".wikidata_status,'') <> 'conflict'"}`;
    };
    const scope = "Reports cannot establish cause or estimate risk.";
    if (first.type === second.type) {
      read(`${ingredient(first,"first")}
${ingredient(second,"second")}
MATCH (first)-[a:REPORTED_WITH_REACTION]->(r:FaersReaction)<-[b:REPORTED_WITH_REACTION]-(second)
WHERE a.release_id = b.release_id AND first.id <> second.id AND a.role = 'PS' AND b.role = 'PS'
MATCH (s:SourceRelease {id:a.release_id})
RETURN r.id AS id, r.name AS name, a.report_count AS countA, b.report_count AS countB, s.terms_url AS url, s.id AS release
ORDER BY countA + countB DESC, name LIMIT 5`, pair, row => ({
        title: row.name, nodes: shared(node("FAERS:" + row.id, row.name, "reaction")),
        detail: `For this term, ${row.countA} ${row.countA === 1 ? "report names" : "reports name"} ${first.name} as a primary suspect and ${row.countB} ${row.countB === 1 ? "names" : "name"} ${second.name}. Separate counts cannot show an interaction or compare risks.`,
        source: "FDA AEMS", locator: join(row.release, row.id, first.id, second.id),
      }));
    } else {
      const other = finding ?? get("reaction");
      const term = finding ? `MATCH (p:Phenotype {id:$term})
OPTIONAL MATCH (p)<-[x:REACTION_TERM_XREF]-(linked:FaersReaction)` : "";
      // Allow an explicit UK spelling in HPO when the MedDRA cross-reference
      // is absent. Quotes are escaped inside the stored OBO synonym JSON.
      const match = finding ? String.raw`WHERE a.role = 'PS' AND (linked.id = r.id OR (linked IS NULL AND (
      toLower(p.name) = toLower(r.name) OR
      toLower(p.synonyms_obo) CONTAINS ('\\"' + toLower(r.name) + '\\" exact uk_spelling'))))`
        : "WHERE r.id = $term AND a.role = 'PS'";
      read(`${ingredient(drug,"drug")}
${term}
MATCH (drug)-[a:REPORTED_WITH_REACTION]->(r:FaersReaction)
${match}
MATCH (s:SourceRelease {id:a.release_id})
RETURN drug.name AS ingredient, r.name AS reaction, a.report_count AS reports, s.id AS release, s.terms_url AS url,
       ${finding ? "x.meddra_id" : "null"} AS code ORDER BY reports DESC LIMIT 5`,
      {drug: drug.id, term: other.id.replace(/^FAERS:/,"")}, row => ({
        title: row.reports.toLocaleString("en-US") + (row.reports === 1 ? " FDA report" : " FDA reports"),
        detail: `${row.reports === 1 ? "The report lists" : "The reports list"} ${row.ingredient} as a primary suspect and “${row.reaction}” as a reaction. ${scope}`,
        source: "FDA AEMS", nodes: [drug,other],
        locator: join(row.release, row.ingredient, row.reaction, row.code ? "MedDRA " + row.code
          : finding && finding.name.toLowerCase() !== row.reaction.toLowerCase() ? "HPO UK spelling" : "Exact name match"),
      }));
    }
  }
  return (await Promise.all(queries)).flat();
}

export async function findBridges(text, run) {
  const input = typeof text === "string" ? text.trim() : "";
  if (!input || !eligible(input)) return { entities: [], paths: [], truncated: false };
  const matches = await extract(input, run);
  const entities = matches.slice(0, 4);
  const work = entities.flatMap((first, i) => entities.slice(i+1).map(second => pathsFor(run, first, second)));
  // Show direct links before broader examples. Interleave pairs so that one
  // common finding cannot crowd out other links.
  const groups = (await Promise.all(work)).filter(group => group.length)
    .sort((a,b) => a[0].nodes.length - b[0].nodes.length);
  const examples = [];
  for (let n = 0; groups.some(group => n < group.length); n++) {
    for (const group of groups) if (group[n]) examples.push(group[n]);
  }
  return { entities, paths: examples.slice(0,4), truncated: matches.length > 4 || examples.length > 4 };
}
