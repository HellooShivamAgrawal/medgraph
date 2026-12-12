"""Build a pinned evidence-only projection in Relate, SQLite and MiniLM."""
from collections import Counter
import csv
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re
import secrets
import sqlite3
import subprocess
import tempfile
import threading
import time
import unicodedata
import httpx
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer
from tool_models import BASE, ROOT, compact

BIN=os.getenv("RELATE_BIN",str(ROOT/".tools/relate"))
ENCODER={"encoder.onnx":"afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1",
         "tokenizer.json":"da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0"}
def digest(obj):
    return sha256(json.dumps(obj,ensure_ascii=False,sort_keys=True).encode()).hexdigest()

def inputs():
    docs={}
    questions=[]
    for name,count in [("medicines",40),("phenotypes",40),("packs",20)]:
        src=json.loads((ROOT/"data/curated"/("tool-"+name+".json")).read_text())
        assert len(src["questions"])==count
        questions.extend(src["questions"])
        for d in src["docs"]:
            assert d["id"] not in docs and d["text"] and d["locator"] and d["url"].startswith("https://")
            docs[d["id"]] = {k:d[k] for k in ["id","subject","aliases","record","section","text","locator","url"]}
    assert len({q["id"] for q in questions})==len({q["question"] for q in questions})==100
    for q in questions:
        assert q["answer"] in ("yes","no","unknown","conflict")
        assert q["evidence"] or q["answer"]=="unknown"
        assert all(group and set(group)<=docs.keys() for group in q["evidence"])
    return docs,questions

def words(value):
    return re.findall(r"[a-z0-9]+",unicodedata.normalize('NFKD',value.lower()).encode('ascii','ignore').decode())
def norm(value):
    return " ".join(words(value))

def lexical(value):
    # Reduce simple English plural variation for passage ranking only.
    # Entity identities and the returned evidence stay unmodified.
    return {w[:-1] if len(w)>4 and w.endswith("s") and not w.endswith(("ss","is","us")) else w for w in words(value)}

def article(d):
    return " ".join([d["subject"],d["record"],d["section"],d["text"],*d["aliases"]])

def tables(docs):
    entities={}
    links=set()
    rows={}
    for d in docs.values():
        s=d["subject"]
        r=d["record"]
        rid=digest([s,r])[:20]
        entities.setdefault(s,set()).update(norm(x) for x in [s,*d["aliases"]] if norm(x))
        rows[rid]=(rid,s,r)
        links.add((rid,d["id"]))
    names=sorted({(a,s) for s,als in entities.items() for a in als})
    return [
      ("Term",["key:ID(T)"],[(a,) for a in sorted({a for a,s in names})]),
      ("Entity",["name:ID(E)"],[(s,) for s in entities]),
      ("SourceRecord",["rid:ID(R)","record:string"],[(k,r) for k,s,r in rows.values()]),
      ("Passage",["id:ID(P)","section:string","text:string","locator:string","url:string"],
          [(d["id"],d["section"],d["text"],d["locator"],d["url"]) for d in docs.values()]),
      ("NAMES",[":START_ID(T)",":END_ID(E)"],names),
      ("HAS_RECORD",[":START_ID(E)",":END_ID(R)"],[(s,k) for k,s,r in rows.values()]),
      ("HAS_PASSAGE",[":START_ID(R)",":END_ID(P)"],sorted(links))]
def build_stores(docs,folder):
    tabs=tables(docs)
    with tempfile.TemporaryDirectory() as td:
        cmd=[BIN,"import","-d",str(folder/"evidence.rl")]
        for name,header,rows in tabs:
            f=Path(td)/(name+".csv")
            with f.open("w",newline="") as out:
                w=csv.writer(out)
                w.writerow(header)
                w.writerows(rows)
            cmd+=["--relationships" if name.isupper() else "--nodes",name+"="+str(f)]
        subprocess.run(cmd,check=True,stdout=subprocess.DEVNULL)
    with sqlite3.connect(folder/"evidence.sqlite") as db:
        db.executescript("""
          CREATE TABLE names(term TEXT,subject TEXT,PRIMARY KEY(term,subject)) WITHOUT ROWID;
          CREATE TABLE records(rid TEXT PRIMARY KEY,subject TEXT,record TEXT) WITHOUT ROWID;
          CREATE INDEX by_subject ON records(subject);
          CREATE TABLE passages(id TEXT PRIMARY KEY,rid TEXT,section TEXT,body TEXT,locator TEXT,url TEXT) WITHOUT ROWID;
          CREATE INDEX by_record ON passages(rid);
        """)
        db.executemany("INSERT INTO names VALUES (?,?)",tabs[4][2])
        row_by_rid=dict(tabs[2][2])
        db.executemany("INSERT INTO records VALUES (?,?,?)",[(r,s,row_by_rid[r]) for s,r in tabs[5][2]])
        passages={p[0]:p[1:] for p in tabs[3][2]}
        db.executemany("INSERT INTO passages VALUES (?,?,?,?,?,?)",[(i,r,*passages[i]) for r,i in tabs[6][2]])
        db.execute("ANALYZE")

class Encoder:
    def __init__(self):
        for name,h in ENCODER.items():
            assert sha256((BASE/name).read_bytes()).hexdigest()==h
        config=ort.SessionOptions()
        config.intra_op_num_threads=2
        config.inter_op_num_threads=1
        self.net=ort.InferenceSession(str(BASE/"encoder.onnx"),config,providers=["CPUExecutionProvider"])
        self.tok=Tokenizer.from_file(str(BASE/"tokenizer.json"))
        self.tok.enable_padding()
        self.tok.enable_truncation(max_length=256)
    def encode(self,texts):
        enc=self.tok.encode_batch(texts)
        mask=np.array([x.attention_mask for x in enc],dtype=np.int64)
        args={"input_ids":np.array([x.ids for x in enc],dtype=np.int64),"attention_mask":mask,"token_type_ids":np.zeros_like(mask)}
        out=self.net.run(None,args)[0]
        vec=(out*mask[:,:,None]).sum(axis=1)
        return (vec/np.maximum(1e-8,np.linalg.norm(vec,axis=1,keepdims=True))).astype(np.float32)

CYPHER="""UNWIND $names AS name
MATCH (n:Term {key:name})-[:NAMES]->(e:Entity)-[:HAS_RECORD]->(r:SourceRecord)-[:HAS_PASSAGE]->(p:Passage)
RETURN DISTINCT p.id AS id,e.name AS subject,r.record AS record,p.section AS section,p.text AS text,p.locator AS locator,p.url AS url"""
SQL="""SELECT DISTINCT p.id,n.subject,r.record,p.section,p.body,p.locator,p.url
FROM names n JOIN records r ON r.subject=n.subject JOIN passages p ON p.rid=r.rid WHERE n.term IN ({})"""
FIELDS=["id","subject","record","section","text","locator","url"]
def prepare(docs):
    folder=BASE/digest(docs)[:16]
    folder.mkdir(exist_ok=True,parents=True)
    if not (folder/"evidence.sqlite").exists(): build_stores(docs,folder)
    if not (folder/"vectors.npy").exists():
        enc=Encoder()
        texts=[article(d) for d in docs.values()]
        vec=np.vstack([enc.encode(texts[i:i+16]) for i in range(0,len(texts),16)])
        np.save(folder/"vectors.npy",vec)
    return folder

class Stores:
    def __init__(self,docs,port=4397):
        self.folder=prepare(docs)
        self.docs=docs
        self.ids=list(docs)
        self.encoder=Encoder()
        self.vectors=np.load(self.folder/"vectors.npy")
        self.db=threading.local()
        self.names=[a for a, in tables(docs)[0][2]]
        self.terms={a:set(a.split()) for a in self.names}
        counts=Counter(word for d in docs.values() for word in lexical(article(d)))
        self.w={k:math.log(1+len(docs)/v) for k,v in counts.items()}
        pwd=secrets.token_hex(20)
        self.server=subprocess.Popen([BIN,"serve","-d",str(self.folder/"evidence.rl"),"--read-only","--host","127.0.0.1","--http",str(port)],
              env={"PATH":os.environ["PATH"],"RELATE_AUTH":"study:"+pwd,"RELATE_TELEMETRY":"off"},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        self.client=httpx.Client(auth=("study",pwd),timeout=15,trust_env=False)
        self.url=f"http://127.0.0.1:{port}/db/neo4j/query/v2"
        for i in range(80):
            if self.server.poll() is not None: raise RuntimeError("Relate failed to start")
            try:
                self.graph([self.names[0]])
                break
            except httpx.ConnectError: time.sleep(.1)
        else: raise RuntimeError("Relate startup timeout")

    def graph(self,names):
        res=self.client.post(self.url,json={"statement":CYPHER,"parameters":{"names":names}}).json()
        if res.get("errors"): raise RuntimeError(str(res["errors"])[:240])
        return [dict(zip(FIELDS,r)) for r in res["data"]["values"]]

    def sql(self,names):
        if not hasattr(self.db,"conn"):
            self.db.conn=sqlite3.connect(f"file:{self.folder}/evidence.sqlite?mode=ro",uri=True)
        return [dict(zip(FIELDS,r)) for r in self.db.conn.execute(SQL.format(",".join("?" for a in names)),names)]

    def resolve(self,subject,terms):
        q=norm(subject)
        if q in self.terms: return [q]
        w=set(q.split())
        matches=[a for a in self.names if " "+a+" " in " "+q+" "]
        if matches: return sorted(matches,key=lambda x:-len(x))[:6]
        def score(a):
            t=self.terms[a]
            return sum(self.w.get(k,0) for k in t&w)/(len(t)**.5)
        partial=sorted((a for a in self.names if score(a)>0),key=lambda x:(-score(x),x))
        # Brand or other wording outside the alias index. Score the same full
        # fallback pool in both structured engines.
        return partial[:6] or self.names

    def lookup(self,backend,args):
        sub,terms=args["subject"],args["terms"]
        if backend=="vector":
            q=self.encoder.encode([sub+" "+terms])[0]
            order=np.argsort(-(self.vectors@q),kind="stable")
            return [self.ids[i] for i in order[:4]]
        names=self.resolve(sub,terms)
        rows=self.graph(names) if backend=="relate" else self.sql(names)
        target=lexical(terms)
        scope=lexical(sub)
        def rank(row):
            content=lexical(row["text"])
            heading=lexical(row["section"]+" "+row["record"])
            label=lexical(row["subject"])|heading
            def total(keys):return sum(self.w.get(k,0) for k in sorted(keys))
            score=total(target&content)+1.35*total(target&heading)+1.4*total(scope&label)+.3*total(scope&content)
            return (-round(score,6),row["id"])
        return [r["id"] for r in sorted(rows,key=rank)[:4]]

    def verify(self):
        full=[{k:d[k] for k in FIELDS} for d in self.docs.values()]
        for fn in [self.sql,self.graph]:
            rows=fn(self.names)
            assert sorted(rows,key=lambda d:d["id"])==sorted(full,key=lambda d:d["id"]),len(rows)
        assert self.vectors.shape==(len(full),384)
    def close(self):
        self.client.close()
        self.server.terminate()
        self.server.wait(timeout=5)

if __name__=="__main__":
    docs,qs=inputs()
    print(len(qs),len(docs),digest(qs),digest(docs),flush=True)
    print(prepare(docs),flush=True)

