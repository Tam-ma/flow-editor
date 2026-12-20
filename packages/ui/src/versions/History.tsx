import type { HistoryRow } from "@flow-editor/core";
import { at, keyOf, type Subject } from "./scope.ts";
import { listed, needWords, publishedWords } from "./words.ts";

/** The most reasons a row shows; the comparison has them all. */
const MOST = 3;

function cameFrom(row: HistoryRow): string {
  if (row.before === undefined) return "The first version there is here.";
  const all = row.reasons ?? [];
  const more = all.length - MOST;
  const why = [...all.slice(0, MOST), ...(more > 0 ? [`${more} more`] : [])].join("; ");
  if (row.enough === false) {
    return `From ${row.before}. This change needs a ${row.needed} version: ${why}.`;
  }
  return why ? `From ${row.before}: ${why}.` : `From ${row.before}.`;
}

/** Every version, newest first. */
export function History(props: {
  subject: Subject;
  /** What the file is called, when a flow in it has versions of its own. */
  fileWord: string;
  onCompare: (before: string, after: string) => void;
  onOpen: (version: string) => void;
  onRollback: (version: string) => void;
}) {
  const { subject } = props;
  const { versions, rows, part } = subject;
  const newest = rows.find((r) => !r.unsaved && r.state === "here");
  const contentOf = (row: HistoryRow) => {
    const doc = at(subject, keyOf(row))?.doc ?? null;
    return doc === null ? null : versions.content(doc, part);
  };
  const last = newest ? contentOf(newest) : null;
  return (
    <ol className="v-history" data-testid="history">
      {rows.map((row) => {
        const key = keyOf(row);
        const open = key === subject.open;
        const why = at(subject, key)?.why;
        const needs = needWords(row.needs);
        const before = rows.find((r) => !r.unsaved && r.version === row.before);
        const back = !row.unsaved && row.state === "here" && contentOf(row) !== last;
        return (
          <li
            key={key}
            className={open ? "v-row open" : "v-row"}
            data-version={key}
            aria-current={open ? "true" : undefined}
          >
            <div className="v-row-head">
              <strong className="mono v-number">{row.version}</strong>
              {row.unsaved ? (
                <span className="v-tag warn">not saved</span>
              ) : (
                <span className={row.published ? "v-tag ok" : "v-tag"}>
                  {publishedWords(row.published)}
                </span>
              )}
              {row.took && row.took !== "none" ? (
                <span className={`v-tag bump ${row.took}`}>{row.took}</span>
              ) : null}
              {needs ? (
                <span
                  className="v-needs"
                  title={
                    row.needs?.every((n) => n.declared)
                      ? "What it says it needs"
                      : "It does not say: this is the lowest that has what it uses"
                  }
                >
                  needs {needs}
                </span>
              ) : null}
              {open ? <span className="v-open">open</span> : null}
              <span className="spacer" />
              {row.state === "missing" ? null : (
                <span className="v-actions">
                  {before && row.state === "here" && before.state === "here" ? (
                    <button
                      type="button"
                      aria-label={`What changed in ${row.unsaved ? "the open text" : row.version}`}
                      onClick={() => props.onCompare(keyOf(before), key)}
                    >
                      What changed
                    </button>
                  ) : null}
                  {open ? null : (
                    <button
                      type="button"
                      aria-label={`Open ${row.version}`}
                      onClick={() => props.onOpen(row.files.at(-1) ?? row.version)}
                    >
                      Open
                    </button>
                  )}
                  {back ? (
                    <button
                      type="button"
                      aria-label={`Go back to ${row.version}`}
                      title={`Makes a new version with what ${row.version} has`}
                      onClick={() => props.onRollback(row.version)}
                    >
                      Go back…
                    </button>
                  ) : null}
                </span>
              )}
            </div>
            {row.state === "missing" ? (
              <p className="v-why">
                On origin/main, but not in this checkout: update the checkout.
              </p>
            ) : row.state === "unreadable" ? (
              <p className="v-why warn">
                {row.unsaved ? "The open text does not parse." : `It cannot be read: ${why}.`}
              </p>
            ) : (
              <>
                <p className={row.note ? "v-note" : "v-note none"}>
                  {row.note ?? "No changelog note."}
                </p>
                <p className={row.enough === false ? "v-why warn" : "v-why"}>
                  {cameFrom(row)}
                  {row.rollbackOf ? ` It goes back to ${row.rollbackOf}.` : ""}
                  {part !== undefined && row.files.length
                    ? ` It is in ${props.fileWord}${row.files.length > 1 ? "s" : ""} ${listed(row.files)}.`
                    : ""}
                </p>
              </>
            )}
          </li>
        );
      })}
    </ol>
  );
}
