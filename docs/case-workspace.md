# Check a fictional note against the graph

**Use fictional examples only.** MedGraph helps you check what a note and its linked sources say. It cannot establish a diagnosis or assess treatment for a person.

## Try Case notes in the starter

Run `python3 scripts/start.py` from the repository root and open [Case notes](http://127.0.0.1:4178/?view=case). The browser sends the note to the local server on your computer. It reads `starter/medgraph.rl` without a model, API key or research download. Starter Case notes is available only on loopback.

1. Choose **Dark urine and back pain**. The review shows two findings, age 58 and four measurements. Leave both findings marked **Present** and choose **Use reviewed details**. Three source records list both findings.
2. The note says nothing about abdominal pain. Choose **Not sure** to keep all three records. The next question asks about fever.
3. Select **Compare fever in Orphanet**. One source lists fever, one explicitly marks it absent and one has no entry. Expand the rows in [Explorer](http://127.0.0.1:4178/?view=explorer&compare=HP%3A0040319%2CHP%3A0003418&inspect=HP%3A0001945) to inspect the annotation lines.

To compare branches, choose **No** on the fever question and then **Undo**. No keeps the explicit negative and the unrecorded result. Only the first has a `NOT` qualifier. A record with both positive and negative entries for the same finding is excluded from both definite branches.

With Playwright and Chromium installed, run `node scripts/check_starter_notes.mjs` in another terminal to test this flow at desktop and phone widths and check the starter's local access restrictions.

## Review your own fictional example in either edition

- Paste up to 12,000 characters and choose **Review note**. Check the excerpts for each recognized finding. The reader can miss details. Unmentioned findings remain unknown.
- Set each finding to **Present**, **Absent**, **Unclear** or **Leave out**. Keep at least one marked **Present**. You can exclude readings for age, blood pressure, heart rate, respiratory rate, temperature, oxygen saturation and weight. These values stay separate from the findings that filter the graph.
- Choose **Use reviewed details** to start a comparison. **Review details** lets you revise the selection. Applying changes clears earlier follow-up answers.
- **Download case record** saves a JSON file containing the entered text, corrections, replies and returned evidence.

## Research edition only

The remaining features require the [research build](research-build.md) with `data/derived/medicine-demo.rl`. Run `node demo/server.mjs` from the repository root and open [Case notes](http://127.0.0.1:4178/?view=case). The browser sends notes, questions and screenshots to the demo server.

### Optional question selection with OpenRouter

On the local research server, **Optional AI suggestions** appears when several follow-ups are available. Supply a key in the local form for a single request or set `MEDGRAPH_CASE_AI_KEY` before starting the server. **Suggest follow-ups with AI** asks `openai/gpt-oss-20b` via OpenRouter and CoreWeave to choose one of up to four existing graph questions. The provider receives the names and Yes/No status of reviewed findings, candidate names and a broad age band if available. The note, screenshot, exact age and vital readings stay on the local system. This is a paid, opt-in call, limited to 30 requests per server hour. The tunnel disables this feature. The graph question remains available without a model.

### Try the Yellow eyes example

Choose **Yellow eyes** and confirm the reviewed findings to analyze the built-in example.

> 48-year-old with yellow eyes and dark urine. History of hepatitis B.

MedGraph recognizes jaundice and dark urine as findings. It keeps age and the history of hepatitis B as context. In the research snapshot, 240 source records have a positive jaundice annotation and five also list dark urine on that same record. The first follow-up asks about an enlarged liver. The note leaves this open.

| Try | What the record list shows |
| --- | --- |
| **Not sure** | All five records stay in the list. This preserves the uncertainty in the original note. |
| **Yes** | Three records list an enlarged liver. |
| **No** | Two records leave this finding unrecorded. Neither explicitly negates it. |

### Ask a question about the note

In **Ask about this case**, try “Does the note mention dark urine?” The answer quotes the first sentence. A question can also follow the note or go in **Add a question** before analysis.

Questions about a finding use excerpts, corrections and follow-up replies. Topic questions can retrieve published passages and links. Open the original document to check scope and population. A missing answer means the available evidence or the reader's matching rules did not support a response.

### Worked example and pasted questions

The [saved teaching case](http://127.0.0.1:4178/cases/acute-pericarditis-initial-therapy) contains a curated vignette, choices, answer and rationale in [the topic data](../demo/topics.json). Pasting a multiple-choice question into Case notes takes a separate path. The [retrieval code](../demo/case-evidence.mjs) tests option wording against retrieved excerpts. It requires one supported option. The [workspace checks](../scripts/check_workspace.py) reverse the choices and remove the matching option to test the result. This is a limited text-matching exercise.

[Replay cases](http://127.0.0.1:4178/?view=practice) uses three fictional DDXPlus examples. The [interview evaluation](interview-evaluation.md) measures recovery of synthetic labels. It does not measure how well the case reader interprets a note.

### Optional screenshot input on macOS

With Swift and Apple Vision available, compile the helper from the repository root.

```sh
mkdir -p .tools
swiftc -module-cache-path .tools/swift-cache scripts/case_ocr.swift -o .tools/case-ocr
```

Use **Add screenshot** or paste a PNG or JPEG into the note field. The server accepts up to 8 MiB. The [helper](../scripts/case_ocr.swift) reads English text from one image up to 8,192 pixels per side and 24 megapixels in total. Check the extracted text against the screenshot before analyzing it. This feature only transcribes text. Without the helper, paste the text directly.

### Verify with or without a local model

With the research demo running, run this in a second terminal. For a custom web port, append `--port` and its number.

```sh
python3 scripts/check_workspace.py
```

The checks use fictional inputs to exercise both answer branches, negated and uncertain phrases, topic references, medicine lookups and empty results. To disable the local Qwen model, start the web server with `MEDGRAPH_LOCAL_MODEL_PORT=0 node demo/server.mjs`. The separate OpenRouter feature only runs on request.

To also test the optional model, start the web server with its default settings. In another terminal on an Apple Silicon Mac, run the [setup script](../scripts/local_case_model.sh).

```sh
bash scripts/local_case_model.sh
```

The script downloads and verifies [llama.cpp b13132](https://github.com/ggml-org/llama.cpp/releases/tag/b13132) and [Qwen2.5-0.5B-Instruct Q4_0](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF) under `.tools/case-model/`. It starts a CPU model server on loopback port 4181. If you override `MEDGRAPH_LOCAL_MODEL_PORT`, set it to the same port for both servers.

The model can select among retrieved passages, route a question or suggest a finding for confirmation. The application constructs the graph queries. While both servers are running, check the model path from a third terminal.

```sh
python3 scripts/check_workspace.py --require-model
```
