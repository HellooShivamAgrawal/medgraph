import { esc, source } from "./public/ui.js";

const recordQuery = `MATCH (c:TeachingCase)-[:ILLUSTRATES]->(d:Disease),
  (c)-[:ANSWER_SUPPORTED_BY]->(g:TopicReference), (c)-[:FINDINGS_SUPPORTED_BY]->(r:TopicReference)`;
const fields = `RETURN c.id AS id, c.title AS title, c.question AS question, c.choices AS choices,
  c.vignette AS vignette, c.answer AS answer, c.rationale AS rationale, d.id AS disease,
  g.title AS guideline, g.url AS url, r.title AS diagnosticSource, r.url AS diagnosticUrl`;
const clean = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function splitExam(text) {
  const start = /\b(?:which|what)\b[^?\n]{1,220}\?/i.exec(text);
  if (!start) return { note: text, exam: null };
  const tail = text.slice(start.index + start[0].length);
  const choices = [...tail.matchAll(/(?:^|\s)([A-H])[.)][ \t]*(?:\r?\n\s*)?([^\n]+?)(?=\s+[A-H][.)](?:\s|$)|\r?\n|$)/g)]
    .map(([, letter, value]) => ({ letter, value: value.trim() }));
  if (choices.length < 2) return { note: text, exam: null };
  return { note: text.slice(0, start.index).trim(), exam: { question: start[0], choices } };
}

export async function caseReferences(run, topics, exam, hasNote) {
  if (!exam && !topics.length) return { records: [], solution: null };
  const records = (await run(`${recordQuery} WHERE d.id IN $ids OR toLower(c.question) = $question ${fields}`,
    { ids: topics.map((r) => r.id), question: exam?.question.toLowerCase() ?? "" })).rows;
  const links = records.map(({ id, title }) => ({ id, title }));
  if (!exam) return { records: links, solution: null };
  for (const record of records) {
    if (clean(record.question) !== clean(exam.question)) continue;
    const choices = exam.choices.map(({ value }) => clean(value));
    if (new Set(exam.choices.map((row) => row.letter)).size !== choices.length ||
        choices.length !== record.choices.length ||
        record.choices.some((choice) => !choices.includes(clean(choice)))) continue;
    const matchesCase = topics.some((r) => r.id === record.disease && !r.denied?.length);
    if (hasNote && !matchesCase) continue;
    const option = exam.choices.find(({ value }) => clean(value) === clean(record.answer));
    return { records: links, solution: { record, letter: option.letter, value: option.value,
      matchesCase } };
  }
  return { records: links, solution: null };
}

export async function teachingPage(id, run) {
  const record = (await run(`${recordQuery} WHERE c.id = $id ${fields}`, { id })).rows[0];
  if (!record) return null;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${esc(record.title)} · MedGraph</title><link rel="stylesheet" href="/case-workspace.css"></head>
    <body class="desk-active"><main><article class="desk case-desk">
    <a href="/">MedGraph</a><header class="desk-heading"><p>Worked teaching case</p><h1>${esc(record.title)}</h1></header>
    <p>${esc(record.vignette)}</p><h2>${esc(record.question)}</h2>
    <ol type="A">${record.choices.map((choice) => `<li>${esc(choice)}</li>`).join("")}</ol>
    <section class="desk-result"><h2>${String.fromCharCode(65 + record.choices.indexOf(record.answer))}. ${esc(record.answer)}</h2>
    <p>${esc(record.rationale)}</p>${source(record.url, record.guideline)}</section>
    <p>${source(record.diagnosticUrl, record.diagnosticSource)}</p>
    <a href="/?view=explorer&amp;term=${encodeURIComponent(record.disease)}">Explore the condition record</a>
    </article></main></body></html>`;
}
