"""Closed-list label recovery on held-out synthetic cases. No patient data.
The graph runs once before model calls. No answer or future evidence enters prompts.
"""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor,as_completed
from hashlib import sha256
from pathlib import Path
from statistics import median
import argparse, json, math, random, re, time
from tool_models import BASE,ROOT,MODELS,Router,Stop,compact
from tool_study import read,utc
from tool_index import digest

SOURCE=ROOT/"data/derived/diagnostic-interviews.json"
FROZEN=ROOT/"data/curated/diagnostic-protocol.json"
REPORT=ROOT/"demo/diagnostic-evaluation.json"
ARMS=["note","fixed","adaptive","shortlist"]
PROMPT="""This is a synthetic DDXPlus teaching exercise, not a real patient. Predict the one recorded dataset label and two alternatives in order. Choose from the numbered vocabulary. Use the stated observations, and any interview replies provided. Initial omissions are unknown. If a training-based shortlist is provided, it is only a suggestion and may be wrong. Return only JSON [first,second,third] as three different integer choice numbers. No prose."""
def order_for(c,labels):
    choices=labels.copy()
    random.Random("dx-case-"+c["id"]).shuffle(choices)
    return choices
def make_prompt(c,arm,choices):
    text=c["note"]
    if arm!="note":
        follow=c["fixed" if arm=="fixed" else "adaptive"]
        text+="\nInterview replies\n"+"\n".join(s["text"]+" "+s["value"] for s in follow)
    if arm=="shortlist":
        names={x["id"]:x["name"] for x in choices}
        text+="\nTraining-based shortlist, highest first\n"+", ".join(names[k] for k in follow[-1]["rank"])
    text+="\nChoices\n"+"\n".join(f"{i+1}. {v['name']}" for i,v in enumerate(choices))
    return [{"role":"system","content":PROMPT},{"role":"user","content":text}]

# No function-calling API in this study. All four conditions are one model turn.
class SingleEndpoint:
    def __init__(self,http): self.http=http
    def post(self,url,*,json,headers):
        json["provider"].update(only=["CoreWeave"])
        return self.http.post(url,json=json,headers=headers)
def evaluate(remote,model,arm,id,choices,messages):
    usage=[]
    row=dict(id=id,arm=arm,model=model,usage=usage,at=utc(),error=None,rank=[],promptHash=digest(messages))
    t=time.perf_counter()
    try:
        response=remote.turn(model,messages,False,usage)
        text=(response.get("content") or "").strip()
        picks=json.loads(re.sub(r"^```(?:json)?\s*|\s*```$","",text))
        if not isinstance(picks,list) or len(picks)!=3 or any(type(v)!=int or not 1<=v<=len(choices) for v in picks) or len(set(picks))!=3:
            raise ValueError("Invalid ranking")
        row["rank"]=[choices[i-1]["id"] for i in picks]
    except Stop: raise
    except Exception as err:
        row["error"]=str(err) if type(err)==ValueError and re.fullmatch(r"[\w ]{1,50}",str(err)) else type(err).__name__
    row["ms"]=round((time.perf_counter()-t)*1000,1)
    for field in ("input","output","usd"):
        row[field]=sum(s.get(field,0) for s in usage)
    return row

def prepared(dataset):
    tasks=[]
    rng=random.Random(741)
    cases=dataset["cases"].copy()
    rng.shuffle(cases)
    for c in cases:
        choices=order_for(c,dataset["labels"])
        group=[(m,a,c["id"],choices,make_prompt(c,a,choices)) for a in ARMS for m in MODELS]
        rng.shuffle(group)
        tasks.extend(group)
    return tasks

def grade(dataset,rows):
    targets={c["id"]:c["target"] for c in dataset["cases"]}
    labels={l["id"] for l in dataset["labels"]}
    scores=[]
    for m in MODELS+["graph"]:
        hits={}
        for arm in (ARMS if m!="graph" else ARMS[:3]):
            if m=="graph":
                sample=[dict(id=c["id"],rank=c["initial"] if arm=="note" else c[arm][-1]["rank"]) for c in dataset["cases"]]
            else:
                sample=[r for r in rows if r["model"]==m and r["arm"]==arm]
            hits[arm]={r["id"]:r["rank"][:1]==[targets[r["id"]]] for r in sample}
            assert len(hits[arm])==len(sample)
            assert all(set(r["rank"])<=labels for r in sample)
            times=sorted(r["ms"] for r in sample if "ms" in r)
            stat=dict(model=m,arm=arm,n=len(sample),top1=sum(hits[arm].values()),
                      top3=sum(targets[r["id"]] in r["rank"][:3] for r in sample),
                      errors=sum(bool(r.get("error")) for r in sample),
                      medianMs=median(times) if times else None,p95Ms=times[math.ceil(len(times)*.95)-1] if times else None)
            for field in ("input","output","usd"): stat[field]=sum(r.get(field,0) for r in sample)
            baseline="adaptive" if arm=="shortlist" else "fixed" if arm=="adaptive" else "note"
            paired=set(hits[baseline])&set(hits[arm])
            stat.update(baseline=baseline,paired=len(paired),gained=sum(hits[arm][i] and not hits[baseline][i] for i in paired),
                        lost=sum(hits[baseline][i] and not hits[arm][i] for i in paired))
            scores.append(stat)
    return scores

def main():
    p=argparse.ArgumentParser()
    for option in ["run","freeze","save","audit"]:
        p.add_argument("--"+option,action="store_true")
    p.add_argument("--limit",type=int,default=800)
    p.add_argument("--workers",type=int,default=12)
    p.add_argument("--name",default="diagnostic100-v1")
    a=p.parse_args()
    assert re.fullmatch(r"diagnostic[\w-]{1,32}",a.name)
    dataset=json.loads((REPORT if a.audit else SOURCE).read_text())
    data={k:dataset[k] for k in ("steps","cases","labels","source","datasetHash","queries","code")}
    tasks=prepared(data)
    assert len(tasks)==800 and len(set(c["note"] for c in data["cases"]))==100
    protocol=dict(prompt=PROMPT,arms=ARMS,models=MODELS,provider="CoreWeave",dataset=digest(data),
                  promptHash=digest([t[-1] for t in tasks]),temperature=0,maxTokens=420,reasoning="low",
                  sources={p:sha256((ROOT/"scripts"/p).read_bytes()).hexdigest() for p in ["diagnostic_study.py","diagnostic_cases.py","tool_models.py"]})
    if a.freeze:
        with FROZEN.open("x") as f: json.dump(dict(protocol,frozenAt=utc()),f,indent=2)
    meta=json.loads(FROZEN.read_text())
    assert all(meta[k]==v for k,v in protocol.items()),"Protocol or input changed"
    journal=BASE/(a.name+".jsonl")
    rows=dataset["rows"] if a.audit else read(journal)
    seen={(r["model"],r["arm"],r["id"]):r for r in rows}
    assert len(rows)==len(seen) and seen.keys()<={t[:3] for t in tasks}
    for task in tasks:
        if task[:3] in seen: assert seen[task[:3]]["promptHash"]==digest(task[-1])
    pending=[t for t in tasks[:a.limit] if t[:3] not in seen]
    if a.run and pending:
        assert 1<=a.workers<=20 and not a.audit
        cost=sum(u.get("usd",0)+u.get("reserved",0) for f in BASE.glob("*.jsonl") for r in read(f) for u in r["usage"])
        remote=Router(cost)
        remote.client=SingleEndpoint(remote.client)
        with journal.open("a",buffering=1) as out,ThreadPoolExecutor(max_workers=a.workers) as pool:
            futures=[pool.submit(evaluate,remote,*task) for task in pending]
            for fut in as_completed(futures):
                try: row=fut.result()
                except Stop: continue
                out.write(compact(row)+"\n")
                rows.append(row)
                if len(rows)%80==0: print(len(rows),flush=True)
        if remote.stopped: raise SystemExit("Provider or spending guard stopped run")
    scores=grade(data,rows)
    print("Trials",len(rows),"errors",Counter(r["error"] for r in rows if r["error"]),"cost",sum(r["usd"] for r in rows))
    for s in scores: print(s["model"].split("-")[-1],s["arm"],s["top1"],s["top3"],s["n"],"+",s["gained"],"-",s["lost"])
    if a.audit:
        assert len(rows)==800 and dataset["scores"]==scores and dataset["protocol"]==meta
        for r in rows:
            for k in ("input","output","usd"):assert sum(u.get(k,0) for u in r["usage"])==r[k]
            assert r["error"] or (len(set(r["rank"]))==len(r["rank"])==3 and r["usage"][-1]["provider"]=="CoreWeave")
    if a.save:
        assert not a.audit and len(rows)==800
        report=dict(**data,protocol=meta,runId=a.name,rows=rows,scores=scores,createdAt=utc())
        text=compact(report)
        assert "sk-or-" not in text and "Authorization" not in text
        REPORT.write_text(text+"\n")
if __name__=="__main__": main()
