/** The form of a value, drawn from what a source says it is ({@link ValueControl} in core). */
import {
  adoptSource,
  type Choice,
  canShow,
  countText,
  isUnset,
  outOfRange,
  parseJson,
  rangeText,
  rearranged,
  sameValue,
  startOf,
  TYPE_WORDS,
  timeRange,
  trackSource,
  typedAnew,
  type ValueControl,
  type ValueField as ValueFieldSpec,
  type Variant,
  writeTracked,
  writtenNumber,
} from "@flow-editor/core";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  Field,
  FieldError,
  IdInput,
  JsonInput,
  LateText,
  NumberInput,
  OwnNotes,
  TextInput,
  TimeInput,
  useNotes,
} from "./controls.tsx";
import { WORDS } from "./fieldWords.ts";

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

type Of<T extends ValueControl["type"]> = Extract<ValueControl, { type: T }>;

/** `part` names what was changed inside the value, so that each part is undone on its own. */
type Change = (value: unknown, part?: string) => void;

/** Says what could not be written; the inspector shows it where the store's errors are. */
export const ReportProblem = createContext<(message: string) => void>(() => {});

/**
 * Changes when the document is put back by undo or redo: what was being typed in a list then
 * belongs to nothing, and is dropped.
 */
export const DraftEpoch = createContext(0);

interface Props {
  id: string;
  /** What the value is called, for who cannot see where it is. */
  label: string;
  value: unknown;
  onChange: Change;
  required?: boolean | undefined;
  /** How the file writes it, when it is a number. */
  written?: string | undefined;
  /** The group the value is in. */
  holder?: Record<string, unknown> | undefined;
}

/** Kinds that have a frame of their own; the others are one control under a label. */
const FRAMED = new Set<ValueControl["type"]>(["record", "rows", "entries", "variant", "any"]);

export function isFramed(c: ValueControl, value: unknown): boolean {
  if (!canShow(c, value)) return false;
  return c.type === "jsonText"
    ? c.of !== undefined && readable(c, value) !== null
    : FRAMED.has(c.type);
}

/** What is typed anew in a value at `part` (`a.0.b`) is written as typed, not as the file had it. */
function markTyped(next: unknown, part: string | undefined): void {
  if (!part) return;
  const path = part.split(".");
  const last = path.pop() as string;
  let at: unknown = next;
  for (const k of path) at = at && typeof at === "object" ? Reflect.get(at, k) : undefined;
  if (!at || typeof at !== "object" || !Object.hasOwn(at, last)) return;
  const v = Reflect.get(at, last);
  if (v === null || typeof v !== "object") typedAnew(at, Array.isArray(at) ? Number(last) : last);
}

/** What a text with JSON holds when rows can show it, or null. */
function readable(c: Of<"jsonText">, value: unknown): { inner: unknown } | null {
  if (!c.of) return null;
  const text = str(value);
  if (text === undefined || text.trim() === "") return { inner: undefined };
  const { value: inner, issues } = parseJson(text);
  if (issues.length || isUnset(inner) || !canShow(c.of, inner)) return null;
  return { inner: trackSource(text, inner) };
}

/**
 * The JSON of `next` in the way `text` was written: what did not change keeps its spelling, and
 * what was typed at `part` is written as typed. Throws when it cannot be written exactly.
 */
function rewritten(text: string | undefined, inner: unknown, next: unknown, part?: string): string {
  if (!text?.trim()) return JSON.stringify(next);
  markTyped(next, part);
  adoptSource(next, inner);
  return writeTracked(next);
}

/** A value with its label, hint and limits. */
export function ValueField(
  props: Props & {
    control: ValueControl;
    hint?: ReactNode;
    aside?: ReactNode;
    /** What is wrong with it, when that is known from elsewhere. */
    problem?: string | undefined;
    /** For the tests: the place what is wrong is said. */
    problemTestId?: string | undefined;
  },
) {
  const { control: c, value, id, label } = props;
  const shown = canShow(c, value);
  const own = useId();
  if (isFramed(c, value)) {
    const count = c.type === "rows" ? countText(c) : undefined;
    return (
      <fieldset className="group" aria-describedby={props.problem ? own : undefined}>
        <legend>{label}</legend>
        {props.aside || count ? (
          <div className="group-aside">
            {count ? <span className="ceiling">{count}</span> : null}
            {props.aside}
          </div>
        ) : null}
        {props.hint ? <div className="field-hint">{props.hint}</div> : null}
        <OwnNotes>
          <Control {...props} />
        </OwnNotes>
        {props.problem ? (
          <FieldError id={own} text={props.problem} testId={props.problemTestId} />
        ) : null}
      </fieldset>
    );
  }
  const range = !shown
    ? undefined
    : c.type === "number"
      ? rangeText(c)
      : c.type === "time"
        ? timeRange(c)
        : undefined;
  const problem =
    props.problem ??
    (c.type === "number" || c.type === "time" ? outOfRange(c, value, props.holder) : undefined);
  const free = shown && c.type === "time" && c.zero ? WORDS.noLimit : undefined;
  return (
    <Field
      id={id}
      label={label}
      error={problem}
      errorTestId={props.problemTestId}
      hint={
        !shown ? (
          WORDS.raw
        ) : free && props.hint ? (
          <>
            <div>{free}</div>
            {props.hint}
          </>
        ) : (
          (free ?? props.hint)
        )
      }
      aside={
        <>
          {range ? <span className="ceiling">{range}</span> : null}
          {props.aside}
        </>
      }
    >
      <Control {...props} />
    </Field>
  );
}

/** What is wrong with a value that has no field of its own, tied to its control. */
function Problem(props: { id: string; text: string }) {
  return <FieldError id={props.id} text={props.text} />;
}

/** The control alone, without a label of its own. */
function Control(props: Props & { control: ValueControl }) {
  const { control: c, value, id, label, onChange, required } = props;
  if (!canShow(c, value)) {
    return <JsonInput id={id} label={label} value={value} onChange={onChange} />;
  }
  switch (c.type) {
    case "text":
      if (c.whole) {
        return (
          <IdInput
            id={id}
            label={label}
            value={str(value) ?? ""}
            onCommit={(to) => {
              if (to.trim()) onChange(to.trim());
              return to.trim() !== "";
            }}
          />
        );
      }
      return (
        <TextInput
          id={id}
          label={label}
          value={str(value)}
          multiline={c.multiline}
          mono={c.mono}
          placeholder={c.placeholder}
          suggest={c.suggest}
          optional={!required}
          onChange={onChange}
        />
      );
    case "jsonText":
      return <JsonText {...props} control={c} />;
    case "number":
      return (
        <NumberInput
          id={id}
          label={label}
          value={typeof value === "number" ? value : undefined}
          integer={c.integer}
          min={c.min}
          max={c.max}
          written={props.written}
          optional={!required}
          onChange={onChange}
        />
      );
    case "time":
      return (
        <TimeInput
          id={id}
          label={label}
          value={typeof value === "number" ? value : undefined}
          stored={c.unit}
          min={c.min}
          written={props.written}
          optional={!required}
          onChange={onChange}
        />
      );
    case "choice":
      return <ChoiceSelect {...props} control={c} />;
    case "flag":
      return (
        <label className="check">
          <input
            id={id}
            type="checkbox"
            aria-label={label}
            checked={value === true}
            onChange={(e) => onChange(e.target.checked)}
          />
          <span>{value === true ? "yes" : "no"}</span>
        </label>
      );
    case "checks":
      return <Checks {...props} control={c} />;
    case "record":
      return <Fields {...props} fields={c.fields} pair={c.pair} />;
    case "rows":
      return <Rows {...props} control={c} />;
    case "entries":
      return <Entries {...props} control={c} />;
    case "variant":
      return <VariantFields {...props} control={c} />;
    case "any":
      return <AnyValue {...props} />;
  }
}

/** A select over values of any kind. */
function ChoiceSelect(props: Props & { control: Of<"choice"> }) {
  const { control: c, value } = props;
  const notes = useNotes();
  const at = isUnset(value) ? -1 : c.options.findIndex((o) => sameValue(o.value, value));
  const odd = isUnset(value) || at >= 0 ? undefined : (c.other?.(value) ?? String(value));
  const groups = new Map<string | undefined, [Choice, number][]>();
  c.options.forEach((o, i) => {
    groups.set(o.group, [...(groups.get(o.group) ?? []), [o, i]]);
  });
  const options = (of: [Choice, number][]) =>
    of.map(([o, i]) => (
      <option key={i} value={i}>
        {o.label}
      </option>
    ));
  const written = c.options[at]?.written;
  return (
    <>
      <select
        id={props.id}
        aria-label={props.label}
        {...notes}
        value={odd !== undefined ? "odd" : at < 0 ? "" : at}
        onChange={(e) => {
          const v = e.target.value;
          if (v !== "odd")
            props.onChange(v === "" ? undefined : structuredClone(c.options[+v]?.value));
        }}
      >
        {props.required && !isUnset(value) ? null : (
          <option value="">{props.required ? "(missing)" : "(not set)"}</option>
        )}
        {[...groups].map(([name, of]) =>
          name === undefined ? (
            options(of)
          ) : (
            <optgroup key={name} label={name}>
              {options(of)}
            </optgroup>
          ),
        )}
        {odd !== undefined ? (
          <option value="odd">
            {odd} ({WORDS.notOffered})
          </option>
        ) : null}
      </select>
      {written ? <div className="field-hint mono">{written}</div> : null}
    </>
  );
}

function Checks(props: Props & { control: Of<"checks"> }) {
  const { control: c } = props;
  const list = (Array.isArray(props.value) ? props.value : []) as string[];
  const odd = list
    .filter((v) => !c.options.some((o) => o.value === v))
    .map((value): Choice => ({ value, label: `${value} (${WORDS.notOffered})` }));
  const last = list.length <= (c.min ?? 0);
  return (
    // biome-ignore lint/a11y/useSemanticElements: the frame around it is its field
    <div className="checks" role="group" id={props.id} aria-label={props.label}>
      {[...c.options, ...odd].map((o) => {
        const on = list.includes(o.value as string);
        return (
          <label key={String(o.value)} className="check">
            <input
              type="checkbox"
              checked={on}
              disabled={on && last}
              title={on && last ? WORDS.tooFew(c.min ?? 0, "choice") : undefined}
              onChange={() =>
                props.onChange(on ? list.filter((v) => v !== o.value) : [...list, o.value])
              }
            />
            <span>{o.label}</span>
          </label>
        );
      })}
    </div>
  );
}

/** The fields of a group, and what else it holds. */
function Fields(
  props: Omit<Props, "required"> & {
    fields: readonly ValueFieldSpec[];
    pair?: boolean | undefined;
    /** Fields that something else shows. */
    skip?: readonly string[];
  },
) {
  const { id, fields, onChange } = props;
  const holder = obj(props.value) ?? {};
  const put = (name: string, v: unknown, part?: string) => {
    const at = part ? `${name}.${part}` : name;
    if (v !== undefined) {
      const next = { ...holder, [name]: v };
      if (!part && (v === null || typeof v !== "object")) typedAnew(next, name);
      return onChange(next, at);
    }
    const { [name]: _, ...rest } = holder;
    onChange(rest, at);
  };
  const extra = Object.keys(holder).filter(
    (k) => !fields.some((f) => f.name === k) && !props.skip?.includes(k),
  );
  return (
    <div className={props.pair ? "pair" : "params"}>
      {fields
        .filter(
          (f) =>
            f.usual === undefined ||
            !(isUnset(holder[f.name]) || sameValue(holder[f.name], f.usual)),
        )
        .map((f) => (
          <ValueField
            key={f.name}
            id={`${id}-${f.name}`}
            label={f.label}
            control={typeof f.control === "function" ? f.control(holder) : f.control}
            value={holder[f.name]}
            written={writtenNumber(holder, f.name)}
            required={f.required}
            hint={f.hint}
            holder={holder}
            onChange={(v, part) => put(f.name, v, part)}
          />
        ))}
      {extra.map((name) => (
        <Field
          key={name}
          id={`${id}-x-${name}`}
          label={name}
          hint={WORDS.notAField}
          aside={
            <button
              type="button"
              className="link"
              aria-label={`remove ${name}`}
              onClick={() => put(name, undefined)}
            >
              Remove
            </button>
          }
        >
          <JsonInput id={`${id}-x-${name}`} value={holder[name]} onChange={(v) => put(name, v)} />
        </Field>
      ))}
    </div>
  );
}

function Rows(props: Props & { control: Of<"rows"> }) {
  const { control: c, value, id, onChange } = props;
  const list = Array.isArray(value) ? value : [];
  const box = useRef<HTMLDivElement>(null);
  /**
   * Where the focus goes once the rows are drawn again: the button of a row that was moved, so
   * that the next press moves it again, the field of a new row, or the row after one removed.
   */
  const follow = useRef<{ row: number; to: "up" | "down" | "field" } | "add" | null>(null);
  /**
   * Rows are known by their place, so a draft in one would land on another item once the list
   * changes: each change of the list's shape, or undo, draws them anew.
   */
  const [shape, setShape] = useState(0);
  const epoch = useContext(DraftEpoch);
  useEffect(() => {
    const at = follow.current;
    follow.current = null;
    if (!at || !box.current) return;
    if (at === "add") {
      box.current.querySelector<HTMLButtonElement>(":scope > .row-add > button")?.focus();
      return;
    }
    const row = box.current.querySelector(`:scope > [data-row="${at.row}"]`);
    if (at.to === "field") {
      row?.querySelector<HTMLElement>("input, select, textarea, button:not(:disabled)")?.focus();
      return;
    }
    const buttons = row?.querySelectorAll<HTMLButtonElement>(
      ":scope > .row-head > .row-tools > button, :scope > .row-tools > button",
    );
    const [up, down] = buttons ?? [];
    const first = at.to === "up" ? up : down;
    (first?.disabled ? (first === up ? down : up) : first)?.focus();
  });
  /** A list of the items at these places, in this order, each keeping its own text. */
  const reshape = (
    from: number[],
    focus: typeof follow.current,
    items = from.map((j) => list[j]),
  ) => {
    follow.current = focus;
    setShape((n) => n + 1);
    onChange(rearranged(items, list, from), "order");
  };
  const places = [...list.keys()];
  const move = (i: number, by: -1 | 1) => {
    const from = [...places];
    const [row] = from.splice(i, 1);
    from.splice(i + by, 0, row as number);
    reshape(from, { row: i + by, to: by < 0 ? "up" : "down" });
  };
  const remove = (i: number) => {
    const left = list.length - 1;
    reshape(
      places.filter((j) => j !== i),
      left === 0 ? "add" : { row: Math.min(i, left - 1), to: "field" },
    );
  };
  const add = () => {
    follow.current = { row: list.length, to: "field" };
    setShape((n) => n + 1);
    onChange([...list, structuredClone(c.start)], "order");
  };
  const few = list.length <= (c.min ?? 0);
  const full = c.max !== undefined && list.length >= c.max;
  return (
    <div className="rows" ref={box}>
      {isUnset(value) && c.unset ? <p className="muted small">{c.unset}</p> : null}
      {list.map((item, i) => (
        <Row
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are known by their place
          key={`${epoch}.${shape}.${i}`}
          id={`${id}-${i}`}
          at={i}
          last={i === list.length - 1}
          few={few}
          control={c}
          item={item}
          written={writtenNumber(list, i)}
          onMove={(by) => move(i, by)}
          onRemove={() => remove(i)}
          onChange={(v, part) => {
            const next = list.map((x, j) =>
              j === i ? (v === undefined ? startOf(c.item) : v) : x,
            );
            // A value typed in the row is written as it was typed.
            if (part === undefined && (next[i] === null || typeof next[i] !== "object")) {
              typedAnew(next, i);
            }
            onChange(next, part ? `${i}.${part}` : `${i}`);
          }}
        />
      ))}
      <div className="row-add">
        <button
          type="button"
          disabled={full}
          title={full ? WORDS.full(c.max ?? 0, c.noun) : undefined}
          onClick={add}
        >
          + Add {c.noun}
        </button>
        {c.unset && Array.isArray(value) ? (
          <button
            type="button"
            className="link"
            onClick={() => {
              setShape((n) => n + 1);
              onChange(undefined, "order");
            }}
          >
            {WORDS.removeAll}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** One item of a list, with the buttons for its place. */
function Row(props: {
  id: string;
  at: number;
  last: boolean;
  /** Whether the list has no item to spare. */
  few: boolean;
  control: Of<"rows">;
  item: unknown;
  written: string | undefined;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
  onChange: Change;
}) {
  const { control: c, item, at, few, onMove } = props;
  const name = `${c.noun} ${at + 1}`;
  const note = c.note?.(item);
  const wrong =
    c.item.type === "number" || c.item.type === "time" ? outOfRange(c.item, item) : undefined;
  const own = useId();
  const tools = (
    <span className="row-tools">
      <button
        type="button"
        aria-label={`move ${name} up`}
        disabled={at === 0}
        onClick={() => onMove(-1)}
      >
        ↑
      </button>
      <button
        type="button"
        aria-label={`move ${name} down`}
        disabled={props.last}
        onClick={() => onMove(1)}
      >
        ↓
      </button>
      <button
        type="button"
        aria-label={`remove ${name}`}
        disabled={few}
        title={few ? WORDS.tooFew(c.min ?? 0, c.noun) : undefined}
        onClick={props.onRemove}
      >
        ×
      </button>
    </span>
  );
  const control = (
    <OwnNotes ids={wrong ? own : undefined} invalid={wrong !== undefined}>
      <Control
        id={props.id}
        label={upper(name)}
        control={c.item}
        value={item}
        written={props.written}
        required
        onChange={props.onChange}
      />
    </OwnNotes>
  );
  const under = (
    <>
      {canShow(c.item, item) ? null : <div className="field-hint">{WORDS.raw}</div>}
      {wrong ? <Problem id={own} text={wrong} /> : null}
      {note ? <div className="field-hint">{note}</div> : null}
    </>
  );
  return isFramed(c.item, item) ? (
    <fieldset className="row-group" data-row={at} aria-label={upper(name)}>
      <div className="row-head">
        <span className="label">{upper(name)}</span>
        {tools}
      </div>
      {control}
      {under}
    </fieldset>
  ) : (
    <div className="row-line" data-row={at}>
      {control}
      {tools}
      {under}
    </div>
  );
}

function Entries(props: Props & { control: Of<"entries"> }) {
  const { control: c, id, onChange } = props;
  const [draft, setDraft] = useState("");
  const [wrong, setWrong] = useState("");
  const list = useId();
  const own = useId();
  const holder = obj(props.value) ?? {};
  const all = Object.entries(holder);
  const has = (name: string) => all.some(([k]) => k === name);
  const free = (c.key.options ?? []).filter((o) => !has(o.value as string));
  const refuse = (name: string) => {
    setWrong(has(name) ? WORDS.sameName(name) : "");
    return !name || has(name);
  };
  /** A new name in the place of the old one. */
  const rename = (from: string, to: string) => {
    if (refuse(to)) return false;
    onChange(Object.fromEntries(all.map(([k, v]) => [k === from ? to : k, v])), "order");
    return true;
  };
  const add = (name: string) => {
    if (refuse(name)) return;
    onChange({ ...Object.fromEntries(all), [name]: structuredClone(c.start) }, "order");
    setDraft("");
  };
  return (
    <div className="rows">
      {all.map(([name, value]) => (
        <div key={name} className="entry-row" data-testid={`entry-${name}`}>
          {c.key.options ? (
            <select
              aria-label={`${c.key.label} ${name}`}
              value={name}
              onChange={(e) => rename(name, e.target.value)}
            >
              <option value={name}>
                {c.key.options.find((o) => o.value === name)?.label ??
                  `${name} (${WORDS.notOffered})`}
              </option>
              {free.map((o) => (
                <option key={String(o.value)} value={String(o.value)}>
                  {o.label}
                </option>
              ))}
            </select>
          ) : (
            <IdInput
              label={`${c.key.label} ${name}`}
              value={name}
              list={c.key.suggest ? list : undefined}
              onCommit={(to) => rename(name, to.trim())}
            />
          )}
          <button
            type="button"
            aria-label={`remove ${name}`}
            onClick={() => onChange(Object.fromEntries(all.filter(([k]) => k !== name)), "order")}
          >
            ×
          </button>
          <EntryValue
            id={`${id}-${name}`}
            name={name}
            control={c.value}
            value={value}
            written={writtenNumber(holder, name)}
            onChange={(v, part) => {
              const next = Object.fromEntries(
                all.map(([k, x]) => [k, k === name ? (v === undefined ? startOf(c.value) : v) : x]),
              );
              const now = next[name];
              if (!part && (now === null || typeof now !== "object")) typedAnew(next, name);
              onChange(next, part ? `${name}.${part}` : name);
            }}
          />
        </div>
      ))}
      {c.key.options ? (
        free.length ? (
          <select
            aria-label={`add ${c.noun}`}
            value=""
            onChange={(e) => e.target.value && add(e.target.value)}
          >
            <option value="">+ Add {c.noun}</option>
            {free.map((o) => (
              <option key={String(o.value)} value={String(o.value)}>
                {o.label}
              </option>
            ))}
          </select>
        ) : null
      ) : (
        // No form: the inspector of a step may be inside one.
        <div className="add-row">
          <input
            aria-label={`new ${c.noun}`}
            placeholder={c.key.placeholder ?? `new ${c.noun}`}
            list={c.key.suggest ? list : undefined}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setWrong("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) add(draft.trim());
            }}
          />
          <button type="button" onClick={() => add(draft.trim())}>
            Add
          </button>
        </div>
      )}
      {c.key.suggest ? (
        <datalist id={list}>
          {c.key.suggest
            .filter((s) => !has(s))
            .map((s) => (
              <option key={s} value={s} />
            ))}
        </datalist>
      ) : null}
      {wrong ? <Problem id={own} text={wrong} /> : null}
    </div>
  );
}

/** The value of one entry, with what is wrong with it under it. */
function EntryValue(props: {
  id: string;
  name: string;
  control: ValueControl;
  value: unknown;
  written: string | undefined;
  onChange: Change;
}) {
  const { control: c, value } = props;
  const own = useId();
  const wrong = c.type === "number" || c.type === "time" ? outOfRange(c, value) : undefined;
  return (
    <div className="entry-value">
      <OwnNotes ids={wrong ? own : undefined} invalid={wrong !== undefined}>
        <Control
          id={props.id}
          label={props.name}
          control={c}
          value={value}
          written={props.written}
          required
          onChange={props.onChange}
        />
      </OwnNotes>
      {canShow(c, value) ? null : <div className="field-hint">{WORDS.raw}</div>}
      {wrong ? <Problem id={own} text={wrong} /> : null}
    </div>
  );
}

function VariantFields(props: Props & { control: Of<"variant"> }) {
  const { control: c, id, onChange } = props;
  const holder = obj(props.value) ?? {};
  const now = c.variants.find((v) => v.id === holder[c.tag]);
  /** The fields both have stay as they are, and so does what neither knows. */
  const change = (to: Variant) => {
    const has = (v: Variant | undefined, k: string) => v?.fields.some((f) => f.name === k);
    const kept = Object.entries(holder).filter(([k]) => has(to, k) || !has(now, k));
    onChange({ ...to.start, ...Object.fromEntries(kept), [c.tag]: to.id }, c.tag);
  };
  return (
    <div className="params">
      <Field id={`${id}-${c.tag}`} label={c.label}>
        <select
          id={`${id}-${c.tag}`}
          value={now?.id ?? ""}
          onChange={(e) => {
            const to = c.variants.find((v) => v.id === e.target.value);
            if (to) change(to);
          }}
        >
          {now ? null : <option value="">(missing)</option>}
          {c.variants.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
        </select>
      </Field>
      {now ? (
        <Fields
          id={id}
          label={props.label}
          value={holder}
          fields={now.fields}
          skip={[c.tag]}
          onChange={onChange}
        />
      ) : null}
    </div>
  );
}

const ANY: ValueControl = { type: "any" };
/** What a value can be, each with the control for it. */
const KINDS: { id: string; label: string; control: ValueControl }[] = [
  { id: "text", label: TYPE_WORDS.string as string, control: { type: "text" } },
  { id: "number", label: TYPE_WORDS.number as string, control: { type: "number" } },
  { id: "flag", label: TYPE_WORDS.boolean as string, control: { type: "flag" } },
  {
    id: "list",
    label: TYPE_WORDS.array as string,
    control: { type: "rows", item: ANY, noun: "item", start: "" },
  },
  {
    id: "group",
    label: TYPE_WORDS.object as string,
    control: { type: "entries", key: { label: "name" }, value: ANY, noun: "value", start: "" },
  },
];

const kindOf = (v: unknown) =>
  v === null ? "null" : KINDS.find((k) => !isUnset(v) && canShow(k.control, v))?.id;

function AnyValue(props: Props) {
  const { id, label, value, onChange } = props;
  const kind = kindOf(value) ?? "";
  const control = KINDS.find((k) => k.id === kind)?.control;
  return (
    <div className="any-value">
      <select
        id={control ? undefined : id}
        aria-label={`what ${label} is`}
        value={kind}
        onChange={(e) => {
          const to = e.target.value;
          const next = KINDS.find((k) => k.id === to)?.control;
          onChange(to === "null" ? null : next ? startOf(next) : undefined, "kind");
        }}
      >
        {props.required && value !== undefined ? null : <option value="">(not set)</option>}
        {KINDS.map((k) => (
          <option key={k.id} value={k.id}>
            {k.label}
          </option>
        ))}
        <option value="null">Empty (null)</option>
      </select>
      {control ? <Control {...props} required control={control} /> : null}
    </div>
  );
}

/** A text that holds JSON: its rows when they can show it, else the text, checked as it is typed. */
function JsonText(props: Props & { control: Of<"jsonText"> }) {
  const { control: c, value } = props;
  const report = useContext(ReportProblem);
  const text = str(value);
  const read = readable(c, value);
  if (c.of && read) {
    return (
      <Control
        {...props}
        control={c.of}
        value={read.inner}
        onChange={(v, part) => {
          let next: string | undefined;
          try {
            next = v === undefined ? undefined : rewritten(text, read.inner, v, part);
          } catch (e) {
            report(e instanceof Error ? e.message : String(e));
            return;
          }
          props.onChange(next, part);
        }}
      />
    );
  }
  const wrong = (t: string) =>
    t.trim() && parseJson(t).issues.length ? WORDS.badJsonText : undefined;
  // Once its rows can show what it holds they take the place of the box.
  if (c.of) {
    return (
      <LateText
        id={props.id}
        label={props.label}
        value={text ?? ""}
        wrong={wrong}
        onCommit={props.onChange}
      />
    );
  }
  const bad = wrong(text ?? "");
  return (
    <>
      <TextInput
        id={props.id}
        label={props.label}
        value={text}
        mono
        multiline
        optional={!props.required}
        onChange={props.onChange}
      />
      {bad ? (
        <div className="field-hint warn-text" role="status">
          {bad}
        </div>
      ) : null}
      <div className="field-hint">{c.why ?? WORDS.jsonText}</div>
    </>
  );
}
