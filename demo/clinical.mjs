// Read source products independently of the research edges and pack listings.
// A shared ingredient cannot identify a specific product.
const product = `MATCH (n:RxNormIngredient {id:$id})-[m:LABEL_NAME_MATCH]->(l:USPrescriptionLabel)
      -[:DEFINED_IN]->(s:SourceRelease)
WITH l, m, s ORDER BY l.date DESC, l.id DESC LIMIT 1
OPTIONAL MATCH (l)-[:HAS_LABEL_SECTION]->(p:USLabelSection)
RETURN properties(l) AS label, m.method AS method, s.release AS release,
       collect({field:p.field, values:p.values}) AS sections`;

const variants = `MATCH (n:RxNormIngredient {id:$id})-[m:LABEL_VARIANT_MATCH]->(l:USLabelVariant)
      -[:DEFINED_IN]->(s:SourceRelease)
MATCH (l)-[:HAS_VARIANT_SECTION]->(p:USLabelVariantSection)
RETURN properties(l) AS label, m.method AS method, s.release AS release,
       collect({field:p.field, values:p.values}) AS sections
ORDER BY label.date DESC, label.id`;

const population = `MATCH (:Disease {id:$id})-[:EXACT_MATCH]->(o:SourceDisease)
      -[:HAS_ESTIMATE]->(p:PopulationEstimate)-[:DEFINED_IN]->(s:SourceRelease)
WHERE p.band <> 'Not yet documented'
RETURN DISTINCT o.id AS code, p.id AS id, p.kind AS kind, p.band AS band, p.location AS location,
       p.reference AS reference, s.id AS file, s.release AS release, s.terms_url AS url,
       s.attribution AS source, s.license AS license
ORDER BY CASE WHEN location = 'Worldwide' THEN 0 ELSE 1 END, location, kind, id`;

const join = (...parts) => parts.filter(Boolean).join(" · ");

const fields = [
  ["Indications and usage", "indications_and_usage"],
  ["Boxed warning", "boxed_warning"],
  ["Contraindications", "contraindications"],
  ["Dosage and administration", "dosage_and_administration"],
  ["Dosage forms and strengths", "dosage_forms_and_strengths"],
  ["Adverse reactions", "adverse_reactions"],
  ["Warnings and precautions", "warnings_and_cautions"],
  ["Warnings", "warnings"],
  ["Drug interactions", "drug_interactions"],
  ["Pediatric use", "pediatric_use"],
  ["Pregnancy", "pregnancy"],
  ["Use in specific populations", "use_in_specific_populations"],
  ["Mechanism of action", "mechanism_of_action"],
  ["Monitoring", "monitoring"],
  ["Laboratory tests", "laboratory_tests"],
];

const otcFields = [
  ["Active ingredient", "active_ingredient"],
  ["Purpose", "purpose"],
  ["Uses", "uses"],
  ["Uses", "indications_and_usage"],
  ["Directions", "directions"],
  ["Directions", "dosage_and_administration"],
  ["Warnings", "warnings"],
  ["Do not use", "do_not_use"],
  ["Ask a doctor", "ask_doctor"],
  ["Ask a doctor or pharmacist", "ask_doctor_or_pharmacist"],
  ["Stop use", "stop_use"],
  ["When using this product", "when_using"],
  ["Pregnancy or breast-feeding", "pregnancy_or_breast_feeding"],
  ["Keep out of reach of children", "keep_out_of_reach_of_children"],
  ["Overdose warning", "overdosage"],
  ["Other information", "other_safety_information"],
  ["Storage and handling", "storage_and_handling"],
];

function productLabel({ label, method, release, sections }) {
  const date = label.date.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
  const productType = label.product_type || "HUMAN PRESCRIPTION DRUG";
  const relation = join(label.brand_name, label.route, label.manufacturer_name, date);
  const locator = join(method, label.rx, label.id, "Version " + label.version, label.part, "Record " + label.record, release);
  const url = "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=" + encodeURIComponent(label.id);
  const texts = new Map(sections.filter(({ field }) => field).map(({ field, values }) => [field, values.join("\n")]));
  const labelFields = (productType === "HUMAN OTC DRUG" ? otcFields : fields)
    .flatMap(([name, key]) => [[name, key], [name + " tables", key + "_table"]]);
  return {
    label: { id: label.id, version: label.version, date, brand: label.brand_name,
      manufacturer: label.manufacturer_name, route: label.route, ingredientId: label.rx,
      part: label.part, record: label.record, release, productType },
    items: labelFields.flatMap(([name, field]) => {
      const detail = texts.get(field) ?? label[field];
      return detail?.trim() ? [{ name, field, relation, detail, source: "openFDA · DailyMed", url, locator: join(locator, field) }] : [];
    }),
  };
}

function populationEstimates(rows) {
  return {
    key: "prevalence", title: "Population estimates",
    description: "Orphanet groups estimates by measure and region. They do not predict an individual’s likelihood of disease.",
    items: rows.map((r) => ({
      name: r.band, relation: r.kind, detail: r.location, source: r.source, url: r.url,
      locator: join(r.file, r.release, r.code, "Estimate " + r.id, r.reference, r.license),
    })),
  };
}

export async function attachClinical(data, run) {
  const { subject } = data;
  const drug = subject.type === "medicine";
  const id = drug ? subject.ids.find((v) => v.startsWith("RXNORM:")) : subject.type === "disease" ? subject.id : null;
  if (!id) return data;
  const cypher = drug ? product : population;
  const params = { id };
  const { rows, elapsed } = await run(cypher, params);
  data.queries.push({ cypher, params, rows: rows.length, elapsed });
  if (!rows.length) return data;
  if (drug) {
    const alternatives = await run(variants, params);
    data.queries.push({ cypher: variants, params, rows: alternatives.rows.length, elapsed: alternatives.elapsed });
    const group = {
      key: "label", title: "US prescription label",
      description: "Each product label applies to its named product and route.",
      ...productLabel(rows[0]),
      variants: alternatives.rows.map(productLabel),
    };
    data.sections.unshift(group);
    await attachFormulations(data, group, run, [rows[0], ...alternatives.rows]);
  } else {
    data.sections.unshift(populationEstimates(rows));
  }
  return data;
}

const formulation = `MATCH (i:RxNormIngredient {id:$id})-[:LABEL_NAME_MATCH|LABEL_VARIANT_MATCH]->
      (p)-[:HAS_FORMULATION]->(f:DrugFormulation {scope:'openfda-label-edition'})
WHERE p.id IN $products AND p.version=f.product_version AND p.id=f.product_id
OPTIONAL MATCH (f)-[x:CONTAINS_INGREDIENT]->(i)
OPTIONAL MATCH (f)-[:HAS_STRENGTH_SOURCE]->(s)
RETURN p.id AS product, p.version AS version, f.route AS route, f.id AS formulation,
       x.literal AS substance, x.method AS method, s.field AS strengthField, f.strength_text AS strength`;
const reactionTerms = `MATCH (i:RxNormIngredient {id:$id})-[:LABEL_NAME_MATCH|LABEL_VARIANT_MATCH]->
      (p)-[:HAS_FORMULATION]->(f:DrugFormulation {scope:'openfda-label-edition'})
      -[:HAS_LABEL_REACTION_MENTION]->(m:LabelReactionMention)-[:MATCHES_PHENOTYPE_NAME]->(h:Phenotype),
      (m)-[:LOCATED_IN_LABEL_SECTION]->(s)<-[:HAS_LABEL_SECTION|HAS_VARIANT_SECTION]-(p)
WHERE p.id IN $products AND p.version=f.product_version AND p.id=f.product_id AND s.field=m.field
RETURN p.id AS product, p.version AS version, h.id AS id, h.name AS name,
       m.term AS term, m.field AS field, m.value_index AS idx, m.start AS start, m.end AS end
ORDER BY product, field, idx, start`;

async function attachFormulations(data, group, run, originals) {
  const all=[group,...group.variants];
  const params={id:group.label.ingredientId,products:all.map(g=>g.label.id)};
  async function read(cypher) {
    const {rows,elapsed}=await run(cypher,params);
    data.queries.push({cypher,params,rows:rows.length,elapsed});
    return rows;
  }
  const forms=await read(formulation);
  if(!forms.length) return;
  const terms=await read(reactionTerms);
  for (const [index,g] of all.entries()) {
    const sameProduct=r=>r.product===g.label.id && r.version===g.label.version;
    const form=forms.find(sameProduct);
    if(!form) continue;
    const contents=new Map(originals[index].sections.map(({field,values})=>[field,values?.map(v=>Array.from(v))]));
    const verified=terms.filter(sameProduct).flatMap(row=>{
      const value=contents.get(row.field)?.[row.idx];
      if (!value || value.slice(row.start,row.end).join("")!==row.term) return [];
      const radius=72;
      return [{...row, before:(row.start>radius?"…":"")+value.slice(Math.max(0,row.start-radius),row.start).join(""),
        after:value.slice(row.end,row.end+radius).join("")+(value.length>row.end+radius?"…":"")}];
    });
    g.formulation={...form,terms:verified};
  }
}
