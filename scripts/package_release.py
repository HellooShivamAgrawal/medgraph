"""Build the judge-facing starter archive without copying history or research stores."""
import json
from hashlib import sha256
from pathlib import Path, PurePosixPath
import posixpath
import re
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "data/derived/MedGraph-starter.zip"
INCLUDE = (
    "deploy/README.md", "deploy/graph.mjs", "deploy/netlify.toml", "deploy/prepare.py", "deploy/stage.sh",
    ".gitignore", "README.md", "requirements.txt",
    "starter/medgraph.rl", "starter/manifest.json", "starter/SOURCES.md",
    "demo/*.mjs", "demo/*.json", "demo/public/*.js", "demo/public/*.html",
    "demo/public/*.css", "demo/public/*.svg",
    "docs/demo/live.svg", "docs/demo/watch.svg",
    "docs/DEMO.md", "docs/RUN.md", "docs/demo/features.png", "docs/demo/cover-mobile.png", "docs/demo/cypher.png",
    "docs/demo/index.html", "docs/demo/medgraph.srt",
    "docs/case-workspace.md", "docs/lookup-benchmark.md", "docs/language-challenge.md",
    "docs/path-evaluation.md", "docs/storage-evaluation.md", "docs/grounding-evaluation.md", "docs/tool-study.md",
    "data/curated/tool-protocol.json", "data/curated/tool-freeze.json", "docs/tool-metrics.csv",
    "docs/clinical-studies.md", "docs/clinical-metrics.csv",
    "data/curated/clinical-cases.json", "data/curated/clinical-protocol.json", "data/curated/diagnostic-protocol.json",
    "docs/wikidata-audit.md", "docs/research-build.md", "docs/interview-evaluation.md",
    "queries/*.cypher", "scripts/*.py", "scripts/*.sh", "scripts/*.swift", "scripts/*.mjs",
    "data/curated/clinical-guidance-2026-12-10.json", "data/curated/label-release.json",
    "data/curated/wikidata-ids.json", "data/curated/wikidata-ids.tsv.gz",
    "data/curated/identity-revisions.json", "data/curated/identity-labels.json",
    "data/curated/medicine-v1.json", "data/curated/packs/sources.json",
)
# Keep archived reports referenced by the offline docs, without serving them in the app.
OMIT = {"demo/public/medicine.js", "demo/public/practice.js"}


def data_hash(value):
    return sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def portable_tool_report(files, path, protocol_path):
    # Keep the exact FDA excerpts and Orphanet rows. Other research passages
    # are represented by their source pointers in the teaching copy.
    report = json.loads(files[path])
    protocol = json.loads(files[protocol_path])
    planned = {(model, backend, q["id"]) for model in protocol["models"]
               for backend in protocol["backends"] for q in report["questions"]}
    observed = {(row["model"], row["backend"], row["id"]) for row in report["rows"]}
    if (data_hash(report["questions"]) != protocol["questionHash"]
            or len(report["rows"]) != report["total"] or len(planned) != report["total"]
            or observed != planned or any(report.get(key) != value for key, value in protocol.items())):
        raise ValueError(f"Incomplete or inconsistent scored study: {path}")
    for key, doc in report["docs"].items():
        if key.startswith("P") or (key.startswith("H") and "ORPHA:" not in doc["locator"]):
            doc.update(subject="Pack listing" if key.startswith("P") else "Phenotype archive",
                       record="Research source", text="See the source locator for this research record.")
    report["portableReport"] = {"passageHash": data_hash(report["docs"])}
    files[path] = json.dumps(report, ensure_ascii=False, separators=(",", ":")).encode()


def check_diagnostic_report(files):
    path = "demo/diagnostic-evaluation.json"
    report = json.loads(files[path])
    protocol = json.loads(files["data/curated/diagnostic-protocol.json"])
    data = {key: report[key] for key in ("steps", "cases", "labels", "source", "datasetHash", "queries", "code")}
    planned = {(model, arm, case["id"]) for model in protocol["models"]
               for arm in protocol["arms"] for case in data["cases"]}
    observed = {(row["model"], row["arm"], row["id"]) for row in report["rows"]}
    if (len(data["cases"]) != 100 or len(planned) != 800 or len(report["rows"]) != len(planned)
            or observed != planned or report["protocol"] != protocol or data_hash(data) != protocol["dataset"]):
        raise ValueError(f"Incomplete or inconsistent scored study: {path}")


def release_files():
    files = {}
    for pattern in INCLUDE:
        matches = list(ROOT.glob(pattern))
        if not matches:
            raise ValueError(f"Missing release input: {pattern}")
        for path in matches:
            key = path.relative_to(ROOT).as_posix()
            if key in OMIT:
                continue
            if path.is_symlink() or not path.is_file() or ROOT not in path.resolve().parents:
                raise ValueError(f"Unsafe path: {key}")
            files[key] = path.read_bytes()
    portable_tool_report(files, "demo/tool-evaluation.json", "data/curated/tool-protocol.json")
    portable_tool_report(files, "demo/clinical-evaluation.json", "data/curated/clinical-protocol.json")
    check_diagnostic_report(files)
    manifest = json.loads(files["starter/manifest.json"])["artifact"]
    if sha256(files["starter/medgraph.rl"]).hexdigest() != manifest["sha256"]:
        raise ValueError("Starter graph does not match the manifest")
    for key, blob in files.items():
        if PurePosixPath(key).suffix in {".png", ".rl", ".gz"}:
            continue
        if re.search(rb"/Users/[^ /]+/|chatgpt\.com/share/|trycloudflare\.com|BEGIN [A-Z ]*PRIVATE KEY|sk-or-v1-[a-f0-9]{48,}", blob):
            raise ValueError(f"Unexpected local reference in {key}")
        if not key.endswith(".md"):
            continue
        for link in re.findall(r"\]\(([^)#]+)", blob.decode()):
            if "://" not in link and posixpath.normpath(posixpath.join(posixpath.dirname(key),link)) not in files:
                raise ValueError(f"Missing local link in {key}: {link}")
    return files


def main():
    files = release_files()
    DEST.parent.mkdir(exist_ok=True, parents=True)
    with ZipFile(DEST, "w") as archive:
        for name, blob in sorted(files.items()):
            info = ZipInfo("MedGraph/" + name, (2026, 12, 11, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (0o100755 if name.endswith(".sh") else 0o100644) << 16
            archive.writestr(info, blob, compress_type=ZIP_DEFLATED, compresslevel=7)
    print(f"{DEST} · {len(files)} files · {DEST.stat().st_size:,} bytes")
    print("SHA-256",sha256(DEST.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
