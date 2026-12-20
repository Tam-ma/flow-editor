import { type FlowGraph, issueNodeId, type LocatedIssue } from "@flow-editor/core";
import type { Message } from "../messages.ts";
import type { FilePart } from "../sources.ts";
import { MessageRows, PROBLEMS } from "./Messages.tsx";

/** The flow of the file an issue is in; none when it is about the file. */
export const partOf = (parts: readonly FilePart[], issue: LocatedIssue): number =>
  parts.findIndex((p) => issue.pointer === p.pointer || issue.pointer?.startsWith(`${p.pointer}/`));

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Live validation: every issue of the current text. Clicking one picks it. */
export function IssuesPanel(props: {
  issues: LocatedIssue[];
  graph: FlowGraph | null;
  stale: boolean;
  /** The flows the file holds, when it holds several: each issue says which one it is in. */
  parts?: readonly FilePart[];
  /** What the window has to say: the first is above the work, the others head the list. */
  messages?: readonly Message[];
  onPick: (issue: LocatedIssue) => void;
}) {
  const said = (props.messages?.length ?? 0) > 1;
  const errors = props.issues.filter((i) => i.severity === "error").length;
  const warnings = props.issues.filter((i) => i.severity === "warning").length;
  return (
    <section
      className={props.issues.length ? "issues" : "issues none"}
      aria-label="Issues"
      data-testid="issues"
      id={PROBLEMS}
      tabIndex={-1}
    >
      <header className="issues-head">
        <h3>Issues</h3>
        <span className={errors ? "counts has-errors" : "counts"} data-testid="issue-counts">
          {plural(errors, "error")} · {plural(warnings, "warning")}
        </span>
        {props.stale ? (
          <span className="stale-note">
            The JSON does not parse: the graph shows the last version that parsed.
          </span>
        ) : null}
      </header>
      {props.issues.length === 0 && !said ? (
        <div className="issues-empty">No issues: every check passes.</div>
      ) : (
        <ul className="issue-list">
          {said ? <MessageRows messages={props.messages ?? []} /> : null}
          {props.issues.map((issue, n) => {
            const node = issueNodeId(issue, props.graph);
            const part = props.parts?.[partOf(props.parts, issue)]?.id;
            const place = issue.line !== undefined ? `${issue.line}:${issue.column ?? 1}` : "";
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: issues have no identity
              <li key={n}>
                <button
                  type="button"
                  className={`issue ${issue.severity}`}
                  aria-label={`Issue ${issue.code}${part ? ` in ${part}` : ""}${place ? ` at line ${place}` : ""}: ${issue.message}`}
                  onClick={() => props.onPick(issue)}
                >
                  <span className={`sev ${issue.severity}`} aria-hidden />
                  <span className="code">{issue.code}</span>
                  <span className="msg">{issue.message}</span>
                  <span className="where mono">{[part, node].filter(Boolean).join(" · ")}</span>
                  <span className="place mono">{place}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
