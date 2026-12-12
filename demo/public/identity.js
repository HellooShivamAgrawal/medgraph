import { esc, number, source } from "./ui.js";

const groups = {
  conflict: {
    label: "Different items",
    status: "Different Wikidata items",
    detail: "The same name leads to two Wikidata items. These may describe different forms. MedGraph keeps the evidence for these records separate.",
  },
  incomplete: {
    label: "Unresolved",
    status: "Unresolved identifiers",
    detail: "At least one identifier is absent or ambiguous in the snapshot. The existing name match remains unverified.",
  },
  same: {
    label: "Same item",
    status: "Shared Wikidata item",
    detail: "Both records reach the same Wikidata item, supporting the name match. Formulation and clinical evidence remain source-specific.",
  },
  discovery: {
    label: "Candidates",
    status: "Unlinked review candidate",
    detail: "A shared Wikidata item suggests a candidate with no existing name match. MedGraph leaves these records unlinked pending review.",
  },
};
const groupKeys = Object.keys(groups);
const medicineId = /^(?:RXNORM|DRUGBANK):/;
let audit;

function getAudit() {
  audit ??= fetch("/api/audit").then(async response => {
    if (!response.ok) throw new Error("Identity audit unavailable");
    const data = Object.fromEntries((await response.json()).groups.map(group => [group.key, group.rows]));
    if (!groupKeys.every(key => Array.isArray(data[key]))) throw new Error("Identity audit unavailable");
    return data;
  }).catch(error => {
    audit = null;
    throw error;
  });
  return audit;
}

function auditLink(key, id) {
  const params = new URLSearchParams({ view: "coverage", audit: key });
  if (id) params.set("q", id);
  return "/?" + params + "#medicine-identity-audit";
}

function medicineLink(id) {
  return "/?" + new URLSearchParams({ view: "medicine", term: id });
}

function pair(row, selected) {
  const term = (label, name, id, item) => `<li>
    <span>${label}</span>
    <div class="identity-mini-term">${selected.has(id) ? `<strong>${esc(name)}</strong>`
      : `<a href="${esc(medicineLink(id))}">${esc(name)}</a>`} <code>${esc(id)}</code></div>
    ${item ? source("https://www.wikidata.org/wiki/" + encodeURIComponent(item), item) : '<small>No unique item</small>'}
  </li>`;
  return `<ul class="identity-mini-pair" aria-label="RxNorm and PrimeKG identifier pair">
    ${term("RxNorm", row.rxName, row.rx, row.rxItem)}${term("PrimeKG · DrugBank ID", row.drugName, row.drug, row.drugItem)}
  </ul>`;
}

function examples(rows, key, landing) {
  if (!landing) return rows.slice(0, 2);
  const featured = key === "conflict" || key === "discovery"
    ? rows.find(row => row.drugName?.toLowerCase() === "lisinopril") : null;
  return featured ? [featured] : rows.slice(0, 1);
}

export function attachIdentity(slot, subject = null) {
  if (!slot) return;
  const selected = new Set([subject?.id, ...(subject?.ids ?? [])].filter(id => medicineId.test(id ?? "")));
  if (subject && !selected.size) return;

  const details = document.createElement("details");
  details.className = "identity-mini";
  details.innerHTML = `<summary>
    <strong>Medicine identity check</strong><small data-identity-status>Checking identifiers…</small>
  </summary><div class="identity-mini-body"></div>`;
  slot.replaceChildren(details);
  const status = details.querySelector("[data-identity-status]");
  const body = details.querySelector(".identity-mini-body");

  async function load() {
    status.textContent = "Checking identifiers…";
    body.innerHTML = '<p role="status">Reading the graph audit…</p>';
    try {
      const data = await getAudit();
      const matched = Object.fromEntries(groupKeys.map(key => [key, subject
        ? data[key].filter(row => selected.has(row.rx) || selected.has(row.drug)) : data[key]]));
      const visible = groupKeys.filter(key => !subject || matched[key].length);
      const first = visible.find(key => matched[key].length) || visible[0] || "conflict";

      status.textContent = subject
        ? (visible.length ? groups[first].status : "No audited pairs")
        : `${number(matched.conflict.length)} name matches to review`;
      details.dataset.identityGroup = first;

      const query = [...selected][0];
      if (!visible.length) {
        body.innerHTML = `<p>No RxNorm–DrugBank audit pair includes this record.</p>
          <a href="${esc(auditLink("conflict", query))}">Search the full identity audit →</a>`;
        return;
      }

      body.innerHTML = `
        ${visible.length > 1 ? `<div class="identity-mini-groups" role="group" aria-label="Identity audit results">
          ${visible.map(key => `<button type="button" data-identity-group="${key}">
            ${groups[key].label} <b>${number(matched[key].length)}</b>
          </button>`).join("")}
        </div>` : ""}
        <div class="identity-mini-result" aria-live="polite"></div>`;
      const buttons = body.querySelectorAll("button");
      const result = body.querySelector(".identity-mini-result");
      function show(key) {
        details.dataset.identityGroup = key;
        for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.identityGroup === key));
        const rows = matched[key];
        const sample = examples(rows, key, !subject);
        const auditQuery = query
          ? [...selected].find(id => rows.some(row => row.rx === id || row.drug === id)) || query
          : null;
        result.innerHTML = `<p>${groups[key].detail}</p>
          ${key==="conflict" && sample[0]?.path?.form?`<p>RxNorm links ${esc(sample[0].rxName)} to a precise form, <strong>${esc(sample[0].path.formName)}</strong>. That form shares the other record’s Wikidata item.</p>`:""}
          ${sample.length ? sample.map(row => pair(row, selected)).join("") : "<p>No pairs in this group.</p>"}
          <a class="identity-mini-audit" href="${esc(auditLink(key, auditQuery))}">Open ${subject ? "this record in" : "the group in"} the full audit →</a>`;
      }
      for (const button of buttons) button.onclick = () => show(button.dataset.identityGroup);
      show(first);
    } catch {
      status.textContent = "Audit unavailable";
      details.dataset.identityGroup = "unavailable";
      body.innerHTML = '<p role="status">Could not read the medicine identity audit.</p><button type="button" class="identity-mini-retry">Try again</button>';
      body.querySelector("button").onclick = load;
    }
  }

  load();
  return details;
}
