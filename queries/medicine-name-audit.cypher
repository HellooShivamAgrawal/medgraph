MATCH (r:RxNormIngredient)-[:RXNORM_CANDIDATE_FOR]->(d:PrimeDrug)
OPTIONAL MATCH (r)-[:WIKIDATA_ID]->(a:WikidataItem)
OPTIONAL MATCH (d)-[:WIKIDATA_ID]->(b:WikidataItem)
WITH r, d, a, b,
  CASE WHEN a IS NULL OR b IS NULL THEN 'incomplete'
       WHEN a.id = b.id THEN 'same item'
       ELSE 'different items' END AS outcome
RETURN outcome, count(*) AS pairs
ORDER BY pairs DESC;
