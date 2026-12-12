import { esc, number, source } from "./ui.js";

const choices = ["Amoxicillin", "Metformin", "Ibuprofen", "Warfarin"];
const dataset = "https://networks.skewed.de/net/sider";
const vigibase = "https://www.vigiaccess.org/";
const whoAtc = "https://atcddd.fhi.no/atc_ddd_index/";

async function get(params) {
  const response = await fetch(`/api/medicine/library?${new URLSearchParams(params)}`);
  if (!response.ok) throw new Error("Could not read the local label archive.");
  return response.json();
}

export function createLabelLibrary() {
  const page = document.createElement("section");
  page.className = "med-library";
  page.id = "sider-library";
  page.innerHTML = `<div class="med-section-head"><h2>Search the label archive</h2>
      <p>Search historical label mentions by medicine, reaction, or indication.</p></div>
    <form class="med-library-form">
      <label for="med-library-search">Search terms</label>
      <div><select name="mode" aria-label="Search type">
        <option value="medicine">Medicines</option><option value="reactions">Reaction mentions</option>
        <option value="indications">Indication mentions</option>
      </select><input id="med-library-search" type="search" name="q" maxlength="80" minlength="2" required placeholder="e.g. amoxicillin or J01CA04">
      <button type="submit">Search</button></div>
    </form>
    <div class="med-library-choices" aria-label="Try an example">${choices.map((name) =>
      `<button type="button" data-medicine-search="${esc(name)}">${esc(name)}</button>`).join("")}</div>
    <div class="med-library-status" role="status"></div>
    <div class="med-library-results"></div>
    <div class="med-library-record"></div>
    <p class="med-limit-note">SIDER 4.1 is a 2015 research release extracted from public labels. Extracted mentions can contain errors. They describe archive coverage and provide no estimate of personal risk.
       ${source(dataset, "Dataset and license")} · ${source(vigibase, "WHO VigiAccess for reported events")}</p>`;
  const form = page.querySelector("form");
  const input = form.elements.q;
  const modeInput = form.elements.mode;
  const hints = { medicine: "e.g. amoxicillin or J01CA04", reactions: "e.g. rash", indications: "e.g. type 2 diabetes" };
  modeInput.addEventListener("change", () => { input.placeholder = hints[modeInput.value]; });
  const results = page.querySelector(".med-library-results");
  const record = page.querySelector(".med-library-record");
  const status = page.querySelector(".med-library-status");
  let generation = 0;

  async function open(id) {
    const request = ++generation;
    record.innerHTML = "";
    status.textContent = "Reading label mentions from Relate…";
    try {
      const data = await get({ id });
      if (request !== generation) return;
      if (!data.medicine) throw new Error("Medicine record not found.");
      const { medicine } = data;
      const codes = medicine.atc.filter(Boolean).sort();
      status.textContent = `${medicine.name}: ${number(data.reactions.length)} reaction terms and ${number(data.indications.length)} indication terms.`;
      record.innerHTML = `<h3 tabindex="-1">${esc(medicine.name)}</h3>
        ${medicine.mapped_ingredient ? '<p class="med-limit-note">This active ingredient also connects to the Indian pack comparison above.</p>' : ""}
        ${codes.length ? `<p class="med-atc">ATC codes in SIDER ${codes.map((code) =>
          source(`${whoAtc}?code=${code}`, code)).join(" · ")}</p>` : ""}
        <div class="med-library-groups">${[
          ["Reaction mentions", data.reactions],
          ["Indication mentions", data.indications],
        ].map(([label, rows]) => `<details><summary>${esc(label)} <strong>${number(rows.length)}</strong></summary>
          ${rows.length ? `<ul>${rows.map((row) => `<li><span>${esc(row.term)}</span>
            <small>${esc(row.term_id)} · ${number(row.rows)} archive rows · example record ${number(row.example_row)}</small></li>`).join("")}</ul>` :
          '<p class="med-limit-note">No terms recorded in this archive.</p>'}</details>`).join("")}</div>`;
      record.querySelector("h3").focus({ preventScroll: true });
    } catch (error) {
      if (request === generation) status.textContent = error.message;
    }
  }

  async function showTerm(mode, id, name, offset = 0) {
    const request = ++generation;
    status.textContent = "Reading medicines for this term…";
    record.innerHTML = "";
    try {
      const data = await get({ mode, id, page: offset });
      if (request !== generation) return;
      const start = data.page * data.limit;
      const end = start + data.medicines.length;
      status.textContent = data.total
        ? `Medicines ${number(start + 1)}–${number(end)} of ${number(data.total)} for this archive term.`
        : "No medicine records for this archive term.";
      const pagination = [[data.page - 1, "Previous", data.page > 0], [data.page + 1, "Next", end < data.total]]
        .filter(([, , visible]) => visible)
        .map(([pageIndex, label]) => `<button type="button" data-term="${esc(id)}" data-mode="${esc(mode)}"
          data-name="${esc(name)}" data-page="${pageIndex}">${label}</button>`).join("");
      record.innerHTML = `<h3 tabindex="-1">${esc(name)}</h3>
        <div class="med-library-results">${data.medicines.map((row) =>
          `<button type="button" data-medicine-record="${esc(row.id)}">${esc(row.name)}</button>`).join("")}</div>
        ${pagination ? `<nav class="med-library-pages" aria-label="Archive pages">${pagination}</nav>` : ""}`;
      record.querySelector("h3").focus({ preventScroll: true });
    } catch (error) {
      if (request === generation) status.textContent = error.message;
    }
  }

  async function lookup(q, mode = "medicine") {
    const request = ++generation;
    input.value = q;
    modeInput.value = mode;
    input.placeholder = hints[mode];
    status.textContent = "Searching the local label archive…";
    results.innerHTML = "";
    record.innerHTML = "";
    try {
      const data = await get({ q, mode });
      if (request !== generation) return;
      if (!data.sources.length) {
        status.textContent = "The label archive is a separate graph overlay. Rebuild with --sider to enable it.";
        return;
      }
      if (!data.results.length) {
        status.textContent = "No matching records in this release. Try a shorter search term.";
        return;
      }
      if (mode !== "medicine") {
        status.textContent = `Showing ${data.results.length} label terms. Choose a term to see its medicine records.`;
        results.innerHTML = data.results.map((row) =>
          `<button type="button" data-term="${esc(row.id)}" data-mode="${mode}" data-name="${esc(row.name)}">${esc(row.name)} · ${row.medicines}</button>`).join("");
        return;
      }
      if (data.results.length === 1) {
        open(data.results[0].id);
        return;
      }
      status.textContent = `Showing ${data.results.length} matching records. Choose a medicine to inspect.`;
      results.innerHTML = data.results.map((row) =>
        `<button type="button" data-medicine-record="${esc(row.id)}">${esc(row.name)}</button>`).join("");
    } catch (error) {
      if (request === generation) status.textContent = error.message;
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (input.value.trim().length >= 2) lookup(input.value.trim(), modeInput.value);
  });
  page.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (button?.dataset.medicineSearch) lookup(button.dataset.medicineSearch);
    if (button?.dataset.medicineRecord) open(button.dataset.medicineRecord);
    if (button?.dataset.term) showTerm(button.dataset.mode, button.dataset.term, button.dataset.name, Number(button.dataset.page ?? 0));
  });
  return { page, lookup, open };
}
