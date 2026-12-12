import {esc, number, source} from "./ui.js";
import {codeBlock, copyQuery, statement} from "./cypher.js";

const steps={findings:"Findings", records:"Records", release:"Release", comparisons:"Comparisons"};
const shapes={
  run:'<path d="M5 3l13 8-13 8z" fill="currentColor" stroke="none"/>',
  copy:'<rect x="7" y="7" width="12" height="12" rx="2"/><path d="M14 4V3a1 1 0 0 0-1-1H4a2 2 0 0 0-2 2v9a1 1 0 0 0 1 1h1"/>',
  download:'<path d="M11 2v12M6 9l5 5 5-5M3 15v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  db:'<ellipse cx="11" cy="5" rx="8" ry="3"/><path d="M3 5v12c0 4 16 4 16 0V5M3 11c0 4 16 4 16 0"/>',
  caret:'<path d="m5 8 6 6 6-6"/>', prev:'<path d="m14 5-6 6 6 6"/>',next:'<path d="m8 5 6 6-6 6"/>',
  done:'<path d="m3 11 5 6L19 5"/>',
};
export const icon=name=>`<svg width="18" height="18" viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes[name]}</svg>`;
const count=n=>number(n)+(n===1?" row":" rows");
const ref=(id,title)=>`<a href="/?view=explorer&amp;term=${encodeURIComponent(id)}">${esc(title)} ↗</a>`;
const size=(value)=>Number.isFinite(value)?`${Number(value.toFixed(value<1?2:1))} ms`:"";
const combine=(pins,extra)=>[...pins,extra].filter(Boolean);
const key=(pins,extra)=>pins.map(p=>p.id).join(",")+"|"+(extra?.id || "");
const bindings=(step,pins,check)=>{
  const ids=pins.map(p=>p.id), terms=combine(pins,check).map(p=>p.id);
  return step==="release"?{}:step==="findings"?{terms}:{ids,terms};
};
async function post(path,body,signal) {
  const response=await fetch("/api/matrix"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal});
  const result=await response.json();
  if(!response.ok) throw new Error(result.error || "Could not read the graph.");
  return result;
}

function recordRow(row,data) {
  const records=row.annotations;
  const check=records.filter(a=>a.id===data.inspect?.id);
  const pos=check.some(a=>a.qualifier==null), neg=check.some(a=>a.qualifier==="NOT");
  const state=!data.inspect?"":pos&&neg?"both":pos?"yes":neg?"no":"missing";
  const lines=combine(data.pins,data.inspect).map(term=>{
    const matching=records.filter(r=>r.id===term.id);
    return `<div>${ref(term.id,term.name)} <span>${matching.map(a=>(a.qualifier==="NOT"?"NOT · ":"")+"Line "+a.line).join(", ") || "No annotation"}</span></div>`;
  }).join("");
  const label={yes:"Listed",no:"Explicit no",missing:"Unrecorded",both:"Conflict"};
  const link="https://www.orpha.net/en/disease/detail/"+row.sourceId.slice(6);
  return `<details class="rq-record"><summary><span><strong>${esc(row.sourceName || row.name)}</strong>
    <small>${esc(row.sourceId)}${check[0]?" · "+(check[0].qualifier==="NOT"?"NOT · ":"")+"HPOA "+check[0].line:""}</small></span>
    ${state?`<span class="rq-state ${state}">${label[state]}</span>`:""}${icon("caret")}</summary>
    <div class="rq-doc">${lines}<div>${ref(row.id,"Explore condition")}${source(link,"Orphanet")}</div></div></details>`;
}
function resultRow(step,row,data) {
  if(step==="records") return recordRow(row,data);
  if(step==="release") return `<div class="rq-source"><strong>${esc(row.id)}</strong>
    <span>${esc(row.release || row.url?.match(/\/download\/(v[\d-]+)\//)?.[1] || "No release label")}</span>${source(row.url,"Original annotations")}<small>SHA-256</small><samp>${esc(row.sha256)}</samp></div>`;
  if(step==="findings") return `<div class="rq-stat"><span>${ref(row.id,row.name)}<small>${esc(row.id)}</small></span>
    <span>${number(row.count)} ${row.count===1?"disease":"diseases"}</span></div>`;
  return `<div class="rq-stat"><span>${ref(row.id,row.name)}
    <small>${number(row.yes)} listed · ${number(row.no)} explicit no${row.both?" · "+number(row.both)+" conflicts":""} · ${number(data.total-row.yes-row.no-row.both)} unrecorded</small></span>
    <button data-try="${esc(row.id)}" aria-label="Compare ${esc(row.name)}">Compare →</button></div>`;
}

export function queryStudio(initial,start,changeStep,commit) {
  const el=document.createElement("div");
  el.className="rq-studio";
  let data=initial, step=Object.hasOwn(steps,start)?start:"records", pins=[...data.pins], check=data.inspect;
  let pages={}, menu, previous=null, controller, pending=false, message="", timer, copyTimer;
  let paramCard, paramToken, hoverTimer, filterTimer, filterRequest;
  const get=s=>data.queries.find(q=>q.step===s);
  const dirty=()=>key(pins,check)!==key(data.pins,data.inspect);
  const find=sel=>el.querySelector(sel);
  const focus=sel=>find(sel)?.focus({preventScroll:true});
  const shortcut=/Mac|iPhone|iPad/.test(navigator.platform)?"⌘":"Ctrl";
  el.innerHTML=`<div class="rq-bar">
      <a class="rq-file" href="/?view=coverage" title="Open graph file details">${icon("db")} <span>${esc(data.bundle.name)}</span></a>
      <div class="rq-actions">
        <button class="rq-tool" data-copy title="Copy Cypher with values" aria-label="Copy Cypher with values">${icon("copy")}</button>
        <button class="rq-tool" data-download title="Download Cypher with values" aria-label="Download Cypher with values">${icon("download")}</button>
        <button data-run title="Run query (${shortcut} + Enter)" aria-keyshortcuts="Control+Enter Meta+Enter">${icon("run")}<span>Run</span><kbd>${shortcut} ↵</kbd></button>
      </div>
    </div>
    <div role="tablist" class="rq-tabs" aria-label="Relate queries"></div>
    <div role="tabpanel" id="rq-panel">
      <div class="rq-bind"></div>
      <div class="rq-panes"><div class="rq-editor"></div><div class="rq-output">
        <div class="rq-list"></div>
        <div class="rq-paging" hidden>
          <input type="search" placeholder="Filter rows" aria-label="Filter rows by name or ID" maxlength="100" autocomplete="off">
          <span aria-live="polite"></span>
          <button aria-label="Previous rows" data-page="0">${icon("prev")}</button>
          <button aria-label="Next rows" data-page="10">${icon("next")}</button>
        </div>
      </div></div>
    </div><div class="rq-notice" role="status" aria-live="polite"></div>`;
  const filter=find(".rq-paging input");
  filter.oninput=()=>{
    stopFiltering();
    filterTimer=setTimeout(()=>browse(0),175);
  };
  function stopFiltering() {
    clearTimeout(filterTimer);
    filterRequest?.abort();
  }
  async function browse(offset) {
    if(pending || dirty() || !el.isConnected)return;
    stopFiltering();
    filterRequest=new AbortController();
    const {signal}=filterRequest, value=filter.value;
    find(".rq-output").setAttribute("aria-busy","true");
    try {
      const page=await post("/run",{ids:data.ids,inspect:data.inspect?.id || null,step,offset,filter:value},signal);
      if(signal.aborted || !el.isConnected)return;
      pages[step]={...page,filter:value,elapsed:pages[step]?.elapsed ?? get(step).elapsed};
      output();
      if(document.activeElement!==filter && document.activeElement?.hasAttribute("data-page"))focus(".rq-table");
      find(".rq-notice").classList.remove("rq-error");
      find(".rq-notice").textContent="";
    } catch(error) {
      if(signal.aborted)return;
      find(".rq-output").setAttribute("aria-busy","false");
      find(".rq-notice").classList.add("rq-error");
      find(".rq-notice").textContent=error.message;
    }
  }
  function tabs() {
    find(".rq-tabs").innerHTML=Object.entries(steps).map(([id,label])=>`<button id="rq-${id}" data-step="${id}" role="tab"
      aria-selected="${step===id}" aria-controls="rq-panel" tabindex="${step===id?0:-1}">${label} <span>${number(get(id).rows)}</span></button>`).join("");
    find("#rq-panel").setAttribute("aria-labelledby","rq-"+step);
  }
  function parameter(item,i) {
    return `<button data-param="${i}" aria-expanded="false" aria-label="Change ${esc(item.name)}">
      <span>${esc(item.name)}</span>${icon("caret")}<span class="rq-tip" aria-hidden="true">${esc(item.id)} · Change finding</span></button>`;
  }
  function bindingsBar() {
    closeMenu();
    find(".rq-bind").innerHTML=step==="release"
      ? `<span>File</span><strong>phenotype.hpoa</strong>`
      : `<div><span>Require</span>${pins.map(parameter).join("")}
          ${pins.length<5?'<button data-param="add" aria-expanded="false" aria-label="Add required finding" title="Add required finding">+</button>':""}</div>
        <div><span>Check</span>${check?parameter(check,"check"):'<button data-param="check" aria-expanded="false">Choose finding</button>'}</div>
        ${dirty()?'<button data-revert>Discard changes</button>':""}`;
    el.classList.toggle("rq-dirty",dirty());
    hideCard();
    const editor=find(".rq-editor");
    editor.innerHTML=codeBlock(get(step).cypher,bindings(step,pins,check),false);
    for(const token of editor.querySelectorAll(".cy-param")) {
      token.tabIndex=0;
      token.setAttribute("role","button");
      token.setAttribute("aria-label","Show findings for "+token.textContent);
      token.setAttribute("aria-expanded","false");
      token.removeAttribute("title");
    }
    editor.querySelector("pre").onscroll=hideCard;
  }
  function hideCard() {
    clearTimeout(hoverTimer);
    paramToken?.setAttribute("aria-expanded","false");
    // Removing a focused control dispatches focusout synchronously.
    const card=paramCard;
    paramToken=paramCard=null;
    card?.remove();
  }
  function showCard(token) {
    if(pending)return;
    closeMenu();
    hideCard();
    const items=token.textContent==="$ids" ? pins : combine(pins,check);
    paramToken=token;
    token.setAttribute("aria-expanded","true");
    paramCard=document.createElement("div");
    paramCard.className="rq-pop";
    paramCard.innerHTML=items.map((x,i)=>`<div><span>${ref(x.id,x.name)}<small>${esc(x.id)}</small></span>
      <button data-edit-param="${i===pins.length?"check":i}" aria-label="Change ${esc(x.name)}">Change</button></div>`).join("");
    const editor=find(".rq-editor");
    editor.append(paramCard);
    const rect=token.getBoundingClientRect(), container=editor.getBoundingClientRect();
    const left=Math.min(rect.left-container.left-12,container.width-paramCard.offsetWidth-8);
    paramCard.style.left=Math.max(8,left)+"px";
    const below=rect.bottom-container.top+3;
    paramCard.style.top=(below+paramCard.offsetHeight>container.height && rect.top-container.top>paramCard.offsetHeight
      ? rect.top-container.top-paramCard.offsetHeight-3 : below)+"px";
    paramCard.onpointerenter=()=>clearTimeout(hoverTimer);
    paramCard.onpointerleave=scheduleHide;
  }
  function scheduleHide(){
    clearTimeout(hoverTimer);
    hoverTimer=setTimeout(()=>{if(!paramCard?.contains(document.activeElement))hideCard();},230);
  }
  function output() {
    const query=get(step);
    const page=pages[step] || {rows:query.preview, total:query.rows, elapsed:query.elapsed, offset:0};
    const {rows,total,elapsed,offset,matched=total}=page;
    const last=offset+rows.length;
    const old=previous?.[step];
    const changed=old!=null && old!==total && offset===0;
    const label=step==="records" && data.inspect ? data.inspect.name : {findings:"Matching diseases",comparisons:"Other findings",release:"Source",records:"Records"}[step];
    find(".rq-list").innerHTML=`<div class="rq-result-bar">
      <strong>${changed?`<s>${number(old)}</s> → `:""}${count(total)}</strong>
      <span>${pending?"Running…":dirty() && step!=="release"?"Previous results":size(elapsed)}</span>
      </div>
      <div class="rq-table" tabindex="0" role="region" aria-label="${esc(label)}"><div class="rq-caption">${esc(label)}</div>
        ${rows.map(row=>resultRow(step,row,data)).join("") || `<div class="rq-empty">${total?"No rows match this filter.":"No rows match these findings."}</div>`}
      </div>`;
    const paging=find(".rq-paging");
    for(const button of find(".rq-list").querySelectorAll("[data-try]"))button.disabled=dirty();
    paging.hidden=total<=10;
    if(filter.value!==(page.filter || "")) filter.value=page.filter || "";
    filter.disabled=dirty() || pending;
    paging.querySelector("span").textContent=matched>10
      ? number(offset+1)+"–"+number(last)+" of "+number(matched)
      : number(matched)+(matched===1?" match":" matches");
    const [prev,next]=paging.querySelectorAll("button");
    prev.dataset.page=offset-10;next.dataset.page=last;
    prev.disabled=!offset || dirty();next.disabled=last>=matched || dirty();
    find(".rq-output").setAttribute("aria-busy",String(pending));
  }
  function closeMenu() {
    clearTimeout(timer);
    const panel=menu;
    menu=null;
    panel?.remove();
    find('[data-param][aria-expanded="true"]')?.setAttribute("aria-expanded","false");
  }
  function select(id,restore=false) {
    controller?.abort();
    pending=false;message="";step=id;
    draw();
    changeStep(id);
    if(restore) focus('[data-step="'+step+'"]');
  }
  function draw() {
    stopFiltering();
    tabs();bindingsBar();output();
    find("[data-run]").disabled=pending;
    find(".rq-notice").classList.toggle("rq-error",Boolean(message));
    find(".rq-notice").textContent=message;
  }
  function choose(slot,item) {
    if(slot==="check") check=item;
    else if(slot==="add") pins.push(item);
    else if(item) pins[Number(slot)]=item;
    else pins.splice(Number(slot),1);
    message="";
    draw();focus("[data-run]");
  }
  function openMenu(btn) {
    const open=btn.getAttribute("aria-expanded")==="true";
    closeMenu();if(open) return;
    const slot=btn.dataset.param;
    const selected=slot==="check"?check:pins[Number(slot)];
    btn.setAttribute("aria-expanded","true");
    const panel=document.createElement("section");
    menu=panel;
    panel.className="rq-picker";
    panel.innerHTML=`<div><input type="search" aria-label="Find another finding" placeholder="Find a finding…" maxlength="100" autocomplete="off">
      <button aria-label="Close finding chooser" data-dismiss>×</button></div>
      ${selected?`<div class="rq-picked">${ref(selected.id,"Open "+selected.name)}
        ${pins.length>1 && slot!=="check"?'<button data-delete-param>Remove</button>':""}</div>`:""}
      <div class="rq-options"></div>`;
    find(".rq-bind").append(panel);
    const input=panel.querySelector("input"),opts=panel.querySelector(".rq-options");
    const origin=btn.getBoundingClientRect(),box=find(".rq-bind").getBoundingClientRect();
    const left=Math.min(origin.left-box.left,box.width-panel.offsetWidth-8);
    panel.style.left=Math.max(8,left)+"px";panel.style.top=origin.bottom-box.top+6+"px";
    let choices=[];
    function fill(items) {
      choices=items.filter(x=>!combine(pins,check).some(p=>p.id===x.id)).slice(0,9);
      opts.innerHTML=choices.map((x,i)=>`<button data-pick-result="${i}"><span>${esc(x.name)}</span>
        <small>${x.yes!=null?number(x.yes)+" listed":esc(x.id)}</small></button>`).join("") ||
        (input.value?"No matching findings.":"Type to find other findings.");
    }
    input.oninput=()=>{
      clearTimeout(timer);
      const q=input.value.trim();
      if(q.length<2) return fill(data.suggestions);
      opts.textContent="Looking up findings…";choices=[];
      timer=setTimeout(async()=>{
        try {
          const resp=await fetch("/api/search?"+new URLSearchParams({q}));
          const res=await resp.json();
          if(q===input.value.trim()) fill(res.subjects.filter(s=>s.type==="finding"));
        } catch { if(q===input.value.trim()) opts.textContent="Search unavailable. Try again."; }
      },150);
    };
    panel.onclick=e=>{
      const b=e.target.closest("button");
      if(!b) return;
      if(b.hasAttribute("data-dismiss")) {closeMenu();btn.focus();return;}
      if(b.hasAttribute("data-delete-param")) choose(slot,null);
      if(b.hasAttribute("data-pick-result")) choose(slot,choices[Number(b.dataset.pickResult)]);
    };
    panel.onkeydown=e=>{
      if(e.key==="Escape"){e.preventDefault(); closeMenu();btn.focus();}
      if(e.key==="Enter" && e.target===input && choices.length){e.preventDefault();choose(slot,choices[0]);}
      if(["ArrowDown","ArrowUp"].includes(e.key)){
        e.preventDefault();
        const items=[input,...opts.querySelectorAll("button")];
        items[(items.indexOf(e.target)+(e.key==="ArrowDown"?1:-1)+items.length)%items.length]?.focus();
      }
    };
    fill(data.suggestions);input.focus({preventScroll:true});
    if(panel.getBoundingClientRect().bottom>innerHeight) panel.scrollIntoView({block:"nearest"});
  }
  async function run() {
    if(pending)return;
    hideCard();closeMenu();stopFiltering();filter.disabled=true;
    controller?.abort();controller=new AbortController();
    const {signal}=controller, request={ids:pins.map(x=>x.id),inspect:check?.id || null};
    const changed=dirty() && step!=="release";
    pending=true;message="";
    find(".rq-notice").textContent="";
    find("[data-run]").disabled=true;
    find(".rq-output").setAttribute("aria-busy","true");
    find(".rq-result-bar span").textContent="Running…";
    try {
      const [result,next]=await Promise.all([
        post("/run",{...request,step},signal),
        changed ? post("",request,signal) : null
      ]);
      if(signal.aborted || !el.isConnected) return;
      if(next) {
        previous=Object.fromEntries(data.queries.map(q=>[q.step,q.rows]));
        data=next;pages={};
        pins=[...data.pins];check=data.inspect;
        commit(data,step);
      } else previous=null;
      pages[step]=result;
      pending=false;draw();
      const notice=find(".rq-notice");
      notice.textContent=`${steps[step]} returned ${count(result.total)}${size(result.elapsed)?" in "+size(result.elapsed):""}.`;
      find(".rq-output").classList.add("rq-ran");
      setTimeout(()=>find(".rq-output").classList.remove("rq-ran"),750);
      if(matchMedia("(max-width: 840px)").matches) find(".rq-output").scrollIntoView({block:"nearest"});
      focus("[data-run]");
    } catch(error) {
      if(signal.aborted) return;
      pending=false;message=error.message;
      draw();focus("[data-run]");
    }
  }
  el.addEventListener("pointerover",e=>{
    if(!menu && e.pointerType==="mouse" && e.target.matches(".cy-param")) showCard(e.target);
  });
  el.addEventListener("pointerout",e=>{
    if(e.target===paramToken) scheduleHide();
  });
  el.addEventListener("focusout",e=>{
    if(paramCard?.contains(e.target) && !paramCard.contains(e.relatedTarget)) hideCard();
    if(menu && e.relatedTarget && !menu.contains(e.relatedTarget) && !e.relatedTarget.closest("[data-param]")) closeMenu();
  });
  el.addEventListener("keydown",e=>{
    if(paramCard && e.key==="Escape") {
      e.preventDefault();paramToken?.focus({preventScroll:true});hideCard();return;
    }
    if(e.target.matches(".cy-param") && ["Enter"," "].includes(e.key)) {
      e.preventDefault();showCard(e.target);paramCard?.querySelector("a")?.focus({preventScroll:true});return;
    }
    if((e.metaKey||e.ctrlKey)&&e.key==="Enter"&&!menu){e.preventDefault();run();return;}
    if(!e.target.matches("[data-step]"))return;
    const ids=Object.keys(steps),i=ids.indexOf(step);
    const to={ArrowLeft:(i+ids.length-1)%ids.length,ArrowRight:(i+1)%ids.length,Home:0,End:ids.length-1}[e.key];
    if(to!==undefined) {e.preventDefault();select(ids[to],true);}
  });
  el.addEventListener("click",async e=>{
    if(e.target.matches(".cy-param")){showCard(e.target);return;}
    if(e.target.closest("[data-edit-param]")){
      const slot=e.target.closest("[data-edit-param]").dataset.editParam;
      hideCard();return openMenu(find('[data-param="'+slot+'"]'));
    }
    if(!e.target.closest(".rq-pop"))hideCard();
    const btn=e.target.closest("button");
    if(e.target.closest(".rq-picker"))return;
    if(!btn || !btn.matches("[data-param]")) closeMenu();
    if(!btn)return;
    const d=btn.dataset;
    if(d.step) return select(d.step,true);
    if("copy" in d || "download" in d) {
      const q=get(step),params=bindings(step,pins,check);
      if("download" in d) {
        const url=URL.createObjectURL(new Blob([statement(q.cypher,params)+"\n"],{type:"text/plain"}));
        const a=document.createElement("a");a.href=url;a.download="medgraph-"+step+".cypher";a.click();
        setTimeout(()=>URL.revokeObjectURL(url),2000);return;
      }
      try {
        await copyQuery(q.cypher,params);btn.innerHTML=icon("done");btn.setAttribute("aria-label","Copied");
        clearTimeout(copyTimer);
        copyTimer=setTimeout(()=>{btn.innerHTML=icon("copy");btn.setAttribute("aria-label","Copy Cypher with values");},1600);
      } catch {find(".rq-notice").textContent="Copy unavailable. Download the statement instead.";find(".rq-notice").classList.add("rq-error");}
      return;
    }
    if(pending)return;
    if(d.param) return openMenu(btn);
    if("revert" in d) {pins=[...data.pins];check=data.inspect;draw();focus("[data-run]");return;}
    if("run" in d) return run();
    if("page" in d) return browse(Number(d.page));
    if(d.try) {
      const row=(pages.comparisons?.rows || get("comparisons").preview).find(x=>x.id===d.try);
      if(!row)return;
      check=row;select("records");run();
    }
  });
  draw();
  return el;
}
