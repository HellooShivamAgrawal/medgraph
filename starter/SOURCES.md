# MedGraph starter sources

MedGraph uses the [Human Phenotype Ontology](https://hpo.jax.org/) (2026-09-01). The starter is a local educational graph. Its synthetic case counts and published associations cannot establish a diagnosis or estimate an individual's risk.

[medgraph.rl](medgraph.rl) is a standalone Relate v1.6.0 database. It contains 83,966 nodes and 315,636 relationships. The [manifest](manifest.json) identifies the database by SHA-256 and records the release, source URL, input checksum, attribution, terms and imported counts. Keep these notices with copies of the starter.

## What the file contains

**DDXPlus English.** Arsene Fansi Tchango, Rishab Goel, Zhi Wen, Julien Martel and Joumana Ghosn, [DDXPlus Dataset (English)](https://doi.org/10.6084/m9.figshare.22687585), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). See the [authors’ documentation](https://github.com/mila-iqia/ddxplus) and [pinned input mirror](https://huggingface.co/datasets/aai530-group6/ddxplus/tree/2ad986acc1ec62fb4a94171acc43f4fdd5bfde53).

- The graph represents 49 synthetic conditions and 223 evidence definitions. It retains declared symptom and history links and question groupings with known targets.
- The builder aggregated 1,025,602 synthetic training cases into 9,947 condition–question counts across 203 standalone binary questions. On each `DDX_TRAIN_RATE` edge, `p_yes` equals `(observed_yes + 1) / (train_cases + 2)`. The graph contains no patient rows or validation or test records.
- MedGraph added nine `DDX_MATCH` links requiring a unique match by name or exact synonym **and** code. Seven `ASKS_ABOUT` links map the subject of a reviewed question to an HPO term. The question may be more specific than the term.

**Mondo Disease Ontology.** Monarch Initiative and Mondo contributors, [2026-12-01 release](https://github.com/monarch-initiative/mondo/releases/tag/v2026-12-01), [CC BY 4.0](https://mondo.monarchinitiative.org/pages/download/). The graph indexes all 31,828 active MONDO identifiers, labels, source line numbers and direct parent relationships within the active namespace. It retains 4,319 unique explicit Orphanet exact matches. Definitions, comments, synonym lists and external cross-reference blocks are omitted.

**Human Phenotype Ontology and annotation release.** Peter Robinson, Sebastian Köhler, the Human Phenotype Ontology Consortium and the Monarch Initiative, [2026-09-01 release](https://github.com/obophenotype/human-phenotype-ontology/releases/tag/v2026-09-01). See the [HPO terms](https://human-phenotype-ontology.github.io/license.html) and [Köhler et al., Nucleic Acids Research, 2014](https://doi.org/10.1093/nar/gkt1026). The graph indexes 19,894 active HPO identifiers with their published names, source line numbers and direct `IS_A` relationships. The source labels and hierarchy are unchanged. MedGraph's links to other datasets are separate relationship types.

**Orphanet phenotypes and epidemiology.** Orphanet © 2026, INSERM. Orphadata publishes its [phenotype associations](https://sciences.orphadata.com/phenotypes/) and [epidemiology data](https://sciences.orphadata.com/epidemiology/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

- The starter indexes only Orphanet assertions from HPO's `phenotype.hpoa`. Each record must have an ORPHA identifier, the same ORPHA reference, TAS evidence, Orphadata curation and its original HPO identifier. It preserves 116,630 assertions for 4,355 records, including 733 explicit negatives. The original source line, qualifier, aspect, frequency and curation fields remain available. A missing annotation has no implied negative meaning.
- This subset excludes OMIM and DECIPHER records and all IEA annotations. See [the HPO project's annotation and reuse notes](https://github.com/obophenotype/human-phenotype-ontology/blob/master/docs/annotations/phenotype_hpoa.md).
- The English epidemiology XML dated 2026-06-23 supplies 6,933 validated records with a known published band for mapped Orphanet identifiers. Each `PopulationEstimate` retains the upstream ID, estimate type, band, geography and source reference. Check the type and location before comparing estimates.

**Wikidata.** [Wikidata contributors](https://www.wikidata.org/wiki/Wikidata:Licensing), structured identifiers under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The [2026-12-12 snapshot](../data/curated/wikidata-ids.json) supplies 17,333 MONDO links using P5270 and 4,704 HPO links using P3841. MedGraph retained identifiers with a single item and a single value in that property in both directions. It omitted the snapshot's drug properties. These links record identifiers, without importing medical statements from Wikidata.

## Verify the starter

With Relate v1.6.0 at `.tools/relate`, run from the repository root.

```sh
python3 scripts/build_starter.py --verify
.tools/relate query -d starter/medgraph.rl --read-only --mode table < queries/cross-source.cypher
```

The verifier reopens a copy in an otherwise empty directory. The example joins the DDXPlus double-vision question to diplopia, myasthenia gravis and ORPHA:589 on line 261501. The training counts of 13,882 out of 18,566 belong to DDXPlus. The Orphanet assertion has its own evidence and frequency fields.

Each data node points to a `SourceRelease` via `DEFINED_IN`. The `source_id` on each training rate identifies the release of the training CSV. Release hashes refer to the input files, including the full upstream HPOA file. The database hash identifies the distributed subset.

## Rebuild from the pinned inputs

Use the local project build environment with Python 3.9+ and the pinned Relate binary. The [source fetcher](../scripts/fetch_sources.py) retrieves and verifies the base releases. The base builder prepares import CSVs. The [starter builder](../scripts/build_starter.py) creates a new database from an explicit set of tables and columns. It never copies the research or demo database. No medicine catalog, prescribing label, SIDER, PrimeKG or FDA report data enters the starter.

```sh
python3 scripts/fetch_sources.py
python3 scripts/build_graph.py
python3 scripts/build_starter.py --fetch
```

Use `python3 scripts/build_starter.py` without `--fetch` when the matching Orphadata XML is already cached. The publisher may replace that XML at its live URL. A changed checksum stops the rebuild. Running and verifying the saved database require no upstream downloads.
