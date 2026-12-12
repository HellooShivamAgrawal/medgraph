// Replay a label citation against the live bundle, independently of the
// cached record view. Bind the ingredient, edition and field together.
export async function verifyLabel(url, run) {
  const {ingredient, product, version, field} = Object.fromEntries(url.searchParams);
  if(!/^RXNORM:\d{1,12}$/.test(ingredient||"") ||
     !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(product||"") ||
     !/^\d{1,9}$/.test(version||"") || !/^[a-z][a-z_]{1,75}$/.test(field||"")) {
    throw new RangeError("Choose an ingredient, product, version and section.");
  }
  const cypher=`MATCH (i:RxNormIngredient {id:$ingredient})
      -[m:LABEL_NAME_MATCH|LABEL_VARIANT_MATCH]->(l {id:$product, version:$version})
      -[:HAS_LABEL_SECTION|HAS_VARIANT_SECTION]->(p {field:$field})
MATCH (l)-[:DEFINED_IN]->(s:SourceRelease {id:'openfda-labels'})
RETURN i.name AS ingredient, m.method AS method, l.id AS product,
       l.brand_name AS brand, l.route AS route, l.version AS version,
       p.field AS field, p.values AS contents, l.part AS archive,
       l.record AS position, s.release AS release, s.url AS source
LIMIT 2`;
  const params={ingredient,product,version,field};
  return {...await run(cypher,params,{fresh:true}),params};
}
