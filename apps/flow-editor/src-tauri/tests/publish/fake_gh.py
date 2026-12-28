"""A stand-in for `gh` in the tests: answers from the folder it is given, and notes each call there.

It knows only the calls the editor makes. Anything else fails, so a test sees a new one.
"""
import json
import subprocess
import sys
import time
from pathlib import Path

home, args = Path(sys.argv[1]), sys.argv[2:]
with (home / "calls").open("a", encoding="utf-8") as f:
    f.write(json.dumps(args) + "\n")
REPO = "repos/Tam-ma/flows"


def read(name, default):
    file = home / name
    return json.loads(file.read_text("utf-8")) if file.exists() else default


def hub(*args):
    at = str(home.parent / "hub/Tam-ma/flows.git")
    who = ["-c", "user.name=GitHub", "-c", "user.email=noreply@example.invalid"]
    out = subprocess.run(["git", "-C", at, *who, *args], capture_output=True, check=True)
    return out.stdout.decode().strip()


def pause():
    """Waits where `pause` says, for as long as it does."""
    file = home / "pause"
    while file.exists() and any(file.read_text("utf-8") in a for a in args):
        (home / "paused").touch()
        time.sleep(0.01)


def whose(body):
    """What says that a pull request is the app's own; `pull` and `pulls` can say something else."""
    return {"author": "someone", "from": "Tam-ma/flows", "body": body}


def fail(message, code=1):
    print(message, file=sys.stderr)
    sys.exit(code)


if args[:2] == ["api", "user"]:
    if (home / "signed-out").exists():
        fail("To get started with GitHub CLI, please run:  gh auth login", 4)
    pause()
    login = read("login", "someone")
    print(json.dumps({"login": login, "id": 1 if login == "someone" else 2}))
elif args[:2] == ["api", REPO]:
    print(json.dumps(read("repo", {"name": "Tam-ma/flows", "push": True})))
elif args[0] == "api" and args[1].startswith(REPO + "/pulls?"):
    if (home / "no-answer").exists():
        fail("connection reset")
    ours = whose(read("opened", {}).get("body"))
    only = [{"number": p["number"], "html_url": p["html_url"], "head": p["head"]["sha"],
             **{k: p.get(k, ours[k]) for k in ours}} for p in read("pulls", [])]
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
elif args[:2] == ["api", "graphql"] and "pullRequest(number" in args[3]:
    merged = read("merged", None)
    head = hub("rev-parse", read("opened", {})["head"])
    ours = whose(read("opened", {})["body"])
    all_checks = read("checks", {})
    nodes = all_checks.get(head, all_checks.get("*", []))
    rollup = {"contexts": {"nodes": nodes, "pageInfo": {"hasNextPage": False}}} if nodes else None
    pull = {"state": "MERGED" if merged else "OPEN", "isDraft": False, "baseRefName": "main", "headRefOid": head,
            "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": None,
            "mergeCommit": merged and {"oid": merged},
            "reviewThreads": {"nodes": [], "pageInfo": {"hasNextPage": False}},
            "author": {"login": ours["author"]}, "body": ours["body"], "headRefName": read("opened", {})["head"],
            "isCrossRepository": False, "headRepository": {"nameWithOwner": ours["from"]},
            "commits": {"nodes": [{"commit": {"oid": head, "statusCheckRollup": rollup}}]}}
    print(json.dumps({"data": {"repository": {"main": {"target": {"oid": hub("rev-parse", "main")}}, "pullRequest": {**pull, **read("pull", {})}}}}))
elif args[:4] == ["api", "--method", "PATCH", REPO + "/pulls/7"] and "state=closed" in args:
    if (home / "refuses-close").exists():
        fail("gh: Validation Failed (HTTP 422)")
    (home / "pull").write_text(json.dumps({**read("pull", {}), "state": "CLOSED"}), "utf-8")
    print(json.dumps({"number": 7, "state": "closed"}))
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
