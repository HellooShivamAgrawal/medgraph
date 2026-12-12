import { readFile } from "node:fs/promises";

const rateQuery = `MATCH (c:SyntheticCondition)-[r:DDX_TRAIN_RATE]->(q:Evidence)
RETURN c.id AS condition, c.train_cases AS count, q.id AS evidence, q.question AS question,
       r.p_yes AS yes, r.observed_yes AS observed
ORDER BY condition, evidence`;
const edgeQuery = `// Distinguish direct symptoms, history and questions with subfields.
MATCH (c:SyntheticCondition)-[e:DDX_HAS_EVIDENCE]->(q:Evidence)
WHERE q.eligible_for_model = true
OPTIONAL MATCH (q)<-[:FOLLOW_UP_TO]-(part:Evidence)
RETURN c.id AS condition, q.id AS evidence, q.antecedent AS history,
       e.role AS role, count(part) AS details`;

const labels = {
  URTI: "Upper respiratory infection",
  GERD: "Acid reflux (GERD)",
  PSVT: "Rapid heart rhythm (PSVT)",
};
const prompts = {
  E_201: "Is there a cough?",
  E_66: "Is there significant difficulty breathing?",
  E_53: "Is there any pain related to these symptoms?",
  E_52: "Is there double vision?",
  E_91: "Is there a fever?",
  E_129: "Are there any related skin changes, such as redness or sores?",
  E_77: "Does the cough bring up colored mucus or more mucus than usual?",
  E_146: "Is the person taking a new oral anticoagulant (NOAC)?",
  E_214: "Is there wheezing when breathing out?",
  E_124: "Does the person have asthma or have they ever used a bronchodilator?",
};
const starters = new Map([
  ["E_201", "Cough"], ["E_66", "Difficulty breathing"], ["E_52", "Double vision"], ["E_91", "Fever"],
]);
const entropy = (value) => {
  const p = Math.min(1 - 1e-12, Math.max(1e-12, value));
  return -p * Math.log2(p) - (1 - p) * Math.log2(1 - p);
};

export function conditionTitle(condition) {
  return labels[condition] || condition;
}

export function questionText(question) {
  return prompts[question.id] || question.name;
}

export async function buildModel(run) {
  const [rates, edges] = await Promise.all([run(rateQuery), run(edgeQuery)]);
  const conditions = new Map();
  const questions = new Map();
  for (const row of rates.rows) {
    if (!conditions.has(row.condition)) {
      conditions.set(row.condition, {
        id: row.condition, count: row.count, rates: new Map(), observed: new Map(), declared: new Set(), symptoms:new Set(),
      });
    }
    const condition = conditions.get(row.condition);
    if (!Number.isSafeInteger(row.count) || row.count <= 0 || row.count !== condition.count
        || condition.rates.has(row.evidence) || !(row.yes > 0 && row.yes < 1)
        || !Number.isSafeInteger(row.observed) || row.observed < 0 || row.observed > condition.count) {
      throw new Error("Invalid DDXPlus training rate");
    }
    questions.set(row.evidence, { id: row.evidence, name: row.question });
    condition.rates.set(row.evidence, row.yes);
    condition.observed.set(row.evidence, row.observed);
  }
  const standalone = new Set();
  for (const row of edges.rows) {
    const condition = conditions.get(row.condition);
    condition.declared.add(row.evidence);
    if (row.role === "symptoms" && row.history === false && row.details === 0) {
      condition.symptoms.add(row.evidence);
      standalone.add(row.evidence);
    }
  }
  if (conditions.size !== 49 || questions.size !== 203 || rates.rows.length !== conditions.size * questions.size
      || [...conditions.values()].some((condition) => !condition.declared.size)) {
    throw new Error("The full DDXPlus training graph is required");
  }
  return { conditions: [...conditions.values()], questions, standalone, rateQuery, edgeQuery,
    rateRows:rates.rows.length, edgeRows:edges.rows.length };
}

export function rankCase(model, answers) {
  const scored = model.conditions.map((condition) => {
    let weight = Math.log(condition.count);
    for (const [id, answer] of answers) {
      const yes = condition.rates.get(id);
      if (answer === "yes") weight += Math.log(yes);
      if (answer === "no") weight += Math.log1p(-yes);
    }
    return { condition, weight };
  }).sort((a, b) => b.weight - a.weight || a.condition.id.localeCompare(b.condition.id));
  const max = scored[0].weight;
  for (const entry of scored) entry.score = Math.exp(entry.weight - max);
  const normalizer = scored.reduce((n, row) => n + row.score, 0);
  for (const entry of scored) entry.score /= normalizer;
  return scored;
}

export function scoreQuestion(question, ranked) {
  let yesShare = 0, within = 0;
  for (const row of ranked) {
    const yes = row.condition.rates.get(question.id);
    yesShare += row.score * yes;
    within += row.score * entropy(yes);
  }
  return { ...question, yesShare, gain: entropy(yesShare) - within };
}

export function chooseQuestion(model, ranked, answers) {
  const unanswered = [...model.questions.values()].filter((q) => !answers.has(q.id));
  const leaders = ranked.slice(0, 5);
  const inNeighborhood = unanswered.filter((q) => leaders.some((row) => row.condition.declared.has(q.id)));
  let best = null;
  for (const question of inNeighborhood.length ? inNeighborhood : unanswered) {
    const scored = scoreQuestion(question, ranked);
    if (!best || scored.gain > best.gain) best = scored;
  }
  return best;
}

export function createPractice(run, file) {
  let sources;
  function load() {
    sources ??= Promise.all([buildModel(run), readFile(file, "utf-8").then(JSON.parse)])
      .catch((error) => { sources = null; throw error; });
    return sources;
  }

  return async (url) => {
    const [model, cases] = await load();
    if (url.pathname === "/api/practice/cases") {
      return cases.map((item) => ({ id: item.id, title: item.title }))
        .concat([...starters].map(([evidence, title]) => ({ id: `free-${evidence}`, title, free: true })));
    }
    const caseId = url.searchParams.get("case");
    const starter = caseId?.startsWith("free-") && caseId.slice(5);
    const item = starter && starters.has(starter)
      ? { title: starters.get(starter), initial: starter, free: true }
      : cases.find((entry) => entry.id === caseId);
    if (!item) throw new RangeError("Choose a fictional case");
    const answers = new Map([[item.initial, "yes"]]);
    for (const kind of ["yes", "no", "unknown"]) {
      for (const evidence of url.searchParams.getAll(kind)) {
        if (!model.questions.has(evidence) || answers.has(evidence) || answers.size > 32) {
          throw new RangeError("Choose one answer per practice question");
        }
        answers.set(evidence, kind);
      }
    }
    const ranked = rankCase(model, answers);
    const next = chooseQuestion(model, ranked, answers);
    const reveal = url.searchParams.get("reveal") === "1";
    const all = url.searchParams.get("compare") === "1";
    return {
      title: item.title, initial: item.initial, clue: questionText(model.questions.get(item.initial)),
      questionsAnswered: answers.size - 1, free: Boolean(item.free),
      ranked: ranked.slice(0, all ? ranked.length : 5).map((row) => ({
        name: conditionTitle(row.condition.id), score: row.score,
        yesRate: next ? row.condition.rates.get(next.id) : null,
      })),
      next: next ? { id: next.id, text: questionText(next), gain: next.gain, yesShare: next.yesShare } : null,
      caseAnswer: !item.free && next && url.searchParams.get("showAnswer") === next.id
        ? (item.positive.includes(next.id) ? "yes" : "no") : null,
      reveal: reveal ? item.free ? { name: conditionTitle(ranked[0].condition.id), free: true } : {
        name: conditionTitle(item.condition), row: item.row,
        rank: ranked.findIndex((entry) => entry.condition.id === item.condition) + 1,
      } : null,
      model: { conditions: model.conditions.length, questions: model.questions.size, relationship: "DDX_TRAIN_RATE" },
    };
  };
}
