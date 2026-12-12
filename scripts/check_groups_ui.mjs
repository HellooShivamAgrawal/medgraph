// Use the research edition with the pinned PrimeKG groups and US labels.
import assert from "node:assert/strict";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const base = process.env.MEDGRAPH_TEST_BASE || "http://127.0.0.1:" + (process.env.MEDGRAPH_PORT || 4178);
const widths = (process.env.MEDGRAPH_TEST_WIDTHS || "1280,390,320").split(",").map(Number);
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });
const medicine = base + "/?view=medicine&term=DRUGBANK%3ADB00982&section=grouped";
try {
  for (const width of widths) {
    const page = await browser.newPage({ viewport: { width, height: width > 900 ? 920 : 844 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(16000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("response", res => { if (res.status() >= 400) errors.push([res.status(), res.url()]); });
    const panel = page.locator(".relation-content");
    const map = panel.locator(".gx-map");
    const members = map.locator("a.gx-member, .gx-member a");
    const search = panel.locator("input.gx-search");
    const picker = panel.locator(".gx-picker select, select.gx-picker");
    const noOverflow = async step => {
      const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll(".gx-map,.gx-picker")].every(el => el.scrollWidth <= el.clientWidth + 1));
      assert.ok(fits, width + "px overflow at " + step);
    };
    const shot = async name => {
      await noOverflow(name);
      if (!process.env.CLINICAL_SHOTS) return;
      await panel.evaluate(el => el.scrollIntoView({ block: "start" }));
      await page.screenshot({ path: process.env.CLINICAL_SHOTS + name + width + ".png" });
    };
    const selectGroup = async pattern => {
      const option = picker.locator("option").filter({ hasText: pattern }).first();
      const value = await option.getAttribute("value");
      assert.ok(value !== null);
      await picker.selectOption(value);
      await map.filter({ hasText: pattern }).waitFor();
    };
    const memberIds = () => members.evaluateAll(links => links.map(link => new URL(link.href).searchParams.get("term")).sort());

    await page.goto(medicine);
    await map.filter({ hasText: /hypertension/i }).waitFor();
    assert.match(await map.innerText(), /4 of 5/i);
    assert.match(await map.innerText(), /disputed/i);
    // The absent fifth ID and the unrelated direct hypertension record must not be filled in.
    assert.deepEqual(await memberIds(), ["MONDO:0001134","MONDO:0001200","MONDO:0005080","MONDO:0100078"]);
    await shot("group-disputed");
    assert.match(await panel.locator(".gx-quote").innerText(), /wording match only[\s\S]*intracranial hypertension/i);
    await panel.locator("[data-list=true]").click();
    assert.equal(await panel.locator(".gx-row").count(), 13);
    await panel.locator(".gx-row").filter({hasText:/hypertension/i}).click();
    await map.waitFor();
    const citation = panel.locator(".item-ref").filter({ hasText: "347171" }).first();
    assert.equal(await citation.getAttribute("open"), null);
    await citation.locator("summary").press("Enter");
    await citation.locator("a").first().waitFor();
    assert.match(await citation.innerText(), /kg\.csv rows 347171, 5733971/);
    await noOverflow("group source");
    await citation.locator("summary").press("Space");

    // The search text appears only on a child, never on its group's name.
    await search.fill("chronic pancreatitis");
    const child = members.filter({ hasText: /chronic pancreatitis/i });
    await child.waitFor();
    assert.ok((await memberIds()).includes("MONDO:0005003"));
    assert.equal(await panel.locator(".gx-words").count(), 0, "Group wording must not pass to a member");
    assert.match(await panel.locator(".gx-number").innerText(), /Showing 1 of 5/);
    await shot("group-member-search");
    await search.fill("no such term abc");
    await panel.locator("[data-clear]").press("Enter");
    assert.equal(await search.inputValue(),"");
    await selectGroup(/anxiety disorder/i);
    const before = await members.count();
    assert.equal(before, 4);
    await panel.locator(".gx-more").first().press("Enter");
    assert.ok(await members.count() > before);
    await shot("group-expanded");

    await selectGroup(/pancreatitis/i);
    await panel.locator("[data-word]").first().click();
    const mark = panel.locator(".rx-full mark").filter({ hasText: /pancreatitis/i }).first();
    await mark.waitFor();
    assert.match(await mark.innerText(), /pancreatitis/i);
    await noOverflow("highlighted label");
    if (process.env.CLINICAL_SHOTS) {
      await mark.evaluate(el => el.scrollIntoView({ block: "center" }));
      await page.screenshot({ path: process.env.CLINICAL_SHOTS + "group-label" + width + ".png" });
    }

    await page.goto(medicine);
    await members.filter({ hasText: /secondary hypertension/i }).press("Enter");
    await page.locator(".record h1").filter({ hasText: /secondary hypertension/i }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("term"), "MONDO:0001200");
    if (new URL(page.url()).searchParams.get("section") !== "grouped") {
      const choice = page.locator(".mobile-sections select");
      if (await choice.isVisible()) await choice.selectOption("grouped");
      else await page.locator(".relations [data-section=grouped]").click();
    }
    if (await search.isVisible()) await search.fill("isotretinoin");
    const reverse = panel.getByRole("link", { name: /isotretinoin/i }).first();
    await reverse.waitFor();
    const medicineHref = new URL(await reverse.getAttribute("href"), page.url());
    assert.equal(medicineHref.searchParams.get("term"), "DRUGBANK:DB00982");
    const viaGroup = panel.getByRole("link", { name: /hypertension/i }).first();
    const groupHref = new URL(await viaGroup.getAttribute("href"), page.url());
    assert.equal(groupHref.searchParams.get("term"), "PRIMEKG:MONDO_GROUP:1200_1134_15512_5080_100078");
    await shot("group-reverse");
    assert.deepEqual(errors, []);
    console.log("Verified disputed and missing group links, member search, switch, expansion, label highlight and reverse navigation at " + width + "px.");
    await page.close();
  }
} finally {
  await browser.close();
}
