// Reviewed names used for ingredient navigation. Product descriptions and
// external synonym citations stay attached to the alias that they support.
const reviewedNames = [
  {
    alias: "Paracetamol", id: "RXNORM:161", name: "acetaminophen",
    pack: "PMBI:1664", phrase: "Paracetamol/Acetaminophen",
  },
  {
    alias: "Amoxycillin", id: "RXNORM:723", name: "amoxicillin",
    product: "pmbi-45-rc199",
  },
  {
    alias: "APAP", id: "RXNORM:161", name: "acetaminophen",
    source: "NCI Drug Dictionary", locator: "Acetaminophen · Synonym",
    url: "https://www.cancer.gov/publications/dictionaries/cancer-drug/def/acetaminophen",
  },
];

export const ingredientNameKey = text => String(text ?? "").normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");

export function matchCatalogIngredient(text, name) {
  const key = ingredientNameKey(name);
  if (!key) return false;
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}-])${escaped}(?=$|[^\\p{L}\\p{N}-])`, "u")
    .test(ingredientNameKey(text));
}

const proofs = `
  MATCH (p:PackListing)-[:LISTED_BY]->(s:SourceRelease),
        (p)-[:MENTIONS_INGREDIENT_NAME]->(i:RxNormIngredient)
  WHERE p.id IN $packs AND i.id IN $ids
  RETURN p.id AS context, coalesce(p.generic, p.name) AS wording, i.id AS id, i.name AS name,
         s.attribution AS source, s.url AS url, p.locator AS locator, s.release AS release
  UNION
  MATCH (p:DrugProduct)-[e:LISTED_IN]->(s:MedicineSource),
        (p)-[:CONTAINS_INGREDIENT]->(n:DrugIngredient)
  WHERE p.id IN $products
  MATCH (i:RxNormIngredient)
  WHERE i.id IN $ids AND toLower(i.name) = toLower(n.name)
  RETURN p.id AS context, p.name AS wording, i.id AS id, i.name AS name,
         s.publisher AS source, s.url AS url, e.locator AS locator, s.release AS release
  UNION
  MATCH (i:RxNormIngredient)
  WHERE i.id IN $ids
  RETURN null AS context, null AS wording, i.id AS id, i.name AS name,
         null AS source, null AS url, null AS locator, null AS release
`;

const byDatabase = new WeakMap();

async function loadAliases(run) {
  const { rows } = await run(proofs, {
    ids: [...new Set(reviewedNames.map(row => row.id))],
    packs: reviewedNames.flatMap(row => row.pack ? [row.pack] : []),
    products: reviewedNames.flatMap(row => row.product ? [row.product] : []),
  });
  return reviewedNames.flatMap(({ alias, id, name, pack, product, phrase, source, url, locator }) => {
    const proof = rows.find(row => row.id === id && ingredientNameKey(row.name) === ingredientNameKey(name)
      && (pack || product ? row.context === (pack || product) && matchCatalogIngredient(row.wording, phrase || alias) : !row.context));
    if (!proof) return [];
    return [{ alias, id, name: proof.name, source: source || proof.source, url: url || proof.url,
      locator: locator || [proof.locator, proof.release, phrase || alias].filter(Boolean).join(" · ") }];
  });
}

export function catalogIngredientAliases(run) {
  if (!byDatabase.has(run)) {
    byDatabase.set(run, loadAliases(run).catch(error => {
      byDatabase.delete(run);
      throw error;
    }));
  }
  return byDatabase.get(run);
}
