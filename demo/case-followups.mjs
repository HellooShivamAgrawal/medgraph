// Optional, local-only reranking. Neither the pasted note nor arbitrary free
// text enters the provider request. All terms must resolve in the local graph.
const resolve=`UNWIND $ids AS id
MATCH (p:Phenotype {id:id})
RETURN p.id AS id, p.name AS name`;
const model="openai/gpt-oss-20b";

export function localOrigin(headers,port) {
  return ["127.0.0.1","localhost"].some(host=>headers.host===host+":"+port &&
      headers.origin==="http://"+headers.host) &&
    !Object.keys(headers).some(name=>/^(?:cf-|x-forwarded-|forwarded$|via$)/i.test(name));
}

export function createFollowups(operatorKey,send=fetch) {
  let calls=0, windowStart=Date.now();
  return async (payload,run,userKey)=>{
    const key=userKey || operatorKey;
    if(!key || !/^[a-zA-Z0-9_\-.]{20,240}$/.test(key)) throw new RangeError("Supply an OpenRouter key on the local demo.");
    const {findings,candidates,ageBand}=payload||{};
    const valid=id=>typeof id==="string" && /^HP:\d{7}$/.test(id);
    if(!payload || Object.keys(payload).some(k=>!["findings","candidates","ageBand"].includes(k)) ||
      ![null,"under-18","18-64","65-plus"].includes(ageBand??null) ||
      !Array.isArray(findings) || !findings.length || findings.length>30 ||
      findings.some(f=>!valid(f?.id) || !["yes","no"].includes(f.value) || Object.keys(f).length!==2) ||
      !Array.isArray(candidates) || !candidates.length || candidates.length>4 || candidates.some(id=>!valid(id)))
      throw new RangeError("Only confirmed finding codes and available follow-ups can be ranked.");
    const ids=[...findings.map(f=>f.id),...candidates];
    if(new Set(ids).size!==ids.length) throw new RangeError("A finding can only appear once.");
    const {rows}=await run(resolve,{ids},{fresh:true});
    const names=new Map(rows.map(row=>[row.id,row.name]));
    if(ids.some(id=>!names.get(id))) throw new RangeError("A finding is missing in this graph.");
    if(Date.now()-windowStart>3600000) {calls=0;windowStart=Date.now();}
    if(calls>=30) throw new RangeError("Hourly limit reached. Use the graph suggestion.");
    calls++;
    const inputs={
      ageBand:ageBand??null,
      observed:findings.map(f=>[names.get(f.id),f.value]),
      choices:candidates.map((id,i)=>[i+1,names.get(id)]),
    };
    const request={model,max_tokens:180,temperature:0,reasoning:{effort:"low",exclude:true},
      provider:{only:["CoreWeave"],require_parameters:true,max_price:{prompt:0.13,completion:0.45}},
      messages:[{role:"system",content:"Choose one follow-up to clarify a fictional educational case. The choices are unanswered findings from a graph, ordered by their ability to distinguish records. Prefer a question that is relevant and easy for a person to answer. No diagnoses or advice. Output only the integer index of one listed choice, starting at 1."},
        {role:"user",content:JSON.stringify(inputs)}]};
    let body;
    try {
      const response=await send("https://openrouter.ai/api/v1/chat/completions",{
        method:"POST",redirect:"error",headers:{"content-type":"application/json",authorization:"Bearer "+key},
        signal:AbortSignal.timeout(15000),body:JSON.stringify(request)});
      if(!response.ok) throw Error();
      body=await response.json();
    } catch {throw new RangeError("OpenRouter was unavailable. The graph question is still available.");}
    const answer=body?.choices?.[0]?.message?.content;
    if(typeof answer!=="string" || !/^[1-4]$/.test(answer.trim()) || !candidates[Number(answer)-1])
      throw new RangeError("The model did not select an available question. Keeping the graph suggestion.");
    return {id:candidates[Number(answer)-1],model};
  };
}
