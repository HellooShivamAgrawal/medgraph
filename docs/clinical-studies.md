# Two clinical teaching studies

[Follow-up questions](http://127.0.0.1:4178/?view=benchmark) compares two interviews on the same synthetic case. [Linked records](http://127.0.0.1:4178/?view=benchmark&study=paths&pair=4&origin=clinical&model=gpt-oss-120b&backend=relate) checks a recorded answer against the live graph. The [run archive](http://127.0.0.1:4178/?view=benchmark&study=tools&case=CH29&model=gpt-oss-120b&backend=relate) and [measurements](clinical-metrics.csv) need no API key.

## Clinical evidence review

GPT-OSS 120B answered **Yes** twice after searching with Relate. For CH29 the cited epicanthus and nystagmus entries came from ORPHA:2963 and ORPHA:2095 respectively. No single entry supported both, so the key was **Unknown**. For CH30, epicanthus and strabismus both appeared on ORPHA:2963, lines 260541 and 260544. We selected these examples after scoring. The live check tests whether the source entry is shared. An indexed SQL join can enforce the same rule.

The 100 fictional vignettes include 50 medication, 30 phenotype and 20 dispensing cases. Ninety adapt a claim and its independently prepared source key from the earlier archive study. Ten new medication cases require both claims in a paired source check and accept equivalent evidence sets. The original 1,732-passage corpus and its distractors stay fixed. This evaluates case wording and source scope on a familiar corpus. [Case fixture](../data/curated/clinical-cases.json) · [Scored protocol](../data/curated/clinical-protocol.json) · [Saved report](../demo/clinical-evaluation.json)

| GPT-OSS | Condition | Correct | Verified | Errors |
| --- | --- | ---: | ---: | ---: |
| 20B | No tool | 30 | 0 | 0 |
| 20B | Relate | 72 | 56 | 0 |
| 20B | SQLite | 73 | 59 | 1 |
| 20B | MiniLM cosine | 69 | 56 | 4 |
| 120B | No tool | 37 | 0 | 0 |
| 120B | Relate | 76 | 63 | 0 |
| 120B | SQLite | 76 | 63 | 0 |
| 120B | MiniLM cosine | 79 | 67 | 0 |

Each row covers 100 trials. **Correct** means the answer matched the frozen key. **Verified** also requires a complete accepted evidence set. Every citation must have been retrieved and appear in the key. For cases with no keyed evidence, only an uncited **Unknown** after a search passes. The no-tool arm cannot earn verified credit. The [scorer](../scripts/tool_score.py) checks passage IDs, so another relevant passage can still fail.

For 20B with Relate, **72** answers matched and **56** passed the citation check. Of the 16 that missed it, 13 cited a complete accepted set plus extra retrieved passages outside the key. Three lacked a complete accepted set (CP07, CM47 and CM49). [CH12](http://127.0.0.1:4178/?view=benchmark&study=tools&case=CH12&model=gpt-oss-20b&backend=relate) was a separate answer miss. The model gave an uncited **No** for blistering. The retrieved entries described other findings, leaving the answer **Unknown**.

All 800 trials are recorded, including three JSON decode errors and two HTTP 400 errors. 20B used CoreWeave and 120B used DeepInfra through OpenRouter. Provider-reported completions determine billing and token totals.

Each tool trial allows up to three searches, with up to four passages per search. Relate traverses term → entity → record → passage. SQLite joins equivalent indexed tables. Both use the same name resolver and lexical ranking. MiniLM ranks vector cosine similarity. The model generates search arguments independently in each arm. Relate and SQLite had identical 120B classification and verification counts in this run. These results compare complete workflows with generated queries and network time. Engine comparisons need a controlled retrieval workload with fixed inputs. Both studies use temperature zero, low reasoning effort and a 420-token completion limit. [Earlier archive study and shared method](tool-study.md)

## Held-out diagnosis replay

The cases come from a distinct DDXPlus test cohort. Both their complete evidence pattern and their 203-field binary model projection were absent from 1,025,602 training rows. The 100 notes are unique and represent 40 diagnoses. All 49 labels remain available to the models. A frozen selector chooses four questions without using replies to select the next question. The adaptive selector uses each revealed reply. A fourth condition adds the graph-derived shortlist after the adaptive interview. Each model condition uses one completion. Both models ran through OpenRouter on CoreWeave. [Diagnostic protocol](../data/curated/diagnostic-protocol.json) · [Saved report](../demo/diagnostic-evaluation.json)

| System | Input | Top 1 | Top 3 | Errors |
| --- | --- | ---: | ---: | ---: |
| GPT-OSS 20B | Note | 27 | 41 | 0 |
| GPT-OSS 20B | Four fixed replies | 38 | 54 | 3 |
| GPT-OSS 20B | Four adaptive replies | 42 | 57 | 2 |
| GPT-OSS 20B | Adaptive + shortlist | 32 | 57 | 28 |
| GPT-OSS 120B | Note | 30 | 45 | 0 |
| GPT-OSS 120B | Four fixed replies | 34 | 55 | 0 |
| GPT-OSS 120B | Four adaptive replies | 38 | 57 | 0 |
| GPT-OSS 120B | Adaptive + shortlist | 57 | 76 | 0 |
| Graph ranker | Note | 39 | 59 | 0 |
| Graph ranker | Four fixed replies | 58 | 82 | 0 |
| Graph ranker | Four adaptive replies | 67 | 82 | 0 |

Each row has 100 cases. Top 1 and top 3 measure ranks of the recorded synthetic label. Model errors count as misses. Across 800 model trials, 31 rankings were invalid and two responses failed JSON decoding. Twenty-eight failures occurred in the 20B shortlist condition. The graph uses coded findings and the models also see age and recorded sex. Graph rows are deterministic replays with no model charges. This study measures closed-list label recovery in a stratified teaching cohort. The simulated interview treats an omitted binary code as No when asked. Unmentioned findings in the opening note stay unknown. [DDXPlus interview assumptions](interview-evaluation.md)

## Spend and replay

| Run | Trials | Errors | Provider-reported USD |
| --- | ---: | ---: | ---: |
| Clinical pilot v1 | 24 | 10 rate-limit errors | 0.000801345 |
| Clinical pilot v2 | 24 | 9 missing required tool calls | 0.000720140 |
| Clinical v3 | 800 | 5 | 0.038802876 |
| Diagnosis v1 | 800 | 33 | 0.026053680 |
| **Additional total** | **1,648** | **57** | **0.066378041** |

Pilot scores are excluded from the tables above. Including the earlier archive study and its pilots, the local journals record **$0.101343015** in total provider charges and no reserved network charges. That leaves **$0.898656985** under the $1 cumulative guard at this snapshot. Measurements in the CSV are per condition. Wall times include model requests and retrieval where applicable. Medians and nearest-rank P95 use the recorded trials. Timing excludes queueing before a trial, index construction, and UI rendering.

The starter archive includes both saved runs, protocols, case keys and selected excerpts. Catalog and non-Orphanet phenotype text in the clinical evidence report follows the original teaching archive's redaction rule. The diagnostic report preserves synthetic notes, recorded replies and scores. The commands below audit results and prompt hashes without model requests. The Python virtual environment for the second command uses the existing tool-study dependencies. [Dependency setup](tool-study.md#reproduce-without-paying-for-inference)

```sh
python3 -B scripts/check_tool_report.py --path demo/clinical-evaluation.json
.venv/bin/python -B scripts/diagnostic_study.py --audit
```

With the pinned research files, the following commands regenerate the case inputs and deterministic interview replay locally. The first command compares the clinical fixture with its checked-in copy.

```sh
python3 -B scripts/clinical_cases.py --check --out data/curated/clinical-cases.json
python3 -B scripts/diagnostic_cases.py
node scripts/diagnostic_interview.mjs
```
