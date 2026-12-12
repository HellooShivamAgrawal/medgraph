import {esc,source} from "./ui.js";
import {queryView} from "./query-view.js";

const node = n => {
  const text = esc(n.name || n.id);
  if (!n.id || !/^(?:HP:|MONDO:|RXNORM:|DRUGBANK:|FAERS:|AEMS:|PMBI:|Sun:|DDX:|CID|C\d)/.test(n.id)) return `<span>${text}</span>`;
  return `<a href="/?view=explorer&amp;term=${encodeURIComponent(n.id)}">${text}</a>`;
};

export function pathsPanel(data) {
  const {entities,paths}=data;
  const panel = document.createElement("section");
  panel.className = "multi-result";
  panel.innerHTML = `
    <p class="micro">${entities.length} matched terms · Neo4j Relate</p>
    <h2>${paths.length ? "What connects these terms?" : "No supported path in this graph"}</h2>
    ${paths.length && entities.length>2 ? `<p>These links cover pairs of terms. They do not establish a relationship across the whole set.</p><div class="nodes">${entities.map(node).join("")}</div>` : ""}
    ${!paths.length ? `<p>These terms resolved separately. We found no connection on the paths checked. Inspect each source to see what is covered.</p>
      <div class="nodes">${entities.map(node).join("")}</div>` : ""}
    ${paths.map(p=>`<article>
      <h3>${esc(p.title)}</h3>
      <div class="nodes">${p.nodes.map(node).join('<i aria-hidden="true">—</i>')}</div>
      <p>${esc(p.detail)}</p>
      <div class="item-ref">${source(p.url,p.source)||esc(p.source)}</div>
      <details><summary>Source details and Cypher</summary><p>${esc(p.locator)}</p>
        <div data-path-query></div></details>
    </article>`).join("")}
    ${data.truncated ? "<p>Only a selection of matches is shown. Try fewer terms to narrow the search.</p>" : ""}`;
  panel.querySelectorAll("[data-path-query]").forEach((target, index) => queryView(target, [paths[index]]));
  return panel;
}
