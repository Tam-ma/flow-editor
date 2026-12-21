import { rollback, type Stamped } from "@flow-editor/core";
import { useCallback, useMemo, useState } from "react";
import { trapTab } from "../focus.ts";
import { failure } from "../host.ts";
import { useTyping } from "../typing.ts";
import type { Subject } from "./scope.ts";
import { listed } from "./words.ts";

/** Makes a new version with the content of an earlier one, and a note the person can change. */
export function RollbackDialog(props: {
  /** Its files have every text of the flow that is open too: their versions are taken. */
  subject: Subject;
  /** The version to go back to, and the file that holds it. */
  to: string;
  file: string | undefined;
  onCancel: () => void;
  /** Opens it; a reason when it cannot. */
  onMake: (made: Stamped<unknown>) => Promise<string | null>;
}) {
  const { subject, to, file, onCancel } = props;
  const { versions, catalog, part, files } = subject;
  const usual = `Goes back to ${to}`;
  const [note, setNote] = useState(usual);
  useTyping(note !== usual, "The rollback's changelog note");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const make = useCallback(
    (note: string) =>
      rollback<unknown>(versions, files, {
        to,
        catalog,
        note,
        ...(part === undefined ? {} : { part, ...(file === undefined ? {} : { file }) }),
      }),
    [versions, catalog, part, files, to, file],
  );
  // The note does not change which version it is, so it is put in once, at the end.
  const made = useMemo(() => {
    try {
      return make(usual);
    } catch (e) {
      return failure(e);
    }
  }, [make, usual]);
  const ok = typeof made === "string" ? null : made;
  const keeps = !ok || (versions.takesNote?.(ok.doc) ?? true);
  const problems = ok?.problems ?? [];
  return (
    <div className="dialog-backdrop">
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="back-title"
        onKeyDown={(e) => {
          trapTab(e);
          // Escape may also only end the composing of a character.
          if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          onCancel();
        }}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ok || busy) return;
          setBusy(true);
          try {
            setError(await props.onMake(note.trim() === usual ? ok : make(note.trim() || usual)));
          } catch (why) {
            setError(failure(why));
          }
          setBusy(false);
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
        {problems.length ? (
          <div className="error-note" role="alert" data-testid="back-problems">
            What {to} has does not fit any more, and you have to choose how to mend it once it is
            open:
            <ul>
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {!ok ? null : keeps ? (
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
          <button
            type="button"
            // biome-ignore lint/a11y/noAutofocus: with no note to write, the safe answer has it
            autoFocus={!ok || !keeps}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!ok || busy}>
            {ok ? `Make ${ok.version}` : "Make it"}
          </button>
        </div>
      </form>
    </div>
  );
}
