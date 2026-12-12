// Research graph. Compare catalog MRPs for the same listed description and pack size.
// Matching catalog fields cannot establish therapeutic equivalence.
MATCH (a:PackListing {id:'PMBI:1738'})-[:LISTED_BY]->(s:SourceRelease)
      <-[:LISTED_BY]-(b:PackListing {id:'PMBI:2040'})
WHERE a.name = b.name AND a.pack = b.pack
RETURN a.name AS product, a.pack AS units, a.id AS firstCode, a.mrp AS firstINR,
       b.id AS secondCode, b.mrp AS secondINR;
