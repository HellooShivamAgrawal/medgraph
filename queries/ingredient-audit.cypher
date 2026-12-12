MATCH (drug:PrimeDrug)<-[match:RXNORM_CANDIDATE_FOR]-(i:RxNormIngredient)
MATCH (drug)-[:WIKIDATA_ID]->(a:WikidataItem), (i)-[:WIKIDATA_ID]->(b:WikidataItem)
WHERE a.id <> b.id
RETURN drug.id AS drugBank, drug.name AS name, a.id AS drugItem,
       i.id AS rxNorm, i.name AS ingredient, b.id AS ingredientItem,
       match.wikidata_status AS review
ORDER BY name, drugBank, rxNorm
