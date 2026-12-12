// Optional end-to-end smoke test. Install Playwright locally or set PLAYWRIGHT_MODULE.
import assert from "node:assert/strict";
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const server = "http://127.0.0.1:"+(process.env.MEDGRAPH_PORT || "4178");
const browser = await chromium.launch({ executablePath:process.env.CHROME_BIN || undefined });
try {
  for(const width of [1366,390,320]) {
    const page = await browser.newPage({viewport:{width,height:width>500?900:844},reducedMotion:"reduce"});
    const errors=[];
    page.setDefaultTimeout(14000);
    page.on("pageerror",e=>errors.push(e.message));
    page.on("response",r=>{if(r.status()>=400) errors.push([r.status(),r.url()]);});
    const visible=async selector=> {
      await page.waitForSelector(selector);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+"px overflow at "+selector);
    };
    const click=async selector=>page.locator(selector).first().click();
    const search=async q=>{
      const box=page.locator(".atlas-search input");
      await box.fill(q);
      await box.press("Enter");
    };
    const counts=async wanted=>{
      await page.waitForFunction(wanted=>[...document.querySelectorAll(".m-filters strong")].map(x=>x.textContent).join()===wanted,wanted);
    };
    await page.goto(server);
    await visible(".m-row");
    const starter = await page.locator("body").getAttribute("data-edition")==="starter";
    await counts("1,1,1");
    await click("[data-filter=no]");
    await click(".m-row summary");
    await visible(".m-detail");
    assert.match(await page.locator(".m-detail").innerText(),/NOT · HPOA line 286439/);
    await click("[data-filter=missing]");
    await click(".m-row summary");
    assert.match(await page.locator(".m-detail").innerText(),/No matching annotation/);
    await click('[data-pin="1"]');
    await counts("4,1,3");
    await click("[data-pick=add]");
    await page.fill(".m-picker input","back pain");
    await click('[data-choose="HP:0003418"]');
    await counts("1,1,1");
    await click('[data-pick=check]');
    await page.fill(".m-picker input","abdominal pain");
    await click('[data-choose="HP:0002027"]');
    await counts("2,0,1");
    await page.goBack();
    await counts("1,1,1");
    await search("Dark urine + back pain");
    await counts("1,1,1");
    await search("Double vision + myasthenia gravis");
    await visible(".multi-result article");
    assert.match(await page.locator(".multi-result").textContent(),/ORPHA:589/);
    await click("[data-screen=coverage]");
    await visible(".proof-rows");
    await click(".toggle-path");
    await page.getByText("No publication path requested").waitFor();
    await click(".toggle-path");
    await visible(".proof-rows");
    if(!starter) {
      await visible(".identity-audit");
      await click("[data-audit-group=discovery]");
    }
    await click("[data-screen=interview]");
    await visible(".rank-row");
    const initial = await page.locator(".rank-row a").allTextContents();
    await page.getByRole("button",{name:"Not sure",exact:true}).click();
    await page.getByText(/Not sure skips a question/).waitFor();
    assert.deepEqual(await page.locator(".rank-row a").allTextContents(),initial);
    await page.getByRole("button",{name:"No",exact:true}).click();
    await visible("[data-flip]");
    await click("[data-flip]");
    await page.getByRole("button",{name:/Change last answer to No/}).waitFor();
    await click("[data-screen=explorer]");
    await search("jaundice");
    await visible(".record h1");
    assert.equal((await page.locator(".record h1").innerText()).toLowerCase(),"jaundice");
    assert.equal(new URL(page.url()).searchParams.get("term"),"HP:0000952");
    if(!starter) {
      await visible('[data-answer=yes]');
      await click('[data-answer=yes]');
      await page.getByText("45 in focus",{exact:true}).waitFor();
      await click('.result-evidence');
      await visible('dialog[open] .evidence-row');
      await page.keyboard.press("Escape");
      await click('[data-screen=medicine]');
      await page.fill(".atlas-search input","isotretinoin");
      await click(".atlas-hit");
      await visible(".rx-section");
      assert.equal(new URL(page.url()).searchParams.get("term"),"DRUGBANK:DB00982");
      await click(".record-header [data-section=packs]");
      await visible(".listing");
      assert.equal(await page.locator(".listing").count(),8);
      await click(".record-header [data-field=indications_and_usage]");
      await visible(".rx-section[open]");
      assert.match(await page.locator(".relation-content").textContent(),/nodular acne/i);
      await click("[data-screen=case]");
      await page.fill("#desk-notes","Cough, fever and no shortness of breath.");
      await click(".desk-composer [type=submit]");
      await visible(".case-review");
      await click(".case-review [type=submit]");
      await visible(".jump-interview");
      await click(".jump-interview");
      await visible(".initial-clues summary");
      const transferred = await page.locator(".initial-clues summary").innerText();
      assert.match(transferred,/\(Yes\)/);
      assert.match(transferred,/\(No\)/);
      await click("[data-screen=explorer]");
      await search("Is aspirin safe with warfarin?");
      await visible(".case-answer-text");
      assert.match(await page.locator(".case-answer-text").innerText(),/cannot check individual safety/);
    }
    assert.deepEqual(errors,[]);
    console.log("Verified", starter?"starter":"research", width+"px");
    await page.close();
  }
} finally { await browser.close(); }
