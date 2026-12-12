MATCH (d:Disease)-[:EXACT_MATCH]->(s:SourceDisease)
      -[a:ANNOTATED_WITH]->(p:Phenotype {id: 'HP:0002110'})
WHERE a.aspect = 'P' AND a.qualifier IS NULL
  AND d.id IN ['MONDO:0009061', 'MONDO:0016575']
RETURN d.name AS disease, d.id AS mondo_id, s.id AS source_id,
       p.name AS phenotype, a.original_hpo_id AS original_hpo_id,
       a.reference AS reference, a.evidence AS evidence,
       a.frequency AS frequency, a.biocuration AS biocuration, a.source_line AS source_line
ORDER BY mondo_id, source_id, source_line
