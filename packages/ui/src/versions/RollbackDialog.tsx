import { rollback, type Stamped } from "@flow-editor/core";
import { useMemo, useState } from "react";
import { failure } from "../host.ts";
import { at, type Subject } from "./scope.ts";
import { listed } from "./words.ts";

/** Makes a new version with the content of an earlier one, and a note the person can change. */
export function RollbackDialog(props: {
  subject: Subject;
  /** The version to go back to. */
  to: string;
  /** Versions that are taken though they have no file here. */
  taken: readonly string[];
  onCancel: () => void;
  /** Opens it; a reason when it cannot. */
  onMake: (made: Stamped<unknown>) => Promise<string | null>;
}) {
  const { subject, to, taken } = props;
  const { versions, catalog, part, files } = subject;
  const [note, setNote] = useState(`Goes back to ${to}`);
  const [error, setError] = useState<string | null>(null);
  const made = useMemo(() => {
    const saved = files.filter((f) => !f.unsaved);
    const options = { to, catalog, taken, note: note.trim() || `Goes back to ${to}` };
    try {
      return rollback<unknown>(versions, saved, { ...options, ...(part ? { part } : {}) });
    } catch (e) {
      return failure(e);
    }
  }, [versions, catalog, part, files, to, taken, note]);
  const ok = typeof made === "string" ? null : made;
  const old = at(subject, to)?.doc ?? null;
  const keeps = old === null || (versions.takesNote?.(old) ?? true);
  return (
    <div className="dialog-backdrop">
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="back-title"
        onKeyDown={(e) => e.key === "Escape" && props.onCancel()}
        onSubmit={async (e) => {
          e.preventDefault();
          if (ok) setError(await props.onMake(ok));
        }}
      >
        <h2 id="back-title">
          Go back to {part ? `${part} ` : ""}
          {to}
        </h2>
        {ok ? (
          <p>
            Makes {listed(ok.raised)} with what {to} has. From the newest version that is a{" "}
            {ok.bump} step: {ok.reasons.slice(0, 3).join("; ")}
            {ok.reasons.length > 3 ? `, and ${ok.reasons.length - 3} more` : ""}. No file that is
            there changes.
          </p>
        ) : (
          <div className="error-note" role="alert">
            It cannot go back: {made as string}.
          </div>
        )}
        {keeps ? (
          <>
            <label htmlFor="back-note">Changelog note</label>
            <textarea
              id="back-note"
              rows={3}
              // biome-ignore lint/a11y/noAutofocus: the dialog asks for one thing
              autoFocus
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </>
        ) : (
          <p className="muted small">A file like {to}'s has no place for a note.</p>
        )}
        {error ? (
          <div className="error-note" role="alert">
            {error}
          </div>
        ) : null}
        <div className="dialog-actions">
          <button type="button" onClick={props.onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!ok}>
            {ok ? `Make ${ok.version}` : "Make it"}
          </button>
        </div>
      </form>
    </div>
  );
}
