# Build the local research edition

## Open the prebuilt graph

For the **10 MB starter** or the **100 MB research graph**, follow the [README launch instructions](../README.md#run-locally). The [research download](https://drive.google.com/file/d/1syqbs1fPw4ZKJCuEHovW2GzocpiWqfw-/view?usp=sharing) already includes the expanded graph. You can skip the build steps below.

To verify the download, run `shasum -a 256 "$HOME/Downloads/medicine-demo.rl"`. The expected SHA-256 is `de9e1b4f957bf919a0a65be62ebf591349374f29c08e778a606b2531c866053b`. After launch, [check the active graph](http://127.0.0.1:4178/api/replay) for the same hash and `"starter":false`.

## Rebuild from source

For the quickest way to explore the graph, run `python3 scripts/start.py` from the repository root. It checks and opens the included [starter file](../starter/medgraph.rl). It can download the Relate executable on first use. The [starter source notes](../starter/SOURCES.md) describe its contents and separate rebuild procedure.

Use the research build for medicine labels, catalog and reporting data, clinical publications, coding examples and the optional model features in [Case notes](case-workspace.md). Basic note review and source comparisons run in the starter. The extra sources require local downloads. **A fresh build depends on access to the exact pinned releases.** Some publishers replace files at the same URL.

## Which file answers the query?

| File | Nodes | Relationships | Scope of the measured build |
| --- | ---: | ---: | --- |
| `starter/medgraph.rl` | 83,966 | 315,636 | Orphanet annotations, selected ontology and Wikidata identifiers, population estimates and synthetic question counts |
| `data/derived/medicine.rl` | 162,060 | 849,733 | Earlier research core with HPOA source coverage, medicine data, population estimates, MedlinePlus and indexed guidance. Counts predate the expanded label import. |
| `data/derived/medicine-demo.rl` before expansion | 229,491 | 1,287,133 | Research snapshot used by the recorded studies. Includes label sections, two alternate products, coding and catalog links, Wikidata review and SIDER 4.1. |
| `data/derived/medicine-demo.rl` after activation | 293,529 | 1,480,542 | Research edition including 1,666 verified RxNorm form links, with label formulations, exact source spans, substance links, coding hierarchy and reviewed interview links. |

The research files are local artifacts. Each has a sibling `.manifest.json` with its checksum, counts, source records and verification results. Use the manifest to identify a build. The base-only command `python3 scripts/build_graph.py` also writes `medicine.rl` and replaces any research build at that path.

## Prepare the sources

The portable archive omits the two commercial catalog tables. To rebuild the research demo outside the development checkout, restore the PMBI CSV as `data/curated/packs/pmbi.csv` and generate `sun.csv` with `.venv/bin/python scripts/pack_catalog.py /path/to/india-product-list.pdf` after installing requirements. Use the [source metadata and checksums](../data/curated/packs/sources.json) to identify the exact inputs. The starter file and startup checks do not need either table.

Run these commands in a POSIX shell from the repository root. The local build used macOS arm64, Python 3.9.6, Node.js 25.8.1 and Relate v1.6.0. Use Python 3.9 or later with `venv` and `pip`, Node.js 20 or later, `curl`, and OpenSSH's `ssh-keygen` with `-Y verify`. The [Python requirements](../requirements.txt) pin NumPy and pypdf with crypto support. The web server uses Node's built-in modules.

The observed `data/raw/` cache occupied about **3.9 GiB**. Allow additional space for the environment, import tables, temporary graph copies and generated files. The optional local language model has its own download.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python scripts/fetch_sources.py
.venv/bin/python scripts/primekg_overlay.py --fetch
.venv/bin/python scripts/rxnorm_overlay.py --fetch
.venv/bin/python scripts/clinical_links.py --fetch
.venv/bin/python scripts/faers_overlay.py --fetch
.venv/bin/python scripts/medlineplus_overlay.py --fetch
.venv/bin/python scripts/icmr_overlay.py --fetch --index
```

The [base fetcher](../scripts/fetch_sources.py) installs the verified Relate CLI in `.tools/` and fetches MONDO, HPO, HPOA and all three synthetic DDXPlus splits. The order matters. The [label extractor](../scripts/clinical_links.py) reads the RxNorm archive to select labels by unique normalized ingredient name. It also downloads the Orphadata epidemiology XML. The final command builds the PDF and guideline index.

## Build, verify and serve

Stop the local demo before replacing its graph. Build the research file first. The demo builder clones it, reads the matching generated tables and verification report, adds the extra sources and writes a separate database. Its first run also downloads CDC, Orphadata alignment and SIDER archives.

```sh
.venv/bin/python scripts/build_graph.py --research
.venv/bin/python scripts/build_demo.py --sider --fetch
.venv/bin/python scripts/expand_product_graph.py
.venv/bin/python scripts/finish_graph.py
.venv/bin/python scripts/check_product_graph.py --bundle data/derived/enriched/medicine-demo.rl
.venv/bin/python scripts/finish_graph.py --activate
.venv/bin/python scripts/identity_revisions.py
.venv/bin/python scripts/expand_identity.py
.venv/bin/python scripts/check_identity_sources.py --database data/derived/identity/medicine-demo.rl --require-forms
.venv/bin/python scripts/finish_graph.py --out data/derived/identity/medicine-demo.rl --activate
.venv/bin/python scripts/verify_bundle.py data/derived/medicine.rl
.venv/bin/python scripts/verify_bundle.py data/derived/medicine-demo.rl
.venv/bin/python scripts/check_research.py data/derived/medicine.rl
node demo/server.mjs
```

Open [MedGraph locally](http://127.0.0.1:4178/). Node listens on loopback port 4178 and starts a read-only Relate process on the next port. Override these with `MEDGRAPH_PORT` and `MEDGRAPH_RELATE_PORT`. Restart Node after any rebuild. Use `node demo/server.mjs --starter` to force the smaller file. If the demo file is absent, the server falls back to the starter even when `medicine.rl` exists.

For a high-latency connection, the optional commands below combine the app into two compressed assets in memory. Restart the server after editing the interface. The normal local launcher does not need esbuild.

```sh
npm install --prefix .tools/ui --no-save --no-package-lock esbuild@0.28.2
MEDGRAPH_ESBUILD=.tools/ui/node_modules/.bin/esbuild node demo/server.mjs
```

The verifier runs against a copy in an empty directory. It checks both source rows in the double-vision example, a valid lookup with no annotation and a malformed query. It also compares graph counts and the checksum with the adjacent manifest when present. The research check exercises medicine and MedlinePlus links. Use `python3 scripts/start.py --check` for the starter, which contains just the Orphanet row for this example.

### What the expansion adds

The expansion steps require an unexpanded demo, the pinned input files and fresh output paths. The [product builder](../scripts/expand_product_graph.py) writes `medicine-expanded.rl`. The [final builder](../scripts/finish_graph.py) writes `enriched/medicine-demo.rl` and a manifest. Both are under `data/derived/`. Preview with `MEDGRAPH_RESEARCH_BUNDLE=data/derived/enriched/medicine-demo.rl node demo/server.mjs`. Activation checks the original and expanded hashes, keeps the original pair under `pre-formulations-<hash prefix>` and installs the finished pair. The [identity expansion](../scripts/expand_identity.py) adds the RxNorm form relationships to a fresh copy in `identity/` and checks them after reopening. The second activation retains the previous edition in `pre-identity-<hash prefix>`. Retain this backup when comparing with earlier runs. The recorded studies were not rerun on the expanded database.

* **Product identity.** 1,897 of 1,949 product editions have route information. Each gets a formulation scoped to its label set and version. Several editions list multiple routes. 1,338 link to a strength source. A strength is separate from a dosing instruction.
* **Ingredient evidence.** [The substance check](../scripts/label_substances.py) rereads all 14 pinned openFDA archives. It requires one distinct substance name, agreement with the generic name and a unique RxNorm ingredient. 1,498 editions pass. In the other 451, the name differs in 383, the field is absent in 63 and five have several substances. The 52 without routes are included in those 63.
* **Label wording.** 61,470 exact HPO name or synonym matches come from 1,859 editions. There are 49,604 matches in adverse reaction prose and 11,866 in the first column of tables. Retain one occurrence per concept, edition and field. A term can occur under a comparison or exclusion. The three reviewed `DESCRIBES_REACTION` edges remain distinct from these mentions and FDA reports. [The verifier](../scripts/check_product_graph.py) compares the stored Unicode spans with pinned source text.
* **Other paths.** [CDC code order](../scripts/expand_coding.py) provides 671 missing ancestors of the 2,040 imported codes. All 1,926 immediate parent-child links in that subset resolve to the same release and source. The importer adds no disease mappings and omits unrelated codes from the full 98,403-entry release. [Five reviewed interview links](../scripts/expand_findings.py) bring the question-to-finding total to 12. The remaining questions have no implied equivalence to an HPO term.

### Follow a medicine citation

The [pinned 14 openFDA archives](../data/curated/label-release.json) contain 265,657 records. The [extractor](../scripts/clinical_links.py) selected 1,947 prescription labels by ingredient and retained 22,141 section and table records. The selection includes 1,944 labels with dosage and administration, 1,938 with adverse reactions, 1,935 with contraindications and 1,410 with drug interactions. The [two additional products](../scripts/label_variants.py) contribute 24 sections from the same release. They cover an oral OTC acetaminophen tablet and a second oral isotretinoin product. Most ingredients have no second product in this snapshot.

The measured demo was expanded on a copy of an existing research graph. A fresh research import now includes sections. The demo builder also fills missing sections on an earlier core before adding those two products. The full rebuild can have a different file checksum. Check your own manifest before comparing measurements.

In Medicines, select a product, open a fact and choose **Verify section in Relate**. The read binds ingredient, set ID, label version and section field. The app compares the complete section text, archive partition and record position. DailyMed can show a newer version. Linked terms in a passage are navigation aids drawn from the graph's preferred names. They do not establish a clinical relationship. Indian pack names, US product directions and research associations have separate sources.

The [overview checks](../scripts/check_highlights.mjs) rendered all 1,949 labels. Two fit the strict dose, schedule, course and food pattern. Another 1,723 have shortcuts to exact passages in the directions. The remaining products retain their available source sections. These tests measure display coverage. Clinical review of the extracted text remains outstanding.

```sh
node scripts/check_highlights.mjs
node --test scripts/check_label_sections.mjs scripts/check_label_variants.mjs scripts/check_proof.mjs scripts/check_medicine_links.mjs scripts/check_search_resolution.mjs
node scripts/check_reference.mjs
```

The final command needs Playwright with Chromium. It exercises product changes, evidence replay, alias search and the linked benchmarks on phone and desktop layouts.

### Replay the evidence

These reads use the existing databases without the web server. The first reproduces the starter comparison. Three Orphanet records list dark urine and back pain. For fever, one records a positive annotation, one an explicit negative and one no annotation.

```sh
.tools/relate query -d data/derived/medicine-demo.rl --read-only --mode table < queries/negative-evidence.cypher
.tools/relate query -d data/derived/medicine.rl --read-only --mode table < queries/cross-source.cypher
.tools/relate query -d data/derived/medicine-demo.rl --read-only --mode table < queries/medicine-trace.cypher
```

The second query returns HPOA lines 50,514 and 261,501 for diplopia and myasthenia gravis. The counts 13,882 of 18,566 come from synthetic DDXPlus training examples. Each source annotation has its own evidence and frequency fields. The third query follows a product through its formulation to the source of a label statement.

With the full demo running, exercise the web APIs in another terminal.

```sh
node --test scripts/check_connections.mjs scripts/check_matrix.mjs
.venv/bin/python scripts/check_workspace.py
```

The [Wikidata audit](wikidata-audit.md) explains where same-name medicine records disagree. The [source path audit](path-evaluation.md), [storage comparison](storage-evaluation.md), [local model study](grounding-evaluation.md), [archived lookup regression](lookup-benchmark.md) and [synthetic interview evaluation](interview-evaluation.md) have separate replay commands. The demo builder saves three synthetic examples in `data/derived/practice-cases.json` for case replay.

The earlier Python experiment compares four question policies using a different split from the web interview. Use the first command to start with the synthetic cough question. The second scores profiles absent from training and writes the results locally.

```sh
.venv/bin/python scripts/reason.py demo --yes E_201
.venv/bin/python scripts/reason.py benchmark --profile-unseen --out data/derived/benchmark-profile-unseen.json
```

## Source boundaries and repeat builds

| Source | What the local graph retains |
| --- | --- |
| [MONDO](https://github.com/monarch-initiative/mondo/releases/tag/v2026-12-01), [HPO and HPOA](https://github.com/obophenotype/human-phenotype-ontology/releases/tag/v2026-09-01) | 286,620 distinct HPOA assertions including 733 explicit negatives. An annotation stays attached to its source disease, original reference and line. |
| [DDXPlus](https://mila-iqia.github.io/ddxplus/) | Aggregate rates from 1,025,602 synthetic training rows. The raw training, validation and test files stay separate. |
| [PrimeKG](https://doi.org/10.7910/DVN/IXA7BM) and [RxNorm](https://www.nlm.nih.gov/research/umls/rxnorm/docs/prescribe.html) | 41,070 assertions about drugs and diseases or disease groups. The 1,405 ingredient name matches are candidates subject to identifier review. |
| [openFDA snapshot](../data/curated/label-release.json) and [FDA AEMS](https://fis.fda.gov/extensions/FPD-QDE-FAERS/FPD-QDE-FAERS.html) | 1,947 selected US prescription labels from 14 archives dated 2026-12-11. The separate Q3 2026 report data records 310,713 ingredient and reaction pairs. The counts describe co-reporting and have no exposure denominator. |
| [MedlinePlus](https://medlineplus.gov/xml.html) and [guidance catalog](../data/curated/clinical-guidance-2026-12-10.json) | Topic and Genetics summaries, 163 pages from 157 ICMR PDFs and 53 cards from 23 CDC documents. Consult the original pages for workflow branches and applicability. |
| [Pack catalog](../data/curated/packs/sources.json), [Wikidata snapshot](../data/curated/wikidata-ids.json) and [SIDER](../scripts/sider_overlay.py) | The demo uses the local PMBI and Sun Pharma tables and Wikidata identifier snapshot. SIDER supplies historical label mentions. Catalog prices and descriptions reflect the snapshot. |

For a repeat build with the original sources and indexes cached, run the two build commands above and omit `--fetch` from the second one. Keep `--sider` for the measured demo. Preserve the raw files locally, especially the MedlinePlus XML, openFDA partitions, Orphadata files and guidance documents. A missing archive or checksum mismatch can block the research build. Restore the matching snapshot or use the starter. Substituting a new release requires a new source audit and verification results.

Both generated manifests label the build `local-research`. Check the source-specific terms, attribution and reuse notices before sharing any data. The [HPOA reuse notes](https://github.com/obophenotype/human-phenotype-ontology/blob/master/docs/annotations/phenotype_hpoa.md) address OMIM-derived IEA annotations. The starter excludes those rows. The demo manifest records SIDER under CC BY-SA 4.0 and points to individual publisher terms for other sources. Keep raw downloads and generated research files outside the public repository.
