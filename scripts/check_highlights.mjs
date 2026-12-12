// Run on the research build's checked label extracts. Count only what the
// renderer actually displays. This verifies formatting, not medical accuracy.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { labelHeader } from "../demo/public/reference.js";
import { dosageGrid, effects, indication, sectionBrief } from "../demo/public/highlights.js";
const read=name=>JSON.parse(readFileSync(new URL("../data/"+name,import.meta.url)));
const source=read("raw/openfda/selected-label-sections.json");
const variants=read("derived/label-variants.json");
const groups=new Map();
function add(id,field,detail,productType) {
  if (!groups.has(id)) groups.set(id,{label:{id,productType},items:[]});
  groups.get(id).items.push({field,detail,url:"https://dailymed.nlm.nih.gov/"});
}
for(const {id,field,values} of source) add(id,field,values.join("\n"),"HUMAN PRESCRIPTION DRUG");
for(const product of variants) for(const {field,values} of product.sections) add(product.id,field,values.join("\n"),product.product_type);
const totals={labels:0,scheduled:0,doseNavigation:0,common:0,contraindications:0,boxedWarnings:0};
for(const group of groups.values()){
  const html=labelHeader(group,null,()=>"");
  assert.doesNotMatch(html,/\bundefined\b|\bNaN\b|<script/);
  const keys=new Set(group.items.map(i=>i.field));
  for(const [,field] of html.matchAll(/data-field="([^"]+)"/g)) assert(keys.has(field));
  totals.labels++;
  if(html.includes('class="rx-dose"')) totals.scheduled++;
  if(html.includes('class="rx-topics"')) totals.doseNavigation++;
  if(html.includes("Common effects · examples")) totals.common++;
  if(html.includes("Contraindications <i>")) totals.contraindications++;
  if(html.includes("<b>Boxed warning</b>")) totals.boxedWarnings++;
}
assert.equal(totals.labels,1949);
assert.equal(dosageGrid("Adjust dose according to symptoms.").length,0);
assert.equal(dosageGrid("0.5 to 1 mg/kg/day given in two divided doses").length,0);
assert.equal(effects("Reports include fever, rash, headache, dry skin."),"");
assert.equal(effects("Most common adverse reactions in adults are fever, rash, headache."),"");
assert.equal(effects("In adults: the most common adverse events were fever, rash, headache."),"");
assert.equal(indication("X".repeat(400)),null);
assert.equal(indication("This medicine is not indicated for the treatment of fever."),null);

const products=[
  {
    id:"9f1c8971-c6dc-4708-848b-5cee50b6c32a",
    food:"With or without meals", age:"Age 12+", under:/have not been established/,
    effects:/Common examples · Dry lips, dry skin/,
  },
  {
    id:"486d4a4b-0de5-431a-bef7-dae6b0e4fa20",
    food:"With food", age:"Ages 12–17", under:/has not been studied/,
    effects:/dryness of the skin, lips, nasal passages and eyes/,
  },
];
for(const product of products) {
  const group=groups.get(product.id);
  assert(group,"Expected both pinned isotretinoin products");
  const brief=field=>{
    const item=group.items.find(item=>item.field===field);
    assert(item,`Expected ${field} for ${product.id}`);
    return sectionBrief(field,item.detail);
  };
  const dose=brief("dosage_and_administration");
  assert.deepEqual(dose.schedule,[
    ["Daily dose","0.5–1 mg/kg/day"],
    ["Schedule","Two divided doses"],
    ["Course","15–20 weeks"],
    ["Food",product.food],
  ]);
  assert.match(dose.rows[0][1],/severe disease with scarring/i);
  assert.match(dose.note,/once-daily dosing is not recommended/i);
  const age=brief("pediatric_use");
  assert.deepEqual(age.rows.map(([key])=>key),[product.age,"Under 12"]);
  assert.match(age.rows[1][1],product.under);
  assert.match(brief("adverse_reactions").note,product.effects);
  for(const [name,value] of [...dose.schedule,...dose.rows,...age.rows]) assert(name.trim() && value.trim());
}
assert.deepEqual(sectionBrief("directions","Adjust based on symptoms."),{});
assert.deepEqual(sectionBrief("dosage_and_administration","0.5 to 1 mg/kg/day given in two divided doses"),{topics:["Weight"]});
console.log(totals);
