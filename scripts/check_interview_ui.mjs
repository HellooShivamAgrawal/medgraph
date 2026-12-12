// Optional browser regression for the neutral start and the previously reported Cough path.
import assert from "node:assert/strict";
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const root=process.env.MEDGRAPH_URL || "http://127.0.0.1:"+(process.env.MEDGRAPH_PORT || "4178");
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN || undefined});
const smoke=process.argv.includes("--smoke");
try {
  for (const width of smoke?[1000]:[1366,820,390,320]){
    const page=await browser.newPage({viewport:{width,height:844},hasTouch:width<=390,reducedMotion:"reduce"});
    page.setDefaultTimeout(smoke?35000:10000);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    const reply=id=>page.locator('[data-reply="'+id+'"]');
    const weights=()=>page.locator(".rank-row a,.rank-row b").allTextContents();
    const prompt=()=>page.locator("#current-question").innerText();
    const checkFit=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+"px overflow");
    async function loaded(){
      await page.waitForSelector('.interview[aria-busy="false"] .prompt-card');
      await checkFit();
      assert.equal(await page.locator(".interview [role=alert]").count(),0);
    }
    async function neutral() {
      const looks=await page.locator("[data-reply]").evaluateAll(controls=>controls.map(b=>{
        const {backgroundColor,color,borderColor}=getComputedStyle(b);
        return [backgroundColor,color,borderColor,b.matches(":focus,[aria-pressed=true],[aria-checked=true],[data-saving]")];
      }));
      assert.equal(looks.length,3);
      assert.equal(new Set(looks.map(v=>JSON.stringify(v))).size,1);
      assert.equal(looks[0][3],false);
    }
    async function step(action) {
      const finished=page.waitForResponse(r=>r.url().endsWith("/api/interview"));
      await action();
      const response=await finished;
      assert.equal(response.status(),200);
      const result=await response.json();
      await loaded();
      assert.equal(await page.locator("[data-rewind]").count(),result.history.length);
      if(result.next) {
        assert.equal(await prompt(),result.next.text);
        assert.deepEqual(await page.locator(".question-order li>span:first-child").allTextContents(),
          result.next.contenders.map(c=>c.label));
        await neutral();
      }
      return result;
    }
    const choose=id=>step(()=>width<500?reply(id).tap():reply(id).click());
    const click=selector=>step(()=>page.locator(selector).click());
    await page.goto(root+"/?view=interview");
    await loaded();
    await neutral();
    assert.equal(await page.locator(".starter select").inputValue(),"any");
    assert.equal(await page.locator(".ranks h2").innerText(),"Training mix");
    assert.match(await prompt(),/cough/i);
    assert.ok(await page.locator("[data-undo]").isDisabled());
    assert.equal(await page.locator(".preview[open]").count(),0);
    const start=await step(()=>page.selectOption(".starter select","E_201"));
    assert.equal(start.next.id,"E_66");
    assert.equal(start.next.candidateCount,15);
    assert.equal(new URL(page.url()).searchParams.get("start"),"E_201");
    const base=await weights();
    for(const id of ["E_77","E_97"]){
      const skip=await choose("unknown");
      assert.equal(skip.next.id,id);
      assert.deepEqual(await weights(),base);
      assert.equal(await page.locator(".steps .skip").count(),skip.history.length);
    }
    assert.match(await prompt(),/sore throat/i);
    await page.click(".method summary");
    await page.waitForSelector(".method .rq-code");
    assert.match(await page.locator(".method .rq-code").textContent(),/FOLLOW_UP_TO/);
    await page.selectOption(".method select","1");
    assert.match(await page.locator(".method .rq-code").textContent(),/DDX_TRAIN_RATE/);
    await checkFit();
    const previous=await click("[data-undo]");
    assert.equal(previous.next.id,"E_77");
    await click('[data-rewind="0"]');
    assert.equal(await prompt(),start.next.text);
    const yes=await step(()=>reply("yes").press("Enter"));
    assert.equal(yes.next.id,"E_214");
    assert.notDeepEqual(await weights(),base);
    const no=await click("[data-flip]");
    assert.equal(no.next.id,"E_97");
    assert.equal(no.ranked[0].name,start.next.no);
    await click(".starter [data-reset]");
    assert.equal(await page.locator(".starter select").inputValue(),"any");
    assert.equal(new URL(page.url()).searchParams.has("start"),false);
    if(!smoke) {
      for(let index=0;index<8;index++)await choose("unknown");
      assert.equal(await page.locator("[data-reply]").count(),0);
      assert.match(await prompt(),/No findings confirmed/);
      assert.match(await page.locator(".prompt-middle p").innerText(),/0 answered · 8 skipped/);
      await click("[data-undo]");
      await page.reload();
      await loaded();
      assert.equal(await page.locator("[data-rewind]").count(),7);
      await neutral();
      await page.goto(root+"/?view=interview&start=HP%3A0000651");
      await loaded();
      assert.equal(await page.locator(".starter select").inputValue(),"E_52");
      await page.locator(".sparse").filter({hasText:/Only one label/}).waitFor();
      await neutral();
    }
    assert.deepEqual(errors,[]);
    console.log("Interview passed",width);
    await page.close();
  }
} finally {await browser.close();}
