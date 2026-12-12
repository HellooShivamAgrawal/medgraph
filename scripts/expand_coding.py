"""Complete the CDC code ancestry of the loaded ICD-10-CM subset."""

import re
import zipfile

from build_graph import RAW, query
from fetch_sources import digest


SYSTEM = "ICD-10-CM"
RELEASE = "FY2027"
ORDER_FILE = "icd10cm-code-descriptions-2027/icd10cm-order-2027.txt"
METHOD = "Longest preceding code prefix in the complete CDC FY2027 tabular order file"


def official_codes():
    # Import lazily so build_demo can call the overlay without a module cycle.
    from build_demo import ASSETS, CDC, dotted

    path = RAW / "demo" / CDC
    url, sha256 = ASSETS[CDC]
    if digest(path) != sha256:
        raise ValueError("The CDC archive differs from its pinned SHA-256")
    rows = {}
    stack = []
    with zipfile.ZipFile(path) as archive, archive.open(ORDER_FILE) as stream:
        for position, raw in enumerate(stream, 1):
            line = raw.decode("utf-8").rstrip("\r\n")
            code = line[6:13].strip()
            if (not re.fullmatch(r"[A-Z][A-Z0-9]{2,6}", code) or len(line) < 78
                    or line[14] not in "01" or int(line[:5]) != position or code in rows):
                raise ValueError(f"Unexpected CDC order-file entry at line {position}")
            while stack and not code.startswith(stack[-1]):
                stack.pop()
            rows[code] = {
                "code": dotted(code), "title": line[77:].strip(), "line": position,
                "reportable": line[14] == "1", "parent": stack[-1] if stack else None,
            }
            stack.append(code)
    for code, row in rows.items():
        nearest = next((code[:length] for length in range(len(code) - 1, 2, -1)
                        if code[:length] in rows), None)
        if row["parent"] != nearest or (nearest and rows[nearest]["reportable"]):
            raise ValueError(f"Prefix and tabular-order hierarchy disagree for {code}")
    return rows, {"id": CDC, "url": url, "sha256": sha256}


EXISTING_ENTRIES = """
MATCH (c:CodingEntry {system:$system, release:$release})
OPTIONAL MATCH (c)-[:DEFINED_IN]->(s:SourceRelease {id:$source})
RETURN c.code AS code, c.title AS title, c.reportable AS reportable,
       c.source_line AS line, s.sha256 AS sha256
""".strip()

CREATE_ANCESTORS = """
UNWIND $rows AS row
MATCH (s:SourceRelease {id:row.source_id, sha256:row.source_sha256})
MERGE (c:CodingEntry {code:row.code, system:row.system, release:row.release})
ON CREATE SET c.title = row.title, c.reportable = row.reportable, c.source_line = row.line
MERGE (c)-[:DEFINED_IN]->(s)
""".strip()

EXISTING_RELATIONSHIPS = """
MATCH (p:CodingEntry {system:$system, release:$release})-[r:HAS_CODE_DETAIL]->
      (c:CodingEntry {system:$system, release:$release}),
      (p)-[:DEFINED_IN]->(s:SourceRelease {id:$source}), (c)-[:DEFINED_IN]->(s)
RETURN p.code AS parent, c.code AS child, properties(r) AS evidence
""".strip()

CREATE = """
UNWIND $rows AS row
MATCH (p:CodingEntry {code:row.parent, system:row.system, release:row.release,
                      reportable:false, source_line:row.parent_line})
      -[:DEFINED_IN]->(s:SourceRelease {id:row.source_id, sha256:row.source_sha256})
MATCH (c:CodingEntry {code:row.child, system:row.system, release:row.release,
                      source_line:row.child_line})-[:DEFINED_IN]->(s)
MERGE (p)-[r:HAS_CODE_DETAIL]->(c)
ON CREATE SET r.method = row.method, r.source_id = row.source_id,
    r.source_file = row.source_file, r.source_sha256 = row.source_sha256,
    r.release = row.release, r.parent_source_line = row.parent_line,
    r.child_source_line = row.child_line
""".strip()


def validated_entries(entries, official, source):
    graph = {}
    for node in entries:
        code = node["code"].replace(".", "")
        record = official.get(code)
        if code in graph or not record or node["sha256"] != source["sha256"] or any(
            node[field] != record[field] for field in ("code", "title", "reportable", "line")
        ):
            raise ValueError(f"Graph CodingEntry does not reconcile with CDC code order: {node['code']}")
        graph[code] = record
    if not graph:
        raise ValueError("No existing CDC CodingEntry nodes were found")
    return graph


def import_coding_details(database, payload, apply):
    """Add the official ancestry and immediate code-detail edges of loaded entries."""
    official, source = official_codes()
    bindings = {"system": SYSTEM, "release": RELEASE, "source": source["id"]}
    existing = validated_entries(query(database, EXISTING_ENTRIES, bindings), official, source)
    graph = existing.copy()
    for record in existing.values():
        parent = record["parent"]
        while parent and parent not in graph:
            graph[parent] = official[parent]
            parent = official[parent]["parent"]
    ancestors = [
        {
            "code": graph[code]["code"], "title": graph[code]["title"],
            "reportable": graph[code]["reportable"], "line": graph[code]["line"],
            "source_id": source["id"], "source_sha256": source["sha256"],
            "system": SYSTEM, "release": RELEASE,
        }
        for code in sorted(graph.keys() - existing.keys())
    ]

    eligible = {}
    for record in graph.values():
        parent = record["parent"]
        if not parent:
            continue
        parent_row = graph[parent]
        pair = parent_row["code"], record["code"]
        eligible[pair] = {
            "parent": pair[0], "child": pair[1], "source_id": source["id"],
            "source_file": ORDER_FILE, "source_sha256": source["sha256"], "method": METHOD,
            "system": SYSTEM, "release": RELEASE, "parent_line": parent_row["line"], "child_line": record["line"],
        }

    before_rows = query(database, EXISTING_RELATIONSHIPS, bindings)
    before = {(row["parent"], row["child"]): row["evidence"] for row in before_rows}
    if len(before) != len(before_rows) or before.keys() - eligible.keys():
        raise ValueError("Existing CDC detail edges do not reconcile with the official hierarchy")
    if ancestors:
        apply(database, payload, ancestors, CREATE_ANCESTORS)
    verified_graph = validated_entries(query(database, EXISTING_ENTRIES, bindings), official, source)
    if verified_graph != graph:
        raise ValueError("CDC code ancestors or their source links did not reconcile")
    # This leaves the two original G70.0 detail edges untouched.
    to_add = [eligible[pair] for pair in sorted(eligible.keys() - before.keys())]
    if to_add:
        apply(database, payload, to_add, CREATE)
    after_rows = query(database, EXISTING_RELATIONSHIPS, bindings)
    after = {(row["parent"], row["child"]): row["evidence"] for row in after_rows}
    if len(after) != len(after_rows) or after.keys() != eligible.keys():
        raise ValueError("CDC code-detail edge coverage did not reconcile")
    if any(after[pair] != props for pair, props in before.items()):
        raise ValueError("An existing CDC code-detail edge changed")
    for row in to_add:
        pair = row["parent"], row["child"]
        proof = {
            "method": METHOD, "source_id": source["id"], "source_file": ORDER_FILE,
            "source_sha256": source["sha256"], "release": RELEASE,
            "parent_source_line": row["parent_line"], "child_source_line": row["child_line"],
        }
        if after[pair] != proof:
            raise ValueError(f"Missing CDC row provenance for {pair}")
    return {
        "release": RELEASE, "source": source["id"], "officialEntries": len(official),
        "existingCodingEntries": len(existing), "addedEntries": len(ancestors), "eligiblePairs": len(eligible),
        "missingImmediateParent": sum(bool(row["parent"] and row["parent"] not in verified_graph)
                                      for row in verified_graph.values()),
        "preservedEdges": len(before), "addedEdges": len(to_add), "verifiedEdges": len(after),
    }
