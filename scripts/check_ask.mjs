import assert from "node:assert/strict";
import test from "node:test";
const origin = "http://127.0.0.1:"+(process.env.MEDGRAPH_PORT || 4178);
async function ask(text) {
  const r = await fetch(origin+"/api/ask",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({text})});
  const b = await r.json();
  assert.equal(r.status,200,b.error);
  return b;
}
test("medicine questions stay scoped to the right product, user intent and evidence type",async()=>{
  for(const question of ["Can amoxicillin treat a cough?", "Does isotretinoin treat hypertension?",
    "Is aspirin safe with warfarin?", "Which antibiotics treat influenza?",
    "Could a cough and fever be diabetes?", "Should I take aspirin for a headache?"]) {
    const b=await ask(question);
    assert.equal(b.kind,"case",question);
    assert.equal(b.data.evidenceAnswer.status,"insufficient",question);
    assert.deepEqual(b.data.evidenceAnswer.citations,[]);
  }
  const rx=await ask("Does isotretinoin treat acne?");
  assert.equal(rx.data.evidenceAnswer.citations[0].ingredient,"RXNORM:6064");
  assert.match(rx.data.evidenceAnswer.citations[0].excerpt,/nodular acne/);
  const pair=await ask("Were rash and aspirin reported together?");
  assert.equal(pair.paths[0].source,"FDA AEMS");
  assert.match(pair.paths[0].detail,/cannot establish cause/);
});
test("a list of terms, a typo, an identifier and a question enter the appropriate view",async()=>{
  const comparison = await ask("dark urine + back pain");
  assert.deepEqual(comparison.entities.map(e=>e.id),["HP:0040319","HP:0003418"]);
  assert.equal((await ask("Isotretinon")).kind,"choices");
  assert.equal((await ask("Q178194")).id,"MONDO:0009061");
  assert.equal((await ask("isotretinoin")).id,"DRUGBANK:DB00982");
  for(const q of ["Which strengths are available for isotretinoin?", "Show me the brands for isotretinoin", "What is the price of isotretinoin?"]) {
    const r=await ask(q);
    assert.equal(r.section,"packs",q);
    assert.equal(r.id,"DRUGBANK:DB00982",q);
  }
  assert.equal((await ask("How common is myasthenia gravis?")).section,"prevalence");
  assert.equal((await ask("What does isotretinoin treat?")).data.evidenceAnswer.status,"grounded");
});
