MATCH (p:PackListing)-[:MENTIONS_INGREDIENT_NAME]->(i:RxNormIngredient)
MATCH (i)-[:WIKIDATA_ID]->(w:WikidataItem {id:'Q287029'})<-[:WIKIDATA_ID]-(m:PrimeDrug)
MATCH (i)-[:LABEL_NAME_MATCH]->(l:USPrescriptionLabel)-[:DEFINED_IN]->(s:SourceRelease)
MATCH (m)-[e:PRIMEKG_INDICATION]->(d:Disease)
RETURN DISTINCT p.name AS product, p.mrp AS listedMRP, i.name AS ingredient,
       w.id AS item, l.id AS labelSet, s.release AS labelRelease,
       d.name AS researchClaim, e.source_rows AS claimRows
ORDER BY product
