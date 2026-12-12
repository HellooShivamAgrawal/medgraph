export const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (letter) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[letter]);
export const number = (value) => Number(value).toLocaleString("en-US");
export const source = (url, label) => /^https:\/\//.test(url ?? "")
  ? `<a class="source-link" href="${esc(url)}" target="_blank" rel="noreferrer">${esc(label)} <span aria-hidden="true">↗</span></a>`
  : "";
export const id = (value) => `<code>${esc(value)}</code>`;
export function queryDetails(data) {
  return `<details class="query"><summary><span>Inspect the live Cypher</span>
    <span class="query-meta">${data.rows.length} ${data.rows.length === 1 ? "row" : "rows"} returned</span></summary>
    <pre>${esc(data.cypher)}</pre></details>`;
}
