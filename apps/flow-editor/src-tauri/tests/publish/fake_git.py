"""Git, which notes in `calls` what it is asked for over the network, next to what the stand-in for `gh` is."""
import json
import os
import subprocess
import sys
from pathlib import Path

from shared_file import read, stand_still

home, git, args = Path(sys.argv[1]), sys.argv[2], sys.argv[3:]
if any(a in ("push", "fetch", "ls-remote") for a in args):
    with (home / "calls").open("a", encoding="utf-8") as f:
        f.write(json.dumps(["git", *args]) + "\n")
    stand_still(home, "pause", lambda text: text in args)
    # Somebody else sends the very same just before.
    if "push" in args and (home / "twice").exists():
        subprocess.run([git, *args], capture_output=True)
    # It works, and what git says of it arrives otherwise.
    says = read(home / "push-says") if "push" in args else None
    if says is not None:
        subprocess.run([git, *args], capture_output=True)
        sys.stdout.write(says.replace("TO", args[-1]))
        sys.exit(0)
# The same for what is asked about a branch.
says = read(home / "ls-remote-says") if "ls-remote" in args else None
if says is not None:
    sys.stdout.write(says.replace("TO", args[-1]))
    sys.exit(0)
# The time of every commit.
date = read(home / "date")
if date is not None:
    os.environ.update(GIT_AUTHOR_DATE=date, GIT_COMMITTER_DATE=date)
sys.exit(subprocess.run([git, *args]).returncode)
