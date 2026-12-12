// Browser regression for the saved 100 cases, live branching and linked studies.
import assert from "node:assert/strict";
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const base=process.env.MEDGRAPH_TEST_BASE || "http://127.0.0.1:"+(process.env.MEDGRAPH_PORT || 4178);
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
try {
 for(const width of (process.env.MEDGRAPH_TEST_WIDTHS || "1280,390,320").split(",").map(Number)) {
  const page=await browser.newPage({viewport:{width,height:width>900?910:844},reducedMotion:"reduce"});
  const errors=[];
  const removedRequests=[];
  page.on("request",r=>{
    const path=new URL(r.url()).pathname;
    if(["/api/evaluation","/api/grounding-evaluation"].includes(path))removedRequests.push(path);
  });
  page.setDefaultTimeout(20000);
  page.on("pageerror",e=>errors.push(e.message));
  page.on("response",r=>{if(r.status()>=400) errors.push([r.status(),r.url()]);});
  const el=s=>page.locator(s).first();
  const check=async(s,pattern)=>{
    await el(s).waitFor();
    if(pattern)assert.match(await el(s).innerText(),pattern);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+" px overflow at "+s);
  };
  const shot=async id=>{if(process.env.CLINICAL_SHOTS)await page.screenshot({path:process.env.CLINICAL_SHOTS+id+width+".png"});};
  const step=async (id,n)=>{
    await check("[data-step='"+n+"'][aria-pressed=true]");
    assert.equal(await el("[data-case]").inputValue(),id);
    const url=new URL(page.url());
    assert.equal(url.searchParams.get("case"),id);
    assert.equal(url.searchParams.get("step"),String(n));
    assert.equal(await el("[data-prev]").isDisabled(),n===1);
    assert.equal(await el("[data-next]").isDisabled(),n===4);
    const lines=await page.locator(".dx-q strong").evaluateAll(badges=>badges.map(badge=>{
      const range=document.createRange();
      range.selectNodeContents(badge);
      return range.getClientRects().length;
    }));
    assert.deepEqual(lines,[1,1],width+" px reply badges must display on one line");
  };
  const study=async key=>{
    const link=".studies [href*='study="+key+"']";
    if(await el(".studies select").isVisible())await el(".studies select").selectOption(key);
    else await el(link).click();
    await el(link+"[aria-current]").waitFor({state:"attached"});
  };
  const report=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/diagnostic-study");
  await page.goto(base+"/?view=benchmark");
  const {labels}=await (await report).json();
  const conditions=new Map(labels.map(l=>[l.id,l.name]));
  await check("[data-note]",/fever/i);
  await page.evaluate(()=>document.fonts.ready);
  await step("DX052",2);
  assert.equal(await page.locator("[data-case] option").count(),100);
  await check(".dx-fixed .dx-q",/sweating/i);
  await check(".dx-fixed .dx-q strong",/^No$/);
  await check(".dx-fixed .dx-lead b",/Viral pharyngitis/);
  await check(".dx-adaptive .dx-q",/hoarse/i);
  await check(".dx-adaptive .dx-q strong",/^Yes$/);
  await check(".dx-adaptive .dx-lead b",/Acute laryngitis/);
  await check(".dx-target",/Acute laryngitis/);
  await shot("dx");
  await el("[data-prev]").click();
  await step("DX052",1);
  assert.equal(await el(".dx-fixed .dx-q").innerText(),await el(".dx-adaptive .dx-q").innerText());
  for(const n of [2,3,4]){
    await el("[data-next]").click();
    await step("DX052",n);
  }
  await check(".dx-adaptive .dx-hit");
  await el("[data-counter]").click();
  await step("DX066",4);
  await check(".dx-fixed .dx-lead b",/Influenza/);
  await check(".dx-fixed .dx-hit");
  await check(".dx-adaptive .dx-lead b",/Pneumonia/);
  assert.equal(await page.locator(".dx-adaptive .dx-hit").count(),0);
  await shot("dxmiss");
  await el("[data-counter]").click();
  await step("DX052",2);

  const reply=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/diagnostic-study/run");
  await el("[data-replay]").click();
  const replay=await reply;
  assert.equal(replay.status(),200);
  const replayParams=new URL(replay.url()).searchParams;
  assert.equal(replayParams.get("case"),"DX052");
  assert.equal(replayParams.get("order"),"both");
  const saved=await replay.json();
  assert.equal(saved.matches,true);
  assert.equal(saved.adaptive.steps.length,4);
  assert.equal(saved.fixed.steps.length,4);
  assert.ok(saved.reads.some(r=>r.cypher.includes("DDX_TRAIN_RATE") && r.rows>0));
  const {variants}=saved.adaptive.steps[1];
  assert.notEqual(variants.yes.leader,variants.no.leader);
  await check("[data-reply=yes][aria-pressed=true]");
  for(const value of ["no","unknown","yes"]){
    await el("[data-reply="+value+"]").click();
    await check("[data-reply="+value+"][aria-pressed=true]");
    const expected=variants[value];
    const actual=await page.locator(".dx-outcome strong").allTextContents();
    assert.deepEqual(actual,[conditions.get(expected.leader),expected.next.text]);
    await check(".dx-adaptive .dx-lead b",/Acute laryngitis/);
    if(value==="no")await shot("dxreply");
  }
  await el(".dx-try summary").click();
  await check("[data-dx-query].query-view",/Training counts/);
  await el("[data-case]").selectOption("DX100");
  await el("[data-step='3']").click();
  await step("DX100",3);
  assert.equal(await el("[data-verified]").textContent(),"");
  assert.equal(await el("[data-replay]").isDisabled(),false);
  await page.reload();
  await step("DX100",3);
  await check(".dx-target",/Acute pulmonary edema/);
  await el("[data-case]").selectOption("DX052");
  await check(".dx-results",/13 cases/);
  assert.deepEqual(await page.locator(".dx-results progress").evaluateAll(nodes=>nodes.map(n=>[n.value,n.max])),[[58,100],[67,100]]);
  await el(".dx-results").evaluate(x=>x.scrollIntoView());
  await shot("dxresults");
  await el(".dx-foot details:first-child summary").click();
  await check(".dx-foot details:first-child[open]",/100 DDXPlus examples/);
  assert.equal(await page.locator("[data-larger]").count(),0);
  await el(".dx-trials summary").click();
  await check("[data-trials]",/GPT-OSS 120B/);
  await check("[data-trials]",/DX052/);
  assert.equal(await page.locator("[data-trials] .dx-model").count(),2);
  await check(".dx-trials a[download]",/800/);
  await study("packs");
  await check("[data-pc-result]");
  await shot("packstudy");
  await study("paths");
  await check(".path-diagram");
  const destinations=["Follow-up questions","Compare packs","Linked records","Why one .rl file?"];
  assert.deepEqual((await page.locator(".studies a").allTextContents()).map(x=>x.trim()),destinations);
  assert.deepEqual(await page.locator(".studies option").allTextContents(),destinations);
  assert.equal(await page.locator(".studies select").inputValue(),"paths");
  assert.equal(await page.locator(".studies a[href*='study=tools'],.studies option[value=tools]").count(),0);
  if(await el(".studies select").isVisible()){
    assert.equal(await page.locator(".studies a:visible").count(),0);
  }else{
    const rects=await page.locator(".studies a:visible").evaluateAll(items=>items.map(x=>x.getBoundingClientRect().top));
    assert.equal(rects.length,4);
    assert.equal(new Set(rects).size,1);
  }
  await shot("linked");
  const pair=()=>new URL(page.url()).searchParams.get("pair");
  assert.equal(pair(),"0");
  assert.equal(await page.locator(".path-medication").count(),await page.locator('body[data-edition="starter"]').count()?0:1);
  await el(".path-demo:is(button,a),.path-demo button,.path-demo a").click();
  await check(".path-ai",/Yes/);
  await check(".path-ai",/different entries/i);
  assert.equal(pair(),"4");
  await shot("cx");
  await el("[data-pair=supported]").click();
  await page.locator(".path-ai").filter({hasText:/same entry/i}).first().waitFor();
  await check(".path-ai",/Yes/);
  assert.equal(pair(),"5");
  await study("storage");
  await check("[data-file]",/\.rl/);
  await check(".st-records",/Fever unrecorded/);
  await check(".st-records",/Fever explicitly absent/);
  await check(".st-records",/Fever recorded/);
  await shot("dxfile");
  for(const legacy of ["interview","grounding"]){
    await page.goto(base+"/?view=benchmark&study="+legacy);
    await check(".dx-lab, .st-records, .path-diagram, .mt-question h3, [data-pc-result]");
    assert(!["interview","grounding"].includes(new URL(page.url()).searchParams.get("study")));
    assert.doesNotMatch(await page.locator(".benchmark").textContent(),/3,462|eight-question|Qwen|Local model|Interview results/i);
    assert.equal(await page.locator("[data-larger],.grounding-view").count(),0);
  }
  assert.deepEqual(removedRequests,[]);
  assert.deepEqual(errors,[]);
  console.log("Verified paired interviews, live reply changes and benchmark navigation at",width);
  await page.close();
 }
} finally {await browser.close();}
