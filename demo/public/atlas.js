import {comparison} from "./matrix.js";
import {pathsPanel} from "./paths.js";
import {createCaseDesk} from "./case-workspace.js";
import { esc, number, source } from "./ui.js";
import { createExplorer } from "./explorer.js";
import { interviewLink } from "./interview.js";
import { queryView } from "./query-view.js";
import {attachIdentity} from "./identity.js";
import {attachDisputes, disputeHeader} from "./disputes.js";
import {reportView} from "./reports.js";
import {listingsView} from "./listings.js";
import {relatedView} from "./related.js";
import {researchView} from "./relations.js";
import {connectionCard, prescription, labelHeader, productSwitch, alternateNames, identifiers, countSection} from "./reference.js";

const names = { medicine:"Medicine", finding:"Finding", disease:"Condition", pack:"Pack listing",
  reaction:"Reported term", group:"Disease group", synthetic:"Synthetic case label" };
const captions = { statements:"Related features", synthetic:"Simulated cases", indications:"Studied uses", contraindications:"Research cautions", offLabel:"Off-label research",
  grouped:"Disease groups", reactions:"FDA reports", labelReactions:"Archived reactions", labelUses:"Archived uses",
  identity:"Source records", label:"US label", packs:"Indian packs", diseases:"Linked conditions", resources:"Further reading",
  prevalence:"Population estimates", guidance:"Guidance", coding:"Coding", prevention:"Prevention", follow:"Narrow by symptom" };
const join = (...xs) => xs.filter(x => x && x !== "(blank)").join(" · ");
const display = text => text ? text[0].toUpperCase()+text.slice(1) : "Unnamed record";
const teaching = document.body.dataset.edition === "starter";
const route = id => "/?view=" + (/^(DRUGBANK:|RXNORM:|PMBI:|Sun:|CID|AEMS:)/.test(id) ? "medicine" : "explorer") + "&term=" + encodeURIComponent(id);
const link = (item, title) => `<a href="${esc(route(item.id))}">${esc(title ?? display(item.name))} <span aria-hidden="true">→</span></a>`;
const searchIcon = '<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="10" r="7.3"/><path d="m15.5 15.5 6 6"/></svg>';

async function get(endpoint, signal) {
  const response = await fetch("/api/" + endpoint,{signal});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Could not open this record.");
  return data;
}
function searchRow(item) {
  const detail = item.type === "pack" ? join(item.strength,item.pack,Number(item.mrp)>0 && "₹"+Number(item.mrp).toFixed(2),item.code && "Code "+item.code) : "";
  const address=route(item.id)+(item.product?"&product="+encodeURIComponent(item.product):"");
  const aliasFirst=item.type==="medicine" && item.aliasSource && item.alias;
  const heading=aliasFirst ? item.alias : item.name;
  const detailName=aliasFirst ? item.name : item.alias;
  return `<a class="atlas-hit" href="${esc(address)}"><span><strong>${esc(display(heading))}</strong>${detailName && heading.toLowerCase()!==detailName.toLowerCase() ? `<small>${esc(display(detailName))}</small>` : ""}
    ${detail ? `<small>${esc(detail)}</small>` : ""}</span><span>${esc(item.system || names[item.type])} &nbsp; →</span></a>`;
}
function sourceLine(item) {
  const secondary=item.evidence;
  return `<details class="item-ref"><summary>Source${secondary?"s":""}</summary>
    <div>${source(item.url,item.source) || esc(item.source)}
    ${item.locator ? `<p>${esc(item.locator)}</p>` : ""}
    ${secondary ? `<p>${esc(secondary.name)} · ${source(secondary.url,secondary.source)} · ${esc(secondary.locator)}</p>` : ""}
    </div></details>`;
}
function entry(item, key) {

  const detail = item.detail || "";
  const long = detail.length > 560;
  const label = key === "label";
  return `<article class="atlas-entry${item.caution || item.name === "Boxed warning" ? " caution":""}">
    <div class="entry-heading">${item.target ? link(item.target,item.name) : `<strong>${esc(item.name)}</strong>`}
      ${item.relation && !label ? `<span>${esc(item.relation)}</span>` : ""}</div>
    ${item.via ? `<p>Via ${link(item.via)}</p>` : ""}
    ${detail ? `<p>${esc(long ? detail.slice(0,480).replace(/\s+\S*$/,"")+"…" : detail)}</p>` : ""}
    ${long ? `<details class="full-text"><summary>Read full section</summary><p>${esc(detail)}</p></details>` : ""}
    ${sourceLine(item)}</article>`;
}
const traceLabels = [
  [/HAS_LABEL_REACTION_MENTION/, "Formulation → exact label mentions → findings"],
  [/HAS_STRENGTH_SOURCE/, "Product → formulation → ingredient and strength source"],
  [/UNWIND \$findings AS id/, "Terms mentioned in the label"],
  [/LABEL_VARIANT_MATCH/, "Other US product labels"],
  [/HAS_ESTIMATE/, "Orphanet population estimates"],
  [/LABEL_NAME_MATCH/, "US prescription label"],
  [/HAS_LABEL_ASSERTION/, "Formulation warnings"],
  [/RXNORM_FORM_OF/, "RxNorm ingredient forms"],
  [/RXNORM_CANDIDATE_FOR/, "Medicine identity"],
  [/REPORTED_WITH_REACTION/, "FDA reports"],
  [/OBSERVED_IN_RELEASE/, "FDA archive term"],
  [/REACTION_TERM_XREF/, "MedDRA cross-reference"],
  [/LABEL_REACTION_MENTION/, "SIDER label mentions"],
  [/:SiderConcept/, "SIDER archive term"],
  [/PRIMEKG_GROUP_MEMBER.*PRIMEKG_INDICATION/s, "PrimeKG links through disease groups"],
  [/PRIMEKG_INDICATION/, "PrimeKG medicine links"],
  [/PRIMEKG_GROUP_MEMBER/, "PrimeKG group members"],
  [/amoxycillin'.*LISTED_BY/s, "Alternate catalog spelling"],
  [/LISTED_BY/, "Catalog pack listings"],
  [/Amoxycillin \(PMBI\)/, "Reviewed catalog spelling"],
  [/HAS_GUIDELINE_REFERENCE|:ClinicalDocument/, "Guidance references"],
  [/LISTS_RESOURCE/, "MedlinePlus resources"],
  [/PUBLISHED_ALIGNMENT/, "Orphanet code mappings"],
  [/HAS_CODING_REFERENCE/, "Coding references"],
  [/ANNOTATED_WITH/, "HPO annotations"],
  [/MONDO_PHENOTYPE_RELATION/, "MONDO relationships"],
  [/SOURCE_EXAMPLE/, "Published examples"],
  [/\b(?:DISEASE_IS_A|IS_A)\b/, "Ontology hierarchy"],
  [/DDX_HAS_EVIDENCE/, "Interview findings"],
  [/DDX_MATCH/, "Synthetic label mappings"],
  [/WIKIDATA_ID/, "Wikidata cross-references"],
];

function trace(data) {
  const count = data.queries.length;
  if (!count) return "";
  return `<details class="atlas-trace"><summary>Inspect ${number(count)} Relate ${count === 1 ? "query" : "queries"}</summary>
    <div data-record-queries></div></details>`;
}

function record(data, change, previous) {
  const s = data.subject;
  const primary = data.sections.find(g=>g.key==="label");
  const productId = new URLSearchParams(location.search).get("product");
  const variant = primary?.variants?.find(g=>g.label.id===productId);
  const sections = variant ? data.sections.map(g=>g===primary ? {...g,...variant,key:"label"} : g) : data.sections;
  const panel = document.createElement("div");
  panel.className = "record";
  const find = key => sections.find(x => x.key === key);
  const disputes = disputeHeader(sections,{...s,product:productId});
  const flag = sections.find(g => g.items.some(i=>i.caution && !(disputes && i.review?.kind==="opposed") && g.key!=="wikidata"));
  const label = find("label");
  const packs = find("packs");
  const isFinding = s.type === "finding" && find("diseases");
  const initial = isFinding ? "follow" : (label || packs || find("prevalence") || sections[0])?.key;
  const groups = sections.map(section => section.key === "diseases" && isFinding ? {...section,key:"follow"} : section);
  if (initial) groups.sort((a,b) => Number(b.key === initial)-Number(a.key === initial));
  const meta = s.definition || (s.type === "medicine" ? "No US prescription label was matched to this record." : "");
  const jump = idx => groups.find(g=>g.key===idx);
  const sectionButtons = groups.map(g => `<button data-section="${esc(g.key)}"><span>${esc(captions[g.key] || g.title)}</span><b>${countSection(g)}</b></button>`).join("");
  panel.innerHTML = `<div class="record-header">
    <div class="trail">${previous ? `<button data-previous>← ${esc(previous)}</button> <span>/</span>` : ""}
      <span class="micro">${names[s.type] || "Source record"}</span><span>·</span>${esc(s.source)}</div>
    <h1>${esc(display(s.name))}</h1>${alternateNames(s)}
    ${productSwitch(primary,label)}
    ${productId && !variant && primary?.label?.id!==productId ? '<p role="status" class="rx-missing">That product is unavailable. Showing the current record.</p>' : ""}
    ${label ? labelHeader(label,packs,route) : meta ? `<p>${esc(meta.length>255 ? meta.slice(0,240).replace(/\s+\S*$/,"")+"…" : meta)}</p>
      ${meta.length>255 ? `<details><summary>Full definition</summary><p>${esc(meta)}</p></details>` : ""}` : ""}
    ${disputes}
    ${flag ? `<button class="flag" data-section="${flag.key}">${["mappings","synthetic"].includes(flag.key) ? "Review a name and code conflict" : "Review a disputed link · "+esc(display(flag.items.find(i=>i.caution).name))} →</button>` : ""}
    ${s.type==="medicine" && !packs ? '<p class="no-packs">No linked Indian pack in these catalogs. Search a brand, strength or code to check other listings.</p>' : ""}
    ${s.type==="finding" ? `<a class="compare-link" href="/?view=explorer&amp;compare=${encodeURIComponent(s.id)}">Compare findings in Orphanet →</a>` : ""}
    ${s.type==="medicine" ? '<div data-identity></div>' : ""}
    <details class="record-identifiers"><summary>Identifiers &amp; source</summary>${esc(s.locator)} · ${source(s.url,s.source)}${identifiers(s)}</details>
    </div>${groups.length ? `<div class="record-body">
      <nav class="relations" aria-label="Connections"><div class="micro">Connections</div>${sectionButtons}</nav>
      <div class="record-main"><label class="mobile-sections">Connections<select>${groups.map(g => `<option value="${g.key}">${esc(captions[g.key] || g.title)} (${countSection(g)})</option>`).join("")}</select></label>
        <div class="relation-content"></div>
        ${interviewLink([s])}
      </div></div>` : '<p>No further links are available for this record.</p>'}
    ${trace(data)}`;
  if(!teaching) attachIdentity(panel.querySelector("[data-identity]"),s);
  const traceTarget = panel.querySelector("[data-record-queries]");
  if (traceTarget) queryView(traceTarget, data.queries.map((query, index) => {
    const purpose = traceLabels.find(([pattern]) => pattern.test(query.cypher))?.[1] || "Record lookup";
    return {...query, label: `${index + 1}. ${purpose}`};
  }));
  let comparison;
  const main = panel.querySelector(".relation-content");
  const dropdown = panel.querySelector(".mobile-sections select");
  function show(key, scroll = true, field=null, topic, word) {
    const g = jump(key);
    if (!g) return;
    dropdown.value = key;
    for (const btn of panel.querySelectorAll(".relations button")) btn.setAttribute("aria-pressed",String(btn.dataset.section===key));
    if (key === "follow") {
      comparison ??= createExplorer({finding:s,onTopic:change});
      main.replaceChildren(comparison);
    } else if (key==="label") {
      prescription(main,g,route,sourceLine,field,topic,word);
    } else if (key==="reactions" && g.items.every(i=>i.target && i.count>0)) {
      reportView(main,g,s,label,route);
    } else if (key==="packs") {
      listingsView(main,g,s,route,sourceLine);
    } else if (!researchView(main,g,s,route,sourceLine,sections) && !relatedView(main,g,s,route,sourceLine,sections)) {
      main.innerHTML=`<div class="relation-intro"><h2>${esc(g.title)}</h2><p>${esc(g.description)}</p></div>${g.items.map(i=>entry(i,key)).join("")}`;
    }
    if (scroll) {
      const url = new URL(location.href);
      if (key===initial) url.searchParams.delete("section"); else url.searchParams.set("section",key);
      if (key!=="grouped") url.searchParams.delete("group");
      if (key!=="reactions") url.searchParams.delete("report");
      if (field) url.searchParams.set("field",field); else url.searchParams.delete("field");
      history.replaceState(history.state,"",url);
      if (main.getBoundingClientRect().top < 0 || main.getBoundingClientRect().top > innerHeight*.65)
        main.parentElement.scrollIntoView({block:"start"});
    }
  }
  panel.addEventListener("click",e=>{
    const product=e.target.closest("[data-product]");
    if (product && product.getAttribute("aria-pressed")!=="true") {
      const url=new URL(location.href);
      url.searchParams.set("product",product.dataset.product);
      url.searchParams.delete("group");
      url.searchParams.delete("report");
      url.searchParams.delete("field");
      url.searchParams.delete("section");
      history.replaceState(history.state,"",url);
      const next=record(data,change,previous);
      panel.replaceWith(next);
      next.querySelector('[data-product][aria-pressed="true"]')?.focus({preventScroll:true});
      document.querySelector("#announcement").textContent="Showing "+next.querySelector(".rx-origin").textContent;
      return;
    }
    const btn = e.target.closest("[data-section]");
    if (btn?.dataset.reportId) {
      const url=new URL(location.href);
      url.searchParams.set("report",btn.dataset.reportId);
      history.replaceState(history.state,"",url);
    }
    if (btn) show(btn.dataset.section,true,btn.dataset.field,btn.dataset.topic,btn.dataset.word);
    if (e.target.closest("[data-previous]")) history.back();
  });
  dropdown?.addEventListener("change",()=>show(dropdown.value));
  const section = new URLSearchParams(location.search).get("section");
  show(jump(section) ? section : initial,false,new URLSearchParams(location.search).get("field"));
  return panel;
}

export function createAtlas(screen) {
  const meds = screen === "medicine";
  const page = document.createElement("div");
  const params = new URLSearchParams(location.search);
  page.className = meds ? "atlas" : "atlas main-atlas";
  const title = meds ? "Medicine reference" : "Explore medical evidence";
  const subtitle = meds ? "Find a medicine, check a label or connect two terms with +" : "Trace a finding or connect two terms with +";
  page.innerHTML = `<header class="browse-head"><h1>${title}</h1><p>${subtitle}</p></header>
    <form class="atlas-search" role="search">${searchIcon}
      <input type="search" aria-label="Search the graph" autocomplete="off" placeholder="${meds ? "Ingredient, brand, strength or Indian pack code" : "Try cough + fever"}" maxlength="12000" required minlength="2">
      <button>Search</button></form>
    <div class="atlas-status" role="status"></div><div class="atlas-output"></div>`;
  const form = page.querySelector("form"), box = form.querySelector("input"), output = page.querySelector(".atlas-output"), status = page.querySelector(".atlas-status");
  let pending, timer, token = 0, active;
  function stop() { pending?.abort(); clearTimeout(timer); pending = new AbortController(); return ++token; }
  function start(useParams=false) {
    stop();
    page.classList.remove("has-record");
    status.textContent = "";
    if (!meds) {
      const pairs = ["Double vision + myasthenia gravis","Jaundice",...(teaching ? [] : ["Isotretinoin","Aspirin + rash"])];
      output.innerHTML = `<div class="pair-shortcuts"><span>Try</span>${pairs.map(text=>`<button data-pair="${esc(text)}">${esc(text)}</button>`).join("")}</div>`;
      output.append(comparison(useParams ? params : new URLSearchParams()));
      return;
    }
    output.innerHTML = `<div class="pair-shortcuts"><span>Try</span>${["Isotretinoin","Paracetamol","Paracetamol + rash","PMBI:2111"].map(q=>
      `<button data-pair="${esc(q)}">${esc(q)}</button>`).join("")}</div><div data-feature></div><div data-disputes></div><div data-identity></div>`;
    if(!teaching) attachIdentity(output.querySelector("[data-identity]"));
    if(!teaching) attachDisputes(output.querySelector("[data-disputes]"));
    preview("DRUGBANK:DB00982","Isotretinoin",output.querySelector("[data-feature]"),true);
  }
  let recent;
  async function preview(id,q,slot,example=false,product=null) {
    const request=token;
    try {
      const data=await get("connections?id="+encodeURIComponent(id),pending.signal);
      if(request!==token || !slot.isConnected) return;
      recent=data;
      const html=connectionCard(data,q,key=>route(key)+(product?"&product="+encodeURIComponent(product):""),example,product);
      if(html && !slot.contains(document.activeElement)) slot.innerHTML=html;
    } catch {
      // A failed preview must not block the normal record link.
      if (example && request===token) slot.innerHTML=`<a href="${esc(route(id))}">Explore ${esc(q)} →</a>`;
    }
  }
  async function open(id, push=false, requested=null, field=null, product=null, group=null) {
    const request = stop();
    page.classList.add("has-record");
    status.textContent = "Following links in Relate…";
    output.replaceChildren();
    try {
      const data = recent?.subject.id===id ? recent : await get("connections?id="+encodeURIComponent(id),pending.signal);
      if (token !== request || !page.isConnected) return;
      const s = data.subject;
      const old = history.state || {};
      const from = push ? active || (box.value ? "Search results" : title) : old.from;
      const dest = new URL(route(s.id),location.origin);
      const selectedSection=requested || (!push && params.get("section"));
      const groupId=group || (!push && params.get("group"));
      if (groupId && (!selectedSection || selectedSection==="grouped")) dest.searchParams.set("group",groupId);
      if (!push && params.has("report") && (!selectedSection || selectedSection==="reactions")) dest.searchParams.set("report",params.get("report"));
      if (selectedSection && data.sections.some(g=>g.key===selectedSection || (selectedSection==="follow" && g.key==="diseases"))) dest.searchParams.set("section",selectedSection);
      const targetField=field || (!push && params.get("field"));
      if (product) dest.searchParams.set("product",product);
      else if (!push && params.has("product")) dest.searchParams.set("product",params.get("product"));
      if(targetField && data.sections.some(g=>g.key==="label" && (!dest.searchParams.has("product") ||
        [g,...(g.variants || [])].some(v=>v.label?.id===dest.searchParams.get("product"))))) dest.searchParams.set("field",targetField);
      if (push) history.pushState({from},"",dest); else history.replaceState({...old,from},"",dest);
      const newView = dest.searchParams.get("view");
      document.body.dataset.screen = newView;
      page.classList.toggle("main-atlas",newView!=="medicine");
      for (const b of document.querySelectorAll(".desk-nav button")) {
        if (b.dataset.screen === newView) b.setAttribute("aria-current","page");
        else b.removeAttribute("aria-current");
      }
      document.title = display(s.name)+" · MedGraph";
      active = display(s.name);
      status.textContent = requested && !dest.searchParams.has("section")
        ? "No linked source for " + (captions[requested] || requested).toLowerCase() + " on this record. Showing other available connections."
        : "";
      box.value = "";
      box.placeholder = "Search again…";
      output.replaceChildren(record(data, key=>open(key,true), from));
      if (push) window.scrollTo(0,0);
      if (selectedSection && selectedSection!=="label" && dest.searchParams.has("section") && !targetField) {
        const focus=selectedSection==="indications" && output.querySelector(".prime-flag");
        if(focus)focus.open=true;
        (focus||output.querySelector(".record-main"))?.scrollIntoView({block:"start"});
      }
      document.querySelector("#announcement").textContent = display(s.name)+" loaded";
    } catch(e) {
      if (token===request) status.textContent = e.message;
    }
  }
  async function search(auto = false, offset = 0) {
    const q = box.value.trim(), request = stop();
    if (q.length < 2) return start();
    active = null;
    page.classList.remove("has-record");
    if (!offset) output.replaceChildren();
    status.textContent = "Searching the graph…";
    try {
      const data = await get("search?"+new URLSearchParams({q,offset}),pending.signal);
      if (request !== token || !page.isConnected) return;
      if (data.exact && !offset && auto) return open(data.exact,false,data.section,null,data.product);
      const subjects = data.subjects, packs = data.packs;
      const results = [...subjects,...packs].sort((a,b)=>Number(b.id===data.exact)-Number(a.id===data.exact));
      status.textContent = !results.length ? (teaching ? "No match in this edition. Try a symptom, condition or Wikidata ID." : "No match. Try a shorter name, ingredient or code.") :
        data.spelling ? "Similar spellings · Check the name before selecting." :
        join(subjects.length && subjects.length+" suggested records",data.total && number(data.total)+" pack listings");
      if (!offset) {
        const exact = subjects.find(s=>s.id===data.exact && ["medicine","finding","disease"].includes(s.type));
        if(exact) {
          const others=subjects.filter(s=>s!==exact);
          status.textContent="Exact match · "+names[exact.type];
          output.innerHTML=`<div data-preview>${searchRow(exact)}</div>
            ${others.length?`<p class="micro result-group">Other name matches</p>${others.map(searchRow).join("")}`:""}
            ${packs.length?`<p class="micro result-group">Matching pack names · ${number(data.total)}</p>${packs.map(searchRow).join("")}`:""}`;
          preview(exact.id,q,output.querySelector("[data-preview]"),false,exact.product);
        } else output.innerHTML = results.map(searchRow).join("");
        if (!results.length) output.innerHTML = teaching ? '<a href="/?view=explorer&amp;term=HP%3A0000651">Try double vision →</a>' : '<a class="desk-link" href="/?view=case">Search a question or paste case notes →</a>';
      } else output.insertAdjacentHTML("beforeend",packs.map(searchRow).join(""));
      output.querySelector("[data-next-page]")?.remove();
      if (offset+packs.length < data.total) {
        output.insertAdjacentHTML("beforeend",'<button class="desk-answer" data-next-page>More packs</button>');
        output.querySelector("[data-next-page]").onclick = () => search(false,offset+packs.length);
      }
    } catch(e) { if (token===request) status.textContent = e.message; }
  }
  page.addEventListener("click",e=>{
    const pair=e.target.closest("[data-pair]");
    if (pair) {box.value=pair.dataset.pair; investigate(); return;}
    const a=e.target.closest('a[href^="/?"]');
    if (!a || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const id = new URL(a.href).searchParams.get("term");
    if (id) { e.preventDefault(); const dest=new URL(a.href).searchParams; open(id,true,dest.get("section"),dest.get("field"),dest.get("product"),dest.get("group")); }
  });
  async function post(path,body,signal) {
    const res = await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal});
    const data = await res.json();
    if (!res.ok) throw Error(data.error);
    return data;
  }
  async function investigate() {
    const text=box.value.trim(), request=stop();
    if (text.length<2) return start();
    page.classList.remove("has-record");
    output.replaceChildren();
    status.textContent = "Looking up the terms and their source paths…";
    try {
      const data=await post("/api/ask",{text},pending.signal);
      if (request!==token || !page.isConnected) return;
      status.textContent="";
      if (data.kind==="record") return open(data.id,true,data.section,data.field,data.product);
      if (data.kind==="connections") {
        const ids=data.entities.map(e=>e.id);
        if (ids.length>=2 && ids.every(id=>id.startsWith("HP:"))) {
          const params=new URLSearchParams({view:"explorer",compare:ids.join(",")});
          history.pushState({},"","/?"+params);
          output.append(comparison(params));
          const more = document.createElement("details");
          more.className = "all-paths";
          more.innerHTML = "<summary>Other sources and paths</summary>";
          more.append(pathsPanel(data));
          output.append(more);
        } else output.replaceChildren(pathsPanel(data));
      }
      else if (data.kind==="case" && teaching) {
        const present=data.data.casePlan.observed.filter(x=>x.value==="yes");
        if (present.length && present.length<=5 && !data.data.evidenceAnswer) {
          status.textContent="Comparing only recognized positive findings in Orphanet. Other details are excluded.";
          output.append(comparison(new URLSearchParams({compare:present.map(x=>x.id).join(",")})));
        } else {
          status.textContent="No supported answer in this teaching file. Try a finding, a condition or two names joined by +.";
          output.innerHTML='<a href="/?view=coverage">See what the file contains →</a>';
        }
      }
      else if (data.kind==="case") output.replaceChildren(createCaseDesk({text,data:data.data}));
      else {
        const results=[...data.subjects,...data.packs];
        status.textContent=results.length ? (data.spelling ? "Similar spellings · Choose a record to inspect." : "Choose the matching record.") : "No source match. Try one term or two names separated by +.";
        output.innerHTML=results.map(searchRow).join("");
        if (data.total>data.packs.length && text.length<=100) return search(false);
      }
    } catch(e) { if(request===token) status.textContent=e.message; }
  }
  form.onsubmit = e=>{ e.preventDefault(); investigate(); };
  box.addEventListener("input",()=>{
    stop();
    const q = box.value.trim();
    const url = new URL(location.href);
    const simple=q.length<=70 && q.split(/\s+/).length<=4 && !/[?+,;]|\b(and|no|not|what|why|where|how|should|is|can|without|versus|with)\b/i.test(q);
    url.search = new URLSearchParams({view:meds?"medicine":"explorer"});
    url.hash = "";
    const state={results:true,search:simple ? q : ""};
    if (active) history.pushState(state,"",url); else history.replaceState(state,"",url);
    active = null;
    if (q.length < 2) return start();
    if (!simple) {
      output.replaceChildren();
      status.textContent="Press Search to inspect the connections.";
      return;
    }
    timer = setTimeout(()=>search(),180);
  });
  const selection=location.hash.match(/^#selection=([a-f0-9]{64})$/);
  if (selection) {
    history.replaceState(null,"","/?view=explorer");
    post("/api/claim",{token:selection[1]}).then(d=>{box.value=d.text;return investigate();}).catch(e=>{status.textContent=e.message;});
  } else if (params.get("term")) open(params.get("term"));
  else if (params.has("q")) { box.value = params.get("q"); search(!history.state?.results); }
  else if(history.state?.search) { box.value=history.state.search; search(); }
  else start(true);
  return page;
}
