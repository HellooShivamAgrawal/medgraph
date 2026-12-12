"""Export the checked scorecard with readable units, no API access."""
import csv
import json
import io
from pathlib import Path
from tool_score import score

root=Path(__file__).resolve().parents[1]
report=json.loads((root/"demo/tool-evaluation.json").read_text())
rows=report["rows"]
assert len(rows)==report["total"] and score(report["questions"],rows)==report["scores"]
dest=root/"docs/tool-metrics.csv"
groups={"All":"" ,"Medicines":"M","Archive findings":"H","Pack catalog":"P"}
output=io.StringIO()
writer=csv.writer(output,lineterminator="\n")
fields="model backend n correct verified unknown abstained cited validCitations evidenceNeeded covered retrieved unsupported errors input output calls turns statements medianMs p95Ms medianDbMs p95DbMs usd usdPerVerified".split()
writer.writerow(["group",*fields,"accuracyPct","verificationPct","citationPrecisionPct","citationSetCoveragePct"])
def percent(x,n): return round(100*x/n,2) if n else ""
for group,prefix in groups.items():
    scores=score(report["questions"],[r for r in rows if r["id"].startswith(prefix)])
    for s in scores:
        writer.writerow([group,*[round(s[f],10) if type(s[f]) is float else s[f] for f in fields],
        percent(s["correct"],s["n"]),percent(s["verified"],s["n"]),percent(s["validCitations"],s["cited"]),percent(s["covered"],s["evidenceNeeded"])])
dest.write_text(output.getvalue())
print(dest.name,"32 summary rows")
