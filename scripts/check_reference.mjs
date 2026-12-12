// Optional browser test for the research edition with product variants.
import assert from "node:assert/strict";

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const base=process.env.MEDGRAPH_TEST_BASE || "http://127.0.0.1:"+(process.env.MEDGRAPH_PORT || 4178);
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
try {
  for(const width of (process.env.MEDGRAPH_TEST_WIDTHS || "1280,815,390,320").split(",").map(Number)) {
    const page=await browser.newPage({viewport:{width,height:width>900?900:844},reducedMotion:"reduce"});
    const errors=[];
    page.setDefaultTimeout(16000);
    page.on("pageerror",e=>errors.push(e.message));
    page.on("response",r=>{if(r.status()>=400) errors.push([r.status(),r.url()]);});
    const find=selector=>page.locator(selector).first();
    const check=async (selector,pattern)=>{
      const el=find(selector);
      await el.waitFor();
      if(pattern) assert.match(await el.innerText(),pattern);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+"px overflow at "+selector);
    };
    const submit=async text=>{
      const box=find(".atlas-search input");
      await box.fill(text);
      await box.press("Enter");
    };
    const checkSectionOverview=async (food,pediatric,exclude)=>{
      const dosage=page.locator("[data-rx=dosage_and_administration]");
      const ages=page.locator("[data-rx=pediatric_use]");
      await dosage.waitFor();
      await ages.waitFor();
      assert.equal(await page.locator(".rx-section[open]").count(),0);
      assert.equal(await page.locator(".rx-full > *").count(),0);
      assert.equal(await page.locator(".rx-section summary :is(a,button,input,select)").count(),0);
      assert.equal(await dosage.getByText("Full text",{exact:true}).isVisible(),true);
      assert.equal(await dosage.getByText("Collapse",{exact:true}).isVisible(),false);
      assert.match(await dosage.locator("summary .rx-schedule").innerText(),food);
      assert.doesNotMatch(await dosage.locator("summary").innerText(),exclude);
      assert.match(await ages.locator("summary .rx-age").innerText(),pediatric);
      const structured=await page.locator(".rx-section summary :is(.rx-schedule,.rx-age) > span").evaluateAll(rows=>
        rows.map(row=>[row.querySelector("b")?.textContent.trim(),row.querySelector("span")?.textContent.trim()]));
      assert(structured.length>=6,"Expected dosage and age overview rows");
      for(const [label,value] of structured) assert(label && value,"Overview rows need a label and a value");
      const notes=await page.locator(".rx-section summary .rx-brief").allTextContents();
      assert(notes.length>0 && notes.every(note=>note.trim().length>0));
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+"px overview overflow");
    };
    const keyboardDisclosure=async (food)=>{
      const dosage=page.locator("[data-rx=dosage_and_administration]");
      const summary=dosage.locator(":scope > summary");
      await summary.focus();
      await page.keyboard.press("Enter");
      await dosage.locator(".rx-full .rx-reading").waitFor();
      assert.match(await dosage.locator(".rx-full").innerText(),food);
      assert.equal(await dosage.getByText("Collapse",{exact:true}).isVisible(),true);
      await dosage.getByRole("button",{name:/Collapse dosage/i}).focus();
      await page.keyboard.press("Enter");
      await dosage.locator(".rx-full").waitFor({state:"hidden"});
      assert.equal(await summary.evaluate(el=>document.activeElement===el),true);
      assert.equal(await dosage.getByText("Full text",{exact:true}).isVisible(),true);
      await page.keyboard.press("Space");
      await dosage.locator(".rx-full").waitFor();
      await summary.focus();
      await page.keyboard.press("Space");
      await dosage.locator(".rx-full").waitFor({state:"hidden"});
    };
    await page.goto(base+"/?view=medicine");
    await check(".featured-hit",/Isotretinoin/);
    await find(".atlas-search input").fill("paracetamol");
    await check("[data-preview] .match-branches",/8 single · 37 combination/);
    await check("[data-preview] .atlas-hit",/Paracetamol[\s\S]+Acetaminophen/);
    await find(".match-branches [href*='section=packs']").click();
    await check(".pack-switch",/Single ingredient 8/);
    assert.equal(new URL(page.url()).searchParams.get("term"),"DRUGBANK:DB00316");
    await find("[data-composition=single]").click();
    assert.equal(await page.locator(".listing").count(),8);
    await find(".listing-title a").click();
    await check(".atlas-entry a",/acetaminophen/i);
    await find(".atlas-entry a").click();
    await check(".record h1",/Acetaminophen/);
    await check(".rx-origin",/Intravenous/);
    await find('.rx-topics [data-topic="1"]').click();
    await check(".rx-steps",/Children/);
    await check(".rx-reading mark.current",/child|pediatric|infant|adolescent/i);
    if(await find('[aria-label="Next passage"]').isVisible()) {
      await find('[aria-label="Next passage"]').click();
      await check(".rx-steps",/2 \/ /);
    }
    await find('[aria-label="Clear highlights"]').click();
    assert.equal(await page.locator(".rx-reading mark").count(),0);
    await find(".rx-switch button:nth-child(2)").click();
    await check(".rx-origin",/Oral/);
    await check(".rx-head",/Drug facts/);
    await check('.rx-active',/tablet/i);
    assert.equal(await page.locator("[data-rx=boxed_warning]").count(),0);
    const product=new URL(page.url()).searchParams.get("product");
    assert(product);
    await page.reload();
    await check(".rx-origin",/Oral/);
    assert.equal(new URL(page.url()).searchParams.get("product"),product);
    await submit("isotretinoin");
    await check(".record-header",/nodular acne/i);
    await check(".rx-warning",/pregnancy/i);
    await check(".rx-glance",/dry skin/i);
    await check(".rx-dose",/0.5–1 mg\/kg\/day/);
    const isotretinoin=page.locator(".rx-switch [data-product]");
    assert.equal(await isotretinoin.count(),2);
    assert.equal(await isotretinoin.nth(0).getAttribute("aria-pressed"),"true");
    await checkSectionOverview(/with or without meals/i,/Age 12[+][^]*Under 12[^]*have not been established/i,/Ages 12–17|with food/i);
    await keyboardDisclosure(/with or without meals/i);
    if (await page.locator(".rx-path").count()) {
      await check(".rx-path",/65 linked mentions/);
      await find(".rx-path [data-field=dosage_forms_and_strengths]").click();
      await check(".rx-section[open][data-rx=dosage_forms_and_strengths] .rx-reading",/mg/i);
      await find(".rx-path [data-field=adverse_reactions]").click();
      const chooser=find(".rx-term-index select");
      await chooser.selectOption({label:"Dry lips · Text"});
      await check(".rx-fragment mark",/^Dry lips$/);
      await check(".rx-term-index small",/1676–1683/);
      assert.match(await find(".rx-term-index a").getAttribute("href"),/HP(%3A|:)0040181/);
      await find(".rx-term-index button").click();
      await check(".rx-reading mark.current",/dry lips/i);
      await find('[aria-label="Clear highlights"]').click();
    }
    await find('.quick-routes [data-field=dosage_and_administration]').click();
    await check(".rx-section[open] .rx-full",/with or without meals/i);
    await check(".rx-table table",/weight/i);
    await find(".rx-section[open] [data-verify]").click();
    await check(".rx-proof strong",/matches the stored label/);
    await check(".rx-proof .query-view",/HAS_LABEL_SECTION/);
    await isotretinoin.nth(1).focus();
    await page.keyboard.press("Enter");
    await check(".rx-head",/Zenatane/i);
    if(await page.locator(".rx-path").count()) {
      await check(".rx-path",/43 linked mentions/);
      assert.equal(await page.locator(".rx-path [data-field=dosage_forms_and_strengths]").count(),0);
    }
    assert.equal(await isotretinoin.nth(0).getAttribute("aria-pressed"),"false");
    assert.equal(await isotretinoin.nth(1).getAttribute("aria-pressed"),"true");
    assert.equal(await isotretinoin.nth(1).evaluate(el=>document.activeElement===el),true);
    assert.equal(new URL(page.url()).searchParams.get("field"),null);
    await checkSectionOverview(/with food/i,/Ages 12–17[^]*Under 12[^]*has not been studied/i,/with or without meals/i);
    await keyboardDisclosure(/with food|with (?:a |each )?meals?/i);
    await find('.quick-routes [data-field=dosage_and_administration]').click();
    await check(".rx-section[open] .rx-full",/with food|with (?:a |each )?meals?/i);
    assert.doesNotMatch(await find(".rx-full").innerText(),/with or without meals/i);
    await submit("Zenatane dosage");
    await check(".rx-section[open] .rx-context",/ZENATANE/i);
    await find(".rx-section[open] [data-verify]").click();
    await check(".rx-proof strong",/matches the stored label/);
    await check(".rx-dose",/With food/);
    await submit("What are the side effects of isotretinoin?");
    await check("[data-rx=adverse_reactions][open] .rx-highlight",/dry skin/i);
    await find(".label-intro p a").click();
    await check(".record h1",/acne/i);
    await page.goBack();
    await check("[data-rx=adverse_reactions][open]");
    await submit("paracetamol + rash");
    await check(".multi-result",/rash/i);
    await submit("APAP");
    await check(".atlas-output",/pulmonary alveolar proteinosis/i);
    assert.equal(await page.locator(".record").count(),0);
    await page.goto(base+"/?view=benchmark&study=paths&pair=0&rule=pooled");
    await check(".path-diagram",/Edema/);
    assert.equal(new URL(page.url()).searchParams.has("rule"),false);
    assert.equal(await page.locator(".path-study [data-rule]").count(),0);
    assert.equal(await page.locator(".path-record").count(),2);
    await check(".path-result",/Listed in separate entries/);
    await find(".path-pair-picker [data-pair=supported]").click();
    await check(".path-diagram",/Anemia/);
    await check(".path-result",/One entry lists both/);
    assert.equal(await page.locator(".path-record").count(),1);
    assert.match(await find(".path-finding").innerText(),/Swelling/);
    assert.deepEqual(errors,[]);
    console.log("Verified medicine, product change, evidence and benchmark at",width);
    await page.close();
  }
} finally {await browser.close()}
