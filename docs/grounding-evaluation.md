# Can a local model audit an HPOA claim with graph evidence?

On 32 archive questions, Qwen 2.5 0.5B Instruct answered 7 correctly from the question alone and 8 correctly after receiving rows retrieved from Relate. With rows supplied, it answered **unrecorded** on all 32 questions. Only one of its eight correct answers also had valid citation behavior. A deterministic check of the same rows answered all 32 and returned the supporting records when they existed.

| System | Correct | Correct with valid evidence behavior | Median | P95 |
| --- | ---: | ---: | ---: | ---: |
| Qwen, question only | 7/32 | — | 143.5 ms | 161.0 ms |
| Relate rows, deterministic decision | 32/32 | 32/32 | 6.4 ms | 8.3 ms |
| Relate rows and Qwen | 8/32 | 1/32 | 261.4 ms | 335.2 ms |

Providing the rows corrected two answers and broke one. Six questions were right in both runs and 23 were wrong in both. Always answering any one status scores 8/32 on this balanced set. The grounded run reached that baseline. The [saved report](../demo/grounding-evaluation.json) preserves every prompt, row, model reply, citation and measurement.

## What a person can verify

For **Legius syndrome and neurofibroma**, the archive contains a positive OMIM annotation at HPOA line 82062 and an explicit `NOT` Orphanet annotation at line 221375. The result is **conflicting**. The panel also includes a real neurofibroma row for NF2-related schwannomatosis. That row belongs to a different disease and cannot support the Legius answer.

In the same panel, an Orphanet row explicitly negates the more specific finding **optic nerve glioma** for Legius syndrome. The exact HPO term **glioma** has no Legius row in the searched scope, while a row exists for the comparison disease. The audit treats each disease and term as a separate pair. Its statuses describe the archived statements. [Pinned HPOA file](https://github.com/obophenotype/human-phenotype-ontology/releases/download/v2026-09-01/phenotype.hpoa)

The graph can supply the archive decision and its source details directly. A local model could still help translate a person's wording into a candidate search or phrase a result for the reader. This run leaves those uses unscored. The deterministic decision and source details are available for the interface independently of model phrasing.

## Fixture and controls

The workload models an evidence review where someone has already resolved the disease and finding and wants to check what the archive says. Eight hand-selected disease groups each contain four exact-match questions, one per status.

| Expected status | Raw records for the exact pair | Qwen, question only | Relate and Qwen |
| --- | --- | ---: | ---: |
| Recorded | Blank qualifier only | 0/8 | 0/8 |
| Explicit NOT | `NOT` qualifier only | 0/8 | 0/8 |
| Conflicting | Both qualifiers | 1/8 | 0/8 |
| Unrecorded | Neither qualifier in the searched scope | 6/8 | 8/8 |

A read-only parameterized Cypher query follows MONDO exact matches to source disease records and their HPOA finding annotations, resolving each finding's visible name in HPO. The query collects every matching aspect-P row within a panel of two diseases and four findings. All four grounded requests in a group use the same panel in the same seeded order. For the model, the runner collapses duplicates with the same disease, finding and polarity to a single representative row. It preserves both sides when the exact pair has conflicting qualifiers. Every unrecorded question has a row for the same finding under its comparison disease. Other findings from the requested disease also appear in that panel.

The runner derives the expected answers and raw line references directly from the pinned upstream releases, then checks the full retrieval results against those files before saving the run. Expected answers are used only for grading. The deterministic lane computes the status by selecting exact pairs and inspecting their qualifiers. A relational implementation with equivalent mappings and joins could supply the same rows. The 100-question lookup study provides the separate engine comparison. [MONDO release file](https://github.com/monarch-initiative/mondo/releases/download/v2026-12-01/mondo.obo) · [HPO release file](https://github.com/obophenotype/human-phenotype-ontology/releases/download/v2026-09-01/hp.obo) · [Lookup benchmark](lookup-benchmark.md)

Both model runs use the same 0.5B Q4_0 weights, instructions, question, temperature, seed and output grammar. The grounded user message adds only the numbered rows with disease, finding and qualifier. A supported answer requires an exact-match row of the right polarity for recorded and explicit NOT, one row of each polarity for conflicting, or no row citation for unrecorded. Row numbers map back to archived source IDs, line numbers and references in the saved report. The closed-book lane has no citations to verify.

## Timing and scope

The runner warms both services, then times each case once and alternates which model condition runs first. Model time uses the local HTTP request, response decoding and result processing, with prompt caching disabled. Deterministic time covers local Relate HTTP retrieval and exact-pair evaluation. Grounded time adds those retrieval and model steps. P95 uses nearest rank across 32 cases. The timings exclude startup, raw-source validation and browser rendering.

The panel deliberately balances the four archive statuses and uses real rows from other diseases and findings. The run covers one prompt and quantized model on one machine. Scoring covers exact, source-scoped evidence lookups after entity resolution.

## Reproduce and audit

From the repository root, verify the saved report without starting either service. Add `--raw` to check the pinned source files, exact keys and representative rows.

```sh
python3 -B scripts/evaluate_grounding.py --check demo/grounding-evaluation.json
python3 -B scripts/evaluate_grounding.py --check demo/grounding-evaluation.json --raw
```

For a fresh run, use the [full research bundle and pinned source downloads](research-build.md). Start the pinned Qwen model in a separate terminal with `bash scripts/local_case_model.sh`. The benchmark opens its own temporary read-only Relate server. All benchmark requests are sent over loopback.

```sh
python3 -B scripts/evaluate_grounding.py --out data/derived/grounding-run.json
python3 -B scripts/evaluate_grounding.py --check data/derived/grounding-run.json --raw
```
