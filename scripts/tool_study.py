"""Reproducible adaptive search experiment. --run is the only charged mode."""
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from collections import Counter
import argparse
import json
import random
import time
import sys
import os
import re
from hashlib import sha256
from tool_models import BASE,ROOT,MODELS,Router,Stop,SYSTEM,CORE,TOOLS,compact,call_args,parse
from tool_index import inputs,digest,Stores,ENCODER,CYPHER,SQL,FIELDS
from tool_score import score
BACKENDS=["relate","sqlite","vector","none"]
NO_TOOLS=CORE+" No search tool is available. Use your own knowledge, give [] for citations, and use unknown when you cannot tell."
FROZEN=ROOT/"data/curated/tool-protocol.json"
LAST="Search limit reached. Return the final JSON now using the retrieved passages. Do not request more searches."
def utc():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")
def policy(docs,questions):
    return dict(models=MODELS,backends=BACKENDS,questionHash=digest(questions),corpusHash=digest(docs),corpusSize=len(docs),
        system=SYSTEM,noTools=NO_TOOLS,lastTurn=LAST,tools=TOOLS,encoder=ENCODER,cypher=CYPHER,sql=SQL,
        parameters=dict(temperature=0,max_tokens=420,reasoning="low",provider="DeepInfra",maxCalls=3,topK=4),
        files={name:sha256((ROOT/"scripts"/name).read_bytes()).hexdigest() for name in ("tool_index.py","tool_models.py","tool_score.py")})
def read(path):
    return [json.loads(s) for s in path.read_text().splitlines() if s] if path.exists() else []

def conduct(model,backend,q,stores,remote):
    # Only the natural question crosses this boundary. No key, source ID, or expected status.
    usage=[]
    messages=[{"role":"system","content":NO_TOOLS if backend=="none" else SYSTEM},{"role":"user","content":q["question"]}]
    row=dict(id=q["id"],model=model,backend=backend,answer=None,citations=[],hits=[],args=None,searches=[],error=None,
             calls=0,turns=0,dbMs=0,statements=0,usage=usage,at=utc())
    start=time.perf_counter()
    try:
        for i in range(4):
            mode=False if backend=="none" or i==3 else "auto" if i else "required"
            if i==3:messages.append({"role":"user","content":LAST})
            row["turns"]+=1
            m=remote.turn(model,messages,mode,usage)
            calls=m.get("tool_calls") or []
            row["calls"]+=len(calls)
            if calls:
                if not mode: raise ValueError("Tool budget exceeded")
                args,call=call_args(m)
                if row["args"] is None: row["args"]=args
                ts=time.perf_counter()
                ids=stores.lookup(backend,args)
                elapsed=round((time.perf_counter()-ts)*1000,3)
                results=[{k:stores.docs[c][k] for k in ("id","subject","record","section","text")} for c in ids]
                stmt=int(backend in ("relate","sqlite"))
                row["dbMs"]+=elapsed
                row["statements"]+=stmt
                row["hits"]=list(dict.fromkeys(row["hits"]+ids))
                row["searches"].append(dict(args=args,hits=ids,ms=elapsed,statements=stmt))
                messages.extend([call,{"role":"tool","tool_call_id":call["tool_calls"][0]["id"],"content":compact(results)}])
            else:
                if mode=="required":raise ValueError("No required call")
                row["answer"],row["citations"]=parse(m)
                break
    except Stop:
        raise
    except Exception as exc:
        row["error"]=str(exc)[:50] if type(exc) is ValueError and re.fullmatch(r"[\w ]{1,50}",str(exc)) else type(exc).__name__
    row["ms"]=round((time.perf_counter()-start)*1000,1)
    for k in ["input","output","usd"]:
        row[k]=sum(u.get(k,0) for u in usage)
    return row

def plan(qs):
    tasks=[]
    # The first three cases make a small, balanced pilot before the full run.
    prefix="C" if qs[0]["id"].startswith("C") else ""
    subset=[next(q for q in qs if q["id"]==prefix+i) for i in ["M03","H01","P01"]]
    rest=[q for q in qs if q not in subset]
    rng=random.Random(124)
    rng.shuffle(rest)
    for q in subset+rest:
        block=[(m,b,dict(id=q["id"],question=q["question"])) for m in MODELS for b in BACKENDS]
        rng.shuffle(block)
        tasks+=block
    return tasks

def label_links(public):
    # Presentation metadata only, added after the scored requests. Never
    # provide IDs or keys to a model before it has initiated a search.
    path=ROOT/"data/raw/openfda/selected-labels.json"
    variants=ROOT/"data/derived/label-variants.json"
    if not path.exists() or not variants.exists():
        return {}
    items=json.loads(path.read_text())+json.loads(variants.read_text())
    products={x["id"]:x for x in items}
    links={}
    for key,doc in public.items():
        if not key.startswith("M"):continue
        match=re.fullmatch(r"OpenFDA [\d-]+ · (\S+) record (\d+) · ([a-f0-9-]+) v(\d+) · ([a-z_]+)\[(\d+)\] chars (\d+):(\d+)",doc["locator"])
        part,pos,uid,version,field,i,start,end=match.groups()
        item=products[uid]
        assert item["part"]==part and str(item["record"])==pos and str(item["version"])==version
        links[key]=dict(ingredient=item["rx"],product=uid,version=version,field=field,index=int(i),
                        start=int(start),end=int(end),archive=part,position=int(pos))
    return links

def summarize(rows,qs,docs,meta,runId,save=False):
    series=score(qs,rows)
    print("Completed",len(rows),"/ 800 | USD",round(sum(r["usd"] for r in rows),7),"| Errors",dict(Counter(r["error"] for r in rows if r["error"])),flush=True)
    if save:
        keys={c for r in rows for c in r["hits"]}|{c for q in qs for g in q["evidence"] for c in g}
        public={k:{field:docs[k][field] for field in FIELDS} for k in sorted(keys)}
        report={**meta,"createdAt":utc(),"runId":runId,"total":800,"docs":public,"rows":rows,"questions":qs,"scores":series,
                "labelLinks":label_links(public)}
        blob=compact(report)
        assert "sk-or-" not in blob and "Authorization" not in blob
        # Full research passages stay with the local experiment journal.
        raw=BASE/(runId+"-evaluation.json")
        raw.parent.mkdir(parents=True,exist_ok=True)
        raw.with_suffix(".tmp").write_text(blob+"\n")
        raw.with_suffix(".tmp").replace(raw)
        if len(rows)==report["total"]:
            from package_release import portable_tool_report
            name="clinical" if meta.get("clinical") else "tool"
            dest=ROOT/"demo"/(name+"-evaluation.json")
            protocol=ROOT/"data/curated"/(name+"-protocol.json")
            files={dest:blob,protocol:protocol.read_bytes()}
            portable_tool_report(files,dest,protocol)
            dest.with_suffix(".tmp").write_bytes(files[dest])
            dest.with_suffix(".tmp").replace(dest)
    return series

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--run",action="store_true")
    p.add_argument("--freeze",action="store_true")
    p.add_argument("--check",action="store_true")
    p.add_argument("--save",action="store_true")
    p.add_argument("--clinical",action="store_true",help="Use the separate fictional case protocol and journal")
    p.add_argument("--name")
    p.add_argument("--limit",type=int,default=800)
    p.add_argument("--workers",type=int,default=12)
    a=p.parse_args()
    a.name=a.name or ("clinical100-v3" if a.clinical else "tool100-v2")
    assert re.fullmatch(r"[a-zA-Z0-9_-]{3,45}",a.name)
    docs,qs=inputs()
    protocol=FROZEN
    if a.clinical:
        protocol=ROOT/"data/curated/clinical-protocol.json"
        source=ROOT/"data/curated/clinical-cases.json"
        if a.freeze and not source.exists():
            source.write_bytes((ROOT/"data/derived/clinical-cases.json").read_bytes())
        fixture=json.loads(source.read_text())
        qs=fixture["questions"]
        assert fixture["corpusHash"]==digest(docs)
        assert len(qs)==len(set(q["question"].lower().strip() for q in qs))==100
        assert all(set(g)<=docs.keys() for q in qs for g in q["evidence"])
        score(qs,[])
    expected=policy(docs,qs)
    if a.clinical:
        from clinical_router import ClinicalRouter,ORDER
        expected["parameters"]["provider"]=ORDER
        expected["files"]["clinical_router.py"]=sha256((ROOT/"scripts/clinical_router.py").read_bytes()).hexdigest()
        expected.update(clinical=True,provenance=fixture["provenance"])
    if a.freeze:
        with protocol.open("x") as f: json.dump(dict(expected,frozenAt=utc()),f,indent=2)
    meta=json.loads(protocol.read_text())
    assert all(meta[k]==v for k,v in expected.items()),"Fixture or protocol changed"
    journal=BASE/(a.name+".jsonl")
    rows=read(journal)
    seen={(r["model"],r["backend"],r["id"]) for r in rows}
    tasks=plan(qs)
    assert seen<={(m,b,q["id"]) for m,b,q in tasks}
    if not (a.run or a.check):
        series=summarize(rows,qs,docs,meta,a.name,a.save)
        for s in series:
            print(s["model"].split("-")[-1],s["backend"],*[s[k] for k in ["n","correct","verified","input","output","calls","medianMs","p95Ms","errors","usd"]])
        return
    assert 1<=a.workers<=24
    stores=Stores(docs)
    try:
        stores.verify()
        print("Verified all source rows and vector shape",len(docs),flush=True)
        if a.check:
            for args in [dict(subject="Isotretinoin",terms="Zenatane food meals"),dict(subject="Legius syndrome",terms="neurofibroma"),dict(subject="acetaminophen",terms="PMBI pack suspension")]:
                ids=[stores.lookup(b,args) for b in BACKENDS[:3]]
                assert ids[0]==ids[1]
                print(args,ids)
            return
        pending=[(m,b,q) for m,b,q in tasks[:a.limit] if (m,b,q["id"]) not in seen]
        if not pending:return
        cost=sum(u.get("usd",0)+u.get("reserved",0) for f in BASE.glob("*.jsonl") for row in read(f) for u in row["usage"])
        remote=ClinicalRouter(cost) if a.clinical else Router(cost)
        with journal.open("a",buffering=1) as out,ThreadPoolExecutor(max_workers=a.workers) as pool:
            futures=[pool.submit(conduct,m,b,q,stores,remote) for m,b,q in pending]
            for fut in as_completed(futures):
                try: row=fut.result()
                except Stop:continue
                payload=compact(row)
                assert "sk-or-" not in payload
                out.write(payload+"\n")
                rows.append(row)
                if len(rows)%40==0:
                    summarize(rows,qs,docs,meta,a.name)
        summarize(rows,qs,docs,meta,a.name)
        if remote.stopped: raise SystemExit("Provider or spending guard stopped run")
    finally:
        stores.close()

if __name__=="__main__":main()
