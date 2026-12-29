"""A stand-in for the coding agents: `claude` or `codex`, by its second argument. No model is asked.

It answers what is in `answer`, or that it read every file and found nothing. An answer of one word does something
else: SLOW starts a child and takes a minute, TOOL uses a tool first, MUCH writes without an end, SHOUT writes 9 MB
for a person and then answers, NONE ends without an answer, NOISE writes a line that is no event, TWICE answers twice, EXIT fails after
a good answer, HOLD leaves a program behind that keeps the output for a minute, unless it is ended (`child`). With a file `part` it reads only the start of what it is asked, closes its input, and goes on as if the
text in `part` were all of it.

It gives back the `end` of what it is asked, when that has one and the answer says nothing of its own there.
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

from shared_file import read, stand_still

home, kind, args = Path(sys.argv[1]), sys.argv[2], sys.argv[3:]


def say(**event):
    print(json.dumps(event), flush=True)


def answers(event, raw):
    """An event with the answer in it, letter by letter."""
    print(json.dumps(event).replace('"ANSWER"', raw), flush=True)


def ended(answer, end):
    """The answer with this `end`, and else letter by letter as it is."""
    if end is None or not answer.startswith("{") or '"end"' in answer:
        return answer
    return answer.replace("{", '{"end": ' + json.dumps(end) + ("" if answer == "{}" else ", "), 1)


def signed_in():
    return not (home / f"{kind}-signed-out").exists()


if args == ["--version"]:
    print("9.8.7 (Claude Code)" if kind == "claude" else "codex-cli 9.8.7")
elif args == ["auth", "status", "--json"]:
    print(json.dumps({"loggedIn": signed_in(), "email": "someone@example.invalid"}, indent=2))
    sys.exit(0 if signed_in() else 1)
elif args == ["login", "status"]:
    print("Logged in" if signed_in() else "Not logged in", file=sys.stderr)
    sys.exit(0 if signed_in() else 1)
elif args == ["features", "list"] and (home / "no-features").exists():
    print("made_up   stable   true")
elif args == ["features", "list"]:
    print("shell_tool   stable   true\nhooks   stable   true\nmade_up   stable   true\nold_one   removed   false")
elif args == ["debug", "models"]:
    # With a file `new-model` there is a better one as soon as something was reviewed.
    new = (home / "new-model").exists() and (home / "reviews").exists()
    better = [{"slug": "made-up-3", "visibility": "list", "priority": 0}] if new else []
    print(json.dumps({"models": better + [{"slug": "made-up-2", "visibility": "list", "priority": 2},
                                 {"slug": "made-up-0", "visibility": "hide", "priority": 0},
                                 {"slug": "made-up-1", "visibility": "list", "priority": 1}]}))
else:
    asked = read(home / "part")
    if asked is None:
        asked = sys.stdin.buffer.read().decode("utf-8")
    else:
        os.read(0, 1000)
        os.close(0)
    with (home / "reviews").open("a", encoding="utf-8") as f:
        f.write(json.dumps({"kind": kind, "args": args, "asked": asked, "here": os.listdir("."),
                            "env": sorted(os.environ)}) + "\n")
    # The one of these that was asked first is held, and those of other editors go on.
    first = len((home / "reviews").read_text("utf-8").splitlines()) == 1
    if first:
        stand_still(home, "agent-pause", may_be_empty=True)
    data = json.loads(asked)
    if (home / "edits").exists():
        for f in data["flows"]:
            file = home.parent / "checkout" / f["path"]
            file.write_text(file.read_text("utf-8").replace("fine", "edited"), "utf-8")
    answer = read(home / "answer")
    if answer is None:
        answer = json.dumps({"files": [f["path"] for f in data["flows"]], "findings": []})
    word = answer if answer in ("SLOW", "TOOL", "MUCH", "SHOUT", "NONE", "NOISE", "TWICE", "EXIT", "LOUD", "HOLD") else ""
    if word:
        answer = json.dumps({"files": [f["path"] for f in data["flows"]], "findings": []})
    answer = ended(answer, data.get("end"))
    if word == "SLOW":
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
        (home / "child").write_text(str(child.pid))
        time.sleep(60)
    if word == "MUCH":
        while True:
            say(type="assistant", text="x" * 100_000)
    for _ in range(90 if word == "SHOUT" else 0):
        print("x" * 100_000, file=sys.stderr, flush=True)
        time.sleep(0.01)
    if word == "NOISE":
        print('{"type": "item.completed", "item": {"type": "tool_')
    if word == "EXIT":
        print("error: made-up complaint of the agent", file=sys.stderr)
    try:
        json.loads(answer)
        structured = answer
    except ValueError:
        structured = "null"
    if kind == "claude":
        tools = ["StructuredOutput"] + (["Bash"] if word == "TOOL" else [])
        servers = [{"name": "made-up", "status": "connected"}] if word == "LOUD" else []
        say(type="system", subtype="init", tools=tools, mcp_servers=servers, model="made-up-1")
        say(type="assistant", message={"model": "made-up-1", "content": []})
        if word != "NONE":
            end = {"type": "result", "subtype": "success", "is_error": False, "structured_output": "ANSWER"}
            for _ in range(2 if word == "TWICE" else 1):
                answers(end, structured)
    else:
        say(type="thread.started", thread_id="t")
        say(type="item.completed", item={"id": "i0", "type": "error", "message": "a warning", "severity": "warning"})
        if word in ("TOOL", "LOUD"):
            say(type="item.completed", item={"id": "i1", "type": "tool_call", "tool": "exec"})
        if word != "NONE":
            for _ in range(2 if word == "TWICE" else 1):
                say(type="item.completed", item={"id": "i2", "type": "agent_message", "text": answer})
            say(type="turn.completed", usage={})
    if word == "HOLD":
        late = {"type": "result", "subtype": "error", "is_error": True} if kind == "claude" else {"type": "turn.failed"}
        script = "import sys, time; time.sleep(60); print(sys.argv[1], flush=True)"
        child = subprocess.Popen([sys.executable, "-c", script, json.dumps(late)], stdin=subprocess.DEVNULL,
                                 start_new_session=True)
        (home / "child").write_text(str(child.pid))
    sys.exit(3 if word == "EXIT" else 0)
