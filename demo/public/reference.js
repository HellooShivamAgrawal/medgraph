import {indication,warningLine,dosageGrid,cautions,effects,checks,dosageTopics,regimen,sectionBrief,labelClass} from "./highlights.js";
import {queryView} from "./query-view.js";
import {esc, number, source} from "./ui.js";

const text = value => (value ?? "").replaceAll("\u200b","").replace(/\s+/g," ").trim();
const title = s => s ? s.charAt(0).toUpperCase()+s.slice(1) : "";
const routeName = route => title(route?.toLowerCase());
const categories = {single:"Single ingredient",combination:"Combination",unknown:"Not classified"};
export const composition = p => categories[p.composition] || categories.unknown;
export const fields = {
  indications_and_usage:"Uses", boxed_warning:"Boxed warning", contraindications:"Contraindications",
  dosage_and_administration:"Dosage and administration", adverse_reactions:"Side effects",
  drug_interactions:"Drug interactions", pediatric_use:"Pediatric use", pregnancy:"Pregnancy",
  warnings_and_cautions:"Warnings and precautions", warnings:"Warnings",
  monitoring:"Monitoring", laboratory_tests:"Laboratory tests", dosage_forms_and_strengths:"Forms and strengths",
  mechanism_of_action:"How it works", use_in_specific_populations:"Special populations",
  active_ingredient:"Active ingredient", purpose:"Purpose", uses:"Uses", directions:"Directions", do_not_use:"Do not use",
  ask_doctor:"Ask a doctor", ask_doctor_or_pharmacist:"Ask a doctor or pharmacist", stop_use:"When to stop",
  when_using:"During use", pregnancy_or_breast_feeding:"Pregnancy or breastfeeding", other_safety_information:"Other safety information",
  keep_out_of_reach_of_children:"Keep out of reach of children", overdosage:"Overdose", storage_and_handling:"Storage",
};
const otc = g => g.label?.productType?.includes("OTC");
const priority = ["dosage_and_administration","pediatric_use","contraindications","adverse_reactions","drug_interactions","pregnancy",
  "warnings_and_cautions","warnings","monitoring","laboratory_tests","dosage_forms_and_strengths","mechanism_of_action","use_in_specific_populations","indications_and_usage","boxed_warning"];
const fieldOf = item => item.field || ({'Indications and usage':'indications_and_usage','Boxed warning':'boxed_warning','Contraindications':'contraindications'})[item.name];
const sections = g => g.items.filter(i=>!fieldOf(i)?.endsWith("_table"));
export const countSection = g => number(g.key==="label" ? sections(g).length : g.items.length);
const find = (g,field) => g?.items.find(i=>fieldOf(i)===field);
const short = (s,limit=230) => s.length <= limit ? s : s.slice(0,limit).replace(/\s+\S*$/,"")+"…";
const aliases = subject => subject.aliases?.map(a=>a.alias).join(" · ") || "";
const fullTitle = (s,q) => s.aliases?.find(a=>a.alias.toLowerCase()===q?.toLowerCase())?.alias || title(s.name);

// All destinations are real graph sections. A textual search suggestion
// outside this group does not imply that the records are linked.
export function connectionCard(data, q, route, example=false, product=null) {
  const {subject:s,sections:groups} = data;
  const group = key=>groups.find(g=>g.key===key);
  const medicine = s.type==="medicine", finding=s.type==="finding";
  const options = medicine ? ["label","packs","indications","reactions","labelReactions","offLabel","identity"]
    : finding ? ["diseases","medicines","reactions","guidance","coding","examples","hierarchy"]
    : ["findings","statements","indications","guidance","coding","prevalence","hierarchy"];
  const paths = options.map(group).filter(Boolean).slice(0,3);
  if (!paths.length) return "";
  const labels = {label:"US label",packs:"Indian packs",indications:"PrimeKG research",reactions:"FDA reports",
    diseases:"Conditions",findings:"Findings",medicines:"Label warnings",guidance:"Guidance",statements:"Ontology links",
    identity:"Source records", coding:"Coding"};
  const label=group("label");
  const focus = (product && [label,...(label?.variants||[])].find(g=>g?.label?.id===product)?.label.brand) || fullTitle(s,q);
  const alt = focus!==title(s.name) ? title(s.name) : aliases(s);
  const branch = g => {
    const linkKey = g.key==="diseases" && finding ? "follow" : g.key;
    const items=g.items;
    let note=title(items[0].name);
    if(g.key==="packs") note=Object.keys(categories).map(k=>{
      const n=items.filter(i=>i.pack?.composition===k).length;
      return n ? n+" "+({unknown:"unclassified",single:"single",combination:"combination"})[k] : "";
    }).filter(Boolean).join(" · ");
    if(g.key==="label") note=g.variants?.length ? [...new Set([g,...g.variants].map(v=>routeName(v.label.route)))].join(" & ")+" · "+(1+g.variants.length)+" products" : [routeName(g.label?.route),find(g,"dosage_and_administration")?"Dose & safety":"Uses & safety"].filter(Boolean).join(" · ");
    if(g.key==="indications" && items[0].caution) note="Review disputed link";
    if(g.key==="reactions") note=medicine?"Reported terms":"Medicines mentioned";
    return `<a href="${esc(route(s.id))}&amp;section=${linkKey}"><span><b>${esc(labels[g.key] || g.title)}</b><small>${esc(short(note,48))}</small></span>
      <span class="branch-count">${g.key==="label" && g.variants?.length ? "" : countSection(g)} <i aria-hidden="true">→</i></span></a>`;
  };
  return `<div class="match-tree">
    <a class="${example?"featured-hit":"atlas-hit"}" href="${esc(route(s.id))}"><span class="micro">${example?"Explore a medicine":medicine?"Medicine":finding?"Finding":"Condition"}</span>
      <strong>${esc(focus)}</strong>${alt?`<small>${esc(alt)}</small>`:""}<span class="open-match">Open record <b>→</b></span></a>
    <div class="match-branches">${paths.map(branch).join("")}</div>
  </div>`;
}

export function packChooser(items) {
  const filters = Object.keys(categories).filter(k=>items.some(i=>i.pack.composition===k));
  if(filters.length < 2) return "";
  return `<div class="pack-switch" role="group" aria-label="Filter by composition">
    <button data-composition="" aria-pressed="true">All ${items.length}</button>${filters.map(k=>
      `<button data-composition="${k}" aria-pressed="false">${categories[k]} ${items.filter(i=>i.pack.composition===k).length}</button>`).join("")}</div>`;
}

function clean(item) {
  return text(item.detail).replace(/^(?:\d{1,2}(?:\.\d{1,2})?\.?\s+)?(?:INDICATIONS (?:AND|&) USAGE|ADVERSE REACTIONS|CONTRAINDICATIONS|DOSAGE (?:AND|&) ADMINISTRATION|DOSAGE FORMS (?:AND|&) STRENGTHS?|WARNINGS AND PRECAUTIONS|USE IN SPECIFIC POPULATIONS|Pediatric Use|MECHANISM OF ACTION|DRUG INTERACTIONS)\s+/i,"");
}
function linkedText(s,item,route) {
  const links=[];
  for(const term of item?.mentions || []) {
    const i=s.toLowerCase().indexOf(term.name.toLowerCase()), end=i+term.name.length;
    if (i<0 || /[\p{L}\p{N}-]/u.test((s[i-1]||"")+(s[end]||"")) || links.some(l=>l.i<end && l.end>i)) continue;
    links.push({i,end,term});
  }
  let markup="",cursor=0;
  for(const {i,end,term} of links.sort((a,b)=>a.i-b.i)) {
    markup+=esc(s.slice(cursor,i))+`<a href="${esc(route(term.id))}" title="Open ${term.type==="disease"?"condition":"finding"} · ${esc(term.name)}">${esc(s.slice(i,end))}</a>`;
    cursor=end;
  }
  return markup+esc(s.slice(cursor));
}

// Keep links and source controls in the expanded body, outside <summary>.
function summaryText(item) {
  const key=fieldOf(item);
  const {schedule,rows,note,topics}=sectionBrief(key,clean(item));
  const pairs=(items,cls)=>`<span class="${cls}">${items.map(([label,value])=>
    `<span><b>${esc(label)}</b><span>${esc(value)}</span></span>`).join("")}</span>`;
  const terms=topics || item.mentions?.slice(0,4).map(m=>title(m.name));
  const guide=!note && !schedule && !rows && terms?.length;
  return (schedule?pairs(schedule,"rx-schedule"):"")+(rows?pairs(rows,"rx-age"):"")+
    (note?`<span class="rx-brief${key==="adverse_reactions"?" rx-highlight":""}">${esc(note)}</span>`:"")+
    (guide?`<span class="rx-brief rx-guide"><b>In this section</b> ${esc(terms.join(" · "))}</span>`:"");
}
export function productSwitch(group, selected) {
  if(!group?.variants?.length) return "";
  const products=[group,...group.variants];
  const choices=products.map(g=>{
    const p=g.label;
    return `<button type="button" data-product="${esc(p.id)}" aria-pressed="${selected.label.id===p.id}">
      <strong>${esc(p.brand)} · ${esc(routeName(p.route))}</strong>
      <small>${otc(g)?"OTC":"Rx"} · ${esc(p.manufacturer)}</small></button>`;
  });
  const excerpts=products.map(g=>find(g,"dosage_and_administration")?.detail?.match(/\b(?:with or without meals|with food)\b/i)?.[0]);
  // Compare only wording that occurs in both cited product directions.
  const comparison=excerpts.every(Boolean) && new Set(excerpts).size>1 && new Set(products.map(g=>g.label.route)).size===1;
  return `<div class="product-label">Choose a US product</div><div class="rx-switch" role="group" aria-label="Choose the US product">${choices.join("")}</div>
    ${comparison?`<details class="rx-compare"><summary>Compare food instructions</summary>
      <p>Each label gives instructions for its own formulation. Under Dosage and administration the wording differs.</p>
      ${products.map((g,i)=>`<div><span>${source(find(g,"dosage_and_administration").url,g.label.brand)}</span><b>“${esc(excerpts[i])}”</b></div>`).join("")}
    </details>`:""}`;
}
export function labelHeader(group, packs, route) {
  const product=group.label, use=find(group,"indications_and_usage") || find(group,"uses") || find(group,"purpose");
  const warning=find(group,"boxed_warning") || (otc(group) && find(group,"warnings"));
  const caution=warning && text(warning.detail).replace(/^(?:BOXED )?WARNINGS?\b[: ]*/i,"");
  const referral=caution && /^(?:\(?see\s+warnings|\(?see\s+full prescribing)/i.test(caution) && find(group,"warnings_and_cautions");
  const active=find(group,"active_ingredient"), dose=find(group,"dosage_and_administration");
  const pediatric=find(group,"pediatric_use"), mechanism=find(group,"mechanism_of_action");
  const drugClass=mechanism && labelClass(clean(mechanism),product?.brand);
  const ages=pediatric && sectionBrief("pediatric_use",clean(pediatric)).headline;
  const adverse=find(group,"adverse_reactions"),contra=find(group,"contraindications") || find(group,"do_not_use");
  const grid=dose ? dosageGrid(regimen(clean(dose))) : [];
  const directions=dose || find(group,"directions");
  const topics=directions && !grid.length ? dosageTopics.map(([name,pattern],i)=>
    pattern.test(directions.detail) ? `<button data-section="label" data-field="${fieldOf(directions)}" data-topic="${i}">${esc(name)} ↗</button>` : "").join("") : "";
  const indicationText=use && indication(clean(use));
  const linkedNames=use?.mentions?.slice(0,3).map(m=>title(m.name)).join(" · ");
  const labelText=indicationText?.title || linkedNames || "Indications and limitations";
  const field=(k,label,content,cls="")=>`<button class="rx-fact ${cls}" data-section="label" data-field="${k}">
    <span>${esc(label)} <i>↗</i></span><b>${esc(content)}</b></button>`;
  const common=adverse && effects(clean(adverse));
  const labs=find(group,"laboratory_tests");
  const monitoring=labs || dose;
  const tests=monitoring && checks(clean(monitoring));
  const avoid=contra && cautions(clean(contra));
  const productLine=product ? [routeName(product.route),group.variants?.length?"v"+product.version:product.manufacturer,product.date].filter(Boolean).join(" · ") : group.items[0].relation;
  const actions = ["dosage_and_administration","directions","adverse_reactions","contraindications","drug_interactions","pediatric_use","do_not_use","active_ingredient"];
  return `<div class="label-intro">
    <div class="rx-origin"><b>US ${otc(group)?"OTC":"label"}</b>
      ${drugClass?`<button data-section="label" data-field="mechanism_of_action">${drugClass} ↗</button>`:""}
      <span>${esc(productLine)}</span> ${source(group.items[0].url,"DailyMed")}</div>
    <div class="rx-glance">
      ${use ? `<div class="rx-purpose"><p>${!indicationText && linkedNames?"Mentioned in uses · ":""}${linkedText(labelText,use,route)} <button data-section="label" data-field="${fieldOf(use)}">Uses ↗</button></p>
        ${indicationText?.scope?`<small>${esc(title(indicationText.scope))}</small>`:""}</div>`:""}
      ${active?`<p class="rx-active">${esc(text(active.detail).replace(/^drug facts\s*/i,""))}</p>`:""}
      ${warning ? `<button class="rx-warning" data-section="label" data-field="${referral?"warnings_and_cautions":fieldOf(warning)}">
        <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M10 4q2-3 4 0l8 14q1 3-2 3H4q-3 0-2-3Z"/><path d="M12 8v6m0 2v2"/></svg>
        <span><b>${otc(group)?"Warning":"Boxed warning"}</b> ${esc(warningLine(referral?clean(referral):caution))}</span><span>↗</span></button>`:""}
      ${grid.length ? `<button class="rx-dose" data-section="label" data-field="dosage_and_administration">
        ${grid.map(([label,value])=>`<span>${esc(label)}<b>${esc(value)}</b></span>`).join("")}
        <i aria-hidden="true">↗</i></button>`:""}
      ${ages ? `<button class="rx-age-link" data-section="label" data-field="pediatric_use">
        <b>Pediatric use ↗</b><span>${esc(ages)}</span></button>` : ""}
      ${topics?`<div class="rx-topics"><strong>Find in ${dose?"dosage":"directions"}</strong>${topics}</div>`:""}
      <div class="rx-facts">
        ${common ? field("adverse_reactions","Common effects · examples",common):""}
        ${avoid ? field(fieldOf(contra),otc(group)?"Do not use":"Contraindications",avoid):""}
        ${tests && tests.includes(" · ") ? field(fieldOf(monitoring),"Checks in the label",tests):""}
      </div>
    </div>
    <div class="quick-routes">${actions.filter(k=>find(group,k)).map(k=>
      `<button data-section="label" data-field="${k}">${k==="dosage_and_administration"?(otc(group)?"Directions":"Dosage"):fields[k]}</button>`).join("")}
      ${packs ? `<button data-section="packs">Indian packs · ${packs.items.length} →</button>`:""}</div>
  </div>`;
}
export function identifiers(s) {
  return (s.aliases || []).map(a=>`<div>${esc(a.alias)} · ${source(a.url,a.source)} · ${esc(a.locator)}</div>`).join("");
}
export const alternateNames = s => aliases(s) ? `<div class="rx-alias">Also called <b>${esc(aliases(s))}</b></div>` : "";

function readableText(item,route) {
  const paragraphs=clean(item).replace(/\s(?=\d{1,2}\.\d{1,2}\s+[A-Z][a-z]{2,}\b)/g,"\n");
  return paragraphs.split("\n").flatMap(p=>{
    const chunks=[];
    for (const sentence of p.split(/(?<=[.?!])\s+(?=[A-Z])/)) {
      if (!chunks.length || chunks.at(-1).length+sentence.length>420) chunks.push(sentence);
      else chunks[chunks.length-1]+=" "+sentence;
    }
    return chunks;
  }).map(p=>`<p>${linkedText(p,item,route).replace(/^(\d{1,2}\.\d{1,2}) /,'<b class="rx-numeral">$1</b> ')}</p>`).join("");
}

// Never inject source XML. Rebuild only the row and cell structure.
function tableText(raw) {
  const doc = new DOMParser().parseFromString("<root>"+raw+"</root>","application/xml");
  if(doc.querySelector("parsererror") || !doc.querySelector("tr")) return "<p>Check the table in the linked product label.</p>";
  const span = (el,attr) => Math.min(Math.max(1,parseInt(el.getAttribute(attr),10)||1),100);
  return [...doc.querySelectorAll("table")].map(t=>`<div class="rx-table" tabindex="0"><table>${[...t.querySelectorAll("tr")].map(row=>
    `<tr>${[...row.children].filter(c=>["td","th"].includes(c.localName)).map(c=>
      `<td colspan="${span(c,"colspan")}" rowspan="${span(c,"rowspan")}">${esc(c.textContent)}</td>`).join("")}</tr>`).join("")}</table></div>`).join("");
}
function verifyButton(body, item, product) {
  if(!product) return;
  const anchor=body.querySelector(".rx-context");
  anchor.insertAdjacentHTML("afterend",`<div class="rx-proof"><button type="button" data-verify>Verify section in Relate →</button><div role="status"></div></div>`);
  const button=body.querySelector("[data-verify]");
  const result=button.nextElementSibling;
  button.onclick=async()=>{
    if(result.querySelector(".query-view")) {
      result.hidden=!result.hidden;
      button.textContent=result.hidden?"Show verification →":"Hide verification";
      return;
    }
    result.textContent="Reading the original label section…";
    button.disabled=true;
    try{
      const params=new URLSearchParams({ingredient:product.ingredientId,product:product.id,version:product.version,field:item.field});
      const res=await fetch("/api/verify-label?"+params);
      if(!res.ok) throw Error("The live section check is unavailable.");
      const query=await res.json(), row=query.rows[0];
      const agrees=query.rows.length===1 && row.contents.join("\n")===item.detail && row.product===product.id
        && row.version===product.version && row.archive===product.part && row.position===product.record && row.field===item.field;
      result.innerHTML=`<strong>${agrees?"Section matches the stored label":"Could not confirm this section"}</strong>
        ${agrees?`<p>${esc(row.ingredient)} → ${esc(row.brand)} v${esc(row.version)} → ${esc(item.name)}</p>
        <p>${esc(row.archive)} · Record ${esc(row.position)} · ${source(row.source,"openFDA")}</p>
        <small>This compares the complete section text and source location with the local graph. It does not check for newer releases or validate medical decisions.</small>`:""}<div data-query></div>`;
      queryView(result.querySelector("[data-query]"),[{...query,label:"Product → label section",rows:query.rows.length}]);
      button.textContent="Hide verification";
    }catch{
      result.textContent="Couldn’t verify the section. Open DailyMed to check the original product.";
    }finally{button.disabled=false;}
  };
}

function showTopic(body, topic, mention) {
  const [name,pattern]=mention ? [mention.term,new RegExp("(?<![\\p{L}\\p{N}])"+mention.term.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"(?![\\p{L}\\p{N}])","iu")] : dosageTopics[topic];
  const selector=mention?.field.endsWith("_table")?".rx-table td:first-child":".rx-reading p";
  body.querySelector(".rx-steps button:last-child")?.click();
  const targets=[];
  // Walk text nodes only. The original paragraph, including negations and
  // adjacent directions, stays visible in its source context.
  for (const paragraph of body.querySelectorAll(selector)) {
    const walker=document.createTreeWalker(paragraph,NodeFilter.SHOW_TEXT);
    const nodes=[];
    while(walker.nextNode()) nodes.push(walker.currentNode);
    for(const node of nodes){
      const match=pattern.exec(node.data);
      if(!match) continue;
      const found=node.splitText(match.index);
      found.splitText(match[0].length);
      const mark=document.createElement("mark");
      found.replaceWith(mark);
      mark.append(found);
      targets.push(mark);
      break;
    }
  }
  if(!targets.length) return false;
  const bar=document.createElement("div");
  bar.className="rx-steps";
  bar.innerHTML=`<b>${esc(name)}</b><span aria-live="polite"></span>
    <button aria-label="Previous passage">↑</button><button aria-label="Next passage">↓</button><button aria-label="Clear highlights">×</button>`;
  body.prepend(bar);
  const [prev,next,close]=bar.querySelectorAll("button");
  let i=0;
  function jump(n){
    targets[i].classList.remove("current");
    i=(n+targets.length)%targets.length;
    targets[i].classList.add("current");
    bar.querySelector("span").textContent=(i+1)+" / "+targets.length;
    targets[i].scrollIntoView({block:"center"});
  }
  prev.hidden=next.hidden=targets.length===1;
  prev.onclick=()=>jump(i-1);
  next.onclick=()=>jump(i+1);
  close.onclick=()=>{
    bar.remove();
    for (const mark of targets) mark.replaceWith(mark.firstChild);
    body.previousElementSibling.focus({preventScroll:true});
  };
  jump(0);
  (next.hidden ? close : next).focus({preventScroll:true});
  return true;
}

function linkTerms(body,terms,route) {
  if(!terms?.length)return;
  const index=document.createElement("div");
  const ordered=[...terms].sort((a,b)=>a.term.localeCompare(b.term));
  index.className="rx-term-index";
  index.innerHTML=`<label>${number(terms.length)} linked mentions in this label
    <select aria-label="Find a label mention"><option value="">Select a term…</option>${ordered.map((m,i)=>
      `<option value="${i}">${esc(m.term)} · ${m.field.endsWith("_table")?"Table":"Text"}</option>`).join("")}</select></label>
    <div data-term-detail aria-live="polite">Each term links to a finding by exact wording. Check the context, including comparisons and exclusions.</div>`;
  const select=index.querySelector("select");
  const info=index.querySelector("[data-term-detail]");
  const initial=info.innerHTML;
  select.onchange=()=>{
    const m=ordered[select.value];
    if(!m) {info.innerHTML=initial;return;}
    info.innerHTML=`<div class="rx-fragment">${esc(m.before)}<mark>${esc(m.term)}</mark>${esc(m.after)}</div>
      <button type="button">Find in full text ↓</button>
      <a href="${esc(route(m.id))}">Explore ${esc(m.name)} →</a>
      <small>${m.field.endsWith("_table")?"Table":"Section"} ${m.idx+1} · characters ${m.start+1}–${m.end}</small>`;
    info.querySelector("button").onclick=e=>{
      if(!showTopic(body,null,m)) e.currentTarget.textContent="Check the original label for this term";
    };
  };
  body.querySelector(".rx-context").after(index);
}

export function prescription(main, group, route, sourceLine, requested, topic, word) {
  const product=group.label;
  const list=sections(group);
  if(!otc(group)) list.sort((a,b)=>priority.indexOf(fieldOf(a))-priority.indexOf(fieldOf(b)));
  main.innerHTML=`<div class="rx-head"><div><h2>${otc(group)?"Drug facts":"Prescribing information"}</h2><p>${esc(product ? [product.brand,routeName(product.route),"US label v"+product.version].filter(Boolean).join(" · ") : group.items[0].relation)}</p></div>
    ${source(group.items[0].url,"DailyMed")}</div>
    <p class="rx-scope">Highlights from this US product only. Open a section for the full wording and source. Indian packs may differ.</p>
    ${group.formulation ? `<div class="rx-path">
      ${group.formulation.substance?`<span title="${esc(group.formulation.method)}">${esc(group.formulation.substance)} · substance matched</span>`:""}
      ${group.formulation.strengthField?`<button data-section="label" data-field="${esc(group.formulation.strengthField)}">Strength source ↗</button>`:""}
      ${group.formulation.terms.length?`<button data-section="label" data-field="adverse_reactions">${number(group.formulation.terms.length)} linked mentions ↗</button>`:""}</div>`:""}
    <div class="rx-list"></div>`;
  const holder=main.querySelector(".rx-list");
  for(const item of list){
    const key=fieldOf(item), block=document.createElement("details");
    block.className="atlas-entry rx-section";
    block.dataset.rx=key;
    const terms=key==="adverse_reactions" ? group.formulation?.terms : null;
    const mentions = terms?.length ? [] : item.mentions || [];
    const name=otc(group) ? item.name : fields[key]||item.name;
    block.innerHTML=`<summary aria-labelledby="rx-title-${key} rx-action-${key}">
      <strong id="rx-title-${key}">${esc(name)}</strong>
      <span class="rx-disclosure" id="rx-action-${key}"><span>Full text</span><span>Collapse</span>
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m3.5 6 4.5 4.5L12.5 6"/></svg></span>
      ${summaryText(item)}</summary><div class="rx-full"></div>`;
    const show=()=>{
      const body=block.querySelector(".rx-full");
      if(body.hasChildNodes()) return;
      const tables=group.items.filter(i=>i.field===key+"_table");
      const context=product ? [product.brand,routeName(product.route),product.manufacturer].filter(Boolean).join(" · ") : item.relation;
      const warning=find(group,"boxed_warning") || find(group,"warnings");
      body.innerHTML=`<div class="rx-context"><span>${esc(context)} · ${source(item.url,"DailyMed")}</span>
        <button type="button" aria-label="Collapse ${esc(name)}">Close ↑</button></div>
        ${key==="dosage_and_administration" && warning ? `<button class="rx-review" data-section="label" data-field="${fieldOf(warning)}">Review ${esc(warning.name.toLowerCase())} →</button>`:""}
        ${mentions.length ? `<div class="rx-mentions"><span>Terms in this section</span>${mentions.map(m=>`<a href="${esc(route(m.id))}" title="Open ${m.type==="disease"?"condition":"finding"}">${esc(title(m.name))} →</a>`).join("")}</div>`:""}
        ${otc(group) ? tables.map(t=>tableText(t.detail)).join("") : ""}
        <div class="rx-reading">${readableText(item,route)}</div>${otc(group) ? "" : tables.map(t=>tableText(t.detail)).join("")}${sourceLine(item)}`;
      body.querySelector(".rx-context button").onclick=()=>{
        block.open=false;
        const summary=block.querySelector("summary");
        summary.focus({preventScroll:true});
        block.scrollIntoView({block:"start"});
      };
      linkTerms(body,terms,route);
      verifyButton(body,item,product);
    };
    block.addEventListener("toggle",()=>{
      if(block.open) show();
      if (!block.isConnected) return;
      const url=new URL(location.href);
      if(block.open) url.searchParams.set("field",key);
      else if(url.searchParams.get("field")===key) url.searchParams.delete("field");
      history.replaceState(history.state,"",url);
    });
    holder.append(block);
    if(requested===key) {
      show();
      block.open=true;
      requestAnimationFrame(()=>{
        if(!block.isConnected) return;
        block.scrollIntoView({block:"start"});
        block.querySelector("summary").focus({preventScroll:true});
        if(word) showTopic(block.querySelector(".rx-full"),null,{term:word,field:key});
        else if(dosageTopics[topic]) showTopic(block.querySelector(".rx-full"),topic);
      });
    }
  }
  if(requested && !find(group,requested)){
    main.insertAdjacentHTML("afterbegin",`<p class="rx-missing" role="status">No separate ${esc(fields[requested] || "requested section")} in this snapshot. Check the complete product label.</p>`);
  }
}
