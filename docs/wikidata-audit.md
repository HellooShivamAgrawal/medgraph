# Wikidata identifier audit

**36 of 1,405 name matches reached different Wikidata items.** MedGraph flags these joins for review. A difference can reflect which form a source describes. This audit establishes no errors in RxNorm, DrugBank or Wikidata.

## What changed when we followed the identifiers?

We matched unique normalized names across 7,871 RxNorm ingredients and 2,071 PrimeKG drug records carrying DrugBank IDs. We followed each identifier separately through Wikidata. The DrugBank identifiers come from PrimeKG's snapshot, without a comparison to the current DrugBank database.

| Among 1,405 pairs | Count | Interpretation |
| --- | ---: | --- |
| Same item | 1,160 | Both paths reach one item. Product equivalence remains untested. |
| Different items | 36 | Keep evidence separate pending review. |
| Incomplete | 209 | 101 had absent values only, 100 had ambiguous mappings only, 8 had both. |

**19 of the 36** had a second in-scope RxNorm ingredient on the DrugBank side. In all 19, RxNorm explicitly links an anhydrous precise ingredient to the original ingredient through `form_of`. For example, amifostine (4126) reaches [amifostine trihydrate](https://www.wikidata.org/wiki/Special:PermanentLink/2426380166). DB01143 reaches [another item](https://www.wikidata.org/wiki/Special:PermanentLink/2575768732) shared with amifostine anhydrous (1545987). RXNREL line 2052912 links the concepts. Of the remaining 17 pairs, three led to RxNorm values outside this ingredient subset and 14 had no RxNorm value on the DrugBank-side item in the export.

Separately, 92 pairs shared an item without a name edge, including the 19 above. These are discovery candidates only. For example, aspirin (1191) and acetylsalicylic acid (DB00945) both reach [Q18216](https://www.wikidata.org/wiki/Q18216).

## Replay the Amifostine example offline

From the unpacked `MedGraph` directory, run the [replay](../scripts/replay_identity.py) with Python 3 and the Relate CLI. It uses `RELATE_BIN` if set, then the starter setup's `.tools/relate`, then `relate` on your PATH. No API key or network access is needed.

```sh
python3 scripts/replay_identity.py
```

The two paths returned by Relate are

```text
RxNorm 4126 -> Q47495771 | DrugBank DB01143 -> Q251698 | different items
RxNorm 1545987 -> Q251698 | DrugBank DB01143 -> Q251698 | shared item
```

The script verifies the [identifier export](../data/curated/wikidata-ids.tsv.gz) against the checksum in the [pinned revisions](../data/curated/identity-revisions.json). It checks the three statements, creates three identifier links in Relate `:memory:` and compares their endpoints in Cypher. It prints the two revision links for inspection. The starter graph stays untouched.

Both files come from Wikidata. The replay tests the two paths in this snapshot only. The name match, RxNorm `form_of` relationship and full audit counts require the separate research sources below. Sharing an item proves neither product equivalence nor an error in either database.

## Three substance codes worth reviewing

For each of the 36 original RxNorm concepts, we compared the item's best-ranked non-deprecated UNII (Wikidata P652) with the active MTHSPL substance codes in RxNorm. **26 matched, 3 differed, 5 lacked a usable value and 2 had multiple values.** Only 29 pairs had a unique code on both sides. On the 19 alternate concepts, 18 matched and one was ambiguous.

| Original ingredient · RxCUI | Wikidata revision · UNII | Selected product label · ingredient UNII |
| --- | --- | --- |
| Argatroban · 15202 | [(21R)-argatroban](https://www.wikidata.org/wiki/Special:PermanentLink/2517932219) · `0DW7MIH1VX` | [DailyMed v6](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=514ad15b-d060-9d65-e063-6294a90a6188) · `IY90U61Z3S` |
| Cefprozil · 19552 | [(E)-cefprozil](https://www.wikidata.org/wiki/Special:PermanentLink/2507922541) · `S1SDI2FJIY` | [DailyMed v6](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=dc3e9cae-6f4f-4045-a11e-2fbf7f94c3c0) · `4W0459ZA4V` |
| Sodium tetradecyl sulfate · 9913 | [sodium myristyl sulfate](https://www.wikidata.org/wiki/Special:PermanentLink/2425272577) · `2X50FW96YS` | [DailyMed v5](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=997394e1-ec1f-4093-e053-2a95a90a0ea0) · `Q1SUG5KBD6` |

Each selected label's ingredient code agrees with the MTHSPL value. The [versioned label records](../data/curated/identity-labels.json) distinguish the ingredient from its active moiety. The three labels were selected after finding the differences. DailyMed and MTHSPL share label data, so this check provides product context only. It cannot establish which mapping is correct or estimate an error rate for the databases.

## Identifier coverage

The full demo links **27,376 local records** to **24,763 distinct Wikidata items**. Each property is checked independently. A local ID must point to exactly one item and that item must carry exactly one distinct value for this property across the entire export, including values outside MedGraph. No label matching is involved. The columns after local IDs partition the local records, checking multiple items first.

| Source property | Export rows | Local IDs | Absent | Multiple items | Multiple values on item | Linked |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [MONDO P5270](https://www.wikidata.org/wiki/Property:P5270) | 19,521 | 31,828 | 14,460 | 32 | 3 | 17,333 |
| [HPO P3841](https://www.wikidata.org/wiki/Property:P3841) | 4,940 | 19,894 | 15,022 | 21 | 147 | 4,704 |
| [RxNorm P3345](https://www.wikidata.org/wiki/Property:P3345) | 9,292 | 7,871 | 4,370 | 20 | 85 | 3,396 |
| [DrugBank P715](https://www.wikidata.org/wiki/Property:P715) | 15,347 | 2,071 | 38 | 88 | 2 | 1,943 |
| Total | 49,100 | 61,664 | 33,890 | 161 | 237 | 27,376 |

The importer excluded 398 ambiguous local IDs. Another 20,549 distinct exported property values had no corresponding local ID. For example, `HP:0001263` occurs on two items, and [Q938107](https://www.wikidata.org/wiki/Q938107) carries three HPO identifiers including `HP:0000044`. Both cases fail the uniqueness test.

The only syntax conversions express local IDs in the source format. MONDO uses an underscore, HPO retains its colon, RxNorm uses the numeric CUI and DrugBank uses the DB identifier. Each `WIKIDATA_ID` edge retains its original property and literal. Each `WikidataItem` links through `DEFINED_IN` to source release `wikidata-2026-12-12`.

## Reproduce the audit

The [snapshot](../data/curated/wikidata-ids.tsv.gz) contains four direct-property results collected from the [Wikidata Query Service](https://query.wikidata.org/) on 12 December 2026 in India. Wikidata contributors publish structured data under [CC0](https://www.wikidata.org/wiki/Wikidata:Licensing). Other graph sources retain their separate terms.

The [metadata](../data/curated/wikidata-ids.json) records each SPARQL query, raw response checksum, row count and compressed snapshot checksum. The responses contain item and value pairs only. They exclude statement references, qualifiers and revision history. Live results may change.

Run `python3 scripts/wikidata_overlay.py` to verify the checked-in file offline. With the four original JSON responses in `data/raw/wikidata/`, add `--compile` to reproduce the sorted TSV with a fixed gzip timestamp. An offline demo build reads the compressed snapshot directly. The audit stores the individual conflicting and additional pairs under `medicine_pairs.conflicts` and `medicine_pairs.candidates`.

The [72 pinned revisions](../data/curated/identity-revisions.json) cover both endpoints of the 36 split pairs. To repeat the checks from the project root with the raw research releases available, run the following commands. The first two commands can download missing revision and label files.

```sh
python3 scripts/identity_revisions.py --fetch
python3 scripts/identity_labels.py
python3 scripts/check_identity_sources.py --require-forms --raw-revisions --json
```

The final command reads the raw RxNorm, MONDO, PrimeKG and Wikidata files independently of the importer and compares them with the read-only research graph. Use `--database data/derived/identity/medicine-demo.rl` for a staged graph. For a source-only report, replace `--require-forms` with `--raw-only`.

Run these queries against the full demo bundle. The first lists the 36 flagged pairs.

```cypher
MATCH (r:RxNormIngredient)-[e:RXNORM_CANDIDATE_FOR {wikidata_status:'conflict'}]->(d:PrimeDrug),
      (r)-[:WIKIDATA_ID]->(a:WikidataItem), (d)-[:WIKIDATA_ID]->(b:WikidataItem)
RETURN r.id AS rxnorm, a.id AS rx_item, d.id AS drug, b.id AS drug_item
ORDER BY rxnorm
```

The second lists the 92 pairs sharing an item without a direct name edge.

```cypher
MATCH (r:RxNormIngredient)-[:WIKIDATA_ID]->(w:WikidataItem)<-[:WIKIDATA_ID]-(d:PrimeDrug)
OPTIONAL MATCH (r)-[e:RXNORM_CANDIDATE_FOR]->(d)
WITH r, w, d, e WHERE e IS NULL
RETURN r.id AS rxnorm, d.id AS drug, w.id AS item
ORDER BY rxnorm
```
