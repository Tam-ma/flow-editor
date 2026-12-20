"""Runs the stand-in for tools/check.py in its place, as if it were that file: for the test that asks the real
GitHub, where the repository's own check would build the products."""
import sys
from pathlib import Path

at = next((i for i, a in enumerate(sys.argv) if a.replace("\\", "/").endswith("tools/check.py")), None)
if at is None:
    sys.exit("only the check is stood in for")
sys.argv = sys.argv[at:]
own = Path(__file__).with_name("check.py")
exec(compile(own.read_text("utf-8"), str(own), "exec"), {"__name__": "__main__", "__file__": str(Path(sys.argv[0]).resolve())})
