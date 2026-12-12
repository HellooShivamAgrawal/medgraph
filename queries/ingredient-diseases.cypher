MATCH (i:RxNormIngredient {id: $ingredient})-[m:RXNORM_CANDIDATE_FOR]->(p:PrimeDrug)-[r]->(d)
WHERE type(r) IN ['PRIMEKG_INDICATION', 'PRIMEKG_OFF_LABEL_USE', 'PRIMEKG_CONTRAINDICATION']
RETURN i.name AS ingredient, m.method AS name_match, p.id AS drug,
       type(r) AS assertion, labels(d) AS target_type, d.name AS target, d.id AS target_id,
       r.source_id AS source, r.source_rows AS csv_rows
ORDER BY assertion, target_id
