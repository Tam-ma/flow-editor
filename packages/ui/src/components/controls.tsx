import { stableStringify } from "@flow-editor/core";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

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

/** Short words that are written in capitals. */
const CAPITALS: Readonly<Record<string, string>> = {
  json: "JSON",
  id: "ID",
  url: "URL",
  ttl: "TTL",
};

/** A name as a flow's JSON has it, such as `max_depth` or `stateJson`, in words: "Max depth". */
export function nameWords(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[_\-\s.]+/)
    .filter(Boolean)
    .map((w) => CAPITALS[w.toLowerCase()] ?? w.toLowerCase());
  const text = words.join(" ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : name;
}

/** The name the flow's JSON has, under a field that is named in words. */
export function RawName(props: { name: string }) {
  return (
    <span className="raw-name mono" title="The name in the flow's JSON">
      {props.name}
    </span>
  );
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
  integer?: boolean;
  min?: number;
  placeholder?: string;
  label?: string;
}) {
  const parse = (s: string): { ok: true; value: number | undefined } | { ok: false } => {
    if (s.trim() === "") return props.optional ? { ok: true, value: undefined } : { ok: false };
    const n = Number(s);
    if (!Number.isFinite(n) || (props.integer && !Number.isInteger(n))) return { ok: false };
    return { ok: true, value: n };
  };
  const [draft, setDraft] = useDraft(props.value, (v) => (v === undefined ? "" : String(v)), parse);
  return (
    <input
      id={props.id}
      type="number"
      inputMode="numeric"
      aria-label={props.label}
      value={draft}
      min={props.min}
      step={props.integer ? 1 : "any"}
      placeholder={props.placeholder}
      onChange={(e) => {
        setDraft(e.target.value);
        const p = parse(e.target.value);
        if (p.ok && p.value !== props.value) props.onChange(p.value);
      }}
      onBlur={() => setDraft(props.value === undefined ? "" : String(props.value))}
    />
  );
}

/** A text box written on every keystroke; empty removes the value when `optional`, on blur. */
export function TextInput(props: {
  id: string;
  value: string | undefined;
  onChange: (v: string | undefined) => void;
  optional?: boolean;
  multiline?: boolean;
  placeholder?: string;
  label?: string;
  mono?: boolean;
}) {
  const common = {
    id: props.id,
    "aria-label": props.label,
    value: props.value ?? "",
    placeholder: props.placeholder,
    className: props.mono ? "mono" : undefined,
    onBlur: () => {
      if (props.optional && props.value === "") props.onChange(undefined);
    },
  };
  return props.multiline ? (
    <textarea {...common} rows={4} onChange={(e) => props.onChange(e.target.value)} />
  ) : (
    <input {...common} type="text" onChange={(e) => props.onChange(e.target.value)} />
  );
}

/** A condition: one line of text, wrapped in a box that grows to show all of it. */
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
        if (e.key === "Enter") e.preventDefault();
      }}
      onChange={(e) => props.onChange(e.target.value.replace(/\s*[\r\n]+\s*/g, " "))}
      onBlur={() => {
        if (props.optional && props.value === "") props.onChange(undefined);
      }}
    />
  );
}

/** A list of strings, one per line. */
export function LinesInput(props: {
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

/** Free JSON, written when it parses. */
export function JsonInput(props: {
  id: string;
  value: unknown;
  onChange: (v: unknown) => void;
  label?: string;
  rows?: number;
}) {
  const parse = (s: string): { ok: true; value: unknown } | { ok: false } => {
    try {
      return { ok: true, value: JSON.parse(s) };
    } catch {
      return { ok: false };
    }
  };
  const [draft, setDraft] = useDraft(
    props.value,
    (v) => (v === undefined ? "" : JSON.stringify(v, null, 1).replace(/\n\s*/g, " ")),
    parse,
  );
  const bad = !parse(draft).ok && draft.trim() !== "";
  return (
    <textarea
      id={props.id}
      aria-label={props.label}
      aria-invalid={bad}
      className={bad ? "mono bad" : "mono"}
      rows={props.rows ?? 2}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        const p = parse(e.target.value);
        if (p.ok) props.onChange(p.value);
      }}
    />
  );
}

/** A step id box: renames on Enter or when it loses focus. */
export function IdInput(props: { id: string; value: string; onCommit: (v: string) => boolean }) {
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
 * into the list when the box loses focus or on Enter; the box then shows the list as kept.
 */
export function ListInput(props: {
  id: string;
  value: string[];
  onCommit: (v: string[]) => void;
  placeholder?: string;
  label?: string;
}) {
  const shown = props.value.join(", ");
  const [draft, setDraft] = useState(shown);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setDraft(shown);
  }, [shown, editing]);
  const commit = () => {
    setEditing(false);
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
