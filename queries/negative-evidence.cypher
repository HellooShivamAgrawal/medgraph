// Require dark urine and back pain on the same Orphanet record.
MATCH (:Phenotype {id:'HP:0040319'})<-[u:ANNOTATED_WITH]-(s:SourceDisease)
      -[b:ANNOTATED_WITH]->(:Phenotype {id:'HP:0003418'})
WHERE s.id STARTS WITH 'ORPHA:'
  AND u.aspect = 'P' AND u.qualifier IS NULL
  AND b.aspect = 'P' AND b.qualifier IS NULL
MATCH (d:Disease)-[:EXACT_MATCH]->(s)
// Inspect fever without excluding records that say nothing about it.
OPTIONAL MATCH (s)-[f:ANNOTATED_WITH]->(:Phenotype {id:'HP:0001945'})
WHERE f.aspect = 'P' AND (f.qualifier IS NULL OR f.qualifier = 'NOT')
WITH d, s, collect(DISTINCT u.source_line) AS darkUrineLines,
     collect(DISTINCT b.source_line) AS backPainLines,
     collect(DISTINCT CASE WHEN f.qualifier IS NULL THEN f.source_line END) AS positiveLines,
     collect(DISTINCT CASE WHEN f.qualifier = 'NOT' THEN f.source_line END) AS negativeLines
RETURN d.id AS mondo, d.name AS disease, s.id AS source,
       CASE WHEN size(positiveLines) > 0 AND size(negativeLines) > 0 THEN 'both'
            WHEN size(positiveLines) > 0 THEN 'yes'
            WHEN size(negativeLines) > 0 THEN 'no'
            ELSE 'missing' END AS fever,
       darkUrineLines, backPainLines, positiveLines, negativeLines
ORDER BY disease, source
