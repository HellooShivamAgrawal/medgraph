const releases = `MATCH (s:SiderRelease)
RETURN s.id AS id, s.version AS version, s.archive_url AS archive, s.sha256 AS sha
ORDER BY id`;

const search = `MATCH (d:SiderConcept {is_drug: true})
OPTIONAL MATCH (d)-[:ATC_CODE_IN_SIDER]->(a:AtcCode)
WITH d, collect(a.code) AS atc
WHERE d.search CONTAINS $term OR any(code IN atc WHERE code STARTS WITH $code)
RETURN d.id AS id, d.name AS name, atc
ORDER BY CASE WHEN d.search = $term THEN 0 ELSE 1 END, name, id LIMIT 30`;

const identity = `MATCH (d:SiderConcept {id: $id, is_drug: true})
OPTIONAL MATCH (d)-[:ATC_CODE_IN_SIDER]->(a:AtcCode)
WITH d, collect(a.code) AS atc
OPTIONAL MATCH (i:DrugIngredient)-[:SAME_ACTIVE_INGREDIENT]->(d)
RETURN d.name AS name, atc, i.name AS mapped_ingredient`;

const lists = {
  reactions: "LABEL_REACTION_MENTION",
  indications: "LABEL_INDICATION_MENTION",
};

export async function labelLibraryApi(url, run) {
  const mode = url.searchParams.get("mode") ?? "medicine";
  if (mode !== "medicine" && !Object.hasOwn(lists, mode)) throw new RangeError("Unknown archive search type.");
  const id = url.searchParams.get("id");
  if (mode !== "medicine" && id !== null) {
    if (!/^C[0-9]{7}$/.test(id)) throw new RangeError("Select a term from the archive.");
    const page = Number(url.searchParams.get("page") ?? 0);
    if (!Number.isInteger(page) || page < 0 || page > 40) throw new RangeError("Unknown results page.");
    const limit = 50;
    const [matches, total] = await Promise.all([
      run(`MATCH (d:SiderConcept)-[r:${lists[mode]}]->(c:SiderConcept {id: $id})
        RETURN d.id AS id, d.name AS name, count(r) AS rows
        ORDER BY name, id SKIP $skip LIMIT ${limit}`, { id, skip: page * limit }),
      run(`MATCH (d:SiderConcept)-[:${lists[mode]}]->(c:SiderConcept {id: $id})
        RETURN count(DISTINCT d) AS count`, { id }),
    ]);
    return { medicines: matches.rows, total: total.rows[0].count, page, limit };
  }
  if (id !== null) {
    if (!/^CID[0-9]{9}$/.test(id)) throw new RangeError("Select a medicine from the archive.");
    const values = await Promise.all([
      run(identity, { id }),
      ...Object.values(lists).map((relation) => run(`MATCH (d:SiderConcept {id: $id})-[e:${relation}]->(c:SiderConcept)
        RETURN c.id AS term_id, c.name AS term, count(e) AS rows,
               min(e.archive_row) AS example_row
        ORDER BY term, term_id`, { id })),
    ]);
    return { medicine: values[0].rows[0] ?? null,
      reactions: values[1].rows, indications: values[2].rows };
  }
  const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
  if (q.length < 2 || q.length > 80) throw new RangeError("Enter a medicine name or ATC code.");
  const lookup = mode === "medicine" ? search
    : `MATCH (c:SiderConcept {is_drug: false})
      WHERE c.search CONTAINS $term
      MATCH (d:SiderConcept)-[:${lists[mode]}]->(c)
      WITH c, count(DISTINCT d) AS medicines
      ORDER BY CASE WHEN c.search = $term THEN 0 ELSE 1 END, c.name, c.id LIMIT 30
      RETURN c.id AS id, c.name AS name, medicines`;
  const [sources, results] = await Promise.all([
    run(releases), run(lookup, { term: q, code: q.toUpperCase() }),
  ]);
  return { sources: sources.rows, results: results.rows };
}
