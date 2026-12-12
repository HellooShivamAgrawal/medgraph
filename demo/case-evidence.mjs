import { fetchCdcGuidance, findWorkflows } from "./icmr-workflows.mjs";
import { prescriptionLabel } from "./research-topics.mjs";

const insufficient = "The available sources do not contain enough evidence to answer this question from the note.";
const tokens = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const normalized = (text) => tokens(text).join(" ");
const includes = (text, phrase) => ` ${normalized(text)} `.includes(` ${normalized(phrase)} `);
const ignore = new Set("about after and are can case could does first for from has have how into most note of one patient says should symptoms tell that the their them this these those to use was were what when where which with would you your".split(" "));
const keywords = (text) => new Set(tokens(text).filter((token) => token.length >= 3 && !ignore.has(token)));
const overlap = (left, right) => [...left].filter((word) => right.has(word)).length;

export async function localChoice(text, choices, instructions) {
  const port = Number(process.env.MEDGRAPH_LOCAL_MODEL_PORT ?? 4181);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/completion`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5500),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: `<|im_start|>system\n${instructions}<|im_end|>\n<|im_start|>user\n${text.replace(/[<>|]/g, "")}<|im_end|>\n<|im_start|>assistant\n`,
        grammar: `root ::= ${choices.map((name) => JSON.stringify(name)).join(" | ")}`,
        n_predict: 16, temperature: 0, cache_prompt: false,
      }),
    });
    if (!response.ok) return null;
    const { content } = await response.json();
    return choices.includes(content?.trim()) ? content.trim() : null;
  } catch {
    return null;
  }
}

function dictionaryRows(run, query, kind) {
  return run(query).then(({ rows }) => {
    const index = new Map();
    for (const row of rows[0]?.items ?? []) {
      let synonyms;
      try {
        synonyms = JSON.parse(row.synonyms ?? "[]");
      } catch {
        synonyms = [];
      }
      const aliases = synonyms.map((value) => value.match(/^"([^"]+)" EXACT\b/)?.[1]).filter(Boolean);
      if (kind === "Disease") {
        const commonName = row.name.match(/^([\p{L}]{5,}) infectious disease$/iu)?.[1];
        if (commonName) aliases.push(commonName);
      }
      for (const name of [row.name, ...aliases]) {
        const key = normalized(name);
        if (key.length < 4 || key.split(" ").length > 9) continue;
        if (!index.has(key)) index.set(key, new Map());
        index.get(key).set(row.id, row);
      }
    }
    return index;
  });
}

const dictionaries = new WeakMap();

function dictionaryFor(run, kind) {
  if (!dictionaries.has(run)) dictionaries.set(run, {});
  const entries = dictionaries.get(run);
  const label = kind === "Phenotype" ? "Phenotype" : "Disease";
  const query = `MATCH (n:${label})
    RETURN collect({id: n.id, name: n.name, synonyms: n.synonyms_obo}) AS items`;
  entries[kind] ??= dictionaryRows(run, query, kind).catch((error) => {
    delete entries[kind];
    throw error;
  });
  return entries[kind];
}

export async function ontologyTerms(text, run, kind) {
  const index = await dictionaryFor(run, kind);
  const selected = new Map();
  for (const clause of text.split(/[\n;.!?,:]/)) {
    const words = [...clause.matchAll(/[\p{L}\p{N}]+/gu)];
    for (let start = 0; start < words.length; start++) {
      for (let end = Math.min(words.length, start + 9); end > start; end--) {
        const key = words.slice(start, end).map(([word]) => word.toLowerCase()).join(" ");
        // Single-word phenotype aliases are frequently ordinary English words.
        if (kind === "Phenotype" && end === start + 1) continue;
        const hit = index.get(key);
        if (hit?.size !== 1) continue;
        const row = hit.values().next().value;
        const first = words[start].index;
        const last = words[end - 1];
        const literal = clause.slice(first, last.index + last[0].length);
        if (!selected.has(row.id)) selected.set(row.id, [row.id, row.name, new Set()]);
        selected.get(row.id)[2].add(literal);
        start = end - 1;
        break;
      }
    }
  }
  return [...selected.values()].slice(0, 70).map(([id, name, aliases]) => [id, name, ...aliases]);
}

function categoryFor(question) {
  if (/\b(?:diagnos\w*|likely (?:cause|condition)|most likely|what could (?:cause|explain)|differential)\b/i.test(question)) return "diagnosis";
  if (/\b(?:treat\w*|therap\w*|medications?|drugs?|manage\w*|first[- ]line|prescrib\w*|regimen|anti.inflammatory)\b/i.test(question)) return "treatment";
  if (/\b(?:prevent\w*|vaccin\w*|avoiding|lower (?:my |the )?risk)\b/i.test(question)) return "prevention";
  if (/\b(?:symptoms?|findings?|signs?|presentation)\b/i.test(question)) return "symptoms";
  if (/\b(?:caus\w*|risk factors?)\b/i.test(question)) return "causes";
  return "overview";
}

async function relevantTopics(run, present) {
  if (present.length < 2) return [];
  const ids = present.map(({ id }) => id);
  const [curated, indexed] = await Promise.all([
    run(`MATCH (d:Disease)-[a:HAS_PUBLIC_FINDING]->(p:Phenotype)
      WHERE p.id IN $ids
      WITH d, collect(DISTINCT p.id) AS matched
      WHERE size(matched) >= 2 RETURN d.id AS id, matched ORDER BY size(matched) DESC, id LIMIT 12`, { ids }),
    run(`MATCH (d:Disease)-[:EXACT_MATCH]->(:SourceDisease)-[a:ANNOTATED_WITH]->(p:Phenotype)
      WHERE p.id IN $ids AND a.aspect = 'P' AND a.qualifier IS NULL
      WITH d, collect(DISTINCT p.id) AS matched
      WHERE size(matched) >= 2
      MATCH (d)-[:INDEXED_HEALTH_TOPIC|HAS_GENETICS_REFERENCE]->(:MedlineTopic)
      RETURN DISTINCT d.id AS id, matched ORDER BY size(matched) DESC, id LIMIT 12`, { ids }),
  ]);
  const byId = new Map();
  for (const row of [...curated.rows, ...indexed.rows]) {
    const previous = byId.get(row.id) ?? [];
    byId.set(row.id, [...new Set([...previous, ...row.matched])]);
  }
  return [...byId.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 9);
}

function phrases(text, width) {
  const words = tokens(text);
  return [...new Set(words.flatMap((_, start) => Array.from(
    { length: Math.min(width, words.length - start) }, (_, offset) => words.slice(start, start + offset + 1).join(" "),
  )))].filter((name) => name.length >= 4 && !ignore.has(name));
}

async function retrieve(run, ids, category, question, withTitles) {
  const names = withTitles ? phrases(question, 8) : [];
  if (!ids.length && !names.length) return [];
  const [curated, medline, named] = await Promise.all([
    run(`MATCH (d:Disease)-[:HAS_TOPIC_REFERENCE]->(r:TopicReference)
      WHERE d.id IN $ids
      RETURN d.id AS disease, r.id AS id, r.title AS title, r.url AS url, r.summary AS excerpt, r.kind AS heading, r.publisher AS attribution
      ORDER BY id LIMIT 60`, { ids }),
    run(`MATCH (d:Disease)-[:INDEXED_HEALTH_TOPIC|HAS_GENETICS_REFERENCE]->(t:MedlineTopic)-[:HAS_SUMMARY_SECTION]->(p:MedlineSummarySection)
      WHERE d.id IN $ids AND t.language = 'English'
      MATCH (t)-[:DEFINED_IN]->(release:SourceRelease)
      RETURN d.id AS disease, p.id AS id, t.title AS title, t.url AS url,
        p.heading AS heading, p.text AS excerpt, p.category AS category, p.categories AS categories, release.attribution AS attribution
      ORDER BY id LIMIT 100`, { ids }),
    names.length ? run(`MATCH (t:MedlineTopic {language: 'English'})
      WHERE toLower(t.title) IN $names OR any(alias IN t.aliases WHERE toLower(alias) IN $names)
      WITH t ORDER BY size(t.title) DESC, t.id LIMIT 4
      MATCH (t)-[:HAS_SUMMARY_SECTION]->(p:MedlineSummarySection), (t)-[:DEFINED_IN]->(release:SourceRelease)
      RETURN t.id AS disease, p.id AS id, t.title AS title, t.url AS url, t.aliases AS aliases,
        p.heading AS heading, p.text AS excerpt, p.category AS category, p.categories AS categories,
        release.attribution AS attribution ORDER BY id LIMIT 80`, { names }) : { rows: [] },
  ]);
  const requested = keywords(question);
  return [...new Map([...curated.rows, ...medline.rows, ...named.rows].map((row) => [row.id, row])).values()]
    .filter(({ excerpt, url }) => typeof excerpt === "string" && excerpt.trim() && /^https:\/\//i.test(url))
    .map((row) => {
      const heading = normalized(row.heading ?? "");
      const matchesCategory = row.category === category || row.categories?.includes(category) || (
        category === "treatment" && /\b(?:guideline|treatment|management)\b/.test(heading) ||
        category === "prevention" && /\bprevention\b/.test(heading) ||
        category === "causes" && /\brisk factors\b/.test(heading) ||
        category === "diagnosis" && /\bdiagnosis\b/.test(heading) ||
        category === "overview" && /\b(?:overview|public guidance)\b/.test(heading)
      );
      const relevance = overlap(requested, keywords(`${row.title} ${row.heading} ${row.excerpt}`));
      return { ...row, matchesCategory, relevance };
    })
    .filter(({ matchesCategory, relevance }) => matchesCategory || category === "overview" && relevance >= 2)
    .sort((a, b) => Number(b.matchesCategory) - Number(a.matchesCategory) || b.relevance - a.relevance);
}

function excerptFor(row, question, terms = []) {
  const passage = row.excerpt.trim();
  if (passage.length <= 1600) return passage;
  const blocks = passage.split(/(?<=[.!?])\s+|\n+/).filter(Boolean);
  const requested = keywords(question);
  const best = blocks.map((text, index) => ({
    index, score: overlap(keywords(text), requested) + 4 * terms.filter((term) => includes(text, term)).length,
  })).sort((a, b) => b.score - a.score)[0]?.index ?? 0;
  const nearby = blocks.slice(Math.max(0, best - 1), best + 9).join("\n");
  return nearby.length <= 1600 ? nearby : blocks.slice(best, best + 2).join("\n").slice(0, 1600);
}

function supportsOption(option, excerpt, category, question) {
  if (/\b(?:without|alone|only|never|no)\b/i.test(option)) return false;
  const parts = option.split(/\s+(?:plus|and|with)\s+|\s*\+\s*/i);
  return excerpt.split(/(?<=[.!?])\s+|\n+/).some((sentence) => {
    if (!parts.every((part) => includes(sentence, part))) return false;
    if (/\b(?:avoid|against|contraindicat\w*|never|do not|not recommended|should not|must not|not indicated)\b/i.test(sentence)) return false;
    if (category !== "treatment") return parts.length === 1;
    const recommended = /\b(?:recommend\w*|first[- ]line|treats?|preferred|administer\w*)\b/i.test(sentence);
    const initial = /\b(?:initial|first[- ]line|first episode|preferred|recommended regimen)\b/i;
    if (!recommended || initial.test(question) && !initial.test(sentence)) return false;
    if (parts.length === 1) return true;
    const sharedAction = /\b(?:combin\w*|together|plus|along with|in addition to)\b/i.test(sentence);
    const complementaryAction = /\b(?:treats?|manages?|reduces?|prevents?|controls?|improves?)\b.*\band\b.*\b(?:treats?|manages?|reduces?|prevents?|controls?|improves?)\b/i.test(sentence);
    return sharedAction || complementaryAction || includes(sentence, parts.join(" and "));
  });
}

function citation(row, excerpt) {
  return { id: row.id, title: [row.title, row.heading, row.attribution].filter(Boolean).join(" · "), url: row.url, excerpt };
}

// Accept a complete, unqualified product question. A name substring may refer
// to a different salt, a combination, or a question about an individual.
async function answerMedicine(question, run) {
  const text = question.trim().replace(/[?.!]+$/, "").replace(/\s+/g, " ");
  const name = text.match(/^what (?:is|are) (.+?) (?:used (?:for|to treat)|indicated for|prescribed for|for)$/i)?.[1]
    ?? text.match(/^(?:what|which)(?: conditions?| diseases?)? does (.+?) treat$/i)?.[1]
    ?? text.match(/^(?:(?:what|which) (?:are|is) (?:the )?|list (?:the )?)?(?:uses?|(?:contra)?indications?) (?:of|for) (.+)$/i)?.[1]
    ?? text.match(/^(.+?) (?:uses|(?:contra)?indications)$/i)?.[1];
  const advice = /\b(?:should|could|can|may|would|do|how (?:do|should|can)) (?:i|we|you|he|she|they|(?:this|the|my) patient)\b.*\b(?:take|use|give|start|stop|prescribe|combine|switch)\b|\b(?:dose|dosage|dosing|safe for me|how much should i take)\b/i;
  const target = text.match(/^(?:can|could|does|will|is) (.+?) (?:treat|cure|help with|indicated for|used for|used to treat) (.+)$/i);
  const safety = /\b(?:safe|unsafe|safety|interact\w*|taken together|mixing|combine)\b/i.test(text);
  if (!target && !safety && !name && !advice.test(text) && !/\b(?:(?:contra)?indications?|used (?:for|to treat)|indicated for|prescribed for|side effects?|adverse reactions?)\b/i.test(text)) return null;
  const base = { question, workflows: [], guidelineRecords: [], interpreter: "Local US product label" };
  const unknown = { ...base, status: "insufficient", citations: [],
    answer: "The available label evidence cannot answer this question. It cannot determine whether a medicine is appropriate for an individual." };
  if (safety) return { ...unknown, answer: "This graph cannot check individual safety or drug interactions. Separate adverse event reports cannot establish that a combination is safe or harmful." };
  const ingredient = target?.[1] || name;
  if (!ingredient || ingredient.length > 100 || advice.test(text)) return unknown;
  const label = await prescriptionLabel(ingredient, run);
  const caution = /\bcontraindications?\b/i.test(text);
  const section = caution ? "Contraindications" : "Indications and usage";
  const passage = (caution ? label?.contraindications : label?.indications)?.trim();
  if (!passage) return unknown;
  // Preserve the wording and qualifiers in the product's opening passage.
  // Cut only at a sentence boundary, never in the middle of a statement.
  const body = passage.replace(/^(?:[14]\s+)?(?:INDICATIONS (?:AND|&) USAGE|CONTRAINDICATIONS)\s+/i, "");
  const end = body.slice(400).search(/[.!?](?=\s+[A-Z]|$)/);
  const excerpt = end < 0 ? body : body.slice(0, end + 401);
  if (!excerpt) return unknown;
  // For a named indication, only present a passage that actually contains the
  // requested phrase. Never turn a mention into a yes/no treatment decision.
  if (target && (/\bcure\b/i.test(text) || !keywords(target[2]).size || !includes(excerpt,target[2]))) {
    return { ...unknown, record: label.record, answer: "I can show the indications on one matched US product label. I can’t verify that specific treatment claim. Open the product to check the exact wording." };
  }
  const scope = [label.brand, label.route, label.manufacturer, label.date].filter(Boolean).join(" · ");
  const title = ["openFDA", "DailyMed", section, scope].join(" · ");
  return { ...base, status: "grounded", record: label.record,
    answer: `US product label excerpt · ${scope}\n\n${excerpt}\n\nThis excerpt applies to one product. See the full label for restrictions and warnings.`,
    citations: [{ id: label.id, title, url: label.url, excerpt, version: label.version, release: label.release,
      archive: label.archive, position: label.position, ingredient: label.rx, method: label.method }] };
}

export async function answerCase(question, exam, casePlan, replies, run) {
  const medicine = exam ? null : await answerMedicine(question, run);
  if (medicine) return medicine;
  const category = categoryFor(question);
  const present = [...casePlan.observed, ...replies].filter(({ value }) => value === "yes");
  const explicit = await ontologyTerms(question, run, "Disease");
  const history = casePlan.history.filter(({ value, confirmed }) => value === "yes" && (confirmed || includes(question, "history")));
  const topics = explicit.length || history.length ? [] : await relevantTopics(run, present);
  const ids = [...new Set([...explicit.map(([id]) => id), ...history.map(({ id }) => id), ...topics.map(([id]) => id)])];
  const context = [question, ...present.flatMap(({ label, wording }) => [label, wording]).filter(Boolean)].join(" ");
  const diseaseNames = [...explicit.map(([, name]) => name), ...history.map(({ label }) => label)];
  const [rows, workflows, guidelineRecords] = await Promise.all([
    retrieve(run, ids, category, [question, ...history.map(({ label }) => label)].join(" "), !exam),
    findWorkflows(run, context, diseaseNames),
    fetchCdcGuidance(run, context, diseaseNames),
  ]);
  const references = { question, workflows, guidelineRecords };
  const unknown = { ...references, answer: insufficient, status: "insufficient", interpreter: "Local source retrieval", citations: [] };
  if (!exam && /\b(?:do i have|what do i have|what should i take|what dose|how much should i take|diagnose me)\b/i.test(question)) return unknown;
  if (!exam && guidelineRecords.length && /^(?:which|what)\b[^?]*\bguidelines?\b/i.test(question)) {
    const documents = [...new Map(guidelineRecords.map((row) => [row.url, row])).values()];
    return { ...references, status: "grounded", interpreter: "Local guideline records",
      answer: `The CDC guideline covers ${documents.map(({ title }) => title).join(" and ")}. Its regimen records are listed by population and clinical context.`,
      citations: documents.map((row) => ({ id: row.id, title: row.title, url: row.url, excerpt: "" })) };
  }
  if (!rows.length) return unknown;
  if (exam) {
    const options = exam.choices.flatMap(({ letter, value }) => {
      const supporting = rows.find((row) => supportsOption(value, row.excerpt, category, question));
      return supporting ? [{ letter, value, supporting }] : [];
    });
    if (options.length !== 1) return unknown;
    const { letter, value, supporting } = options[0];
    const excerpt = excerptFor(supporting, question, value.split(/\s+(?:plus|and|with)\s+|\s*\+\s*/i));
    if (!supportsOption(value, excerpt, category, question)) return unknown;
    const { rows: connections } = topics.length ? await run(`MATCH (d:Disease {id: $disease})-[:HAS_TOPIC_REFERENCE]->(r:TopicReference)
      WHERE toLower(r.title) CONTAINS 'diagnosis'
      RETURN r.id AS id, r.title AS title, r.url AS url, r.summary AS excerpt, r.publisher AS attribution
      ORDER BY id LIMIT 1`, { disease: supporting.disease }) : { rows: [] };
    return { ...references, answer: `${letter}. ${value}. ${excerpt}`, status: "grounded", interpreter: "Local source retrieval",
      citations: [citation(supporting, excerpt), ...connections.map((row) => citation(row, row.excerpt))] };
  }
  const namedTopic = rows.some(({ aliases }) => Array.isArray(aliases));
  if (!explicit.length && !history.length && !namedTopic && (new Set(rows.map(({ disease }) => disease)).size > 1 || category === "diagnosis")) return unknown;
  // Never borrow an anchor from another topic. A second matching title in the
  // same search does not make a passage cover both subjects.
  const qualifiers = [...keywords(question)].filter((word) =>
    !/^(?:answer|common|commonly|describe|describes|happen\w*|occur\w*|experience\w*|general|list|known|medlineplus|source|say|says|tell|typical\w*|patients?|can|cause\w*|diagnos\w*|prevent\w*|risk\w*|sign\w*|symptom\w*|treat\w*)$/.test(word));
  const candidates = rows.flatMap(row => {
    const anchors = [row.title,...(row.aliases ?? []).filter(a => includes(question,a)),
      ...explicit.filter(([id]) => id === row.disease).flatMap(([, ...names]) => names),
      ...history.filter(h => h.id === row.disease).map(h => h.label)];
    const excerpt = excerptFor(row, question);
    const covered = keywords([...anchors,row.heading,excerpt].join(" "));
    return qualifiers.every(word => covered.has(word)) ? [{row,excerpt}] : [];
  }).slice(0, 4);
  if (!candidates.length) return unknown;
  const choices = candidates.map((_, i) => String.fromCharCode(65 + i));
  const selection = await localChoice(
    `Question: ${question.slice(0, 150)}\n${candidates.map(({ row, excerpt }, i) => `${choices[i]}. ${row.title}: ${excerpt.slice(0, 235)}`).join("\n")}`,
    choices,
    "Choose the letter of the source passage that best answers the question. Return its letter.");
  const { row, excerpt } = candidates[selection ? choices.indexOf(selection) : 0];
  return { ...references, answer: excerpt, status: "grounded", interpreter: selection
    ? "Local model + graph passages" : "Local source retrieval", citations: [citation(row, excerpt)] };
}
