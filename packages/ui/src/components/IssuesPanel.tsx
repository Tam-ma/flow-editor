import { type FlowGraph, issueNodeId, type LocatedIssue } from "@flow-editor/core";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Live validation: every issue of the current text. Clicking one picks it. */
export function IssuesPanel(props: {
  issues: LocatedIssue[];
  graph: FlowGraph | null;
  stale: boolean;
  onPick: (issue: LocatedIssue) => void;
}) {
  const errors = props.issues.filter((i) => i.severity === "error").length;
  const warnings = props.issues.filter((i) => i.severity === "warning").length;
  return (
    <section
      className={props.issues.length ? "issues" : "issues none"}
      aria-label="Issues"
      data-testid="issues"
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
      {props.issues.length === 0 ? (
        <div className="issues-empty">No issues: every check passes.</div>
      ) : (
        <ul className="issue-list">
          {props.issues.map((issue, n) => {
            const node = issueNodeId(issue, props.graph);
            const place = issue.line !== undefined ? `${issue.line}:${issue.column ?? 1}` : "";
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: issues have no identity
              <li key={n}>
                <button
                  type="button"
                  className={`issue ${issue.severity}`}
                  aria-label={`Issue ${issue.code}${place ? ` at line ${place}` : ""}: ${issue.message}`}
                  onClick={() => props.onPick(issue)}
                >
                  <span className={`sev ${issue.severity}`} aria-hidden />
                  <span className="code">{issue.code}</span>
                  <span className="msg">{issue.message}</span>
                  <span className="where mono">{node ?? ""}</span>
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
