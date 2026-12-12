import { esc, number, source } from "./ui.js";
import { queryView } from "./query-view.js";

// Keep old deep links reproducible. The entry point opens the case study.
const api = () => /^[MPH]\d{2}$/.test(new URLSearchParams(location.search).get("case")||"") ? "/api/tools-study" : "/api/clinical-study";
const labels = {
  relate: { name: "Relate", detail: "Graph traversal" },
  sqlite: { name: "SQLite", detail: "Indexed joins" },
  vector: { name: "Vector", detail: "MiniLM cosine" },
  none: { name: "No tool", detail: "Question only" },
};
const statuses = { yes: "Yes", no: "No", unknown: "Unknown", conflict: "Conflict" };
const label = (id) => labels[id]?.name ?? id;
const answerText = (value) => statuses[value] ?? "No answer";
const modelName = (value) => value.split("/").at(-1);
const have = (n) => typeof n === "number" && Number.isFinite(n);
const count = (n) => have(n) ? number(n) : "—";
const time = (ms) => !have(ms) ? "—" : ms >= 1000
  ? `${(ms / 1000).toLocaleString("en-US", { maximumFractionDigits: 2 })} s`
  : `${ms.toLocaleString("en-US", { maximumFractionDigits: 1 })} ms`;
const dollars = (amount, digits = 5) => have(amount) ? `$${amount.toFixed(digits)}` : "—";

function quality(row) {
  if (!row) return ["Unavailable", "muted"];
  if (row.error) return ["Run error", "warn"];
  if (row.verified && row.answer === "unknown") return ["Correct abstention", "quiet"];
  if (row.verified) return ["Answer and citations match", "good"];
  if (row.correct) return [row.backend === "none" ? "Answer matches" : "Answer matches · citation check failed", "quiet"];
  return ["Answer differs", "warn"];
}

function tag(row) {
  const [caption, tone] = quality(row);
  return `<span class="mt-tag mt-${tone}">${caption}</span>`;
}

// Explain the recorded grades. The saved score and evidence key never change.
function citationGap(row, question) {
  if (!question.evidence.length) return "abstention";
  const includes = id => row.hits.includes(id) && row.citations.includes(id);
  return question.evidence.some(group => group.every(includes)) ? "extra" : "incomplete";
}

function summary(report, model, backend) {
  const rows = report.rows.filter(row => row.model===model && row.backend===backend);
  const questions = new Map(report.questions.map(q => [q.id,q]));
  const correct = rows.filter(r => r.correct);
  const passed = correct.filter(r => r.verified).length;
  const gaps = {extra:0,incomplete:0,abstention:0};
  for (const row of correct) {
    if (!row.verified) gaps[citationGap(row,questions.get(row.id))]++;
  }
  return `<div class="mt-breakdown">
    <h2>${esc(modelName(model))} · ${esc(label(backend))}</h2>
    <p><b>${correct.length} of ${rows.length}</b> answers matched the reference answer.${backend==="none" ?
      " This run had no search tool, so its citations could not be checked." :
      ` Of those, <b>${passed}</b> also passed the study’s citation rules.`}</p>
    ${backend==="none" ? "" : `<ul>
      ${gaps.extra ? `<li><b>${gaps.extra}</b> included all required evidence plus at least one citation outside the accepted list.</li>` : ""}
      ${gaps.incomplete ? `<li><b>${gaps.incomplete}</b> lacked a complete set of the required passages.</li>` : ""}
      ${gaps.abstention ? `<li><b>${gaps.abstention}</b> answered Unknown but failed the search or citation rule.</li>` : ""}
    </ul>
    <p>The study checks exact passage IDs. Other passages can be relevant. When the key has no evidence, the model must search, answer Unknown and cite nothing.</p>`}
  </div>`;
}

function passage(docId, docs, note = "") {
  const doc = docs[docId];
  if (!doc) return `<li class="mt-passage"><strong>${esc(docId)}</strong>
    <p>${esc(note || "Passage ID unavailable in the corpus")}</p></li>`;
  const entry = doc.record?.match(/ORPHA:\d+/)?.[0];
  const heading = entry ? [doc.text.match(/“([^”]+)”/)?.[1] || doc.section,entry].join(" · ")
    : [doc.subject, doc.section].filter(Boolean).join(" · ");
  return `<li class="mt-passage"><details>
    <summary><span><strong>${esc(heading || docId)}</strong>
    ${note ? `<small class="mt-passage-note">${esc(note)}</small>` : ""}</span></summary>
    <p>${esc(doc.text)}</p>
    <div class="mt-passage-source"><code>${esc(docId)}</code> · ${source(doc.url, doc.locator || doc.record || "Open source") || esc(doc.locator || doc.record)}</div>
  </details></li>`;
}

function expectedEvidence(question, docs) {
  if (!question.evidence?.length) return "";
  return `<details class="mt-expected-docs"><summary>Accepted evidence</summary>
    ${question.evidence.length > 1 ? "<p>Each group below is one accepted set of citations.</p>" : ""}
    ${question.evidence.map((set) => `<ul class="mt-passage-list">${set.map((id) => passage(id, docs)).join("")}</ul>`).join("")}
  </details>`;
}

function citations(row, question, docs) {
  if (!row.citations?.length) {
    if (row.answer === "unknown") return `<p class="mt-empty-evidence">The model answered unknown and cited no passages.</p>`;
    return `<p class="mt-empty-evidence">No passages cited.</p>`;
  }
  const accepted = new Set(question.evidence.flat());
  const hits = new Set(row.hits);
  return `<ul class="mt-passage-list">${row.citations.map((id) => {
    const note = !hits.has(id) ? "Missing from the search results"
      : accepted.has(id) ? "Included in the reference key" : "Outside the reference key";
    return passage(id, docs, note);
  }).join("")}</ul>`;
}

function explain(row, question, docs) {
  if (row.error) return "The model failed to return a usable answer.";
  if (!row.correct && question.answer==="unknown" && !question.evidence.length) {
    return `The study expected Unknown because its key lists no matching evidence. ${row.answer==="no" ?
      "A missing entry alone doesn’t establish a negative." : "The answer goes beyond the available evidence."}`;
  }
  if (!row.correct) return `The model answered ${answerText(row.answer)}. The reference answer was ${answerText(question.answer)}.`;
  if (row.backend === "none") return "This run only received the question. It had no sources to check.";
  if (row.verified) return question.evidence.length ? "The cited passages meet the study’s evidence requirements."
    : "The model searched, found no support and left the question open.";
  if (!question.evidence.length) return "The study required a search followed by Unknown with no citations.";
  if (citationGap(row,question)==="extra") {
    return "The answer and required passages match. An extra citation fell outside the accepted list, so the strict check failed. That passage may still be relevant.";
  }
  const missing = question.evidence[0]?.filter(id=>question.evidence.every(set=>set.includes(id)) && !row.citations.includes(id)) || [];
  if (missing.length===1 && docs[missing[0]]?.section) {
    const expected=docs[missing[0]];
    const other=row.citations.map(id=>docs[id]).find(doc=>doc?.record && doc.record===expected.record && doc.section!==expected.section && !question.evidence.flat().includes(doc.id));
    if (other) return `The model cited “${other.section}” from the same product. The study required a specific “${expected.section}” passage. Compare both before judging the answer.`;
    return `The answer matches. The study required a particular “${expected.section}” passage that the model did not cite.`;
  }
  return "The answer matches, but the model didn’t cite a complete set of the required passages. Open Accepted evidence to compare.";
}

function questionResult(row, question, docs) {
  if (!row) return '<p class="mt-message">No result was recorded for this system and question.</p>';
  const cited = new Set(row.citations);
  const other = row.hits.filter((id) => !cited.has(id));
  const searches = row.searches?.length ? row.searches : row.args ? [{args: row.args, hits: row.hits}] : [];
  return `<div class="mt-answer-heading">
      <h4>${esc(label(row.backend))} <span>·</span> ${answerText(row.answer)}</h4>${tag(row)}
    </div>
    <p class="mt-reason">${esc(explain(row,question,docs))}</p>
    <section class="mt-answer-evidence" aria-label="Cited source passages">
      ${row.citations.length ? "<h5>Read the cited passages</h5>" : ""}
      ${citations(row, question, docs)}
    </section>
    ${other.length ? `<details class="mt-trace"><summary>Other retrieved passages <small>${other.length}</small></summary>
      <ul class="mt-passage-list">${other.map((id) => passage(id, docs)).join("")}</ul></details>` : ""}
    <details class="mt-trace"><summary>Prompt, searches and run details</summary>
      ${row.error ? `<p class="mt-answer-error">${esc(row.error)}</p>` : ""}
      <p class="mt-trace-label">User prompt</p>
      <blockquote>${esc(question.question)}</blockquote>
      ${searches.length ? searches.map((search, index) => `<div class="mt-search-trace">
        <p class="mt-trace-label">Search ${index + 1} · <code>search_evidence</code></p>
        <pre>${esc(JSON.stringify(search.args, null, 2))}</pre>
        <p>${count(search.hits?.length)} returned · ${time(search.ms)} · ${count(search.statements)} statements</p>
        ${search.hits?.length ? `<p><code>${search.hits.map(esc).join(", ")}</code></p>` : ""}
      </div>`).join("") : "<p>No searches recorded.</p>"}
      <dl class="mt-detail-metrics">
        <div><dt>End-to-end time</dt><dd>${time(row.ms)}</dd></div>
        <div><dt>Retrieval time</dt><dd>${row.backend === "none" ? "—" : time(row.dbMs)}</dd></div>
        <div><dt>Search calls / model turns</dt><dd>${count(row.calls)} / ${count(row.turns)}</dd></div>
        <div><dt>Retrieval statements</dt><dd>${count(row.statements)}</dd></div>
        <div><dt>Input / output tokens</dt><dd>${count(row.input)} / ${count(row.output)}</dd></div>
        <div><dt>Cost</dt><dd>${dollars(row.usd)}</dd></div>
      </dl>
    </details>`;
}

function liveCheck(panel,report,row) {
  if(document.body.dataset.edition==="starter" || !row) return;
  const ids=row.citations.filter(id=>report.labelLinks?.[id] && row.hits.includes(id));
  if(!ids.length) return;
  const check=document.createElement("div");
  check.className="mt-check";
  check.innerHTML=`<button type="button">Check ${ids.length===1?"the citation":ids.length+" citations"} against the label →</button>
    <div role="status"></div>`;
  panel.querySelector(".mt-reason").after(check);
  const button=check.querySelector("button"), status=check.querySelector("[role=status]");
  button.onclick=async()=>{
    button.disabled=true;
    status.textContent="Comparing the cited text with the research graph…";
    try {
      const reads=await Promise.all(ids.map(async id=>{
        const {ingredient,product,version,field,index,start,end,archive,position}=report.labelLinks[id];
        const params=new URLSearchParams({ingredient,product,version,field});
        const response=await fetch("/api/verify-label?"+params);
        if(!response.ok)throw Error();
        const result=await response.json();
        const saved=report.docs[id], original=result.rows[0];
        const match=result.rows.length===1 && original.product===product && original.version===version
          && original.archive===archive && Number(original.position)===position &&
          original.field===field && typeof original.contents[index]==="string"
          && Array.from(original.contents[index]).slice(start,end).join("")===saved.text;
        const href="/?"+new URLSearchParams({view:"medicine",term:ingredient,product,section:"label",field});
        return {link:match?`<a href="${esc(href)}">${esc(saved.record)} · v${esc(version)} ↗</a>`:esc(saved.record),
          match,query:{...result,rows:result.rows.length,label:saved.record}};
      }));
      status.innerHTML=reads.map(x=>`<p><b>${x.match?"Exact match":"Unconfirmed"}</b> · ${x.link}</p>`).join("")+
        "<small>Relate checked the product, version and exact text. A matching passage can still be misinterpreted.</small><details><summary>See the live query</summary><div data-live-query></div></details>";
      queryView(status.querySelector("[data-live-query]"),reads.map(x=>x.query));
      button.hidden=true;
    } catch {
      status.textContent="Couldn’t replay the citation. Check the original source below.";
      button.disabled=false;
    }
  };
}

function runNotes(report) {
  const promptTool = report.system ?? report.prompts?.tool;
  const promptOnly = report.noTools ?? report.prompts?.none;
  const prompts = typeof promptTool === "string" && typeof promptOnly === "string"
    ? `<details class="mt-trace"><summary>System instructions</summary>
        <p class="mt-trace-label">Tool-enabled</p><pre>${esc(promptTool)}</pre>
        <p class="mt-trace-label">Question only</p><pre>${esc(promptOnly)}</pre>
        ${report.lastTurn ? `<p class="mt-trace-label">Final turn</p><pre>${esc(report.lastTurn)}</pre>` : ""}
      </details>` : "";
  return `<details class="mt-panel mt-method"><summary>Method and snapshot</summary>
    <p>Each model faced the same ${number(report.questions.length)} questions under each condition. Tool-enabled runs required a first search and allowed up to two additional searches before the model answered. The no-tool condition received the question alone.</p>
    <p>Relate and SQLite share name resolution and lexical ranking. The vector index ranks MiniLM embeddings by cosine similarity. Each search returns up to four passages. Search terms were generated independently in each run.</p>
    <p>The tool searches a study subset of ${number(report.corpusSize)} passages. Timing includes model calls. The research edition can also replay cited label passages in the full .rl file.</p>
    ${report.clinical?`<p>90 cases adapt earlier evidence questions. Ten combine two separate medication checks. Each backend used the same provider per model through OpenRouter, CoreWeave for 20B and DeepInfra for 120B. These checks evaluate archive retrieval. They do not assess clinical care.</p>`:""}
    <p>A citation is scored against the returned passages and the accepted evidence sets. Unknown is used for insufficient or missing evidence. Scores and timings describe this run.</p>
    <dl class="mt-detail-metrics">
      <div><dt>Recorded at</dt><dd>${esc(report.createdAt)}</dd></div>
      <div><dt>Run ID</dt><dd><code>${esc(report.runId)}</code></dd></div>
      <div><dt>Corpus SHA-256</dt><dd><code>${esc(report.corpusHash)}</code></dd></div>
      <div><dt>Questions SHA-256</dt><dd><code>${esc(report.questionHash)}</code></dd></div>
    </dl>${prompts}</details>`;
}

function render(container, report) {
  const { questions, models, backends, docs } = report;
  const cases = new Map();
  for (const row of report.rows) cases.set(JSON.stringify([row.id, row.model, row.backend]), row);
  const rowFor = (q, model, backend) => cases.get(JSON.stringify([q.id, model, backend]));
  const defaultQuestion = questions.find((q) => q.id === "CM41")
    ?? questions.find((q) => q.id === "M03")
    ?? questions.find((q) => q.id.startsWith("M") && /comparison/i.test(q.category))
    ?? questions.find((q) => q.id.startsWith("M")) ?? questions[0];
  const groups = [...new Set(questions.map((q) => q.category))].sort((a, b) => a.localeCompare(b));
  container.innerHTML = `<header class="bm-heading mt-heading">
      <div><h1>Recorded answers</h1>
        <p>Compare the model’s reply with the reference answer and the passages it cited.</p></div>
      <a href="/?view=benchmark&amp;study=paths">← Linked records</a>
    </header>
    <section class="mt-panel mt-inspector" id="mt-inspect" aria-label="Inspect an answer">
      <div class="mt-controls">
        <label class="mt-question-picker"><span data-mt-position>Question</span><select aria-label="Choose a question" data-mt-question aria-controls="mt-case"></select></label>
        <div class="mt-nav">
          <button type="button" data-step="-1" aria-label="Previous question">←</button>
          <button type="button" data-step="1" aria-label="Next question">→</button>
        </div>
        <label class="mt-picked-model"><span>Model</span><select data-mt-model>${models.map((model) => `<option value="${esc(model)}">${esc(modelName(model))}</option>`).join("")}</select></label>
        <details class="mt-filters"><summary>Filter questions</summary>
          <div>
            <label><span>Category</span><select data-mt-category><option value="">All categories</option>${groups.map((group) => `<option>${esc(group)}</option>`).join("")}</select></label>
            <label><span>Outcome</span><select data-mt-filter>
              <option value="all">Any outcome</option><option value="verified">Answer and citations match</option>
              <option value="abstention">Correct abstentions</option><option value="miss">Answer or citation mismatch</option>
            </select></label>
          </div>
        </details>
      </div>
      <div id="mt-case" class="mt-case"></div>
      <p class="mt-visually-hidden" role="status" data-mt-announcement></p>
    </section>
    <details class="mt-results">
      <summary>How this run was scored · ${number(report.rows.length)} trials</summary>
      <div data-mt-scores></div>
      ${report.rows.length < report.total ? `<p class="mt-partial">Run in progress. Scores reflect completed runs.</p>` : ""}
      <a class="mt-download" href="${api()}" download="medgraph-tools-study.json">Download run <span aria-hidden="true">↓</span></a>
    </details>
    ${runNotes(report)}`;

  const view = container.querySelector(".mt-case");
  const selector = container.querySelector("[data-mt-question]");
  const category = container.querySelector("[data-mt-category]");
  const outcome = container.querySelector("[data-mt-filter]");
  const scores = container.querySelector("[data-mt-scores]");
  const modelPicker = container.querySelector("[data-mt-model]");
  const announcement = container.querySelector("[data-mt-announcement]");
  const steps = [...container.querySelectorAll("[data-step]")];
  const initial = new URLSearchParams(location.search);
  let chosen = questions.find(q=>q.id===initial.get("case"))?.id || defaultQuestion.id;
  let model = models.find(m=>modelName(m)===initial.get("model")) || models.at(-1);
  let backend = backends.find(b=>b===initial.get("backend")) || backends[0];
  let visible = [];

  function drawCase() {
    const index = visible.findIndex((q) => q.id === chosen);
    const question = visible[index];
    steps[0].disabled = index <= 0;
    steps[1].disabled = index < 0 || index >= visible.length - 1;
    container.querySelector("[data-mt-position]").textContent=question ? `Question ${index+1} of ${visible.length}` : "No results";
    if (!question) {
      scores.innerHTML = summary(report, model, backend);
      view.innerHTML = '<p class="mt-message">No questions match these filters.</p>';
      announcement.textContent = "No questions match these filters.";
      return;
    }
    selector.value = chosen;
    const answers = backends.map(key=>rowFor(question, model, key)?.answer);
    const agree = answers[0] && answers.every(answer => answer === answers[0]);
    const pair = new URLSearchParams({view:"benchmark",study:"paths",pair:Number(question.id.slice(-2))-25,
      origin:report.clinical?"clinical":"archive", model:modelName(model), backend});
    view.innerHTML = `<div class="mt-question">
        <h3>${esc(question.question)}</h3>
        <div class="mt-question-meta"><span>Reference answer <strong>${answerText(question.answer)}</strong></span>
          ${agree ? `<span>All ${backends.length} runs answered “${answerText(answers[0])}”</span>` : ""}</div>
        ${question.category.endsWith("Same source record") ? `<div class="mt-constraint">
          <a href="/?${esc(pair)}">Check both signs in Relate →</a>
          <p>${question.answer==="unknown"?"The study uses Unknown for separate entries. The same-entry query checks whether the two lines share one ID.":"Follow the two positive annotations to their shared Orphanet record."}</p></div>`:""}
      </div>
      <div class="mt-case-grid">
        <div class="mt-system-results${agree?" mt-agree":""}" role="group" aria-label="Choose a search method">
          ${backends.map((key) => {
            const row = rowFor(question, model, key);
            return `<button type="button" class="mt-system" data-backend="${esc(key)}" aria-pressed="${key === backend}">
              <span class="mt-system-heading"><strong>${esc(label(key))}</strong>${agree?"":`<b>${answerText(row?.answer)}</b>`}</span>

            </button>`;
          }).join("")}
        </div>
        <div class="mt-evidence" data-mt-answer></div>
      </div>
      ${expectedEvidence(question, docs)}
      ${report.provenance?.[question.id]?.origin==="paired source audit"?`<details class="mt-context"><summary>What this case checks</summary><p>${esc(report.provenance[question.id].note)}</p></details>`:""}`;
    selectBackend(backend);
    announcement.textContent = `Question ${index + 1} of ${visible.length}. ${question.question}`;
  }

  function selectBackend(key) {
    backend = key;
    scores.innerHTML = summary(report, model, key);
    const question = visible.find((q) => q.id === chosen);
    const pairLink=view.querySelector(".mt-constraint a");
    if(pairLink) {
      const destination=new URL(pairLink.href);
      destination.searchParams.set("backend",key);
      pairLink.href=destination;
    }
    for (const button of view.querySelectorAll("[data-backend]")) {
      button.setAttribute("aria-pressed", button.dataset.backend === key);
    }
    const selected=rowFor(question,model,key), panel=view.querySelector("[data-mt-answer]");
    panel.innerHTML = questionResult(selected, question, docs);
    liveCheck(panel,report,selected);
    const url=new URL(location.href);
    if(url.searchParams.get("study")==="tools") {
      url.searchParams.set("case",question.id);
      url.searchParams.set("model",modelName(model));
      url.searchParams.set("backend",key);
      history.replaceState(history.state,"",url);
    }
  }

  function selectQuestions() {
    visible = questions.filter((q) => {
      if (category.value && q.category !== category.value) return false;
      const filter = outcome.value;
      if (filter === "all") return true;
      const results = backends.map((key) => rowFor(q, model, key)).filter(Boolean);
      if (filter === "verified") return results.some((row) => row.verified && row.answer !== "unknown");
      if (filter === "abstention") return results.some((row) => row.correct && row.answer === "unknown");
      return results.some((row) => row.error || (row.backend!=="none" && !row.verified));
    });
    if (!visible.some((q) => q.id === chosen)) chosen = visible[0]?.id;
    selector.innerHTML = visible.map((q,i) => `<option value="${esc(q.id)}" title="${esc(q.question)}">${i+1}. ${esc(q.category)}</option>`).join("");
    selector.disabled = !visible.length;
    drawCase();
  }

  function selectModel(nextModel) {
    model = nextModel;
    modelPicker.value = model;
    selectQuestions();
  }

  modelPicker.addEventListener("change", () => selectModel(modelPicker.value));
  category.addEventListener("change", selectQuestions);
  outcome.addEventListener("change", selectQuestions);
  selector.addEventListener("change", () => { chosen = selector.value; drawCase(); });
  for (const button of steps) button.addEventListener("click", () => {
    const next = visible[visible.findIndex((q) => q.id === chosen) + Number(button.dataset.step)];
    if (next) { chosen = next.id; drawCase(); }
  });
  view.addEventListener("click", (event) => {
    const button = event.target.closest("[data-backend]");
    if (button) selectBackend(button.dataset.backend);
  });
  selectModel(model);
  if(location.hash==="#mt-inspect") container.querySelector("#mt-inspect").scrollIntoView();
}

export async function renderTools(container) {
  container.classList.add("benchmark", "tools-study");
  container.innerHTML = '<p class="mt-message" role="status">Loading model tool study…</p>';
  try {
    const response = await fetch(api());
    if (!response.ok) throw new Error("Missing model tool study");
    const report = await response.json();
    if (!report.questions?.length || !report.models?.length || !report.backends?.length || !Array.isArray(report.rows)
      || !Array.isArray(report.scores) || !report.docs) throw new Error("Invalid model tool study");
    render(container, report);
  } catch {
    container.innerHTML = `<p class="mt-message" role="alert">The recorded model tool study is unavailable.</p>
      <button type="button" class="mt-retry">Try again</button>`;
    container.querySelector("button").addEventListener("click", () => renderTools(container));
  }
}
