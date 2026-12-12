// Run against the research edition with the pinned PrimeKG, label and FDA records.
import assert from "node:assert/strict";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const base = process.env.MEDGRAPH_TEST_BASE || "http://127.0.0.1:" + (process.env.MEDGRAPH_PORT || 4178);
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });
try {
  for (const width of (process.env.MEDGRAPH_TEST_WIDTHS || "1280,390").split(",").map(Number)) {
    const page = await browser.newPage({ viewport: { width, height: width > 900 ? 920 : 844 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    page.on("response", r => { if (r.status() >= 400) errors.push([r.status(), r.url()]); });
    const panel = page.locator(".relation-content");
    const params = () => new URL(page.url()).searchParams;
    const section = async key => {
      const select = page.locator(".mobile-sections select");
      if (await select.isVisible()) await select.selectOption(key);
      else await page.locator(".relations [data-section='" + key + "']").click();
      assert.equal(params().get("section"), key);
    };
    const screenshot = async (name, target = panel) => {
      assert.equal(params().get("term"), "DRUGBANK:DB00982");
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll(".gx,.gx-filters,.gx-words")].every(el => el.scrollWidth <= el.clientWidth + 1)),
        width + "px overflow in " + name);
      if (!process.env.CLINICAL_SHOTS) return;
      await target.evaluate(el => el.scrollIntoView({ block: el.matches("mark") ? "center" : "start" }));
      await page.screenshot({ path: process.env.CLINICAL_SHOTS + "research-" + name + width + ".png" });
    };
    const filter = async (pattern, selector, count) => {
      const button = panel.locator(".gx-filters button").filter({ hasText: pattern });
      await button.click();
      assert.equal(await button.getAttribute("aria-pressed"), "true");
      assert.equal(Number((await button.innerText()).match(/\d+$/)[0]), count);
      assert.equal(await panel.locator(".gx-entry").count(), count);
      assert.equal(await panel.locator(".gx-words " + selector).count(), count);
    };

    const record = page.waitForResponse(r => new URL(r.url()).pathname === "/api/connections");
    await page.goto(base + "/?view=medicine&term=DRUGBANK%3ADB00982&section=contraindications");
    const { sections } = await (await record).json();
    const reaction = sections.find(s => s.key === "reactions").items.find(i => /^angioedema$/i.test(i.name));
    await panel.locator(".gx header").filter({ hasText: /Isotretinoin · 58 links/ }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.match(await panel.locator(".gx-scope").innerText(), /different meaning/i);
    await filter(/In FDA reports/, "button[data-report-id]", 6);
    await screenshot("reports");
    await panel.locator(".gx-search").fill("angioedema");
    const report = panel.locator(".gx-words button[data-report-id]");
    assert.equal(await report.getAttribute("data-report-id"), reaction.target.id);
    await report.click();
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      await panel.locator(".rp-picked strong").filter({ hasText: /^angioedema$/i }).waitFor();
      assert.equal(params().get("section"), "reactions");
      assert.equal(params().get("report"), reaction.target.id);
      assert.match(await panel.locator(".rp-node[aria-pressed=true]").getAttribute("aria-label"), /^Angioedema, 1 report$/i);
      assert.equal(new URL(await panel.locator(".rp-picked a").getAttribute("href"), base).searchParams.get("term"), reaction.target.id);
    }
    await screenshot("selected");
    await page.goBack();
    await panel.locator(".gx-search").waitFor();
    assert.equal(params().get("section"), "contraindications");
    assert.equal(await panel.locator(".gx-search").inputValue(), "angioedema");
    assert.match(await panel.locator(".gx-filters [aria-pressed=true]").innerText(), /In FDA reports/);
    await panel.locator(".gx-search").fill("");
    assert.equal(params().has("report"), false);
    await filter(/In the label/, "button[data-word]", 8);
    await screenshot("label-links");
    await panel.locator(".gx-entry").filter({ hasText: /osteoporosis/i }).locator("button[data-word]").click();
    const mark = panel.locator("[data-rx=warnings_and_cautions][open] .rx-full mark.current");
    await mark.waitFor();
    assert.match(await mark.innerText(), /^osteoporosis$/i);
    assert.equal(params().get("field"), "warnings_and_cautions");
    await screenshot("label", mark);
    await page.goBack();
    await panel.locator(".gx-filters [aria-pressed=true]").waitFor();
    assert.match(await panel.locator(".gx-filters [aria-pressed=true]").innerText(), /In the label/);

    await section("indications");
    assert.equal(params().has("field"), false);
    const disputed = panel.locator(".gx-entry");
    assert.match(await disputed.innerText(), /Hypertensive disorder/);
    assert.match(await disputed.locator("span.gx-warn").innerText(), /Disputed link/);
    assert.match(await disputed.locator("p.gx-warn").innerText(), /Do not use it as a treatment indication/i);
    await disputed.locator(".item-ref summary").click();
    assert.match(await disputed.innerText(), /kg\.csv rows 347170, 5733970/);
    await screenshot("dispute");
    assert.deepEqual(errors, []);
    console.log("Verified direct PrimeKG research filters, FDA selection and reload, label highlight and disputed use at", width);
    await page.close();
  }
} finally { await browser.close(); }
