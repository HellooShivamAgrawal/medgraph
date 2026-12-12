// Browser regression with a fictional note and a stubbed optional AI response.
import assert from "node:assert/strict";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const base = process.env.MEDGRAPH_TEST_BASE || "http://127.0.0.1:" + (process.env.MEDGRAPH_PORT || 4178);
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });

try {
  for (const width of (process.env.MEDGRAPH_TEST_WIDTHS || "1280,390,320").split(",").map(Number)) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const fit = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.goto(base + "/?view=case");
    await page.getByRole("heading", { name: "Case notes", exact: true }).waitFor();
    await page.getByRole("button", { name: /Cough and fever/ }).click();
    await page.getByRole("heading", { name: "Review the note", exact: true }).waitFor();
    assert.ok(await page.getByText("138/84 mmHg", { exact: true }).isVisible());
    assert.ok(await page.getByText("38.2 °C", { exact: true }).isVisible());
    await fit();
    if (process.env.MEDGRAPH_CASE_SNAPSHOT_DIR) await page.screenshot({ path: `${process.env.MEDGRAPH_CASE_SNAPSHOT_DIR}/review-${width}.png`, fullPage: true });
    await page.locator('input[value="blood-pressure"]').uncheck();
    await page.getByRole("button", { name: /Use reviewed details/ }).click();
    await page.getByRole("heading", { name: "Explore case evidence", exact: true }).waitFor();
    assert.ok(await page.getByRole("heading", { name: "Measurements from the note" }).isVisible());
    assert.equal(await page.getByText("138/84 mmHg", { exact: true }).count(), 0);
    assert.ok(await page.getByRole("region", { name: "Related public references" })
      .getByRole("link", { name: "Pneumonia", exact: true }).isVisible());
    const before = await page.getByRole("heading", { name: /linked source records/ }).textContent();
    await fit();
    if (process.env.MEDGRAPH_CASE_SNAPSHOT_DIR) await page.screenshot({ path: `${process.env.MEDGRAPH_CASE_SNAPSHOT_DIR}/result-${width}.png`, fullPage: true });
    if (width === 390 && ["localhost", "127.0.0.1"].includes(new URL(base).hostname)) {
      let received;
      await page.route("**/api/case/followups", (route) => {
        received = route.request().postDataJSON();
        assert.deepEqual(Object.keys(received).sort(), ["ageBand", "candidates", "findings"]);
        assert.equal(received.ageBand, "65-plus");
        assert.ok(received.findings.length && received.findings.every(({ id }) => /^HP:\d{7}$/.test(id)));
        assert.equal(route.request().headers()["x-case-token"], "test-only");
        return route.fulfill({ json: { id: received.candidates[1] } });
      });
      await page.getByText("Optional AI suggestions", { exact: true }).click();
      await page.getByLabel("OpenRouter key (optional)").fill("test-only");
      await page.getByRole("button", { name: "Suggest follow-ups with AI" }).click();
      await page.getByText("AI suggestion from the graph", { exact: true }).waitFor();
      assert.ok(received);
      await page.getByRole("button", { name: "Not sure", exact: true }).click();
      await page.getByText(/Kept all \d+ current records/).waitFor();
      assert.equal(await page.getByRole("heading", { name: /linked source records/ }).textContent(), before);
    } else {
      await page.getByRole("button", { name: "Yes", exact: true }).click();
      await page.getByText(/→ \d+ linked records/).waitFor();
    }
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.getByRole("heading", { name: before.trim(), exact: true }).waitFor();
    if (width === 390) {
      await page.getByRole("button", { name: "Clear case", exact: true }).click();
      await page.getByRole("textbox", { name: "Case notes" }).fill("A young adult develops sharp chest pain after a respiratory illness. It worsens with inspiration and lying flat and improves on leaning forward. The ECG shows widespread concave ST elevation and PR depression.");
      await page.getByRole("button", { name: "Review note", exact: true }).click();
      await page.getByRole("button", { name: "Use reviewed details", exact: true }).click();
      const headline = page.getByRole("heading", { name: "Public references sharing findings" });
      await headline.waitFor();
      assert.ok(await page.getByRole("link", { name: /Diagnosis of acute pericarditis/ }).isVisible());
      assert.equal(await page.getByRole("heading", { name: /^0 linked/ }).count(), 0);
      await fit();
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`Case Notes passed at ${width}px`);
  }
} finally {
  await browser.close();
}
