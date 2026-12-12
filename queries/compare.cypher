MATCH (d:Disease)-[:EXACT_MATCH]->(:SourceDisease)
      -[initial:ANNOTATED_WITH]->(seed:Phenotype {id: 'HP:0002110'})
WHERE initial.aspect = 'P' AND initial.qualifier IS NULL
  AND d.id IN ['MONDO:0009061', 'MONDO:0016575']
WITH DISTINCT seed, d
MATCH (d)-[:EXACT_MATCH]->(:SourceDisease)-[a:ANNOTATED_WITH]->(p:Phenotype)
WHERE p.id <> seed.id AND a.aspect = 'P' AND a.qualifier IS NULL
WITH p, collect(DISTINCT d.name) AS annotated_diseases
WHERE size(annotated_diseases) = 1
RETURN p.id AS hpo_id, p.name AS phenotype, annotated_diseases
ORDER BY phenotype, hpo_id
LIMIT 12
