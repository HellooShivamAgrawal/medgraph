// Browser regression for the research edition and its pinned source records.
import assert from "node:assert/strict";

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const base=process.env.MEDGRAPH_TEST_BASE || "http://127.0.0.1:"+(process.env.MEDGRAPH_PORT || 4178);
const widths=(process.env.MEDGRAPH_TEST_WIDTHS || "1280,390,320").split(",").map(Number);
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN || undefined});
try {
  for (const width of widths) {
    const page=await browser.newPage({viewport:{width,height:width>900 ? 920 : 844},reducedMotion:"reduce"});
    const errors=[];
    page.setDefaultTimeout(16000);
    page.on("pageerror",error=>errors.push(error.message));
    page.on("response",r=>{if(r.status()>=400) errors.push([r.status(),r.url()]);});
    const screen=async (selector,pattern) => {
      const node=page.locator(selector).first();
      await node.waitFor();
      if (pattern) assert.match(await node.innerText(),pattern);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),
        width+"px overflow at "+selector);
    };
    const open=async (term,section) => {
      const view=term.startsWith("DRUGBANK:") ? "medicine" : "explorer";
      await page.goto(base+"/?"+new URLSearchParams({view,term,section}));
      await screen(".rel-"+section);
    };
    const shot=async name=>{
      if (!process.env.CLINICAL_SHOTS) return;
      await page.locator(".rel").evaluate(e=>e.scrollIntoView({block:"start"}));
      await page.screenshot({path:process.env.CLINICAL_SHOTS+name+width+".png"});
    };

    await open("MONDO:0009688","findings");
    const rows=page.locator(".rel-results .rel-row");
    const source=rows.filter({hasText:"Diplopia"}).locator(".item-ref");
    assert.equal(await source.getAttribute("open"),null);
    await source.locator("summary").press("Enter");
    await screen(".rel-row .item-ref[open]",/phenotype\.hpoa lines 261501/);
    await source.locator("summary").press("Space");
    assert.equal(await source.getAttribute("open"),null);

    // Each finding occurs in the disease record, but their source IDs differ.
    const find=page.locator(".rel-filter input");
    const add=name=>page.getByRole("button",{name:"Include "+name+" in comparison",exact:true});
    for(const finding of ["Abnormal thymus morphology","Abnormality of the endocrine system"]) {
      await find.fill(finding);
      await add(finding).click();
    }
    await screen(".rel-selection",/No record lists all of these findings/);
    assert.equal(await page.locator(".rel-ids").count(),0);
    for(let i=0;i<2;i++) await page.locator(".rel-pins button").first().click();
    await find.fill("");
    await add("Diplopia").press("Enter");
    assert.equal(await add("Diplopia").getAttribute("aria-pressed"),"true");
    await add("Dysarthria").click();
    await screen(".rel-selection",/2 source records list both findings/);
    await page.locator(".rel-ids summary").click();
    await screen(".rel-ids[open]",/ORPHA:589/);
    await screen(".rel-ids[open]",/OMIM:254200/);
    await shot("shared-records");
    await page.locator(".rel-check").click();
    await screen(".matrix .m-pins",/Diplopia[\s\S]*Dysarthria/);
    assert.equal(new URL(page.url()).searchParams.get("compare"),"HP:0000651,HP:0001260");
    await screen(".matrix .m-row");

    // These two SIDER roles share a concept ID but have different source rows.
    await open("DRUGBANK:DB00316","labelReactions");
    await page.getByRole("button",{name:/Also uses/}).press("Enter");
    assert.equal(await rows.count(),6);
    await shot("archive-overlap");
    await find.fill("not-a-term-in-the-archive");
    await screen(".rel-empty",/No matching records/);
    await page.locator("[data-rel-reset]").click();
    await page.getByRole("button",{name:/Also uses/}).click();
    await find.fill("Headache");
    assert.equal(await rows.count(),1);
    await screen(".rel-row .rel-note",/Also in archived uses/);
    await rows.locator(".item-ref summary").click();
    await screen(".rel-row .item-ref[open]",/C0018681/);
    const urls=await rows.locator(".item-ref a").evaluateAll(links=>links.map(link=>link.href));
    for (const file of ["indications.csv.zip","side_effects.csv.zip"])
      assert.ok(urls.some(url=>url.endsWith(file)),"Missing archive source "+file);
    await rows.locator("a.rel-title").click();
    await screen(".record h1",/Headache/i);
    assert.equal(new URL(page.url()).searchParams.get("term"),"C0018681");

    await open("HP:0000952","hierarchy");
    await screen(".rel-center",/Jaundice/);
    const branches=page.locator(".rel-branch");
    assert.equal(await branches.count(),2);
    assert.match(await branches.first().innerText(),/Broader[\s\S]*Cholestasis/);
    assert.match(await branches.last().innerText(),/More specific[\s\S]*Intermittent jaundice/);
    await shot("hierarchy");
    await branches.last().getByRole("link",{name:/Intermittent jaundice/i}).press("Enter");
    await screen(".record h1",/Intermittent jaundice/i);
    assert.equal(new URL(page.url()).searchParams.get("term"),"HP:0001046");
    assert.deepEqual(errors,[]);
    console.log("Verified shared and split records, archive roles, source disclosures and hierarchy at "+width+"px.");
    await page.close();
  }
} finally {
  await browser.close();
}
