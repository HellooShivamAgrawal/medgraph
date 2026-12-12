import { queryView } from "./query-view.js";
import { esc, number, source } from "./ui.js";

const hpoa = "https://github.com/obophenotype/human-phenotype-ontology/releases/download/v2026-09-01/phenotype.hpoa";
const hpo = "https://github.com/obophenotype/human-phenotype-ontology/releases/download/v2026-09-01/hp.obo";
const mondo = "https://github.com/monarch-initiative/mondo/releases/download/v2026-12-01/mondo.obo";
const explore = (id) => "/?view=explorer&amp;term=" + encodeURIComponent(id);
const compare = (findings) => "/?view=explorer&amp;compare=" + encodeURIComponent(findings.map(({ id }) => id).join(","));
const recordLink = (id) => "https://www.orpha.net/en/disease/detail/" + encodeURIComponent(id.replace(/^ORPHA:/, ""));

// Short glosses from the pinned HPO definitions. The diagram also keeps
// the exact terms so a reader can check them against the original source.
const gloss = {
  "HP:0000969":"Swelling",
  "HP:0001056":"Tiny white skin bumps",
  "HP:0001903":"Low red blood cells or hemoglobin",
  "HP:0003198":"Muscle disease",
  "HP:0000486":"Eyes that don’t line up",
  "HP:0000286":"Inner eyelid fold",
  "HP:0000639":"Involuntary eye movements",
  "HP:0001548":"Excessive growth",
  "HP:0012733":"Flat spot on the skin",
  "HP:0200035":"Raised patch of skin",
  "HP:0000520":"Bulging eye",
  "HP:0002650":"Sideways curve of the spine",
  "HP:0012378":"Tiredness",
  "HP:0001251":"Poor coordination",
};
const plain = finding => gloss[finding.id] || finding.name;
const caption = finding => gloss[finding.id] ? `<span>${esc(finding.name)}</span>` : "";

function coverage(report) {
  const c = report.counts;
  return `<details class="path-coverage">
    <summary>How often did combining sources create a match?</summary>
    <div class="path-coverage-heading">
      <p>These counts describe pairs of findings in disease references. They cannot estimate a person’s risk.</p>
      <a class="path-download" href="/api/path-study" download="medgraph-path-study.json">Download JSON <span aria-hidden="true">↓</span></a>
    </div>
    <dl>
      <div><dt>Diseases linked to multiple records</dt>
        <dd><strong>${number(c.multiRecord)}</strong><small> / ${number(c.diseases)} diseases</small>
        <p>Only these diseases can combine findings from separate Orphanet records.</p></dd></div>
      <div><dt>Pairs found only by combining records</dt>
        <dd><strong>${number(c.splitOnly)}</strong><small> / ${number(c.pooledMulti)} pairs in those diseases</small>
        <p>Across all ${number(c.pooled)} pairs, that’s ${(100*c.splitOnly/c.pooled).toFixed(2)}%. No single record supported these pairs.</p></dd></div>
      <div><dt>Links missed by exact name matching</dt>
        <dd><strong>${number(c.links-c.sameName)}</strong><small> / ${number(c.links)} links</small>
        <p>MONDO links the records by identifier even when their names differ.</p></dd></div>
    </dl>
    <details><summary>Sources and counting rules</summary>
      <p>MedGraph verified ${number(report.verifiedLines)} graph paths against the original MONDO, HPO and HPOA releases. The import collapsed
        ${number(report.duplicateLines)} identical assertions. Each disease and unordered pair of positive findings counted once.</p>
      <p>The pairing used positive annotations. The archive included ${number(c.negativeOnly)} unique Orphanet record–finding combinations with an explicit NOT and no positive annotation. The name comparison ignores differences in spacing and case.</p>
      <p class="path-links">${source(hpoa, "HPOA archive")} ${source(hpo, "HPO release")} ${source(mondo, "MONDO release")}</p>
    </details>
  </details>`;
}

// The two Orphanet detail pages document these ages of onset. This
// contextual note never affects the result, which comes from the live rows.
const onset = {
  "ORPHA:166113":"Starts in adulthood",
  "ORPHA:113":"Starts in infancy",
};

function record(name, id, shared) {
  return `<div class="path-study-node path-record${shared ? " path-record-shared" : ""}">
    <span>Orphanet entry</span>
    <strong>${esc(name || id)}</strong>
    ${source(recordLink(id), onset[id] || "Open entry")}
  </div>`;
}

function pathDiagram(example, row, order, annotated) {
  const shared = row.leftId === row.rightId;
  const sides = ["left","right"];
  return `<div class="path-diagram${!shared ? " path-diagram-blocked" : ""}" role="group" aria-label="Follow each finding to its disease reference">
    ${order.map(i=>example.findings[i]).map(f => `<a class="path-study-node path-finding" href="${explore(f.id)}">
      <strong>${esc(plain(f))}</strong>${caption(f)}
    </a>`).join("")}
    ${order.map(i => `<div class="path-study-edge path-annotation"><span>${annotated ? "Cited line "+number(row[sides[i]+"Line"]) : "Listed in"}</span></div>`).join("")}
    ${shared ? record(row.leftName, row.leftId, true) : order.map(i=>record(row[sides[i]+"Name"],row[sides[i]+"Id"],false)).join("")}
    <div class="path-study-edge path-mapping${shared ? " path-single-edge" : ""}"><span>Links to</span></div>
    ${shared ? "" : '<div class="path-study-edge path-mapping"><span>Links to</span></div>'}
    <a class="path-study-node path-disease" href="${explore(example.disease.id)}">
      <span>Filed under one code in MONDO</span><strong>${esc(example.disease.name)}</strong>
    </a>
  </div>`;
}

function countDetails(example) {
  const counts = example.pairCounts;
  if (!counts) return "";
  return `<details class="path-counts">
    <summary>Why merging these entries adds ${number(counts.splitOnly)} pairs</summary>
    <p>In this release, the ${source(mondo,"MONDO index")} links ${esc(example.disease.id)} to these entries.</p>
    <ul>${counts.records.map(r=>`<li>${source(recordLink(r.id),r.name)} · ${number(r.count)} signs</li>`).join("")}</ul>
    <p>Counting all possible pairs after merging gives <b>${number(counts.pooled)}</b>. Only <b>${number(counts.supported)}</b> appear together in an entry. The other <b>${number(counts.splitOnly)}</b> exist only in the combined list.</p>
  </details>`;
}

function trialCheck(trial, href) {
  if(!trial) return "";
  const answer = {yes:"Yes",no:"No",unknown:"Unknown",conflict:"Conflict"}[trial.answer];
  if(!answer) return "";
  const shared = trial.citations[0].record === trial.citations[1].record;
  const result = !trial.matched ? "Couldn’t confirm both citations" :
    shared ? "Both citations lead to the same entry" : "The citations lead to different entries";
  return `<div class="path-ai" role="status">
    <a href="${esc(href)}"><span>GPT-OSS 120B · saved answer</span><strong>${answer} ↗</strong></a>
    <div class="${shared && trial.matched ? "path-confirmed" : "path-verdict-empty"}">
      <span>Relate · live source check</span><strong>${result}</strong>
    </div>
  </div>`;
}

function auditResult(target, example, payload, index, first) {
  const { pooled, strict: together } = payload;
  const shared = together.rows.length > 0;
  // Keep the starting finding on the left even when the source lists it second.
  const order = example.findings[0].id === first.id ? [0,1] : [1,0];
  const [left, right] = order.map(i=>plain(example.findings[i]).toLowerCase());
  const search = new URLSearchParams(location.search);
  const study = search.get("origin")!=="archive" && index<6 ? "CH" : "H";
  const trial = payload.trial?.id===study+(25+index) &&
    (!search.has("model") || search.get("model")===payload.trial.model.split("/").at(-1)) &&
    (!search.has("backend") || search.get("backend")===payload.trial.backend) ? payload.trial : null;
  // If several paths exist, draw the exact lines cited in this run.
  const cited = trial?.matched && pooled.rows.find(r => ["left","right"].every(side =>
    trial.citations.some(c => c.record === r[side+"Id"] && c.line === r[side+"Line"])));
  const row = cited || together.rows[0] || pooled.rows[0];
  const destination = new URLSearchParams({view:"benchmark", study:"tools", case:study+(25+index)});
  for(const key of ["model","backend"]) if(search.has(key)) destination.set(key,search.get(key));
  if (trial) {
    destination.set("backend",trial.backend);
    destination.set("model",trial.model.split("/").at(-1));
  }
  const href = "/?"+destination+"#mt-inspect";
  const header=target.closest(".path-study").querySelector(".path-heading");
  const action=header.querySelector(".path-demo");
  action.href=trial?"/?view=benchmark&study=paths&pair=0":"/?view=benchmark&study=paths&pair=4&origin=clinical";
  action.textContent=trial?"← Other examples":"Check an AI answer →";
  header.querySelector("p").textContent=trial
    ? "The AI answered the same way twice. Change the second sign to see when the citations support its answer."
    : "A medical index can group different disease descriptions under one code. Change the second sign to see if Relate can trace both to one entry.";
  const explanation = shared
    ? `The entry for ${row.leftName} lists both ${left} and ${right}.`
    : `One entry lists ${left}. The other lists ${right}. Neither entry lists both signs.`;
  target.innerHTML = `
    ${trialCheck(trial,href) || `<div class="path-verdict path-verdict-${shared ? "match" : "empty"}" role="status">
      <div><strong>${shared ? "One entry lists both" : "Listed in separate entries"}</strong><p>${esc(explanation)}</p></div>
    </div>`}
    ${pathDiagram(example, row, order, Boolean(cited))}
    <p class="path-caveat">This checks what a directory lists. It can’t tell us whether one person had both signs.</p>
    <div class="path-links">
      <a href="${compare(example.findings)}">Look for both signs in other entries <span aria-hidden="true">→</span></a>
      ${index<12?`<a href="${esc(href)}">Inspect recorded answers <span aria-hidden="true">→</span></a>`:""}
      ${document.body.dataset.edition==="starter"?"":'<a class="path-medication" href="/?view=coverage&amp;audit=conflict&amp;check=different#medicine-identity-audit">Check medicine names →</a>'}
    </div>
    ${countDetails(example)}
    <details class="path-query">
      <summary>See both Relate queries and source lines</summary>
      <div class="path-query-text"></div>
      <p class="path-caveat">Both queries start from the same MONDO code. The extra check <code>s.id = t.id</code> keeps only pairs from one Orphanet entry.</p>
      <ul class="path-rows">
        ${pooled.rows.map(match => `<li>
          ${order.map(i => {
            const side = i===0 ? "left" : "right";
            const id = match[side+"Id"];
            return `<span>${esc(example.findings[i].name)} · ${source(recordLink(id), id)} · ${source(hpoa, `HPOA line ${number(match[side+"Line"])}`)} </span>`;
          }).join("")}
        </li>`).join("")}
      </ul>
    </details>`;
  queryView(target.querySelector(".path-query-text"), [
    { ...together, label:"Same entry", rows:together.rows.length },
    { ...pooled, label:"Same MONDO code", rows:pooled.rows.length },
  ]);
}

export function pathStudy(container, report) {
  container.classList.add("path-study");
  const cases = report.examples;
  // Each example keeps one finding constant while the other changes.
  const examples = new Map(cases.filter(c=>!c.together).map(split=>{
    const id=split.disease.id;
    const supported=cases.find(c=>c.disease.id===id && c.together);
    const first=split.findings.find(f=>supported.findings.some(g=>g.id===f.id));
    return [id,{first,split,supported}];
  }));
  container.innerHTML = `
    <header class="bm-heading path-heading">
      <div>
        <h1>Does one entry list both signs?</h1>
        <p>A medical index can group different disease descriptions under one code. Change the second sign to see if Relate can trace both to one entry.</p>
      </div>
      <a class="path-demo" href="/?view=benchmark&amp;study=paths&amp;pair=4&amp;origin=clinical">Check an AI answer →</a>
    </header>
    <section class="path-lab" aria-label="Live evidence comparison">
      <div class="path-toolbar">
        <label>First sign
          <select class="path-select">${[...examples].map(([id,{first}]) =>
            `<option value="${esc(id)}">${esc(plain(first))}</option>`).join("")}</select>
        </label>
        <div class="path-second"><span>Choose a second sign</span>
        <div class="path-pair-picker" role="group" aria-label="Choose the second finding">
          <button type="button" data-pair="split" aria-pressed="true"></button>
          <button type="button" data-pair="supported" aria-pressed="false"></button>
        </div></div>
      </div>
      <div class="path-result"></div>
    </section>
    ${coverage(report)}`;
  const select = container.querySelector(".path-select");
  const result = container.querySelector(".path-result");
  const pairs = [...container.querySelectorAll("[data-pair]")];
  const requested=new URLSearchParams(location.search);
  const initial=cases[Number(requested.get("pair"))] || cases[0];
  select.value=initial.disease.id;
  let together = initial.together;
  pairs.forEach(b=>b.setAttribute("aria-pressed",String((b.dataset.pair==="supported")===together)));
  let request;

  async function load() {
    request?.abort();
    const controller = new AbortController();
    request = controller;
    const index = cases.findIndex((item) => item.disease.id === select.value && item.together === together);
    const current = cases[index];
    const group=examples.get(select.value);
    for(const button of pairs) {
      const other=group[button.dataset.pair].findings.find(f=>f.id!==group.first.id);
      button.innerHTML = `${esc(plain(other))}${caption(other)}`;
    }
    // The old diagram anchors the viewport until the replacement arrives.
    // Disable it immediately so a click cannot open the previous pair's source.
    if (result.querySelector(".path-diagram")) {
      for (const element of result.children) element.inert = true;
      result.querySelector(".path-pending")?.remove();
      result.insertAdjacentHTML("beforeend", '<p class="path-pending" role="status">Checking both source lines…</p>');
    } else {
      result.innerHTML = '<p class="path-message" role="status">Querying the live evidence…</p>';
    }
    try {
      const response = await fetch(`/api/path-verify?example=${index}`, { signal: controller.signal });
      if (!response.ok) throw new Error(`Evidence request failed (${response.status})`);
      const data = await response.json();
      if (request !== controller || !container.isConnected) return;
      if (!Array.isArray(data.strict?.rows) || !data.pooled?.rows?.length) throw new Error("No pooled evidence");
      auditResult(result, current, data, index, group.first);
      const url=new URL(location.href);
      if(url.searchParams.get("view")==="benchmark") {
        url.searchParams.delete("rule");
        url.searchParams.set("study","paths");
        url.searchParams.set("pair",index);
        history.replaceState(history.state,"",url);
      }
    } catch (error) {
      if (controller.signal.aborted || request !== controller) return;
      result.innerHTML = '<p class="path-message" role="alert">The live evidence query is unavailable.</p><button type="button" class="path-retry">Try again</button>';
      result.querySelector(".path-retry").addEventListener("click", load);
    }
  }

  select.addEventListener("change", load);
  pairs.forEach((button) => button.addEventListener("click", () => {
    const next = button.dataset.pair === "supported";
    if (next === together) return;
    together = next;
    pairs.forEach((option) => option.setAttribute("aria-pressed", option === button));
    load();
  }));
  return load();
}
