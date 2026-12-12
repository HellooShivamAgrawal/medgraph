// Test the live identity audit and links on the research edition.
import assert from "node:assert/strict";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const base = process.env.MEDGRAPH_TEST_BASE || "http://127.0.0.1:" + (process.env.MEDGRAPH_PORT || 4178);
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });
const widths = (process.env.MEDGRAPH_TEST_WIDTHS || "1280,390,320").split(",").map(Number);
const route = (view, fields = {}) => base + "/?" + new URLSearchParams({ view, ...fields });
// Pinned checks independent of the response's presentation order.
const codes = [
  ["RXNORM:15202", "DRUGBANK:DB00278", "IY90U61Z3S", "0DW7MIH1VX", "514ad15b-d060-9d65-e063-6294a90a6188", 6],
  ["RXNORM:19552", "DRUGBANK:DB01150", "4W0459ZA4V", "S1SDI2FJIY", "dc3e9cae-6f4f-4045-a11e-2fbf7f94c3c0", 6],
  ["RXNORM:9913", "DRUGBANK:DB00464", "Q1SUG5KBD6", "2X50FW96YS", "997394e1-ec1f-4093-e053-2a95a90a0ea0", 5],
];
try {
  const requestPage = await browser.newPage();
  const response = await requestPage.request.get(base + "/api/audit");
  assert.equal(response.status(), 200);
  const groups = Object.fromEntries((await response.json()).groups.map(({ key, rows }) => [key, rows]));
  assert.deepEqual(Object.fromEntries(Object.entries(groups).map(([k,rows])=>[k,rows.length])),
    { conflict:36, same:1160, incomplete:209, discovery:92 });
  const conflict = groups.conflict.find(row => row.rxName.toLowerCase() === "lisinopril") || groups.conflict[0];
  assert.ok(conflict?.rx && conflict.drug);
  await requestPage.close();

  for (const width of widths) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, reducedMotion: "reduce" });
    const errors = [];
    page.setDefaultTimeout(12000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("response", r => { if (r.status() >= 400) errors.push([r.url(), r.status()]); });
    const mini = page.locator(".identity-mini");
    const pair = mini.locator(".identity-mini-pair").first();
    const checkWidth = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `${width}px horizontal overflow`);
    const pressEnter = async locator => {
      await locator.focus();
      await page.keyboard.press("Enter");
    };
    const shot = async (name, target) => {
      await checkWidth();
      await target.evaluate(el => el.scrollIntoView({ block: "start" }));
      if (process.env.CLINICAL_SHOTS)
        await page.screenshot({ path: process.env.CLINICAL_SHOTS + "identity-" + name + width + ".png" });
    };

    await page.goto(route("medicine"));
    await mini.locator("[data-identity-status]").filter({hasText:/36 name matches to review/}).waitFor();
    assert.equal(await mini.getAttribute("open"), null);
    await pressEnter(mini.locator("summary"));
    await pair.waitFor();
    await checkWidth();

    const miniLabels={ conflict:/Different items/,same:/Same item/,incomplete:/Unresolved/,discovery:/Candidates|Extra pairs/ };
    for (const [key, rows] of Object.entries(groups)) {
      const button = mini.locator(`[data-identity-group="${key}"]`);
      await pressEnter(button);
      assert.equal(await mini.getAttribute("data-identity-group"), key);
      assert.equal(await button.getAttribute("aria-pressed"), "true");
      assert.match(await button.innerText(), miniLabels[key]);
      assert.equal(await button.locator("b").innerText(), rows.length.toLocaleString("en-US"));
      if (rows.length) {
        const seen = await pair.locator(".identity-mini-term code").allTextContents();
        assert.ok(rows.some(row => row.rx === seen[0] && row.drug === seen[1]));
        assert.equal((await pair.getByRole("link").all()).length >= 2, true);
      }
      const full = new URL(await mini.locator(".identity-mini-audit").getAttribute("href"), base);
      assert.equal(full.searchParams.get("audit"), key);
      assert.equal(full.hash, "#medicine-identity-audit");
    }

    await page.goto(route("medicine", { term: conflict.rx }));
    const splitStatus=mini.locator("[data-identity-status]").filter({hasText:/Different Wikidata items/});
    await splitStatus.waitFor();
    assert.equal(await mini.getAttribute("open"), null);
    await pressEnter(mini.locator("summary"));
    await pair.waitFor();
    assert.deepEqual(await pair.locator(".identity-mini-term code").allTextContents(), [conflict.rx, conflict.drug]);
    assert.equal(await pair.getByRole("link", { name: conflict.rxItem }).count(), 1);
    assert.equal(await pair.getByRole("link", { name: conflict.drugItem }).count(), 1);
    assert.match(await mini.locator(".identity-mini-result").innerText(), /keeps the evidence.*separate/i);
    assert.match(await mini.locator(".identity-mini-result").innerText(), /lisinopril anhydrous/i);
    await shot("mini", mini);
    await checkWidth();
    await mini.locator(".identity-mini-audit").click();

    const fullAudit = page.locator("#medicine-identity-audit");
    await fullAudit.locator(".audit-pair").first().waitFor();
    assert.equal(await fullAudit.getAttribute("data-group"), "conflict");
    assert.equal(await fullAudit.locator("input").inputValue(), conflict.rx);
    assert.equal(await fullAudit.locator("h2").evaluate(el => document.activeElement === el), true);
    const partner = fullAudit.locator(".audit-pair .audit-term").last().getByRole("link");
    const destination = new URL(await partner.getAttribute("href"), base);
    assert.equal(destination.searchParams.get("view"), "medicine");
    assert.equal(destination.searchParams.get("term"), conflict.drug);
    await partner.click();
    await splitStatus.waitFor();
    assert.equal(new URL(page.url()).searchParams.get("term"), conflict.drug);
    await page.goBack();
    await fullAudit.locator(".audit-pair").first().waitFor();
    assert.equal(await fullAudit.locator("input").inputValue(), conflict.rx);
    await page.goto(route("coverage") + "#medicine-identity-audit");
    const story=fullAudit.locator(".id-story");
    const search=fullAudit.locator("input");
    const filter=fullAudit.locator("[data-check]");
    const picker=fullAudit.locator("[data-pair-rx]");
    const scope=story.locator(".id-scope");
    const method=async value=>{
      const button=fullAudit.locator('[data-method="'+value+'"]');
      await pressEnter(button);
      assert.equal(await button.getAttribute("aria-pressed"),"true");
      assert.equal(await story.locator(".id-q").count(),value==="name"?0:2);
      assert.equal(await story.locator(".id-codes").count(),value==="name"?0:1);
    };
    const pickerValues=()=>picker.locator("option").evaluateAll(options=>options.map(o=>o.value).sort());
    await story.waitFor();
    assert.equal(await fullAudit.getAttribute("data-group"),"conflict");
    assert.equal(await filter.inputValue(),"all");
    assert.equal(await picker.inputValue(),"RXNORM:15202");
    assert.equal((await pickerValues()).length,36);
    assert.match(await fullAudit.innerText(),/1,405/);
    assert.match(await scope.innerText(),/argatroban anhydrous/i);
    await shot("default",fullAudit);
    await method("name");
    assert.match(await scope.innerText(),/Argatroban[\s\S]+5 PrimeKG/i);
    await shot("merge",fullAudit);
    await method("graph");
    await filter.selectOption("different");
    assert.deepEqual(await pickerValues(),codes.map(c=>c[0]).sort());
    for(const [rx,drug,spl,wiki,setid,version] of codes) {
      await picker.selectOption(rx);
      const row=groups.conflict.find(r=>r.rx===rx);
      const recordLinks=story.locator(".id-branch .audit-term a");
      const ids=await recordLinks.evaluateAll(links=>links.map(a=>new URL(a.href).searchParams.get("term")));
      assert.deepEqual(ids,[rx,drug]);
      assert.equal(new URL(page.url()).searchParams.get("pairRx"),rx);
      const linked=await story.locator(".id-q a").evaluateAll(links=>links.map(a=>a.href));
      assert.deepEqual(linked,[row.check.left,row.check.right].map(r=>"https://www.wikidata.org/wiki/Special:PermanentLink/"+r.revision));
      assert.match(await story.locator(".id-codes").innerText(),/Different substance codes/i);
      const overview=new URL(await story.locator('.id-codes a[href*="drugInfo.cfm"]').getAttribute("href"));
      assert.equal(overview.origin,"https://dailymed.nlm.nih.gov");
      assert.equal(overview.searchParams.get("setid"),setid);
      assert.ok((await story.locator(".id-codes").innerText()).includes("v"+version));
      assert.deepEqual(await story.locator(".id-code-pair a").evaluateAll(links=>links.map(a=>new URL(a.href).pathname.split("/").at(-1))),[spl,wiki]);
      await shot("codes-"+rx.slice(7)+"-",story);
      await pressEnter(story.locator(".id-sources summary"));
      const sources=story.locator(".id-sources");
      const archive=new URL(await sources.locator('a[href*="getFile.cfm"]').getAttribute("href"));
      assert.equal(archive.origin,"https://dailymed.nlm.nih.gov");
      assert.equal(archive.searchParams.get("setid"),setid);
      assert.equal(archive.searchParams.get("version"),String(version));
      assert.ok((await sources.innerText()).includes(row.check.product.sha256));
      assert.equal(row.check.product.ingredient.unii,spl);
      await shot("sources-"+rx.slice(7)+"-",sources);
    }
    await page.reload();
    await story.waitFor();
    assert.equal(await picker.inputValue(),codes.at(-1)[0]);
    assert.equal(await filter.inputValue(),"different");
    await filter.selectOption("form");
    const forms=groups.conflict.filter(r=>r.path.form);
    assert.equal(forms.length,19);
    assert.deepEqual(await pickerValues(),forms.map(r=>r.rx).sort());
    await picker.selectOption(conflict.rx);
    assert.equal(new URL(await scope.locator("a").getAttribute("href"),base).searchParams.get("term"),conflict.path.form);
    await pressEnter(story.locator(".id-sources summary"));
    assert.match(await story.locator(".id-sources").innerText(),/RXNREL\.RRF/);
    await shot("form",story);
    await filter.selectOption("pool");
    const pooled=groups.conflict.filter(r=>r.pool);
    assert.equal(pooled.length,25);
    assert.deepEqual(await pickerValues(),pooled.map(r=>r.rx).sort());
    await picker.selectOption("RXNORM:4126");
    await method("name");
    assert.match(await scope.innerText(),/Ethyol[\s\S]+13 PrimeKG/i);
    await method("graph");
    await search.fill("0dw7mih1vx");
    assert.deepEqual(await pickerValues(),["RXNORM:15202"]);
    await search.fill("No record matches this phrase");
    await pressEnter(fullAudit.locator("[data-reset]"));
    assert.equal(await search.inputValue(),"");
    assert.equal((await pickerValues()).length,36);
    await pressEnter(fullAudit.locator("[data-audit-group=incomplete]"));
    assert.match(await fullAudit.locator(".audit-description").innerText(),/101.*absent.*100.*ambiguous.*8.*both/i);
    assert.equal(await filter.isVisible(),false);
    assert.equal(await fullAudit.locator(".audit-pair").count(),3);
    await shot("unresolved",fullAudit);
    await pressEnter(fullAudit.locator(".audit-pages button").last());
    assert.match(await fullAudit.locator(".audit-pages span").innerText(),/4–6 of 209/);
    await search.fill("argatroban");
    assert.equal(await fullAudit.getAttribute("data-group"),"conflict");
    assert.equal(await picker.inputValue(),"RXNORM:15202");
    await pressEnter(fullAudit.locator(".audit-controls summary"));
    const queries=fullAudit.locator("[data-audit-query]");
    assert.equal(await queries.locator("option").count(),4);
    await queries.locator("select").selectOption("1");
    assert.match(await queries.locator(".query-view-code").innerText(),/RXNORM_FORM_OF/);
    await pressEnter(fullAudit.locator(".id-method summary"));
    const methodText=await fullAudit.locator(".id-method").innerText();
    assert.match(methodText,/19 form links/);
    assert.match(methodText,/3 differences in substance codes/);
    assert.match(methodText,/25 possible evidence merges/);
    await checkWidth();
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`Verified medicine identity links, code comparisons, source versions and audit filters at ${width}px.`);
  }

  const failure = await browser.newPage();
  await failure.route("**/api/audit", route => route.fulfill({ status: 503, json: { error: "Temporary fixture failure" } }));
  await failure.goto(route("medicine"));
  await failure.locator(".identity-mini summary").getByText("Audit unavailable").waitFor();
  await failure.locator(".identity-mini summary").click();
  await failure.locator(".identity-mini").getByText("Could not read the medicine identity audit.").waitFor();
  await failure.unroute("**/api/audit");
  await failure.getByRole("button", { name: "Try again", exact: true }).click();
  await failure.locator(".identity-mini-pair").first().waitFor();
  await failure.close();
  console.log("Verified unavailable state and successful retry.");
} finally {
  await browser.close();
}
