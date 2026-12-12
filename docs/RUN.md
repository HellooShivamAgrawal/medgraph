# Run MedGraph

[Back to MedGraph](../README.md) · [Demo guide](DEMO.md) · [Research build](research-build.md)

## Setup and run

The commands below launch the **10 MB starter** used on Netlify. For medicine prices, labels and safety reports, [download and run the 100 MB research graph](../README.md#run-locally).

Use Git, Python 3.9+, Node.js 20+, curl and OpenSSH with `ssh-keygen -Y verify`. Tested on Apple Silicon macOS.

```sh
git clone https://github.com/HellooShivamAgrawal/medgraph.git
cd medgraph
python3 scripts/start.py
```

Open [the interview](http://127.0.0.1:4178/?view=interview) or [the citation check](http://127.0.0.1:4178/?view=benchmark&study=paths&pair=4&origin=clinical&model=gpt-oss-120b&backend=relate). First launch downloads [Relate 1.6.0](https://github.com/relatedb/relate/releases/tag/v1.6.0), verifies the signed checksums and tests two queries. No medical data download, model or API key is needed. Set `RELATE_BIN` to a compatible local executable for offline use. Stop with Ctrl-C. Set `MEDGRAPH_PORT` if 4178 is busy.

In the citation check, select **Eyes that don’t line up**. Both citations should now point to one Orphanet entry.

### Verify without opening a browser

```sh
python3 scripts/start.py --check
.tools/relate query -d starter/medgraph.rl --read-only --mode table < queries/negative-evidence.cypher
```

Expect a verified checksum, all three fever states and a second trace linking a synthetic double-vision question to its source. Substitute your own `RELATE_BIN` path if configured. With the app running, test both citation examples and the comparison from another terminal.

```sh
node --test scripts/check_paths.mjs scripts/check_matrix.mjs
```

For the optional [browser test](../scripts/check_starter_notes.mjs), install Playwright with `npm install --no-save --package-lock=false playwright`, run `npx playwright install chromium`, then `node scripts/check_starter_notes.mjs`. It checks the case flow at three screen widths.

## Where the data lives

[**starter/medgraph.rl**](../starter/medgraph.rl) contains **83,966 nodes** and **315,636 relationships** in **10.21 MB**. [Source credits and reuse terms](../starter/SOURCES.md) · [Checksums and release versions](../starter/manifest.json) · [Storage measurements](storage-evaluation.md)

| To explore | Start here |
| --- | --- |
| How a synthetic question connects to a published finding | [Interview trace](../queries/interview-trace.cypher) · [Follow-up study](interview-evaluation.md) |
| How the app reads the graph | [Deployment](../deploy/README.md) · [Node server](../demo/server.mjs) · [Evidence comparison](../demo/matrix.mjs) · [Browser controls](../demo/public/path-study.js) |
| How to reproduce a check | [Graph builder](../scripts/build_starter.py) · [Standalone Cypher](../queries/cross-source.cypher) · [Identity replay](wikidata-audit.md) |
| How to review a fictional note | [Case workspace](case-workspace.md) · [Case walkthrough](DEMO.md#case-notes) |

## How it uses Relate

**Mode — single file.** The app opens one persistent, read-only graph. A reviewer can copy it to another computer and run the same Cypher offline, including the source line numbers and qualifiers behind every comparison.

The key is the middle node. Each disease can map to several Orphanet records. The [citation check](../demo/path-study.mjs) asks whether both paths meet at **one record**. Here is the core pattern, simplified from the [runnable query](../queries/negative-evidence.cypher).

```cypher
MATCH (a:Phenotype)<-[:ANNOTATED_WITH]-(record:SourceDisease)
      -[:ANNOTATED_WITH]->(b:Phenotype)
MATCH (d:Disease)-[:EXACT_MATCH]->(record)
RETURN d.name, record.id, a.name, b.name
LIMIT 10
```

The full query filters for the requested findings and positive annotations. It uses `OPTIONAL MATCH` for fever so a missing annotation keeps its row. [Open the live query walkthrough](demo/cypher.png).

**How often did this distinction matter?** In our [source audit](path-evaluation.md), pooling findings by disease produced 2,288,412 pairs. **5,160** had no single supporting record. They were concentrated in just eight of 4,311 diseases. This measures the effect of joining records in this snapshot.

## Tools and AI disclosure

Python prepares the data. Relate runs Cypher. Node.js serves the app and JavaScript selects follow-up questions using synthetic training counts. The local teaching edition runs without generative inference.

- Optional AI follow-ups on configured servers use GPT-OSS 20B via OpenRouter. The operator sets `MEDGRAPH_CASE_AI_KEY`. An explicit request shares reviewed finding names and statuses, candidate questions and an optional age band. [Data flow and local Qwen setup](case-workspace.md)
- Repeating the [paid model study](tool-study.md) uses GPT-OSS 20B and 120B via OpenRouter. Set `OPENROUTER_API_KEY` or use the hidden prompt. Viewing the saved runs is free.
- Codex and collaborating AI agents assisted with design, implementation, testing, documentation and the screen recording. Playwright drove browser checks. FFmpeg encoded the film with synthetic narration from [Kyutai Pocket TTS](https://github.com/kyutai-labs/pocket-tts).

Built for the [Relate by Neo4j Hackathon](https://relate.devpost.com/). [Report a reproducible issue](https://github.com/HellooShivamAgrawal/medgraph/issues) using fictional examples only.
