# Do both findings appear on the same source record?

Pooling positive findings across Orphanet records linked to the same MONDO disease produced **5,160 split-only disease–finding pairs out of 2,288,412 pooled pairs**. No individual Orphanet record carried both findings for those pairs. The audit verified 115,515 source paths against the pinned releases. [Saved results](../demo/path-evaluation.json)

| Audit result | Count |
| --- | ---: |
| Diseases with multiple eligible Orphanet records | 8 / 4,311 |
| Pooled pairs within those 8 diseases | 16,294 |
| Split-only pairs across the full audit | 5,160 / 2,288,412 |
| Pooled pairs supported by a shared record | 2,283,252 / 2,288,412 |
| MONDO–Orphanet links whose normalized names matched | 2,916 / 4,319 |
| Identical source assertions collapsed during import | 31 |

## Why check the original entries?

The pinned [MONDO release](https://github.com/monarch-initiative/mondo/releases/tag/v2026-12-01) marks two Orphanet IDs as exact matches to MONDO:0010535 in `mondo.obo` lines 359079–359080. Their descriptions differ. [Bazex syndrome, 166113](https://www.orpha.net/en/disease/detail/166113) has an adult onset. [Bazex-Dupré-Christol syndrome, 113](https://www.orpha.net/en/disease/detail/113) is inherited and starts early in life. The shared code warrants review. It cannot establish clinical equivalence or identify which mapping needs correction.

In the [HPOA archive](https://github.com/obophenotype/human-phenotype-ontology/releases/download/v2026-09-01/phenotype.hpoa), swelling (edema) occurs on 166113 at line 218273 and tiny white skin bumps (milia) on 113 at line 204857. Neither entry lists both. Switch to anemia at line 218268 and both signs trace to 166113. These annotations describe disease entries and provide no evidence of co-occurrence in a particular person.

Each entry has 15 distinct positive findings. None overlap. The separate lists support 105 pairs each. Merging the lists would produce 435 pairs, including **225 additional pairs** that neither entry lists together. The [interactive study](http://127.0.0.1:4178/?view=benchmark&study=paths) runs both queries against the active graph and exposes the exact IDs and lines. Pair counts come from the offline audit below. The study includes all eight affected MONDO codes, with one split example and one same-entry example per code.

## Scope and reproduction

The audit follows MONDO's exact cross-references to Orphanet disease records and their aspect-P HPOA annotations. It counts each disease and unordered pair of distinct positive findings once per rule. Blank qualifiers count as positive. The archive also has 723 eligible Orphanet record–finding combinations with a `NOT` annotation and no positive annotation. The name count tests case-folded, space-normalized title equality on the existing cross-references. These results describe the pinned archive and its links. [Cypher audit](../queries/evidence-paths.cypher) · [Source releases](../starter/SOURCES.md)

With the Relate CLI and pinned MONDO, HPO and HPOA files from the research build guide, run the offline comparison from the repository root. The script checks the starter bundle and input checksums, then compares the full graph path set with an independent join over the raw records. [Research build guide](research-build.md)

```sh
python3 -B scripts/evaluate_paths.py --check
```

Run the live API check in another terminal with either the starter or the research edition serving locally. It compares the report download, verifies all 16 recorded examples against live query rows and checks that the API reports finite nonnegative elapsed times and rejects invalid indices. The recorded path study measures evidence coverage and agreement. The displayed query timings come from the active server.

```sh
node --test scripts/check_paths.mjs
```

The separate local-model study measures whether Qwen can classify archive statements from retrieved records. [Grounding evaluation](grounding-evaluation.md)
