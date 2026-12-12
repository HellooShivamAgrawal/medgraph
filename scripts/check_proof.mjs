// Run against the research demo with the pinned prescription labels.
import assert from "node:assert/strict";
import test from "node:test";

const base = "http://127.0.0.1:" + Number(process.env.MEDGRAPH_PORT || 4178);
const primary = {
  ingredient: "RXNORM:6064", product: "9f1c8971-c6dc-4708-848b-5cee50b6c32a",
  version: "12", field: "dosage_and_administration",
};
const variant = { ...primary, product: "486d4a4b-0de5-431a-bef7-dae6b0e4fa20", version: "4" };

async function get(path, params, status = 200) {
  const response = await fetch(base + "/api/" + path + "?" + new URLSearchParams(params));
  const body = await response.json();
  assert.equal(response.status, status, body.error);
  return body;
}

test("label verification replays the cited field and origin for each exact product", async () => {
  const { sections } = await get("connections", { id: "DRUGBANK:DB00982" });
  const group = sections.find(({ key }) => key === "label");
  const contents = [];
  for (const params of [primary, variant]) {
    const { label, items } = [group, ...group.variants].find(({ label }) => label.id === params.product);
    const proof = await get("verify-label", params);
    assert.deepEqual(proof.params, params);
    assert.equal(proof.rows.length, 1);
    const [row] = proof.rows;
    assert.deepEqual({
      ingredient: row.ingredient, product: row.product, version: row.version, field: row.field,
      brand: row.brand, route: row.route, archive: row.archive, position: row.position, release: row.release,
    }, {
      ingredient: "isotretinoin", product: params.product, version: params.version, field: params.field,
      brand: label.brand, route: label.route, archive: label.part, position: label.record, release: label.release,
    });
    assert.match(row.source, /^https:\/\/open\.fda\.gov\//);
    assert.ok(row.method);
    const text = row.contents.join("\n");
    assert.ok(text.trim());
    assert.equal(text, items.find(({ field }) => field === params.field).detail);
    contents.push(text);
  }
  assert.notEqual(contents[0], contents[1]);
});

test("valid request shapes return zero rows when a citation coordinate differs", async () => {
  for (const difference of [
    { product: "00000000-0000-0000-0000-000000000000" },
    { version: variant.version },
    { field: "unlisted_section" },
    { ingredient: "RXNORM:161" },
  ]) {
    const proof = await get("verify-label", { ...primary, ...difference });
    assert.deepEqual(proof.rows, [], JSON.stringify(difference));
  }
});

test("malformed product, version and field receive a bad request response", async () => {
  for (const difference of [{ product: "not-a-product" }, { version: "latest" }, { field: "Label dosage" }]) {
    const body = await get("verify-label", { ...primary, ...difference }, 400);
    assert.equal(typeof body.error, "string");
    assert.equal(body.rows, undefined);
  }
});

for(const study of ["tools-study","clinical-study"]) test("each medicine passage in "+study+" replays in the research graph",async t=>{
  const report=await get(study,{});
  const checked=new Map();
  const keys=Object.keys(report.docs).filter(id=>id.startsWith("M"));
  assert(keys.length>0);
  for (const id of keys) {
    const {ingredient,product,version,field,index,start,end,archive,position}=report.labelLinks[id];
    const params={ingredient,product,version,field};
    const key=JSON.stringify(params);
    if(!checked.has(key)){
      const {rows}=await get("verify-label",params);
      assert.equal(rows.length,1,id);
      checked.set(key,rows[0]);
    }
    const src=checked.get(key);
    assert.deepEqual([src.product,src.version,src.field,src.archive,Number(src.position)],
      [product,version,field,archive,position],id);
    assert.equal(Array.from(src.contents[index]).slice(start,end).join(""),report.docs[id].text,id);
  }
  t.diagnostic(keys.length+" exact spans across "+checked.size+" sections");
});
