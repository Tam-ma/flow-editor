import type { HistoryRow } from "@flow-editor/core";
import { at, beforeOf, keyOf, nameOf, type Subject } from "./scope.ts";
import { doubtWords, listed, needWords, publishedWords } from "./words.ts";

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
  onCompare: (before: string, after: string) => void;
  onOpen: (version: string) => void;
  /** `file` is the one that holds the version. */
  onRollback: (version: string, file: string | undefined) => void;
}) {
  const { subject } = props;
  const { versions, rows, part } = subject;
  const { fileWord } = subject;
  const contentOf = (row: HistoryRow | undefined) => {
    const doc = row?.held[0]?.doc ?? null;
    return doc === null ? null : versions.content(doc, part);
  };
  const last = contentOf(rows.find((r) => !r.unsaved));
  return (
    <ol className="v-history" data-testid="history">
      {rows.map((row) => {
        const key = keyOf(row);
        const open = key === subject.open;
        const why = at(subject, key)?.why;
        const needs = needWords(row.needs);
        const doubt = doubtWords(row.needs);
        const before = beforeOf(subject, row);
        const back = !row.unsaved && last !== null && ![null, last].includes(contentOf(row));
        const name = row.unsaved ? "the open text" : nameOf(subject, row);
        const inFile = row.files.length
          ? `${fileWord}${row.files.length > 1 ? "s" : ""} ${listed(row.files)}`
          : "";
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
              {row.away ? <span className="v-tag warn">not in this checkout</span> : null}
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
              <span className="v-actions">
                {before && row.state === "here" && before.state === "here" ? (
                  <button
                    type="button"
                    aria-label={`What changed in ${name}`}
                    onClick={() => props.onCompare(keyOf(before), key)}
                  >
                    What changed
                  </button>
                ) : null}
                {open || row.away ? null : (
                  <button
                    type="button"
                    aria-label={`Open ${name}`}
                    onClick={() =>
                      props.onOpen(row.held.findLast((f) => !f.away)?.version ?? row.version)
                    }
                  >
                    Open
                  </button>
                )}
                {back ? (
                  <button
                    type="button"
                    aria-label={`Go back to ${name}`}
                    title={`Makes a new version with what ${row.version} has`}
                    onClick={() => props.onRollback(row.version, row.files[0])}
                  >
                    Go back…
                  </button>
                ) : null}
              </span>
            </div>
            {row.state === "unreadable" ? (
              <p className="v-why warn">
                {row.unsaved
                  ? "The open text does not parse."
                  : `${part === undefined ? "It" : `The ${inFile}`} cannot be read: ${why}.`}
              </p>
            ) : (
              <>
                <p className={row.note ? "v-note" : "v-note none"}>
                  {row.note ?? "No changelog note."}
                </p>
                <p className={row.enough === false ? "v-why warn" : "v-why"}>
                  {cameFrom(row)}
                  {row.rollbackOf ? ` It goes back to ${row.rollbackOf}.` : ""}
                  {part !== undefined && inFile ? ` It is in ${inFile}.` : ""}
                </p>
                {row.reused ? (
                  <p className="v-why warn">
                    {row.version} is in {fileWord} {row.reused} too, with other content: one of the
                    two needs a version of its own.
                  </p>
                ) : null}
                {doubt ? <p className="v-why warn">{doubt}</p> : null}
              </>
            )}
            {row.differs ? (
              <p className="v-why warn">
                The file in this checkout is not the published one: this is what was published.
              </p>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
