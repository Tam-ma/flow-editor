import { useState } from "react";
import { trapTab } from "../focus.ts";
import { useTyping } from "../typing.ts";

export interface Choice {
  label: string;
  value: string;
  /** It replaces or drops something. */
  danger?: boolean;
  /** The one the dialog starts on. */
  first?: boolean;
}

export interface Question {
  /** Tells it from the ones asked before and after it. */
  id: number;
  title: string;
  body: string;
  /** What it is about, one below the other. */
  list?: string[];
  /** Left to right; Escape takes none of them. */
  choices: Choice[];
  answer: (value: string | null) => void;
}

/** Asks one question. Nothing behind it can be reached until it is answered. */
export function QuestionDialog(props: { question: Question }) {
  const q = props.question;
  return (
    <div className="dialog-backdrop">
      <div
        className="dialog question"
        role="dialog"
        aria-modal="true"
        aria-labelledby="q-title"
        aria-describedby="q-body"
        onKeyDown={(e) => {
          trapTab(e);
          if (e.key !== "Escape") return;
          e.preventDefault();
          q.answer(null);
        }}
      >
        <h2 id="q-title">{q.title}</h2>
        {/* A long list scrolls with the keyboard too. */}
        <div id="q-body" tabIndex={q.list ? 0 : undefined}>
          <p>{q.body}</p>
          {q.list ? (
            <ul>
              {q.list.map((line, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: two may read the same, and none moves
                <li key={i}>{line}</li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className="dialog-actions">
          {q.choices.map((c) => (
            <button
              key={c.value}
              type="button"
              // biome-ignore lint/a11y/noAutofocus: the safe answer has the focus
              autoFocus={c.first ?? false}
              className={c.danger ? "danger" : c.first ? "primary" : undefined}
              onClick={() => q.answer(c.value)}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Asks for the id of a copy of a flow, and the folder it goes in when there is a choice. */
export function DuplicateDialog(props: {
  what: string;
  currentId: string;
  taken: Set<string>;
  /** What happens to the copy. */
  hint: string;
  /** The folders a new flow may go in, and the one its original is in. */
  folders?: { names: string[]; current: string | null };
  /** Something else is asked first. */
  inert?: boolean;
  onCancel: () => void;
  onDuplicate: (id: string, folder: string | undefined) => Promise<string | null>;
}) {
  const names = props.folders?.names ?? [];
  const [id, setId] = useState(`${props.currentId}-copy`);
  useTyping(id !== `${props.currentId}-copy`, "The name of the copy");
  const [folder, setFolder] = useState(props.folders?.current ?? names[0]);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="dialog-backdrop" inert={props.inert}>
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dup-title"
        onKeyDown={(e) => {
          trapTab(e);
          if (e.key === "Escape" && !e.nativeEvent.isComposing) props.onCancel();
        }}
        onSubmit={async (e) => {
          e.preventDefault();
          const next = id.trim();
          if (props.taken.has(next)) {
            setError(`${next} is already a ${props.what} here, or open and not yet saved`);
            return;
          }
          setError(await props.onDuplicate(next, names.length > 1 ? folder : undefined));
        }}
      >
        <h2 id="dup-title">Duplicate {props.what}</h2>
        <p className="muted small">{props.hint}</p>
        <label htmlFor="dup-id">New {props.what} id</label>
        <input
          id="dup-id"
          className="mono"
          // biome-ignore lint/a11y/noAutofocus: the dialog asks for one thing
          autoFocus
          value={id}
          onChange={(e) => {
            setId(e.target.value);
            setError(null);
          }}
        />
        {names.length > 1 ? (
          <>
            <label htmlFor="dup-folder">Folder</label>
            <select id="dup-folder" value={folder} onChange={(e) => setFolder(e.target.value)}>
              {names.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </>
        ) : null}
        {error ? (
          <div className="error-note" role="alert">
            {error}
          </div>
        ) : null}
        <div className="dialog-actions">
          <button type="button" onClick={props.onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Duplicate
          </button>
        </div>
      </form>
    </div>
  );
}
