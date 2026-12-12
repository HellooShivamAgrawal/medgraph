import {codeBlock, copyQuery} from "./cypher.js";
import {esc, number} from "./ui.js";

export const rowCount = rows => `${number(rows)} ${rows === 1 ? "row" : "rows"}`;

export function queryView(target, queries) {
  if (!queries.length) return;
  const picker = queries.length > 1;
  target.className = "query-view";
  target.innerHTML = `<div class="query-view-bar">
    ${picker ? `<select aria-label="Choose a Cypher statement">${queries.map(({label,rows}, index) =>
      `<option value="${index}">${esc(label)} · ${rowCount(rows)}</option>`).join("")}</select>`
      : `<span class="query-view-label">${esc(queries[0].label || "Cypher")}</span>`}
    <button type="button">Copy Cypher</button>
    <span class="query-view-status" role="status"></span>
  </div><div class="query-view-code"></div>`;
  const select = target.querySelector("select");
  const button = target.querySelector("button");
  const status = target.querySelector("[role=status]");
  const code = target.querySelector(".query-view-code");
  const current = () => queries[Number(select?.value || 0)];

  function show() {
    const {cypher, params} = current();
    code.innerHTML = codeBlock(cypher, params);
    status.textContent = "";
  }

  select?.addEventListener("change", show);
  button.addEventListener("click", async () => {
    const query = current();
    status.textContent = "";
    try {
      await copyQuery(query.cypher, query.params);
      if (query === current()) status.textContent = "Copied";
    } catch {
      if (query === current()) status.textContent = "Copy unavailable";
    }
  });
  show();
}
