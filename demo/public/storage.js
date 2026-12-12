import { queryView } from "./query-view.js";
import { esc, number, source } from "./ui.js";

const fever = {
  yes: ["Fever recorded", "positive"],
  no: ["Fever explicitly absent", "negative"],
  missing: ["Fever unrecorded", "missing"],
  both: ["Conflicting entries", "negative"],
};
const archive = "https://github.com/obophenotype/human-phenotype-ontology/releases/download/v2026-09-01/phenotype.hpoa";

function evidence(row) {
  const [status,tone]=fever[row.fever] || ["Unknown","missing"];
  const lines=[["Dark urine",row.darkUrineLines],["Back pain",row.backPainLines],["Fever present",row.positiveLines],["Fever absent",row.negativeLines]];
  return `<article>
    <div><span class="st-result-tag st-${tone}">${status}</span>
      <a href="/?view=explorer&amp;term=${encodeURIComponent(row.mondo)}">${esc(row.disease)} →</a></div>
    <details><summary>Source</summary><div>${esc(row.source)} · ${esc(row.mondo)}
      ${lines.filter(([,n])=>n?.length).map(([label,n])=>`<p>${label} · ${n.length===1?"line":"lines"} ${n.map(number).join(", ")}</p>`).join("")}
      ${source(archive,"HPO annotation file")}</div></details></article>`;
}

export async function storageView(container) {
  container.classList.add("storage-view");
  container.innerHTML=`<header class="bm-heading"><div>
    <h1>Why one Relate file?</h1>
    <p>The conditions, findings and source references travel together. Open the file locally with Relate and you can retrace a result offline.</p>
  </div></header>
  <section class="st-panel" aria-label="Live file check">
    <div class="st-file" data-file></div>
    <div class="st-prompt"><div><h2>Do these records mention fever?</h2>
      <p>Each record lists dark urine and back pain. Check whether it also lists fever, rules it out or says nothing about it.</p></div>
      <button class="st-primary" type="button" data-replay>Run again</button></div>
    <p class="st-status" role="status"></p>
    <div data-replay-result></div>
  </section>`;
  const get=s=>container.querySelector(s);
  const button=get("[data-replay]"),file=get("[data-file]"),out=get("[data-replay-result]"),status=get(".st-status");
  async function replay(){
    button.disabled=true;
    status.textContent="Reading the open graph…";
    file.replaceChildren();
    out.replaceChildren();
    try {
      const response=await fetch("/api/replay",{cache:"no-store"});
      if(!response.ok) throw Error();
      const {bundle,rows,cypher}=await response.json();
      if(!bundle?.bytes || !Array.isArray(rows) || !cypher) throw Error();
      const mb=(bundle.bytes/1e6).toFixed(2);
      file.innerHTML=`<div><span>Open now · ${bundle.starter?"Teaching":"Research"} edition</span>
        <strong>${esc(bundle.name)} <small>${mb} MB</small></strong></div>
        ${bundle.starter?'<a href="/starter/medgraph.rl" download>Download this file ↓</a>':'<a href="/?view=coverage">See what’s inside →</a>'}`;
      out.innerHTML=`<div class="st-records">${rows.map(evidence).join("")}</div>
        ${rows.some(r=>r.fever==="missing") ? "<p class='st-note'>Counting a blank as “absent” would turn a gap in the record into a false claim.</p>" : ""}
        <details class="st-replay-details"><summary>Inspect the query and file checksum</summary>
          <div data-storage-query></div><p>${number(bundle.bytes)} bytes · SHA-256</p><code>${esc(bundle.sha256)}</code>
          <a href="/queries/negative-evidence.cypher" download>Download this query ↓</a>
        </details>`;
      const details=get(".st-replay-details");
      details.ontoggle=()=>{
        const target=get("[data-storage-query]");
        if(details.open && !target.hasChildNodes()) queryView(target,[{cypher,rows:rows.length,label:"Check fever on each record"}]);
      };
      status.textContent=rows.length ? "" : "No records matched both findings.";
      button.textContent="Run again";
    }catch{
      file.replaceChildren();out.replaceChildren();
      status.textContent="Couldn’t read the current file.";
      button.textContent="Try again";
    }finally{button.disabled=false;}
  }
  button.onclick=replay;
  await replay();
}
