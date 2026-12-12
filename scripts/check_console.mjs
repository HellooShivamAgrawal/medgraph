// Exercise the browser against the running app and replay its exports on the teaching file.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFile} from "node:fs/promises";

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const server=process.env.MEDGRAPH_URL || "http://127.0.0.1:"+(process.env.MEDGRAPH_PORT || "4178");
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN || undefined});
const quick=process.argv.includes("--smoke");

async function verifyExport(page,step,expected) {
  const download=page.waitForEvent("download");
  await page.click("[data-download]");
  const file=await download;
  assert.equal(file.suggestedFilename(),"medgraph-"+step+".cypher");
  const code=await readFile(await file.path(),"utf8");
  await page.click("[data-copy]");
  await page.waitForFunction(expected=>window.testCopy===expected,code.trim());
  assert.equal(await page.evaluate(()=>window.testCopy),code.trim());
  assert.doesNotMatch(code,/\$(terms|ids)\b/);
  const replay=execFileSync(process.env.RELATE_BIN || ".tools/relate",
    ["query","--database","starter/medgraph.rl","--read-only","--mode","json","--max-rows","0"],
    {input:code,encoding:"utf8",env:{...process.env,RELATE_TELEMETRY:"off"}});
  const {data}=JSON.parse(replay);
  assert.equal(data.length,expected,step);
  if(step==="records")assert.ok(data.some(row=>row.annotations.some(a=>a.line===286439 && a.qualifier==="NOT")));
  console.log("Replayed",step,data.length);
}

try {
  for(const width of quick?[1366]:[1366,390,320]) {
    const page=await browser.newPage({viewport:{width,height:width>500?900:844},hasTouch:width<500,reducedMotion:"reduce"});
    page.setDefaultTimeout(quick?30000:10000);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("response",r=>{if(r.status()>=400)errors.push([r.status(),r.url()]);});
    // Verify clipboard text without modifying the user's clipboard.
    await page.addInitScript(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async t=>{window.testCopy=t;}}}));
    const click=sel=>page.locator(sel).first().click();
    const visible=async sel=>{
      await page.waitForSelector(sel);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+" overflow at "+sel);
    };
    const tabs=()=>page.locator(".rq-tabs span").allTextContents();
    await page.goto(server);
    await visible(".m-row");
    await click("[data-console]");
    await visible(".rq-record");
    assert.deepEqual(await tabs(),["3","3","1","110"]);
    if(!quick && width===1366) {
      for(const [step,count] of Object.entries({findings:3,release:1,comparisons:110,records:3})) {
        await click("[data-step="+step+"]");
        const got=page.waitForResponse(r=>r.url().endsWith("/api/matrix/run"));
        await click("[data-run]");
        assert.equal((await (await got).json()).total,count);
        await page.locator(".rq-output[aria-busy=false]").waitFor();
        await verifyExport(page,step,count);
      }
      await page.locator("[data-step=records]").press("ArrowRight");
      assert.equal(await page.locator(".rq-tabs [aria-selected=true]").getAttribute("data-step"),"release");
      await page.locator("[data-step=release]").press("ArrowLeft");
    }
    const record=page.locator(".rq-record").filter({hasText:"Hereditary coproporphyria"});
    await record.locator("summary").click();
    assert.match(await record.locator(".rq-doc").innerText(),/NOT · Line 286439/);
    await record.getByText("Explore condition",{exact:false}).click();
    await visible(".record h1");
    assert.equal(new URL(page.url()).searchParams.get("term"),"MONDO:0007369");
    if(!quick){
      await click(".atlas-trace summary");
      await visible(".atlas-trace .rq-code");
      const select=page.locator(".atlas-trace select");
      if(await select.count())await select.selectOption({index:1});
      await click(".atlas-trace .query-view-bar button");
      await visible(".atlas-trace .query-view-status:not(:empty)");
    }
    await page.goBack();
    await visible(".rq-code");
    const ids=page.locator(".rq-code .cy-param").first();
    if(width>500)await ids.hover();else await ids.tap();
    await visible(".rq-pop");
    assert.equal(await page.locator(".rq-pop a").count(),2);
    await click(".rq-pop [data-edit-param='1']");
    await visible(".rq-picker");
    await click("[data-delete-param]");
    assert.match(await page.locator(".rq-result-bar").innerText(),/Previous results/);
    if(!quick){
      await click("[data-show-comparison]");
      assert.deepEqual(await page.locator(".m-filters strong").allTextContents(),["1","1","1"]);
      await click("[data-console]");
      await visible("[data-revert]");
    }
    if(width>500)await page.locator("[data-run]").press("Control+Enter");else await click("[data-run]");
    await page.locator(".rq-result-bar strong").filter({hasText:"3 → 8 rows"}).waitFor();
    await click("[data-show-comparison]");
    await visible(".m-row");
    assert.deepEqual(await page.locator(".m-filters strong").allTextContents(),["4","1","3"]);
    await page.goto(server+"/?view=explorer&compare=HP%3A0001251&inspect=HP%3A0001249&query=records");
    await visible(".rq-paging");
    assert.deepEqual(await tabs(),["2","403","1","3,088"]);
    await click("[data-page='10']");
    await page.getByText("11–20 of 403",{exact:true}).waitFor();
    await page.fill(".rq-paging input","ORPHA:20");
    await page.locator(".rq-record small").filter({hasText:/^ORPHA:20\b/}).first().waitFor();
    await click("[data-step=comparisons]");
    await page.fill(".rq-paging input","HP:0001250");
    await page.locator(".rq-paging span").filter({hasText:"1 match"}).waitFor();
    await visible("[data-try='HP:0001250']");
    await click("[data-try='HP:0001250']");
    await page.waitForURL(url=>url.searchParams.get("inspect")==="HP:0001250" && url.searchParams.get("query")==="records");
    await visible(".rq-record");
    assert.equal(await page.locator(".rq-result-bar strong").textContent(),"403 rows");
    if(!quick) {
      await click("[data-param=check]");
      await page.fill(".rq-picker input","Back pain");
      await page.locator(".rq-options button span").filter({hasText:/^Back pain$/}).first().click();
      await click("[data-run]");
      await page.waitForURL(url=>url.searchParams.get("inspect")==="HP:0003418");
      await visible(".rq-record");
      await click(".rq-file");
      await click(".proof-query summary");
      await visible(".proof-query .rq-code");
      if(await page.locator(".identity-audit").count()){
        await click(".identity-audit .audit-controls summary");
        await visible(".identity-audit .rq-code");
      }
      await click("[data-screen=explorer]");
      const box=page.locator(".atlas-search input");
      await box.fill("Double vision + myasthenia gravis");
      await box.press("Enter");
      await click(".multi-result article summary");
      await visible(".multi-result .rq-code");
    }
    assert.deepEqual(errors,[]);
    console.log("Console passed",width);
    await page.close();
  }
}finally{
  await browser.close();
}
