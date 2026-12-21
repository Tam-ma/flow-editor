import { type FlowGraph, issueNodeId, issueWords, type LocatedIssue } from "@flow-editor/core";
import { useLayoutEffect, useRef, useState } from "react";
import { type EngineChoice, engineLabel } from "../engines.ts";
import { type Message, problemsOf } from "../messages.ts";
import type { FilePart } from "../sources.ts";
import { MessageRows, PROBLEMS } from "./Messages.tsx";

/** The flow of the file an issue is in; none when it is about the file. */
export const partOf = (parts: readonly FilePart[], issue: LocatedIssue): number =>
  parts.findIndex((p) => issue.pointer === p.pointer || issue.pointer?.startsWith(`${p.pointer}/`));

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Whether any of an element is in view, inside every box around it that scrolls or clips. */
function inView(el: Element): boolean {
  const r = el.getBoundingClientRect();
  let top = 0;
  let bottom = window.innerHeight;
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (getComputedStyle(p).overflowY === "visible") continue;
    const box = p.getBoundingClientRect();
    top = Math.max(top, box.top);
    bottom = Math.min(bottom, box.bottom);
  }
  return r.height > 0 && r.bottom > top && r.top < bottom;
}

/** What a tool calls a problem: the code, the source's rule and what it said itself. */
function Details(props: { issue: LocatedIssue }) {
  const { code, rule, detail } = props.issue;
  return (
    <span className="details mono" data-testid="issue-details">
      {[code, rule, detail].filter(Boolean).join(" · ")}
    </span>
  );
}

/** Live validation: every problem of the current text, in plain words. Clicking one picks it. */
export function IssuesPanel(props: {
  issues: LocatedIssue[];
  graph: FlowGraph | null;
  stale: boolean;
  /** The flows the file holds, when it holds several: each issue says which one it is in. */
  parts?: readonly FilePart[];
  /** What the window has to say: every problem of it heads the list. */
  messages?: readonly Message[];
  /** The engine the problems are found for, when it is not the one in use today. */
  checkedFor?: EngineChoice;
  onPick: (issue: LocatedIssue) => void;
  /** Out of reach, behind a panel that is open over it. */
  inert?: boolean;
  /**
   * Whether the head of the list, where the messages are, is in view: "away" once it is scrolled
   * out of it, and nothing once the list is gone.
   */
  onSeen?: (seen: "seen" | "away" | undefined) => void;
}) {
  const rows = problemsOf(props.messages ?? []);
  const said = rows.length > 0;
  // What a message says already is not said again by a row of the flow's own.
  const covered = rows.flatMap((m) => (m.covers ? [m.covers] : []));
  const isCovered = (i: LocatedIssue) =>
    covered.some((c) => (typeof c === "function" ? c(i) : i.code === c && !i.rule));
  const issues = covered.length ? props.issues.filter((i) => !isCovered(i)) : props.issues;
  const list = useRef<HTMLUListElement>(null);
  const { onSeen } = props;
  // Measured before it is painted, so nothing above the work shows for a moment what the list
  // says; then watched as it scrolls.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the head of the list is watched anew when it changes
  useLayoutEffect(() => {
    if (!onSeen) return;
    const head = list.current?.firstElementChild;
    if (!head || typeof IntersectionObserver === "undefined") {
      onSeen("seen");
      return;
    }
    onSeen(inView(head) ? "seen" : "away");
    const seen = new IntersectionObserver(([e]) => onSeen(e?.isIntersecting ? "seen" : "away"));
    seen.observe(head);
    return () => seen.disconnect();
  }, [onSeen, said, rows[0]?.key]);
  // Gone with the list.
  useLayoutEffect(() => () => onSeen?.(undefined), [onSeen]);
  /** The codes are shown: what a tool, or a person asking about it, calls each problem. */
  const [details, setDetails] = useState(false);
  // Every row counts, the messages' too.
  const errors =
    issues.filter((i) => i.severity === "error").length +
    rows.filter((m) => m.level === "error").length;
  const warnings =
    issues.filter((i) => i.severity === "warning").length +
    rows.filter((m) => m.level === "warn").length;
  return (
    <section
      className={issues.length ? "issues" : said ? "issues messages-only" : "issues none"}
      aria-label="Problems"
      data-testid="issues"
      id={PROBLEMS}
      tabIndex={-1}
      inert={props.inert}
    >
      <header className="issues-head">
        <h3>Problems</h3>
        <span className={errors ? "counts has-errors" : "counts"} data-testid="issue-counts">
          {plural(errors, "error")} · {plural(warnings, "warning")}
        </span>
        {props.checkedFor ? (
          <span className="checked-for" data-testid="checked-for">
            {`Checked for ${engineLabel(props.checkedFor).replace(/^Engine/, "engine")}`}
          </span>
        ) : null}
        {props.stale ? (
          <span className="stale-note">
            The JSON does not parse: the graph shows the last version that parsed.
          </span>
        ) : null}
        {issues.length ? (
          <button
            type="button"
            className="link details-toggle"
            aria-pressed={details}
            title="Show what each problem is called by the checks, for asking about it"
            onClick={() => setDetails((d) => !d)}
          >
            Details
          </button>
        ) : null}
      </header>
      {issues.length === 0 && !said ? (
        <div className="issues-empty">No problems: every check passes.</div>
      ) : (
        <ul className="issue-list" ref={list}>
          {said ? <MessageRows messages={props.messages ?? []} all /> : null}
          {issues.map((issue, n) => {
            const node = issueNodeId(issue, props.graph);
            const part = props.parts?.[partOf(props.parts, issue)]?.id;
            const place = issue.line !== undefined ? `${issue.line}:${issue.column ?? 1}` : "";
            const words = issueWords(issue);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: issues have no identity
              <li key={n}>
                <button
                  type="button"
                  className={`issue ${issue.severity}`}
                  aria-label={`Problem: ${words}${part ? `, in ${part}` : ""}${place ? `, at line ${place}` : ""}: ${issue.message}`}
                  onClick={() => props.onPick(issue)}
                >
                  <span className={`sev ${issue.severity}`} aria-hidden />
                  <span className="msg">
                    <strong className="what">{words}</strong> {issue.message}
                    {details ? <Details issue={issue} /> : null}
                  </span>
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
