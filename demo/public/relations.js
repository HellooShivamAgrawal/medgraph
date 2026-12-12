import {esc, number} from "./ui.js";
import {fields} from "./reference.js";

const captions={indications:"Studied uses", contraindications:"Research cautions",offLabel:"Off-label research",grouped:"Medicines linked through a group"};
const kinds={indications:"Studied use",contraindications:"Research caution",offLabel:"Off-label research"};
const title=s=>s ? s.charAt(0).toUpperCase()+s.slice(1) : "";
const plural=(n,term)=>number(n)+" "+term+(n===1?"":"s");
const norm=s=>s.toLowerCase().trim().replace(/\s+/g," ");
const status=i=>i.review?.kind==="opposed"?"Conflicting entries":i.caution?"Disputed link":kinds[i.researchKey];
const order=(a,b)=>Number(b.caution)-Number(a.caution)||a.name.localeCompare(b.name);
const search=label=>`<input class="gx-search" type="search" aria-label="${label}" placeholder="${label}">`;

// A shared phrase is a way to open the source in context, never a new medical relationship.
function wordingIndex(sections) {
  const label=sections.find(g=>g.key==="label");
  const reports=new Map(sections.find(g=>g.key==="reactions")?.items.filter(i=>i.target && i.count).map(i=>[norm(i.name),i]));
  const sectionsByPriority=["boxed_warning","contraindications","warnings_and_cautions","warnings","drug_interactions","adverse_reactions","indications_and_usage"];
  const parts=sectionsByPriority.map(f=>label?.items.find(i=>i.field===f && i.detail)).filter(Boolean);
  return name=>{
    const term=norm(name);
    if(!term) return {};
    const report=reports.get(term);
    for(const part of parts){
      const text=part.detail.replace(/\s+/g," ");
      const phrase=term.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
      const hit=new RegExp("(?<![\\p{L}\\p{N}])"+phrase+"(?![\\p{L}\\p{N}])","iu").exec(text);
      if(!hit) continue;
      const left=text.slice(0,hit.index),right=text.slice(hit.index+hit[0].length);
      // Keep the qualifying words in a label heading, and omit unrelated
      // directions from the neighbouring section of an unformatted label.
      const before=left.split(/\(\d+\.\d+\)\s+|[.!?]\s+/).pop();
      const after=right.split(/:\s+|[.!?]\s+|\s+\(\d+\.\d+\)/)[0];
      const context=(before.length>48?"…"+esc(before.slice(-48).replace(/^\S*\s/,"")):esc(before))+
        "<mark>"+esc(hit[0])+"</mark>"+(after.length>48?esc(after.slice(0,48).replace(/\s\S*$/,""))+"…":esc(after));
      return {report,part,context,brand:label.label?.brand};
    }
    return {report};
  };
}
function links(name,{part,context,report,brand},showContext=false) {
  if(!part && !report) return "";
  return `<div class="gx-words">${part?`<button data-section="label" data-field="${esc(part.field)}" data-word="${esc(name)}">${esc(fields[part.field]||part.name)} ↗</button>`:""}
    ${report?`<button data-section="reactions" data-report-id="${esc(report.target.id)}">${plural(report.count,"FDA report")} ↗</button>`:""}</div>
    ${part && showContext?`<div class="gx-quote"><span>${esc(brand || "US product")} label · wording match only</span><p>${context}</p></div>`:""}`;
}
function groupBrowser(main,g,s,route,sourceLine,lookup) {
  const rows=[...g.items].sort(order);
  const distinct=new Set(rows.map(i=>i.group.id)).size;
  const conditions=new Set(rows.flatMap(i=>i.group.members.map(m=>m.id))).size;
  const start=new URLSearchParams(location.search).get("group");
  let active=rows.find(i=>i.group.id===start)||rows[0],list=false,expanded=false;
  main.innerHTML=`<section class="gx">
    <header><div><h2>Disease groups</h2><span>${plural(distinct,"group")} · ${plural(conditions,"linked condition")}</span></div>
      <div class="rp-modes" role="group" aria-label="View groups">
        <button data-list="false" aria-pressed="true"><svg viewBox="0 0 18 18" aria-hidden="true"><path d="M9 5v3m-6 4V8h12v4"/><circle cx="9" cy="3" r="2"/><circle cx="3" cy="14" r="2"/><circle cx="15" cy="14" r="2"/></svg>Map</button>
        <button data-list="true" aria-pressed="false"><svg viewBox="0 0 18 18" aria-hidden="true"><path d="M2 4h14M2 9h14M2 14h14"/></svg>List</button>
      </div></header>
    <p class="gx-scope">A link to a group doesn’t establish a link to every condition in it.</p>
    <div class="gx-controls">${search("Find a group or condition")}
      <div class="gx-picker"><select aria-label="Choose a disease group"></select>
      <button data-move="-1" aria-label="Previous group">←</button><button data-move="1" aria-label="Next group">→</button></div>
    </div><div class="gx-result" aria-live="polite"></div></section>`;
  const input=main.querySelector(".gx-search"),picker=main.querySelector(".gx-picker"),select=picker.querySelector("select"),out=main.querySelector(".gx-result");
  const saved=history.state?.research;
  if(saved?.section===g.key) {
    input.value=saved.query; list=saved.list; expanded=saved.expanded;
    active=rows[saved.row] || active;
  }
  saveOnExit(main,g.key,()=>({query:input.value,list,expanded,row:rows.indexOf(active)}));
  function matches(){
    const q=norm(input.value);
    return rows.filter(i=>norm(i.name).includes(q)||i.group.members.some(m=>norm(m.name).includes(q)));
  }
  let found=matches();
  function pick(row){
    active=row; list=false; expanded=false;
    remember();
    draw();
  }
  function remember(){
    const url=new URL(location.href);
    url.searchParams.set("group",active.group.id);
    history.replaceState(history.state,"",url);
  }
  function draw(){
    main.querySelectorAll("[data-list]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.list===String(list))));
    picker.hidden=list||!found.length;
    if(!found.length) {
      out.innerHTML='<p class="gx-empty">No matching group or condition. <button data-clear>Clear search</button></p>';
      return;
    }
    const q=norm(input.value);
    if(list){
      const max=Math.max(...rows.map(i=>i.group.total),1);
      out.innerHTML=found.map((i,k)=>`<button class="gx-row" data-pick="${k}">
        <span>${esc(title(i.name))}<small class="${i.caution?"gx-warn":""}">${status(i)}${i.group.missingIds.length?" · "+number(i.group.missingIds.length)+" unlinked":""}</small></span>
        <span>${plural(i.group.total,"condition")} →<span class="gx-meter"><i style="width:${i.group.total*100/max}%"></i></span></span>
      </button>`).join("");
      return;
    }
    if(!found.includes(active)){active=found[0];remember();}
    select.innerHTML=found.map((i,k)=>`<option value="${k}" ${i===active?"selected":""}>${esc(title(i.name))}${distinct!==rows.length?" · "+kinds[i.researchKey]:""}</option>`).join("");
    for(const b of picker.querySelectorAll("button")) b.disabled=found.length===1;
    const {group,caution}=active;
    const {members,total,missingIds}=group;
    const include=m=>norm(m.name).includes(q);
    const visible=q && !norm(group.name).includes(q)?members.filter(include):members;
    const direct=members.filter(m=>m.direct.length).length;
    const narrowed=visible.length<members.length;
    const source=missingIds.length?{...active,locator:active.locator+" · Unlinked in this graph: "+missingIds.join(", ")}:active;
    out.innerHTML=`<div class="gx-map">
      <div class="gx-root">${esc(title(s.name))}</div>
      <div class="gx-edge ${caution?"gx-warn":""}"><span>${status(active)}</span></div>
      <a class="gx-hub ${caution?"gx-alert":""}" href="${esc(route(group.id))}">${esc(title(group.name))} <span>→</span>
        <small>${missingIds.length?number(members.length)+" of "+number(total)+" linked · "+number(missingIds.length)+" missing":plural(total,"condition")}</small></a>
      ${narrowed?`<div class="gx-number">Showing ${number(visible.length)} of ${number(members.length)} linked conditions</div>`:""}
      ${visible.length?`<div class="gx-tree">${visible.slice(0,expanded?visible.length:4).map(m=>`<a class="gx-member" href="${esc(route(m.id))}"><span>${esc(title(m.name))}${m.direct.length?`<small>${m.direct.some(d=>d.caution)?"Disputed direct link":"Also linked directly"}</small>`:""}</span> →</a>`).join("")}</div>`:""}
      ${visible.length>4?`<button class="gx-more" aria-expanded="${expanded}">${expanded?"Show fewer":"Show "+number(visible.length-4)+" more conditions"}</button>`:""}
    </div>
    <div class="gx-check">${caution?`<p class="gx-warn">${esc(active.detail)}</p>`:""}
      <p>${direct?number(direct)+" of "+number(members.length)+" linked conditions also have a direct entry for "+esc(s.name)+".":members.length?"PrimeKG has no direct link between "+esc(s.name)+" and "+(members.length===1?"this condition":"the "+number(members.length)+" group members")+".":"No group members resolve in this graph."}</p>
      ${narrowed?"":links(group.name,lookup(group.name),true)}${sourceLine(source)}
    </div>`;
  }
  input.oninput=()=>{
    found=matches();
    expanded=false;
    draw();
  };
  select.onchange=()=>pick(found[select.selectedIndex]);
  main.querySelector(".gx").onclick=e=>{
    const b=e.target.closest("button");
    if(!b) return;
    const d=b.dataset;
    if(d.list!=null){list=d.list==="true";draw();}
    if(d.pick!=null){pick(found[Number(d.pick)]);select.focus();}
    if(d.move) pick(found[(found.indexOf(active)+Number(d.move)+found.length)%found.length]);
    if(b.classList.contains("gx-more")){
      expanded=!expanded; draw(); out.querySelector(".gx-more").focus({preventScroll:true});
      if(!expanded) select.focus();
    }
    if(d.clear!=null){input.value="";input.oninput();input.focus();}
  };
  draw();
}


// Keep local filters on the originating entry. An evidence jump keeps the
// same medicine open but deserves its own Back destination.
function saveOnExit(main,section,snapshot) {
  main.querySelector(".gx").addEventListener("click",e=>{
    const jump=e.target.closest("[data-section]");
    if(!jump && !e.target.closest('a[href^="/?"]')) return;
    const state={...history.state};
    delete state.research;
    history.replaceState({...state,research:{...snapshot(),section}},"");
    if(jump) history.pushState(state,"");
  });
}

function researchList(main,g,s,route,sourceLine,lookup) {
  const medicine=s.type==="medicine", via=g.key==="grouped";
  const rows=[...g.items].sort(order).map(item=>({item,words:medicine?lookup(item.name):{}}));
  const filters=[
    ["All",()=>true],["Needs review",r=>r.item.caution],["In the label",r=>r.words.part],["In FDA reports",r=>r.words.report],
    ...Object.entries(kinds).map(([key,kind])=>[kind,r=>via && r.item.researchKey===key])
  ].map(([name,test])=>({name,test,n:rows.filter(test).length})).filter((f,i)=>!i||f.n && f.n!==rows.length);
  const hasWords=rows.some(r=>r.words.part||r.words.report);
  const scope=via?"Each medicine links to a group that includes this condition. Check the individual record for a direct link.":
    s.type==="group"?"This research concerns the group as a whole. Individual conditions may differ.":
    "PrimeKG research links only. Check the product label for prescribing information.";
  main.innerHTML=`<section class="gx">
    <header><div><h2>${captions[g.key]}</h2><span>${esc(title(s.name))} · ${plural(rows.length,"link")}</span></div></header>
    <p class="gx-scope">${scope}${hasWords?" Matching words in the label or FDA reports can have a different meaning.":""}</p>
    ${rows.length>4?search(medicine?"Find a condition":"Find a medicine"):""}
    ${filters.length>1?`<div class="gx-filters">${filters.map((f,k)=>`<button data-filter="${k}" aria-pressed="${k===0}">${f.name} · ${number(f.n)}</button>`).join("")}</div>`:""}
    <div class="gx-result" aria-live="polite"></div></section>`;
  const input=main.querySelector(".gx-search"),out=main.querySelector(".gx-result");
  const saved=history.state?.research;
  let filter=filters[0],limit=12;
  if(saved?.section===g.key) {
    if(input) input.value=saved.query;
    filter=filters[saved.filter] || filters[0]; limit=saved.limit;
  }
  saveOnExit(main,g.key,()=>({query:input?.value||"",filter:filters.indexOf(filter),limit}));
  function update(){
    main.querySelectorAll("[data-filter]").forEach(btn=>btn.setAttribute("aria-pressed",String(filters[btn.dataset.filter]===filter)));
    const q=norm(input?.value||"");
    const found=rows.filter(r=>filter.test(r) && norm(r.item.name+" "+(r.item.via?.name||"")).includes(q));
    out.innerHTML=found.slice(0,limit).map(({item:i,words})=>{
      const path=i.via?`<a class="gx-via" href="${esc(route(i.via.id))}">Via ${esc(title(i.via.name))} →</a>`:"";
      const url=route(i.target.id)+(i.via?"&section=grouped&group="+encodeURIComponent(i.via.id):"");
      return `<article class="gx-entry atlas-entry">
        <div><a href="${esc(url)}">${esc(title(i.name))} →</a>${via||i.caution?`<span class="${i.caution?"gx-warn":""}">${status(i)}</span>`:""}</div>
        ${path}${i.caution?`<p class="gx-warn">${esc(i.detail)}</p>`:""}
        ${links(i.name,words,rows.length===1)}${sourceLine(i)}
      </article>`;
    }).join("")+(found.length>limit?`<button class="gx-more">Show more · ${number(found.length-limit)} remaining</button>`:"")||
      '<p class="gx-empty">No matches here. <button data-clear>Clear filters</button></p>';
  }
  if(input) input.oninput=()=>{limit=12;update();};
  main.querySelector(".gx").onclick=e=>{
    const b=e.target.closest("button");
    if(!b) return;
    if(b.classList.contains("gx-more")){
      const start=limit;
      limit+=12;update();
      out.querySelectorAll(".gx-entry")[start]?.querySelector("a").focus({preventScroll:true});
    }
    if(b.dataset.filter!=null || b.dataset.clear!=null) {
      if(b.dataset.clear!=null && input){input.value="";input.focus();}
      filter=filters[Number(b.dataset.filter||0)];limit=12;
      update();
    }
  };
  update();
}

export function researchView(main,g,s,route,sourceLine,sections) {
  if(!Object.hasOwn(captions,g.key)||!g.items.length||!g.items.every(i=>i.target)) return false;
  const lookup=wordingIndex(sections);
  if(g.key==="grouped" && s.type==="medicine" && g.items.every(i=>i.group)) groupBrowser(main,g,s,route,sourceLine,lookup);
  else researchList(main,g,s,route,sourceLine,lookup);
  return true;
}
