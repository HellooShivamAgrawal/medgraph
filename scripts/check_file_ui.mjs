// Exercise the same live Relate file in Benchmark and Coverage, including a failed replay.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const base = process.env.MEDGRAPH_TEST_BASE || "http://127.0.0.1:" + (process.env.MEDGRAPH_PORT || 4178);
const widths = (process.env.MEDGRAPH_TEST_WIDTHS || "1280,815,390,320").split(",").map(Number);
const cypher = (await readFile(new URL("../queries/negative-evidence.cypher", import.meta.url), "utf8")).trim();
const statuses = { yes: "Fever recorded", missing: "Fever unrecorded", no: "Fever explicitly absent" };
const expected = [
  ["MONDO:0008294", "ORPHA:79276", "yes", [286481], [286451], [286464], []],
  ["MONDO:0008753", "ORPHA:56", "missing", [183935], [183930], [], []],
  ["MONDO:0007369", "ORPHA:79273", "no", [286420], [286430], [], [286439]],
];
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });

try {
  for (const width of widths) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      if (/^\/api\/(storage|grounding-evaluation)$/.test(new URL(request.url()).pathname)) {
        errors.push("Requested retired data " + request.url());
      }
    });
    const fit = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      width + "px horizontal overflow");
    const shot = async name => {
      if (process.env.CLINICAL_SHOTS) await page.screenshot({ path: process.env.CLINICAL_SHOTS + name + width + ".png", fullPage: true });
    };
    const replay = async trigger => {
      const [response] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === "/api/replay"), trigger(),
      ]);
      assert.equal(response.status(), 200);
      const data = await response.json();
      assert.deepEqual(data.rows.map(r => [r.mondo, r.source, r.fever, r.darkUrineLines, r.backPainLines,
        r.positiveLines, r.negativeLines]), expected);
      assert.equal(data.cypher.trim(), cypher);
      await page.locator(".st-records article").nth(2).waitFor();
      assert.equal(await page.locator(".st-records article").count(), 3);
      assert.deepEqual(await page.locator(".st-result-tag").allInnerTexts(), data.rows.map(r => statuses[r.fever]));
      assert.equal(await page.locator(".storage-view table").count(), 0);
      assert.doesNotMatch(await page.locator(".storage-view").innerText(), /in.memory|memory store|MiB|median latency/i);
      await fit();
      return data;
    };
    const study = name => page.goto(base + "/?view=benchmark&study=" + name);
    const { bundle, rows } = await replay(() => study("storage"));
    assert.ok(Number.isSafeInteger(bundle.bytes) && bundle.bytes > 0);
    assert.match(bundle.name, /\.rl$/);
    assert.match(bundle.sha256, /^[a-f0-9]{64}$/);
    const mb = (bundle.bytes / 1e6).toFixed(2) + " MB";
    const file = page.locator("[data-file]");
    assert.ok((await file.innerText()).includes(bundle.name));
    assert.equal(await file.locator("small").innerText(), mb);
    await shot("file-replay");
    for (const [index, row] of rows.entries()) {
      const card = page.locator(".st-records article").nth(index);
      const link = card.getByRole("link", { name: row.disease, exact: false });
      assert.equal(new URL(await link.getAttribute("href"), base).searchParams.get("term"), row.mondo);
      await card.locator("summary").click();
      const source = card.locator("details");
      const text = await source.innerText();
      assert.ok(text.includes(row.source) && text.includes(row.mondo));
      const lines = [row.darkUrineLines, row.backPainLines, row.positiveLines, row.negativeLines].flat();
      assert.deepEqual(await source.locator("p").allInnerTexts(), lines.map((line, i) =>
        ["Dark urine", "Back pain", row.fever === "yes" ? "Fever present" : "Fever absent"][i]
          + " · line " + line.toLocaleString("en-US")));
      assert.match(await source.locator("a").getAttribute("href"), /phenotype\.hpoa$/);
      await fit();
    }
    const details = page.locator(".st-replay-details");
    await details.locator("summary").click();
    assert.equal((await details.locator(".rq-code").textContent()).trim(), cypher);
    assert.equal(await details.locator("code").innerText(), bundle.sha256);
    assert.ok((await details.innerText()).includes(bundle.bytes.toLocaleString("en-US") + " bytes"));
    const download = await page.request.get(new URL(await details.locator("a[download]").getAttribute("href"), base).href);
    assert.equal(download.status(), 200);
    assert.equal((await download.text()).trim(), cypher);
    await fit();

    const run = page.getByRole("button", { name: "Run again" });
    assert.deepEqual((await replay(() => run.click())).bundle, bundle);
    await page.route("**/api/replay", route => route.fulfill({ status: 503, body: "Unavailable" }), { times: 1 });
    await run.click();
    const retry = page.getByRole("button", { name: "Try again" });
    await retry.waitFor();
    assert.equal(await file.innerText(), "");
    assert.equal(await page.locator(".st-records article").count(), 0);
    assert.match(await page.locator(".st-status").innerText(), /couldn.t read/i);
    assert.deepEqual((await replay(() => retry.click())).bundle, bundle);
    assert.deepEqual((await replay(() => study("grounding"))).bundle, bundle);
    assert.equal(new URL(page.url()).searchParams.get("study"), "storage");
    assert.equal(await page.locator(".studies a[aria-current='page'][href*='study=storage']").count(), 1);

    await page.goto(base + "/?view=coverage");
    const line = page.locator(".coverage-file-line");
    await line.waitFor();
    assert.ok((await line.innerText()).includes(bundle.name));
    assert.ok((await line.innerText()).includes(mb));
    await fit();
    await shot("file-coverage");
    assert.deepEqual(errors, []);
    await page.close();
    console.log("Verified source rows, query, replay, retry and Coverage at", width, bundle.name, mb);
  }
} finally {
  await browser.close();
}
