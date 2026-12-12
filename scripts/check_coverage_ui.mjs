// Check the coverage inventory against the loaded graph and its deep links.
import assert from "node:assert/strict";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const base = process.env.MEDGRAPH_TEST_BASE || "http://127.0.0.1:" + (process.env.MEDGRAPH_PORT || 4178);
const widths = (process.env.MEDGRAPH_TEST_WIDTHS || "1280,390,320").split(",").map(Number);
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });
try {
  const requestPage = await browser.newPage();
  const response = await requestPage.request.get(base + "/api/coverage");
  assert.equal(response.status(), 200);
  const data = await response.json();
  const counts = new Map(data.relations.map(row => [row.name, row.count]));
  let pair;
  if (!data.starter) {
    const audit = await (await requestPage.request.get(base + "/api/audit")).json();
    pair = audit.groups.find(group => group.key === "conflict").rows[0];
    assert.ok(pair?.rx);
  }
  await requestPage.close();

  for (const width of widths) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    let inventoryRequests = 0;
    await page.route("**/api/coverage", route => {
      inventoryRequests++;
      // Simulate one dropped tunnel response on the phone.
      if (width === 390 && inventoryRequests === 1) return route.abort("connectionreset");
      return route.continue();
    });
    const noOverflow = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `${width}px horizontal overflow`);
    await page.goto(base + "/?view=coverage");
    await page.getByRole("heading", { name: "What can this graph connect?" }).waitFor();
    assert.equal(inventoryRequests, width === 390 ? 2 : 1);
    const scope = page.locator(".coverage-overview");
    assert.match(await scope.innerText(), /Imported records[\s\S]*Reviewed examples[\s\S]*(Links across|Coverage gaps)/);
    assert.ok((await scope.innerText()).includes(counts.get("ANNOTATED_WITH").toLocaleString("en-US")));
    if (data.products) {
      for (const n of Object.values(data.products)) assert.ok((await scope.innerText()).includes(n.toLocaleString("en-US")));
      assert.equal(data.products.routed,1897);
      assert.equal(data.products.substances,1498);
      assert.equal(data.products.withMentions,1859);
      assert.deepEqual(await scope.locator('progress').evaluateAll(nodes => nodes.map(n => [n.value, n.max])),
        [1897,1859,1498,1338].map(n => [n,1949]));
    }
    assert.ok((await page.locator(".coverage-file-line").innerText()).includes(data.bundle));
    await noOverflow();
    if (process.env.CLINICAL_SHOTS) await page.screenshot({path:process.env.CLINICAL_SHOTS+"coverage"+width+".png"});

    const inventory = page.locator("#coverage-connections");
    const findings = inventory.locator('[data-connection-group="findings"]');
    const annotation = findings.getByRole("row").filter({ hasText: "Findings recorded on a source disease" });
    assert.equal(await findings.getAttribute("open"), null);
    await findings.locator("summary").focus();
    await page.keyboard.press("Enter");
    await annotation.waitFor();
    assert.equal(await annotation.locator("td").innerText(), counts.get("ANNOTATED_WITH").toLocaleString("en-US"));
    assert.equal(await annotation.locator("td").evaluate(cell => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      return range.getClientRects().length;
    }), 1, "A numeric count should fit on one line");
    assert.equal(await annotation.locator(".coverage-raw-name").isVisible(), false);
    await inventory.getByRole("checkbox", { name: "Show relationship names" }).check();
    assert.equal(await annotation.locator(".coverage-raw-name").innerText(), "ANNOTATED_WITH");

    const search = inventory.getByLabel("Find a connection");
    await search.fill("ANNOTATED_WITH");
    assert.equal(await inventory.locator("tbody tr").count(), 1);
    assert.match(await inventory.getByRole("status").innerText(), /1 relationship type matched/);
    await search.fill("impossible inventory term");
    assert.match(await inventory.getByRole("status").innerText(), /No connections match/);
    await search.fill("");
    assert.equal(await inventory.locator("tbody tr").count(), data.relations.length);
    assert.equal(await findings.getAttribute("open"), "");
    await noOverflow();

    const trace = page.locator("#coverage-trace");
    await trace.locator(".proof-path").waitFor();
    await trace.getByRole("switch", { name: "Disease link" }).click();
    await trace.getByText("No publication path requested", { exact: true }).waitFor();
    await trace.getByRole("switch", { name: "Disease link" }).click();
    await trace.getByText(/source records? found/).waitFor();
    await trace.locator(".proof-query summary").click();
    await trace.locator(".query-view button").waitFor();
    if (data.products) {
      await trace.locator("select").selectOption("E_97");
      await trace.getByText("Finding linked, no matching source row").waitFor();
      await trace.locator('a[href*="0033050"]').waitFor();
      await trace.getByRole("switch", {name:"Disease link"}).click();
      await trace.getByText("No publication path requested",{exact:true}).waitFor();
      await noOverflow();
    }

    await search.fill("ANNOTATED_WITH");
    await page.getByRole("link", { name: "Verify the file", exact: true }).click();
    const files = page.locator("#coverage-file");
    assert.equal(await files.getAttribute("open"), "");
    assert.equal(await files.locator("pre").first().innerText(), data.sha256);
    assert.equal(await files.getByRole("link", { name: /medgraph\.rl/ }).count(), Number(data.downloadable));
    assert.equal(await search.inputValue(), "ANNOTATED_WITH", "Jumping to the file should preserve the filter");
    assert.equal(inventoryRequests, width === 390 ? 2 : 1);
    await noOverflow();

    if (pair) {
      await page.goto(base + "/?" + new URLSearchParams({ view: "coverage", audit: "conflict", q: pair.rx })
        + "#medicine-identity-audit");
      const audit = page.locator("#medicine-identity-audit");
      await audit.locator(".audit-pair").first().waitFor();
      assert.equal(await audit.getAttribute("data-group"), "conflict");
      assert.equal(await audit.locator("input").inputValue(), pair.rx);
      assert.equal(await audit.locator("h2").evaluate(el => document.activeElement === el), true);
      assert.match(await audit.locator(".audit-pair").first().innerText(), new RegExp(pair.rx));
      await noOverflow();
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`Verified grouped counts, filters, trace, audit link and file controls at ${width}px.`);
  }
} finally {
  await browser.close();
}
