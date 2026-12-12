MATCH (c:SyntheticCondition {id: 'Myasthenia gravis'})-[:DDX_MATCH]->(d:Disease)
      -[:EXACT_MATCH]->(s:SourceDisease)-[a:ANNOTATED_WITH]->(p:Phenotype)
MATCH (c)-[r:DDX_TRAIN_RATE]->(q:Evidence {id: 'E_52'})-[:ASKS_ABOUT]->(p)
WHERE a.qualifier IS NULL AND a.aspect = 'P'
RETURN c.id AS ddx_condition, d.id AS mondo_id, q.id AS question_id, p.id AS hpo_id,
       p.name AS phenotype, s.id AS source_id, a.reference AS reference,
       a.source_line AS hpoa_line, r.observed_yes AS synthetic_yes, r.train_cases AS synthetic_total
ORDER BY source_id, hpoa_line
