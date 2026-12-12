import {esc, number, source} from "./ui.js";

const title = value => value ? value[0].toUpperCase()+value.slice(1) : "";
const total = (n, unit) => number(n) + " " + unit + (n === 1 ? "" : "s");
const headings = {
  findings:"Recorded findings", examples:"Published examples", diseases:"Conditions in this group",
  statements:"Related features", hierarchy:"Broader and narrower terms", coding:"Coding references",
  synthetic:"Simulated cases", mappings:"How this label matches", questions:"Answers in simulated cases",
  guidance:"Guidance and overviews", prevention:"Prevention and risk factors", resources:"Further reading",
  prevalence:"Population estimates", wikidata:"Wikidata links", identity:"Source records",
  labelUses:"Uses in older labels", labelReactions:"Reactions in older labels", medicines:"Medicine links",
};
const descriptions = {
  findings:"Select up to five findings to check whether the same source record lists them together.",
  diseases:"A group link can cover several conditions. Open a condition to see its own evidence.",
  statements:"These links come from the MONDO disease vocabulary.",
  coding:"These codes describe source records. Choosing a code for an individual needs more context.",
  synthetic:"Each label describes simulated cases. Check how the name and code match before following a link.",
  mappings:"A match requires both the name and the code to point to the same disease.",
  questions:"The bars show how often simulated cases answered Yes. They cannot predict a person’s risk.",
  prevalence:"Estimates depend on the measure, population and region. They cannot predict an individual’s risk.",
};
const measures = {
  "Annual incidence":"New cases each year", "Point prevalence":"Cases at a point in time",
  "Lifetime Prevalence":"Cases over a lifetime", "Prevalence at birth":"Cases at birth",
};
const predicates = {
  "disease has feature":"Recorded feature", "disease has major feature":"Major feature",
  "disease has basis in dysfunction of":"Linked to dysfunction of",
};
const recordType = {medicine:"Medicine",disease:"Condition",finding:"Finding",reaction:"Reported term"};
const rankRows = (a,b) => b.count-a.count || a.name.localeCompare(b.name);
const labels = new Set(["labelUses","labelReactions"]);
const documents = new Set(["resources","guidance","prevention"]);
const text = value => String(value || "").toLowerCase();
const sub = content => content ? `<div class="rel-note">${esc(content)}</div>` : "";
const name = value => `<strong class="rel-title">${esc(value)}</strong>`;
const branch = (label,rows) => rows ? `<section class="rel-branch"><h3>${esc(label)}</h3><div>${rows}</div></section>` : "";
const meter = (n,max) => `<progress aria-hidden="true" value="${Number(n)}" max="${Number(max)}"></progress>`;
const external = (item, label) => source(item.url,label) || name(label);

function identityText(group,subject) {
  if (subject.conflict || group.items.some(i=>i.caution))
    return "Two records share a name but point to different Wikidata entries. Their evidence stays separate.";
  if (group.key==="wikidata") {
    if (new Set(group.items.map(i=>i.url)).size===1 && group.items.length>1)
      return "These records point to one Wikidata entry. Product details can still differ.";
    return "Wikidata links records across sources. Open an entry to check which identifiers it lists.";
  }
  return group.items.length>1 && !group.items.some(i=>i.target)
    ? "These sources matched by ingredient name. Formulations can differ."
    : group.description;
}

function compactText(value) {
  if (!value) return "";
  if (value.length<=250) return sub(value);
  const first = value.match(/^.{30,210}?[.!?](?=\s)/s)?.[0] || "";
  return sub(first)+`<details class="rel-long"><summary>Read full summary</summary>${sub(value.slice(first.length).trim())}</details>`;
}

// The same source disease must support every selected positive annotation.
// A missing intersection says nothing about explicit negative annotations.
function commonRecords(items) {
  if (!items.length || items.some(i=>!Array.isArray(i.sourceIds))) return null;
  return items.slice(1).reduce((ids,i)=>ids.filter(id=>i.sourceIds.includes(id)),items[0].sourceIds);
}

export function relatedView(main,group,subject,route,sourceLine,sections=[]) {
  const {key,items}=group;
  if (!Object.hasOwn(headings,key) || !items.length) return false;
  if (key==="diseases" && subject.type!=="group") return false;
  const peers = k => sections.find(g=>g.key===k)?.items || [];
  const archive=labels.has(key), documentList=documents.has(key);
  const find=key==="findings", questions=key==="questions";
  const otherArchive=peers(key==="labelUses"?"labelReactions":"labelUses");
  const shared = archive ? new Map(otherArchive.filter(i=>i.target).map(i=>[i.target.id,i])) : null;
  const overlap = i => shared.has(i.target?.id);
  const canRank = archive && items.every(i=>Number.isFinite(i.count));
  const highest = canRank ? Math.max(...items.map(i=>i.count)) : 0;
  const pins = new Map();
  const link = (target,caption=title(target.name),suffix="") =>
    `<a class="rel-title" href="${esc(route(target.id)+suffix)}">${esc(caption)}&nbsp;<span aria-hidden="true">→</span></a>`;
  const jump = (section,caption) => `<button type="button" class="rel-jump" data-section="${esc(section)}">${esc(caption)} →</button>`;
  const headline = key==="medicines" ? group.title : headings[key];
  let summary = descriptions[key] || "";
  if (archive) {
    const matchedByName = !/^C(?:ID)?\d+$/.test(subject.id);
    summary=`${items[0].source}${matchedByName?" · matched by name":""}. Counts describe archive rows and cannot establish cause or risk.`;
  }
  if (key==="identity" || key==="wikidata") summary=identityText(group,subject);
  if (key==="medicines") summary=group.description;
  const publication = key==="examples" && new Set(items.map(i=>i.detail)).size===1 && items[0].detail;
  if (publication) summary=`${publication} · ${items[0].source}`;
  if (key==="resources") summary=group.description;

  // Keep a small set of relevant filters. No single-option picker.
  const facets = new Map();
  const facet = (label,test) => {
    const count=items.filter(test).length;
    if (count && count<items.length) facets.set(label,{count,test});
  };
  if (find) facet("Multiple records",i=>i.sourceCount>1);
  if (questions) facet("Linked findings",i=>Boolean(i.target));
  if (archive) {
    facet(key==="labelUses" ? "Also reactions" : "Also uses",overlap);
    if (canRank) facet("Multiple rows",i=>i.count>1);
  }
  if (key==="prevalence" || key==="resources" || (key==="examples" && items.length>6)) {
    for(const relation of new Set(items.map(i=>i.relation).filter(Boolean)))
      facet((key==="prevalence" && measures[relation]) || relation,i=>i.relation===relation);
  }
  const options = [...facets].sort((a,b)=>b[1].count-a[1].count);
  const byFacet = options.length>0;
  const search = items.length>7;
  const prompt = find ? "Find a symptom or sign" : questions ? "Find a question" :
    key==="prevalence" ? "Find a region" : archive && subject.type!=="medicine" ? "Find a medicine" :
    archive ? "Find a label term" : documentList ? "Find a title or publisher" : "Find a connection";
  const useSelect = options.length>2 || options.some(([label])=>label.length>20);
  const filters = !byFacet ? "" : useSelect ?
    `<select aria-label="Filter ${esc(headline)}"><option value="">All ${key==="prevalence"?"measures":"topics"}</option>
      ${options.map(([label,{count}],n)=>`<option value="${n}">${esc(label)} (${number(count)})</option>`).join("")}</select>` :
    `<div class="rel-switch"><button type="button" data-facet="" aria-pressed="true">All ${number(items.length)}</button>
      ${options.map(([label,{count}],n)=>`<button type="button" data-facet="${n}" aria-pressed="false">${esc(label)} ${number(count)}</button>`).join("")}</div>`;
  const go = key==="identity" && peers("wikidata").length ? jump("wikidata","Check identifiers") :
    key==="wikidata" && peers("identity").length ? jump("identity","Check the source records") :
    key==="synthetic" && peers("findings").length ? jump("findings","See recorded findings") :
    key==="mappings" && peers("questions").length ? jump("questions","See simulated answers") :
    archive && peers("label").length ? jump("label","Check the product label") : "";
  main.innerHTML=`<section class="rel rel-${esc(key)}">
    <header><h2>${esc(headline)} <small>${number(items.length)}</small></h2>${sub(summary)}${go}</header>
    ${byFacet || search ? `<div class="rel-filter">${filters}${search?`<input type="search" placeholder="${prompt}" aria-label="${prompt}" autocomplete="off">`:""}</div>`:""}
    ${find ? '<div class="rel-selection" hidden></div>' : ""}
    <div class="rel-status" role="status"></div><div class="rel-results" data-items></div>
  </section>`;
  const root = main.querySelector(".rel"), results=root.querySelector(".rel-results");
  const status = root.querySelector(".rel-status"), input=root.querySelector("input"), select=root.querySelector("select");
  let filter="",limit=12;
  const findingButton = item => `<button type="button" data-pin-finding="${esc(item.target.id)}"
    aria-label="Include ${esc(item.name)} in comparison" aria-pressed="false"><span aria-hidden="true">+</span> Add</button>`;
  function article(item,contents,style="") {
    return `<article class="atlas-entry rel-row ${style}${item.caution?" rel-caution":""}"><div class="rel-body">${contents}</div>${sourceLine(item)}</article>`;
  }
  function render(item) {
    const target=item.target, heading=target ? link(target,title(item.name)) : name(title(item.name));
    if (find) return article(item,`<div class="rel-pair"><div>${heading}${sub(item.detail)}</div>${findingButton(item)}</div>`);
    if (key==="hierarchy" || key==="diseases") return article(item,heading);
    if (archive) {
      const detail = canRank ? total(item.count,"row") : item.detail;
      const bar=highest>1 ? meter(item.count,highest) : "";
      const second=shared.get(target?.id);
      const also=second ? sub(`Also in archived ${key==="labelUses"?"reactions":"uses"} · ${second.detail}`) : "";
      const reference=second ? {...item,evidence:second} : item;
      return article(reference,`<div class="rel-pair">${heading}<span class="rel-value">${esc(detail)}</span></div>${bar}${also}`);
    }
    if (questions) return article(item,`${name(item.name)}
      <div class="rel-stat">${meter(item.observedYes,item.trainCases)}<b>${esc(item.relation)}</b></div>
      <div class="rel-detail">${number(item.observedYes)} of ${total(item.trainCases,"case")}
      ${target ? link(target) : ""}</div>`);
    if (key==="prevalence") return article(item,`<div class="rel-pair">${name(item.detail)}<b class="rel-value">${esc(item.name)}</b></div>
      ${sub(measures[item.relation] || item.relation)}`);
    if (key==="coding") {
      if (!item.code) return article(item,heading+sub(item.source+" · "+item.detail));
      const from = item.parentCode ? (item.subcode?"Within ":"Under ")+item.parentCode+(item.subcode?"":" · "+item.parentTitle) : "";
      return article(item,`<div class="rel-code"><b>${esc(item.code)}</b>${name(item.title)}</div>
        ${sub([item.reportable?"Reportable":"Category",item.source,from].filter(Boolean).join(" · "))}`, item.subcode?"rel-subcode":"");
    }
    if (documentList) {
      return article(item,`<div class="rel-doc">${external(item,item.name)}</div>
        ${sub([item.source,item.relation].filter(Boolean).join(" · "))}
        ${item.via ? `<div class="rel-detail">For ${link(item.via)}</div>` : compactText(item.detail)}`);
    }
    if (key==="examples") {
      const mapped = target && text(target.name)!==text(item.name) ? sub("Linked term · "+target.name) : "";
      return article(item,heading+mapped+(publication?"":sub(item.detail)));
    }
    if (key==="statements") return article(item,heading+sub(predicates[item.relation] || title(item.relation)));
    if (key==="identity") {
      const kind=target ? recordType[target.type] : "";
      if (target) return article(item,heading+sub([kind,item.source,item.relation].filter(Boolean).join(" · "))+sub(item.detail));
      const entries=item.source==="RxNorm" ? [["label","US label"],["packs","Indian packs"],["reactions","FDA reports"]] :
        item.source==="PrimeKG" ? [["indications","Research uses"],["contraindications","Research cautions"],["grouped","Disease groups"],["offLabel","Off-label links"]] : [];
      const links=entries.filter(([k])=>peers(k).length).map(([k,label])=>jump(k,label)).join("");
      const sourceItem=item.detail ? {...item,locator:item.locator+" · "+item.detail} : item;
      return article(sourceItem,name(item.source)+sub(item.relation)+
        (links ? `<div class="rel-links">${links}</div>` : ""));
    }
    if (key==="wikidata") {
      const system=item.name.match(/^(.+) · (Q\d+)$/);
      const record=system ? {...item,locator:system[2]+" · "+item.locator} : item;
      const caption=system ? "Wikidata entry for "+system[1] : item.name;
      return article(record,`<div class="rel-doc">${external(item,caption)}</div>
        ${target ? `${sub(item.relation)}<div class="rel-detail">${link(target,`Open ${target.name}`)}</div>` : ""}`);
    }
    if (key==="medicines") {
      if (subject.type==="pack") return article(item,heading+sub(item.relation));
      return article(item,name(item.name)+sub(item.relation)+compactText(item.detail)+(target?link(target):""));
    }
    const detail=key==="synthetic" && item.relation==="Name and code agree" ? link(target,"See training questions","&section=questions") : "";
    return article(item,heading+sub(item.relation)+sub(item.detail)+detail);
  }

  const selected = root.querySelector(".rel-selection");
  const byId = find ? new Map(items.map(i=>[i.target.id,i])) : null;
  function paintPins() {
    if (!find) return;
    const chosen=[...pins.values()], records=commonRecords(chosen);
    selected.hidden=!chosen.length;
    const url=new URLSearchParams({view:"explorer",compare:[...pins.keys()].join(",")});
    let evidence="";
    if (chosen.length>1 && records) evidence=records.length
      ? total(records.length,"source record")+(records.length===1?" lists ":" list ")+(chosen.length===2?"both findings.":"all selected findings.")
      : "No record lists all of these findings here. Unlisted findings remain unknown.";
    selected.innerHTML=`<div class="rel-pins">${chosen.map(item=>`<button type="button" data-pin-finding="${esc(item.target.id)}"
      aria-label="Remove ${esc(item.name)}">${esc(item.name)} ×</button>`).join("")}</div>
      <div class="rel-status" aria-live="polite">${esc(evidence)}${chosen.length===5?" Five selected. Remove one to add another.":""}</div>
      ${chosen.length>1 && records?.length ? `<details class="rel-ids"><summary>Shared source IDs</summary>${esc(records.join(" · "))}</details>` : ""}
      <a class="rel-check" href="/?${esc(url)}">Check across Orphanet →</a>`;
    for(const button of results.querySelectorAll("[data-pin-finding]")){
      const pinned=pins.has(button.dataset.pinFinding);
      button.setAttribute("aria-pressed",String(pinned));
      button.disabled=!pinned && chosen.length===5;
      button.textContent=pinned ? "✓ Added" : "+ Add";
    }
  }
  const sorted = canRank ? [...items].sort(rankRows) : items;
  function paint() {
    const parts=text(input?.value).trim().split(/\s+/).filter(Boolean);
    const test=options[filter]?.[1]?.test;
    const matches = sorted.filter(item=>{
      if (test && !test(item)) return false;
      if (!parts.length) return true;
      const row=text([item.name,item.target?.name,item.relation,item.detail,item.source,item.via?.name].join(" "));
      return parts.every(term=>row.includes(term));
    });
    const visible=matches.slice(0,limit);
    status.textContent=matches.length<items.length ? `${number(matches.length)} of ${number(items.length)} match` : "";
    const rows = batch => batch.map(render).join("");
    if (!matches.length) {
      results.innerHTML='<div class="rel-empty">No matching records. <button type="button" data-rel-reset>Clear filters</button></div>';
    } else if (key==="hierarchy") {
      const broader=visible.filter(i=>i.relation==="Broader term");
      const narrower=visible.filter(i=>i.relation!=="Broader term");
      results.innerHTML=branch("Broader",rows(broader))+`<div class="rel-center">${esc(title(subject.name))}</div>`+branch("More specific",rows(narrower));
    } else if (key==="examples" || key==="diseases" || (key==="identity" && !items.some(i=>i.target))) {
      const clusters=new Map();
      for (const item of visible) {
        const heading=key==="examples" ? item.relation : title(subject.name);
        if(!clusters.has(heading)) clusters.set(heading,[]);
        clusters.get(heading).push(item);
      }
      results.innerHTML=[...clusters].map(([label,batch])=>branch(label,rows(batch))).join("");
    } else results.innerHTML=rows(visible);
    if (matches.length>limit) results.insertAdjacentHTML("beforeend",
      `<button type="button" class="rel-more" data-more-items>Show more · ${number(matches.length-limit)} remaining</button>`);
    paintPins();
  }
  function choose(value) {
    filter=value;
    if(select)select.value=value;
    limit=12;
    for (const b of root.querySelectorAll("[data-facet]")) b.setAttribute("aria-pressed",String(value===b.dataset.facet));
    paint();
  }
  input?.addEventListener("input",()=>choose(filter));
  select?.addEventListener("change",()=>choose(select.value));
  root.addEventListener("click",event=>{
    const button=event.target.closest("button");
    if(!button) return;
    const id=button.dataset.pinFinding;
    if (id && byId?.has(id)) {
      const fromSelection=selected.contains(button);
      if (pins.has(id)) pins.delete(id);
      else if (pins.size<5) pins.set(id,byId.get(id));
      paintPins();
      if(fromSelection) (selected.querySelector("button") || input || results.querySelector("[data-pin-finding]"))?.focus();
    }
    if ("facet" in button.dataset) choose(button.dataset.facet);
    if ("relReset" in button.dataset) {
      if(input) input.value="";
      choose("");
      (input || select || root.querySelector("[data-facet]"))?.focus();
    }
    if ("moreItems" in button.dataset) {
      const previous=limit;
      limit+=24;
      paint();
      results.querySelectorAll(".rel-row")[previous]?.querySelector("a,summary,button")?.focus({preventScroll:true});
    }
  });
  paint();
  return true;
}
