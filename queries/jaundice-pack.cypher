MATCH (finding:Phenotype {id:'HP:0000952'})
MATCH (drug:FaersIngredient)-[e:REPORTED_WITH_REACTION]->(term:FaersReaction)
WHERE toLower(term.name) = toLower(finding.name)
MATCH (drug)-[:INGREDIENT_NAME_MATCH]->(rx:RxNormIngredient {id:'RXNORM:161'})
MATCH (rx)<-[:MENTIONS_INGREDIENT_NAME]-(alias:PackListing {id:'PMBI:1664'})-[:LISTED_BY]->(catalog:SourceRelease)
MATCH (pack:PackListing {id:'PMBI:23'})-[:LISTED_BY]->(catalog)
WHERE toLower(alias.name) CONTAINS 'paracetamol/acetaminophen' AND toLower(pack.name) STARTS WITH 'paracetamol '
RETURN finding.name AS finding, e.report_count AS reports, e.release_id AS period,
       rx.name AS ingredient, alias.id AS spellingSource,
       pack.name AS product, pack.pack AS units, pack.mrp AS inr;
