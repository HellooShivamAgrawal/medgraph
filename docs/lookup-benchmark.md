# Can the same evidence be recovered from separate databases?

On 100 multiple-choice lookups, Relate and SQLite each returned the keyed answer 100 times. The complete sets of distinct answer values agreed on every question, including values outside the four choices. Relate used 100 Cypher statements. The separate SQLite files needed 184 statements and Python to carry values across sources. SQLite had the lower median query time on this machine.

Qwen 2.5 0.5B Instruct Q4_0, running locally without access to either database, chose 50 correct answers. This comparison measures **structured retrieval and closed-book recall**. The database paths received resolved inputs and hand-written queries. The model received the question and four options. A perfect database score says nothing about whether the app can parse a new question or make a clinical decision.

| System | Correct | Median | 95th percentile |
| --- | ---: | ---: | ---: |
| Relate 1.6.0 | 100/100 | 0.092 ms | 4.559 ms |
| SQLite 3.51.0 | 100/100 | 0.016 ms | 0.133 ms |
| Qwen 2.5 0.5B | 50/100 | 66.797 ms | 85.504 ms |

The timing boundaries differ. Relate measures statement execution, SQLite includes Python joins, and Qwen includes local HTTP transport. See [measurement details](#why-the-implementations-differ).

## What was measured

This run used the full `medicine-demo.rl` research bundle with 207,324 nodes and 1,264,964 relationships. The graph includes Wikidata identifiers. The fixed questions do not test those identifiers. The smaller `starter/medgraph.rl` omits several sources needed for this benchmark.

The [100 questions and their keys](../scripts/benchmark_cases.py) cover 25 query families with four different subjects apiece. The [saved run](../demo/benchmark.json) includes every prompt, input, choice, answer, miss, query template and timing. The fixture was selected by hand for coverage. It is neither a random sample of real requests nor an independent clinical validation set.

- **48 questions use one source.** Examples include the parent of anosmia in HPO, the archived ATC code for furosemide and the PMBI catalog price of a tubular anklet.
- **52 questions cross sources.** For example, a named Sun India pack links through an RxNorm ingredient and a PrimeKG drug to a MONDO disease. These questions test recorded links. A matching name alone cannot establish a use for a product.
- **36 questions traverse at least two relationships.** This overlaps with cross-source questions. Two positive findings must belong to the same HPOA source disease. Explicit negative annotations are tested separately from absence of a record.
- The cases include synthetic DDXPlus counts, FDA co-report rankings, catalog snapshots, historical label mentions and published document headings. Their meaning is limited to each particular source and release.

The expected options were transcribed from the downloaded sources or normalized import tables before running the engines. They are independent of both engines' result sets, although both imports can share a normalization error. The other three keys in each family serve as distractors. The runner shuffles question order and choices with seed `20261210`, balancing correct positions at 25 each. A database answer is correct only if the returned set contains exactly one option and it matches the key. Returning no options or several is a miss. Neither database sees the options while executing a query.

## Why the implementations differ

[Relate](../scripts/benchmark_lookup.py) opens the demo bundle in one read-only CLI session. Each question is one statement. The runner binds fixture inputs into the batch script and checks every result after execution. For the FDA ranking question, the distinct answer is the top term, with counts used for sorting.

[SQLite](../scripts/benchmark_sqlite.py) rebuilds 15 independent indexed files in a temporary directory. Each contains the source columns needed for the tested operations across the relevant records, without filtering to the test inputs. Files remain open. SQL handles joins within each source. Across files, Python passes distinct keys as bound parameters to the next query. No database is attached to another. This design intentionally tests separate stores. A unified schema could change the statement count or timing. The brand questions use single-ingredient catalog descriptions that match exactly after case normalization. They do not test ambiguous or combination packs.

For both databases the runner discards a warm-up pass, uses five shuffled passes and records each question's median. It checks that the distinct values are stable on all passes. Relate supplies its internal per-statement elapsed time. SQLite uses the client clock and includes fetching, deduplication and Python joins. Qwen uses elapsed loopback HTTP time for the first order after a warm-up prompt. Reported p95 is the nearest rank across the 100 question times. Startup, import, indexing and final scoring are excluded. These measurements use different interfaces, cache behavior and data projections. They do not establish which engine is generally faster or predict page load time.

## How much did option order matter?

The model receives one question at a time. The pinned llama.cpp runtime runs on four CPU threads at temperature zero with a single-token A–D grammar. The first seeded order is always the primary score. Three extra passes rotate the options so each answer occurs once in every position. Those extra calls are excluded from primary timings.

| Choice order | Correct out of 100 |
| --- | ---: |
| Original | 50 |
| Shift left by one | 48 |
| Shift left by two | 46 |
| Shift left by three | 51 |

Only **18** questions were answered correctly in all four orders. The model picked D on 247 of 400 calls. This is one small quantized model with one prompt, and some questions concern precise release-specific counts. Its score cannot predict the performance of a different model or a model with source access.

## Reproduce or audit

Run the saved-result checks from the repository root. They require Python and the project scripts, without the source downloads or running services.

```sh
python3 scripts/check_benchmark.py
```

With the pinned source downloads available, run `python3 scripts/check_benchmark.py --raw` to recheck 20 answer keys directly. This rescans the entire DDXPlus training CSV and resolves positive, negative, inheritance and paired findings from the raw HPO, HPOA and MONDO releases without using either database or the normalized tables.

For a fresh run, follow the [local build steps](research-build.md) for the research and SIDER-enabled demo bundles. Install the pinned model and runtime on Apple Silicon with `bash scripts/local_case_model.sh` if they are absent. That setup command starts a server after verifying the files. Stop it with Ctrl-C once ready. The benchmark starts and stops its own instance on a temporary loopback port.

```sh
python3 scripts/benchmark_lookup.py --out data/derived/lookup-run.json
python3 scripts/check_benchmark.py data/derived/lookup-run.json
```

The default output is `demo/benchmark.json`. Use `--bundle` to select a matching graph snapshot and `--rounds` to change the number of timed database passes. Check `environment.bundleSha256`, `fixtureSha256`, `modelSha256` and `inputsSha256` in the run before comparing results. A newer bundle may differ from the one recorded. The benchmark uses only local files and fixed questions. The app’s notes and case history are never read.
