import {queryStudio} from "./console.js";
import {esc, number, source} from "./ui.js";

const example = ["HP:0040319","HP:0003418"], fever="HP:0001945";
const statusName = {yes:"Listed", no:"Explicit no", missing:"Unrecorded", both:"Conflicting"};
const icon = {yes:"✓",no:"−",missing:"?",both:"±"};
const mark = key => `<span class="m-symbol m-${key}" aria-hidden="true">${icon[key]}</span>`;
const link = (id,name) => `<a href="/?view=explorer&amp;term=${encodeURIComponent(id)}">${esc(name)} →</a>`;
const word = (n,s) => `${number(n)} ${s}${n===1?"":"s"}`;
const title = r => r.sourceName || r.name;
const isExample = data => data.ids.join() === example.join() && data.inspect?.id===fever;

function sourceRows(r,terms) {
  return `<div class="m-detail">
    <div>${source(r.url,r.sourceId)} · ${link(r.id,"Explore condition")}</div>
    ${r.cells.map((c,i) => {
      const lines = (entries,no)=>entries.map(a=>`<p>${no?"NOT · ":""}HPOA line ${a.line} · ${esc(a.evidence)} · ${esc(a.reference)}${a.frequency?" · Frequency "+esc(a.frequency):""}</p>`).join("");
      return `<div><b>${link(c.id,terms[i].name)}</b> ${esc(c.id)}${lines(c.positive,false)}${lines(c.negative,true)}
        ${c.status==="missing"?"<p>No matching annotation on this record.</p>":""}</div>`;
    }).join("")}
    <div>Linked disease · ${esc(r.id)} · ${esc(r.name)}</div>
  </div>`;
}

function explanation({counts:c,inspect,total}) {
  if (!total) return "No linked Orphanet record lists all the required findings. Remove one to broaden the search.";
  if (!inspect) return "Choose another finding to compare the records.";
  if (c.both) return "Some records carry both a positive and a negative annotation. Inspect both statements before interpreting them.";
  if (c.missing && c.no) return `<b>${number(c.no)} explicit no</b> · ${number(c.missing)} left open by the source.`;
  if (c.missing) return `${word(c.missing,"record")} ${c.missing===1?"has":"have"} no entry for this finding. A blank leaves the question open.`;
  return "Every matched record has an explicit annotation for this finding.";
}

function anchor(cell,name) {
  if(!cell)return "";
  if(cell.status==="missing") return "No "+esc(name.toLowerCase())+" entry";
  if(cell.status==="both") return "Both qualifiers present";
  const neg=cell.status==="no";
  return "HPOA line "+(neg ? cell.negative : cell.positive)[0].line+(neg?" · NOT":"");
}

export function comparison(params) {
  const host = document.createElement("section");
  host.className="matrix";
  let data, filter="", offset=0, controller, timer, lastTotal, studio;
  const pageSize=5;
  let activeStep=params.get("query");
  let showQuery=["findings","records","release","comparisons"].includes(activeStep);
  activeStep=showQuery ? activeStep : "records";
  const modeBar=()=>`<header class="m-intro">
      <div class="micro"><span></span>Neo4j Relate <em>· ${isExample(data)?"Live example":"Live comparison"}</em></div>
      <div class="m-tools">${!isExample(data)?'<button data-reset>Reset<span> example</span> ↺</button>':""}
        <div role="group" aria-label="Comparison view">
          <button data-show-comparison aria-pressed="${!showQuery}"><svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="3" width="14" height="12" rx="2"/><path d="M7 3v12m0-8h9m-9 4h9"/></svg>Compare</button>
          <button data-console aria-pressed="${showQuery}"><svg width="17" height="17" viewBox="0 0 18 18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m5 5-4 4 4 4m8-8 4 4-4 4M11 2 7 16"/></svg>Cypher</button>
        </div>
      </div></header>`;
  function address(push=false) {
    const paths=host.nextElementSibling;
    if(paths?.classList.contains("all-paths")) paths.hidden=data.ids.join(",")!==params.get("compare");
    const url=new URLSearchParams({view:"explorer",compare:data.ids.join(",")});
    if(data.inspect) url.set("inspect",data.inspect.id);
    if(showQuery) url.set("query",activeStep);
    history[push?"pushState":"replaceState"]({}, "",isExample(data)&&!showQuery?"/":"/?"+url);
  }
  function footer() {
    return `<div class="m-below"><div>${source(data.source?.url,"HPO annotations")}${showQuery?`
      <a href="/?view=coverage">Graph file →</a>${isExample(data)?'<a download href="/queries/negative-evidence.cypher">Example query ↓</a>':""}`:""}</div>
      <span>Source records only · No individual risk estimates</span></div>`;
  }
  function update(next,step) {
    lastTotal=data.total;data=next;activeStep=step;filter="";offset=0;
    address(true);
    host.querySelector(".m-intro").outerHTML=modeBar();
    host.querySelector(".m-below").outerHTML=footer();
  }
  function mode(open) {
    if(showQuery===open)return;
    if(!open && studio?.querySelector('[aria-busy="true"]'))studio=null;
    showQuery=open;address();render();
    host.querySelector(open?"[data-console]":"[data-show-comparison]")?.focus({preventScroll:true});
    if(host.getBoundingClientRect().bottom>innerHeight || host.getBoundingClientRect().top<0) host.scrollIntoView({block:"start"});
  }
  function rows() {
    const terms=[...data.pins, data.inspect].filter(Boolean);
    const results = data.rows.filter(r=>!filter||r.cells.at(-1).status===filter)
      .sort((a,b)=> Object.keys(statusName).indexOf(a.cells.at(-1).status) - Object.keys(statusName).indexOf(b.cells.at(-1).status));
    const target=host.querySelector(".m-rows");
    target.innerHTML=`<div class="m-result-head"><h3>${lastTotal!=null && lastTotal!==results.length && !filter ? `<small>${number(lastTotal)} → </small>`:""}${word(results.length,"record")}${filter?" · "+statusName[filter].toLowerCase():""}</h3>
        ${filter?'<button data-filter="">Show all ↗</button>':'<span>Orphanet via HPO</span>'}</div>
      ${results.slice(offset,offset+pageSize).map(r=>{
        const cell=data.inspect?r.cells.at(-1):null;
        return `<details class="m-row">
          <summary><strong>${esc(title(r))}${cell?`<small>${anchor(cell,data.inspect.name)}</small>`:""}</strong>
            ${cell?`<span>${mark(cell.status)}${statusName[cell.status]}</span>`:""}
            <i aria-hidden="true">+</i></summary>${sourceRows(r,terms)}</details>`;
      }).join("")}
      ${results.length>pageSize?`<div class="m-pages"><span>${number(offset+1)}–${number(Math.min(offset+pageSize,results.length))} of ${number(results.length)}</span>
        <button data-slice="${offset-pageSize}" ${offset===0?"disabled":""} aria-label="Previous records">←</button>
        <button data-slice="${offset+pageSize}" ${offset+pageSize>=results.length?"disabled":""} aria-label="Next records">→</button></div>`:""}
      <div class="m-note">${explanation(data)}</div>`;
    for(const item of host.querySelectorAll(".m-filters button")) item.setAttribute("aria-pressed",String(item.dataset.filter===filter));
  }
  function render() {
    const {pins,inspect,counts,total} = data;
    if(showQuery) {
      host.innerHTML=modeBar()+footer();
      studio??=queryStudio(data,activeStep,step=>{activeStep=step;address();},update);
      host.querySelector(".m-below").before(studio);
      return;
    }
    host.innerHTML=`${modeBar()}
      <div class="m-grid"><div class="m-query">
        <label class="micro">Find records that list</label>
        <div class="m-pins">${pins.map((x,i)=>`${i?"<b>+</b>":""}<button data-pin="${i}" aria-label="${pins.length>1?"Remove":"Change"} ${esc(x.name)}">${esc(x.name)} <span aria-hidden="true">${pins.length>1?"×":"↕"}</span></button>`).join("")}
        ${pins.length<5?'<button data-pick="add" class="m-add" aria-label="Add a required finding" title="Add a required finding">+</button>':""}</div>
        <div class="m-picker" data-place="pin"></div>
        <div class="m-fork" aria-hidden="true"><svg viewBox="0 0 28 28" width="28" height="28" fill="none"><path d="M5 0v11a10 10 0 0 0 10 10h8m-5-5 5 5-5 5" stroke="currentColor" stroke-width="1.5"/></svg></div>
        <h2>${inspect?`Is <button data-pick="check" aria-label="Change comparison, ${esc(inspect.name)}">${esc(inspect.name.toLowerCase())} <span>⌄</span></button> recorded?`:'<button data-pick="check">Choose a finding ⌄</button>'}</h2>
        <div class="m-picker" data-place="check"></div>
        ${counts?`<div class="m-filters">
          ${Object.keys(statusName).filter(k=>k!=="both" || counts.both).map(k=>`<button data-filter="${k}" ${!counts[k]?"disabled":""}>
          <strong>${number(counts[k])}</strong><span>${statusName[k]}</span></button>`).join("")}</div>`:""}
        <p>${total?"Select a count to filter.":"Try fewer findings or a different combination."}</p>
      </div>
      <div class="m-rows" aria-live="polite"></div></div>
      ${footer()}`;
    rows();
  }
  function picker(mode) {
    const panel=host.querySelector(mode==="check"?'[data-place=check]':'[data-place=pin]');
    const close=panel.dataset.mode===mode;
    for(const p of host.querySelectorAll(".m-picker")) {p.removeAttribute("data-mode");p.replaceChildren();}
    if(close) return;
    panel.dataset.mode=mode;
    panel.innerHTML=`<div><input type="search" placeholder="Search findings…" maxlength="100" aria-label="Search findings"><button data-close aria-label="Close">×</button></div><div class="m-options"></div>`;
    const box=panel.querySelector("input"), out=panel.querySelector(".m-options");
    const fill=items=>{
      const unique=items.filter(x=>!data.ids.includes(x.id) && x.id!==data.inspect?.id);
      out.innerHTML=unique.map(x=>`<button data-choose="${esc(x.id)}">${esc(x.name)}${x.yes!==undefined?`<small>${number(x.yes)} listed</small>`:""}</button>`).join("") || (box.value?"No other matching findings.":"Enter a name above.");
    };
    box.oninput=()=>{
      clearTimeout(timer);
      const q=box.value.trim();
      if(q.length<2) return fill(data.suggestions);
      out.textContent="Searching…";
      timer=setTimeout(async()=>{
        try {
          const resp=await fetch("/api/search?"+new URLSearchParams({q}));
          const result=await resp.json();
          if(box.value.trim()===q) fill(result.subjects.filter(s=>s.type==="finding"));
        } catch {out.textContent="Search unavailable. Try again.";}
      },170);
    };
    box.onkeydown=e=>{
      if(e.key==="Escape") picker(mode);
      if(e.key==="Enter") out.querySelector("button")?.click();
    };
    fill(data.suggestions);
    box.focus();
  }
  async function load(ids,inspect,push) {
    controller?.abort();
    controller=new AbortController();
    const {signal}=controller;
    host.setAttribute("aria-busy","true");
    if(!data) host.innerHTML='<p class="loading">Checking source records in Relate…</p>';
    try {
      const resp=await fetch("/api/matrix",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ids,inspect}),signal});
      const d=await resp.json();
      if(!resp.ok) throw Error(d.error);
      if(!inspect && d.suggestions.length) return load(ids,d.suggestions[0].id,push);
      if(signal.aborted || !host.isConnected) return;
      lastTotal=data?.total;
      filter="";offset=0;data=d;studio=null;
      if(push) address(true);
      render();
      if(!push && showQuery && host.getBoundingClientRect().bottom>innerHeight)host.scrollIntoView({block:"start"});
      if(push) host.querySelector(showQuery?"[data-console]":"[data-pick=check]")?.focus({preventScroll:true});
    } catch(e) {
      if(!signal.aborted) host.innerHTML=`<p>${esc(e.message)} <button data-reset>Restore example</button></p>`;
    } finally { if(!signal.aborted) host.setAttribute("aria-busy","false"); }
  }
  host.onclick=e=>{
    const btn=e.target.closest("button");
    if(!btn) return;
    const d=btn.dataset;
    if("reset" in d) return load(example,fever,true);
    if("console" in d) return mode(true);
    if("showComparison" in d) return mode(false);
    if("slice" in d) {
      offset=Number(d.slice);rows();
      host.querySelector(".m-row summary")?.focus({preventScroll:true});
      if(host.querySelector(".m-rows").getBoundingClientRect().top<0) host.querySelector(".m-rows").scrollIntoView();
      return;
    }
    if("filter" in d) {filter=filter===d.filter?"":d.filter;offset=0;rows();return;}
    if("pin" in d) return data.ids.length===1?picker("replace"):load(data.ids.filter((_,i)=>i!==Number(d.pin)),data.inspect?.id,true);
    if(d.pick) return picker(d.pick);
    if("close" in d) return picker(btn.closest(".m-picker").dataset.mode);
    if(d.choose) {
      const mode=btn.closest(".m-picker").dataset.mode;
      if(mode==="check") return load(data.ids,d.choose,true);
      return load(mode==="add"?[...data.ids,d.choose]:[d.choose],data.inspect?.id,true);
    }
  };
  const ids=params.get("compare")?.split(",") || example;
  load(ids,params.get("inspect") || (ids===example ? fever:null),false);
  return host;
}
