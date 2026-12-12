import {queryView} from "./query-view.js";
import { esc, number, source } from "./ui.js";

const visit = id => "/?view=explorer&term=" + encodeURIComponent(id);
const pct = n => n >= .9995 ? "&gt;99.9%" : n < .0005 ? "&lt;0.1%" : (n * 100).toFixed(1) + "%";
const responseLabel = { yes:"Yes", no:"No", unknown:"Not sure" };
const pad = i => String(i).padStart(2,"0");
const clearIcon = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2 7a6 6 0 1 1 .7 4M2 2v5h5"/></svg>';
const pathIcon = '<svg aria-hidden="true" width="21" height="21" viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 10h4c4 0 3-6 7-6h3M8 10c4 0 3 7 7 7h3"/><circle cx="4" cy="10" r="2"/><circle cx="18" cy="4" r="2"/><circle cx="18" cy="17" r="2"/></svg>';

const supported = new Set(["HP:0002105","HP:0000651","HP:0002094","HP:0001945","HP:0003326","HP:0010307","HP:0012735"]);
export function interviewLink(rows) {
  const mapped = rows.filter(r => supported.has(r.id));
  const term = mapped.find(r => !r.value || r.value === "yes");
  if (!term) return "";
  const rest = mapped.filter(r=>r!==term).map(({id,value})=>({id,value}));
  const title = rest.length ? `Try the interview with ${mapped.length} linked findings` : `Start a new interview with ${term.label || term.name}`;
  return `<a class="jump-interview" data-findings="${esc(JSON.stringify(rest))}" href="/?view=interview&amp;start=${encodeURIComponent(term.id)}">${pathIcon} ${esc(title)} →</a>
    ${term.value ? `<p class="desk-question-note">Only these reviewed symptom links transfer · ${mapped.map(row=>esc(row.label)+" ("+responseLabel[row.value]+")").join(", ")}. The synthetic interview excludes other details and history.</p>` : ""}`;
}

function startingFindings(data) {
  const extra = data.findings ?? [];
  return `<details class="initial-clues"><summary>${extra.length ? "Starting evidence · "+extra.map(x=>esc(x.text)+" ("+responseLabel[x.value]+")").join(" · ") : "+ Add findings"}</summary>
    <form><p>Choose any other findings you know. A blank leaves the question open. Changing the starting evidence resets the follow-ups.</p>
      <div>${data.model.availableStarters.filter(s=>s.id!==data.initial?.id).map(s=>{
        const old=extra.find(f=>f.id===s.id);
        return `<label>${esc(s.text)}<select name="${s.id}"><option value="">—</option>${Object.entries(responseLabel).map(([id,label])=>
          `<option value="${id}" ${old?.value===id?"selected":""}>${label}</option>`).join("")}</select></label>`;
      }).join("")}</div>
      <button class="desk-action">Apply findings</button> <button type="button" class="desk-quiet" data-clear-findings>Clear additional findings</button>
    </form></details>`;
}

const hasEvidence = data => Boolean(data.initial || [...data.findings,...data.history].some(r=>r.value!=="unknown"));
const rate = n => n===0?"0%":n===1?"100%":pct(n);

function ranking(data) {
  const {ranked, last, supportedConditions, model, history} = data;
  const active = hasEvidence(data);
  const start = !history.length && data.findings.length>0;
  const skipped = last?.value==="unknown" && !start;
  const lead=ranked[0];
  const change=active && !skipped && lead.previousScore!==lead.score;
  const note = !last ? "No symptoms assumed. Each label starts at its share of the training cases."
    : skipped ? "Not sure skips a question. The weights stay the same."
    : start ? "Starting findings applied together." : esc(last.label || last.text)+" · "+responseLabel[last.value];
  return `<section class="ranks" aria-label="Condition weights">
    <header><h2>${active?"Leading matches":"Training mix"}</h2><span>${ranked.length} of ${model.conditions}</span></header>
    <p>${active?"Relative model weights":"Starting frequencies"} · Synthetic cases only</p>
    ${!supportedConditions ? '<p class="sparse">Every label lacks examples for at least one known reply. These rankings rely on smoothing.</p>'
      : ranked[0].unsupported ? '<p class="sparse">The leading label lacks examples for at least one reply. Smoothing keeps it in the list.</p>'
      : supportedConditions===1 ? '<p class="sparse">Only one label has examples for every known reply. This limits what the ranking can tell you.</p>' : ""}
    <ol>${ranked.map((row,i) => {
      const delta = row.previousRank - i - 1;
      return `<li><div class="rank-number">${pad(i+1)}</div>
        <div class="rank-row"><div><a href="${esc(visit(row.term || "DDX:" + row.id))}">${esc(row.name)} <span aria-hidden="true">↗</span></a>
          ${row.unsupported ? '<small>Limited data</small>' : last && delta ? `<small class="${delta>0?"up":"down"}" title="Previously #${row.previousRank}" aria-label="Previously number ${row.previousRank}">${delta>0?"↑":"↓"}${Math.abs(delta)}</small>` : ""}
          <b>${pct(row.score)}</b></div>
          <svg viewBox="0 0 100 2" preserveAspectRatio="none" aria-hidden="true">
            <rect width="100" height="2" fill="#e3ece7"/>
            <rect class="fill" width="${row.score*100}" height="2" fill="${i ? "#69ac97" : "#08745d"}"/>
            ${last && row.previousScore !== row.score ? `<path d="M${row.previousScore*100} 0v2" stroke="#244d45" stroke-width=".52"/>` : ""}
          </svg>
        </div></li>`;
    }).join("")}</ol>
    <div class="impact"><span class="micro">${skipped?"No change":history.length?"Latest answer":"Starting point"}</span>
      <p>${note}</p>
      ${change ? `<p>${esc(lead.name)} <strong>${pct(lead.previousScore)} → ${pct(lead.score)}</strong></p>` : ""}
    </div></section>`;
}

function why(next) {
  const n=next.candidateCount;
  const description = n===1 ? "This is the last eligible question in this group."
    : !next.local ? "No linked follow-ups remain. This question ranked first across the wider symptom list."
    : next.gain<.01 ? "Even the best remaining question is expected to change very little."
    : "A Yes or No here is expected to narrow the ranking most.";
  return `<section class="question-order" aria-label="Question order">
    <div><h3>${pathIcon} Why this question?</h3><span>${n} ${n===1?"candidate":"compared"}</span></div>
    <p>${description}</p>
    <ol>${next.contenders.map(c=>`<li title="${esc(c.text)}"><span>${esc(c.label)}</span>
      <svg viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="4" fill="#ffffff24"/><rect width="${100*c.gain/Math.max(next.gain,1e-12)}" height="4" fill="currentColor"/></svg>
      <span>${c.gain<.0001?"&lt;0.0001":c.gain.toFixed(next.gain<.01?5:3)} bits</span></li>`).join("")}</ol>
  </section>`;
}

function question(data) {
  const { history, limit, next } = data;
  const skipped=history.filter(r=>r.value==="unknown").length;
  const answered=history.length-skipped;
  const last=history.at(-1);
  const title = next ? next.text : !hasEvidence(data) ? "No findings confirmed." :
    data.supportedConditions && !data.ranked[0].unsupported ? "Review the closest matches." : "These answers have limited support.";
  return `<section class="prompt-card">
    <div class="prompt-top"><span class="micro">${next ? "Question " + pad(history.length+1) + " / " + pad(limit) : "Interview complete"}</span>
      <span class="steps" aria-hidden="true">${Array.from({length:limit},(_,i) => `<i class="${history[i]?.value==="unknown"?"skip":i<history.length ? "done" : i===history.length && next ? "now" : ""}"></i>`).join("")}</span>
    </div>
    <div class="prompt-middle">
      <h2 id="current-question" tabindex="-1">${esc(title)}</h2>
      ${next ? `<div class="answer-row" role="group" aria-labelledby="current-question">${Object.entries(responseLabel).map(([v,l],i) =>
        `<button data-reply="${v}" aria-label="${l}"><span aria-hidden="true">${["✓", "×", "?"][i]}</span> ${l}</button>`).join("")}</div>` :
        `<p>${answered} answered · ${skipped} skipped. ${!hasEvidence(data)?"Only the original training frequencies are shown.":"These model weights cannot establish a diagnosis."}</p>
        <button class="again" data-reset>${clearIcon} Start again</button>`}
    </div>
    <div class="footnote"><span>${last ? `${esc(last.label)} · <b>${responseLabel[last.value]}</b>` : "Not sure skips without changing weights."}</span>
      <button data-undo ${last ? "" : "disabled"}>${clearIcon} Undo</button></div>
    ${next ? why(next) : ""}
  </section>`;
}

function rationale({next, ranked, model, history}) {
  const last = history.at(-1);
  return `<section class="reasoning">
    ${history.length ? `<div class="explain">
      <div><h3>Answer history</h3><span>Choose a step to restart from there.</span></div>
      <div class="path-steps">${history.map((r,i) => `<button data-rewind="${i}" title="${esc(r.text)}"><span>${pad(i+1)} · ${esc(r.label)}</span> ${responseLabel[r.value]}</button>`).join("")}</div>
      ${last.value!=="unknown" ? `<button class="flip" data-flip>Change last answer to ${last.value === "yes" ? "No" : "Yes"} ↔</button>` : ""}
    </div>` : ""}
    ${next ? `<details class="preview"><summary>Preview possible answers</summary>
      <div>${["yes","no"].map(value=>`<p><b>${responseLabel[value]}</b> · ${esc(next[value])} would lead at ${pct(next.alternatives[value].score)}.</p>`).join("")}
        <p><b>Not sure</b> · Move on with the current weights.</p></div></details>` : ""}
    <details class="method">
      <summary>How Relate powers this interview</summary>
      ${next ? `<h3>${esc(next.label)}</h3>
        <p>${next.local ? "Among the five leaders, Relate links this question to <b>"+esc(next.linked.join(", "))+"</b> through supported symptom records." : "No eligible symptom linked to a supported leader remains. The search covers other eligible symptoms."}</p>` : ""}
      <p>For each eligible question, the model estimates how much a Yes or No would narrow the ranking across all ${model.conditions} labels, on average. The question with the highest expected information gain in bits comes first. A close score means the two questions are similarly useful.</p>
      <p>The graph contains ${number(model.cases)} synthetic training cases summarized as counts for ${model.questions} features. ${model.followups} direct symptom questions can be asked. History and grouped fields stay out of the follow-ups. Some questions need a related finding first.</p>
      ${next ? `<table><caption>How often this field appeared in the training cases for each label</caption><thead><tr><th>Label</th><th>Present</th><th>Total</th><th>Share</th></tr></thead><tbody>
        ${ranked.map(r => `<tr><td>${esc(r.name)}</td><td>${number(r.observedYes)}</td><td>${number(r.count)}</td><td>${rate(r.observedYes/r.count)}</td></tr>`).join("")}</tbody></table>
        <p>Original question · ${esc(next.id)} · ${esc(next.sourceText)}</p>` : ""}
      <p>Each known reply updates the weights using smoothed response rates. The model treats findings as independent, which can overstate related clues. These numbers cannot estimate an individual’s disease risk.</p>
      <p><a href="/?view=benchmark">See how follow-ups changed a fictional case →</a></p>
      <div data-interview-query></div>
      <p>${source(model.url,"DDXPlus source")} · <a href="/?view=coverage">Graph inventory</a></p>
    </details>
  </section>`;
}

export function createInterviewPage(seed, onStart) {
  const page = document.createElement("div");
  page.className = "interview";
  const state = window.history.state?.interview;
  // Saved replies refer to a particular question policy. Imported findings
  // can still be used when a previous version asked a different question.
  const policy = 2;
  let answers = state?.initial === seed && state.policy === policy ? state.replies : [];
  let extras = state?.initial === seed ? (state.findings ?? []) : [];
  let running = false;
  let data;
  const paint = () => {
    page.innerHTML = `<div class="studio-title"><div><h1>Symptom interview</h1><p>Answer for a fictional patient. Each reply shapes the next question.</p></div>
      <div class="starter"><label><span class="micro">Starting symptom</span>
      <select aria-label="Starting symptom"><option value="any" ${!data.initial?"selected":""}>None selected</option>${data.model.availableStarters.map(s => `<option value="${s.id}" ${s.id===data.initial?.id ? "selected":""}>${esc(s.text)}</option>`).join("")}</select></label>
      <button data-reset aria-label="Restart interview" title="Restart interview">${clearIcon}</button></div></div>
      ${startingFindings(data)}
      <div class="interview-grid">${question(data)}${ranking(data)}</div>${rationale(data)}
      <div class="study-links"><a href="/?view=benchmark">Compare two interviews →</a>${data.initial?.term ? `<a href="${esc(visit(data.initial.term))}">Explore ${esc(data.initial.text.toLowerCase())} in the graph →</a>` : ""}</div>`;
    queryView(page.querySelector("[data-interview-query]"),data.model.queries);
  };
  async function update(replies, initial = seed, focus = true, findings = extras) {
    if (running) return;
    running = true;
    const openMethod=page.querySelector(".method")?.open;
    const focused = document.activeElement;
    const activeButton=focused?.closest("[data-reply]");
    activeButton?.setAttribute("data-saving","");
    page.setAttribute("aria-busy","true");
    if (!data) page.innerHTML = '<p class="loading">Loading interview counts from Relate…</p>';
    try {
      const res = await fetch("/api/interview", {method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({initial:initial === "any" ? null : initial, replies, findings})});
      const next = await res.json();
      if (!res.ok) throw Error(next.error);
      seed = initial;
      answers = replies;
      extras = findings;
      data = next;
      paint();
      if(openMethod)page.querySelector(".method").open=true;
      if (page.isConnected) {
        onStart(initial);
        window.history.replaceState({interview:{ policy, initial, replies, findings }}, "", initial === "any" ? "/?view=interview" : "/?view=interview&start=" + encodeURIComponent(initial));
        if (focus) {
          page.querySelector(".prompt-card h2").focus({preventScroll:true});
          const card = page.querySelector(".prompt-card");
          if (card.getBoundingClientRect().top < -10) card.scrollIntoView({block:"start"});
        }
        document.querySelector("#announcement").textContent = `${data.next?.text || "Complete"} ${hasEvidence(data)?data.ranked[0].name+" now leads.":"Showing the training mix."}`;
      }
    } catch (error) {
      activeButton?.removeAttribute("data-saving");
      if(!data) page.innerHTML="";
      else page.querySelector(".starter select").value=data.initial?.id || "any";
      const alert=page.querySelector("[role=alert]") || document.createElement("p");
      alert.setAttribute("role","alert");
      alert.innerHTML=esc(error.message)+(data?"":' <button data-recover>Start over</button>');
      page.prepend(alert);
      alert.scrollIntoView({block:"nearest"});
    } finally { running = false; page.setAttribute("aria-busy","false"); }
  }
  // A stationary pointer from the previous step should not highlight the next reply.
  page.addEventListener("pointermove", e=>{
    if(e.pointerType==="mouse") e.target.closest("[data-reply]")?.classList.add("intent");
  });
  page.addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b || running) return;
    if (b.hasAttribute("data-recover")) update([], "any", true, []);
    else if (b.hasAttribute("data-clear-findings")) update([], seed, true, []);
    else if (b.dataset.reply) update([...answers,{id:data.next.id,value:b.dataset.reply}]);
    else if (b.hasAttribute("data-flip")) {
      const last = answers.at(-1);
      update([...answers.slice(0,-1),{id:last.id,value:last.value === "yes" ? "no" : "yes"}]);
    }
    else if (b.hasAttribute("data-undo")) update(answers.slice(0,-1));
    else if (b.hasAttribute("data-reset")) update([], "any", true, []);
    else if (b.dataset.rewind !== undefined) update(answers.slice(0,Number(b.dataset.rewind)));
  });
  page.addEventListener("change", e => { if (e.target.matches(".starter select")) update([], e.target.value, true, []); });
  page.addEventListener("submit", e=>{
    e.preventDefault();
    const findings = [...new FormData(e.target)].filter(([,v])=>v).map(([id,value])=>({id,value}));
    update([], seed, true, findings);
  });
  update(answers,seed,false);
  return page;
}
