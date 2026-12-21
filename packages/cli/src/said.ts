import type { Issue } from "@flow-editor/core";

/** The source's own name for a problem, behind the editor's sentence; `--json` has all it said. */
export const said = (i: Issue): string => (i.rule === undefined ? "" : ` (${i.rule})`);
