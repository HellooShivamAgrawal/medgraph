// Reuse the production graph traversal, question selection and scoring.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { buildModel, rankCase, conditionTitle } from "../demo/practice.mjs";
import { nextQuestion } from "../demo/interview.mjs";
import { interviewPrompts } from "../demo/interview-prompts.mjs";
const path="data/derived/diagnostic-cases.json";
const bytes=readFileSync(path);
const dataset=JSON.parse(bytes);
const queries=[];
function run(cypher) {
  const text=execFileSync(process.env.RELATE_BIN||".tools/relate",["query","--database",process.env.MEDGRAPH_GRAPH||"data/derived/medicine-demo.rl","--read-only","--json","--max-rows","0",cypher],
    {maxBuffer:12*1024*1024,env:{PATH:process.env.PATH,RELATE_TELEMETRY:"off"}});
  const {data:rows}=JSON.parse(text);
  queries.push({cypher,rows:rows.length});
  return {rows};
}
const model=await buildModel(run);
const labels=model.conditions.map(c=>({id:c.id,name:conditionTitle(c.id)}));
const rank=answers=>rankCase(model,answers).slice(0,5).map(r=>r.condition.id);
const steps=4;
const digest=s=>createHash("sha256").update(s).digest("hex");
function simulate(observed,positive,adaptive) {
  const asked=new Map(observed),answers=new Map(observed);
  const questions=[];
  for(let i=0;i<steps;i++){
    const choice=nextQuestion(model,rankCase(model,asked),asked);
    assert(choice && !answers.has(choice.id));
    const value=positive.has(choice.id)?"yes":"no";
    // A frozen sequence ignores earlier replies for selection. Both policies
    // use their actual replies for the final ranking.
    answers.set(choice.id,value);
    asked.set(choice.id,adaptive?value:"unknown");
    questions.push({id:choice.id,text:interviewPrompts[choice.id].text,value,rank:rank(answers),gain:choice.gain,linked:choice.linked});
  }
  return questions;
}
const cases=dataset.cases.map(item=>{
  const observed=new Map(item.observed.map(o=>[o.id,o.value]));
  assert(observed.size && labels.some(l=>l.id===item.target.modelId));
  const positive=new Set(item.positive);
  for(const [id,value] of observed){
    assert(model.questions.has(id),id);
    assert.equal(value,positive.has(id)?"yes":"no");
  }
  return {id:item.id,note:item.note,observed:item.observed,initial:rank(observed),
    fixed:simulate(observed,positive,false),adaptive:simulate(observed,positive,true),
    target:item.target.modelId,sourceRow:item.sourceRow};
});
assert.equal(cases.length,100);
const graph={steps,queries,labels,cases,datasetHash:digest(bytes),source:dataset.source,
  code:Object.fromEntries(["demo/interview.mjs","demo/practice.mjs","demo/interview-prompts.mjs","scripts/diagnostic_interview.mjs"].map(f=>[f,digest(readFileSync(f))]))};
writeFileSync("data/derived/diagnostic-interviews.json",JSON.stringify(graph));
console.log("Paired interview paths",cases.length,"labels",new Set(cases.map(c=>c.target)).size,"query rows",queries.map(q=>q.rows));

