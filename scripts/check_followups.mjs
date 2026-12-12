import { createFollowups,localOrigin } from "../demo/case-followups.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const payload={ageBand:"65-plus",findings:[{id:"HP:0001945",value:"yes"}],candidates:["HP:0002013","HP:0012735"]};
const fixture=async(cypher,{ids})=>{
  assert.match(cypher,/Phenotype/);
  return {rows:ids.map((id,i)=>({id,name:["Fever","Vomiting","Cough"][i]}))};
};
const example="placeholder-for-local-test";
test("follow-up model receives only the reviewed names and age band",async()=>{
  const ask=createFollowups(null,async(url,opts)=>{
    assert.equal(url,"https://openrouter.ai/api/v1/chat/completions");
    const messages=JSON.parse(opts.body).messages;
    assert.deepEqual(JSON.parse(messages[1].content),{observed:[["Fever","yes"]],choices:[[1,"Vomiting"],[2,"Cough"]],ageBand:"65-plus"});
    return Response.json({choices:[{message:{content:"2"}}]});
  });
  assert.equal((await ask(payload,fixture,example)).id,"HP:0012735");
  for(const bad of [{text:"example"},{findings:[{...payload.findings[0],note:"example"}]},{ageBand:"23"},{candidates:["HP:0001945"]}]){
    await assert.rejects(ask({...payload,...bad},fixture,example),RangeError);
  }
  const outside=createFollowups(example,async()=>Response.json({choices:[{message:{content:"3"}}]}));
  await assert.rejects(outside(payload,fixture),RangeError);
});
test("only direct local requests may use the optional provider",()=>{
  const origin={host:"127.0.0.1:4178",origin:"http://127.0.0.1:4178"};
  assert(localOrigin(origin,4178));
  for(const change of [{origin:"https://example.com"},{host:"localhost:8888"},{"cf-ray":"sample"},{"x-forwarded-host":"example.com"},{via:"proxy"}]){
    assert(!localOrigin({...origin,...change},4178));
  }
});
