import { buildModel, scoreQuestion, conditionTitle, rankCase } from "./practice.mjs";
import { interviewPrompts } from "./interview-prompts.mjs";

// The eight follow-ups match the last checkpoint in the offline DDXPlus benchmark.
const limit = 8;
const values = new Set(["yes", "no", "unknown"]);
const starters = [
  ["E_201", "Cough"],
  ["E_91", "Fever"],
  ["E_66", "Significant difficulty breathing"],
  ["E_97", "Sore throat"],
  ["E_94", "Chills"],
  ["E_52", "Double vision"],
  ["E_181", "Stuffy or runny nose"],
  ["E_144", "Widespread muscle pain"],
  ["E_148", "Nausea"],
  ["E_14", "Chest pain at rest"],
  ["E_155", "Racing or irregular heartbeat"],
  ["E_214", "Wheezing when breathing out"],
  ["E_89", "Constant fatigue or unrefreshing sleep"],
  ["E_151", "Swelling"],
  ["E_103", "Loss of smell"],
  ["E_45", "Coughing up blood"],
  ["E_194", "High-pitched sound when breathing in"],
  ["E_51", "Diarrhea or more frequent stools"],
  ["E_76", "Dizziness or lightheadedness"],
  ["E_65", "Difficulty or discomfort swallowing"],
];

// Only the reviewed graph links can bridge a note finding or a condition to the explorer.
const links = `MATCH (q:Evidence)-[:ASKS_ABOUT]->(p:Phenotype)
RETURN q.id AS id, p.id AS term
UNION
MATCH (c:SyntheticCondition)-[:DDX_MATCH]->(d:Disease)
RETURN c.id AS id, d.id AS term`;

async function loadInterview(run) {
  const [model, mappings] = await Promise.all([buildModel(run), run(links)]);
  const terms = new Map(mappings.rows.map(({ id, term }) => [id, term]));
  const metadata = {
    conditions: model.conditions.length,
    questions: model.questions.size,
    standalone: model.standalone.size,
    followups: [...model.standalone].filter(id=>!withheld.has(id)).length,
    cases: model.conditions.reduce((total, row) => total + row.count, 0),
    url: "https://mila-iqia.github.io/ddxplus/",
    query: model.rateQuery,
    queries: [
      { label:"Question links", cypher:model.edgeQuery, rows:model.edgeRows },
      { label:"Response counts", cypher:model.rateQuery, rows:model.rateRows },
      { label:"Reviewed links", cypher:links, rows:mappings.rows.length },
    ],
    availableStarters: starters.map(([id, text]) => ({ id, text, term: terms.get(id) ?? null })),
  };
  return { model, terms, metadata };
}

// E_202 says whooping in English and barking in French. Keep the original
// counts in the graph but do not ask a user to resolve that ambiguity.
const withheld = new Set(["E_202"]);
const coughDetails = new Set(["E_45","E_77","E_112","E_166","E_203"]);
function eligible(id, answers) {
  if (answers.has(id) || withheld.has(id)) return false;
  const present = key => answers.get(key) === "yes";
  if (coughDetails.has(id)) return present("E_201") || present("E_45");
  if (id === "E_201" && present("E_45")) return false;
  if (id === "E_90") return ["E_83","E_84","E_156","E_176"].some(present);
  if (id === "E_150") return present("E_13");
  return true;
}

// Support checks are marginal, never a claim that the replies co-occurred.
function supported(condition, answers) {
  for (const [id, value] of answers) {
    const observed = condition.observed.get(id);
    if ((value === "yes" && observed === 0) || (value === "no" && observed === condition.count)) return false;
  }
  return true;
}

export function nextQuestion(model, ranked, answers) {
  const available = [...model.standalone].filter(id=>eligible(id, answers)).sort();
  const leaders = ranked.slice(0,5).filter(row=>supported(row.condition, answers));
  const linked = id => leaders.filter(row=>row.condition.symptoms.has(id));
  const nearby = available.filter(id=>linked(id).length);
  const pool = nearby.length ? nearby : available;
  if (!pool.length) return null;
  // Sort IDs before scoring for deterministic ties between graph editions.
  const choices = pool.map(id=>scoreQuestion(model.questions.get(id),ranked))
    .sort((a,b)=>b.gain-a.gain);
  const first = choices[0];
  return { ...first, candidateCount:pool.length, local:Boolean(nearby.length),
    linked:linked(first.id).map(({condition})=>conditionTitle(condition.id)),
    contenders:choices.slice(0,3).map(q=>({id:q.id, ...interviewPrompts[q.id], gain:q.gain})) };
}

export function createInterview(run) {
  let source;
  return async (body) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new RangeError("Provide an interview.");
    const { initial = null, replies = [], findings = [] } = body;
    if (!Array.isArray(replies) || replies.length > limit) throw new RangeError(`Answer up to ${limit} questions.`);
    if (!Array.isArray(findings) || findings.length > starters.length) throw new RangeError("Invalid starting findings.");
    source ??= loadInterview(run).catch((error) => { source = null; throw error; });
    const { model, terms, metadata } = await source;
    const start = initial === null ? null : metadata.availableStarters.find(({ id, term }) =>
      id === initial || term === initial);
    if (initial !== null && !start) throw new RangeError("Choose a listed starting symptom.");

    // Replay the actual path. A stale reply must never be applied to a new branch.
    const history = [];
    const answers = new Map();
    let ranked = rankCase(model, answers);
    let previous = ranked;
    if (start) answers.set(start.id, "yes");
    const included = [];
    for (const entry of findings) {
      const found = metadata.availableStarters.find(({ id, term }) =>
        id === entry?.id || (term && term === entry?.id));
      if (!found || answers.has(found.id) || !values.has(entry.value)) {
        throw new RangeError("Use one response per listed finding.");
      }
      included.push({...found, value:entry.value});
      answers.set(found.id, entry.value);
    }
    if (answers.get("E_201")==="no" && answers.get("E_45")==="yes")
      throw new RangeError("Review the conflicting cough answers before continuing.");
    if (answers.size) ranked = rankCase(model, answers);
    let next = nextQuestion(model, ranked, answers);
    for (const reply of replies) {
      if (!next || reply?.id !== next.id || !values.has(reply.value)) {
        throw new RangeError("Answer the current interview question.");
      }
      history.push({ id: next.id, ...interviewPrompts[next.id], value: reply.value });
      answers.set(next.id, reply.value);
      previous = ranked;
      ranked = rankCase(model, answers);
      next = history.length === limit ? null : nextQuestion(model, ranked, answers);
    }

    const last = history.at(-1) ?? included.at(-1) ?? (start && { ...start, value: "yes" });
    function preview(value) {
      const branch = new Map(answers).set(next.id, value);
      const { condition, score } = rankCase(model, branch)[0];
      return { name: conditionTitle(condition.id), observed: condition.observed.get(next.id), count: condition.count, score };

    }
    const alternatives = next && { yes: preview("yes"), no: preview("no") };
    // Smoothing keeps a label in the ranking even when an answer has zero observations.
    // These are marginal counts. They cannot establish that answers co-occurred in a case.
    const unsupported = new Set(ranked.map(row=>row.condition).filter(c=>!supported(c,answers)));
    return {
      initial: start, findings: included, history, last, limit, model: metadata,
      supportedConditions: ranked.length - unsupported.size,
      reason: next ? null : history.length === limit ? "limit" : "exhausted",
      next: next && {
        id: next.id, ...interviewPrompts[next.id], sourceText:next.name, gain: next.gain,
        candidateCount:next.candidateCount, linked:next.linked, local:next.local, contenders:next.contenders,
        yes: alternatives.yes.name, no: alternatives.no.name, alternatives,
      },
      ranked: ranked.slice(0, 5).map(({ condition, score }) => {
        const index = previous.findIndex((row) => row.condition === condition);
        return {
          id: condition.id, name: conditionTitle(condition.id), term: terms.get(condition.id) ?? null,
          unsupported: unsupported.has(condition),
          score, previousScore: previous[index].score, previousRank: index + 1, count: condition.count,
          observedYes: next && condition.observed.get(next.id),
          lastObservedYes: last && condition.observed.get(last.id),
        };
      }),
    };
  };
}
