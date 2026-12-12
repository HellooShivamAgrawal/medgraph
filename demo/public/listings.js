import { esc, number } from "./ui.js";
import { composition, packChooser } from "./reference.js";

const join = (...parts) => parts.filter(Boolean).join(" · ");
const price = p => Number.isFinite(Number(p.mrp)) && Number(p.mrp) > 0 ? "₹" + Number(p.mrp).toFixed(2) : "";
const normalize = s => String(s).toLowerCase().replace(/(\d)\s+(?=(?:mg|mcg|g|ml)\b)/g, "$1");
function matchesQuery(value, text) {
  if (!/^\d+(?:\.\d+)?(?:mg|mcg|g|ml)$/.test(text)) return value.includes(text);
  // A strength search for 5 mg shouldn't also return 25 mg or 2.5 mg.
  return value.match(/\d+(?:\.\d+)?(?:mg|mcg|g|ml)\b/g)?.includes(text);
}
const formWords = /\b(tablet|capsule|suspension|infusion|syrup|injection|drop|gel|ointment|cream|spray|patch|powder)s?\b/gi;

function formOf(pack) {
  const forms = [...(pack.form || pack.name).matchAll(formWords)];
  if (forms.length !== 1) return pack.form || "";
  const word = forms[0][1].toLowerCase();
  return word[0].toUpperCase() + word.slice(1);
}

// PMBI stores the strength in the title. Only group plain tablet or capsule
// listings with one literal mass. Keep mixtures, ratios and liquids intact.
function strengthOf(pack, form) {
  if (pack.composition !== "single" || !["Capsule", "Tablet"].includes(form)) return "";
  const value = pack.strength || pack.name;
  if (/[+/%]|\bper\b/i.test(value) || value.match(/\d+(?:\.\d+)?/g)?.length !== 1) return "";
  const match = value.match(/\b(\d+(?:\.\d+)?)\s*(mcg|mg|g)\b/i);
  return match ? match[1] + " " + match[2].toLowerCase() : "";
}

function sizeOf(p) {
  if (!p.pack) return "Pack size unavailable";
  const count = String(p.pack).match(/^(\d+)(?:['’]s)?$/i);
  return count ? "Pack of " + count[1] : p.pack;
}

export function listingsView(main, group, subject, route, sourceLine) {
  const self = new Set([subject.id, ...(subject.ids || [])]);
  const rows = group.items.map(item => {
    const p = item.pack, form = formOf(p);
    const text = normalize([p.name, p.generic, p.strength, form, p.form, p.pack, p.code, item.source,
      ...p.ingredients.map(i => i.name)].filter(Boolean).join(" "));
    return { item, p, form, strength: strengthOf(p, form), text };
  });
  const allNamed = rows.every(r => r.strength && r.form === rows[0].form);
  const groupByStrength = allNamed && rows.length > 1 && new Set(rows.map(r => r.strength.split(" ")[1])).size === 1;
  const forms = [...new Set(rows.map(r => r.form).filter(Boolean))].sort();
  const priced = rows.filter(({p}) => price(p)).length;
  const chooser = packChooser(group.items);
  const strengths = new Set(rows.map(r => r.strength)).size;
  const alias = rows.find(r => r.item.evidence?.name)?.item.evidence.name;
  const subtitle = join(subject.name + (alias ? " (" + alias + ")" : ""),
    groupByStrength && strengths > 1 && number(strengths) + " strengths",
    priced ? "Catalog MRP per pack" : "No catalog prices");
  const order = {single: 0, combination: 1, unknown: 2};
  rows.sort((a, b) => groupByStrength ? parseFloat(a.strength) - parseFloat(b.strength)
    : order[a.p.composition] - order[b.p.composition]);

  const list = document.createElement("section");
  list.className = "pack-browser";
  list.setAttribute("aria-label", "Indian pack listings");
  list.innerHTML = `<header><h2>Indian packs</h2><span>${number(rows.length)} ${rows.length === 1 ? "listing" : "listings"}</span></header>
    <p class="pl-scope">${esc(subtitle)}</p>
    ${chooser}
    <div class="pl-filters">
      <input type="search" aria-label="Filter these connections" placeholder="Name, strength or code" autocomplete="off">
      ${forms.length > 1 ? `<select aria-label="Filter by form"><option value="">All forms</option>${forms.map(f => `<option>${esc(f)}</option>`).join("")}</select>` : ""}
      ${priced && priced < rows.length ? `<label><input type="checkbox">Has price</label>` : ""}
    </div>
    <div class="pl-status"><span role="status"></span><button type="button" hidden>Clear filters</button></div>
    <div data-items></div>`;
  main.replaceChildren(list);

  const one = selector => list.querySelector(selector);
  const search = one("input[type=search]"), form = one("select"), withPrice = one("input[type=checkbox]");
  const reset = one(".pl-status button"), output = one("[data-items]");
  const choices = list.querySelectorAll("[data-composition]");
  let category = "", limit = 12;

  function listing({item, p}) {
    const other = p.ingredients.filter(i => i.id && !self.has(i.id));
    const amount = price(p);
    const publisher = p.code ? "Jan Aushadhi" : item.source;
    const caption = join(publisher, sizeOf(p), p.code && "Code " + p.code,
      !groupByStrength && (!chooser || !category) && composition(p));
    return `<article class="listing">
      <div class="listing-title">
        <a href="${esc(route(item.target.id))}">${esc(item.target.name)} <span aria-hidden="true">→</span></a>
        ${amount ? `<strong>${amount}</strong>` : priced ? '<span class="pl-no-price">MRP unavailable</span>' : ""}
      </div>
      ${p.generic && p.composition !== "single" ? `<p class="pl-generic">${esc(p.generic)}</p>` : ""}
      <div class="pl-meta"><span>${esc(caption)}</span>${sourceLine(item)}</div>
      ${other.length ? `<div class="pl-links">Linked names ${other.map(i =>
        `<a href="${esc(route(i.id))}">${esc(i.name)} <span aria-hidden="true">↗</span></a>`).join(" ")}</div>` : ""}
    </article>`;
  }

  function render() {
    const text = normalize(search.value.trim());
    const filtered = text || category || form?.value || withPrice?.checked;
    const matches = rows.filter(r => (!category || r.p.composition === category)
      && (!form?.value || form.value === r.form) && (!withPrice?.checked || price(r.p))
      && (!text || matchesQuery(r.text, text)));
    const shown = matches.slice(0, limit);
    for (const choice of choices) choice.setAttribute("aria-pressed", String(choice.dataset.composition === category));
    reset.hidden = !filtered;
    const status = one('[role="status"]');
    const total = matches.length;
    status.textContent = !total ? "No matching packs"
      : shown.length < total ? `${number(shown.length)} of ${number(total)} ${filtered ? "matching " : ""}packs`
      : filtered ? `${number(total)} matching ${total === 1 ? "pack" : "packs"}` : "";
    if (groupByStrength) {
      const groups = new Map();
      for (const row of shown) {
        if (!groups.has(row.strength)) groups.set(row.strength, []);
        groups.get(row.strength).push(row);
      }
      output.innerHTML = [...groups].map(([strength, records]) =>
        `<section class="pl-strength"><h3>${esc(strength)}</h3><div>${records.map(listing).join("")}</div></section>`).join("");
    } else output.innerHTML = shown.map(listing).join("");
    if (shown.length < matches.length) {
      output.insertAdjacentHTML("beforeend", `<button type="button" class="desk-answer" data-more-items>Show more · ${number(matches.length - shown.length)} remaining</button>`);
      one("[data-more-items]").onclick = () => {
        const start = shown.length;
        limit += 20;
        render();
        output.querySelectorAll(".listing-title a")[start].focus({preventScroll:true});
      };
    }
  }

  const refresh = () => { limit = 12; render(); };
  search.oninput = refresh;
  if (withPrice) withPrice.onchange = refresh;
  if (form) form.onchange = refresh;
  for (const choice of choices) choice.onclick = () => { category = choice.dataset.composition; refresh(); };
  reset.onclick = () => {
    category = search.value = "";
    if (withPrice) withPrice.checked = false;
    if (form) form.value = "";
    refresh();
    search.focus({preventScroll:true});
  };
  render();
}
