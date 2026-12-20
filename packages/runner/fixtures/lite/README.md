# Recorded runs of Lite's runner

Output of `tamma-brain-flows run` (tamma-brain `232bfe4`) on the made-up `sample-pack` of
`packages/source-lite/fixtures`. No real flow is in them. What was changed afterwards: the run ids,
the times, and the `brief`, which is the gateway's own text and is left out.

| File | Run |
| --- | --- |
| `dry-run.jsonl` | `dry-run`, `paper-plane` 1.1.1 |
| `sandbox.jsonl` | `sandbox`: `fly` fails once, `show` needs an approval, and it is denied |
| `paused-aborted.jsonl` | breakpoints on `fold` and `judge`: `step`, `resume`, `abort` |
| `stopped-early.jsonl` | `dry-run` with `--max-steps 3` |
| `children.jsonl` | `dry-run` of `many-planes` (1.0.0, as a v2 pack), which starts two children |
| `replay-same.jsonl` | `replay` of `sandbox.jsonl` on the same version |
| `replay-differs.jsonl` | the same on an edited pack, where `fly` goes back to `fold` |
