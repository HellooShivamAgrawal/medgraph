import { esc, id, number, queryDetails, source } from "./ui.js";
import {graphPage} from "./graph.js";
import { createAtlas } from "./atlas.js";
import { createInterviewPage } from "./interview.js";
import { renderBenchmark } from "./benchmark.js";
import { createLabelLibrary } from "./label-library.js";
import { caseAvailable, createCaseDesk, createGameDesk } from "./case-workspace.js";


const workspace = document.querySelector("#workspace");
const announcement = document.querySelector("#announcement");
if (!caseAvailable) document.querySelector('[data-screen="case"]')?.remove();
const nav = [...document.querySelectorAll("[data-screen]")];
const practice = createGameDesk();
const caseDesk = caseAvailable ? createCaseDesk() : null;
const modern = new Set(["case", "practice", "explorer", "medicine", "benchmark", "interview", "archive", "coverage"]);
const existing = new Set([...nav.map((button) => button.dataset.screen), "records"]);
function requestedScreen() {
  const params = new URLSearchParams(location.search);
  const view = params.get("view");
  if (document.body.dataset.edition === "starter" && ["practice","archive","guidance","coding","medicine","evidence"].includes(view)) return "coverage";
  if (view === "records" || view === "ask") return "explorer";
  return existing.has(view) ? view : "explorer";
}
let screen = requestedScreen();
let interviewPage;
let starting;
let connected = true;
let view = "conflict";
let activeNode = "finding";
let current = null;
let requestCounter = 0;
const answers = new Map();

const cdcUrl = "https://www.cdc.gov/nchs/icd/icd-10-cm/files.html";
const hpoRelease = "https://github.com/obophenotype/human-phenotype-ontology/releases/tag/v2026-09-01";
const evidenceLabels = { IEA: "Inferred from electronic annotation", TAS: "Traceable author statement" };

function heading(label, title, text, controls = "") {
  return `<div class="workspace-head"><div><p class="eyebrow">${label}</p><h2>${title}</h2>
    <p>${text}</p></div>${controls}</div>`;
}

function evidencePanel(data) {
  const first = data.rows[0];
  if (!first) return "<p>No matching graph records found.</p>";
  const citations = data.rows.filter((row) => row.source_id);
  const refs = [...new Map(citations.map((row) => [row.source_id, row])).values()];
  const nodes = [
    ["finding", "Finding", "Double vision", first.hpo],
    ["disease", "Disease concept", first.disease, first.mondo],
    ["records", "Source records", connected ? `${refs.length} linked annotations` : "Traversal off", connected ? "HPOA" : "Exact links paused"],
  ];
  const nodeDetails = {
    finding: `<p class="eyebrow">Phenotype · something observed</p><h3>Double vision</h3>
      <p>HPO calls this finding <strong>${esc(first.finding)}</strong>. DDXPlus connects the question about seeing two images to the same HPO concept.</p>
      <span class="inline-id">${id(first.ddx)} → ${id(first.hpo)}</span>`,
    disease: `<p class="eyebrow">Disease · a concept shared across sources</p><h3>${esc(first.disease)}</h3>
      <p>The DDXPlus label and ICD cross-reference link to ${id(first.mondo)}. Relate uses that identifier to find separately attributed source records.</p>`,
    records: `<p class="eyebrow">Evidence · traceable source rows</p><h3>${connected ? "Inspect the two records" : "The records are out of reach"}</h3>
      <p>${connected ? "The MONDO disease connects to both OMIM and Orphanet records. Each HPO annotation preserves its own reference." : "The question, finding and disease remain in the database. This query stops before the exact source-ID links, so the HPO annotation rows do not appear."}</p>`,
  };
  return heading("Evidence trail", "What supports this connection?",
    "Explore one association between double vision and myasthenia gravis.",
    `<button class="toggle" id="connection" role="switch" aria-checked="${connected}"><span class="switch-track"></span> Follow source-ID links</button>`)
    + `<div class="evidence-layout"><div class="diagram">
    <div class="path" aria-label="Evidence path">${nodes.map(([key, label, title, code], index) =>
      `${index ? `<div class="path-edge ${index === 2 && !connected ? "broken" : ""}" aria-hidden="true"><span>${index === 1 ? "associated with" : "exact ID links"}</span><b>→</b></div>` : ""}
       <button type="button" class="path-node" data-node="${key}" aria-pressed="${key === activeNode}">
       <span>${esc(label)}</span><strong>${esc(title)}</strong><small>${esc(code)}</small></button>`).join("")}</div>
    <div class="annotation" id="node-detail">${nodeDetails[activeNode]}</div>
    </div><aside class="side-panel"><p class="eyebrow">Synthetic training split</p><p class="metric">${number(first.observed)} <small>/ ${number(first.training)}</small></p>
    <p>DDXPlus myasthenia examples that recorded double vision. This count describes the synthetic dataset.</p>
    <p class="side-foot">DDXPlus · ${id(first.ddx)}</p></aside></div>
    <div class="evidence-sources">
    ${connected ? refs.map((row) => `<article class="source-card"><p class="eyebrow">HPO annotation · row ${number(row.source_line)}</p>
    <h3>${esc(row.source_id)}</h3><p>Reference ${id(row.reference)}</p>
    <p>${esc(evidenceLabels[row.evidence_code] || "Evidence")} · ${id(row.evidence_code)}</p>
    <p>Frequency field ${row.frequency ? id(row.frequency) : "unrecorded"}</p>
    <p class="minor">${esc(row.biocuration)}</p>
    ${row.orpha_code ? `<p class="alignment">Orphadata ${id(row.orpha_code)} · ICD-10 · ${row.orpha_relation === "E" ? "Exact alignment" : esc(row.orpha_relation)} · ${esc(row.orpha_release)}</p>` : ""}
    ${source(hpoRelease, "Open HPO source release")}
    </article>`).join("") : `<div class="empty"><strong>0 source records returned</strong><p>Turn on source-ID links to recover the referenced annotations.</p></div>`}
    </div>
    ${data.guidelines?.length ? `<div class="guideline-note"><strong>Related guidance</strong>${source(data.guidelines[0].url, data.guidelines[0].title)}</div>` : ""}
    ${queryDetails(data)}`;
}

function codingPanel(data) {
  const first = data.rows[0];
  const controls = `<div class="segmented" aria-label="Coding example">
    <button data-view="conflict" aria-pressed="${view === "conflict"}">Conflicting labels</button>
    <button data-view="detail" aria-pressed="${view === "detail"}">Missing detail</button></div>`;
  if (!first) return "<p>No coding example could be loaded from Relate.</p>";
  if (view === "conflict") {
    return heading("Coding audit", "Would you trust this code?", "The same DDXPlus row leads in two different directions.", controls)
      + `<div class="record-banner"><div><span>DDXPlus source row</span><strong>${esc(first.name)}</strong></div>
        <div><span>Recorded code</span><strong>${esc(first.raw_code)}</strong></div><span class="state warning">Unresolved mapping</span></div>
        <div class="code-grid">${["LABEL_CANDIDATE", "CODE_CANDIDATE"].map((kind) => {
          const rows = data.rows.filter((row) => row.candidate === kind);
          return rows.map((row) => `<article class="source-card"><p class="eyebrow">${kind === "LABEL_CANDIDATE" ? "Follow the label" : "Follow the recorded code"}</p>
          <h3>${esc(row.concept)}</h3><p>${id(row.mondo)} ${row.code ? `· ${id(row.code)}` : ""}</p>
          <p>${esc(row.official_label)}</p><p class="minor">MONDO cross-reference · CDC ICD-10-CM ${esc(row.release)}</p></article>`).join("");
        }).join("")}</div>
        <div class="explanation"><strong>Keep the source row. Flag the mismatch.</strong><p>The label points to lupus and the recorded code points to systemic sclerosis. Relate preserves both candidates for review and leaves the source mapping unresolved.</p>
        ${source(cdcUrl, "CDC code files and guidelines")}</div>${queryDetails(data)}`;
  }
  return heading("Coding audit", "What detail does the code need?", "The disease link reaches a code family. The official list shows what would distinguish its reportable entries.", controls)
    + `<div class="record-banner"><div><span>MONDO disease</span><strong>${esc(first.disease)}</strong></div>
    <div><span>Referenced code</span><strong>${esc(first.parent)}</strong></div><span class="state warning">Documentation needed</span></div>
    <div class="code-grid">${data.rows.map((row) => `<article class="source-card"><p class="eyebrow">ICD-10-CM · ${esc(row.release)}</p>
      <h3>${esc(row.child)}</h3><p>${esc(row.child_label)}</p><p class="minor">CDC source row ${number(row.source_line)}</p></article>`).join("")}</div>
    <div class="explanation"><strong>The missing detail is acute exacerbation status.</strong>
    <p>Orphadata publishes ${id(first.orpha_code)} in ICD-10 for ORPHA:589. In U.S. ICD-10-CM ${esc(first.release)}, ${id(first.parent)} is a parent entry. This example leaves the child choice open.</p>
    ${source(first.source_url, "Inspect the official CDC release")}</div>${queryDetails(data)}`;
}

function guidancePanel(data) {
  const first = data.rows[0];
  if (!first) return "<p>No guideline scope was returned from the graph.</p>";
  const unknown = data.rows.filter((row) => row.status === "unknown").length;
  const outside = data.rows.filter((row) => row.status === "outside").length;
  const mode = outside ? "outside" : unknown ? "unknown" : "confirmed";
  const status = outside ? "Outside these scope checks" : unknown ? "More context needed" : "Matches these scope checks";
  return heading("Guideline scope", "Does the example fit the scope?", "Change the fictional chart details and watch the graph resolve what is missing.")
    + `<div class="guidance-layout"><div class="criteria">
    ${data.rows.map((row) => `<label class="criterion"><div><strong>${esc(row.label)}</strong><small>${esc(row.detail)}</small></div>
      <select data-criterion="${esc(row.id)}" aria-label="${esc(row.label)}">
      ${[["unknown", "Unknown"], ["yes", "Yes"], ["no", "No"]].map(([value, label]) =>
        `<option value="${value}" ${(answers.get(row.id) || "unknown") === value ? "selected" : ""}>${label}</option>`).join("")}</select></label>`).join("")}
    </div><aside class="side-panel"><span class="state ${mode}">${status}</span>
    <h3>${esc(first.title)}</h3><p>${esc(first.publisher)} · ${esc(first.published)}</p>
    <p>${mode === "outside" ? `${outside} ${outside === 1 ? "criterion differs" : "criteria differ"} from the stated population.` : unknown ? `${unknown} of ${data.rows.length} criteria are still unknown.` : "All four population attributes in this teaching example match the source."}</p>
    ${source(first.url, "Open the WHO publication")}</aside></div>
    <p class="scope-note">The walkthrough checks four population attributes. It stops at guideline scope and leaves treatment decisions to the clinical workflow.</p>
    ${queryDetails(data)}`;
}

function render(data, focusId) {
  current = data;
  const active = screen;
  workspace.innerHTML = active === "evidence" ? evidencePanel(data)
    : active === "coding" ? codingPanel(data)
    : guidancePanel(data);
  workspace.setAttribute("aria-busy", "false");
  if (focusId) [...workspace.querySelectorAll("button, select")].find((el) =>
    (el.id || el.dataset.criterion || el.dataset.view || el.dataset.node) === focusId)?.focus({ preventScroll: true });
}

async function load(focusId) {
  const token = ++requestCounter;
  workspace.setAttribute("aria-busy", "true");
  for (const button of nav) {
    if (button.dataset.screen === screen) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  }
  document.body.dataset.screen = screen;
  document.title = "MedGraph · " + nav.find(button => button.dataset.screen === screen)?.textContent;
  document.body.classList.toggle("desk-active", modern.has(screen));
  if (screen === "case") {
    workspace.replaceChildren(caseDesk);
    workspace.setAttribute("aria-busy", "false");
    return;
  }
  if (screen === "practice") {
    workspace.replaceChildren(practice.page);
    workspace.setAttribute("aria-busy", "false");
    practice.load();
    return;
  }
  if (screen === "interview") {
    const seed = new URLSearchParams(location.search).get("start") || "any";
    if (seed !== starting || !interviewPage) {
      starting = seed;
      interviewPage = createInterviewPage(seed, value => { starting = value; });
    }
    workspace.replaceChildren(interviewPage);
    workspace.setAttribute("aria-busy", "false");
    return;
  }
  if (screen === "explorer" || screen === "medicine") {
    workspace.replaceChildren(createAtlas(screen));
    workspace.setAttribute("aria-busy", "false");
    return;
  }
  if (screen === "archive") {
    workspace.replaceChildren(createLabelLibrary().page);
    workspace.setAttribute("aria-busy", "false");
    return;
  }
  if (screen === "benchmark" || screen === "coverage") {
    const page = document.createElement("div");
    workspace.replaceChildren(page);
    page.innerHTML = '<p class="loading">Reading the graph…</p>';
    try { await (screen === "coverage" ? graphPage(page) : renderBenchmark(page)); }
    catch (error) { page.innerHTML = `<p>${esc(error.message)}</p><button id="retry">Try again</button>`; }
    if (token === requestCounter) workspace.setAttribute("aria-busy", "false");
    return;
  }
  const url = screen === "evidence" ? `/api/evidence?connected=${connected ? 1 : 0}`
    : screen === "coding" ? `/api/coding?view=${view}`
    : `/api/guidance?${new URLSearchParams([...answers].filter(([, value]) => value !== "unknown").map(([key, value]) => [value, key]))}`;
  if (!focusId) workspace.innerHTML = '<p class="loading">Reading the local Relate graph…</p>';
  try {
    const response = await fetch(url);
    const data = await response.json();
    if (token !== requestCounter) return;
    if (!response.ok) throw new Error(data.error);
    render(data, focusId);
    announcement.textContent = `Relate returned ${data.rows.length} rows.`;
  } catch (error) {
    if (token !== requestCounter) return;
    workspace.setAttribute("aria-busy", "false");
    workspace.innerHTML = `<div class="empty"><strong>Could not open this example</strong><p>${esc(error.message)}</p><button id="retry">Try again</button></div>`;
  }
}

for (const button of nav) button.addEventListener("click", () => {
  screen = button.dataset.screen;
  const address = screen === "interview" && starting && starting !== "any"
    ? "/?view=interview&start=" + encodeURIComponent(starting) : `/?view=${screen}`;
  if (location.pathname + location.search !== address) history.pushState(null, "", address);
  document.querySelector(".desk-tools").removeAttribute("open");
  window.scrollTo(0, 0);
  load();
});
document.addEventListener("click", event => {
  if (!event.target.closest(".desk-tools")) document.querySelector(".desk-tools").removeAttribute("open");
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") document.querySelector(".desk-tools").removeAttribute("open");
});
window.addEventListener("popstate", () => {
  if (history.state?.interview) interviewPage = null;
  screen = requestedScreen();
  load();
});

workspace.addEventListener("click", (event) => {
  const link = event.target.closest("a[href^='/?']");
  if (link && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
    const url = new URL(link.href);
    const view = url.searchParams.get("view");
    if (existing.has(view) && !event.defaultPrevented) {
      event.preventDefault();
      const state = {};
      if (view === "interview" && link.hasAttribute("data-findings")) {
        interviewPage = null;
        state.interview = {initial:url.searchParams.get("start"), replies:[], findings:JSON.parse(link.dataset.findings)};
      }
      history.pushState(state, "", url);
      screen = requestedScreen();
      load();
      window.scrollTo(0, 0);
      return;
    }
  }
  const button = event.target.closest("button");
  if (!button) return;
  if (button.id === "connection") {
    connected = !connected;
    activeNode = "records";
    load("connection");
  } else if (button.dataset.node) {
    activeNode = button.dataset.node;
    render(current, button.dataset.node);
  } else if (button.dataset.view) {
    view = button.dataset.view;
    load(view);
  } else if (button.id === "retry") {
    load();
  }
});

workspace.addEventListener("change", (event) => {
  const { criterion } = event.target.dataset;
  if (!criterion) return;
  answers.set(criterion, event.target.value);
  load(criterion);
});

load();
