import { queryView } from "./query-view.js";
import { esc, number, source } from "./ui.js";

const endpoint = "/api/pack-study";
const titles = {
  "different-written-names": "Two names for vitamin D3",
  "acetaminophen-overlap": "Paracetamol in a combination",
  "ibuprofen-overlap-only": "Ibuprofen in two forms",
  "no-shared-target": "Paracetamol and aceclofenac",
  "different-strengths": "Two drop strengths",
  "combination-antibiotic": "Combination antibiotic",
  "antibiotic-negative-control": "Two different antibiotics",
  "different-aspirin-strengths": "Two aspirin strengths",
  "three-pack-reconciliation": "Check three packs",
  "vitamin-negative-control": "Calcium and vitamin D3",
};
const capitalize = text => text ? text.charAt(0).toUpperCase() + text.slice(1) : "";

async function get(url, signal) {
  const response = await fetch(url, { signal, headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("Pack check unavailable");
  return response.json();
}

function literalNames(item) {
  return item.literalNameOverlap.map(id => {
    const [pack, ...others] = item.packs;
    const written = pack.mentions[id]?.names || [];
    return capitalize(written.find(name => others.every(other => other.mentions[id]?.names.includes(name))));
  }).filter(Boolean);
}

function recordLink(id, name, live) {
  return live ? `<a href="/?view=medicine&amp;term=${encodeURIComponent(id)}">${esc(name)} <span aria-hidden="true">↗</span></a>` : esc(name);
}

function packCard(pack, position, shared, live) {
  const words = shared.flatMap(id => pack.mentions[id]?.names || []).sort((a,b) => b.length-a.length);
  const matches = new Set(words.map(word => word.toLowerCase()));
  const pattern = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const parts = pattern ? pack.name.split(new RegExp(`\\b(${pattern})\\b`, "ig")) : [pack.name];
  const title = parts.map(part => matches.has(part.toLowerCase()) ? `<mark>${esc(part)}</mark>` : esc(part)).join("");
  return `<article class="pc-pack">
    <div class="pc-pack-meta"><span>Pack ${position + 1}</span>${recordLink(pack.id, pack.locator, live)}</div>
    <h3>${title}</h3>
  </article>`;
}

function proof(item, report) {
  return `<details class="pc-proof"><summary>Check the sources</summary>
    <p>${esc(item.question)}</p>
    <ul>${item.sourcePaths.map(path => {
      const pack = item.packs.find(candidate => candidate.id === path.pack);
      const ingredient = report.ingredients[path.ingredient];
      const witness = path.witness && ingredient.witness;
      return `<li><strong>${esc([pack.locator, capitalize(ingredient.name)].join(" · "))}</strong>
        <p>${esc(path.explanation)}</p>
        <div>${source(pack.url, "PMBI listing")} · ${esc(pack.size)} · CSV line ${number(pack.csvLine)}
          ${witness ? ` · ${source(witness.url, witness.locator)}` : ""}
          ${path.kind !== "unlisted" ? ` · ${source(ingredient.url, "RxNorm record")}` : ""}</div></li>`;
    }).join("")}</ul>
  </details>`;
}

function compare(item, report, live) {
  const shared = item.linkedIngredientOverlap;
  const literal = literalNames(item);
  const warning = report.warnings[item.warning];
  const witnesses = shared.filter(id => !item.literalNameOverlap.includes(id))
    .map(id => report.ingredients[id].witness).filter(Boolean);
  const targets = item.focus.map(id => report.ingredients[id].name).join(" or ");
  const answer = shared.length ? shared.map(id => recordLink(id, capitalize(report.ingredients[id].name), live)).join(" · ")
    : `No shared ${esc(targets)} found`;
  return `<div class="pc-card-grid">${item.packs.map((pack, index) => packCard(pack, index, shared, live)).join("")}</div>
    <div class="pc-verdict" role="status">
      <div><span>Exact wording</span><strong>${literal.length ? esc(literal.join(" · ")) : "No shared name"}</strong></div>
      <div class="pc-match"><span>Following ingredient links</span><strong>${answer}</strong></div>
    </div>
    ${witnesses.map(witness => `<aside class="pc-witness"><strong>A third listing connects the names</strong>
      <p>“${esc(witness.text)}” · ${recordLink(witness.id,witness.locator,live)}</p></aside>`).join("")}
    <p class="pc-limit">${shared.length ? "A shared ingredient doesn’t make these packs interchangeable."
      : "This check covers the selected ingredient names only. It cannot rule out other overlap."}</p>
    ${warning ? `<aside class="pc-warning"><strong>Separate US label · ${esc(warning.manufacturer)}</strong>
      <p>${esc(warning.quote)} ${source(warning.url, `DailyMed · v${warning.version}`)}</p></aside>` : ""}
    <div class="pc-tools">
      ${live ? '<button type="button" class="pc-run" data-pc-run>Verify in Relate <span aria-hidden="true">→</span></button>' : ""}
      ${proof(item, report)}
      <details class="pc-code"><summary>Inspect the query</summary><div data-pc-code></div></details>
    </div>
    ${live ? '<p class="pc-replay-status" role="status" data-pc-status></p>' : ""}`;
}

function orderedRows(rows) {
  return JSON.stringify(rows.map(row => Object.entries(row).sort(([left], [right]) => left.localeCompare(right))));
}

export async function packCheck(container) {
  container.classList.add("pack-check");
  container.innerHTML = '<p role="status">Loading pack evidence…</p>';
  let report;
  try {
    report = await get(endpoint);
    if (!report.cases?.length) throw new Error("No saved cases");
  } catch {
    if (!container.isConnected) return;
    container.innerHTML = '<p role="alert">Couldn’t load the saved pack evidence.</p><button type="button">Try again</button>';
    container.querySelector("button").onclick = () => packCheck(container);
    return;
  }
  if (!container.isConnected) return;
  const live = document.body.dataset.edition !== "starter";
  const cases = new Map(report.cases.map(item => [item.id, item]));
  const first = "different-written-names";
  let selected = cases.get(new URLSearchParams(location.search).get("example")) || cases.get(first) || report.cases[0];
  let pending;
  container.innerHTML = `<header class="pc-heading"><h1>Do these packs share an ingredient?</h1>
    <label class="pc-select">Example<select>
      ${[...cases.values()].sort((a,b) => Number(b.id===first) - Number(a.id===first)).map(item =>
        `<option value="${esc(item.id)}">${esc(titles[item.id] || item.id)}</option>`).join("")}
    </select></label>
  </header>
  <section class="pc-workbench" aria-label="Pack comparison" data-pc-result></section>
  <section class="pc-coverage" aria-label="Pack study coverage">
    <p>Linking alternative names uncovered <strong>${number(report.cohort.uniquePairsRecoveredByAliasJoin)} more pairs</strong> across ${number(report.cohort.allPMBIListings)} Indian catalog listings.</p>
    <details><summary>How we counted</summary>
      <p>We checked five ingredients in the ${source(report.source.url, "PMBI catalog")}. Exact wording found
        ${number(report.cohort.uniquePairsRecognizedByLiteralOverlap)} pairs. Including verified alternative names found
        ${number(report.cohort.uniqueOverlappingPackPairs)}. Each pair counts once.</p>
      <p>Checking the catalog directly with the same name mappings gave the same answers in
        ${number(report.caseTotals.linkedMatchesFlatWithAliases)} of ${number(report.caseTotals.cases)} examples.
        Relate lets you follow each match back to its source.</p></details>
  </section>`;

  const picker = container.querySelector("select");
  const result = container.querySelector("[data-pc-result]");
  function render() {
    pending?.abort();
    picker.value = selected.id;
    result.innerHTML = compare(selected, report, live);
    const disclosure = result.querySelector(".pc-code");
    disclosure.addEventListener("toggle", () => {
      const target = disclosure.querySelector("[data-pc-code]");
      if (disclosure.open && !target.hasChildNodes()) queryView(target, [
        { ...selected.query, rows: selected.query.expectedRows.length, label: "Pack → ingredient evidence" },
      ]);
    });
    const run = result.querySelector("[data-pc-run]");
    if (run) run.onclick = async () => {
      const current = selected;
      const request = new AbortController();
      pending = request;
      const status = result.querySelector("[data-pc-status]");
      const query = result.querySelector("[data-pc-code]");
      run.disabled = true;
      status.textContent = "Checking the stored pack records…";
      try {
        const data = await get(`${endpoint}/run?${new URLSearchParams({ case: current.id })}`, request.signal);
        if (request.signal.aborted || !container.isConnected) return;
        const count = `${number(data.rows.length)} ${data.rows.length === 1 ? "row" : "rows"}`;
        status.textContent = orderedRows(data.rows) === orderedRows(current.query.expectedRows)
          ? `Verified · ${count} matched the saved evidence.` : `${count} returned. The evidence has changed since this example was saved.`;
        disclosure.querySelector("summary").textContent = "Inspect live query";
        query.replaceChildren();
        queryView(query, [{ ...data, label: "Live pack evidence", rows: data.rows.length }]);
      } catch {
        if (!request.signal.aborted) status.textContent = "Live replay is unavailable. The saved evidence is above.";
      } finally {
        if (!request.signal.aborted) run.disabled = false;
      }
    };
  }
  picker.onchange = () => {
    selected = cases.get(picker.value) || selected;
    const url = new URL(location.href);
    url.searchParams.set("example", selected.id);
    history.replaceState(history.state, "", url);
    render();
  };
  render();
}
