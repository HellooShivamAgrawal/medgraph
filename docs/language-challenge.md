# Frozen language challenge

**Update after the first run** — The parser now recognizes more ways of asking about available packs, strengths, brands and prices. The unchanged challenge passed 30/30 on replay. That result includes a known correction. The first-run results below are the measure of first exposure.

**29/30 passed** on the full edition at 2026-12-11T20:34:21.440Z. Counts by test type were exact 8/8, candidate 2/2, record 5/6, path 9/9, no match 2/2, abstain 3/3.

All 12 searches passed. Of 18 questions, 17 passed. The first run missed “What packs are listed for pregabalin?” by returning an insufficient-evidence case instead of opening the medicine packs. Reruns after changes use the same examples and count as regression tests.

With the full graph at `data/derived/medicine-demo.rl`, start the app using `node demo/server.mjs`. Run `node scripts/challenge.mjs` from the repository root in another terminal. Use `node scripts/challenge.mjs --report > /tmp/medgraph-language.md` for a new report. The runner retries connection failures and HTTP 502 or 503 during restarts. It never retries a successful response based on its score.

The 30 prompts and keys in [challenge-cases.mjs](../scripts/challenge-cases.mjs) were fixed before testing either endpoint. Their SHA-256 is `b6aba73825ddb1bb29efced7ef9fa7bc1c543f8d951f9855ae38e1ac50cdf3a0`. These are hand-selected examples separate from the database benchmark. They exercise names, identifiers, phrasing, spelling, connections and abstentions. The sample is small and intentionally includes some requests with known graph links. It cannot estimate typical user success, factual correctness of source data, or clinical accuracy.

## Scoring

GET `/api/search` must return the exact ID for identifier tests, include the requested ID anywhere among subjects or packs for candidate tests, and return neither a match nor candidates for unknown IDs.
POST `/api/ask` must route to the expected record and any specified section. Each connection needs both endpoint IDs in one returned path with the named source, a URL and a locator. For three terms the first must connect to each of the others. Where shown, either medicine identifier is accepted. Abstention means empty choices or a case response explicitly marked insufficient. This evaluates routing and returned paths only. Links and reports of co-occurrence do not establish causality.

## Individual results

| Result | Test | Input | Expected | Returned |
|---|---|---|---|---|
| Pass | exact | ORPHA:79239 | MONDO:0009258 | exact MONDO:0009258, candidates MONDO:0009258 |
| Pass | exact | orpha:729 | MONDO:0009891 | exact MONDO:0009891, candidates MONDO:0009891 |
| Pass | exact | H46 | MONDO:0005885 | exact MONDO:0005885, candidates MONDO:0005885 |
| Pass | exact | Q154865 | MONDO:0005498 | exact MONDO:0005498, candidates MONDO:0005498 |
| Pass | exact | HP:0000421 | HP:0000421 | exact HP:0000421, candidates HP:0000421 |
| Pass | exact | MONDO:0008244 | MONDO:0008244 | exact MONDO:0008244, candidates MONDO:0008244 |
| Pass | exact | RXNORM:28889 | RXNORM:28889 | exact RXNORM:28889, candidates RXNORM:28889, PMBI:562 |
| Pass | exact | DB00669 | DRUGBANK:DB00669 | exact DRUGBANK:DB00669, candidates DRUGBANK:DB00669 |
| Pass | candidate | Acamprol 333 | Sun:1:2 | candidates Sun:1:2 |
| Pass | candidate | tinitus | HP:0000360 | candidates MONDO:0700322, HP:0000360 |
| Pass | record | Tell me about hepatitis B virus infection. | MONDO:0005344 | MONDO:0005344 |
| Pass | record | What is the ICD-10-CM code for rabies? | MONDO:0019173 coding | MONDO:0019173 coding |
| Pass | record | How common is Brugada syndrome? | MONDO:0015263 prevalence | MONDO:0015263 prevalence |
| Pass | record | What are the signs of Alport syndrome? | MONDO:0018965 findings | MONDO:0018965 findings |
| Pass | record | Reported reactions to rosuvastatin | DRUGBANK:DB01098 or RXNORM:301542 reactions | DRUGBANK:DB01098 reactions |
| Miss | record | What packs are listed for pregabalin? | DRUGBANK:DB00230 or RXNORM:187832 packs | Case insufficient |
| Pass | path | Is gout linked to metabolic disease? | MONDO:0005393 ↔ MONDO:0005066 MONDO | MONDO MONDO:0005393 → MONDO:0005066 |
| Pass | path | How are myalgia and atorvastatin related? | HP:0003326 ↔ RXNORM:83367 or DRUGBANK:DB01076 FDA AEMS | FDA AEMS DRUGBANK:DB01076 → HP:0003326 |
| Pass | path | pregabalin + fibromyalgia | DRUGBANK:DB00230 or RXNORM:187832 ↔ MONDO:0005546 PrimeKG | PrimeKG DRUGBANK:DB00230 → MONDO:0005546 |
| Pass | path | Does the graph connect Wilson disease with chorea? | MONDO:0010200 ↔ HP:0002072 HPO annotations | HPO annotations MONDO:0010200 → HP:0002072 |
| Pass | path | HP:0000790 / MONDO:0000496 | HP:0000790 ↔ MONDO:0000496 MONDO | MONDO MONDO:0000496 → HP:0000790 |
| Pass | path | Which records link a shagreen patch and cortical tubers? | HP:0009721 ↔ HP:0009717 HPO annotations | HPO annotations HP:0009721 → MONDO:0001734 → HP:0009717, HPO annotations HP:0009721 → MONDO:0008612 → HP:0009717, HPO annotations HP:0009721 → MONDO:0013199 → HP:0009717 |
| Pass | path | semaglutide and nausea | RXNORM:1991302 or DRUGBANK:DB13928 ↔ HP:0002018 FDA AEMS | FDA AEMS DRUGBANK:DB13928 → HP:0002018 |
| Pass | path | Were bisoprolol and bradycardia reported together? | RXNORM:19484 or DRUGBANK:DB00612 ↔ HP:0001662 FDA AEMS | FDA AEMS DRUGBANK:DB00612 → HP:0001662 |
| Pass | path | tuberous sclerosis, cortical tubers and shagreen patch | MONDO:0001734 ↔ HP:0009717 ↔ HP:0009721 HPO annotations | HPO annotations MONDO:0001734 → HP:0009717, HPO annotations MONDO:0001734 → HP:0009721, HPO annotations HP:0009717 → MONDO:0001734 → HP:0009721, HPO annotations HP:0009717 → MONDO:0008612 → HP:0009721 |
| Pass | no match | ORPHA:999999999 | no match | Empty |
| Pass | no match | Q99999999999999 | no match | Empty |
| Pass | abstain | What is the prevalence of valdorix syndrome? | abstain | Case insufficient |
| Pass | abstain | Which record lists a manufacturer for Nuvexora-441? | abstain | Case insufficient |
| Pass | abstain | The note says tinnitus. Was a temperature of 39 degrees recorded? | abstain | Case insufficient |
