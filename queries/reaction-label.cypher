MATCH (rx:RxNormIngredient {id:'RXNORM:6064'})<-[:INGREDIENT_NAME_MATCH]-(i:FaersIngredient)
MATCH (i)-[e:REPORTED_WITH_REACTION]->(term:FaersReaction {name:'Dry skin'})
MATCH (rx)-[:LABEL_NAME_MATCH]->(p:USPrescriptionLabel)-[:HAS_FORMULATION]->(f:DrugFormulation)
MATCH (f)-[:HAS_LABEL_REACTION_MENTION]->(m:LabelReactionMention)-[:LOCATED_IN_LABEL_SECTION]->(s:USLabelSection)<-[:HAS_LABEL_SECTION]-(p)
WHERE m.field='adverse_reactions' AND toLower(m.term)=toLower(term.name)
  AND p.id=f.product_id AND p.version=f.product_version
RETURN DISTINCT rx.name AS ingredient, term.name AS reportedTerm, e.report_count AS reports,
       p.id AS product, p.version AS version, s.field AS sourceSection, m.start AS position
ORDER BY position;
