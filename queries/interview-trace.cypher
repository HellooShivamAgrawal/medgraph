MATCH (q:Evidence {id:'E_52'})<-[rate:DDX_TRAIN_RATE]-(case:SyntheticCondition)
MATCH (q)-[:ASKS_ABOUT]->(finding:Phenotype)
MATCH (case)-[:DDX_MATCH]->(d:Disease)-[:EXACT_MATCH]->(s:SourceDisease)
MATCH (s)-[a:ANNOTATED_WITH]->(finding)
WHERE a.aspect = 'P' AND a.qualifier IS NULL
RETURN q.question AS question, finding.name AS finding, finding.id AS hpo,
       case.id AS trainingLabel, rate.observed_yes AS observed, rate.train_cases AS total,
       d.id AS mondo, d.name AS disease, s.id AS origin, a.reference AS reference,
       a.source_line AS line, a.frequency AS frequency, a.evidence AS evidence
ORDER BY disease, origin, line
