import type { SourceId } from "@flow-editor/core";
import type { EditorState } from "./store.ts";

/**
 * What to say after a save of a flow that Desktop refuses. Unfinished work can always be saved, so
 * the save is where the person learns that it does not run yet. Undefined when all is well, and
 * when the text has changed since `saved` was written.
 */
export function leftToFix(
  source: SourceId,
  state: Pick<EditorState<unknown>, "text" | "issues">,
  saved: string,
): string | undefined {
  if (source !== "desktop" || state.text !== saved) return undefined;
  const n = state.issues.filter((i) => i.severity === "error").length;
  if (!n) return undefined;
  return `Desktop can't run this flow until ${n} ${n === 1 ? "problem is" : "problems are"} fixed.`;
}
