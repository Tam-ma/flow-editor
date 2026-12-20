"""A stand-in for the flows repository's tools/check.py: the same options and report, and made-up rules.

A new file that says REFUSE has a problem; one that says PRODUCT fails the product's checks, PARTIAL makes the
report partial, SLOW takes a minute, and EXTRA writes a file nobody chose.
"""
import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ap = argparse.ArgumentParser()
ap.add_argument("--json", action="store_true")
ap.add_argument("--tooling", action="append", default=[])
a = ap.parse_args()
root = Path(__file__).resolve().parent.parent


def git(*args):
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, check=True).stdout.decode()


published = git("ls-tree", "-r", "--name-only", "refs/remotes/origin/main").split()
flows, problems, texts = [], [], ""
for path in git("ls-files", "-co", "--exclude-standard").split():
    if path.split("/")[0] not in ("shared", "local", "brain", "lite"):
        continue
    source, flow, name = path.split("/")
    text = (root / path).read_text("utf-8")
    new = path not in published
    flows.append({"source": source, "id": flow, "version": name[:-5], "path": path,
                  "state": "new" if new else "published", "sha256": ""})
    if new:
        texts += text
        if "REFUSE" in text:
            problems.append(f"{path}: refused, on purpose")
tooling = dict(t.partition("=")[::2] for t in a.tooling)
changed = {f["source"] for f in flows if f["state"] == "new"}
checks = []
for source in sorted(changed & {"brain", "lite"}):
    print(f"+ checks of {source} with {sorted(k for k in os.environ if 'TOKEN' in k)}", file=sys.stderr, flush=True)
    if "SLOW" in texts:
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
        (Path(os.environ["TMPDIR" if os.name != "nt" else "TEMP"]) / "child").write_text(str(child.pid))
        time.sleep(60)
    status = "not_run" if source not in tooling else "failed" if "PRODUCT" in texts else "passed"
    checks.append({"source": source, "repository": f"Tam-ma/{source}", "product": "main", "commit": "0" * 40,
                   "status": status})
if "EXTRA" in texts:
    (root / "extra.txt").write_text("x")
ok = not problems and all(c["status"] == "passed" for c in checks)
print(json.dumps({"report_version": 1, "ok": ok, "partial": "PARTIAL" in texts, "base": "origin/main",
                  "flows": flows, "problems": problems, "product_checks": checks}, indent=2))
sys.exit(0 if ok else 1)
