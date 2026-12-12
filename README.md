# MedGraph

**Can two real citations still lead to a wrong answer?** MedGraph lets you follow a medical claim back to its source, one connection at a time.

[![Launch live demo](docs/demo/live.svg)](https://medgraph-relate.netlify.app/)  [![Watch the YouTube demo · 1:59](docs/demo/watch.svg)](https://youtu.be/D_AZ7-Ul9Wo)

<a href="https://youtu.be/D_AZ7-Ul9Wo">
  <picture>
    <source media="(max-width: 700px)" srcset="docs/demo/cover-mobile.png">
    <img width="100%" src="docs/demo/features.png" alt="Watch MedGraph on YouTube. Review case notes, change a follow-up question, compare two ten-tablet packs priced at ₹30.94 and ₹18.75, and check whether two citations share a source record.">
  </picture>
</a>

## Try it in a minute

- **[Check an AI answer](https://medgraph-relate.netlify.app/?view=benchmark&study=paths&pair=4&origin=clinical).** Choose **Eyes that don’t line up**. The recorded answer stays “Yes,” but now both citations reach one Orphanet entry. Neo4j Relate checks the paths live.
- **[Start an interview](https://medgraph-relate.netlify.app/?view=interview).** Answer **Yes** twice. Change the second reply to **No** and watch the next question switch from wheezing to sore throat.
- **[Review a case note](https://medgraph-relate.netlify.app/?view=case).** Choose **Dark urine and back pain**. Confirm the findings, select **Not sure**, then compare fever. One record lists it, one explicitly marks it absent, and one says nothing.

The [research edition](docs/research-build.md) adds medicine catalogs and labels. [Compare two ten-tablet packs](docs/DEMO.md#compare-pack-prices) listed at ₹18.75 and ₹30.94. Matching ingredients and strengths alone cannot establish interchangeability.

## Run locally

With Python 3.9+, Node.js 20+, curl and OpenSSH installed, run

```sh
git clone https://github.com/HellooShivamAgrawal/medgraph.git
cd medgraph
python3 scripts/start.py
```

[Open MedGraph locally](http://127.0.0.1:4178/). Relate’s **single-file mode** keeps the graph and its source references together in [medgraph.rl](starter/medgraph.rl). After setup, you can replay the queries offline without an API key.

## Guides

| I want to… | Start here |
| --- | --- |
| Follow the demo | [Video walkthrough](docs/DEMO.md) · [Case notes](docs/case-workspace.md) · [Source credits](starter/SOURCES.md) |
| Run or deploy MedGraph | [Setup, tests and AI disclosure](docs/RUN.md) · [Research build](docs/research-build.md) · [Netlify](deploy/README.md) |
| Check the evidence | [Citation paths](docs/path-evaluation.md) · [Medicine identifiers](docs/wikidata-audit.md) · [Interview results](docs/interview-evaluation.md) |
| Review the AI studies | [Clinical cases](docs/clinical-studies.md) · [Tool use](docs/tool-study.md) · [Claim verification](docs/grounding-evaluation.md) · [Language tests](docs/language-challenge.md) |
| Inspect the database | [Storage modes](docs/storage-evaluation.md) · [Lookup benchmark](docs/lookup-benchmark.md) · [Release manifest](starter/manifest.json) |

Educational use only. Use fictional notes. The hosted demo sends your input to its server.
