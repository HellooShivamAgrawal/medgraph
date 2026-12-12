// Shared external IDs allow navigation. They never transfer a clinical assertion.
const systems = {P5270:["MONDO","disease"],P3841:["HPO","finding"],P715:["DrugBank","medicine"],P3345:["RxNorm","medicine"]};
const lookup = `MATCH (w:WikidataItem {id:$qid})<-[e:WIKIDATA_ID]-(n)
RETURN n.id AS id, n.name AS name, e.property AS prop, e.value AS value ORDER BY id`;

export async function byItem(qid, run) {
  const { rows } = await run(lookup,{qid});
  return rows.map(row => ({...row, type:systems[row.prop][1],system:systems[row.prop][0],rank:0}));
}

export async function crossReferences(read, subject, conflict) {
  if (!["medicine","finding","disease"].includes(subject.type) || !subject.ids.some(id=>/^(?:MONDO|HP|RXNORM|DRUGBANK):/.test(id))) return;
  const ids = [...subject.ids,...(conflict ? [conflict] : [])];
  const rows = await read(`MATCH (n)-[e:WIKIDATA_ID]->(w:WikidataItem)-[:DEFINED_IN]->(s:SourceRelease)
WHERE n.id IN $ids
MATCH (w)<-[r:WIKIDATA_ID]-(other)
RETURN n.id AS id, e.property AS prop, e.value AS value, w.id AS item, s.release AS release,
       other.id AS other, other.name AS otherName, r.property AS otherProp, r.value AS otherValue
ORDER BY item, id, other`, {ids});
  const items = [];
  const seen = new Set();
  for(const r of rows) {
    const other = r.other!==r.id;
    if (other && (ids.includes(r.other) || !subject.ids.includes(r.id))) continue;
    if (seen.has(r.other)) continue;
    seen.add(r.other);
    const system = systems[r.otherProp][0], isAlternate=conflict===r.id;
    items.push({name:other ? r.otherName : system + " · " + r.item,
      source:"Wikidata",url:"https://www.wikidata.org/wiki/"+r.item,
      locator:[r.otherProp,r.otherValue,r.release].filter(Boolean).join(" · "),
      relation:other ? system+" on this item" : isAlternate ? "Name match withheld" : system+" identifier",
      detail:other ? "Follow the shared item to inspect the other vocabulary. This link alone cannot establish identity." :
        conflict ? "The two names match, but the records point to different items. Their evidence is kept separate." : r.value,
      caution:!!conflict,
      ...((other || isAlternate) ? {target:{id:r.other,name:r.otherName,type:systems[r.otherProp][1]}} : {})});
  }
  return { key:"wikidata", title:"Wikidata identifiers", items,
    description:"Only unambiguous identifiers in the source snapshot are linked. A shared item is a clue for further review." };
}
