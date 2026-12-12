import { buildModel, rankCase } from "./practice.mjs";
import { nextQuestion } from "./interview.mjs";
import { interviewPrompts } from "./interview-prompts.mjs";

// Replaying an answer uses only the answers before it. The hidden case
// label and the rest of the saved interview never enter a hypothetical path.
function branch(model, previous, id, value) {
  const answers=new Map(previous);
  answers.set(id,value);
  const ranking=rankCase(model,answers);
  const next=nextQuestion(model,ranking,answers);
  return {leader:ranking[0].condition.id,
    next:next ? {id:next.id,text:interviewPrompts[next.id]?.text || next.name} : null};
}

function replay(item,model,order){
  const answers=new Map(item.observed.map(o=>[o.id,o.value]));
  const selection=new Map(answers);
  const fixed=order==="fixed";
  const path=fixed?item.fixed:item.adaptive;
  const top=()=>rankCase(model,answers).slice(0,5).map(r=>r.condition.id);
  const initial=top();
  const steps=[];
  for (const step of path) {
    const next=nextQuestion(model,rankCase(model,selection),selection);
    if(next?.id!==step.id)break;
    const variants=fixed ? null : Object.fromEntries(["yes","no","unknown"].map(value=>
      [value,branch(model,answers,next.id,value)]));
    const before=top()[0];
    answers.set(next.id,step.value);
    selection.set(next.id,fixed?"unknown":step.value);
    const rank=top();
    const leaders=[...new Set([before,rank[0],rank[1]])].slice(0,2);
    const counts=leaders.map(id=>{
      const condition=model.conditions.find(c=>c.id===id);
      return {id,yes:condition.observed.get(next.id),total:condition.count};
    });
    steps.push({id:next.id,rank,value:step.value,variants,counts});
  }
  const same=(a,b)=>a.length===b.length && a.every((id,i)=>id===b[i]);
  return {initial,steps,matches:same(initial,item.initial) && steps.length===path.length &&
    steps.every((s,i)=>same(s.rank,path[i].rank))};
}

export async function replayCase(item,run,order) {
  const reads=[];
  const model=await buildModel(async (cypher)=>{
    const result=await run(cypher,{}, {fresh:true});
    reads.push({cypher,params:{},rows:result.rows.length,elapsed:result.elapsed,
      label:cypher.includes("DDX_TRAIN_RATE")?"Training counts":"Question links"});
    return result;
  });
  if(order!=="both") return {reads,...replay(item,model,order)};
  const fixed=replay(item,model,"fixed"),adaptive=replay(item,model,"adaptive");
  return {reads,fixed,adaptive,matches:fixed.matches && adaptive.matches};
}
