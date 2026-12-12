# What changed when the models could search?

**800 of 800 trials completed.** The two models answered 37 and 33 of the 100 archive questions correctly without a tool. With retrieval they answered 73 to 79 correctly. Vector retrieval had the highest count of verified answers for each model. Relate and SQLite returned identical ordered results for all 278 distinct search inputs on replay.

This page documents the original archive run. See the [new case studies](clinical-studies.md) for the current benchmark.

[Try the archived comparison](http://127.0.0.1:4178/?view=benchmark&study=tools&case=M03) · [All metrics and reviewer groups](tool-metrics.csv) · [Recorded traces](../demo/tool-evaluation.json) · [Frozen protocol](../data/curated/tool-protocol.json)

## Answers and evidence

Each row covers the same 100 questions. Accuracy is exact classification. Verification requires both a correct answer and a complete cited set with no extraneous citations. On 16 unknowns with no supporting passage, it requires a search and an uncited abstention. A no-tool trial cannot pass verification. Of the 25 expected unknowns, nine have evidence for uncertainty.

| GPT-OSS | Retrieval | Correct | Verified | Valid citations / cited | Sufficient sets cited / 84 | Correct abstentions / 25 | Unsupported |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 20B | Relate | 74 | 60 | 127 / 175 | 77 | 10 | 27 |
| 20B | SQLite | 73 | 58 | 123 / 171 | 75 | 9 | 27 |
| 20B | MiniLM | 76 | 65 | 121 / 156 | 76 | 10 | 24 |
| 20B | No tool | 37 | — | — | — | 14 | 48 |
| 120B | Relate | 79 | 67 | 125 / 154 | 77 | 13 | 22 |
| 120B | SQLite | 79 | 67 | 125 / 153 | 77 | 13 | 22 |
| 120B | MiniLM | 78 | 68 | 116 / 143 | 76 | 12 | 20 |
| 120B | No tool | 33 | — | — | — | 19 | 24 |

A citation counts if its ID was retrieved and is in an accepted evidence set for that question. Coverage means the cited IDs include an entire sufficient set, regardless of the final classification. Unsupported counts a non-unknown response with a wrong classification or incomplete supporting evidence. Every citation ID was actually returned. Many returned passages were irrelevant. The tests cannot establish clinical safety, citation quality outside the hand-authored sets or an engine advantage.

## Cost and latency

The scored run used 849,340 input and 89,560 completion tokens across 1,470 model turns. It incurred $0.033562886 in provider-reported charges, plus $0.001402088 across pilots. There were no missing runs or failed trials. Token counts include tool schemas, history and returned passages as billed. In ten responses the reported reasoning subcount exceeded the completion count. The totals here use the provider's billable completion field without adding the reasoning field.

| GPT-OSS | Retrieval | Input | Output | Calls | Turns | Statements | Median / P95 seconds | USD | USD / verified |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 20B | Relate | 132,792 | 12,101 | 111 | 211 | 111 | 2.24 / 4.98 | 0.004385 | 0.0000731 |
| 20B | SQLite | 134,152 | 11,720 | 112 | 212 | 112 | 2.22 / 4.99 | 0.004352 | 0.0000750 |
| 20B | MiniLM | 134,361 | 12,030 | 112 | 212 | 0 | 2.33 / 5.32 | 0.004571 | 0.0000703 |
| 20B | No tool | 22,548 | 8,235 | 0 | 100 | 0 | 1.27 / 3.82 | 0.001549 | — |
| 120B | Relate | 133,583 | 13,236 | 111 | 211 | 111 | 6.31 / 10.74 | 0.005596 | 0.0000835 |
| 120B | SQLite | 135,872 | 13,211 | 113 | 213 | 113 | 6.40 / 11.32 | 0.005812 | 0.0000867 |
| 120B | MiniLM | 133,484 | 12,835 | 111 | 211 | 0 | 5.77 / 10.89 | 0.005819 | 0.0000856 |
| 120B | No tool | 22,548 | 6,192 | 0 | 100 | 0 | 3.10 / 5.73 | 0.001479 | — |

A call is a model-issued function call. A statement is a SQL or Cypher query. A vector lookup performs an embedding and cosine search in process. Wall time includes tool work, requests and inference from the start of that trial, excluding queued jobs, index construction and warmup. We used 16 workers, local read-only Relate HTTP and in-process SQLite. Network and model time dominate. The CSV includes retrieval time per trial, which sums over searches and includes ranking. P95 uses the nearest rank.

## What a reviewer can test

- **Product identity.** [M03](http://127.0.0.1:4178/?view=benchmark&study=tools&case=M03&model=gpt-oss-120b#mt-inspect) asks whether the [Amneal](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=9f1c8971-c6dc-4708-848b-5cee50b6c32a) and [BluePoint](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=486d4a4b-0de5-431a-bef7-dae6b0e4fa20) products have identical food instructions. Both structured arms supplied both passages. The smaller model called the difference a conflict and the larger model correctly answered no. On the research edition, replay both exact character spans in the full graph. Changing the displayed product changes its source. The live read is a separate check after scoring.
- **Record identity.** [H25](http://127.0.0.1:4178/?view=benchmark&study=tools&case=H25#mt-inspect) and [H26](http://127.0.0.1:4178/?view=benchmark&study=tools&case=H26#mt-inspect) ask whether two findings share an Orphanet record. Run the live check and change the pair. The post-run diagnostic used resolved identifiers and compared both original record IDs and HPOA lines for H25–H36. The Cypher and independent SQLite checks agreed with all 12 pairs, six shared and six split. This diagnostic measures an explicit join after resolution. It does not score free-text interpretation.
- **A limitation of the key.** The frozen rules require unknown for a split pair. A reader answering the narrower existence question can reasonably say no. Across 96 model responses on the twelve pairs, 45 matched the frozen key, 61 matched a yes/no existence rule and 73 would match if either no or unknown were accepted for split pairs. Seven of the 36 tool-enabled split trials answered yes. The original scores remain unchanged. No shared row is different from an explicit negative annotation.
- **Patient wording.** The 120B structured arms scored 20/20 on pack questions but verified 15/20. The vector arm scored 18/20 and verified 16/20. Look at the cited ingredients and pack record before trusting a correct label. The three reviewer perspectives are simulated, with no clinical or patient validation.

## Protocol

The study has 40 medicine questions, 40 finding questions and 20 pack questions. The distribution is 38 yes, 31 no, 25 unknown and six conflict. Twenty-six questions require multiple references. The fixture builders use original [openFDA extracts](../scripts/tool_medicines.py), [HPOA and MONDO files](../scripts/tool_phenotypes.py) and [PMBI catalog](../scripts/tool_packs.py). They build evidence keys independently of retrieval. All 1,732 passages comprise 243 excerpts from 14 products, 1,190 phenotype annotations including distractors and 299 catalog records. This is a deliberately limited study projection of the research material. The model sees natural language without resolved IDs. Search results include passage IDs, subject, record, section and text, without answer keys.

The models were `openai/gpt-oss-20b` and `openai/gpt-oss-120b` through OpenRouter using DeepInfra, temperature zero, low reasoning effort and 420 completion tokens per request. One required search, up to two optional follow-ups, one call per turn and a final JSON answer. Four passages per search. Each trial starts independently with its own model calls. The no-tool control uses the same question and status definitions with instructions to rely on prior knowledge and leave citations empty. The runner shuffles backend/model order for each question using seed 124. Models may still emit different terms across identical prompts.

We froze questions and keys before a 24-trial pilot on M03, H01 and P01. Two pilot responses tried a fourth search. We added a last-turn instruction, clarified the treatment of distinct products and normalized simple plurals in the structured ranker. [Pilot protocol](../data/curated/tool-freeze.json) and [scored protocol](../data/curated/tool-protocol.json) preserve the same corpus and question hashes. Pilot calls are excluded from every score. The three pilot questions are included in the full study, so the 100 questions are not a blind test set.

Relate traverses indexed term → entity → source record → passage in a dedicated single-file study graph. Integrated SQLite uses indexed joins over the equivalent rows. Both share a name resolver and lexical ranker. The vector arm uses quantized all-MiniLM-L6-v2, attention-mask mean pooling, L2 normalization and exact cosine retrieval over 384-dimensional embeddings. It embeds the generated subject and terms. The corpus contains no model answers or expected classes.

Replaying the 670 function calls through both structured implementations found 278 unique argument pairs, identical ordered results on all 278 and exact reproduction of all 447 recorded structured searches. A separate vector replay reproduced all 223 saved MiniLM searches. The live research graph also matched the 164 displayed medicine excerpts across 99 label sections at their original character offsets. Of 200 paired structured trials, 53 used different argument sequences. Eight final classifications differed, including two where both arguments and results matched. A one-question lead cannot be attributed to the database.

## Reproduce without paying for inference

The saved report can be audited and the CSV regenerated without an API key. The teaching archive includes the full scorecard, search traces, source pointers and selected excerpts. It omits the full study indexes, catalog and non-Orphanet annotation text. Its audit checks the saved references and scores. A full source audit requires the matching [research inputs](research-build.md).

```sh
python3 -B scripts/check_tool_report.py
python3 -B scripts/export_tool_metrics.py
```

To reconstruct all three indexes using the pinned local inputs and Relate 1.6.0, use a Python 3.9 virtual environment with NumPy 2.0.2. The encoder files are verified against SHA-256 in the protocol. A new download at an updated URL may fail those checks.

```sh
.venv/bin/python -m pip install httpx==0.28.1 onnxruntime==1.19.2 tokenizers==0.20.3
mkdir -p data/derived/tool-study
curl -fsSL https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main/onnx/model_quantized.onnx -o data/derived/tool-study/encoder.onnx
curl -fsSL https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main/tokenizer.json -o data/derived/tool-study/tokenizer.json
.venv/bin/python scripts/tool_medicines.py
.venv/bin/python scripts/tool_phenotypes.py
.venv/bin/python scripts/tool_packs.py
.venv/bin/python scripts/tool_study.py --check
.venv/bin/python scripts/replay_tool_paths.py --question M03
.venv/bin/python scripts/replay_tool_paths.py
python3 -B scripts/check_shared_record.py
```

The last command uses a running demo on port 4178. The [independent replay](../scripts/replay_tool_paths.py) uses the local run journal or the saved report when the journal is absent.

## Optional paid replay

Use `.venv/bin/python scripts/tool_study.py --run --workers 16 --name replication` to call the models. It prompts in the terminal for an OpenRouter key if `OPENROUTER_API_KEY` is unset. The read-only app has no access to the benchmark client. The CLI checks provider prices, caps requests and applies a $1 cumulative guard over study journals. An interrupted run resumes under the same name. Use `.venv/bin/python scripts/tool_study.py --name replication` for its counts. The recorded estimates depend on provider availability, prices, caching, time and the prompt. Never put personal information in the fixtures.
