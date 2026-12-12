MATCH (c:SyntheticCondition)-[r:DDX_TRAIN_RATE]->(q:Evidence {id: $evidence})
OPTIONAL MATCH (c)-[:DDX_MATCH]->(d:Disease)
OPTIONAL MATCH (q)-[:ASKS_ABOUT]->(p:Phenotype)
RETURN q.id AS evidence_id, c.id AS condition, d.id AS mondo_id,
       p.id AS hpo_id, p.name AS phenotype,
       r.observed_yes AS training_yes, r.train_cases AS training_total
ORDER BY training_yes DESC, condition
LIMIT 5
