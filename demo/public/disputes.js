import { queryView } from "./query-view.js";
import { esc, number, source } from "./ui.js";

const primeSource = "https://doi.org/10.7910/DVN/IXA7BM";
const medicineLink = id => "/?view=medicine&term=" + encodeURIComponent(id) + "&section=indications";
const lines = values => values?.length ? values.join(", ") : "Not recorded";
const label = text => text ? text.charAt(0).toUpperCase() + text.slice(1) : "";

function resultRows(rows) {
  return rows.map(row => `<tr>
    <th scope="row"><a href="${esc(medicineLink(row.drugId))}">${esc(row.drug)}</a></th>
    <td>${esc(label(row.condition))}</td>
    <td><span class="prime-mobile-label">Indication</span>${esc(lines(row.indication))}</td>
    <td><span class="prime-mobile-label">Contraindication</span>${esc(lines(row.contraindication))}</td>
  </tr>`).join("");
}

export async function attachDisputes(slot) {
  if (!slot || document.body.dataset.edition === "starter") return;
  slot.innerHTML = `<details class="prime-disputes">
    <summary>Conflicting PrimeKG entries</summary><p role="status">Checking the research graph…</p>
  </details>`;
  let report;
  try {
    const response = await fetch("/api/prime-conflicts");
    if (!response.ok) throw new Error("PrimeKG conflicts unavailable");
    report = await response.json();
    if (!Array.isArray(report.rows)) throw new Error("Missing results");
  } catch {
    if (!slot.isConnected) return;
    slot.innerHTML = `<details class="prime-disputes"><summary>Conflicting PrimeKG entries</summary>
      <p role="status">Couldn’t check the research graph. <button type="button">Try again</button></p></details>`;
    slot.querySelector("button").onclick = () => attachDisputes(slot);
    return;
  }
  if (!slot.isConnected) return;
  const rows = report.rows;
  const medicines = new Set(rows.map(row => row.drugId)).size;
  const open = slot.querySelector("details").open;
  slot.innerHTML = `<details class="prime-disputes"${open ? " open" : ""}>
    <summary><strong>Conflicting PrimeKG entries</strong><span>${number(rows.length)} pairs · ${number(medicines)} medicines</span></summary>
    <div class="prime-disputes-body">
      <p>PrimeKG records both an indication and a contraindication for the same medicine and condition. Open a medicine to check its product label.</p>
      <div class="prime-filter">
        <label>Find a medicine or condition<input type="search" placeholder="Try calcitriol or hypercalcemia"></label>
        <span class="prime-result-count" role="status" aria-live="polite"></span>
      </div>
      <div class="prime-results" tabindex="0" role="region" aria-label="Conflicting PrimeKG source rows">
        <table class="prime-table" aria-label="PrimeKG conflicts and kg.csv row numbers"><thead><tr>
          <th scope="col">Medicine</th><th scope="col">Condition</th>
          <th scope="col">Indication rows</th><th scope="col">Contraindication rows</th>
        </tr></thead><tbody></tbody></table><p class="prime-empty" hidden>No matching entries.</p>
      </div>
      <div class="prime-audit"><details><summary>Inspect live Cypher</summary><div data-prime-query></div></details>
        ${source(primeSource, "PrimeKG · kg.csv")}</div>
    </div>
  </details>`;
  const input = slot.querySelector("input");
  const tbody = slot.querySelector("tbody");
  const table = slot.querySelector(".prime-table");
  const empty = slot.querySelector(".prime-empty");
  function filter() {
    const parts = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = rows.filter(row => {
      const searchable = [row.drug, row.condition, row.drugId, row.conditionId].join(" ").toLowerCase();
      return parts.every(part => searchable.includes(part));
    });
    tbody.innerHTML = resultRows(matches);
    table.hidden = !matches.length;
    empty.hidden = Boolean(matches.length);
    slot.querySelector(".prime-result-count").textContent = `${number(matches.length)} of ${number(rows.length)} pairs`;
  }
  input.addEventListener("input", filter);
  filter();
  const query = slot.querySelector("[data-prime-query]");
  query.parentElement.addEventListener("toggle", () => {
    if (query.parentElement.open && !query.hasChildNodes()) queryView(query, [
      { cypher: report.cypher, params: {}, rows: rows.length, label: "Opposing PrimeKG relations" },
    ]);
  });
}

function labelEvidence(sections, subject, cases) {
  const primary = sections.find(section => section.key === "label");
  const group = [primary, ...(primary?.variants || [])].find(section => section?.label?.id === subject.product) || primary;
  if (!group?.label) return `<p class="prime-label-gap">No linked product label in this snapshot.</p>`;
  const product = group.label;
  const title = [product.brand, product.route && label(product.route.toLowerCase()), product.manufacturer].filter(Boolean).join(" · ");
  const contra = group.items.find(item => item.field === "contraindications" || item.name === "Contraindications");
  if (!contra) return `<div class="prime-label-proof"><strong>${esc(title)}</strong>
    <p>No separate contraindications section for this product in the snapshot.</p></div>`;
  const sentences = (contra.detail || "").replace(/^(?:\d+(?:\.\d+)?\s+)?CONTRAINDICATIONS\s{0,}/i, "")
    .trim().split(/(?<=[.!?])\s+/);
  const phrases = cases.map(({ review }) => review.condition.replace(/\s+(?:disease|disorder)$/i, "").trim())
    .filter(Boolean).map(name => new RegExp("\\b" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i"));
  const excerpt = sentences.find(sentence =>
    sentence.length <= 240 && /[.!?]$/.test(sentence) && phrases.some(phrase => phrase.test(sentence)));
  return `<div class="prime-label-proof">
    <div><strong>Selected product label</strong><p>${esc(title)}</p></div>
    ${excerpt ? `<blockquote>${esc(excerpt)}</blockquote>` : ""}
    ${contra.locator ? `<p class="prime-label-locator">${esc(contra.locator)}</p>` : ""}
    <div class="prime-label-actions">
      <button type="button" data-section="label" data-field="contraindications">Inspect contraindications <span aria-hidden="true">→</span></button>
      ${source(contra.url, "DailyMed label")}
    </div>
  </div>`;
}

export function disputeHeader(sections, subject) {
  if (subject.type !== "medicine") return "";
  const pairs = new Map();
  for (const section of sections) {
    for (const item of section.items || []) {
      const review = item.review;
      if (review?.kind !== "opposed" || review.grouped) continue;
      pairs.set(review.drugId + "|" + review.conditionId, item);
    }
  }
  const cases = [...pairs.values()];
  if (!cases.length) return "";
  const first = label(cases[0].review.condition);
  return `<details class="prime-flag">
    <summary><strong>Conflicting PrimeKG entries</strong><span>${esc(first)}${cases.length > 1 ? ` + ${number(cases.length - 1)} more` : ""}</span></summary>
    <div class="prime-flag-body">
      <p>PrimeKG supplies both relations for each of these medicine–condition pairs.</p>
      <ul class="prime-pairs">${cases.map(item => `<li>
        <strong>${esc(label(item.review.condition))}</strong>
        <span>Indication · ${esc(lines(item.review.indications))}</span>
        <span>Contraindication · ${esc(lines(item.review.contraindications))}</span>
        ${source(item.url || primeSource, "kg.csv")}
      </li>`).join("")}</ul>
      ${labelEvidence(sections, subject, cases)}
    </div>
  </details>`;
}
