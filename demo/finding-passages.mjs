// Retrieve inspectable text from Relate when ontology links alone miss common illnesses.
const terms = (text) => String(text).normalize("NFKC").toLowerCase()
  .replace(/\b([a-z]+(?:sh|ch))es\b/g, "$1")
  .replace(/\b([a-z]{3,}[^suio])s\b/g, "$1")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const excerptQuery = `MATCH (t:MedlineTopic {language:'English'})-[:HAS_SUMMARY_SECTION]->(p:MedlineSummarySection)
  WHERE p.category IN ['symptoms','overview'] OR 'symptoms' IN p.categories
  RETURN collect({id:p.id, topic:t.id, title:t.title, url:t.url, body:p.text, category:p.category}) AS records`;
const indices = new WeakMap();

function passageWindows(text) {
  const result = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 780, text.length);
    if (end < text.length) {
      const boundary = text.slice(start + 490, end).search(/[.!?](?:\s|$)|\n/);
      if (boundary >= 0) end = start + 491 + boundary;
      else while (end < text.length && !/\s/.test(text[end])) end++;
    }
    const excerpt = text.slice(start, end).trim();
    if (excerpt) result.push({ excerpt, indexed: " " + terms(excerpt) + " " });
    if (end === text.length) break;
    // Overlap so a sentence/list near a window boundary can match both clues.
    start = end - 115;
    while (start < end && !/\s/.test(text[start])) start++;
  }
  return result;
}

async function sourceIndex(run) {
  if (!indices.has(run)) {
    const pending = run(excerptQuery).then(({ rows }) =>
      (rows[0]?.records ?? []).map(({body, ...record}) => ({...record, windows: passageWindows(body)})));
    indices.set(run, pending);
    pending.catch(() => indices.delete(run));
  }
  return indices.get(run);
}

export async function findFindingPassages(run, findings) {
  const current = new Map(findings.map((finding) => [finding.id, finding]));
  const mentions = [...current.values()].filter((item) => item.value === "yes" && item.label).map((item) => {
    const phrases = [item.label, item.wording].filter(Boolean).map(terms).filter((term) => term.length >= 4);
    return { id: item.id, label: item.label, aliases: [...new Set(phrases)].map((text) => " " + text + " ") };
  }).filter((item) => item.aliases.length);
  // One mention can map to both a specific finding and its parent (e.g. dry cough and cough).
  const clues = mentions.filter((item) => !mentions.some((other) => item !== other &&
    item.aliases.every((phrase) => other.aliases.some((longer) => longer.length > phrase.length && longer.includes(phrase)))));
  if (clues.length < 2) return [];
  const index = await sourceIndex(run);
  const frequencies = new Map(clues.map(({id}) => [id, 0]));
  const candidates = [];
  for (const record of index) {
    const present = new Set();
    for (const window of record.windows) {
      const matches = clues.filter(({aliases}) => aliases.some((phrase) => window.indexed.includes(phrase)));
      for (const {id} of matches) present.add(id);
      if (matches.length >= 2) candidates.push({ record, window, matches });
    }
    for (const id of present) frequencies.set(id, frequencies.get(id) + 1);
  }
  const best = new Map();
  for (const {record, window, matches} of candidates) {
    const rarity = matches.reduce((sum, {id}) => sum + Math.log((1 + index.length) / (1 + frequencies.get(id))), 0);
    const positions = matches.map((clue) => Math.min(...clue.aliases.map((phrase) =>
      window.indexed.includes(phrase) ? window.indexed.indexOf(phrase) : Infinity)));
    const span = Math.max(...positions) - Math.min(...positions);
    const score = matches.length * 20 + rarity + 2 / (1 + span / 120);
    if (score <= (best.get(record.topic)?.score ?? 0)) continue;
    best.set(record.topic, {score, id: record.id, title: record.title, url: record.url,
      matched: matches.map(({label}) => label), excerpt: window.excerpt});
  }
  return [...best.values()].sort((a,b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0,12).map(({score, ...hit}) => hit);
}
