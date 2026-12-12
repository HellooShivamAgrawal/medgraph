import { esc, number, source } from "./ui.js";
import { interviewLink } from "./interview.js";

import { examples } from "./examples.js";
const hosted = document.body.hasAttribute("data-hosted");
const teaching = document.body.dataset.edition === "starter";
const loopback = ["127.0.0.1", "localhost"].includes(window.location.hostname);
export const caseAvailable = hosted || !teaching || (loopback && window.location.protocol === "http:");
const aiAvailable = hosted || (!teaching && loopback);
const label = (value) => value === "yes" ? "Yes" : value === "no" ? "No" : "Not sure";
const heading = (title, description = "") => `<header class="desk-heading"><h1 tabindex="-1">${esc(title)}</h1>
  ${description ? `<p>${esc(description)}</p>` : ""}</header>`;
const answerButtons = (attr) => `<div class="desk-answers">${["yes", "no", "unknown"].map((value) =>
  `<button type="button" ${attr}="${value}" class="${value === "unknown" ? "desk-quiet" : "desk-answer"}">${label(value)}</button>`).join("")}</div>`;
const openTopic = (id) => `/?view=explorer&amp;term=${encodeURIComponent(id)}`;

const empty = (msg) => `<p class="desk-empty">${esc(msg)}</p>`;

async function request(body) {
  const response = await fetch("/api/case", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}));
    throw new Error(error ?? "The local graph could not complete that request.");
  }
  return response.json();
}

const caseSources = (refs) => refs.length ? `<div class="desk-sources">${refs.map((row) =>
  source(row.url, `${row.publisher} · ${row.title}`)).join("")}</div>` : "";

const readingText = ({ value, unit }) => `${value}${unit === "%" || unit.startsWith("/") ? unit : unit ? ` ${unit}` : ""}`;

function caseContext(data) {
  const tags = [
    ...(data.age === null ? [] : [{ label: `Age ${data.age} ${esc(data.ageUnit || "years")}`, context: true }]),
    ...data.observed.map((item) => ({ ...item, label: item.value === "no" ? `No ${item.label.toLowerCase()}`
      : item.value === "unknown" ? `${item.label} uncertain` : item.label })),
    ...data.history.filter((item) => item.value === "yes").map((item) => ({ ...item, context: true })),
  ];
  return `<div class="desk-context" aria-label="Reviewed case details">
    ${tags.map((item) => item.context && item.id ? `<a class="desk-fact desk-contextual" href="${openTopic(item.id)}">${esc(item.label)} ↗</a>`
      : `<span class="desk-fact ${item.context ? "desk-contextual" : ""}">${esc(item.label)}</span>`).join("")}
    <button type="button" class="desk-quiet desk-edit" data-review-details>Review details</button>
  </div>
  ${data.vitals?.length ? `<section class="case-measurements" aria-label="Measurements from the note">
    <h2>Measurements from the note</h2>
    <dl>${data.vitals.map(({ label, readings }) => `<div><dt>${esc(label)}</dt>
      <dd>${esc(readings.map(readingText).join(" · "))}${readings.length > 1 ? "<small>Multiple readings</small>" : ""}</dd></div>`).join("")}</dl>
  </section>` : ""}`;
}

function caseQuestion(finding) {
  return `Did the case report ${finding.toLowerCase()}?`;
}

function exploreFindings({ answers, round }) {
  // The matrix pins positive findings only. Never silently drop an exclusion.
  const pins = answers.filter(({ value }) => value === "yes").map(({ id }) => id);
  if (teaching && round.next && pins.length && pins.length <= 5 && !answers.some(({ value }) => value === "no")) {
    const params = new URLSearchParams({ view: "explorer", compare: pins.join(","), inspect: round.next.id });
    return `<a class="desk-link" href="/?${esc(params.toString())}">Compare ${esc(round.next.label.toLowerCase())} in Orphanet <span aria-hidden="true">→</span></a>`;
  }
  return `<a class="desk-link" href="${openTopic(round.start.id)}">Explore ${esc(round.start.label.toLowerCase())} <span aria-hidden="true">→</span></a>`;
}

function evidenceTags(rows) {
  return `<span class="case-evidence-tags">${rows.map((row) => `<span>${esc(row.name)}</span>`).join("")}</span>`;
}

function caseChoices(next, total) {
  return `<div class="case-decisions" aria-label="Answer the follow-up">
    <button type="button" data-case-answer="yes" class="case-decision" aria-label="Yes" aria-describedby="case-yes-preview">
      <strong>Yes</strong><span id="case-yes-preview" class="case-evidence-caption">${number(next.yes)} with a positive entry only</span>
      ${evidenceTags(next.branches.yes)}
    </button>
    <button type="button" data-case-answer="no" class="case-decision" aria-label="No" aria-describedby="case-no-preview">
      <strong>No</strong><span id="case-no-preview" class="case-evidence-caption">${number(next.no)} without a positive entry</span>
      <span class="case-evidence-states">${number(next.explicitNo)} explicit NOT · ${number(next.unrecorded)} unrecorded</span>
      ${evidenceTags(next.branches.no)}
    </button>
    <button type="button" data-case-answer="unknown" class="case-decision case-unsure" aria-label="Not sure">
      <strong>Not sure</strong><span class="case-evidence-caption">Keep all ${number(total)} records</span>
    </button>
  </div>`;
}

function aiFollowup() {
  if (hosted) return `<div class="case-ai">
    <p>OpenRouter can choose a question from these records. It receives reviewed findings, their status, possible questions and an age band if available. The full note and measurements stay on this server.</p>
    <button type="button" class="desk-quiet" data-ai-followup>Suggest a follow-up with AI</button>
    <p class="case-ai-status" role="status" data-ai-status></p>
  </div>`;
  return `<details class="case-ai"><summary>Optional AI suggestions</summary>
    <p>OpenRouter receives public names for up to 30 reviewed findings, the available follow-ups and an age band if reviewed. Your note and measurements stay local.</p>
    <div class="case-ai-controls"><label>OpenRouter key (optional)
      <input name="case-ai-token" type="password" maxlength="240" autocomplete="off" spellcheck="false" aria-describedby="case-ai-key-note"></label>
      <button type="button" class="desk-quiet" data-ai-followup>Suggest follow-ups with AI</button></div>
    <small id="case-ai-key-note">Used for this request only. Leave blank if a server key is configured.</small>
    <p class="case-ai-status" role="status" data-ai-status></p>
  </details>`;
}

function candidateRecords(round) {
  if (!round.matches.length) return "";
  const items = (rows) => `<ul class="case-records">${rows.map((row) => `<li>
      <a href="${openTopic(row.id)}">${esc(row.name)} <span aria-hidden="true">↗</span></a>
      <small class="case-source-record">${esc(row.source)}</small>
      ${row.evidence?.length ? `<small>${esc(row.evidence.map(({ finding, qualifier }) => qualifier === "NOT" ? `${finding} (explicit NOT)` : finding).join(" · "))}</small>` : ""}
      ${row.missing?.length ? `<small>Unrecorded · ${esc(row.missing.join(" · "))}</small>` : ""}
    </li>`).join("")}</ul>`;
  return `<p class="desk-question-note">Condition names shown in alphabetical order.</p>
    ${items(round.matches.slice(0, 3))}
    ${round.matches.some(({ evidence }) => evidence?.length) ? `<details class="desk-details case-result-lines"><summary>HPOA source lines</summary>
      ${round.matches.length > 3 ? items(round.matches.slice(3)) : ""}
      <ul>${round.matches.flatMap((row) => (row.evidence ?? []).map(({ finding, line, source, qualifier }) => `<li>${esc(row.name)} · ${esc(finding)} · ${qualifier === "NOT" ? "Explicit NOT" : "Positive"} ${source ? `· ${esc(source)}` : ""} ${line ? `· line ${number(line)}` : ""}</li>`)).join("")}</ul>
      ${caseSources(round.sources)}
    </details>` : ""}`;
}

function answerFeedback(round) {
  if (!round.previousStep) return "";
  const { label: finding, value } = round.previousStep;
  return `<div class="case-feedback">
    <p role="status"><strong>${esc(finding)} · ${value === "unknown" ? "Not sure" : label(value)}</strong>
      <span>${value === "unknown" ? `Kept all ${number(round.count)} current records`
        : `${number(round.previousCount)} → ${number(round.count)} linked records`}</span>
    </p>
    <button class="desk-quiet" type="button" data-undo>Undo</button>
  </div>`;
}

function noteAnswers(answers) {
  const recorded = answers.filter((row) => row.excerpt || row.manual || row.value !== "unknown");
  const remaining = answers.filter((row) => !row.excerpt && !row.manual && row.value === "unknown");
  const values = { yes: "Yes", no: "No", unknown: "Not sure" };
  const list = (rows) => `<dl class="note-answers">${rows.map((row) => `<div>
    <dt>${esc(row.label)}?</dt><dd><strong>${values[row.value]}</strong>${row.corrected ? " · Corrected in review" : ""}
      ${row.excerpt ? `<small>“${esc(row.excerpt)}”</small>` : row.manual ? "<small>Follow-up answer</small>" : ""}</dd>
    </div>`).join("")}</dl>`;
  return `<section class="case-note-answers" aria-label="Answers from the case"><h2>Answers from the case</h2>${list(recorded)}
    ${remaining.length ? `<details class="desk-details"><summary>${remaining.length} more questions · Not sure</summary>
      <p>No clear answer was found in the note for these questions.</p>${list(remaining)}</details>` : ""}</section>`;
}

function questionField(question, required = true) {
  return `<label for="desk-case-question">${required ? "Ask about this case" : "Question about the case (optional)"}</label>
    <textarea id="desk-case-question" name="question" maxlength="3000" ${required ? "required" : ""} rows="2">${esc(question)}</textarea>`;
}

function caseQuestionResult(result) {
  if (!result) return "";
  const workflows = result.workflows ?? [];
  const guidelines = result.guidelineRecords ?? [];
  return `<section class="desk-result case-question-result" aria-label="Answer from the sources">
    <h2 tabindex="-1" data-question-result>${esc(result.question || "Answer from the sources")}</h2>
    <p class="case-answer-text">${esc(result.answer)}</p>
    ${result.record ? `<a class="desk-link" href="${openTopic(result.record.id)}">Explore ${esc(result.record.name)} →</a>` : ""}
    ${result.citations.length ? `<ul class="case-answer-sources" aria-label="Answer sources">${result.citations.map((row) =>
      `<li>${source(row.url, row.title) || esc(row.title)}${row.excerpt && !result.answer.includes(row.excerpt) ? `<p>${esc(row.excerpt)}</p>` : ""}</li>`).join("")}</ul>` : ""}
    ${workflows.length ? `<div class="case-answer-workflows"><h3>Clinical workflows</h3>
      <ul class="case-answer-sources">${workflows.map((row) =>
        `<li>${source(row.url, row.title)}
          <p>${esc([row.publisher, row.page ? `Page ${row.page}` : ""].filter(Boolean).join(" · "))}</p>
          ${row.excerpt ? `<p>${esc(row.excerpt)}</p>` : ""}</li>`).join("")}</ul>
    </div>` : ""}
    ${guidelines.length ? `<details class="desk-details case-guidelines"><summary>Guideline records</summary>
      ${guidelines.map((row) => `<article>
        <h3>${esc(row.heading || row.title)}</h3>
        <p class="case-answer-text">${esc(row.text)}</p>
        ${source(row.url, [row.publisher, row.title].filter(Boolean).join(" · "))}
      </article>`).join("")}
    </details>` : ""}
  </section>`;
}

function askAboutCase(question) {
  return `<form class="desk-result case-question-form" data-question-form>
    ${questionField(question)}
    <button class="desk-action">Search for an answer</button>
  </form>`;
}

function findingPassages(rows = []) {
  if (!rows.length) return "";
  const passage = (row) => `<article>
      <h3>${source(row.url, row.title) || esc(row.title)}</h3>
      <p class="case-passage-matches">Shared findings · ${esc(row.matched.join(", "))}</p>
      <p class="case-answer-text">${esc(row.excerpt)}</p>
    </article>`;
  return `<section class="desk-result case-finding-passages" aria-label="Source passages matching the findings">
    <h2>Source passages matching the findings</h2>
    <p>MedlinePlus passages are ranked by shared wording. How likely each condition is in this patient remains unknown.</p>
    ${rows.slice(0, 3).map(passage).join("")}
    ${rows.length > 3 ? `<details class="desk-details"><summary>More matching passages (${rows.length - 3})</summary>${rows.slice(3).map(passage).join("")}</details>` : ""}
  </section>`;
}

function conditionResult(data, compact = false) {
  if (data.publicTopics.length) {
    return `<section class="${compact ? "case-public-conditions" : "desk-result"}" aria-label="Related public references"><h${compact ? 3 : 2}>Public references sharing findings</h${compact ? 3 : 2}>
      ${data.publicTopics.map((r) => `<article><h3><a href="${openTopic(r.id)}">${esc(r.name.charAt(0).toUpperCase() + r.name.slice(1))}</a></h3>
        <p>${esc(r.matched.join(" · "))}</p>
        ${r.denied?.length ? `<p>Also listed in the reference and marked No in this case: ${esc(r.denied.join(", "))}.</p>` : ""}
        ${source(r.url, [r.publisher || "Reference", r.title].filter(Boolean).join(" · "))}</article>`).join("")}</section>`;
  }
  if (data.partialMatches.length) {
    return `<section class="desk-result"><h2>Conditions sharing some findings</h2>
      <p>Each source record contains the findings listed beside it. Records are ordered by the number of shared findings.</p>
      <ul>${data.partialMatches.map((r) => `<li><a href="${openTopic(r.id)}">${esc(r.name)}</a> · ${esc(r.source)} · ${esc(r.matched.join(", "))}</li>`).join("")}</ul></section>`;
  }
  return `<section class="desk-result"><h2>Insufficient evidence for a condition match</h2>
    <p>The available sources could not link this combination of findings to a condition.</p></section>`;
}

function reviewBody(review, reviewed, confirmedFinding) {
  const { casePlan, suggestion } = review;
  const selected = new Map(reviewed?.items.map((row) => [row.id, row.value]) ?? []);
  const state = { yes: "Present", no: "Absent", unknown: "Unclear", exclude: "Leave out" };
  function reviewedValue(item, suggested) {
    if (suggested) return confirmedFinding === item.id ? "yes" : "exclude";
    return reviewed ? selected.get(item.id) ?? "exclude" : item.value;
  }
  const row = (item, suggested = false) => `<label class="case-review-row">
    <span><strong>${esc(item.label)}</strong>
      <small>${suggested ? "Local model suggestion. Confirm against the note."
        : `“${esc(item.wording)}”${item.priorExcerpt ? " · Mixed mentions" : ""}`}</small>
    </span>
    <select name="${suggested ? "suggestion" : esc(item.id)}" aria-label="${esc(item.label)} status">
      ${Object.entries(state).filter(([value]) => !suggested || ["yes", "exclude"].includes(value)).map(([value, display]) =>
        `<option value="${value}" ${value === reviewedValue(item, suggested) ? "selected" : ""}>${display}</option>`).join("")}
    </select>
  </label>`;
  const findings = [
    ...casePlan.observed.map((item) => row(item)),
    ...(suggestion ? [row(suggestion, true)] : []),
  ];
  const excerpts = [...new Set([...casePlan.observed, ...casePlan.history].flatMap((item) =>
    [item.excerpt, item.priorExcerpt].filter(Boolean)))];
  const vitals = casePlan.vitals ?? [];
  return heading("Review the note", "Confirm the findings you want to use for the graph search.") + `
    <form class="case-review">
      <section aria-label="Recognized findings">
        <h2>Findings</h2>
        ${findings.length ? findings.join("") : empty("No findings could be linked. Add a plain-language clue such as cough or yellow eyes.")}
      </section>
      ${casePlan.age !== null || vitals.length ? `<section aria-label="Age and measurements">
        <h2>Age and measurements</h2><p class="desk-question-note">Recorded values are shown as context. Findings drive the graph search.</p>
        ${casePlan.age !== null ? `<label class="case-review-reading"><input type="checkbox" name="age" ${reviewed?.includeAge === false ? "" : "checked"}> <span><strong>Age</strong><small>${esc(casePlan.ageExcerpt ?? `${number(casePlan.age)} ${casePlan.ageUnit}`)}</small></span><b>${number(casePlan.age)} ${esc(casePlan.ageUnit || "years")}</b></label>` : ""}
        ${vitals.map(({ id, label, readings }) => `<label class="case-review-reading">
          <input type="checkbox" name="vital" value="${esc(id)}"${!reviewed?.includeVitals || reviewed.includeVitals.includes(id) ? " checked" : ""}>
          <span><strong>${esc(label)}</strong><small>${esc(readings.map(({ excerpt }) => excerpt).join(" · "))}</small></span>
          <b>${esc(readings.map(readingText).join(" · "))}</b>
        </label>`).join("")}
      </section>` : ""}
      ${casePlan.history.length ? `<section aria-label="Background"><h2>History in the note</h2>${casePlan.history.map((item) => row(item)).join("")}</section>` : ""}
      ${excerpts.length ? `<details class="desk-details"><summary>Source excerpts</summary>
        <ul class="case-unlinked">${excerpts.map((excerpt) => `<li>${esc(excerpt)}</li>`).join("")}</ul>
      </details>` : ""}
      ${casePlan.unlinked.length ? `<details class="desk-details"><summary>Details kept as context (${casePlan.unlinked.length}${casePlan.moreUnlinked ? "+" : ""})</summary>
        <p>These excerpts are available for review. Only the selected findings filter the HPO records.</p>
        <ul class="case-unlinked">${casePlan.unlinked.map((excerpt) => `<li>${esc(excerpt)}</li>`).join("")}</ul>
        ${casePlan.moreUnlinked ? "<p>More text is available in the full note.</p>" : ""}
      </details>` : ""}
      <p class="desk-question-note" data-review-hint>A graph search starts with one finding marked Present.</p>
      <div class="case-review-actions">
        <button class="desk-action" type="submit">Use reviewed details <span aria-hidden="true">→</span></button>
        <button class="desk-quiet" type="button" data-edit>Edit full note</button>
      </div>
    </form>`;
}

export function createCaseDesk(initial) {
  const page = document.createElement("div");
  page.className = "desk case-desk";
  let notes = initial?.text || "";
  let question = "";
  let data = initial?.data || null;
  let review = data ? {casePlan:data.casePlan,suggestion:data.suggestion} : null;
  let reviewed = null;
  let fromImage = false;
  let replies = [];
  let confirmedFinding = null;
  let assisted = null;
  let working = false;
  let error = "";

  function render(focus) {
    if (data) {
      const { casePlan, round } = data;
      const next = assisted ?? round?.next;
      const publicOnly = round?.count === 0 && data.publicTopics.length > 0;
      page.innerHTML = heading("Explore case evidence")
        + caseContext(casePlan)
        + (publicOnly ? conditionResult(data) + `<div class="case-public-scope" data-round-heading tabindex="-1">
          <p>The cited references share findings from the note. The HPO archive has no single source record covering all reviewed findings.</p>
          ${answerFeedback(round)}</div>` : round ? `<div class="case-frame">
          ${answerFeedback(round)}
          <div class="case-frame-body">
          <section class="desk-question" aria-label="Graph follow-up">
            ${next ? `<p class="desk-kicker">${assisted ? "AI suggestion from the graph" : "Graph follow-up"}</p>
              <h2 tabindex="-1" data-round-heading>${esc(caseQuestion(next.label))}</h2>
              <p class="case-followup-purpose">This finding separates the current source records. Choose <strong>Not sure</strong> if the note leaves it open.</p>
              ${caseChoices(next, round.count)}
              ${next.conflict ? `<p class="case-qualifiers">${number(next.conflict)} with both qualifiers stay available under Not sure.</p>` : ""}
              ${!assisted && aiAvailable && round.options?.length > 1 ? aiFollowup() : ""}`
              : `<h2 tabindex="-1" data-round-heading>${round.count ? "No further questions split these records." : "No single HPO source record covers all reviewed findings."}</h2>`}
          </section>
          <aside class="desk-result" aria-label="Graph results">
            ${data.publicTopics.length ? conditionResult(data, true) : ""}
            <h2>${number(round.count)} linked source records</h2>${candidateRecords(round)}
            ${round.conflicts ? `<p class="case-qualifiers">Excluded from exact results · ${number(round.conflicts)} with both qualifiers for a reviewed finding.</p>` : ""}
            <p class="desk-question-note case-record-scope">These links show what sources record. The likelihood for this patient is unknown.</p>
            ${exploreFindings({ ...data, round: { ...round, next } })}
            ${data.publicContexts?.length ? `<details class="desk-details desk-matching">
              <summary>Where age or history is mentioned</summary>
              <ul>${data.publicContexts.map((row) => `<li>${esc(row.label)} · ${source(row.url, row.title)}</li>`).join("")}</ul>
            </details>` : ""}
          </aside></div></div>
          <details class="desk-details"><summary>How the graph matched your clues</summary>
            <p>Findings must match on one source record. Yes keeps positive-only annotations. No keeps explicit NOT and unrecorded findings as separate categories. Both qualifiers are conflicting. Not sure keeps every record in the current results. Age, history and measurements are context.</p>
            ${caseSources(round.sources)}
            <details><summary>Show query</summary><pre>${esc(round.query)}</pre></details>
          </details>`
          : data.evidenceAnswer && !casePlan.observed.length ? '<button class="desk-quiet" data-edit>Ask another question</button>' : `<section class="desk-question">
            <h2 tabindex="-1">${data.suggestion ? `Did you mean ${esc(data.suggestion.label.toLowerCase())}?` : "Start with one recognizable finding."}</h2>
            ${data.suggestion ? `<p>The local model suggested a match. Confirm it to look up graph records.</p>
              <button type="button" class="desk-action" data-confirm-finding="${esc(data.suggestion.id)}">Use this finding</button>`
              : `<p>The graph needs at least one finding marked Present. Measurements stay available as case context.</p>
                <button type="button" class="desk-action" ${review ? "data-back-review" : "data-edit"}>${review ? "Back to reviewed details" : "Edit notes"}</button>`}
          </section>`)
        + (!round && data.publicTopics.length ? conditionResult(data) : "")
        + interviewLink(casePlan.observed)
        + caseQuestionResult(data.evidenceAnswer)
        + (teaching ? "" : askAboutCase(question))
        + findingPassages(data.findingPassages)
        + (!data.publicTopics.length && round && !round.count && !data.evidenceAnswer ? conditionResult(data) : "")
        + (casePlan.observed.length ? noteAnswers(data.answers) : "")
        + `<div class="case-end-actions"><button class="desk-quiet" type="button" data-save-record>Download case record</button>
          <button class="desk-quiet" type="button" data-reset-case>Clear case</button></div>`;
    } else if (review) {
      page.innerHTML = reviewBody(review, reviewed, confirmedFinding);
    } else {
      page.innerHTML = `<div class="desk-start">
        ${heading("Case notes", "Review findings and measurements from a fictional note, then explore the linked source records.")}
        <form class="desk-composer">
          <label for="desk-notes">Case notes</label>
          <textarea id="desk-notes" name="notes" maxlength="12000" required rows="6" placeholder="Example: 67-year-old with cough and fever. BP 138/84, pulse 102, temp 38.2°C.">${esc(notes)}</textarea>
          <p class="desk-question-note">${loopback ? "This demo processes your note on this device." : "Use fictional cases only. This server processes your note. Leave out real names and patient details."}</p>
          ${teaching ? "" : `<input type="file" accept="image/png,image/jpeg" aria-label="Screenshot file" hidden data-screenshot-file>
            ${fromImage ? '<p class="desk-question-note">Text copied from screenshot. Check it against the image.</p>' : ""}
            <details class="desk-details" ${question ? "open" : ""}><summary>Add a question</summary>${questionField(question, false)}</details>`}
          <div class="desk-composer-foot">
            ${teaching ? "" : '<button type="button" class="desk-quiet" data-screenshot>Add screenshot</button>'}
            <button class="desk-action" type="submit">Review note <span aria-hidden="true">→</span></button></div>
        </form>
        <section class="case-samples" aria-label="Example cases">
          <h2>Try a sample case</h2>
          ${teaching
            ? '<button type="button" data-example="urine"><span><strong>Dark urine and back pain</strong><small>Age 58 · Four measurements</small></span><i aria-hidden="true">→</i></button>'
            : '<button type="button" data-example="jaundice"><span><strong>Yellow eyes</strong><small>Age 48 · Dark urine · Hepatitis B</small></span><i aria-hidden="true">→</i></button>'}
          <button type="button" data-example="breathing"><span><strong>Cough and fever</strong><small>Age 67 · Shortness of breath · BP, pulse and temperature</small></span><i aria-hidden="true">→</i></button>
        </section>
      </div>`;
    }
    page.insertAdjacentHTML("beforeend", `<p class="desk-status" role="status">${esc(error)}</p>`);
    if (review && !data) updateReviewAction();
    if (focus) page.querySelector(typeof focus === "string" ? focus : (data || review) ? "h1" : "textarea")?.focus();
  }

  function updateReviewAction() {
    const form = page.querySelector(".case-review");
    const canSearch = [...form.querySelectorAll('[aria-label="Recognized findings"] select')].some((control) => control.value === "yes");
    const hasContext = form.querySelector('input:checked, select option:checked:not([value="exclude"])');
    form.querySelector('[type="submit"]').disabled = !canSearch && (teaching || (!hasContext && !review.question));
    const hint = form.querySelector("[data-review-hint]");
    hint.hidden = canSearch;
  }

  async function perform(message, task, focus = true) {
    if (working) return;
    working = true;
    page.setAttribute("aria-busy", "true");
    const status = page.querySelector(".desk-status");
    status.textContent = message;
    const controls = [...page.querySelectorAll("button, select, textarea, input")].filter((control) => !control.disabled);
    controls.forEach((control) => { control.disabled = true; });
    try {
      await task();
      error = "";
      render(focus);
    } catch (cause) {
      error = cause.message;
      status.textContent = error;
      controls.forEach((control) => { control.disabled = false; });
    } finally {
      working = false;
      page.setAttribute("aria-busy", "false");
    }
  }

  function readNote() {
    perform("Reading findings and measurements…", async () => {
      review = await request({ action: "review", text: notes, question });
      const { casePlan, suggestion } = review;
      const isQuestion = review.question && casePlan.age === null && !casePlan.vitals?.length &&
        !casePlan.observed.length && !casePlan.history.length && !suggestion;
      data = isQuestion ? await request({ action: "intake", text: notes, question }) : null;
      reviewed = null;
      confirmedFinding = null;
      assisted = null;
      replies = [];
    });
  }

  function analyze(nextReplies, nextQuestion = question, focus = true) {
    perform("Looking up graph records…", async () => {
      data = await request({ action: "intake", text: notes, question: nextQuestion, replies: nextReplies, confirmedFinding, reviewed });
      replies = nextReplies;
      question = nextQuestion;
      assisted = null;
    }, focus);
  }

  function readImage(file) {
    if (teaching || !file || working || data || review) return;
    notes = page.querySelector("#desk-notes").value;
    question = page.querySelector("#desk-case-question").value.trim();
    perform("Reading screenshot text on this device…", async () => {
      if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 8 * 1024 * 1024) {
        throw new Error("Choose a PNG or JPEG screenshot under 8 MB.");
      }
      const response = await fetch("/api/case/screenshot", {
        method: "POST", headers: { "Content-Type": file.type }, body: file,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not read screenshot text.");
      const combined = [notes.trim(), result.text].filter(Boolean).join("\n\n");
      if (combined.length > 12000) throw new Error("Crop the screenshot or shorten the existing note to stay under 12,000 characters.");
      notes = combined;
      fromImage = true;
    });
  }

  async function suggestFollowup(button) {
    const snapshot = data;
    const options = snapshot?.round?.options;
    if (!aiAvailable || !options?.length || button.disabled) return;
    const status = page.querySelector("[data-ai-status]");
    const input = page.querySelector('[name="case-ai-token"]');
    const token = input?.value.trim();
    if (input) input.value = "";
    button.disabled = true;
    status.textContent = "Looking for a question within these graph records…";
    const { age, ageUnit } = snapshot.casePlan;
    const years = age / ({ months: 12, weeks: 365.25 / 7, days: 365.25 }[ageUnit] ?? 1);
    const ageBand = !Number.isFinite(age) ? null : years < 18 ? "under-18" : years < 65 ? "18-64" : "65-plus";
    const findings = [...snapshot.casePlan.observed, ...snapshot.answers.filter(({ manual }) => manual)]
      .filter(({ id, value }) => /^HP:\d{7}$/.test(id) && ["yes", "no"].includes(value)).slice(0, 30)
      .map(({ id, value }) => ({ id, value }));
    const headers = { "Content-Type": "application/json" };
    if (token) headers["X-Case-Token"] = token;
    try {
      const response = await fetch("/api/case/followups", { method: "POST", headers,
        body: JSON.stringify({ findings, candidates: options.map(({ id }) => id), ageBand }), signal: AbortSignal.timeout(17000) });
      if (!response.ok) throw new Error("No suggestion available");
      const { id } = await response.json();
      if (snapshot !== data) return;
      assisted = options.find((option) => option.id === id);
      if (!assisted) throw new Error("No matching suggestion");
      render("[data-round-heading]");
    } catch {
      status.textContent = "AI suggestions are unavailable. The graph question is ready.";
    } finally {
      button.disabled = false;
    }
  }

  page.addEventListener("submit", (event) => {
    event.preventDefault();
    if (working) return;
    if (event.target.hasAttribute("data-question-form")) {
      analyze(replies, event.target.elements.question.value.trim(), "[data-question-result]");
      return;
    }
    if (review && !data) {
      const form = new FormData(event.target);
      reviewed = { includeAge: form.has("age"), includeVitals: form.getAll("vital"), items: [...form.entries()]
        .filter(([id, value]) => /^(HP|MONDO):/.test(id) && value !== "exclude")
        .map(([id, value]) => ({ id, value })) };
      confirmedFinding = form.get("suggestion") === "yes" ? review.suggestion.id : null;
      analyze([]);
    } else {
      notes = event.target.elements.notes.value;
      question = event.target.elements.question?.value.trim() ?? "";
      readNote();
    }
  });
  page.addEventListener("change", (event) => {
    if (event.target.closest(".case-review")) updateReviewAction();
    if (!event.target.hasAttribute("data-screenshot-file")) return;
    const file = event.target.files[0];
    event.target.value = "";
    readImage(file);
  });
  page.addEventListener("paste", (event) => {
    if (teaching || data || review || event.target.tagName !== "TEXTAREA") return;
    const image = [...event.clipboardData.files].find((file) => file.type.startsWith("image/"));
    if (!image) return;
    event.preventDefault();
    readImage(image);
  });
  page.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || working) return;
    if (button.hasAttribute("data-save-record") && data) {
      const { teaching, ...evidence } = data;
      const record = { note: notes, followupQuestion: question, reviewed, replies, ...evidence };
      const url = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "medgraph-case-record.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } else if (button.dataset.example) {
      notes = examples[button.dataset.example];
      question = "";
      fromImage = false;
      page.querySelector("textarea").value = notes;
      readNote();
    } else if (button.hasAttribute("data-screenshot")) {
      page.querySelector("[data-screenshot-file]").click();
    } else if (button.dataset.confirmFinding) {
      confirmedFinding = button.dataset.confirmFinding;
      analyze([]);
    } else if (button.hasAttribute("data-ai-followup")) {
      suggestFollowup(button);
    } else if (button.dataset.caseAnswer && data.round?.next) {
      analyze([...replies, { id: (assisted ?? data.round.next).id, value: button.dataset.caseAnswer }], question, "[data-round-heading]");
    } else if (button.hasAttribute("data-undo")) {
      analyze(replies.slice(0, -1), question, "[data-round-heading]");
    } else if (button.hasAttribute("data-back-review")) {
      data = null;
      render(true);
    } else if (button.hasAttribute("data-review-details")) {
      data = null;
      render(true);
    } else if (button.hasAttribute("data-edit") || button.hasAttribute("data-reset-case")) {
      if (button.hasAttribute("data-reset-case")) {
        notes = question = "";
        fromImage = false;
      }
      confirmedFinding = null;
      reviewed = null;
      review = null;
      data = null;
      render(true);
    }
  });

  render();
  return page;
}

export function createGameDesk() {
  const page = document.createElement("div");
  page.className = "desk";
  let games = [];
  let selected = "cough";
  let steps = [];
  let round;
  let shift = "";
  let pending = false;
  let initialized = false;
  let firstRank;

  async function api(path, params = []) {
    const response = await fetch(`/api/practice/${path}?${new URLSearchParams(params)}`);
    if (!response.ok) throw new Error("Could not open the fictional case.");
    return response.json();
  }

  function render() {
    page.innerHTML = heading("Guess the case.", "Replay a fictional case and see what changes after each clue.")
      + `<label class="desk-game-select">Case
        <select data-game-select>${games.map((item) => `<option value="${esc(item.id)}" ${selected === item.id ? "selected" : ""}>${esc(item.title)}</option>`).join("")}</select>
      </label>`
      + (round ? `<div class="desk-split">
        <section class="desk-question">
          <p class="desk-kicker">${round.reveal ? "Recorded condition" : `Clue ${steps.length + 1} · Started with ${esc(round.clue.replace(/^Is there (?:a )?/i, "").replace(/\?$/, ""))}`}</p>
          <h2 tabindex="-1">${esc(round.reveal?.name ?? round.next?.text ?? "Round complete")}</h2>
          ${round.reveal ? `<p>Ranked ${number(round.reveal.rank)} after ${steps.length} ${steps.length === 1 ? "answer" : "answers"}.</p>
            <button type="button" class="desk-action" data-game-reset>Play again</button>`
            : `${round.next ? answerButtons("data-game-answer") : ""}
               <div class="desk-game-actions">
                 ${round.next ? '<button type="button" class="desk-quiet" data-recorded>Use the case’s answer</button>' : ""}
                 <button type="button" class="desk-quiet" data-reveal>Reveal case</button>
                 ${steps.length ? '<button type="button" class="desk-quiet" data-game-undo>Undo</button>' : ""}
               </div>`}
        </section>
        <aside class="desk-result">
          <p class="desk-kicker">Model’s leading guess</p>
          <p class="desk-leader">${esc(round.ranked[0].name)}</p>
          <p class="desk-shift" role="status">${esc(shift || `First guess: ${firstRank}`)}</p>
          <details class="desk-details"><summary>Why this clue?</summary>
            <p>Relate links each synthetic condition to recorded answers. The game chooses a question whose answers best separate the current contenders in its model.</p>
            ${round.next ? `<ul class="desk-list">${round.ranked.slice(0, 2).map((row) => `<li>${esc(row.name)} · ${Math.round(row.yesRate * 100)}% yes in this model</li>`).join("")}</ul>` : ""}
            ${source("https://mila-iqia.github.io/ddxplus/", "DDXPlus training data")}
          </details>
        </aside></div>` : "")
      + '<p class="desk-status" role="status"></p>';
  }

  function params() {
    return new URLSearchParams([["case", selected], ...steps.map(({ value, id }) => [value, id])]);
  }
  async function play(action, value) {
    if (pending) return;
    pending = true;
    page.setAttribute("aria-busy", "true");
    const controls = [...page.querySelectorAll("button, select, textarea, input")];
    controls.forEach((node) => { node.disabled = true; });
    const status = page.querySelector(".desk-status");
    status.textContent = "Reading the fictional case…";
    const previousState = { selected, steps: [...steps], round, firstRank, shift };
    try {
      if (!games.length) games = (await api("cases")).filter((item) => !item.free);
      if (action === "start") {
        selected = value ?? selected;
        steps = [];
        round = null;
        firstRank = null;
        shift = "";
      }
      if (action === "recorded" && round?.next) {
        const hint = params();
        hint.set("showAnswer", round.next.id);
        value = (await api("round", hint)).caseAnswer;
      }
      if (["answer", "recorded"].includes(action) && round?.next && value) steps.push({ id: round.next.id, value });
      if (action === "undo") steps.pop();
      const query = params();
      if (action === "reveal") query.set("reveal", "1");
      const result = await api("round", query);
      const current = result.ranked[0].name;
      const previous = round?.ranked[0].name;
      firstRank ??= current;
      shift = previous && steps.length ? previous === current ? `Still leading after ${steps.length} ${steps.length === 1 ? "answer" : "answers"}`
        : `Previously: ${previous}` : "";
      round = result;
      initialized = true;
      render();
      if (action !== "start") page.querySelector("h2")?.focus({ preventScroll: true });
    } catch (cause) {
      ({ selected, steps, round, firstRank, shift } = previousState);
      render();
      const message = page.querySelector(".desk-status");
      message.textContent = cause.message;
      if (!round) message.insertAdjacentHTML("beforeend", ' <button type="button" class="desk-quiet" data-game-reset>Try again</button>');
    } finally {
      pending = false;
      page.setAttribute("aria-busy", "false");
    }
  }
  page.addEventListener("change", (event) => {
    if (event.target.hasAttribute("data-game-select")) play("start", event.target.value);
  });
  page.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.gameAnswer) play("answer", button.dataset.gameAnswer);
    if (button.hasAttribute("data-recorded")) play("recorded");
    if (button.hasAttribute("data-reveal")) play("reveal");
    if (button.hasAttribute("data-game-undo")) play("undo");
    if (button.hasAttribute("data-game-reset")) play("start");
  });
  render();
  return { page, load: () => { if (!initialized) play("start"); } };
}
