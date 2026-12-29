"""A stand-in for the flows repository's tools/check.py: the same options and report, and made-up rules.

A new file that says REFUSE has a problem; one that says PRODUCT fails the product's checks, PARTIAL makes the
report partial, SLOW takes a minute, EXTRA writes a file nobody chose, OTHERBYTES is reported as if it had other
contents, OTHERCOMMIT as checked with another commit of the product, ODDSTATUS as something that is neither passed
nor failed, and of SILENT no product check is told of. NOTRELEASED and NOTMAIN leave out one of the two, ODDNAME gives
the main one a name that nobody knows, and ONEMORE tells of a third. Like the real one, it clones the product
from the folder it is given, and checks out the commits by itself.
"""
import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ap = argparse.ArgumentParser()
ap.add_argument("--json", action="store_true")
ap.add_argument("--tooling", action="append", default=[])
root = Path(__file__).resolve().parent.parent
if (root / "tools/knows-branch").exists():
    ap.add_argument("--branch")
if (root / "tools/no-help").exists() and "--help" in sys.argv:
    sys.exit(3)
a = ap.parse_args()


def git(*args, at=root):
    return subprocess.run(["git", "-C", str(at), *args], capture_output=True, check=True).stdout.decode()


def sha(file):
    data = file.read_bytes()
    return hashlib.sha256(data + (b" " if b"OTHERBYTES" in data else b"")).hexdigest()


published = git("ls-tree", "-r", "--name-only", "refs/remotes/origin/main").split()
flows, problems, texts = [], [], ""
for path in git("ls-files", "-co", "--exclude-standard").split():
    if path.split("/")[0] not in ("shared", "local", "brain", "lite"):
        continue
    source, flow, name = path.split("/")
    text = (root / path).read_text("utf-8")
    new = path not in published
    flows.append({"source": source, "id": flow, "version": name[:-5], "path": path,
                  "state": "new" if new else "published", "sha256": sha(root / path)})
    if new:
        texts += text
        if "REFUSE" in text:
            problems.append(f"{path}: refused, on purpose")
if getattr(a, "branch", None):
    problems.append(f"{a.branch} was looked at, on purpose")
tooling = dict(t.partition("=")[::2] for t in a.tooling)
layout = json.loads((root / "flows.json").read_text("utf-8"))
changed = {f["source"] for f in flows if f["state"] == "new"}
checks = []
for source in sorted(changed & {"brain", "lite"}):
    print(f"+ checks of {source} with {sorted(k for k in os.environ if 'TOKEN' in k)}", file=sys.stderr, flush=True)
    if "SLOW" in texts:
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
        (Path(os.environ["TMPDIR" if os.name != "nt" else "TEMP"]) / "child").write_text(str(child.pid))
        time.sleep(60)
    print("fatal: https://someone:hunter2@example.invalid/x was not read", file=sys.stderr)
    tool = layout["sources"][source]["tooling"]
    todo = [("released", tool["released"])]
    if source in tooling:
        main = git("rev-parse", "refs/remotes/origin/main", at=tooling[source]).strip()
        # As the real one: a main that is the released commit is checked once.
        todo = [("main", main)] if main == tool["released"] else [*todo, ("main", main)]
    for product, commit in todo:
        status = "not_run"
        if source in tooling:
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
                git("clone", "-q", "--no-checkout", tooling[source], tmp + "/product")
                git("checkout", "-q", "--detach", commit, at=tmp + "/product")
            status = "failed" if "PRODUCT" in texts else "odd" if "ODDSTATUS" in texts else "passed"
        checks.append({"source": source, "repository": tool["repository"], "product": product,
                       "commit": "0" * 40 if "OTHERCOMMIT" in texts else commit, "status": status})
if "EXTRA" in texts:
    (root / "extra.txt").write_text("x")
if "SILENT" in texts:
    checks = []
if "NOTRELEASED" in texts:
    checks = [c for c in checks if c["product"] != "released"]
if "NOTMAIN" in texts:
    checks = [c for c in checks if c["product"] != "main"]
if "ODDNAME" in texts:
    checks = [{**c, "product": "newest"} if c["product"] == "main" else c for c in checks]
if "ONEMORE" in texts:
    checks.append({**checks[-1], "product": "newest"})
ok = not problems and all(c["status"] in ("passed", "odd") for c in checks)
print(json.dumps({"report_version": 1, "ok": ok, "partial": "PARTIAL" in texts, "base": "origin/main",
                  "flows": flows, "problems": problems, "product_checks": checks}, indent=2))
sys.exit(0 if ok else 1)
