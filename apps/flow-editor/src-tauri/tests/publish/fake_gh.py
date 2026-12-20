"""A stand-in for `gh` in the tests: answers from the folder it is given, and notes each call there.

It knows only the calls the editor makes. Anything else fails, so a test sees a new one.
"""
import json
import subprocess
import sys
from pathlib import Path

home, args = Path(sys.argv[1]), sys.argv[2:]
with (home / "calls").open("a", encoding="utf-8") as f:
    f.write(json.dumps(args) + "\n")
REPO = "repos/Tam-ma/flows"


def read(name, default):
    file = home / name
    return json.loads(file.read_text("utf-8")) if file.exists() else default


def fail(message, code=1):
    print(message, file=sys.stderr)
    sys.exit(code)


if args[:2] == ["api", "user"]:
    if (home / "signed-out").exists():
        fail("To get started with GitHub CLI, please run:  gh auth login", 4)
    print(read("login", "someone"))
elif args[:2] == ["api", REPO]:
    print(json.dumps(read("repo", {"name": "Tam-ma/flows", "push": True})))
elif args[0] == "api" and args[1].startswith(REPO + "/pulls?"):
    if (home / "no-answer").exists():
        fail("connection reset")
    only = [{"number": p["number"], "html_url": p["html_url"], "head": p["head"]["sha"]} for p in read("pulls", [])]
    print(json.dumps(only))
elif args[:4] == ["api", "--method", "POST", REPO + "/pulls"]:
    body = json.loads(Path(args[args.index("--input") + 1]).read_text("utf-8"))
    (home / "opened").write_text(json.dumps(body), "utf-8")
    pull = {"number": 7, "html_url": "https://github.com/Tam-ma/flows/pull/7", "head": {"sha": body["head"]}}
    if (home / "refuses").exists():
        fail("gh: Validation Failed (HTTP 422)")
    if (home / "loses-answer").exists():
        hub = home.parent / "hub/Tam-ma/flows.git"
        sha = subprocess.run(["git", "-C", str(hub), "rev-parse", body["head"]], capture_output=True, check=True)
        pull["head"]["sha"] = sha.stdout.decode().strip()
        (home / "pulls").write_text(json.dumps([pull]), "utf-8")
        fail("connection reset")
    print(json.dumps(pull))
elif args[:2] == ["api", "graphql"]:
    none = {"nodes": [], "pageInfo": {"hasNextPage": False, "endCursor": None}}
    print(json.dumps(read("graphql", {"data": {"repository": {"open": none}}})))
elif args[0] == "api" and "/actions/workflows/deploy.yml/runs?" in args[1]:
    print(json.dumps(read("runs", {"workflow_runs": []})))
elif args[:2] == ["run", "download"]:
    if not (home / "report").exists():
        fail("no artifact matches any of the names or patterns provided")
    to = Path(args[args.index("--dir") + 1])
    (to / "flow-deploy-report.json").write_bytes((home / "report").read_bytes())
else:
    fail(f"the stand-in for gh does not know {args}")
