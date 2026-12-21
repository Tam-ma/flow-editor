import {
  bestUnit,
  exactIn,
  fieldTitle,
  inexactIn,
  notExact,
  parseJson,
  readTime,
  type StoredUnit,
  stableStringify,
  storedWord,
  type TimeUnit,
  timeText,
  unitsFor,
  writtenValue,
} from "@flow-editor/core";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTyping } from "../typing.ts";
import { WORDS } from "./fieldWords.ts";

/** What the field a control is in says about it: its error and its hint, by their ids. */
const FieldNotes = createContext<{ ids?: string; invalid?: boolean } | null>(null);

/** Gives the controls inside nothing of the field around them: a group has fields of its own. */
export const OwnNotes = (props: {
  children: ReactNode;
  ids?: string | undefined;
  invalid?: boolean;
}) => (
  <FieldNotes.Provider
    value={props.ids || props.invalid ? { ids: props.ids, invalid: props.invalid } : null}
  >
    {props.children}
  </FieldNotes.Provider>
);

/**
 * The attributes that tie a control to what is said under it: its own words (`own`) and those of
 * its field, so that a screen reader reads them with it.
 */
export function useNotes(own?: string, wrong?: boolean) {
  const field = useContext(FieldNotes);
  const ids = [own, field?.ids].filter(Boolean).join(" ");
  return {
    "aria-describedby": ids || undefined,
    "aria-invalid": wrong || field?.invalid ? true : undefined,
  };
}

/** What is wrong, under what it is about. */
export const FieldError = (props: { id: string; text: ReactNode; testId?: string | undefined }) => (
  <div className="loosened" role="status" id={props.id} data-testid={props.testId}>
    {props.text}
  </div>
);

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
  useTyping(draft !== format(value));
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the document only when it changes
  useEffect(() => {
    const p = parse(draft);
    if (!p.ok || stableStringify(p.value) !== stableStringify(value)) setDraft(format(value));
  }, [stableStringify(value)]);
  return [draft, setDraft] as const;
}

/**
 * A name as a flow's JSON has it, such as `max_depth` or `stateJson`, in words, as its field is
 * titled: "Max depth", "State", and a time by what it is, "Run time limit".
 */
export const nameWords = (name: string): string => fieldTitle(name);

/** The tooltip on a title in words: the name the flow's JSON has, where it says something more. */
export const tipOf = (name: string | undefined, label: string): string | undefined =>
  name && name !== label ? name : undefined;

/**
 * A labelled control. What is wrong with it (`error`) is said under it, so that fields side by side
 * stay level, and before its hint; both are tied to the control.
 */
export function Field(props: {
  label: string;
  /** The name the flow's JSON gives it: only in a tooltip on its title, as that is in words. */
  name?: string | undefined;
  id: string;
  hint?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  invalid?: boolean;
  testId?: string;
  error?: ReactNode;
  errorTestId?: string | undefined;
}) {
  const base = useId();
  const error = props.error ? `${base}-error` : undefined;
  const hint = props.hint ? `${base}-hint` : undefined;
  const wrong = Boolean(props.error) || props.invalid;
  return (
    <div className={wrong ? "field invalid" : "field"} data-testid={props.testId}>
      <div className="field-head">
        <label htmlFor={props.id} title={tipOf(props.name, props.label)}>
          {props.label}
        </label>
        {props.aside}
      </div>
      <OwnNotes ids={[error, hint].filter(Boolean).join(" ")} invalid={Boolean(props.error)}>
        {props.children}
      </OwnNotes>
      {error ? <FieldError id={error} text={props.error} testId={props.errorTestId} /> : null}
      {hint ? (
        <div className="field-hint" id={hint}>
          {props.hint}
        </div>
      ) : null}
    </div>
  );
}

export function useFieldId(): string {
  return useId();
}

/** A number as JSON writes one; `1.` and `1e` are not finished, and are none. */
const NUMBER = /^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/;

type Read = { ok: true; value: number | undefined } | { ok: false; why: string };

/**
 * A number box. What does not read as a number stays in it, with why, and nothing is written: only
 * emptying it takes the value away, and only when it is `optional`.
 */
export function NumberInput(props: {
  id: string;
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  optional?: boolean;
  integer?: boolean | undefined;
  min?: number | undefined;
  max?: number | undefined;
  placeholder?: string | undefined;
  label?: string;
  /** How the file writes the number, when that is known: `30.0` is not 30 to every reader. */
  written?: string | undefined;
}) {
  const box = useRef<HTMLInputElement>(null);
  const own = useId();
  const { value, written } = props;
  const shown = value === undefined ? "" : (written ?? String(value));
  const read = (s: string): Read => {
    if (s.trim() === "") {
      return props.optional ? { ok: true, value: undefined } : { ok: false, why: WORDS.needed };
    }
    if (!NUMBER.test(s.trim())) return { ok: false, why: WORDS.notANumber };
    const n = Number(s) + 0; // -0 is 0
    if (!Number.isFinite(n)) return { ok: false, why: WORDS.tooLarge };
    if (props.integer && !Number.isInteger(n)) return { ok: false, why: WORDS.notWhole() };
    // Past 2^53 a whole number reads as its neighbour: what was typed could not be written.
    if (notExact(n)) return { ok: false, why: WORDS.notExact };
    return { ok: true, value: n };
  };
  const [draft, setDraft] = useState(shown);
  const [why, setWhy] = useState<string>();
  const typed = read(draft);
  useTyping(!(typed.ok && Object.is(typed.value, value)));
  // The document changed: the box follows, unless it is what is being typed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the document only
  useEffect(() => {
    const p = read(draft);
    const typed = p.ok && Object.is(p.value, value) && document.activeElement === box.current;
    if (!typed) {
      setDraft(shown);
      setWhy(undefined);
    }
  }, [shown]);
  const notes = useNotes(why ? own : undefined, why !== undefined);
  return (
    <span className="typed">
      <input
        ref={box}
        id={props.id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        aria-label={props.label}
        {...notes}
        value={draft}
        placeholder={props.placeholder ?? (props.optional ? WORDS.notSet : undefined)}
        onChange={(e) => {
          const text = e.target.value;
          setDraft(text);
          const p = read(text);
          setWhy(p.ok ? undefined : p.why);
          if (!p.ok) return;
          const other = written !== undefined && text.trim() !== written;
          if (!Object.is(p.value, value) || other) props.onChange(p.value);
        }}
        onBlur={() => {
          if (why === undefined) setDraft(shown);
        }}
      />
      {why ? <FieldError id={own} text={why} /> : null}
    </span>
  );
}

/**
 * A time, kept in the file as a whole number of `stored`, and typed in any unit. Changing the unit
 * alone never changes the value; what is typed is read exactly, and written only when it comes to a
 * whole number of `stored`.
 */
export function TimeInput(props: {
  id: string;
  label: string;
  value: number | undefined;
  stored: StoredUnit;
  onChange: (v: number | undefined) => void;
  optional?: boolean;
  /** The lower bound, for the unit to start in when there is no value. */
  min?: number | undefined;
  placeholder?: string | undefined;
  written?: string | undefined;
}) {
  const { value, stored, written } = props;
  const box = useRef<HTMLInputElement>(null);
  const own = useId();
  const plain = value === undefined || written === undefined || written === String(value);
  const [unit, setUnit] = useState<TimeUnit>(() =>
    plain ? bestUnit(value, stored, props.min) : stored,
  );
  const shownIn = (u: TimeUnit) =>
    value === undefined
      ? ""
      : !plain && u === stored
        ? (written as string)
        : (exactIn(value, stored, u) ?? "");
  const [draft, setDraft] = useState(() => shownIn(unit));
  const [why, setWhy] = useState<string>();
  const read = (text: string): Read => {
    const p = readTime(text, unit, stored);
    if (!p.ok) {
      const words = {
        number: WORDS.notANumber,
        whole: WORDS.notWhole(storedWord(stored)),
        large: WORDS.tooLarge,
      };
      return { ok: false, why: words[p.why] };
    }
    return p.value === undefined && !props.optional ? { ok: false, why: WORDS.needed } : p;
  };
  const typed = read(draft);
  useTyping(!(typed.ok && Object.is(typed.value, value)));
  // The document changed: the box follows, in its unit when that can show the value.
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the document only
  useEffect(() => {
    const p = read(draft);
    if (p.ok && Object.is(p.value, value)) return;
    const next =
      value === undefined || exactIn(value, stored, unit) !== undefined
        ? unit
        : plain
          ? bestUnit(value, stored, props.min)
          : stored;
    setUnit(next);
    setDraft(shownIn(next));
    setWhy(undefined);
  }, [value, written]);
  const still = value !== undefined && draft === "" && exactIn(value, stored, unit) === undefined;
  const noteId = `${own}-note`;
  const notes = useNotes(why ? own : still ? noteId : undefined, why !== undefined);
  return (
    <span className="typed">
      <span className="time">
        <input
          ref={box}
          id={props.id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          {...notes}
          value={draft}
          placeholder={props.placeholder ?? (props.optional ? WORDS.notSet : undefined)}
          onChange={(e) => {
            const text = e.target.value;
            setDraft(text);
            const p = read(text);
            setWhy(p.ok ? undefined : p.why);
            if (!p.ok) return;
            const other = !plain && text.trim() !== written;
            if (!Object.is(p.value, value) || other) props.onChange(p.value);
          }}
          onBlur={() => {
            if (why === undefined) setDraft(shownIn(unit));
          }}
        />
        <select
          aria-label={`${props.label} unit`}
          value={unit}
          onChange={(e) => {
            const to = e.target.value as TimeUnit;
            setUnit(to);
            setWhy(undefined);
            setDraft(shownIn(to));
          }}
        >
          {unitsFor(stored).map((u) => (
            <option key={u.id} value={u.id}>
              {u.many}
            </option>
          ))}
        </select>
      </span>
      {why ? <FieldError id={own} text={why} /> : null}
      {still && !why ? (
        <div className="field-hint" id={noteId}>
          {WORDS.stillIs(timeText(value, stored))}
        </div>
      ) : null}
    </span>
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
  const notes = useNotes();
  const common = {
    id: props.id,
    "aria-label": props.label,
    ...notes,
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
  const notes = useNotes();
  return (
    <textarea
      ref={ref}
      id={props.id}
      aria-label={props.label}
      {...notes}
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
  const notes = useNotes();
  return (
    <textarea
      id={props.id}
      aria-label={props.label}
      {...notes}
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
  useTyping(draft !== props.value);
  const why = draft === props.value ? undefined : props.wrong(draft);
  const own = useId();
  const notes = useNotes(why ? own : undefined, why !== undefined);
  return (
    <>
      <textarea
        id={props.id}
        aria-label={props.label}
        {...notes}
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
        <div className="field-hint warn-text" role="status" id={own}>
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
  // As the file writes it: JavaScript has 9007199254740993 as 9007199254740992.
  const shown = props.value === undefined ? "" : writtenValue(props.value).replace(/\n\s*/g, " ");
  return (
    <LateText
      id={props.id}
      label={props.label}
      value={shown}
      wrong={(text) =>
        text.trim() && parseJson(text).issues.length ? WORDS.badJson : inexactIn(text)
      }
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
  useTyping(draft !== props.value);
  const commit = () => {
    if (draft === props.value) return;
    if (!props.onCommit(draft)) setDraft(draft);
  };
  const notes = useNotes();
  return (
    <input
      id={props.id}
      type="text"
      className="mono"
      aria-label={props.label}
      {...notes}
      list={props.list}
      data-until-left
      data-uncommitted={draft !== props.value ? "true" : undefined}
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
  useTyping(draft !== shown);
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
  const notes = useNotes();
  return (
    <input
      id={props.id}
      type="text"
      className="mono"
      aria-label={props.label}
      {...notes}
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
