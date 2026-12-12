import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const index = JSON.parse(await readFile(new URL("../data/derived/label-variants.json", import.meta.url), "utf8"));
const base = "http://127.0.0.1:" + Number(process.env.MEDGRAPH_PORT || 4178);

async function sourceRecord(id) {
  const response = await fetch(base + "/api/connections?" + new URLSearchParams({ id }));
  const body = await response.json();
  assert.equal(response.status, 200, body.error);
  return body.sections.find(({ key }) => key === "label");
}

test("each product variant keeps its own source record and verbatim fields", async () => {
  for (const [id, rx, prior, priorRoute, type] of [
    ["DRUGBANK:DB00316", "RXNORM:161", "dc42ab17-cd30-4d1a-e053-2995a90a86ea", "INTRAVENOUS", "HUMAN OTC DRUG"],
    ["DRUGBANK:DB00982", "RXNORM:6064", "9f1c8971-c6dc-4708-848b-5cee50b6c32a", "ORAL", "HUMAN PRESCRIPTION DRUG"],
  ]) {
    const section = await sourceRecord(id);
    assert.equal(section.label.id, prior);
    assert.equal(section.label.route, priorRoute);
    assert.equal(section.variants.length, 1);
    const variant = section.variants[0];
    const selected = index.find(({ rx: ingredient }) => ingredient === rx);
    assert.equal(variant.label.id, selected.id);
    assert.notEqual(variant.label.id, section.label.id);
    assert.equal(variant.label.route, "ORAL");
    assert.equal(variant.label.productType, type);
    assert.equal(variant.label.manufacturer, selected.manufacturer_name);
    assert.equal(variant.label.version, selected.version);
    assert.equal(variant.label.date.replaceAll("-", ""), selected.date);
    assert.equal(variant.label.part, selected.part);
    assert.equal(variant.label.record, selected.record);
    assert.ok(variant.items.every(item => item.url.endsWith(variant.label.id) && item.locator.includes(variant.label.id)));
    assert.deepEqual(Object.fromEntries(variant.items.map(({ field, detail }) => [field, detail])),
      Object.fromEntries(selected.sections.map(({ field, values }) => [field, values.join("\n")])));
    const dose = variant.items.find(({ field }) => field === "dosage_and_administration");
    if (type === "HUMAN OTC DRUG") {
      assert.equal(dose.name, "Directions");
      for (const field of ["active_ingredient", "purpose", "indications_and_usage", "warnings", "do_not_use"])
        assert.ok(variant.items.some(item => item.field === field), field);
    } else {
      assert.notEqual(variant.label.brand.toLowerCase(), section.label.brand.toLowerCase());
      assert.match(dose.detail, /with (?:food|meals?|a meal)/i);
      assert.doesNotMatch(dose.detail, /with or without (?:food|meals?)/i);
      assert.match(section.items.find(({ field }) => field === "dosage_and_administration").detail, /with or without meals/i);
    }
  }
});

test("exact OpenFDA brand searches keep the selected product distinct from its ingredient", async () => {
  const get = async (path, options) => {
    const response = await fetch(base + path, options);
    const body = await response.json();
    assert.equal(response.status, 200, body.error);
    return body;
  };
  const search = q => get("/api/search?" + new URLSearchParams({ q }));
  const ask = text => get("/api/ask", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }),
  });
  const iso = "DRUGBANK:DB00982";
  const product = index.find(row => row.rx === "RXNORM:6064").id;
  const brand = await search("zEnAtAnE");
  assert.equal(brand.exact, iso);
  assert.equal(brand.section, "label");
  assert.equal(brand.product, product);
  assert.equal(brand.subjects[0].product, product);
  assert.equal(brand.subjects[0].alias, "ZENATANE");
  assert.ok(brand.subjects[0].aliasSource.url.endsWith(product));
  assert.deepEqual(await ask("Zenatane"), { kind: "record", id: iso, section: "label", product });
  for (const text of ["Zenatane dosage", "What is the dosage of Zenatane?"]) {
    assert.deepEqual(await ask(text), { kind: "record", id: iso, section: "label", field: "dosage_and_administration", product });
  }

  const primary = await search("Mounjaro");
  assert.equal(primary.exact, "RXNORM:2601723");
  assert.equal(primary.product, "f4edc99a-ecdb-4a68-bcb4-69fbba2190e8");
  // The direct US brand still belongs to the RxNorm record when the
  // same-name PrimeKG candidate reaches a different Wikidata item.
  for (const [q, rx] of [
    ["Ethyol", "RXNORM:4126"],
    ["Rayaldee", "RXNORM:1889"],
    ["Invokana", "RXNORM:1373458"],
    ["BEIZRAY", "RXNORM:72962"],
    ["Jynarque JYNARQUE", "RXNORM:358257"],
  ]) {
    const { label } = await sourceRecord(rx);
    assert.equal(label.brand.toLowerCase(), q.toLowerCase());
    const result = await search(q);
    assert.equal(result.exact, rx, q);
    assert.equal(result.product, label.id, q);
    assert.equal(result.subjects[0].system, "RxNorm");
    assert.ok(result.subjects[0].aliasSource.url.endsWith(label.id));
    assert.deepEqual(await ask(q), { kind: "record", id: rx, section: "label", product: label.id });
  }
  for (const q of ["Pradaxa", "Invokan", "Zenatan"]) {
    const result = await search(q);
    assert.equal(result.exact, null, q);
    assert.equal(result.product, undefined, q);
    assert.ok(result.subjects.every(row => row.product === undefined), q);
  }
  for (const [q, id] of [["isotretinoin", iso], ["acetaminophen", "DRUGBANK:DB00316"], ["Paracetamol", "DRUGBANK:DB00316"]]) {
    const result = await search(q);
    assert.equal(result.exact, id, q);
    assert.equal(result.product, undefined, q);
  }
  const dosing = await ask("How much Zenatane should I take?");
  assert.equal(dosing.kind, "case");
  assert.equal(dosing.data.evidenceAnswer.status, "insufficient");
  assert.equal(dosing.product, undefined);
});
