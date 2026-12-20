import { parseJson, stableStringify } from "@flow-editor/core";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { WORDS } from "./fieldWords.ts";

/**
 * Text the owner is typing, kept apart from the document until it means something: a value
 * that does not parse yet stays in the box and is not written. When the document changes from
 * elsewhere (undo, the JSON view), the box follows.
 */
function useDraft<T>(
  value: T,
  format: (v: T) => string,
  parse: (s: string) => { ok: true; value: T } | { ok: false },
) {
  const [draft, setDraft] = useState(() => format(value));
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the document only when it changes
  useEffect(() => {
    const p = parse(draft);
    if (!p.ok || stableStringify(p.value) !== stableStringify(value)) setDraft(format(value));
  }, [stableStringify(value)]);
  return [draft, setDraft] as const;
}

export function Field(props: {
  label: string;
  id: string;
  hint?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  invalid?: boolean;
  testId?: string;
}) {
  return (
    <div className={props.invalid ? "field invalid" : "field"} data-testid={props.testId}>
      <div className="field-head">
        <label htmlFor={props.id}>{props.label}</label>
        {props.aside}
      </div>
      {props.children}
      {props.hint ? <div className="field-hint">{props.hint}</div> : null}
    </div>
  );
}

export function useFieldId(): string {
  return useId();
}

/** A number box. Empty removes the value when `optional`; otherwise it waits for a number. */
export function NumberInput(props: {
  id: string;
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  optional?: boolean;
  integer?: boolean | undefined;
  min?: number | undefined;
  max?: number | undefined;
  placeholder?: string;
  label?: string;
  /** How the file writes the number, when that is known: `30.0` is not 30 to every reader. */
  written?: string | undefined;
}) {
  const box = useRef<HTMLInputElement>(null);
  const { value, written } = props;
  const shown = value === undefined ? "" : (written ?? String(value));
  const parse = (s: string): { ok: true; value: number | undefined } | { ok: false } => {
    if (s.trim() === "") return props.optional ? { ok: true, value: undefined } : { ok: false };
    const n = Number(s);
    if (!Number.isFinite(n) || (props.integer && !Number.isInteger(n))) return { ok: false };
    return { ok: true, value: n };
  };
  const [draft, setDraft] = useDraft(value, () => shown, parse);
  // The same number may come to be written in another way, but not under the person's hands.
  useEffect(() => {
    if (document.activeElement !== box.current) setDraft(shown);
  }, [shown, setDraft]);
  return (
    <input
      ref={box}
      id={props.id}
      type="number"
      inputMode="numeric"
      aria-label={props.label}
      value={draft}
      min={props.min}
      max={props.max}
      step={props.integer ? 1 : "any"}
      placeholder={props.placeholder}
      onChange={(e) => {
        setDraft(e.target.value);
        const p = parse(e.target.value);
        const other = written !== undefined && e.target.value !== written;
        if (p.ok && (p.value !== value || other)) props.onChange(p.value);
      }}
      onBlur={() => setDraft(shown)}
    />
  );
}

const BREAK = /[\r\n]/;

/** Whether the person changed a box since they entered it: passing one changes nothing. */
function useTyped(leave: () => void) {
  const typed = useRef(false);
  return {
    onFocus: () => {
      typed.current = false;
    },
    typing: () => {
      typed.current = true;
    },
    onBlur: () => {
      if (typed.current) leave();
      typed.current = false;
    },
  };
}

/**
 * A text box written on every keystroke; when `optional`, one that the person emptied takes the
 * value away on blur. A box of one line would drop the line breaks of a text that has some, so
 * such a text gets a larger one, for as long as the person is in it.
 */
export function TextInput(props: {
  id: string;
  value: string | undefined;
  onChange: (v: string | undefined) => void;
  optional?: boolean;
  multiline?: boolean | undefined;
  placeholder?: string | undefined;
  label?: string;
  mono?: boolean | undefined;
  /** Offered while typing. */
  suggest?: readonly string[] | undefined;
}) {
  const offered = useId();
  const { onFocus, typing, onBlur } = useTyped(() => {
    if (props.optional && props.value === "") props.onChange(undefined);
  });
  const lines = BREAK.test(props.value ?? "");
  const [large, setLarge] = useState(lines);
  if (lines && !large) setLarge(true);
  const change = (text: string) => {
    typing();
    props.onChange(text);
  };
  const common = {
    id: props.id,
    "aria-label": props.label,
    value: props.value ?? "",
    placeholder: props.placeholder,
    className: props.mono ? "mono" : undefined,
    onFocus,
    onBlur: () => {
      onBlur();
      setLarge(lines);
    },
  };
  return props.multiline || lines || large ? (
    <textarea {...common} rows={4} onChange={(e) => change(e.target.value)} />
  ) : (
    <>
      <input
        {...common}
        type="text"
        list={props.suggest ? offered : undefined}
        onChange={(e) => change(e.target.value)}
      />
      {props.suggest ? (
        <datalist id={offered}>
          {props.suggest.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      ) : null}
    </>
  );
}

/**
 * A condition: one line of text, wrapped in a box that grows to show all of it. One that has line
 * breaks in the file keeps them.
 */
export function ConditionInput(props: {
  id: string;
  value: string | undefined;
  onChange: (v: string | undefined) => void;
  optional?: boolean;
  label?: string;
  placeholder?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const value = props.value ?? "";
  const lines = BREAK.test(value);
  const { onFocus, typing, onBlur } = useTyped(() => {
    if (props.optional && props.value === "") props.onChange(undefined);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: grows with the text
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const grow = () => {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
    };
    grow();
    // It has no size while the inspector is closed, and wraps anew when its width changes.
    let width = el.clientWidth;
    const seen = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      grow();
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [value]);
  return (
    <textarea
      ref={ref}
      id={props.id}
      aria-label={props.label}
      className="mono condition"
      rows={1}
      spellCheck={false}
      placeholder={props.placeholder}
      value={value}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !lines) e.preventDefault();
      }}
      onFocus={onFocus}
      onChange={(e) => {
        typing();
        const text = e.target.value;
        props.onChange(lines ? text : text.replace(/\s*[\r\n]+\s*/g, " "));
      }}
      onBlur={onBlur}
    />
  );
}

const texts = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

/** Whether a box with a line for each text shows a value as it is. */
export const showsLines = (v: unknown): v is string[] =>
  texts(v) && v.every((x) => x.trim() !== "" && !BREAK.test(x));

/** A list of strings, one per line; as JSON when lines would show another list. */
export function LinesInput(props: {
  id: string;
  value: unknown;
  onChange: (v: unknown) => void;
  label?: string;
}) {
  const value = props.value ?? [];
  return showsLines(value) ? <LinesBox {...props} value={value} /> : <JsonInput {...props} />;
}

function LinesBox(props: {
  id: string;
  value: string[];
  onChange: (v: string[]) => void;
  label?: string;
}) {
  const parse = (s: string) => ({
    ok: true as const,
    value: s.split("\n").filter((l) => l.trim() !== ""),
  });
  const [draft, setDraft] = useDraft(props.value, (v) => v.join("\n"), parse);
  return (
    <textarea
      id={props.id}
      aria-label={props.label}
      className="mono"
      rows={Math.min(Math.max(props.value.length, 2), 6)}
      value={draft}
      placeholder="one per line"
      onChange={(e) => {
        setDraft(e.target.value);
        props.onChange(parse(e.target.value).value);
      }}
    />
  );
}

/**
 * A text that is written when the person leaves the box, if `wrong` finds nothing in it. While it
 * is typed, nothing that depends on the value takes the box away.
 */
export function LateText(props: {
  id: string;
  label?: string | undefined;
  value: string;
  /** Why the text cannot be written, or undefined. */
  wrong: (text: string) => string | undefined;
  onCommit: (text: string) => void;
}) {
  const [draft, setDraft] = useState(props.value);
  useEffect(() => setDraft(props.value), [props.value]);
  const why = draft === props.value ? undefined : props.wrong(draft);
  return (
    <>
      <textarea
        id={props.id}
        aria-label={props.label}
        aria-invalid={why !== undefined}
        className={why ? "mono bad" : "mono"}
        rows={Math.min(Math.max(2, draft.split("\n").length), 8)}
        value={draft}
        spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft !== props.value && why === undefined) props.onCommit(draft);
        }}
      />
      {why ? (
        <div className="field-hint warn-text" role="status">
          {why}
        </div>
      ) : null}
    </>
  );
}

/** Any value as JSON. Nothing in the box takes the value away. */
export function JsonInput(props: {
  id: string;
  value: unknown;
  onChange: (v: unknown) => void;
  label?: string | undefined;
}) {
  const shown =
    props.value === undefined ? "" : JSON.stringify(props.value, null, 1).replace(/\n\s*/g, " ");
  return (
    <LateText
      id={props.id}
      label={props.label}
      value={shown}
      wrong={(text) => (text.trim() && parseJson(text).issues.length ? WORDS.badJson : undefined)}
      onCommit={(text) => props.onChange(text.trim() ? parseJson(text).value : undefined)}
    />
  );
}

/** A box for a name that others go by, such as a step's id: it renames on Enter or when left. */
export function IdInput(props: {
  id?: string;
  label?: string;
  /** The `datalist` with what is offered while typing. */
  list?: string | undefined;
  value: string;
  onCommit: (v: string) => boolean;
}) {
  const [draft, setDraft] = useState(props.value);
  useEffect(() => setDraft(props.value), [props.value]);
  const commit = () => {
    if (draft === props.value) return;
    if (!props.onCommit(draft)) setDraft(draft);
  };
  return (
    <input
      id={props.id}
      type="text"
      className="mono"
      aria-label={props.label}
      list={props.list}
      data-until-left
      value={draft}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        // These keys may also only end the composing of a character.
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setDraft(props.value);
      }}
    />
  );
}

const splitList = (s: string) =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * A comma-separated list of names. What is typed stays as typed (commas and all) and is split
 * into the list when the box loses focus or on Enter; the box then shows the list as kept. A list
 * with a name that commas cannot show is there as JSON.
 */
export function ListInput(props: ListProps) {
  const { id, label, value, onCommit } = props;
  const shown = splitList(value.join(", "));
  if (shown.length === value.length && shown.every((x, i) => x === value[i])) {
    return <ListBox {...props} />;
  }
  return (
    <JsonInput
      id={id}
      {...(label === undefined ? {} : { label })}
      value={value}
      onChange={(v) => texts(v) && onCommit(v)}
    />
  );
}

interface ListProps {
  id: string;
  value: string[];
  onCommit: (v: string[]) => void;
  placeholder?: string;
  label?: string;
}

function ListBox(props: ListProps) {
  const shown = props.value.join(", ");
  const [draft, setDraft] = useState(shown);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setDraft(shown);
  }, [shown, editing]);
  const commit = () => {
    setEditing(false);
    if (draft === shown) return;
    const list = splitList(draft);
    if (stableStringify(list) !== stableStringify(props.value)) props.onCommit(list);
    setDraft(list.join(", "));
  };
  return (
    <input
      id={props.id}
      type="text"
      className="mono"
      aria-label={props.label}
      placeholder={props.placeholder}
      value={draft}
      onFocus={() => setEditing(true)}
      onChange={(e) => {
        setEditing(true);
        setDraft(e.target.value);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") commit();
        if (e.key === "Escape") {
          setDraft(shown);
          setEditing(false);
        }
      }}
    />
  );
}
