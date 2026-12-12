"""Replay three purposefully selected DailyMed SPLs, retaining identifiers only.

Run `python3 scripts/identity_labels.py` to download the pinned version of each
public label into memory and compare all extracted fields to the saved JSON.
The RxCUI keys identify the audit cases selected for review. An RxCUI is not
inferred from the SPL. This is a cross-check, not a source of new name edges.
"""
from datetime import datetime
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
from urllib.request import Request, urlopen
from xml.etree import ElementTree as ET
from zipfile import ZipFile

OUTPUT = Path(__file__).resolve().parents[1] / "data/curated/identity-labels.json"
BASE = "https://dailymed.nlm.nih.gov/dailymed/"
NS = {"": "urn:hl7-org:v3"}
# Each entry pins a public label by DailyMed set ID and version. The checks
# below deliberately do not use RxNorm or Wikidata as expected results.
SELECTION = {
    "15202": ("514ad15b-d060-9d65-e063-6294a90a6188", 6),
    "19552": ("dc3e9cae-6f4f-4045-a11e-2fbf7f94c3c0", 6),
    "9913": ("997394e1-ec1f-4093-e053-2a95a90a0ea0", 5),
}


def substance(node):
    code = node.find("code", NS).attrib
    name = node.findtext("name", namespaces=NS)
    if not name or code.get("codeSystem") != "2.16.840.1.113883.4.9" or not re.fullmatch("[A-Z0-9]{10}", code["code"]):
        raise ValueError("Invalid UNII or missing substance name")
    return {"name": name, "unii": code["code"]}


def read_label(setid, version):
    archive = f"{BASE}getFile.cfm?type=zip&setid={setid}&version={version}"
    request = Request(archive, headers={"User-Agent": "MedGraphDemo/1.0 (SPL identifier review)"})
    with urlopen(request, timeout=30) as response, ZipFile(BytesIO(response.read())) as z:
        filename, = [n for n in z.namelist() if n.lower().endswith(".xml")]
        raw = z.read(filename)
    document = ET.fromstring(raw)
    found_id = document.find("setId", NS).attrib["root"]
    found_version = int(document.find("versionNumber", NS).attrib["value"])
    if (found_id, found_version) != (setid, version):
        raise ValueError(f"Unexpected DailyMed archive for {setid}, v{version}")
    date = document.find("effectiveTime", NS).attrib["value"]
    # Multiple strengths are allowed only if they share the exact same
    # active ingredient, active moiety and quantity-basis class.
    active = [i for i in document.findall(".//ingredient", NS)
              if i.get("classCode", "").startswith("ACTI")]
    facts = []
    for entry in active:
        ingredient, = entry.findall("ingredientSubstance", NS)
        moiety, = ingredient.findall("activeMoiety/activeMoiety", NS)
        facts.append((entry.get("classCode"), substance(ingredient), substance(moiety)))
    if not facts or any(f != facts[0] for f in facts):
        raise ValueError(f"Expected one distinct ingredient/moiety pair for {setid}")
    kind, ingredient, moiety = facts[0]
    return {
        "setid": found_id,
        "version": found_version,
        "effective": datetime.strptime(date, "%Y%m%d").date().isoformat(),
        "url": f"{BASE}drugInfo.cfm?setid={found_id}",
        "xml": f"{BASE}services/v2/spls/{found_id}.xml",
        "archive": archive,
        "file": filename,
        "sha256": sha256(raw).hexdigest(),
        "ingredient": ingredient,
        "moiety": moiety,
        "occurrences": len(facts),
        "locator": f"//ingredient[@classCode='{kind}']/ingredientSubstance",
    }


def main():
    data = {
        "source": "DailyMed",
        "method": "Three selected SPLs, one per review case. RxCUI keys denote the selection only.",
        "verification": "SHA-256 covers the SPL XML file inside the versioned archive. HTML and API XML can change.",
        "namespace": NS[""],
        "moietyPath": "activeMoiety/activeMoiety",
        "labels": {cui: read_label(*identity) for cui, identity in SELECTION.items()},
    }
    if OUTPUT.exists():
        if json.loads(OUTPUT.read_text(encoding="utf-8")) != data:
            raise ValueError("Source revision or parsed identifiers changed. Review before updating.")
    else:
        OUTPUT.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    for cui, row in data["labels"].items():
        print(cui, row["setid"], row["version"], row["ingredient"]["unii"], row["moiety"]["unii"])


if __name__ == "__main__":
    main()
