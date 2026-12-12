MATCH (d:Disease)-[r:MONDO_PHENOTYPE_RELATION]->(p:Phenotype)
WHERE r.predicate IN ['disease_has_feature', 'disease_has_major_feature']
RETURN d.id AS mondo_id, d.name AS disease, r.predicate AS assertion,
       p.id AS hpo_id, p.name AS phenotype, r.obo_statement AS source_statement
ORDER BY mondo_id, hpo_id, assertion
LIMIT 12
