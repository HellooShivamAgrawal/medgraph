# MedGraph demo

[Watch on YouTube](https://youtu.be/D_AZ7-Ul9Wo) · [Try the interview](https://medgraph-relate.netlify.app/?view=interview) · [Run locally](RUN.md)

The teaching edition includes the interview and case notes. Medicine labels, safety reports and Indian catalogs require the [research build](research-build.md).

## Try the interview

In **Interview**, answer **Yes** to cough and **Yes** to significant trouble breathing. Pneumonia moves from fifth to first and the next question asks about wheezing. Choose **Change last answer to No**. Upper respiratory infection now leads, and the next question asks about a sore throat. Relate retrieves links between symptoms and the fictional conditions. MedGraph ranks the available questions by expected information gain. This is a practice game based on synthetic DDXPlus cases. Its scores cannot establish an individual’s diagnosis.

## Case notes

In **Case notes**, enter “I have yellow skin.” Check that the original words appear beside the suggested finding **Jaundice**. Select **Use reviewed details** and then **Explore jaundice**. Review the graph suggestions before drawing any conclusions.

## Check an AI answer

[Open the citation check](https://medgraph-relate.netlify.app/?view=benchmark&study=paths&pair=4&origin=clinical). The saved answer says yes, but the cited findings come from separate Orphanet records. Choose **Eyes that don’t line up**. Now both citations lead to a single entry. Relate checks the paths live. [How the audit works](path-evaluation.md)

## Compare pack prices

The [Jan Aushadhi catalog](https://janaushadhi.gov.in/product-portfolio/product-view-list) downloaded on 10 December 2026 lists two packs of ten tablets containing L-ornithine L-aspartate 150 mg and pancreatin 100 mg.

| PMBI drug code | Listed pack MRP |
| --- | ---: |
| 2040 | ₹30.94 |
| 1738 | ₹18.75 |

The difference was **₹12.19 per pack**. These are catalog prices from that snapshot. A matching description does not establish interchangeability, availability or today’s selling price.

Run the [comparison query](../queries/compare-pack-prices.cypher) against the [research graph](research-build.md) to verify both listings.

```sh
.tools/relate query -d data/derived/medicine-demo.rl --read-only --mode table < queries/compare-pack-prices.cypher
```

## Follow the evidence in the research edition

1. In **Explore**, open **Conditions in publications**. The [ICMR workflow](https://www.icmr.gov.in/icmrobject/uploads/STWs/1726567564_jaundice.pdf#page=1) links jaundice to conditions including viral hepatitis. These are examples from a publication.
2. Open **FDA reports**. Select **Acetaminophen** and follow **See reported terms**. In the [FDA AEMS quarterly extract](https://fis.fda.gov/content/Exports/faers_ascii_2026q3.zip) for July–September 2026, 15 reports mention jaundice and list acetaminophen as a primary suspect. [FDA explains why report counts cannot establish cause or incidence](https://www.fda.gov/drugs/fdas-adverse-event-reporting-system-faers/fda-adverse-event-reporting-system-faers-public-dashboard).
3. Check whether the name on a paracetamol packet matches the US ingredient. Choose **Indian packs**. Of 45 listings, 37 include another ingredient. Select **Single ingredient** and search for **500 mg**. The [Jan Aushadhi catalog](https://janaushadhi.gov.in/product-portfolio/product-view-list) downloaded December 10, 2026 lists code 23 at ₹6.56 MRP for ten tablets. This identifies a pack and its price. It makes no recommendation for treating jaundice. Local stock and actual sale prices can vary.
4. In **Medicines**, search for **Isotretinoin**. Use **Compare food instructions**. The [Amneal label](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=9f1c8971-c6dc-4708-848b-5cee50b6c32a) in version 12 says “with or without meals.” The [Zenatane label](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=486d4a4b-0de5-431a-bef7-dae6b0e4fa20) in version 4 says “with food.” Each instruction belongs to its own product.
5. Select **Amneal**, open **FDA reports** and search for **Dry skin**. The quarterly extract contains 36 reports naming isotretinoin as a primary suspect and mentioning dry skin. Follow **Same wording** to the label, then choose **Verify section in Relate** to inspect the stored product, version and section. This ingredient-level count cannot establish which brand a person used.

## Why Relate?

[Audit with source links](wikidata-audit.md)

In the research graph, one [Cypher query](../queries/medicine-name-audit.cypher) follows the identifiers behind 1,405 name matches. It returns 1,160 pairs reaching one Wikidata item, 36 reaching different items and 209 with missing or ambiguous links. For amifostine, one entry specifies the trihydrate. We flag the match for review. Different identifiers alone do not establish an error in either database.

Replay the two paths from the bundled snapshot with `python3 scripts/replay_identity.py` after setup. To check all counts with the research graph, run `.tools/relate query --database data/derived/medicine-demo.rl --read-only --mode table < queries/medicine-name-audit.cypher`.

## Check the paths

The [research build guide](research-build.md) explains how to assemble the larger database. With the matching research file installed, run these two checks from the repository root.

```sh
.tools/relate query --database data/derived/medicine-demo.rl --read-only --mode table < queries/jaundice-pack.cypher
.tools/relate query --database data/derived/medicine-demo.rl --read-only --mode table < queries/reaction-label.cypher
```

The [first query](../queries/jaundice-pack.cypher) matches the finding to the FDA term by name, follows the ingredient link to RxNorm and checks the catalog spelling. PMBI code 1664 contains both names, paracetamol and acetaminophen. Code 23 is the separate single-ingredient pack. The [second query](../queries/reaction-label.cypher) traces a matching term to character offset 4108 of the stored Amneal adverse reactions section. Checking the wording does not validate a clinical recommendation.

## Try the same principle with the bundled graph

Run `python3 scripts/start.py`, open [Case notes](http://127.0.0.1:4178/?view=case) and choose **Dark urine and back pain**. Select **Use reviewed details**, **Not sure** for abdominal pain and **Compare fever in Orphanet**. Three source records share the first two findings. One lists fever, one explicitly marks it absent and one has no fever entry. Check the original lines or run the [standalone Cypher query](../queries/negative-evidence.cypher).

## Sources and production

The [Government of India](https://www.pib.gov.in/PressReleasePage.aspx?PRID=2290395&lang=1&reg=3) identifies PMBI as the implementing agency for Pradhan Mantri Bhartiya Janaushadhi Pariyojana (PMBJP). The pack’s dollar comparison uses [Federal Reserve exchange rates](https://www.federalreserve.gov/releases/h10/hist/dat00_in.htm) from December 2026.

MedGraph uses HPO, Mondo, Orphanet © 2026 INSERM, DDXPlus, ICMR, FDA AEMS, openFDA, RxNorm, PrimeKG, Wikidata and Indian catalogs. [Teaching sources and terms](../starter/SOURCES.md) · [Research data notes](research-build.md)

Cody is the Codex assistant narrating the walkthrough. Codex and collaborating agents helped build the app, script the film and check the examples. Playwright captured the running app. The edit adds a pointer, captions and transitions. [Kyutai Pocket TTS](https://github.com/kyutai-labs/pocket-tts) generated the synthetic voice with the Fantine preset. FFmpeg encoded the film. No speech model is needed to use MedGraph.

## Embedded player

From the repository root, run `python3 -m http.server 8080 --bind 127.0.0.1 --directory docs/demo` and [open the player](http://127.0.0.1:8080/). Video playback requires an internet connection.
