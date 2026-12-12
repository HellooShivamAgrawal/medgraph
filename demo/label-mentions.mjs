// These links let readers inspect literal vocabulary names in a label section.
// Terms in a section can refer to history, exclusions, or other context.
const singleTerms = new Set([
  "acne", "anaphylaxis", "anemia", "angioedema", "arrhythmia", "asthma", "ataxia", "constipation", "cough", "cyanosis",
  "diarrhea", "dizziness", "dyspnea", "edema", "fatigue", "fever", "headache", "hyperglycemia", "hyperkalemia",
  "hypertension", "hypoglycemia", "hypokalemia", "hypotension", "jaundice", "migraine", "nausea", "pain", "palpitations",
  "pancreatitis", "paresthesia", "pneumonia", "pruritus", "rash", "seizure", "sepsis", "stroke", "syncope", "tachycardia",
  "thrombocytopenia", "urticaria", "vertigo", "vomiting",
]);

const maxMatches = 192;
const lookup = `UNWIND $findings AS id
MATCH (n:Phenotype {id:id})
RETURN n.id AS id, n.name AS name, 'finding' AS type
UNION
UNWIND $diseases AS id
MATCH (n:Disease {id:id})
RETURN n.id AS id, n.name AS name, 'disease' AS type`;

const maxCharacters = 6000;
const maxWords = 8;
const maxMentions = 6;
const nameCharacters = "\\p{L}\\p{M}\\p{N}\\u2010\\u2011\\-";
const keyOf = (value) => value.toLowerCase().replace(/\s+/g, " ");
const preferredNames = new WeakMap();

function vocabulary(run) {
  if (!preferredNames.has(run)) {
    const reads = ["Phenotype", "Disease"].map((label) => run(`MATCH (n:${label})
WITH n.id AS id, toLower(n.name) AS name
WHERE name CONTAINS ' ' OR name IN $singleTerms
RETURN id, name`, { singleTerms: [...singleTerms] }, { fresh: true }));
    preferredNames.set(run, Promise.all(reads)
      .then((results) => {
        const terms = new Map();
        for (const { rows } of results) {
          for (const { id, name } of rows) {
            if (!terms.has(name)) terms.set(name, []);
            terms.get(name).push(id);
          }
        }
        return terms;
      })
      .catch((error) => { preferredNames.delete(run); throw error; }));
  }
  return preferredNames.get(run);
}

function excerpt(text) {
  const trimmed = text.length > maxCharacters ? text.slice(0, maxCharacters).replace(/[\p{L}\p{M}\p{N}\u2010\u2011-]+$/u, "") : text;
  return keyOf(trimmed.replace(/<table\b[^>]*>[\s\S]*?(?:<\/table\s*>|$)/gi, " | ").replace(/<[^<>]+>/g, " | "));
}

function matchingNames(texts, terms) {
  const names = new Set();
  for (const text of texts) {
    const phrases = text.split(new RegExp(`[^${nameCharacters}\\s]+`, "u"));
    for (const phrase of phrases) {
      const words = phrase.trim().split(" ");
      for (let from = 0; from < words.length; from++) {
        let name = words[from];
        if (terms.has(name)) names.add(name);
        for (let to = from + 1; to < Math.min(from + maxWords, words.length); to++) {
          name += " " + words[to];
          if (terms.has(name)) names.add(name);
        }
      }
    }
  }
  return [...names];
}

function mentions(text, byName, preferredType) {
  const matches = [];
  for (const name of byName.keys()) {
    const literal = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`(?<![${nameCharacters}])${literal}(?![${nameCharacters}])`, "gu");
    for (const match of text.matchAll(pattern)) {
      matches.push({ start: match.index, end: match.index + match[0].length, name });
    }
  }
  matches.sort((a, b) => b.name.length - a.name.length || a.start - b.start);
  const largest = [];
  for (const span of matches) {
    // Reserve the longest literal span even if its name is ambiguous.
    if (!largest.some((other) => other.start < span.end && other.end > span.start)) largest.push(span);
  }
  largest.sort((a, b) => a.start - b.start);
  const links = new Map();
  for (const span of largest) {
    const candidates = byName.get(span.name);
    const preferred = candidates.filter(({ type }) => type === preferredType);
    const records = preferred.length ? preferred : candidates;
    if (records.length === 1) links.set(records[0].id, records[0]);
    if (links.size >= maxMentions) break;
  }
  return [...links.values()];
}

export async function attachMentions(data, run) {
  if (data.subject.type !== "medicine") return data;
  const label = data.sections.find(({ key }) => key === "label");
  if (!label) return data;
  const items = [...label.items, ...(label.variants?.flatMap(({ items }) => items) ?? [])]
    .filter(({ field }) => !field?.endsWith("_table"));
  if (!items.length) return data;

  const texts = items.map(({ detail }) => excerpt(detail ?? ""));
  if (!texts.some((text) => /\p{L}/u.test(text))) return data;
  let result, params;
  try {
    const terms = await vocabulary(run);
    const ids = [...new Set(matchingNames(texts, terms).flatMap((name) => terms.get(name)))];
    if (!ids.length || ids.length > maxMatches) return data;
    params = { findings: ids.filter((id) => id.startsWith("HP:")), diseases: ids.filter((id) => id.startsWith("MONDO:")) };
    result = await run(lookup, params);
  } catch (error) {
    console.error("Label terminology lookup failed", error.message);
    return data;
  }
  const { rows, elapsed } = result;
  data.queries.push({ cypher: lookup, params, rows: rows.length, elapsed });

  const byName = new Map();
  for (const row of rows) {
    const name = keyOf(row.name);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(row);
  }
  for (const [index, item] of items.entries()) {
    item.mentions = mentions(texts[index], byName, item.name === "Indications and usage" ? "disease" : "finding");
  }
  return data;
}
