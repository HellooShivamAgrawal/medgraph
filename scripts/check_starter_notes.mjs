// Run against a local demo/server.mjs --starter. No model or credentials needed.
import assert from "node:assert/strict";

const base = "http://127.0.0.1:" + (process.env.MEDGRAPH_PORT || 4178);
const note = "58-year-old with dark urine and back pain. Blood pressure 124/76 mm Hg. Pulse 98/min. Respiratory rate 18/min. Oxygen saturation 97%.";
const post = (payload, path = "", headers = {}) => fetch(base + "/api/case" + path, {
  method: "POST", headers: { "Content-Type": "application/json", Origin: base, ...headers },
  body: JSON.stringify(payload),
});
assert.match(await (await fetch(base)).text(), /<body data-edition="starter"/);
for (const suffix of ["/followups", "/screenshot"]) assert.equal((await post({}, suffix)).status, 403);
for (const headers of [{ Origin: "https://example.org" }, { "X-Forwarded-Host": "example.org" }, { "Sec-Fetch-Site": "cross-site" }]) {
  assert.equal((await post({ action: "review", text: note }, "", headers)).status, 403);
}
for (const action of ["question", "topic", "intake"]) {
  assert.equal((await post({ action, text: note, question: "What next?" })).status, 400);
}
const result = await (await post({ action: "intake", text: note + " What next?" })).json();
assert.equal(result.round.count, 3);
assert.deepEqual(result.round.matches.map(row => row.source).sort(), ["ORPHA:56", "ORPHA:79273", "ORPHA:79276"]);
assert.deepEqual(result.publicTopics, []);
assert.deepEqual(result.findingPassages, []);
assert.equal(result.suggestion, null);
assert.equal(result.evidenceAnswer, null);
console.log("Starter note API passed, including origin and provider guards.");

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });
try {
  for (const width of [1280, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", req => {
      const url = new URL(req.url());
      if (url.origin !== base || url.pathname.startsWith("/api/case/")) errors.push(url.pathname);
    });
    const check = async () => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.equal(await page.locator(".case-ai, [name=case-ai-token], [data-screenshot-file], [name=question]").count(), 0);
    };
    await page.goto(base + (width === 1280 ? "/" : "/?view=case"));
    if (width === 1280) await page.locator('[data-screen="case"]').click();
    await page.locator("#desk-notes").waitFor();
    await check();
    if (width === 390) {
      await page.locator("#desk-notes").fill(note);
      await page.locator(".desk-composer [type=submit]").click();
    } else await page.locator('[data-example="urine"]').click();
    await page.locator(".case-review").waitFor();
    assert.equal(await page.locator('[aria-label="Recognized findings"] select').count(), 2);
    assert.equal(await page.locator('[name="vital"]').count(), 4);
    await page.locator('[value="blood-pressure"]').uncheck();
    await check();
    await page.locator(".case-review [type=submit]").click();
    await page.locator("[data-case-answer=yes]").waitFor();
    assert.equal(await page.locator(".case-measurements dd").count(), 3);
    assert.equal(await page.locator(".case-source-record").count(), 3);
    assert.match(await page.locator("[data-round-heading]").innerText(), /abdominal pain/);
    await check();
    await page.locator("[data-case-answer=unknown]").click();
    await page.getByText("Kept all 3 current records").waitFor();
    assert.match(await page.locator("[data-round-heading]").innerText(), /fever/);
    assert.match(await page.locator(".case-evidence-states").innerText(), /1 explicit NOT · 1 unrecorded/);
    await page.locator("[data-case-answer=no]").click();
    await page.getByText("3 → 2 linked records").waitFor();
    assert.equal(await page.locator(".case-source-record").count(), 2);
    await page.locator("[data-undo]").click();
    await page.getByText("Kept all 3 current records").waitFor();
    await page.getByRole("link", { name: /Compare fever in Orphanet/ }).click();
    await page.locator(".m-row").first().waitFor();
    assert.equal(await page.locator(".m-row").count(), 3);
    assert.deepEqual(errors, []);
    console.log(`Starter Case notes passed at ${width}px.`);
    await page.close();
  }
} finally {
  await browser.close();
}
