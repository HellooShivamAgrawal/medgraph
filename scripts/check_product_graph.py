"""Exercise safe source spans and optionally reconcile a materialized product graph."""

import argparse
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

from build_graph import RELATE, terms
from expand_product_graph import (
    HPO, expansion, label_sources, retained_matches, strength_locator, table_matches, verify_paths, vocabulary,
)


def term(id_, name, *aliases, obsolete=False):
    return {"id": [id_], "name": [name], "synonym": list(aliases), "is_obsolete": ["true" if obsolete else "false"]}


class ProductGraphTests(unittest.TestCase):
    def setUp(self):
        self.names = vocabulary([
            term("HP:0002018", "Nausea"), term("HP:0001945", "Fever", '"Pyrexia" EXACT []'),
            term("HP:0000822", "Hypertension"), term("HP:0002516", "Increased intracranial pressure", '"Intracranial hypertension" EXACT []'),
            term("HP:0000001", "Pulmonary hypertension"), term("HP:0000002", "Pulmonary vascular abnormality", '"Pulmonary hypertension" EXACT []'),
            term("HP:0000003", "Headache", obsolete=True), term("HP:0000004", "Damage"),
        ])

    def test_longest_whole_names_and_ambiguous_names(self):
        text = "𐍈 nausea; fever; pyrexia; antihypertension; intracranial hypertension; pulmonary hypertension; headache; damage."
        result = [(text[start:end], id_, method) for start, end, id_, method in retained_matches(text, self.names)]
        self.assertEqual(result, [
            ("nausea", "HP:0002018", "preferred name"),
            ("fever", "HP:0001945", "preferred name"),
            ("intracranial hypertension", "HP:0002516", "EXACT synonym"),
        ])

    def test_markup_never_joins_a_phenotype_name(self):
        text = "Intracranial <b>hypertension</b>"
        result = [(text[start:end], id_) for start, end, id_, _ in retained_matches(text, self.names)]
        self.assertEqual(result, [("hypertension", "HP:0000822")])

    def test_only_literal_first_data_cell_in_tables(self):
        text = """<table><tr><th>Fever</th><th>Percent</th></tr>
        <tr><td><content>Nausea</content><sup>1</sup></td><td>Fever</td></tr>
        <tr><td>Fever or nausea</td><td>9</td></tr><tr><td>Nausea</td></tr></table>"""
        result = [(text[start:end], id_) for start, end, id_, _ in table_matches(text, self.names)]
        self.assertEqual(result, [("Nausea", "HP:0002018")])

    def test_separate_product_editions_and_no_inferred_strength(self):
        products = {
            "a": {"kind": "standard", "label": {"version": "1", "route": "ORAL", "brand_name": "Sample"},
                  "sections": {"dosage_forms_and_strengths": ["Sample tablets are available in 2 mg and 5 mg."],
                               "adverse_reactions": ["Nausea; nausea."]}},
            "b": {"kind": "variant", "label": {"version": "2", "route": "INTRAVENOUS", "brand_name": "Sample IV"},
                  "sections": {"dosage_and_administration": ["Give 2 mg"], "warnings": ["Fever"],
                               "adverse_reactions": ["Fever."]}},
        }
        forms, mentions = expansion(products, self.names)
        self.assertEqual(forms["standard"][0]["properties"]["strength_text"], "Sample tablets are available in 2 mg and 5 mg.")
        self.assertNotIn("strength_text", forms["variant"][0]["properties"])
        self.assertEqual([row["properties"]["term"] for row in mentions["standard"]], ["Nausea"])
        self.assertEqual([row["properties"]["term"] for row in mentions["variant"]], ["Fever"])
        self.assertNotEqual(forms["standard"][0]["properties"]["id"], forms["variant"][0]["properties"]["id"])
        self.assertEqual(strength_locator({"dosage_and_administration": ["Take 2 mg orally."]}), {})

    def test_reopened_label_text_must_match_even_with_intact_source_and_metadata(self):
        products = {"a": {"kind": "standard", "label": {"version": "1", "route": "ORAL", "brand_name": "Sample"},
                          "sections": {"adverse_reactions": ["𐍈 Fever."]}}}
        _, mentions = expansion(products, self.names)
        changed = {**mentions["standard"][0], "field": "adverse_reactions", "storedTerm": "Rash."}
        with patch("expand_product_graph.graph_rows", side_effect=[[], [changed]]):
            with self.assertRaisesRegex(ValueError, "Stored label text differs"):
                verify_paths(None, None, products, {}, mentions)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, help="Reopen this optional materialized bundle and verify its full paths")
    args = parser.parse_args()
    tests = unittest.main(argv=[sys.argv[0]], exit=False)
    if not tests.result.wasSuccessful():
        return 1
    if args.bundle:
        _, products = label_sources()
        forms, mentions = expansion(products, vocabulary(terms(HPO)))
        verify_paths(RELATE, args.bundle.resolve(), products, forms, mentions)
        print("Reopened the bundle and verified every formulation, mention path and exact label locator.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
