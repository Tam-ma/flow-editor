"""A stand-in for `gh` in the tests: answers from the folder it is given, and notes each call there.

It knows only the calls the editor makes. Anything else fails, and so does every call once a pull
request was asked for: both are noted in `forbidden`, which no test may leave behind.
"""
import json
import subprocess
import sys
from pathlib import Path

from shared_file import read as text_of, stand_still

home, args = Path(sys.argv[1]), sys.argv[2:]
with (home / "calls").open("a", encoding="utf-8") as f:
    f.write(json.dumps(args) + "\n")
REPO = "repos/Tam-ma/flows"


def read(name, default):
    text = text_of(home / name)
    return default if text is None else json.loads(text)


def hub(*args):
    at = str(home.parent / "hub/Tam-ma/flows.git")
    who = ["-c", "user.name=GitHub", "-c", "user.email=noreply@example.invalid"]
    out = subprocess.run(["git", "-C", at, *who, *args], capture_output=True, check=True)
    return out.stdout.decode().strip()


def pause():
    """Waits where `pause` says, for as long as it does."""
    stand_still(home, "pause", lambda text: any(text in a for a in args))


def number(login):
    """The number of an account. Another one may get its name, when `number` says so."""
    return read("number", 1 if login == "someone" else 2)


def fail(message, code=1):
    print(message, file=sys.stderr)
    sys.exit(code)


def forbidden(why):
    with (home / "forbidden").open("a", encoding="utf-8") as f:
        f.write(f"{why}: {args}\n")
    fail(f"the stand-in for gh refuses, {why}: {args}")


if (home / "opened").exists():
    forbidden("a pull request was asked for already")
if args[:2] == ["api", "user"]:
    if (home / "signed-out").exists():
        fail("To get started with GitHub CLI, please run:  gh auth login", 4)
    pause()
    login = read("login", "someone")
    print(json.dumps({"login": login, "id": number(login)}))
elif args[:2] == ["api", REPO]:
    print(json.dumps(read("repo", {"name": "Tam-ma/flows", "push": True})))
elif args[0] == "api" and args[1].startswith(REPO + "/pulls?state=open&"):
    print(json.dumps([{"base": {"ref": "main"}, **p} for p in read("pulls", [])]))
elif args[:4] == ["api", "--method", "POST", REPO + "/pulls"]:
    pause()
    if args[4:] != ["--input", "-"]:
        forbidden("what is sent is in no file")
    body = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    (home / "opened").write_text(json.dumps(body), "utf-8")
    # As GitHub answers, with more in it than is read.
    pull = {"number": 7, "html_url": "https://github.com/Tam-ma/flows/pull/7", "state": "open"}
    pull["head"] = {"ref": body["head"], "sha": hub("rev-parse", body["head"])}
    login = read("login", "someone")
    pull["user"] = {"login": login, "id": number(login)}
    # What went wrong counts, whatever else is in the answer.
    refuses, says = text_of(home / "refuses"), text_of(home / "says")
    if refuses is not None:
        print(json.dumps(pull) if says is None else says)
        fail(refuses or "gh: Validation Failed (HTTP 422)")
    if says is not None:
        print(says)
    else:
        print(json.dumps({**pull, **read("opens", {})}))
elif args[:2] == ["api", "graphql"] and not args[3].startswith("query=query"):
    forbidden("the editor only asks")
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
    forbidden("it is not known")
