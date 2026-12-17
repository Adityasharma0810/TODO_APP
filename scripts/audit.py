"""Report all advisories and fail high/critical CVSS findings or tool failures."""
import json
import subprocess
from cvss import CVSS3, CVSS4

result = subprocess.run(["cargo", "audit", "--file", "src-tauri/Cargo.lock", "--json"], stdout=subprocess.PIPE, check=False)
report = json.loads(result.stdout)
issues = report["vulnerabilities"]["list"]
if result.returncode and (result.returncode != 1 or not issues):
    raise SystemExit(result.returncode)
failed = False
for issue in issues:
    advisory = issue["advisory"]
    vector = advisory.get("cvss")
    score = (CVSS4 if vector.startswith("CVSS:4") else CVSS3)(vector).scores()[0] if vector else None
    print(advisory["id"], issue["package"]["name"], advisory["title"], score or "unrated")
    failed |= score is not None and score >= 7
for kind, warnings in (report.get("warnings") or {}).items():
    for warning in warnings:
        print(kind, warning["package"]["name"])
raise SystemExit(int(failed))
