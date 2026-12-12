import {esc, number, source} from "./ui.js";
import {queryView, rowCount} from "./query-view.js";
const seeds = {E_52:"Double vision",E_201:"Cough",E_66:"Difficulty breathing",E_91:"Fever",E_45:"Coughing up blood"};
const additionalSubjects = {E_97:"Sore throat",E_103:"Loss of smell",E_214:"Wheezing",E_50:"Increased sweating",E_159:"Loss of consciousness"};
const link = (id,title) => `<a href="/?view=explorer&amp;term=${encodeURIComponent(id)}">${esc(title)} ↗</a>`;
const connectionGroups = [
  {
    id:"findings", title:"Conditions and findings", scope:"HPOA, HPO, MONDO and Orphanet",
    types:{
      ANNOTATED_WITH:"Findings recorded on a source disease",
      EXACT_MATCH:"Disease cross-references to source records",
      DISEASE_IS_A:"Disease taxonomy",
      IS_A:"Finding taxonomy",
      MONDO_DISEASE_RELATION:"Other MONDO disease relationships",
      MONDO_PHENOTYPE_RELATION:"MONDO links from diseases to findings",
      HAS_ESTIMATE:"Published prevalence estimates",
    },
  },
  {
    id:"labels", title:"Medicines, formulations and labels", scope:"RxNorm, DrugBank, US labels and pack catalogs",
    types:{
      RXNORM_CANDIDATE_FOR:"RxNorm and PrimeKG name matches",
      RXNORM_FORM_OF:"Precise forms linked to their RxNorm ingredients",
      HAS_LABEL_SECTION:"Sections in the primary US labels",
      LABEL_NAME_MATCH:"Ingredient names matched to US labels",
      LABEL_VARIANT_MATCH:"Ingredients linked to selected alternate US labels",
      HAS_VARIANT_SECTION:"Sections in selected alternate US labels",
      MENTIONS_INGREDIENT_NAME:"Packs with a recorded ingredient name",
      LISTED_BY:"Pack listings tied to their catalog",
      HAS_FORMULATION:"Products or label editions linked to a formulation",
      CONTAINS_INGREDIENT:"Ingredient links in products and label formulations",
      HAS_STRENGTH_SOURCE:"Formulation strengths linked to a source section",
      HAS_LABEL_REACTION_MENTION:"Reaction terms tied to a label formulation",
      LOCATED_IN_LABEL_SECTION:"Reaction mentions tied to their label section",
      MATCHES_PHENOTYPE_NAME:"Reaction terms with an exact HPO name match",
    },
  },
  {
    id:"safety", title:"Safety reports and medicine research", scope:"FDA AEMS, SIDER and PrimeKG",
    types:{
      REPORTED_WITH_REACTION:"Ingredient and reaction terms co-reported to FDA",
      OBSERVED_IN_RELEASE:"Terms tied to an FDA release",
      INGREDIENT_NAME_MATCH:"Reported ingredient names matched to RxNorm",
      REACTION_TERM_XREF:"FDA reaction term cross-references",
      LABEL_REACTION_MENTION:"Reaction mentions from archived SIDER labels",
      LABEL_INDICATION_MENTION:"Uses mentioned in archived SIDER labels",
      ATC_CODE_IN_SIDER:"Archived medicines linked to ATC classifications",
      PRIMEKG_INDICATION:"Indication links recorded in PrimeKG",
      PRIMEKG_CONTRAINDICATION:"Contraindication links recorded in PrimeKG",
      PRIMEKG_OFF_LABEL_USE:"Off-label use links recorded in PrimeKG",
      PRIMEKG_GROUP_MEMBER:"Conditions assigned to PrimeKG disease groups",
    },
  },
  {
    id:"interview", title:"Interview evidence and mappings", scope:"DDXPlus synthetic cases and reviewed cross-references",
    types:{
      DDX_TRAIN_RATE:"Condition–question counts from training profiles",
      DDX_HAS_EVIDENCE:"Evidence fields declared for synthetic conditions",
      FOLLOW_UP_TO:"Detailed questions linked to their parent question",
      DDX_MATCH:"Reviewed links from synthetic conditions to MONDO",
      ASKS_ABOUT:"Reviewed links from questions to HPO findings",
      LABEL_CANDIDATE:"Disease candidates by the synthetic label name",
      CODE_CANDIDATE:"Disease candidates by the synthetic diagnosis code",
    },
  },
  {
    id:"references", title:"Coding, guidance and further reading", scope:"Indexed public resources and source mappings",
    types:{
      INDEXED_HEALTH_TOPIC:"Conditions linked to MedlinePlus topics",
      LISTS_RESOURCE:"Resources listed for MedlinePlus topics",
      HAS_GENETICS_REFERENCE:"Conditions linked to MedlinePlus Genetics",
      HAS_SUMMARY_SECTION:"Sections of the public topic summaries",
      MONDO_CODE_CROSSREF:"Exact MONDO cross-references to ICD-10-CM",
      PUBLISHED_ALIGNMENT:"Code mappings published by Orphanet",
      HAS_CODE_DETAIL:"ICD-10-CM categories linked to immediate subcodes",
      HAS_CODING_REFERENCE:"Curated coding references",
      HAS_WORKFLOW_PAGE:"Indexed pages from ICMR workflows",
      HAS_REGIMEN_CARD:"Indexed regimen cards from CDC guidance",
    },
  },
  {
    id:"examples", title:"Curated teaching examples", scope:"Selected topics, cases and label excerpts",
    types:{
      HAS_LABEL_ASSERTION:"Manually linked formulation statements",
      DESCRIBES_REACTION:"Manually linked statements describing a reaction",
      SAME_ACTIVE_INGREDIENT:"Reviewed comparisons using a shared ingredient",
      LISTED_IN:"Selected products tied to their source",
      HAS_CONTEXT:"Context attached to a selected statement",
      HAS_TOPIC_REFERENCE:"Curated publications linked to a condition",
      HAS_PUBLIC_FINDING:"Findings extracted for selected public topics",
      HAS_PUBLIC_CONTEXT:"Context extracted for selected public topics",
      HAS_GUIDELINE_REFERENCE:"Selected guideline references",
      HAS_SCOPE_CRITERION:"Population attributes used in scope examples",
      SOURCE_EXAMPLE:"Published examples attached to findings or conditions",
      ABOUT_CONDITION:"Teaching context linked to the indexed condition",
      ILLUSTRATES:"Teaching case linked to its condition",
      ANSWER_SUPPORTED_BY:"Teaching answer tied to a publication",
      FINDINGS_SUPPORTED_BY:"Teaching findings tied to a publication",
    },
  },
  {
    id:"provenance", title:"Identifiers and source records", scope:"Wikidata identifiers and citation paths",
    types:{
      WIKIDATA_ID:"Records with an accepted Wikidata identifier",
      DEFINED_IN:"Records or statements tied to a source release",
      DOCUMENTED_IN:"Context or statements tied to a publication",
    },
  },
];

const files = data => `<details class="file-info" id="coverage-file"><summary>Verify the running file</summary>
  <p><code>${esc(data.bundle)}</code> · ${number(data.bytes)} bytes · SHA-256</p><pre>${esc(data.sha256)}</pre>
  ${data.downloadable ? `<p>${data.starter ? "Download this graph" : "Separate teaching download · medgraph.rl contains the interview and selected disease records. The research edition includes additional medicine datasets with separate reuse terms and stays on the server."}</p>
  <p><a href="/starter/medgraph.rl" download>medgraph.rl ↓</a> · <a href="/starter/manifest.json" download>Manifest ↓</a> · <a href="/starter/SOURCES.md" download>Sources ↓</a> · <a href="/queries/interview-trace.cypher" download>Cypher ↓</a></p>
  <pre>relate query -d medgraph.rl --read-only --mode table &lt; interview-trace.cypher</pre>` : ""}
</details>`;

function coverageOverview(data) {
  const counts = new Map(data.relations.map(row => [row.name, row.count]));
  const links = name => counts.get(name) || 0;
  const records = label => data.nodes.reduce((sum, row) => sum + (row.labels.includes(label) ? row.count : 0), 0);
  const measure = (value, label) => `<li><b>${number(value)}</b> ${label}</li>`;
  const labels = records("USPrescriptionLabel") + records("USLabelVariant");
  const meter = (value, label) => `<div class="coverage-meter"><span>${label}</span>
    <progress aria-label="${label}" value="${value}" max="${labels}"></progress><b>${number(value)}</b></div>`;
  const curated = links("HAS_LABEL_ASSERTION");
  const reactionMentions = links("HAS_LABEL_REACTION_MENTION");
  const interviewLabels = records("SyntheticCondition");
  const evidenceFields = records("Evidence");
  const hasImportedLabels = labels > 0;
  return `<section class="coverage-overview" aria-label="Coverage at a glance">
    <div><h2>Imported records</h2>
      <ul>${measure(links("ANNOTATED_WITH"), "finding annotations")}
        ${hasImportedLabels ? measure(labels, "US product label editions") : measure(records("Disease"), "disease terms")}
        ${reactionMentions ? measure(reactionMentions, "mentions in adverse reaction sections") : ""}</ul>
      ${data.products ? `<p><a href="/?view=medicine&amp;term=DRUGBANK%3ADB00982&amp;field=adverse_reactions">Trace a term to its label →</a></p>` : ""}
    </div>
    <div><h2>Reviewed examples</h2>
      <ul>${curated ? measure(curated, "formulation statements") + measure(links("DESCRIBES_REACTION"), "reviewed reaction links")
        : measure(links("DDX_MATCH"), "reviewed links from synthetic conditions to MONDO") + measure(links("ASKS_ABOUT"), "reviewed links from questions to HPO")}</ul>
      ${curated ? `<p>Terms in comparisons or exclusions also count as mentions. Only individually checked statements appear here.</p>` : ""}
    </div>
    <div><h2>${data.products ? "Links across "+number(labels)+" labels" : "Coverage gaps"}</h2>
      ${data.products ? `${meter(data.products.routed,"Route")}
        ${meter(data.products.withMentions,"Finding")}
        ${meter(data.products.substances,"Ingredient")}
        ${meter(links("HAS_STRENGTH_SOURCE"),"Strength")}
        <p>${number(labels-data.products.substances)} labels lack an exact substance match.</p>`
        : `<p>${hasImportedLabels && !reactionMentions
        ? "US labels have section text. Formulation-specific reaction paths are limited to curated examples in this file."
        : data.starter ? "US labels, medicine research and Indian pack catalogs are part of the research edition."
        : "A catalog ingredient name, a label mention and a curated clinical statement each support a different kind of link."}</p>`}
      ${!data.products && interviewLabels && evidenceFields ? `<p>The interview has ${number(links("DDX_MATCH"))} MONDO links across ${number(interviewLabels)} synthetic labels, and
        ${number(links("ASKS_ABOUT"))} HPO links across ${number(evidenceFields)} evidence definitions.</p>` : ""}
    </div>
  </section>`;
}

function connectionInventory(panel, relations) {
  const categories = new Map(connectionGroups.flatMap(group =>
    Object.entries(group.types).map(([key, label]) => [key, [group.id, label]])));
  const sections = [...connectionGroups, {id:"other", title:"Other connections", scope:"Additional relationship types in this file"}]
    .map(group => ({...group, rows:[]}));
  const byGroup = new Map(sections.map(group => [group.id, group]));
  for (const row of relations) {
    const [group, label] = categories.get(row.name) ?? ["other", row.name.toLowerCase().replaceAll("_", " ")];
    byGroup.get(group).rows.push({...row, label});
  }
  panel.innerHTML = `<div class="coverage-section-heading">
      <div><h2 id="coverage-connections-title">Browse connections</h2></div>
    </div>
    <div class="coverage-filters">
      <label>Find a connection <input type="search" autocomplete="off" placeholder="Try formulation or HPOA"></label>
      <label class="coverage-raw-switch"><input type="checkbox"> Show relationship names</label>
    </div>
    <p class="coverage-results" role="status"></p>
    <div class="coverage-groups"></div>`;
  const search = panel.querySelector("input[type=search]");
  const raw = panel.querySelector("input[type=checkbox]");
  const output = panel.querySelector(".coverage-groups");
  const status = panel.querySelector('[role="status"]');
  const open = new Set();
  function render() {
    const filter = search.value.trim().toLowerCase();
    const contains = value => value.toLowerCase().includes(filter);
    const connectionMatches = filter && sections.some(group =>
      group.rows.some(row => contains(row.name) || contains(row.label)));
    let matches = 0;
    output.innerHTML = sections.map(group => {
      const rows = group.rows.filter(row =>
        contains(row.name) || contains(row.label) || (!connectionMatches && contains(group.title + " " + group.scope)));
      if (!rows.length) return "";
      matches += rows.length;
      return `<details class="coverage-group" data-connection-group="${group.id}"${filter || open.has(group.id) ? " open" : ""}>
        <summary><span><strong>${group.title}</strong><small>${group.scope}</small></span>
          <b>${number(rows.reduce((n,row) => n + row.count, 0))} links</b></summary>
        <table aria-label="${group.title}">
        <thead><tr><th scope="col">Connection</th><th scope="col">Links</th></tr></thead>
        <tbody>${rows.map(row => `<tr><th scope="row">${esc(row.label)} <code class="coverage-raw-name"${raw.checked ? "" : " hidden"}>${esc(row.name)}</code></th>
          <td>${number(row.count)}</td></tr>`).join("")}</tbody></table>
      </details>`;
    }).join("");
    status.textContent = matches
      ? `${number(matches)} ${matches === 1 ? "relationship type" : "relationship types"}${filter ? " matched" : " in this file"}`
      : "No connections match this search.";
  }
  search.addEventListener("input", render);
  raw.addEventListener("change", () => {
    for (const name of output.querySelectorAll(".coverage-raw-name")) name.hidden = !raw.checked;
  });
  output.addEventListener("toggle", event => {
    const id = event.target.dataset.connectionGroup;
    if (!id || search.value.trim()) return;
    if (event.target.open) open.add(id);
    else open.delete(id);
  }, true);
  render();
}
function outcome(result, connected, seed, partial) {
  const row = result.rows[0] || partial?.rows[0];
  if (!row) return '<p class="desk-empty">No complete source path for this finding in this edition. Pick a different symptom.</p>';
  const n = result.rows.length;
  const matched = connected && n>0;
  const heading = matched ? `${n} source ${n===1?"record":"records"} found` : connected ? "Finding linked, no matching source row" : "No publication path requested";
  const labels = [...new Set((partial || result).rows.map(x=>x.trainingLabel))];
  const question = seeds[seed] || additionalSubjects[seed];
  const interview = ["E_50","E_159"].includes(seed) ? esc(question)
    : `<a href="/?view=interview&amp;start=${seed}">${esc(question)} ↗</a>`;
  const steps = [
    ["Interview",interview,"DDXPlus question"],
    ["Finding",link(row.hpo,row.finding),"HPO concept"],
    ["Condition",matched ? link(row.mondo,row.trainingLabel) : "Training labels",matched ? "MONDO mapping" : number(labels.length)+" synthetic labels"],
    ["Evidence",matched ? esc(row.origin.split(":")[0]) : connected ? "No match" : "Disconnected",matched ? "HPOA row "+number(row.line) : connected ? "No positive HPOA row" : "Mapping omitted"]
  ];
  return `<section class="proof-path"><div class="proof-steps">${steps.map(([tag,title,note],i) => `<div class="proof-stage ${!connected&&i===3?"gone":""}"><span>${tag}</span><strong>${title}</strong><small>${note}</small></div>`).join("")}</div>
    <div class="graph-explanation"><h3>${heading}</h3><p>${partial ? `The question links to ${esc(row.finding)}. No reviewed disease mapping reached a positive annotation for that finding. Its absence here leaves the question open.` :
      connected ? `The first path links ${number(row.observed)} Yes responses in ${number(row.total)} synthetic ${esc(row.trainingLabel)} cases to a finding recorded in HPO. The source describes an association. The training counts belong to the simulator.` :
      `The question still has response counts for ${n} synthetic conditions. Without the reviewed disease link, this query cannot identify an annotation to check.`}</p></div></section>
    <div class="proof-rows">${connected ? result.rows.map(r=>`<div><strong>${link(r.mondo,r.trainingLabel)}</strong><span>${esc(r.origin)}</span><span>HPOA line ${number(r.line)}</span><span>${r.evidence==="TAS"?"Traceable statement":r.evidence==="IEA"?"Electronic annotation":esc(r.evidence)}</span></div>`).join("") : ""}
    </div>
    <details class="proof-query"><summary>Inspect the Cypher <span>${rowCount(n)} returned</span></summary><div data-trace-query></div></details>`;
}
const auditGroups = {
  conflict: ["Different items","The two names lead to different Wikidata items. A difference can reflect how each source describes a substance.","↔"],
  incomplete: ["Unresolved","At least one side has no unique item in the export. The link by name remains unverified.","?"],
  same: ["Same item","Both IDs lead to one Wikidata item. This cannot verify that products or formulations are interchangeable.","="],
  discovery: ["Extra pairs","These pairs share a Wikidata item without a direct name match. They fall outside the name-match total and stay unlinked.","↔"],
};
const reason=key=>({absent:"Absent from export",multiple_items:"Several items",multiple_values:"Several values"})[key]||"No unique item";
const medLink=id=>"/?view=medicine&amp;term="+encodeURIComponent(id);
const capital=s=>s.charAt(0).toUpperCase()+s.slice(1);
const revision=(id,record)=>source(record?"https://www.wikidata.org/wiki/Special:PermanentLink/"+record.revision:"https://www.wikidata.org/wiki/"+id,id);

function auditPair(row, key) {
  const term = (id, name) => `<div class="audit-term">
    <a href="${medLink(id)}">${esc(name)} <span aria-hidden="true">↗</span></a>
    <small>${esc(id)}</small></div>`;
  const item = (id,info) => id ? revision(id) : reason(info);
  return `<li class="audit-pair">
    ${term(row.rx,row.rxName)}<span class="audit-item">${item(row.rxItem,row.rxReason)}</span>
    <b aria-hidden="true">${auditGroups[key][2]}</b>
    <span class="audit-item">${item(row.drugItem,row.drugReason)}</span>${term(row.drug,row.drugName)}
  </li>`;
}

function codeReview(row) {
  const c=row.check;
  if(!c) return "";
  const words={match:"Same substance code",different:"Different substance codes",multiple:"Several possible codes",missing:"Code comparison unavailable"};
  const codes=values=>values.length?values.map(code=>source("https://precision.fda.gov/uniisearch/srs/unii/"+encodeURIComponent(code),code)).join(" · "):"No active code";
  const p=c.product;
  return `<div class="id-codes ${c.status==="different"?"id-different":""}">
    <strong>${words[c.status]}</strong>
    <p>Both sources list ${esc(row.rx)}. Compare the substance identifier (UNII) for that same record.</p>
    <div class="id-code-pair"><span>RxNorm label data <b>${codes(c.spl)}</b></span><span>Wikidata · ${esc(row.rxItem)} <b>${codes(c.wiki)}</b></span></div>
    ${p?`<p>A selected ${source(p.url,"DailyMed label")} (v${number(p.version)}) lists <b>${esc(p.ingredient.unii)}</b> for the ingredient. A different substance form could explain the discrepancy.</p>`:""}
    </div>`;
}

function splitStory(row,byName,pairs,total) {
  const {path,check:c,pool}=row;
  if(!c) return auditPair(row,"conflict");
  const column=(left)=>{
    const id=left?row.rx:row.drug, item=left?row.rxItem:row.drugItem;
    const data=left?c.left:c.right;
    return `<div class="id-branch"><div class="audit-term">
      <small>${left?"RxNorm":"PrimeKG · DrugBank ID"}</small>
      <a href="${medLink(id)}">${esc(capital(left?row.rxName:row.drugName))} ↗</a>
      <small>${esc(id)}</small></div>
      ${byName?"":`<div class="id-wire"></div><div class="id-q">
        <small>Wikidata</small><span>${esc(data.label||"Unlabelled item")}</span>${revision(item,data)}</div>`}
    </div>`;
  };
  const why=pool?`A name-only merge would place the <b>${esc(pool.brand)}</b> US label beside <b>${number(pool.links)}</b> PrimeKG research ${pool.links===1?"link":"links"} for ${esc(row.drug)}.`:
    "The name match alone cannot tell us which substance each record describes.";
  const form=path?.form?`<p>The Wikidata item on the PrimeKG side also lists <a href="${medLink(path.form)}&amp;section=identity">${esc(path.formName)} ↗</a>, a precise form of ${esc(row.rxName)}. RxNorm records them separately.</p>`:
    `<p>${c.alternative.length?"No direct form link connects the two items in this graph.":"The PrimeKG item lists no RxNorm ID in the pinned revision."} The reason for the split remains open.</p>`;
  const p=c.product;
  return `<li class="audit-pair id-story">
    <div class="id-diagram ${byName?"id-name":""}">
      ${column(true)}<span class="id-join" aria-hidden="true">${byName?"=":""}</span>${column(false)}
    </div>
    ${byName?`<div class="id-scope"><strong>Same spelling, assumed identity</strong><p>${why} MedGraph keeps the evidence separate.</p><p>Across all ${number(total)} pairs, ${number(pairs)} have both a label and direct research links. Select <b>Follow IDs</b> to check the match.</p></div>`:
    `<div class="id-scope"><strong>${path?.form?"A more specific ingredient":"No form link found"}</strong>${form}</div>
    ${codeReview(row)}`}
    <details class="id-sources"><summary>Check the source records</summary>
      <p>${source("https://www.nlm.nih.gov/research/umls/rxnorm/docs/prescribe.html","RxNorm · 7 Dec 2026")} · RXNCONSO.RRF line ${number(path.rxLine)}${c.lines.length?" · MTHSPL substance rows "+c.lines.map(number).join(", "):""}.</p>
      ${path.form?`<p>${esc(path.form)} · RXNCONSO.RRF line ${number(path.formLine)}. ${source("https://www.nlm.nih.gov/research/umls/rxnorm/docs/appendix1.html","RxNorm form_of")} · RXNREL.RRF line ${number(path.line)} (RUI ${esc(path.rui)}). Inverse has_form · line ${number(path.inverseLine)} (RUI ${esc(path.inverseRui)}).</p>`:""}
      <p>${source("https://doi.org/10.7910/DVN/IXA7BM","PrimeKG")} · ${esc(row.drug)}. The DrugBank ID comes from the research graph. This audit did not examine a current DrugBank release.</p>
      <p>${revision(row.rxItem,c.left)} · P3345 ${esc(row.rx.split(":")[1])} and ${revision(row.drugItem,c.right)} · P715 ${esc(row.drug.split(":")[1])}${c.alternative.length?" · P3345 "+esc(c.alternative.join(", ")):""}. These links open the exact Wikidata revisions.</p>
      ${p?`<p>${source(p.archive,"DailyMed archive v"+p.version)} · ${esc(p.setid)} · ${esc(p.effective)}. Ingredient ${esc(p.ingredient.name)} · ${esc(p.ingredient.unii)}. Active moiety ${esc(p.moiety.name)} · ${esc(p.moiety.unii)}.</p><p>XML SHA-256 · ${esc(p.sha256)}</p>`:""}
    </details></li>`;
}

// A transient tunnel failure must not leave a read-only graph view spinning forever.
async function graphRead(url) {
  for (const timeout of [5000, 10000]) {
    try {
      const response = await fetch(url, {signal: AbortSignal.timeout(timeout)});
      if (response.ok) return await response.json();
      if (response.status < 500 && response.status !== 408) break;
    } catch {
      // A network interruption can also truncate the JSON body.
    }
  }
  throw Error("Couldn’t reach the graph. Please retry the connection.");
}

async function loadAudit(panel) {
  if (!panel) return;
  const params = new URLSearchParams(location.search);
  const requestedGroup = params.get("audit"),hasGroup=Object.hasOwn(auditGroups,requestedGroup);
  const requestedFilter = (params.get("q") || "").slice(0, 100);
  const jump = hasGroup || requestedFilter || location.hash === "#medicine-identity-audit";
  function focusAudit() {
    if (!jump || !panel.isConnected) return;
    panel.scrollIntoView({ block: "start" });
    panel.querySelector("h2")?.focus({ preventScroll: true });
  }
  panel.innerHTML = '<p role="status">Comparing medicine identifiers…</p>';
  let groups,queries;
  try {
    const result=await graphRead("/api/audit");
    groups=Object.fromEntries(result.groups.map(group=>[group.key,group]));
    queries=result.queries||[];
    if (!Object.keys(auditGroups).every(key => Array.isArray(groups[key]?.rows))) throw Error();
  } catch {
    panel.innerHTML = '<p role="status">Could not read the medicine identity audit.</p><button type="button">Try again</button>';
    panel.querySelector("button").onclick = () => loadAudit(panel);
    return;
  }
  const split=groups.conflict.rows, unresolved=groups.incomplete.rows;
  const total=groups.same.rows.length+split.length+unresolved.length;
  const checked=split.filter(r=>r.check);
  const n=fn=>number(checked.filter(fn).length);
  const counts=status=>n(r=>r.check.status===status);
  const gaps=unresolved.map(r=>[r.rxReason,r.drugReason]);
  const ambiguous=values=>values.some(x=>x?.startsWith("multiple"));
  const missing=values=>values.includes("absent");
  const incompleteText=gaps.every(a=>a.every(Boolean))?
    `${gaps.filter(a=>missing(a)&&!ambiguous(a)).length} pairs have absent IDs only, ${gaps.filter(a=>!missing(a)&&ambiguous(a)).length} have ambiguous IDs only and ${gaps.filter(a=>missing(a)&&ambiguous(a)).length} have both.`:auditGroups.incomplete[1];
  const filters={all:()=>true,form:r=>r.path?.form,different:r=>r.check?.status==="different",pool:r=>r.pool};
  let key=hasGroup?requestedGroup:"conflict",offset=0,mode=Object.hasOwn(filters,params.get("check"))?params.get("check"):"all";
  let selected=params.get("pairRx")||"RXNORM:15202",byName=params.get("method")==="name";
  panel.innerHTML=`<div class="proof-top">
    <h2 id="audit-heading" tabindex="-1">When medicine names match</h2>
    <input type="search" placeholder="Find a name, ID or code" aria-label="Find a medicine name or ID across audit groups" autocomplete="off" maxlength="100">
  </div>
  <p>Of ${number(total)} RxNorm and PrimeKG name matches, <strong>${number(split.length)} lead to different Wikidata items.</strong> Different items can describe different forms of a medicine.</p>
  <div class="audit-groups" role="group" aria-label="Identity checks">
    ${Object.entries(auditGroups).map(([id,[name]]) => `<button type="button" data-audit-group="${id}">${name} <span></span></button>`).join("")}
  </div>
  <p class="audit-description"></p>
  <div class="id-bar"><select aria-label="Narrow the split pairs" data-check>
    <option value="all">All ${number(split.length)} pairs</option><option value="different">Different codes · ${counts("different")}</option>
    <option value="form">Form links · ${n(r=>r.path?.form)}</option><option value="pool">Label + research · ${n(r=>r.pool)}</option></select>
    <select aria-label="Choose a medicine pair" data-pair-rx></select>
    <div class="id-switch" role="group" aria-label="Compare matching methods">
    <button data-method="name">Name only</button><button data-method="graph">Follow IDs</button></div></div>
  <div class="audit-columns" aria-hidden="true"><span>RxNorm</span><span>Wikidata</span><span>PrimeKG</span></div>
  <ul class="audit-results"></ul>
  <div class="audit-controls">
    <div class="audit-pages"><span role="status"></span>
      <button type="button" aria-label="Previous pairs">←</button>
      <button type="button" aria-label="Next pairs">→</button>
    </div>
    <details><summary>Inspect audit Cypher</summary><p></p><div data-audit-query></div></details>
  </div>
  ${checked.length?`<details class="id-method"><summary>What did the ${number(checked.length)} checks find?</summary>
    <p><b>${n(r=>r.path?.form)} form links.</b> Relate follows the DrugBank ID in PrimeKG to Wikidata, then to an RxNorm precise ingredient and back to the original ingredient through a recorded form relationship.</p>
    <p><b>${counts("different")} differences in substance codes.</b> For the original RxNorm ingredient, ${counts("match")} codes matched, ${counts("multiple")} pairs had multiple values and ${counts("missing")} lacked a comparison. The check uses active SPL substance codes and best-rank Wikidata P652 values. A selected product label provides context for each difference.</p>
    <p><b>${n(r=>r.pool)} possible evidence merges.</b> A name-only join would bring a US product label and direct research links together for these pairs. The counts overlap. These checks cannot tell us which source, if any, made an error.</p>
    <p>Wikidata contributors · ${source("https://www.wikidata.org/wiki/Wikidata:Licensing","CC0")} · Item and label evidence can share sources.</p>
    <a href="/api/audit" download="medicine-identity-audit.json">Download results and Cypher ↓</a>
  </details>`:""}`;
  const get=s=>panel.querySelector(s), search=get("input"),picker=get("[data-pair-rx]"),check=get("[data-check]");
  const tabs=panel.querySelectorAll("[data-audit-group]"),[prev,next]=panel.querySelectorAll(".audit-pages button");
  const list=get(".audit-results");
  search.value=requestedFilter;
  let shownQuery,rows=[],size=1;
  function show(reset=false) {
    const filter=search.value.trim().toLowerCase();
    const matches={};
    for(const btn of tabs) {
      const id=btn.dataset.auditGroup;
      matches[id]=groups[id].rows.filter(r=>!filter||[r.rxName,r.rx,r.rxItem,r.drugName,r.drug,r.drugItem,r.path?.formName,r.path?.form,...(r.check?.wiki||[]),...(r.check?.spl||[])].some(x=>x?.toLowerCase().includes(filter)));
      btn.querySelector("span").textContent=number(matches[id].length);
    }
    if(reset && !matches[key].length) key=Object.keys(matches).find(k=>matches[k].length)||key;
    const story=key==="conflict" && checked.length>0;
    rows=story?matches[key].filter(filters[mode]):matches[key];
    size=story?1:3;
    if(story) {
      const pos=rows.findIndex(r=>r.rx===selected);
      offset=pos<0?0:pos;
      if(rows.length) selected=rows[offset].rx;
      picker.innerHTML=rows.map(r=>`<option value="${esc(r.rx)}">${esc(capital(r.rxName))}</option>`).join("");
      picker.value=selected;
      check.value=mode;
      picker.disabled=!rows.length;
    }
    panel.dataset.group=key;
    for(const btn of tabs) btn.setAttribute("aria-pressed",String(btn.dataset.auditGroup===key));
    for(const btn of panel.querySelectorAll("[data-method]")) btn.setAttribute("aria-pressed",String((btn.dataset.method==="name")===byName));
    get(".audit-description").textContent=key==="incomplete"?incompleteText:auditGroups[key][1];
    get(".audit-description").hidden=story;
    get(".id-bar").hidden=!story||!checked.length;
    get(".audit-columns").hidden=story||!rows.length;
    list.innerHTML=rows.length?(story?splitStory(rows[offset],byName,checked.filter(r=>r.pool).length,checked.length):rows.slice(offset,offset+size).map(r=>auditPair(r,key)).join(""))
      :'<li>No matches with these filters. <button data-reset>Clear filters</button></li>';
    get(".audit-pages span").textContent=rows.length?`${number(offset+1)}${story?"":"–"+number(Math.min(offset+size,rows.length))} of ${number(rows.length)}`:"0 pairs";
    prev.disabled=offset===0;next.disabled=offset+size>=rows.length;
    if(shownQuery!==key){
      const g=groups[key];
      get(".audit-controls details p").textContent="The queries read the full group. The filters above apply to those results.";
      queryView(get("[data-audit-query]"),[{cypher:g.cypher,rows:g.rows.length,label:auditGroups[key][0]},...(story?queries:[])]);
      shownQuery=key;
    }
  }
  function save() {
    const url=new URL(location.href);
    for(const [k,v] of Object.entries({audit:key,q:search.value.trim(),method:byName && key==="conflict"?"name":"",check:key==="conflict"&&mode!=="all"?mode:"",pairRx:key==="conflict"?selected:""})){
      if(v) url.searchParams.set(k,v); else url.searchParams.delete(k);
    }
    url.hash=panel.id;
    history.replaceState(history.state,"",url);
  }
  function change(){show();save();}
  for(const btn of tabs) btn.onclick=()=>{key=btn.dataset.auditGroup;mode="all";offset=0;change();};
  for(const btn of panel.querySelectorAll("[data-method]")) btn.onclick=()=>{byName=btn.dataset.method==="name";change();};
  search.oninput=()=>{offset=0;mode="all";show(true);save();};
  list.onclick=e=>{if(e.target.closest("[data-reset]")){search.value="";search.oninput();search.focus();}};
  check.onchange=()=>{mode=check.value;change();};
  picker.onchange=()=>{selected=picker.value;change();};
  function page(delta){offset+=delta*size;if(key==="conflict")selected=rows[offset].rx;change();}
  prev.onclick=()=>page(-1);
  next.onclick=()=>page(1);
  show(Boolean(requestedFilter)&&!hasGroup);
  focusAudit();
}
export async function graphPage(page) {
  const data = await graphRead("/api/coverage");
  if (!data.nodes) throw Error(data.error || "The graph inventory is unavailable.");
  const sum=rows=>number(rows.reduce((n,r)=>n+r.count,0));
  const list=(rows,label)=>`<dl class="inventory-list">${rows.map(r=>`<div><dt>${esc(label(r))}</dt><dd>${number(r.count)}</dd></div>`).join("")}</dl>`;
  page.className = "graph-file coverage-page";
  page.innerHTML = `<header class="file-header coverage-header">
    <span class="micro">${data.starter ? "Teaching edition" : "Research edition"}</span>
    <h1>What can this graph connect?</h1>
    <div class="coverage-file-line"><code>${esc(data.bundle)}</code><span>${sum(data.nodes)} records</span>
      <span>${sum(data.relations)} links</span><span>${(data.bytes/1e6).toFixed(2)} MB</span></div>
    <nav class="coverage-nav" aria-label="Coverage sections">
      <a href="#coverage-connections">Browse connections</a><a href="#coverage-trace">Trace a finding</a>
      ${data.starter ? "" : '<a href="#medicine-identity-audit">Medicine identity audit</a>'}
      <a href="#coverage-file">Verify the file</a>
    </nav>
    </header>
    ${coverageOverview(data)}
    <section class="coverage-panel" id="coverage-connections" aria-labelledby="coverage-connections-title"></section>
    <section class="proof coverage-trace" id="coverage-trace"><div class="proof-top"><h2>Follow a question to its source</h2>
      <div><select aria-label="Trace a finding">${Object.entries(data.products ? {...seeds,...additionalSubjects} : seeds).map(([id,name])=>`<option value="${id}">${name}</option>`).join("")}</select>
      <button class="toggle-path" role="switch" aria-checked="true"><i></i> Disease link</button></div></div>
      <div data-proof aria-live="polite"></div>
    </section>
    ${data.starter ? "" : '<section class="proof identity-audit" id="medicine-identity-audit" tabindex="-1" aria-labelledby="audit-heading"></section>'}
    <section class="coverage-panel coverage-file-tools" aria-label="File and reproducibility">
      ${files(data)}
      <details class="file-info"><summary>Types of records</summary>${list(data.nodes,r=>r.labels.join(" · "))}</details>
      <details class="file-info"><summary>Source files and publications</summary><ul class="inventory-sources">${data.sources.map(row=>`<li>${source(row.url,row.publisher || row.name) || esc(row.name)} <small>${esc(row.release)}</small></li>`).join("")}</ul></details>
      <p><a href="/?view=benchmark&amp;study=storage">Run a query on this file →</a></p>
    </section>`;
  connectionInventory(page.querySelector("#coverage-connections"), data.relations);
  const verify = page.querySelector("#coverage-file");
  // A section jump should keep the current filters and trace, not re-fetch the graph.
  page.querySelector(".coverage-nav").addEventListener("click", event => {
    const link = event.target.closest("a");
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = page.querySelector(link.hash);
    if (!target) return;
    event.preventDefault();
    if (target === verify) verify.open = true;
    if (location.hash !== link.hash) history.pushState(null, "", link.hash);
    target.tabIndex = -1;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:"start"});
  });
  if (location.hash === "#coverage-file") verify.open = true;
  const select = page.querySelector("#coverage-trace select"), button = page.querySelector(".toggle-path"), output = page.querySelector("[data-proof]");
  let token=0;
  async function load() {
    const turn=++token;
    const connected = button.getAttribute("aria-checked")==="true";
    try {
      const seed=select.value;
      const trace = includeSource => graphRead(`/api/trace?id=${seed}&connected=${Number(includeSource)}`);
      const result = await trace(connected);
      const partial=connected && !result.rows.length ? await trace(false) : null;
      if (turn===token) {
        output.innerHTML = outcome(result,connected,seed,partial);
        const query = output.querySelector("[data-trace-query]");
        if (query) queryView(query, partial ? [result,partial] : [result]);
      }
    } catch {
      if (turn !== token) return;
      output.innerHTML = '<p>Could not read this graph path.</p><button type="button">Try again</button>';
      output.querySelector("button").onclick = load;
    }
  }
  button.onclick=()=>{button.setAttribute("aria-checked",String(button.getAttribute("aria-checked")!=="true"));load();};
  select.onchange=load;
  await Promise.all([load(), loadAudit(page.querySelector(".identity-audit"))]);
  const hash = location.hash;
  if (page.isConnected && ["#coverage-connections", "#coverage-trace", "#coverage-file"].includes(hash))
    page.querySelector(hash).scrollIntoView({block:"start"});
}
