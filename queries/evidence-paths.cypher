// Keep every source line, including explicit negatives, for the path audit.
MATCH (d:Disease)-[:EXACT_MATCH]->(s:SourceDisease)-[a:ANNOTATED_WITH]->(p:Phenotype)
WHERE s.id STARTS WITH 'ORPHA:' AND a.aspect = 'P'
  AND (a.qualifier IS NULL OR a.qualifier = 'NOT')
RETURN d.id AS disease, d.name AS diseaseName, s.id AS record, s.name AS recordName,
       p.id AS finding, p.name AS findingName, a.qualifier AS qualifier, a.source_line AS line
