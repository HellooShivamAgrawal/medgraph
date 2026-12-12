import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { cases } from './challenge-cases.mjs';

const base = 'http://127.0.0.1:'+(process.env.MEDGRAPH_PORT || 4178);
const hash = createHash('sha256').update(await readFile(new URL('./challenge-cases.mjs',import.meta.url))).digest('hex');
if (hash !== 'b6aba73825ddb1bb29efced7ef9fa7bc1c543f8d951f9855ae38e1ac50cdf3a0') throw Error('Challenge fixtures changed');
const search = task => ['exact','candidate','no match'].includes(task);
const accepts = (expected, id) => expected.split('|').includes(id);
function grade([task,,key,section], result) {
  const { kind, id, paths = [], exact, subjects = [], packs = [], data } = result;
  const ids = [...subjects,...packs].map(x => x.id);
  const empty = !exact && !ids.length && Array.isArray(result.subjects) && Array.isArray(result.packs);
  const outcome = kind === 'connections' ? paths.map(p=>p.source+' '+p.nodes.map(n=>n.id).join(' → ')).join(', ') || 'No paths'
    : kind === 'record' ? [id,result.section].filter(Boolean).join(' ')
    : kind === 'case' ? 'Case '+(data?.evidenceAnswer?.status || 'without explicit status')
    : [exact && 'exact '+exact,ids.length && 'candidates '+ids.join(', ')].filter(Boolean).join(', ') || 'Empty';
  let pass;
  if (task === 'exact') pass = exact === key;
  if (task === 'candidate') pass = ids.includes(key);
  if (task === 'no match') pass = empty;
  if (task === 'record') pass = kind === 'record' && accepts(key,id) && (!section || result.section === section);
  if (task === 'path') pass = kind === 'connections' && key.slice(1).every(target =>
    paths.some(p => p.source === section && p.locator && p.url &&
      [key[0],target].every(term => p.nodes.some(node => accepts(term,node.id)))));
  if (task === 'abstain') pass = (kind === 'choices' && empty) ||
    (kind === 'case' && data?.evidenceAnswer?.status === 'insufficient');
  return { pass, outcome };
}

async function run(test) {
  const [task,text] = test;
  const url = base + (search(task) ? '/api/search?q='+encodeURIComponent(text) : '/api/ask');
  for (let n=0; n<4; n++) {
    let response;
    try {
      response = await fetch(url,{ redirect:'error',signal:AbortSignal.timeout(20000),
        ...(!search(task) && {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text})}) });
    } catch(e) {
      if (n===3) throw e;
    }
    if (response?.ok) return grade(test,await response.json());
    if (response && (![502,503].includes(response.status) || n===3)) return {pass:false,outcome:'HTTP '+response.status};
    await delay(1000);
  }
}

const results = [];
for (const test of cases) {
  const {pass,outcome} = await run(test);
  const [task,input,key,section] = test;
  if (!process.argv.includes('--report')) console.log(pass ? 'PASS' : 'MISS',task,input,outcome);
  const want = [Array.isArray(key) ? key.join(' ↔ ') : key,section].filter(Boolean).join(' ') || task;
  results.push({task,input,want,pass,outcome});
}
const rate = rows => rows.filter(r=>r.pass).length+'/'+rows.length;
const tasks = [...new Set(results.map(r=>r.task))];
const summary = tasks.map(task=>task+' '+rate(results.filter(r=>r.task===task))).join(', ');
if (!process.argv.includes('--report')) console.log(rate(results),summary);
const cells = row => '| '+row.map(x=>String(x).replaceAll('|',' or ')).join(' | ')+' |';
const report = [
  '# Frozen language challenge', '',
  '**'+rate(results)+' passed** on the full edition at '+new Date().toISOString()+'. Counts by test type were '+summary+'.', '',
  'With the full graph at `data/derived/medicine-demo.rl`, start the app using `node demo/server.mjs`. Run `node scripts/challenge.mjs` from the repository root in another terminal. Use `node scripts/challenge.mjs --report > /tmp/medgraph-language.md` for a new report. The runner retries connection failures and HTTP 502 or 503 during restarts. It never retries a successful response based on its score.', '',
  'The 30 prompts and keys in [challenge-cases.mjs](../scripts/challenge-cases.mjs) were fixed before testing either endpoint. Their SHA-256 is `'+hash+'`. These are hand-selected examples separate from the database benchmark. They exercise names, identifiers, phrasing, spelling, connections and abstentions. The sample is small and intentionally includes some requests with known graph links. It cannot estimate typical user success, factual correctness of source data, or clinical accuracy.', '',
  '## Scoring', '',
  'GET `/api/search` must return the exact ID for identifier tests, include the requested ID anywhere among subjects or packs for candidate tests, and return neither a match nor candidates for unknown IDs.',
  'POST `/api/ask` must route to the expected record and any specified section. Each connection needs both endpoint IDs in one returned path with the named source, a URL and a locator. For three terms the first must connect to each of the others. Where shown, either medicine identifier is accepted. Abstention means empty choices or a case response explicitly marked insufficient. This evaluates routing and returned paths only. Links and reports of co-occurrence do not establish causality.', '',
  '## Individual results', '',
  '| Result | Test | Input | Expected | Returned |','|---|---|---|---|---|',
  ...results.map(r=>cells([r.pass?'Pass':'Miss',r.task,r.input,r.want,r.outcome])),'',
].join('\n');
if (process.argv.includes('--report')) process.stdout.write(report);
