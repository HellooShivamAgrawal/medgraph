MATCH (p:DrugProduct)-[:HAS_FORMULATION]->(f:DrugFormulation)
      -[:HAS_LABEL_ASSERTION]->(a:MedicineAssertion)-[:HAS_CONTEXT]->(h:MedicineHistory),
      (p)-[entry:LISTED_IN]->(catalog:MedicineSource),
      (a)-[claim:DOCUMENTED_IN]->(label:MedicineSource)
WHERE h.id = 'prior-combination-jaundice'
MATCH (p)-[c:CONTAINS_INGREDIENT]->(i:DrugIngredient)
OPTIONAL MATCH (a)-[:DESCRIBES_REACTION]->(reaction:Phenotype)
RETURN p.name AS product, i.name AS ingredient, c.strength AS strength,
       catalog.url AS catalog, entry.locator AS catalog_record, h.name AS history,
       reaction.name AS reaction, label.jurisdiction AS jurisdiction,
       claim.section AS section, label.url AS label
ORDER BY product, ingredient
