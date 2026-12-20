"""A stand-in for the coding agents: `claude` or `codex`, by its second argument. No model is asked.

It answers what is in `answer`, or that it read every file and found nothing. An answer of one word does something
else: SLOW starts a child and takes a minute, TOOL uses a tool first, MUCH writes without an end, NONE ends without
an answer, EXIT fails after a good answer.
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

home, kind, args = Path(sys.argv[1]), sys.argv[2], sys.argv[3:]


def say(**event):
    print(json.dumps(event), flush=True)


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
elif args == ["features", "list"]:
    print("shell_tool   stable   true\nhooks   stable   true\nmade_up   stable   true\nold_one   removed   false")
elif args == ["debug", "models"]:
    print(json.dumps({"models": [{"slug": "made-up-2", "visibility": "list", "priority": 2},
                                 {"slug": "made-up-0", "visibility": "hide", "priority": 0},
                                 {"slug": "made-up-1", "visibility": "list", "priority": 1}]}))
else:
    asked = sys.stdin.buffer.read().decode("utf-8")
    with (home / "reviews").open("a", encoding="utf-8") as f:
        f.write(json.dumps({"kind": kind, "args": args, "asked": asked, "here": os.listdir("."),
                            "env": sorted(os.environ)}) + "\n")
    data = json.loads(asked)
    file = home / "answer"
    answer = file.read_text("utf-8") if file.exists() else json.dumps(
        {"files": [f["path"] for f in data["flows"]], "findings": []})
    word = answer if answer in ("SLOW", "TOOL", "MUCH", "NONE", "EXIT", "LOUD") else ""
    if word:
        answer = json.dumps({"files": [f["path"] for f in data["flows"]], "findings": []})
    if word == "SLOW":
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
        (home / "child").write_text(str(child.pid))
        time.sleep(60)
    if word == "MUCH":
        while True:
            say(type="assistant", text="x" * 100_000)
    try:
        structured = json.loads(answer)
    except ValueError:
        structured = None
    if kind == "claude":
        tools = ["StructuredOutput"] + (["Bash"] if word == "TOOL" else [])
        servers = [{"name": "made-up", "status": "connected"}] if word == "LOUD" else []
        say(type="system", subtype="init", tools=tools, mcp_servers=servers, model="made-up-1")
        say(type="assistant", message={"model": "made-up-1", "content": []})
        if word != "NONE":
            say(type="result", subtype="success", is_error=False, result=answer, structured_output=structured)
    else:
        say(type="thread.started", thread_id="t")
        say(type="item.completed", item={"id": "i0", "type": "error", "message": "a warning", "severity": "warning"})
        if word in ("TOOL", "LOUD"):
            say(type="item.completed", item={"id": "i1", "type": "tool_call", "tool": "exec"})
        if word != "NONE":
            say(type="item.completed", item={"id": "i2", "type": "agent_message", "text": answer})
            say(type="turn.completed", usage={})
    sys.exit(3 if word == "EXIT" else 0)
