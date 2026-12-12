import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exploreApi } from "./explorer.mjs";
import { openRelate } from "./relate.mjs";
import { createInterview } from "./interview.mjs";
import { evidenceMatrix, runMatrixStep } from "./matrix.mjs";
import { connectionsApi } from "./connections.mjs";
import { attachClinical } from "./clinical.mjs";
import { attachMentions } from "./label-mentions.mjs";
import { ask, selectionInbox } from "./assistant.mjs";
import { searchAtlas, resolveSearchMedicine } from "./search.mjs";
import { study, verifyPath } from "./path-study.mjs";
import { verifyLabel } from "./proof.mjs";
import { createPractice } from "./practice.mjs";
import { medicineApi, searchPacks } from "./medicine.mjs";
import { labelLibraryApi } from "./label-library.mjs";
import { teachingPage } from "./teaching-case.mjs";
import { caseWorkspace } from "./case-workspace.mjs";
import { createFollowups, localOrigin } from "./case-followups.mjs";
import { readScreenshot } from "./case-ocr.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const research = process.env.MEDGRAPH_RESEARCH_BUNDLE || path.join(root, "data/derived/medicine-demo.rl");
if (process.env.MEDGRAPH_RESEARCH_BUNDLE && !existsSync(research)) throw Error("Missing selected research graph.");
const portable = path.join(root, "starter/medgraph.rl");
const starter = process.argv.includes("--starter") || !existsSync(research);
if (starter) process.env.MEDGRAPH_LOCAL_MODEL_PORT = "0";
const database = starter ? portable : research;
if (!existsSync(database)) throw new Error("Missing graph. See the README for the starter file or rebuild instructions.");
const practiceCases = path.join(root, "data/derived/practice-cases.json");
const localBinary = path.join(root, ".tools/relate");
const binary = process.env.RELATE_BIN || (existsSync(localBinary) ? localBinary : "relate");
const port = Number(process.env.MEDGRAPH_PORT || 4178);
const hosted = starter && process.env.MEDGRAPH_HOSTED === "1";
const suggestFollowup = starter && !hosted ? null : createFollowups(process.env.MEDGRAPH_CASE_AI_KEY);
delete process.env.MEDGRAPH_CASE_AI_KEY;
const selection = process.env.MEDGRAPH_SELECTION === "1" ? selectionInbox(port) : null;
const staticFiles = {
  "/examples.js": ["examples.js", "text/javascript"],
  "/matrix.js": ["matrix.js", "text/javascript"],
  "/console.js": ["console.js", "text/javascript"],
  "/query-view.js": ["query-view.js", "text/javascript"],
  "/query-view.css": ["query-view.css", "text/css"],
  "/console.css": ["console.css", "text/css"],
  "/cypher.js": ["cypher.js", "text/javascript"],
  "/audit.css": ["audit.css", "text/css"],
  "/matrix.css": ["matrix.css", "text/css"],
  "/paths.js": ["paths.js", "text/javascript"],
  "/graph.js": ["graph.js", "text/javascript"],
  "/mark.svg": ["mark.svg", "image/svg+xml"],
  "/atlas.js": ["atlas.js", "text/javascript"],
  "/interview.js": ["interview.js", "text/javascript"],
  "/studio.css": ["studio.css", "text/css"],
  "/benchmark.js": ["benchmark.js", "text/javascript"],
  "/benchmark.css": ["benchmark.css", "text/css"],
  "/path-study.js": ["path-study.js", "text/javascript"],
  "/path-study.css": ["path-study.css", "text/css"],
  "/tools-study.js": ["tools-study.js", "text/javascript"],
  "/tools-study.css": ["tools-study.css", "text/css"],
  "/pack-check.js": ["pack-check.js", "text/javascript"],
  "/pack-check.css": ["pack-check.css", "text/css"],
  "/diagnostic.js": ["diagnostic.js", "text/javascript"],
  "/diagnostic.css": ["diagnostic.css", "text/css"],
  "/identity.js": ["identity.js", "text/javascript"],
  "/disputes.js": ["disputes.js", "text/javascript"],
  "/reports.js": ["reports.js", "text/javascript"],
  "/reports.css": ["reports.css", "text/css"],
  "/relations.js": ["relations.js", "text/javascript"],
  "/relations.css": ["relations.css", "text/css"],
  "/listings.js": ["listings.js", "text/javascript"],
  "/listings.css": ["listings.css", "text/css"],
  "/related.js": ["related.js", "text/javascript"],
  "/related.css": ["related.css", "text/css"],
  "/reference.js": ["reference.js", "text/javascript"],
  "/reference.css": ["reference.css", "text/css"],
  "/storage.js": ["storage.js", "text/javascript"],
  "/storage.css": ["storage.css", "text/css"],
  "/highlights.js": ["highlights.js", "text/javascript"],
  "/": ["index.html", "text/html"],
  "/case-workspace.js": ["case-workspace.js", "text/javascript"],
  "/case-workspace.css": ["case-workspace.css", "text/css"],
  "/style.css": ["style.css", "text/css"],
  "/app.js": ["app.js", "text/javascript"],
  "/explorer.js": ["explorer.js", "text/javascript"],
  "/ui.js": ["ui.js", "text/javascript"],
  "/label-library.js": ["label-library.js", "text/javascript"],
  "/medicine.css": ["medicine.css", "text/css"],
};

// Optional for a public tunnel. Local development still serves the source files
// directly, and the teaching graph needs no frontend build tool.
const assets = new Map();
async function bundlePage(esbuild) {
  const directory = path.join(here, "public");
  const html = await readFile(path.join(directory, "index.html"), "utf8");
  const styles = /<link rel="stylesheet" href="\/(\w[\w-]*\.css)">/g;
  const sheets = await Promise.all([...html.matchAll(styles)].map(([,file]) =>
    readFile(path.join(directory, file), "utf8")));
  const script = execFileSync(esbuild, [path.join(directory,"app.js"), "--bundle", "--minify", "--format=esm", "--target=es2022"]);
  function add(body, suffix, type) {
    const hash = createHash("sha256").update(body).digest("hex").slice(0,16);
    const url = `/medgraph-${hash}.${suffix}`;
    assets.set(url, { body, gzip: gzipSync(body), type });
    return url;
  }
  const css = add(sheets.join("\n"), "css", "text/css");
  const js = add(script, "js", "text/javascript");
  return html.replace(styles, "").replace('<script type="module" src="/app.js"></script>',
    `<link rel="stylesheet" href="${css}"><script type="module" src="${js}"></script>`);
}
const bundled = process.env.MEDGRAPH_ESBUILD ? await bundlePage(process.env.MEDGRAPH_ESBUILD) : null;

const evidenceStart = `MATCH (patientModel:SyntheticCondition {id: 'Myasthenia gravis'})
      -[rate:DDX_TRAIN_RATE]->(q:Evidence {id: 'E_52'})-[:ASKS_ABOUT]->(p:Phenotype)
MATCH (patientModel)-[:DDX_MATCH]->(d:Disease)`;
const queries = {
  evidence: `${evidenceStart}
MATCH (d)-[:EXACT_MATCH]->(s:SourceDisease)-[annotation:ANNOTATED_WITH]->(p)
WHERE annotation.aspect = 'P' AND annotation.qualifier IS NULL
OPTIONAL MATCH (s)-[:PUBLISHED_ALIGNMENT]->(alignment:PublishedAlignment)
RETURN p.name AS finding, p.id AS hpo, d.name AS disease, d.id AS mondo,
       q.question AS question, q.id AS ddx, rate.observed_yes AS observed,
       rate.train_cases AS training, s.id AS source_id, annotation.reference AS reference,
       annotation.source_line AS source_line, annotation.frequency AS frequency,
       annotation.evidence AS evidence_code, annotation.biocuration AS biocuration,
       alignment.code AS orpha_code, alignment.relation AS orpha_relation,
       alignment.release AS orpha_release
ORDER BY source_id, source_line`,
  disconnected: `${evidenceStart}
RETURN p.name AS finding, p.id AS hpo, d.name AS disease, d.id AS mondo,
       q.question AS question, q.id AS ddx, rate.observed_yes AS observed,
       rate.train_cases AS training`,
  conflict: `MATCH (c:SyntheticCondition {id: 'SLE'})-[candidate:LABEL_CANDIDATE|CODE_CANDIDATE]->(d:Disease)
OPTIONAL MATCH (d)-[mapping:MONDO_CODE_CROSSREF]->(code:CodingEntry)
RETURN c.id AS name, c.icd10 AS raw_code, c.mapping_status AS mapping_status,
       type(candidate) AS candidate, d.name AS concept, d.id AS mondo, mapping.mondo_line AS mondo_line,
       code.code AS code, code.title AS official_label, code.release AS release,
       code.reportable AS reportable, code.source_line AS source_line
ORDER BY candidate, concept, code`,
  detail: `MATCH (d:Disease {id: 'MONDO:0009688'})-[mapping:MONDO_CODE_CROSSREF]->(parent:CodingEntry {code: 'G70.0'})
      -[:HAS_CODE_DETAIL]->(child:CodingEntry)-[:DEFINED_IN]->(cdc:SourceRelease)
MATCH (d)-[:EXACT_MATCH]->(o:SourceDisease {id: 'ORPHA:589'})
      -[:PUBLISHED_ALIGNMENT]->(alignment:PublishedAlignment)
RETURN d.name AS disease, d.id AS mondo, parent.code AS parent, parent.reportable AS parent_reportable,
       child.code AS child, child.title AS child_label, child.reportable AS child_reportable,
       child.release AS release, child.source_line AS source_line, cdc.url AS source_url,
       alignment.code AS orpha_code, alignment.relation AS orpha_relation,
       alignment.release AS orpha_release, mapping.mondo_line AS mondo_line
ORDER BY child`,
  guidance: `MATCH (d:Disease {id: 'MONDO:0001134'})-[:HAS_GUIDELINE_REFERENCE]->(g:GuidelineReference)
      -[:HAS_SCOPE_CRITERION]->(r:PopulationCriterion)
RETURN d.name AS disease, d.id AS mondo, g.title AS title, g.publisher AS publisher,
       g.date AS published, g.url AS url, r.id AS id, r.label AS label, r.detail AS detail,
       CASE WHEN r.id IN $yes THEN 'confirmed'
            WHEN r.id IN $no THEN 'outside' ELSE 'unknown' END AS status
ORDER BY r.position`,
  guidelineReference: `MATCH (d:Disease {id: 'MONDO:0009688'})-[:HAS_GUIDELINE_REFERENCE]->(g:GuidelineReference)
RETURN g.title AS title, g.url AS url, g.date AS published, g.publisher AS publisher`,
};

const relatePort = Number(process.env.MEDGRAPH_RELATE_PORT || port + 1);
const run = await openRelate(binary, database, relatePort);
const interview = createInterview(run);
const practice = createPractice(run, practiceCases);
// Read the size at open time so a later rebuild cannot be confused with the running snapshot.
const bundleBytes = (await stat(database)).size;
const sha256 = createHash("sha256").update(await readFile(database)).digest("hex");
const matrixBundle = { name: path.basename(database), sha256, starter, bytes: bundleBytes };
const replay = (await readFile(path.join(root,"queries/negative-evidence.cypher"),"utf8")).trim();
const traceQuery = (await readFile(path.join(root,"queries/interview-trace.cypher"),"utf8")).trim();
const topics = new Set(["E_52", "E_201", "E_66", "E_91", "E_45", "E_50", "E_97", "E_103", "E_159", "E_214"]);
async function traceQuestion(url) {
  const question = url.searchParams.get("id") || "E_52";
  if (!topics.has(question)) throw new RangeError("Choose a listed evidence question");
  const cypher = url.searchParams.get("connected") === "0"
    ? `MATCH (q:Evidence {id:'${question}'})<-[rate:DDX_TRAIN_RATE]-(c:SyntheticCondition)
MATCH (q)-[:ASKS_ABOUT]->(p:Phenotype)
RETURN q.question AS question, p.name AS finding, p.id AS hpo, c.id AS trainingLabel,
       rate.observed_yes AS observed, rate.train_cases AS total
ORDER BY trainingLabel`
    : traceQuery.replace("E_52", question);
  return run(cypher);
}
async function graphInventory() {
  const [nodes, relations, files, archives, medicine, publications] = await Promise.all([
    run("MATCH (n) RETURN labels(n) AS labels, count(n) AS count ORDER BY count DESC"),
    run("MATCH ()-[r]->() RETURN type(r) AS name, count(r) AS count ORDER BY count DESC"),
    run("MATCH (s:SourceRelease) RETURN s.id AS name, s.url AS url, s.attribution AS publisher, s.release AS release, s.bytes AS bytes, s.sha256 AS sha256 ORDER BY name"),
    run("MATCH (s:SiderRelease) RETURN s.id AS name, s.archive_url AS url ORDER BY name"),
    run("MATCH (s:MedicineSource) RETURN s.title AS name, s.url AS url ORDER BY name"),
    run("MATCH (s) WHERE s:TopicReference OR s:GuidelineReference RETURN DISTINCT s.title AS name, s.url AS url ORDER BY name"),
  ]);
  const products = relations.rows.some(row=>row.name==="HAS_LABEL_REACTION_MENTION")
    ? (await run(`MATCH (f:DrugFormulation {scope:'openfda-label-edition'})
OPTIONAL MATCH (f)-[:CONTAINS_INGREDIENT]->(i:RxNormIngredient)
OPTIONAL MATCH (f)-[:HAS_LABEL_REACTION_MENTION]->(m:LabelReactionMention)
RETURN count(DISTINCT f) AS routed, count(DISTINCT CASE WHEN i IS NOT NULL THEN f END) AS substances,
       count(DISTINCT CASE WHEN m IS NOT NULL THEN f END) AS withMentions`)).rows[0] : null;
  return { bundle: path.basename(database), sha256, starter, products, downloadable: existsSync(portable), bytes: bundleBytes, nodes: nodes.rows,
    relations: relations.rows, sources: [...files.rows, ...archives.rows, ...medicine.rows, ...publications.rows] };
}


const checks = new Set(["adult", "not-pregnant", "diagnosis", "counselling"]);
async function api(url) {
  if (url.pathname === "/api/trace") return traceQuestion(url);
  if (url.pathname === "/api/verify-label" && !starter) return verifyLabel(url,run);
  if (url.pathname === "/api/storage") return JSON.parse(await readFile(path.join(here,"storage-evaluation.json"),"utf8"));
  // Benchmark endpoints replay saved trials and read-only queries only.
  if (url.pathname === "/api/tools-study") return JSON.parse(await readFile(path.join(here,"tool-evaluation.json"),"utf8"));
  if (url.pathname === "/api/prime-conflicts" && !starter) {
    const cypher=`MATCH (m:PrimeDrug)-[i:PRIMEKG_INDICATION]->(d:Disease)
      <-[c:PRIMEKG_CONTRAINDICATION]-(m)
RETURN m.id AS drugId, m.name AS drug, d.id AS conditionId,
       d.name AS condition, i.source_rows AS indication,
       c.source_rows AS contraindication
ORDER BY drug, condition, drugId, conditionId`;
    const {rows,elapsed}=await run(cypher,{}, {fresh:true});
    return {rows,cypher,elapsed};
  }
  if (url.pathname === "/api/clinical-study") return JSON.parse(await readFile(path.join(here,"clinical-evaluation.json"),"utf8"));
  if (url.pathname === "/api/pack-study" || (url.pathname === "/api/pack-study/run" && !starter)) {
    const report=JSON.parse(await readFile(path.join(here,"clinical-paths.json"),"utf8"));
    if (url.pathname === "/api/pack-study") return report;
    const item=report.cases.find(c=>c.id===url.searchParams.get("case"));
    if(!item) throw new RangeError("Choose a listed pack pair.");
    const {cypher,params}=item.query;
    return {...await run(cypher,params,{fresh:true}),params};
  }
  if (url.pathname === "/api/diagnostic-study" || url.pathname === "/api/diagnostic-study/run") {
    const report=JSON.parse(await readFile(path.join(here,"diagnostic-evaluation.json"),"utf8"));
    if (url.pathname === "/api/diagnostic-study") return report;
    const item=report.cases.find(c=>c.id===url.searchParams.get("case"));
    if(!item) throw new RangeError("Choose a recorded case.");
    return (await import("./diagnostic-replay.mjs")).replayCase(item,run,url.searchParams.get("order"));
  }
  if (url.pathname === "/api/replay") return {bundle:matrixBundle, ...await run(replay,{},{fresh:true})};
  if (url.pathname === "/api/path-study") return study;
  if (url.pathname === "/api/path-verify") return verifyPath(url, run);
  if (url.pathname === "/api/audit" && !starter) return (await import("./audit.mjs")).identityAudit(run);
  if (url.pathname === "/api/search") return searchAtlas(url, run);
  if (url.pathname === "/api/connections") {
    const data = await connectionsApi(url, run);
    await attachClinical(data, run);
    await attachMentions(data, run);
    return data;
  }
  if (url.pathname === "/api/coverage") return graphInventory();
  if (url.pathname === "/api/medicine/library") return labelLibraryApi(url, run);
  if (url.pathname === "/api/medicine/packs") return searchPacks(url, run, resolveSearchMedicine);
  if (url.pathname === "/api/medicine") return medicineApi(run);
  if (["/api/practice/cases", "/api/practice/round"].includes(url.pathname)) return practice(url);
  if (url.pathname.startsWith("/api/explore/")) return exploreApi(url, run);
  if (url.pathname === "/api/evidence") {
    const connected = url.searchParams.get("connected") !== "0";
    const outcome = await run(connected ? queries.evidence : queries.disconnected);
    if (connected) outcome.guidelines = (await run(queries.guidelineReference)).rows;
    return outcome;
  }
  if (url.pathname === "/api/coding") return run(url.searchParams.get("view") === "detail" ? queries.detail : queries.conflict);
  if (url.pathname === "/api/guidance") {
    const yes = url.searchParams.getAll("yes");
    const no = url.searchParams.getAll("no");
    if ([...yes, ...no].some((id) => !checks.has(id)) || yes.some((id) => no.includes(id))) {
      throw new RangeError("Use one status per known scope criterion");
    }
    return run(queries.guidance, { yes, no });
  }
  return null;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  try {
    if (req.method === "POST" && ["/api/case", "/api/case/followups", "/api/case/screenshot", "/api/interview","/api/selection","/api/claim","/api/ask","/api/matrix","/api/matrix/run"].includes(url.pathname)) {
      if (starter && url.pathname.startsWith("/api/case") &&
          (hosted ? !["/api/case", "/api/case/followups"].includes(url.pathname) :
            url.pathname !== "/api/case" || !localOrigin(req.headers, port))) {
        res.writeHead(403, {"Content-Type":"application/json"}).end(JSON.stringify({error:"The teaching edition supports local note review only."}));
        return;
      }
      if (url.pathname==="/api/case/followups" && !hosted && !localOrigin(req.headers,port)) {
        res.writeHead(403, {"Content-Type":"application/json"}).end(JSON.stringify({error:"Available only from the local demo."}));
        return;
      }
      if (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") {
        res.writeHead(403).end("Open MedGraph directly");
        return;
      }
      if (url.pathname.endsWith("/screenshot")) {
        const result = await readScreenshot(req, path.join(root, ".tools/case-ocr"));
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
        return;
      }
      if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
        res.writeHead(415).end("Use JSON");
        return;
      }
      req.setEncoding("utf8");
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (Buffer.byteLength(body) > 65536) throw new RangeError("Request too large");
      }
      let payload;
      try { payload = JSON.parse(body); } catch { throw new RangeError("Invalid JSON body"); }
      let result;
      if (url.pathname==="/api/case/followups") result=await suggestFollowup(payload,run,hosted ? undefined : req.headers["x-case-token"]);
      else if (url.pathname === "/api/selection" || url.pathname === "/api/claim") {
        if (!selection) throw new RangeError("Local selection integration is disabled.");
        result = selection(req.headers,payload,url.pathname === "/api/claim");
      }
      else if (url.pathname === "/api/ask")
        result = await ask(payload,run,async (text,read)=>(await import("./bridges.mjs")).findBridges(text,read));
      else if (url.pathname === "/api/interview") result = await interview(payload);
      else if (url.pathname === "/api/matrix") result = await evidenceMatrix(payload, run, matrixBundle);
      else if (url.pathname === "/api/matrix/run") result = await runMatrixStep(payload, run, matrixBundle);
      else {
        if (starter && (!["review", "intake"].includes(payload?.action) || payload.question || payload.exam || payload.confirmedFinding)) {
          throw new RangeError("Use a fictional note and review the findings in this teaching edition.");
        }
        result = await caseWorkspace(payload, run, { teaching: starter });
      }
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
    } else if (req.method !== "GET") {
      res.writeHead(405, { Allow: "GET" }).end("Method not allowed");
    } else if (/^\/cases\/[a-z0-9-]+$/.test(url.pathname)) {
      const page = await teachingPage(url.pathname.slice(7), run);
      res.writeHead(page ? 200 : 404, { "Content-Type": "text/html; charset=utf-8" }).end(page ?? "Unknown teaching case");
    } else if (["/starter/medgraph.rl", "/starter/SOURCES.md", "/starter/manifest.json", "/queries/interview-trace.cypher", "/queries/negative-evidence.cypher"].includes(url.pathname)) {
      const file = path.join(root, url.pathname);
      if (!existsSync(file)) return res.writeHead(404).end("File unavailable");
      res.writeHead(200, { "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="' + path.basename(file) + '"' }).end(await readFile(file));
    } else if (assets.has(url.pathname)) {
      const asset = assets.get(url.pathname);
      const gzip = /\bgzip\b/.test(req.headers["accept-encoding"] || "");
      if (gzip) res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Vary", "Accept-Encoding");
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.writeHead(200, { "Content-Type": asset.type + "; charset=utf-8" }).end(gzip ? asset.gzip : asset.body);
    } else if (Object.hasOwn(staticFiles, url.pathname)) {
      const [file, type] = staticFiles[url.pathname];
      const body = file === "index.html" && bundled ? bundled : await readFile(path.join(here, "public", file));
      res.writeHead(200, { "Content-Type": `${type}; charset=utf-8` }).end(file === "index.html" && starter ? body.toString().replace("<body>", '<body data-edition="starter">') : body);
    } else {
      const result = await api(url);
      res.writeHead(result ? 200 : 404, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result ?? { error: "Unknown route" }));
    }
  } catch (error) {
    if (!(error instanceof RangeError)) console.error(error.message);
    res.writeHead(error instanceof RangeError ? 400 : 503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: error instanceof RangeError ? error.message : "The local Relate query failed. Check the demo bundle and server." }));
  }
});

export const ready = new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(port, "127.0.0.1", () => {
    console.log(`MedGraph at http://127.0.0.1:${port}`);
    resolve();
  });
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.close(() => process.exit(0)));
}
