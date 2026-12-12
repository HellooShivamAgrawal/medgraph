MATCH (p:Phenotype {id: 'HP:0002110'})-[:IS_A]->(parent:Phenotype)
RETURN p.id AS hpo_id, p.name AS phenotype, parent.id AS parent_id, parent.name AS parent
ORDER BY parent_id
