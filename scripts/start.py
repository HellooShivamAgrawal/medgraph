"""Verify the portable graph, then start MedGraph without downloading research datasets."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess

from fetch_sources import ROOT, digest, fetch_relate


def executable():
    supplied = os.environ.get("RELATE_BIN")
    if not supplied:
        return fetch_relate()
    found = shutil.which(os.path.expanduser(supplied))
    if not found:
        raise ValueError(f"RELATE_BIN is not an executable: {supplied}")
    return Path(found).resolve()


def check():
    folder = ROOT / "starter"
    database = folder / "medgraph.rl"
    artifact = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))["artifact"]
    if (artifact["file"] != database.name or artifact["total_bytes"] != database.stat().st_size
            or digest(database) != artifact["sha256"]):
        raise ValueError("Starter checksum mismatch. Restore starter/medgraph.rl and starter/manifest.json together.")
    binary = executable()

    def read(filename):
        output = subprocess.check_output([
            str(binary), "query", "--database", str(database), "--read-only", "--mode", "json",
            "--max-rows", "0", "--timeout", "30s",
        ], input=(ROOT / "queries" / filename).read_bytes(), env={**os.environ, "RELATE_TELEMETRY": "off"})
        return json.loads(output)["data"]

    records = read("negative-evidence.cypher")
    expected = {"ORPHA:79276": ("yes", [286464], []), "ORPHA:79273": ("no", [], [286439]),
                "ORPHA:56": ("missing", [], [])}
    if len(records) != 3 or {r["source"]: (r["fever"], r["positiveLines"], r["negativeLines"])
                             for r in records} != expected:
        raise ValueError("The three Orphanet records did not retain their distinct fever annotations.")
    rows = read("interview-trace.cypher")
    if not any(row.get("origin") == "ORPHA:589" and row.get("hpo") == "HP:0000651"
               and row.get("mondo") == "MONDO:0009688" for row in rows):
        raise ValueError("Interview trace did not connect diplopia to myasthenia gravis through ORPHA:589.")
    print(f"Verified starter SHA-256 {artifact['sha256']}, three fever states and trace through ORPHA:589.", flush=True)
    return binary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check the starter and exit without starting Node")
    args = parser.parse_args()
    binary = check()
    if not args.check:
        os.chdir(ROOT)
        os.execvpe("node", ["node", "demo/server.mjs", "--starter"], {**os.environ, "RELATE_BIN": str(binary)})


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        raise SystemExit(f"MedGraph startup failed: {error}") from None
