import {
  type CatalogAction,
  controlOf,
  type Floor,
  type FlowGraph,
  floorOf,
  inputFields,
  jsonTextControl,
  type LocatedIssue,
  pointerSegments,
  type StoredUnit,
  type TimeControl,
  timeOf,
  timeRange,
  timeText,
  timeTitle,
  type ValueControl,
  writtenNumber,
} from "@flow-editor/core";
import { type ReactNode, useId, useMemo, useState } from "react";
import { useTyping } from "../typing.ts";
import {
  Field,
  JsonInput,
  LinesInput,
  NumberInput,
  showsLines,
  TextInput,
  TimeInput,
  useNotes,
} from "./controls.tsx";
import { WORDS } from "./fieldWords.ts";
import { type Edit, isFramed, ValueField } from "./ValueField.tsx";

type Schema = Record<string, unknown>;

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

const isRef = (v: unknown): v is { $param: string } =>
  !!obj(v) &&
  Object.keys(v as object).length === 1 &&
  typeof (v as { $param?: unknown }).$param === "string";

/** A value taken from a variable of the flow, as the editor of a source gives it. */
const variableIn = (v: unknown): string | undefined => {
  const id = obj(v)?.$variable;
  return typeof id === "string" && Object.keys(v as object).length === 1 ? id : undefined;
};

const fmt = (n: number) => n.toLocaleString("en-US");

/** What a floor allows, for the owner: `≤ 6`, `≥ 1`, or both; a time's in words. */
export function floorText(f: Floor, time?: StoredUnit): string {
  if (time) return timeRange({ unit: time, min: f.min, max: f.max }) ?? "";
  const parts = [];
  if (f.min !== undefined) parts.push(`≥ ${fmt(f.min)}`);
  if (f.max !== undefined) parts.push(`≤ ${fmt(f.max)}`);
  return parts.join(" and ");
}

/** Why a value loosens a floor, or null when it keeps to it. A time's is said in words. */
export function loosens(f: Floor, value: unknown, time?: StoredUnit): string | null {
  if (value === undefined) return null;
  if (value === 0 && f.zero === "unbounded") return null;
  if (typeof value === "number" && f.unset && value < f.unset.below) return null;
  if (typeof value !== "number") return "a code floor applies: this must be a number";
  const say = (n: number) => (time ? timeText(n, time) : fmt(n));
  if (f.max !== undefined && value > f.max) {
    return `${say(value)} loosens the code floor: the ceiling is ${say(f.max)}`;
  }
  if (f.min !== undefined && value < f.min) {
    return `${say(value)} loosens the code floor: the floor is ${say(f.min)}`;
  }
  return null;
}

/**
 * What the checks say of input `name`, or of something inside it. Desktop keeps the inputs of a
 * step under `params`, and Brain in the step itself (`/root/activities/2/maxSteps`).
 */
const issueAt = (issues: readonly LocatedIssue[] = [], name: string) =>
  issues.find(({ pointer }) => {
    const path = pointerSegments(pointer ?? "");
    return path[path[0] === "root" ? 3 : path.indexOf("params") + 1] === name;
  });

/**
 * The floor's bounds beside a value's name. What is wrong with the value is said under it: see
 * {@link Field}'s `error`, with the test id `loosened-<name>`.
 */
export function FloorNote(props: { name: string; floor: Floor | undefined; time?: StoredUnit }) {
  if (!props.floor) return null;
  const text = floorText(props.floor, props.time);
  return text ? (
    <span
      className="ceiling"
      data-testid={`ceiling-${props.name}`}
      title={props.floor.note ?? "code floor"}
    >
      {text}
    </span>
  ) : null;
}

/**
 * Whether an input has a control of one line, below its name: a list of texts has a line for each.
 * The others have the form of what their schema describes.
 */
function isPlain(schema: Schema): boolean {
  if (Array.isArray(schema.enum)) return true;
  if (schema.type === "array") return obj(schema.items)?.type === "string";
  return ["string", "integer", "number", "boolean"].includes(String(schema.type));
}

/** A default in words: a time in its unit, anything else as it is written. */
const defaultText = (fallback: unknown, time?: TimeControl) =>
  fallback === undefined
    ? undefined
    : time && typeof fallback === "number"
      ? timeText(fallback, time.unit)
      : shownValue(fallback);

/** Whether a plain control says itself that it is not set, and what it then has. */
const saysUnset = (schema: Schema) => Array.isArray(schema.enum) || schema.type !== "array";

/** What is said under an input: what is wrong or special first, then its own words. */
function hintOf(name: string, schema: Schema, first?: ReactNode): ReactNode {
  const about = typeof schema.description === "string" ? schema.description : undefined;
  const titled = typeof schema.title === "string";
  if (!first && !about && !titled) return undefined;
  return (
    <>
      {first ? <div>{first}</div> : null}
      {about && about !== schema.title ? <div>{about}</div> : null}
      {titled ? <div className="mono">{name}</div> : null}
    </>
  );
}

const key = (o: unknown) => (typeof o === "string" ? o : JSON.stringify(o));

const yesOrNo = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : String(v));

/**
 * Whether the control of one line shows a value: what it cannot show is there as the file has it.
 * Brain also reads a number, and a yes or no, that is written as a text.
 */
function showsPlain(schema: Schema, value: unknown): boolean {
  if (value === undefined || value === null) return true;
  // A text that is none of these is shown as what it is, and kept.
  if (Array.isArray(schema.enum)) {
    return typeof value === "string" || schema.enum.some((o) => key(o) === key(value));
  }
  switch (schema.type) {
    case "integer":
    case "number":
      return (
        typeof value === "number" ||
        (typeof value === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(value))
      );
    case "boolean":
      return ["true", "false"].includes(yesOrNo(value));
    case "array":
      return showsLines(value);
    default:
      return typeof value === "string";
  }
}

/** A value in words, as a field shows it: a yes or no, or its JSON. */
const shownValue = (v: unknown) =>
  typeof v === "boolean" ? (v ? "yes" : "no") : typeof v === "string" ? v : JSON.stringify(v);

function ParamControl(props: {
  id: string;
  label: string;
  schema: Schema;
  value: unknown;
  /** How the file writes it, when it is a number. */
  written: string | undefined;
  required: boolean;
  /** A time, when the input is one. */
  time: TimeControl | undefined;
  /**
   * Not giving a value is a state of its own: the flow that is called has the default then. A text
   * that is emptied stays given, as an empty text.
   */
  given?: { fallback?: unknown } | undefined;
  onChange: (v: unknown) => void;
}) {
  const { schema, value, id, given } = props;
  const unset = value === undefined || value === null;
  const notes = useNotes();
  if (!showsPlain(schema, value)) {
    return <JsonInput id={id} value={value} onChange={props.onChange} />;
  }
  // Only what is not there has the default; an empty text that is given is that text.
  const notGiven =
    given && props.value === undefined && WORDS.notGiven(defaultText(given.fallback, props.time));
  if (Array.isArray(schema.enum)) {
    const options = schema.enum as unknown[];
    const odd = !unset && !options.some((o) => key(o) === key(value));
    return (
      <select
        id={id}
        {...notes}
        value={value === undefined ? "" : key(value)}
        onChange={(e) =>
          props.onChange(
            e.target.value === "" ? undefined : options.find((o) => key(o) === e.target.value),
          )
        }
      >
        {value === undefined ? <option value="">{notGiven || "(not set)"}</option> : null}
        {options.map((o) => (
          <option key={key(o)} value={key(o)}>
            {String(o)}
          </option>
        ))}
        {odd ? (
          <option value={key(value)}>
            {String(value)} ({WORDS.notOffered})
          </option>
        ) : null}
      </select>
    );
  }
  switch (schema.type) {
    case "integer":
    case "number": {
      // Brain reads a number that is written as a text.
      const text = typeof value === "string";
      const number = unset ? undefined : Number(value);
      const written = text ? value.trim() : props.written;
      if (props.time) {
        return (
          <TimeInput
            id={id}
            label={props.label}
            value={number}
            stored={props.time.unit}
            min={props.time.min}
            written={written}
            optional={!props.required}
            placeholder={notGiven || undefined}
            onChange={props.onChange}
          />
        );
      }
      return (
        <NumberInput
          id={id}
          value={number}
          written={written}
          integer={schema.type === "integer"}
          min={typeof schema.minimum === "number" ? schema.minimum : undefined}
          optional={!props.required}
          placeholder={notGiven || undefined}
          onChange={props.onChange}
        />
      );
    }
    case "boolean": {
      const on = yesOrNo(value) === "true";
      if (given) {
        // Yes, no, or not given: a tick has only two.
        return (
          <select
            id={id}
            {...notes}
            value={unset ? "" : String(on)}
            onChange={(e) =>
              props.onChange(e.target.value === "" ? undefined : e.target.value === "true")
            }
          >
            {unset ? <option value="">{notGiven}</option> : null}
            <option value="true">yes</option>
            <option value="false">no</option>
          </select>
        );
      }
      return (
        <label className="check">
          <input
            id={id}
            type="checkbox"
            {...notes}
            checked={on}
            onChange={(e) => props.onChange(e.target.checked)}
          />
          <span>{on ? "yes" : "no"}</span>
        </label>
      );
    }
    case "array":
      return <LinesInput id={id} value={value} onChange={props.onChange} />;
    default:
      return (
        <TextInput
          id={id}
          value={typeof value === "string" ? value : undefined}
          optional={!props.required && !given}
          placeholder={notGiven || undefined}
          onChange={props.onChange}
        />
      );
  }
}

/**
 * Whether an input says itself what is wrong with a part of it: rows do, for a number in them that
 * is out of its bound.
 */
const saidInside = (issue: LocatedIssue | undefined, control: ValueControl, value: unknown) =>
  issue?.code === "loosened-floor" && isFramed(control, value);

/** The place to name one more parameter. */
function AddParam(props: { id: string; taken: string[]; onAdd: (name: string) => void }) {
  const [name, setName] = useState("");
  useTyping(name.trim() !== "");
  const add = () => {
    const n = name.trim();
    if (!n || props.taken.includes(n)) return;
    props.onAdd(n);
    setName("");
  };
  return (
    <div className="add-row">
      <input
        id={props.id}
        aria-label="new parameter"
        placeholder="new parameter name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) add();
        }}
      />
      <button type="button" onClick={add}>
        Add
      </button>
    </div>
  );
}

/**
 * A form generated from an action's `inputs` JSON Schema. Each value shows its floor's ceiling,
 * and a value that loosens a floor (directly or through a flow parameter's default) is flagged
 * as it is typed.
 */
export function ParamsForm(props: {
  action: CatalogAction;
  params: Record<string, unknown>;
  graph: FlowGraph | null;
  /** The variables an input can be taken from, for a source that has them. */
  variables?: (name: string) => { id: string; name: string }[];
  /** What a declared variable is called, also one that does not fit an input. */
  variableName?: (id: string) => string | undefined;
  /** How the file writes the number of an input. */
  written?: (name: string) => string | undefined;
  /** What is wrong with the step's inputs. */
  issues?: readonly LocatedIssue[];
  /** Nobody knows what it takes: any name can be given, and any value. */
  open?: boolean;
  /**
   * What is left out is not given, which is a state of its own: the flow that is called then has
   * its default. A value given here is taken away by its own button.
   */
  given?: boolean;
  /** `edit` says what was changed inside the value. */
  onChange: (name: string, value: unknown, edit?: Edit) => void;
}) {
  const base = useId();
  const fields = useMemo(() => inputFields(props.action.inputs), [props.action.inputs]);
  const properties: Record<string, Schema> = props.open
    ? Object.fromEntries(Object.keys(props.params).map((n) => [n, {}]))
    : fields.properties;
  const required = new Set(fields.required);
  const names = Object.keys(properties);
  const extra = Object.keys(props.params).filter((n) => !Object.hasOwn(properties, n));
  if (names.length === 0 && extra.length === 0 && !props.open) {
    return <p className="muted small">It takes no parameters.</p>;
  }
  return (
    <div className="params">
      {names.map((name) => {
        const id = `${base}-${name}`;
        const raw = props.params[name];
        const schema = properties[name] ?? {};
        const floor = floorOf(props.action, name);
        const time = timeOf(name, schema, floor);
        const titled = typeof schema.title === "string" ? schema.title : name;
        // A time's unit is beside its value, so its name says nothing of it.
        const label = time ? timeTitle(titled) : titled;
        if (isRef(raw)) {
          const p = props.graph?.params[raw.$param];
          const resolved = p?.default;
          return (
            <Field
              key={name}
              id={id}
              label={label}
              hint={hintOf(name, schema)}
              invalid={!p}
              error={floor ? loosens(floor, resolved, time?.unit) : undefined}
              errorTestId={`loosened-${name}`}
              aside={<FloorNote name={name} floor={floor} time={time?.unit} />}
            >
              <div className="param-ref" data-testid={`param-ref-${name}`}>
                <span id={id}>
                  from flow parameter <code>{raw.$param}</code>
                  {p ? ` (default ${JSON.stringify(resolved)})` : " (not declared by the flow)"}
                </span>
                <button
                  type="button"
                  className="link"
                  onClick={() => props.onChange(name, structuredClone(resolved))}
                  aria-label={`unlink ${label} from parameter ${raw.$param}`}
                >
                  Unlink
                </button>
              </div>
            </Field>
          );
        }
        const variables = props.variables?.(name) ?? [];
        const taken = variableIn(raw);
        if (taken !== undefined) {
          const there = variables.some((v) => v.id === taken);
          const other = props.variableName?.(taken);
          // One with a bound takes no variable at all, whatever its type.
          const unfit = floor ? "not possible here" : "another type";
          const issue = issueAt(props.issues, name);
          return (
            <Field
              key={name}
              id={id}
              label={label}
              error={issue?.message}
              aside={
                <button
                  type="button"
                  className="link"
                  onClick={() => props.onChange(name, undefined)}
                  aria-label={`write out ${label}`}
                >
                  Write it out
                </button>
              }
              hint={hintOf(name, schema)}
            >
              <select
                id={id}
                value={taken}
                onChange={(e) => props.onChange(name, { $variable: e.target.value })}
              >
                {there ? null : (
                  <option value={taken}>
                    variable {other === undefined ? `${taken} (missing)` : `${other} (${unfit})`}
                  </option>
                )}
                {variables.map((v) => (
                  <option key={v.id} value={v.id}>
                    variable {v.name}
                  </option>
                ))}
              </select>
            </Field>
          );
        }
        const issue = issueAt(props.issues, name);
        // The checks know how the runner reads the value. A floor says the same in fewer words.
        const said = issue?.message ?? null;
        const why =
          floor && typeof raw === "number" ? (loosens(floor, raw, time?.unit) ?? said) : said;
        const written = props.written?.(name) ?? writtenNumber(props.params, name);
        const first = variables[0];
        const json = props.action.jsonTexts?.[name];
        const plain = isPlain(schema) && !json && !obj(raw)?.$expression;
        const remove =
          props.open || (props.given && raw !== undefined) ? (
            <button
              type="button"
              className="link"
              aria-label={`remove ${name}`}
              onClick={() => props.onChange(name, undefined)}
            >
              Remove
            </button>
          ) : null;
        const aside = first ? (
          <button
            type="button"
            className="link"
            onClick={() => props.onChange(name, { $variable: first.id })}
            aria-label={`take ${label} from a variable`}
          >
            Variable
          </button>
        ) : (
          <>
            <FloorNote name={name} floor={floor} time={time?.unit} />
            {remove}
          </>
        );
        const fallback = obj(schema)?.default;
        const hint = hintOf(
          name,
          schema,
          raw === undefined && required.has(name) ? (
            <span className="warn-text">required: not set</span>
          ) : props.given && raw === undefined && !(plain && saysUnset(schema)) ? (
            WORDS.notGiven(defaultText(fallback, time))
          ) : plain && !showsPlain(schema, raw) ? (
            WORDS.raw
          ) : floor?.unset ? (
            // It takes numbers outside its bound too, so the bound alone would be misleading.
            floor.note
          ) : undefined,
        );
        if (!plain) {
          // An expression of another kind has no control of its own.
          const control: ValueControl = obj(raw)?.$expression
            ? { type: "text" }
            : json
              ? jsonTextControl(json)
              : controlOf(schema, floor);
          return (
            <ValueField
              key={name}
              id={id}
              label={label}
              control={control}
              value={raw}
              written={written}
              required={required.has(name)}
              aside={aside}
              hint={hint}
              problem={why && !saidInside(issue, control, raw) ? why : undefined}
              problemTestId={`loosened-${name}`}
              onChange={(v, edit) => props.onChange(name, v, edit)}
            />
          );
        }
        return (
          <Field
            key={name}
            id={id}
            label={label}
            aside={aside}
            hint={hint}
            error={why}
            errorTestId={`loosened-${name}`}
          >
            <ParamControl
              id={id}
              label={label}
              schema={schema}
              value={raw}
              written={written}
              required={required.has(name)}
              time={time}
              given={props.given ? { fallback } : undefined}
              onChange={(v) => props.onChange(name, v)}
            />
          </Field>
        );
      })}
      {extra.map((name) => (
        <div key={name} className="field invalid">
          <div className="field-head">
            <span className="mono">{name}</span>
            <button
              type="button"
              className="link"
              onClick={() => props.onChange(name, undefined)}
              aria-label={`remove ${name}`}
            >
              Remove
            </button>
          </div>
          <JsonInput
            id={`${base}-x-${name}`}
            label={name}
            value={props.params[name]}
            onChange={(v) => props.onChange(name, v)}
          />
          <div className="field-hint">not an input of {props.action.id}</div>
        </div>
      ))}
      {props.open ? (
        <AddParam taken={names} onAdd={(name) => props.onChange(name, "")} id={`${base}-new`} />
      ) : null}
    </div>
  );
}
