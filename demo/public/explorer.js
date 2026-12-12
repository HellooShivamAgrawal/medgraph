import { esc, id, number, queryDetails, source } from "./ui.js";

const hpoRelease = "https://github.com/obophenotype/human-phenotype-ontology/releases/tag/v2026-09-01";
const mondoRelease = "https://github.com/monarch-initiative/mondo/releases/tag/v2026-12-01";
const plain = {
  "HP:0000952": "Jaundice",
  "HP:0000651": "Double vision",
  "MONDO:0005790": "Hepatitis A",
  "MONDO:0005344": "Hepatitis B",
  "MONDO:0006699": "Bile duct stones",
};
const evidenceLabels = { IEA: "Electronic annotation", TAS: "Traceable author statement", PCS: "Published clinical study" };
const icons = {
  arrow: '<span aria-hidden="true">→</span>',
  search: '<span class="search-icon" aria-hidden="true"></span>',
};

function termTitle(row) {
  return plain[row.id] || row.name;
}

async function get(route, params) {
  const res = await fetch(`/api/explore/${route}?${new URLSearchParams(params)}`);
  const result = await res.json();
  if (!res.ok) throw new Error(result.error);
  return result;
}

function evidenceCard(row) {
  const detail = [["Frequency", row.frequency], ["Onset", row.onset], ["Sex", row.sex], ["Modifier", row.modifier]]
    .filter(([, value]) => value && value !== "-");
  return `<article class="evidence-row"><div>
    <strong>${esc(row.source_id)}</strong><span>${row.qualifier === "NOT" ? "Explicit negative" : "Recorded association"}</span></div>
    <p>${esc(evidenceLabels[row.evidence] || row.evidence)}${row.reference ? ` · ${esc(row.reference)}` : ""}</p>
    ${detail.length ? `<p>${detail.map(([label, value]) => `${label} ${id(value)}`).join(" · ")}</p>` : ""}
    <small>HPOA row ${number(row.source_line)}${row.biocuration ? ` · ${esc(row.biocuration)}` : ""}</small></article>`;
}

function evidenceState(row, question) {
  const present = row.present.includes(question);
  const absent = row.absent.includes(question);
  if (present === absent) return present ? "conflicting" : "unrecorded";
  return present ? "yes" : "no";
}

function compareClues(dataset, answers) {
  const considered = [...answers].filter(([, answer]) => answer !== "skip");
  const entries = dataset.rows.map((row) => {
    const comparisons = considered.map(([question, answer]) => [question, answer, evidenceState(row, question)]);
    const supported = comparisons.filter(([, answer, observed]) => answer === observed);
    const contrary = comparisons.some(([, answer, observed]) => (observed === "yes" || observed === "no") && answer !== observed);
    const conflicting = comparisons.some(([, , observed]) => observed === "conflicting");
    const unrecordedYes = comparisons.some(([, answer, observed]) => answer === "yes" && observed !== "yes");
    return { ...row, supported, inFocus: !contrary && !conflicting && !unrecordedYes, comparisons };
  });
  entries.sort((a, b) => b.supported.length - a.supported.length || b.annotations - a.annotations || a.name.localeCompare(b.name));
  return entries;
}

function nextQuestion(dataset, inFocus, answers, seed) {
  if (inFocus.length < 2) return null;
  const candidates = dataset.questions.filter((q) => !answers.has(q.id)).map((q) => {
    const yes = inFocus.filter((row) => evidenceState(row, q.id) === "yes").length;
    return { ...q, yes, split: Math.min(yes, inFocus.length - yes) };
  }).filter((q) => q.split > 0);
  if (seed === "HP:0000952" && answers.size === 0) {
    const approachable = candidates.find((q) => q.id === "HP:0002027");
    if (approachable) return approachable;
  }
  return candidates.sort((a, b) => b.split - a.split)[0] ?? null;
}

export function createExplorer({ finding, onTopic } = {}) {
  const page = document.createElement("div");
  page.className = "topic-comparison";
  page.innerHTML = `<div class="topic-comparison-body">
      <div class="case-main">
        <section data-questions aria-label="Follow-up questions"></section>
        <details class="topic-comparison-records" data-records open hidden><summary>Linked conditions and source records</summary>
          <section data-related aria-label="Linked conditions"></section></details>
      </div>
    </div>
    <dialog class="evidence-dialog" aria-labelledby="evidence-heading" data-evidence>
      <div class="dialog-heading"><div><p class="context-kicker">Source annotations</p><h2 id="evidence-heading"></h2></div>
      <form method="dialog"><button type="submit" aria-label="Close source annotations">Close</button></form></div>
      <div data-evidence-body></div>
    </dialog>
    <p data-status class="sr-only" role="status"></p>`;

  const questionArea = page.querySelector("[data-questions]");
  const related = page.querySelector("[data-related]");
  const dialog = page.querySelector("[data-evidence]");
  const evidenceBody = page.querySelector("[data-evidence-body]");
  const status = page.querySelector("[data-status]");
  let current;
  let dataset;
  const saved = history.state?.comparison;
  const answers = new Map(saved?.id===finding.id ? saved.answers : []);
  let visibleCount = 8;
  let showOthers = false;
  let evidenceRequest = 0;
  let evidenceOrigin;

  function message(node, text) {
    node.innerHTML = `<p class="case-empty">${esc(text)}</p>`;
  }

  function branchButton(rows, question, answer, label) {
    const choice = new Map([[question.id, answer]]);
    const branch = compareClues({ rows }, choice).filter((row) => row.inFocus);
    const examples = branch.slice(0, 2);
    const negatives = branch.filter(row => row.absent.includes(question.id)).length;
    const breakdown = answer === "yes" ? "Positive entries"
      : `${number(negatives)} explicit ${negatives === 1 ? "negative" : "negatives"} · ${number(branch.length - negatives)} unrecorded`;
    return `<button type="button" class="topic-branch" data-answer="${answer}" data-question="${question.id}"
      aria-label="${label}" aria-describedby="topic-count-${answer} topic-branch-${answer}">
      <strong>${label} · <span id="topic-count-${answer}">${number(branch.length)}</span></strong>
      <span class="topic-branch-examples" id="topic-branch-${answer}">
        <small>${breakdown}</small>
        ${examples.length ? examples.map((row) => `<span>${esc(termTitle(row))}</span>`).join("") : "<span>No examples remain</span>"}
      </span></button>`;
  }

  function compareLink(question) {
    const required = new Set([finding.id]);
    for (const [hp, answer] of answers) if (answer === "yes") required.add(hp);
    const pins = [...required].slice(0, 5);
    const params = new URLSearchParams({ view: "explorer", compare: pins.join(","), inspect: question.id });
    const scope = required.size > pins.length ? "Uses the first five positive findings only."
      : answers.size > pins.length - 1 ? "Only positive findings carry over." : "";
    return `<a class="desk-link" href="/?${esc(params)}">Check ${esc(question.name.toLowerCase())} on each Orphanet record ${icons.arrow}</a>
      ${scope ? `<small>${scope}</small>` : ""}`;
  }

  function renderFinding(focusAnswer = false) {
    const rows = compareClues(dataset, answers);
    const inFocus = rows.filter((row) => row.inFocus);
    const outside = rows.filter((row) => !row.inFocus);
    if (page.isConnected && focusAnswer) history.replaceState({...history.state, comparison:{id:finding.id,answers:[...answers]}},"");
    const active = [...answers].filter(([, value]) => value !== "skip");
    const question = nextQuestion(dataset, inFocus, answers, current.concept.id);
    const conflicts = question ? inFocus.filter(row => evidenceState(row, question.id) === "conflicting").length : 0;
    const label = (hp) => dataset.questions.find((item) => item.id === hp)?.name || hp;
    const shown = showOthers ? [...inFocus, ...outside] : inFocus;

    if (question || answers.size) {
      questionArea.innerHTML = `<section class="question-panel">
        <div class="question-top"><span>${question ? "Follow-up question" : "Clues reviewed"}</span>
        ${answers.size ? '<button type="button" data-reset>Reset answers</button>' : ""}</div>
        <p class="topic-comparison-impact"><strong>${number(inFocus.length)} in focus</strong> · ${number(rows.length)} linked in HPO</p>
        <h2 tabindex="-1">${question ? esc(question.prompt) : "No further split from these clues."}</h2>
        ${question ? "" : "<p>Review the source records or change a previous answer.</p>"}
        ${question ? `<div class="question-actions">
          ${branchButton(inFocus, question, "yes", "Yes") + branchButton(inFocus, question, "no", "No")}
          <button type="button" data-answer="skip" data-question="${question.id}">Not sure</button>
        </div>` : ""}
        <p class="topic-comparison-scope">This view combines HPO annotations across sources by condition.
          ${question ? "<strong>No</strong> includes conditions where the finding is unrecorded. <strong>Not sure</strong> leaves the list unchanged." : ""}
          ${conflicts ? `Yes and No both omit ${number(conflicts)} ${conflicts === 1 ? "condition" : "conditions"} with conflicting entries.` : ""}</p>
        ${answers.size ? `<div class="answer-chips" aria-label="Answers">
          ${[...answers].map(([hp, value]) => `<button type="button" data-remove="${hp}" aria-label="Clear ${esc(label(hp))} answer">
          ${esc(label(hp))}: ${value === "yes" ? "Yes" : value === "no" ? "No" : "Not sure"} <span aria-hidden="true">×</span></button>`).join("")}
        </div>` : ""}
      </section>${question ? compareLink(question) : ""}`;
    } else {
      questionArea.innerHTML = '<p class="case-empty">The available follow-up clues do not split the linked conditions for this finding. You can still inspect the source rows.</p>';
    }

    page.querySelector("[data-records]").hidden = !rows.length;
    related.innerHTML = `<div class="case-results-head"><div><h2>${active.length ? "Conditions in focus" : "Linked conditions"}</h2>
      <p>${active.length ? `${number(inFocus.length)} in focus · ${number(rows.length)} originally linked` : "HPO annotations describe recorded associations."}</p></div>
      ${outside.length ? `<button class="quiet-button" data-others aria-pressed="${showOthers}">${showOthers ? "Hide others" : `Show ${number(outside.length)} others`}</button>` : ""}</div>
      ${active.length ? '<p class="coverage-note">A missing annotation does not rule out a condition.</p>' : ""}
      <div class="case-result-list">${shown.slice(0, visibleCount).map((row) => {
        const details = row.comparisons.map(([hp, , observed]) =>
          `${label(hp)} · ${observed === "yes" ? "listed" : observed === "no" ? "explicit negative" : observed}`);
        const statusText = !row.inFocus ? "Outside the current focus"
          : details.join(" / ");
        return resultRow(row, current.concept.id, statusText);
      }).join("") || '<p class="case-empty">No condition matches the selected clues in this graph. Show the other connections to inspect their records.</p>'}</div>
      ${shown.length > visibleCount ? '<button class="quiet-button show-more" data-more>Show more conditions</button>' : ""}
      ${queryDetails(dataset)}`;
    status.textContent = `${inFocus.length} of ${rows.length} graph-linked conditions are in focus.`;
    if (focusAnswer) (questionArea.querySelector("h2") || related.querySelector("h2"))?.focus();
  }

  function resultRow(row, seed, statusText = "") {
    const finding = seed.startsWith("HP:") ? seed : row.id;
    const disease = seed.startsWith("MONDO:") ? seed : row.id;
    return `<div class="case-result">
      <button type="button" class="result-name" data-term="${esc(row.id)}">
        <strong>${esc(termTitle(row))}</strong>${statusText ? `<small>${esc(statusText)}</small>` : ""}</button>
      <button type="button" class="result-evidence" data-finding="${finding}" data-disease="${disease}"
              data-related-name="${esc(termTitle(row))}" aria-label="Sources for ${esc(termTitle(row))}">
        ${number(row.annotations)} <span> ${row.annotations === 1 ? "HPO row" : "HPO rows"}</span> ${icons.arrow}</button>
    </div>`;
  }

  async function showEvidence(button) {
    const token = ++evidenceRequest;
    const { finding, disease, relatedName } = button.dataset;
    evidenceOrigin = button;
    dialog.querySelector("h2").textContent = `${termTitle(current.concept)} · ${relatedName}`;
    message(evidenceBody, "Reading the original rows…");
    if (!dialog.open) dialog.showModal();
    try {
      const condition = dataset?.questions ? dataset.rows.find((row) => row.id === disease) : null;
      const supporting = condition ? [...answers].filter(([, answer]) => answer !== "skip")
        .map(([hp]) => dataset.questions.find(q => q.id === hp)).filter(Boolean) : [];
      const requests = [{ id: finding, name: "Starting finding" }, ...supporting.slice(0, 4)];
      const sourceSets = await Promise.all(requests.map(async (topic) => ({
        topic,
        data: await get("evidence", { disease, finding: topic.id }),
      })));
      if (token !== evidenceRequest || !dialog.open) return;
      evidenceBody.innerHTML = sourceSets.map(({ topic, data }) => `<section class="evidence-set">
        <h3>${esc(topic.name)}</h3><p class="context-kicker">HPO annotations · ${number(data.rows.length)}</p>
        ${data.rows.map(evidenceCard).join("") || "<p>No HPO annotations for this pair.</p>"}
        ${data.ontology.length ? `<div class="evidence-row"><strong>MONDO ontology statements</strong>
          ${data.ontology.map((row) => `<p>${esc(row.predicate.replaceAll("_", " "))} · ${esc(row.statement)}<br>
          ${source(mondoRelease, `MONDO release, term at row ${number(row.source_line)}`)}</p>`).join("")}</div>` : ""}
        ${data.publications.length ? `<div class="evidence-row"><strong>Clinical publications</strong>
          ${data.publications.map((row) => `<p>${source(row.url, row.title)} · ${esc(row.family)}</p>`).join("")}</div>` : ""}
        ${queryDetails(data)}</section>`).join("")
        + (supporting.length > 4 ? "<p>Showing sources for the first four answered findings.</p>" : "")
        + source(hpoRelease, "Open the HPOA release");
    } catch (error) {
      if (token === evidenceRequest) message(evidenceBody, error.message);
    }
  }

  async function loadComparison() {
    message(questionArea, "Loading graph-linked conditions…");
    try {
      dataset = await get("questions", { id: finding.id });
      current = { concept: finding };
      renderFinding();
    } catch (error) {
      message(questionArea, error.message);
    }
  }

  dialog.addEventListener("close", () => {
    evidenceRequest++;
    if (evidenceOrigin?.isConnected) evidenceOrigin.focus();
  });

  page.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const { term, answer, question, remove, finding } = button.dataset;
    if (term) {
      onTopic(term);
    } else if (answer && question) {
      answers.set(question, answer);
      visibleCount = 8;
      showOthers = false;
      renderFinding(true);
    } else if (remove || button.hasAttribute("data-reset")) {
      if (remove) answers.delete(remove);
      else answers.clear();
      visibleCount = 8;
      showOthers = false;
      renderFinding(true);
    } else if (button.hasAttribute("data-others") || button.hasAttribute("data-more")) {
      const toggled = button.hasAttribute("data-others");
      if (toggled) showOthers = !showOthers;
      else visibleCount += 12;
      renderFinding();
      related.querySelector(toggled ? "[data-others]" : "[data-more]")?.focus({ preventScroll: true });
    } else if (finding) {
      showEvidence(button);
    }
  });

  loadComparison();
  return page;
}
