import {esc, number} from "./ui.js";
import {queryView} from "./query-view.js";

const endpoint="/api/diagnostic-study";
const modelName=m=>m.endsWith("-20b")?"GPT-OSS 20B":"GPT-OSS 120B";
const value=v=>({yes:"Yes",no:"No",unknown:"Not sure"})[v];
const classify=c=>c.fixed.at(-1).rank[0]===c.target ?
    (c.adaptive.at(-1).rank[0]===c.target?"both":"lost") :
    (c.adaptive.at(-1).rank[0]===c.target?"gained":"neither");
// Start where the two interviews give different answers, if they ever do.
function firstDifference(c) {
  const i=c.adaptive.findIndex((q,i)=>q.rank[0]!==c.fixed[i].rank[0]);
  return i<0?3:i;
}

export async function diagnostic(container) {
  const res=await fetch(endpoint);
  if(!res.ok)throw Error("Study unavailable");
  const d=await res.json();
  const {cases,labels,protocol}=d;
  const names=new Map(labels.map(l=>[l.id,l.name]));
  const name=id=>esc(names.get(id) || id);
  const initial=new URLSearchParams(location.search);
  const selected=id=>cases.find(c=>c.id===id);
  let chosen=selected(initial.get("case")) || selected("DX052") || cases[0];
  const step=Number(initial.get("step"));
  let index=[1,2,3,4].includes(step)?step-1:firstDifference(chosen);
  const count=kind=>cases.filter(c=>classify(c)===kind).length;
  const matches=key=>cases.filter(c=>c[key].at(-1).rank[0]===c.target).length;
  const score=(label,key)=>`<div class="dx-total"><span>${label}</span><progress aria-label="${label}" max="${cases.length}" value="${matches(key)}"></progress><b>${matches(key)} / ${cases.length}</b></div>`;
  container.classList.add("dx");
  container.innerHTML=`<header class="bm-heading"><div>
    <h1>Does the next question matter?</h1>
    <p>Two interviews start with the same fictional case. One follows a list. The other uses each reply to choose what to ask next.</p></div></header>
    <section class="dx-lab" aria-label="Compare two interviews">
      <div class="dx-case">
        <div><small data-demographics></small><h2 data-note></h2></div>
        <div class="dx-actions"><select aria-label="Select a fictional case" data-case>${cases.map((c,i)=>`<option value="${esc(c.id)}">Case ${i+1} · ${esc(c.observed[0].text)}</option>`).join("")}</select>
        <button data-counter></button></div>
      </div>
      <div class="dx-stage" role="group" aria-label="Interview step">
        <button data-prev aria-label="Previous question">←</button>
        ${[1,2,3,4].map(n=>`<button data-step="${n}" aria-label="Question ${n}">${n}</button>`).join("")}
        <button data-next aria-label="Next question">→</button>
      </div>
      <div data-compare aria-live="polite"></div>
      <div class="dx-live"><button data-replay>Change an answer in Relate <span>↗</span></button>
      <span data-note-state>Recorded replies</span></div>
      <div data-verified role="status"></div>
    </section>
    <section class="dx-results" id="dx-results">
      <div><h2>After four questions</h2>
        <p>How often did MedGraph rank the case’s recorded condition first?</p>
        ${score("Preset list","fixed")}${score("Using replies","adaptive")}
      </div>
      <div class="dx-breakdown"><p>Choosing questions from replies helped in <b>${count("gained")} cases</b> and hurt in <b>${count("lost")}</b>. In the other ${count("both")+count("neither")}, both approaches matched or both missed.</p>
        <p>These simulations measure question choice. Real patient outcomes are unknown.</p>
        <a href="/?view=interview">Try an interview →</a></div>
    </section>
    <div class="dx-foot">
      <details><summary>How Relate supports the interview</summary>
        <p>Relate connects symptoms to conditions and the number of simulated cases with each symptom. MedGraph uses those counts to update its ranking. It chooses a question that can help separate the remaining possibilities.</p>
        <p>Both interviews use the same graph and ranking rule. The preset list chooses its questions using only the opening clues. The other list updates after every reply. This comparison isolates the question policy. It cannot establish a speed or accuracy advantage over another database.</p>
        <p>These ${cases.length} DDXPlus examples span ${new Set(cases.map(c=>c.target)).size} conditions. Their full symptom patterns were excluded from training. An unlisted symptom counts as “No” in the simulation. The examples shown first were selected after scoring.</p>
        <a href="https://doi.org/10.6084/m9.figshare.22687585" rel="noreferrer" target="_blank">DDXPlus source ↗</a>
      </details>
      <details class="dx-trials"><summary>Check the AI results for this case</summary><div data-trials></div>
        <a href="/api/diagnostic-study" download="diagnostic-evaluation.json">Download all ${number(d.rows.length)} trials ↓</a>
      </details>
    </div>`;
  const get=s=>container.querySelector(s);
  const proof=get("[data-verified]"),replay=get("[data-replay]");
  let live=null,request=null;
  function panel(key){
    const q=chosen[key][index],current=q.rank[0],hit=current===chosen.target;
    const before=index?chosen[key][index-1].rank[0]:chosen.initial[0];
    return `<article class="dx-side dx-${key}">
      <div class="dx-kicker">${key==="fixed"?"Preset list":"Using replies"}</div>
      <div class="dx-q"><h3>${esc(q.text)}</h3><strong>${value(q.value)}</strong></div>
      <div class="dx-lead"><small>${before===current?"Still first":"Now first"}</small>
        <b>${name(current)}</b><span class="${hit?"dx-hit":""}">${hit?"✓ Matches the case":"Different from the case"}</span></div>
    </article>`;
  }
  function update(){
    const c=chosen;
    get("[data-case]").value=c.id;
    const parts=c.note.match(/^(\d+)-year-old patient with recorded sex (female|male)\. Reports (.+)$/);
    get("[data-demographics]").textContent=parts?`Fictional case · Age ${parts[1]} · ${parts[2]}`:"Fictional case";
    get("[data-note]").textContent=parts?parts[3][0].toUpperCase()+parts[3].slice(1):c.note;
    get("[data-counter]").textContent=classify(c)==="lost"?"Show a success →":"Show a miss →";
    get("[data-prev]").disabled=index===0;
    get("[data-next]").disabled=index===3;
    for(const b of container.querySelectorAll("[data-step]")) b.setAttribute("aria-pressed",String(Number(b.dataset.step)===index+1));
    const first=c.fixed[0];
    const shared=index>0?`<div class="dx-first">First reply · ${esc(first.text)} <b>${value(first.value)}</b></div>`:"";
    get("[data-compare]").innerHTML=`${shared}<div class="dx-fork">
        <svg aria-hidden="true" viewBox="0 0 100 10" preserveAspectRatio="none"><path d="M50 0 V1 Q50 4 47 4 H28 Q25 4 25 8 V10 M50 1 Q50 4 53 4 H72 Q75 4 75 8 V10"/></svg>
        ${panel("fixed")}${panel("adaptive")}</div>
      <div class="dx-target">Recorded condition <strong>${name(c.target)}</strong></div>`;
    get("[data-trials]").innerHTML=`<p>Both models saw the opening note and the replies shown in each interview. An invalid response counts as a miss. Here are their first choices after all four questions.</p>
      ${protocol.models.map(m=>`<div class="dx-model"><b>${modelName(m)}</b>${["fixed","adaptive"].map(arm=>{
        const r=d.rows.find(r=>r.id===c.id && r.arm===arm && r.model===m);
        return `<span>${arm==="fixed"?"Preset list":"Using replies"} <strong>${r?.rank?.length?name(r.rank[0]):"Invalid response"}</strong></span>`;
      }).join("")}</div>`).join("")}
      <p>${esc(c.id)} · ${esc(d.runId)} · ${number(d.rows.filter(r=>r.error).length)} errors across all trials. Costs and scores are in the download.</p>`;
    const url=new URL(location.href);
    url.searchParams.set("case",c.id);
    url.searchParams.set("step",String(index+1));
    url.searchParams.delete("order");
    history.replaceState(history.state,"",url);
    if(live) showLive();
  }
  function switchCase(next,step){
    request?.abort();live=null;proof.replaceChildren();
    replay.disabled=false;replay.textContent="Change an answer in Relate ↗";
    get("[data-note-state]").textContent="Recorded replies";
    chosen=next;index=step??firstDifference(next);
    update();
  }
  get("[data-case]").onchange=e=>switchCase(selected(e.target.value));
  get("[data-counter]").onclick=()=>classify(chosen)==="lost"?
    switchCase(selected("DX052")||cases.find(c=>classify(c)==="gained")):
    switchCase(selected("DX066")||cases.find(c=>classify(c)==="lost"),3);
  get("[data-prev]").onclick=()=>{if(index>0){index--;update();}};
  get("[data-next]").onclick=()=>{if(index<3){index++;update();}};
  for(const button of container.querySelectorAll("[data-step]"))button.onclick=()=>{index=Number(button.dataset.step)-1;update();};


  function showLive(){
    const q=chosen.adaptive[index],result=live.adaptive.steps[index];
    replay.textContent="Close live check ↑";
    get("[data-note-state]").textContent="Both paths verified in Relate";
    proof.innerHTML=`<section class="dx-try">
      <div class="dx-kicker">Try a different reply · Question ${index+1}</div>
      <h3>${esc(q.text)}</h3>
      <div class="dx-replies" role="group" aria-label="Try a reply">${["yes","no","unknown"].map(v=>`<button data-reply="${v}">${value(v)}</button>`).join("")}</div>
      <div class="dx-outcome"></div>
      <details><summary>Why this question?</summary>
        <p>MedGraph looks for a symptom that helps separate the leading conditions. Relate returned these counts from simulated training cases.</p>
        ${result.counts.map(r=>`<div class="dx-model"><b>${name(r.id)}</b><span>${number(r.yes)} of ${number(r.total)} answered yes</span></div>`).join("")}
        <p>These counts describe the simulation. They cannot tell you a patient’s risk.</p>
        <div data-dx-query></div>
      </details></section>`;
    const pick=v=>{
      const alt=result.variants[v];
      proof.querySelectorAll("[data-reply]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.reply===v)));
      get(".dx-outcome").innerHTML=`<small>${v===q.value?"Recorded reply":"What if? · Saved scores stay the same"}</small>
        <div>First match <strong>${name(alt.leader)}</strong></div>
        ${alt.next?`<div>${index===3?"If the interview continued":"Next question"} <strong>${esc(alt.next.text)}</strong></div>`:""}`;
    };
    for(const b of proof.querySelectorAll("[data-reply]"))b.onclick=()=>pick(b.dataset.reply);
    pick(q.value);
    queryView(get("[data-dx-query]"),live.reads);
  }
  replay.onclick=async()=>{
    if(live){
      live=null;proof.replaceChildren();replay.textContent="Change an answer in Relate ↗";
      get("[data-note-state]").textContent="Recorded replies";return;
    }
    const c=chosen,active=new AbortController();request=active;
    replay.disabled=true;get("[data-note-state]").textContent="Reading the graph…";
    try{
      const r=await fetch(endpoint+"/run?case="+encodeURIComponent(c.id)+"&order=both",{signal:active.signal});
      if(!r.ok)throw Error();
      const data=await r.json();
      if(request!==active||!container.isConnected)return;
      if(!data.matches || !data.adaptive?.steps[index]?.variants){
        get("[data-note-state]").textContent="The live graph didn’t reproduce this case. Showing the saved replies.";return;
      }
      live=data;showLive();
      proof.scrollIntoView({block:"nearest"});
    }catch{
      if(!active.signal.aborted){live=null;get("[data-note-state]").textContent="Live check unavailable. Try again.";}
    }finally{if(request===active)replay.disabled=false;}
  };
  update();
  if(location.hash==="#dx-results")get("#dx-results").scrollIntoView();
}
