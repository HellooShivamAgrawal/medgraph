const kinds = {
  MONDO: { label: "Disease", edge: "DISEASE_IS_A" },
  HP: { label: "Phenotype", edge: "IS_A" },
};

const search = `MATCH (n)
WHERE (n:Disease OR n:Phenotype)
  AND (toLower(n.name) CONTAINS $term OR toLower(n.id) = $term
       OR toLower(coalesce(n.synonyms_obo, '')) CONTAINS $term)
RETURN n.id AS id, n.name AS name,
       CASE WHEN n:Disease THEN 'disease' ELSE 'finding' END AS type,
       CASE WHEN toLower(n.id) = $term OR toLower(n.name) = $term THEN 0
            WHEN toLower(n.name) STARTS WITH $term THEN 1
            WHEN toLower(n.name) CONTAINS $term THEN 2 ELSE 3 END AS rank
ORDER BY rank, size(name), name, id LIMIT 16`;

const path = `(d:Disease)-[:EXACT_MATCH]->(s:SourceDisease)-[a:ANNOTATED_WITH]->(p:Phenotype)`;

export const questionBank = [
  ["HP:0002027", "Abdominal pain", "Is abdominal pain recorded?"],
  ["HP:0000989", "Itching", "Is itching recorded?"],
  ["HP:0001945", "Fever", "Is fever recorded?"],
  ["HP:0001903", "Anemia", "Is anemia recorded?"],
  ["HP:0002240", "Enlarged liver", "Is an enlarged liver recorded?"],
  ["HP:0011985", "Very pale stools", "Are very pale stools recorded?"],
  ["HP:0040319", "Dark urine", "Is unusually dark urine recorded?"],
  ["HP:0002013", "Vomiting", "Is vomiting recorded?"],
  ["HP:0012378", "Fatigue", "Is persistent fatigue recorded?"],
  ["HP:0001824", "Weight loss", "Is weight loss recorded?"],
  ["HP:0012735", "Cough", "Is cough recorded?"],
  ["HP:0002094", "Shortness of breath", "Is shortness of breath recorded?"],
  ["HP:0002205", "Recurring respiratory infections", "Are recurring respiratory infections recorded?"],
  ["HP:0000508", "Drooping eyelid", "Is a drooping eyelid recorded?"],
  ["HP:0001324", "Muscle weakness", "Is muscle weakness recorded?"],
  ["HP:0000651", "Double vision", "Is double vision recorded?"],
];

const focus = {
  "HP:0000952": [0, 1, 2, 5, 6, 7, 8, 3, 4, 9],
  "HP:0000651": [13, 14, 8, 2, 11, 7, 3],
  "HP:0002110": [12, 10, 11, 2, 9, 8],
};

function requestId(url, name) {
  const value = url.searchParams.get(name) ?? "";
  if (!/^(MONDO|HP):[0-9]{7}$/.test(value)) throw new RangeError("Use a MONDO or HPO identifier");
  return value;
}

export async function exploreApi(url, run) {
  if (url.pathname === "/api/explore/search") {
    const term = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    if (term.length < 2 || term.length > 100) throw new RangeError("Enter between 2 and 100 characters");
    return run(search, { term });
  }

  if (url.pathname === "/api/explore/term") {
    const id = requestId(url, "id");
    const { label, edge } = kinds[id.split(":")[0]];
    const concept = await run(`MATCH (n:${label} {id: $id})
      RETURN n.id AS id, n.name AS name, n.definition AS definition, n.comment AS comment,
             n.synonyms_obo AS synonyms, n.xrefs_obo AS xrefs, n.source_line AS source_line`, { id });
    if (!concept.rows.length) return { concept: null };
    const hierarchy = await run(`MATCH (n:${label} {id: $id})-[r:${edge}]-(other:${label})
      RETURN DISTINCT other.id AS id, other.name AS name,
        CASE WHEN startNode(r).id = n.id THEN 'Broader term' ELSE 'More specific term' END AS direction
      ORDER BY direction, name LIMIT 18`, { id });
    const codes = await run(`
      MATCH (n:${label} {id: $id})
      MATCH (n)-[link:MONDO_CODE_CROSSREF|HAS_CODING_REFERENCE]->(c:CodingEntry)
      OPTIONAL MATCH (c)-[:DEFINED_IN]->(release:SourceRelease)
      RETURN DISTINCT c.code AS code, c.title AS code_title, c.release AS code_release,
             c.system AS code_system, c.reportable AS code_reportable, c.source_line AS code_source_line,
             release.url AS code_url, link.method AS code_method, link.mondo_line AS code_mondo_line,
             type(link) AS code_relationship
      ORDER BY code_system, code_release, code, code_method, code_mondo_line, code_source_line`, { id });
    const guidelines = await run(`
      MATCH (n:${label} {id: $id})-[:HAS_GUIDELINE_REFERENCE]->(g:GuidelineReference)
      RETURN DISTINCT g.title AS guideline, g.url AS guideline_url, g.date AS guideline_date,
             g.publisher AS guideline_publisher ORDER BY guideline`, { id });
    const references = await run(`MATCH (n:${label} {id: $id})-[:HAS_TOPIC_REFERENCE]->(r:TopicReference)
      RETURN r.kind AS kind, r.title AS title, r.publisher AS publisher, r.summary AS summary, r.url AS url
      ${label === "Disease" ? `UNION
      MATCH (n:Disease {id: $id})<-[example:SOURCE_EXAMPLE]-(:Phenotype)
      MATCH (r:TopicReference {id: example.reference_id})
      RETURN 'Mentioned in workflow' AS kind, r.title AS title, r.publisher AS publisher,
             example.name + ' appears under ' + example.family + ' in this source.' AS summary, r.url AS url` : ""}`, { id });
    const examples = label === "Phenotype" ? await run(`
      MATCH (n:Phenotype {id: $id})-[example:SOURCE_EXAMPLE]->(d:Disease)
      MATCH (reference:TopicReference {id: example.reference_id})
      OPTIONAL MATCH (d)-[:EXACT_MATCH]->(:SourceDisease)-[a:ANNOTATED_WITH]->(n)
      WHERE a.aspect = 'P' AND a.qualifier IS NULL
      RETURN d.id AS id, example.name AS name, example.family AS family, reference.title AS source,
             reference.url AS url, count(DISTINCT a.id) AS hpo_rows ORDER BY name`, { id }) : { rows: [] };
    const relations = label === "Disease" ? await run(`
      MATCH (n:Disease {id: $id})-[r:MONDO_DISEASE_RELATION]-(d:Disease)
      WHERE r.predicate IN ['predisposes_towards','disease_arises_from_feature',
                            'disease_shares_features_of','disease_has_feature','disease_has_major_feature']
      RETURN DISTINCT d.id AS id, d.name AS name, r.predicate AS predicate,
                      startNode(r).id = n.id AS outgoing ORDER BY predicate, name LIMIT 15`, { id }) : { rows: [] };
    const medicinePath = label === "Phenotype"
      ? "MATCH (n:Phenotype {id: $id})<-[:DESCRIBES_REACTION]-(a:MedicineAssertion)-[:HAS_CONTEXT]->(h:MedicineHistory)"
      : "MATCH (n:Disease {id: $id})<-[:ABOUT_CONDITION]-(h:MedicineHistory)<-[:HAS_CONTEXT]-(a:MedicineAssertion)";
    const medicines = await run(`${medicinePath}
      RETURN DISTINCT h.id AS history, h.name AS name ORDER BY name LIMIT 6`, { id });
    const publicationLinks = new Set(references.rows.map(({ url }) => url));
    const guidelineReferences = [];
    for (const row of guidelines.rows) {
      if (publicationLinks.has(row.guideline_url)) continue;
      publicationLinks.add(row.guideline_url);
      guidelineReferences.push({
        kind: "Guideline reference", title: row.guideline, url: row.guideline_url,
        publisher: row.guideline_publisher, date: row.guideline_date,
      });
    }
    return {
      medicines: medicines.rows,
      concept: concept.rows[0], hierarchy: hierarchy.rows, related: [...codes.rows, ...guidelines.rows],
      references: [...references.rows, ...guidelineReferences], examples: examples.rows, relations: relations.rows,
    };
  }

  if (url.pathname === "/api/explore/questions") {
    const id = requestId(url, "id");
    if (!id.startsWith("HP:")) throw new RangeError("Start with an observed finding");
    const items = (focus[id]?.map((index) => questionBank[index]) ?? questionBank).filter(([hp]) => hp !== id);
    const qs = items.map(([hp]) => hp);
    const results = await run(`
      MATCH (seed:Phenotype {id: $id})<-[a:ANNOTATED_WITH]-(:SourceDisease)<-[:EXACT_MATCH]-(d:Disease)
      WHERE a.aspect = 'P' AND a.qualifier IS NULL
      WITH d, count(DISTINCT a.id) AS annotations
      OPTIONAL MATCH (d)-[:EXACT_MATCH]->(:SourceDisease)-[b:ANNOTATED_WITH]->(other:Phenotype)
      WHERE other.id IN $qs AND b.aspect = 'P'
      RETURN d.id AS id, d.name AS name, annotations,
             collect(DISTINCT CASE WHEN b.qualifier IS NULL THEN other.id END) AS present,
             collect(DISTINCT CASE WHEN b.qualifier = 'NOT' THEN other.id END) AS absent
      ORDER BY name, id`, { id, qs });
    return { ...results, questions: items.map(([hp, name, prompt]) => ({ id: hp, name, prompt })) };
  }

  if (url.pathname === "/api/explore/neighbors") {
    const id = requestId(url, "id");
    const disease = id.startsWith("MONDO:");
    const offset = Number(url.searchParams.get("offset") ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) throw new RangeError("Invalid results offset");
    const at = disease ? "d" : "p";
    const other = disease ? "p" : "d";
    const linkedFindings = url.searchParams.has("finding") ? url.searchParams.getAll("finding") : null;
    if (linkedFindings && (!disease || linkedFindings.length > 20 || linkedFindings.some((hp) => !/^HP:\d{7}$/.test(hp)))) {
      throw new RangeError("Choose a disease and up to 20 HPO findings");
    }
    return run(`MATCH ${path}
      WHERE ${at}.id = $id AND a.aspect = 'P' AND a.qualifier IS NULL
        ${linkedFindings ? "AND p.id IN $linkedFindings" : ""}
      RETURN ${other}.id AS id, ${other}.name AS name,
             count(DISTINCT a.id) AS annotations, count(DISTINCT s.id) AS source_records
      ORDER BY annotations DESC, name, id SKIP $offset ${linkedFindings ? "" : "LIMIT 13"}`,
    linkedFindings ? { id, offset, linkedFindings } : { id, offset });
  }

  if (url.pathname === "/api/explore/evidence") {
    const disease = requestId(url, "disease");
    const finding = requestId(url, "finding");
    if (!disease.startsWith("MONDO:") || !finding.startsWith("HP:")) {
      throw new RangeError("Choose one disease and one finding");
    }
    const params = { disease, finding };
    const [annotations, ontology, publications] = await Promise.all([
      run(`MATCH ${path}
      WHERE d.id = $disease AND p.id = $finding AND a.aspect = 'P'
      RETURN s.id AS source_id, a.id AS id, a.reference AS reference, a.evidence AS evidence,
             a.source_line AS source_line, a.qualifier AS qualifier, a.frequency AS frequency,
             a.onset AS onset, a.sex AS sex, a.modifier AS modifier, a.biocuration AS biocuration
      ORDER BY source_id, source_line`, params),
      run(`MATCH (d:Disease {id: $disease})-[r:MONDO_PHENOTYPE_RELATION]->(p:Phenotype {id: $finding})
        RETURN r.predicate AS predicate, r.obo_statement AS statement, d.source_line AS source_line
        ORDER BY predicate, statement`, params),
      run(`MATCH (p:Phenotype {id: $finding})-[e:SOURCE_EXAMPLE]->(d:Disease {id: $disease})
        MATCH (r:TopicReference {id: e.reference_id})
        RETURN r.title AS title, r.publisher AS publisher, r.url AS url,
               e.name AS example, e.family AS family`, params),
    ]);
    return { ...annotations, ontology: ontology.rows, publications: publications.rows };
  }

  return null;
}
