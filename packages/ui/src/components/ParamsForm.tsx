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
  type ValueControl,
  writtenNumber,
} from "@flow-editor/core";
import { type ReactNode, useId, useMemo, useState } from "react";
import { Field, JsonInput, LinesInput, NumberInput, showsLines, TextInput } from "./controls.tsx";
import { WORDS } from "./fieldWords.ts";
import { isFramed, ValueField } from "./ValueField.tsx";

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

/** What a floor allows, for the owner: `≤ 6`, `≥ 1`, or both. */
export function floorText(f: Floor): string {
  const parts = [];
  if (f.min !== undefined) parts.push(`≥ ${fmt(f.min)}`);
  if (f.max !== undefined) parts.push(`≤ ${fmt(f.max)}`);
  return parts.join(" and ");
}

/** Why a value loosens a floor, or null when it keeps to it. */
export function loosens(f: Floor, value: unknown): string | null {
  if (value === undefined) return null;
  if (value === 0 && f.zero === "unbounded") return null;
  if (typeof value === "number" && f.unset && value < f.unset.below) return null;
  if (typeof value !== "number") return "a code floor applies: this must be a number";
  if (f.max !== undefined && value > f.max) {
    return `${fmt(value)} loosens the code floor: the ceiling is ${fmt(f.max)}`;
  }
  if (f.min !== undefined && value < f.min) {
    return `${fmt(value)} loosens the code floor: the floor is ${fmt(f.min)}`;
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

/** The floor's ceiling beside a value, and a flag when the value loosens it. */
export function FloorNote(props: {
  name: string;
  floor: Floor | undefined;
  value: unknown;
  /** Why the value is not allowed, when that is known already. */
  why?: string | null;
}) {
  if (!props.floor) return null;
  const why = props.why !== undefined ? props.why : loosens(props.floor, props.value);
  // Siblings of the label in the field's head: the flag wraps onto its own line.
  return (
    <>
      <span
        className="ceiling"
        data-testid={`ceiling-${props.name}`}
        title={props.floor.note ?? "code floor"}
      >
        {floorText(props.floor)}
      </span>
      {why ? (
        <span className="loosened" role="status" data-testid={`loosened-${props.name}`}>
          {why}
        </span>
      ) : null}
    </>
  );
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
  if (Array.isArray(schema.enum)) return schema.enum.some((o) => key(o) === key(value));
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

function ParamControl(props: {
  id: string;
  schema: Schema;
  value: unknown;
  /** How the file writes it, when it is a number. */
  written: string | undefined;
  required: boolean;
  onChange: (v: unknown) => void;
}) {
  const { schema, value, id } = props;
  const unset = value === undefined || value === null;
  if (!showsPlain(schema, value)) {
    return <JsonInput id={id} value={value} onChange={props.onChange} />;
  }
  if (Array.isArray(schema.enum)) {
    const options = schema.enum as unknown[];
    return (
      <select
        id={id}
        value={value === undefined ? "" : key(value)}
        onChange={(e) =>
          props.onChange(
            e.target.value === "" ? undefined : options.find((o) => key(o) === e.target.value),
          )
        }
      >
        {value === undefined ? <option value="">(not set)</option> : null}
        {options.map((o) => (
          <option key={key(o)} value={key(o)}>
            {String(o)}
          </option>
        ))}
      </select>
    );
  }
  switch (schema.type) {
    case "integer":
    case "number": {
      // Brain reads a number that is written as a text.
      const text = typeof value === "string";
      return (
        <NumberInput
          id={id}
          value={unset ? undefined : Number(value)}
          written={text ? value.trim() : props.written}
          integer={schema.type === "integer"}
          min={typeof schema.minimum === "number" ? schema.minimum : undefined}
          optional={!props.required}
          onChange={props.onChange}
        />
      );
    }
    case "boolean": {
      const on = yesOrNo(value) === "true";
      return (
        <label className="check">
          <input
            id={id}
            type="checkbox"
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
          optional={!props.required}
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
  /** `part` names what was changed inside the value. */
  onChange: (name: string, value: unknown, part?: string) => void;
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
        const label = typeof schema.title === "string" ? schema.title : name;
        const floor = floorOf(props.action, name);
        if (isRef(raw)) {
          const p = props.graph?.params[raw.$param];
          const resolved = p?.default;
          return (
            <Field
              key={name}
              id={id}
              label={label}
              hint={hintOf(name, schema)}
              invalid={!p || (floor ? loosens(floor, resolved) !== null : false)}
              aside={<FloorNote name={name} floor={floor} value={resolved} />}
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
              invalid={issue !== undefined}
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
              hint={hintOf(
                name,
                schema,
                issue ? <span className="warn-text">{issue.message}</span> : undefined,
              )}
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
        const why = floor && typeof raw === "number" ? (loosens(floor, raw) ?? said) : said;
        const written = props.written?.(name) ?? writtenNumber(props.params, name);
        const first = variables[0];
        const json = props.action.jsonTexts?.[name];
        const plain = isPlain(schema) && !json && !obj(raw)?.$expression;
        /** Whether the limit stands beside the label, with what is wrong. */
        const beside = plain && floor !== undefined && !first;
        const aside = first ? (
          <button
            type="button"
            className="link"
            onClick={() => props.onChange(name, { $variable: first.id })}
            aria-label={`take ${label} from a variable`}
          >
            Variable
          </button>
        ) : props.open ? (
          <button
            type="button"
            className="link"
            aria-label={`remove ${name}`}
            onClick={() => props.onChange(name, undefined)}
          >
            Remove
          </button>
        ) : (
          <FloorNote name={name} floor={floor} value={raw} why={beside ? why : null} />
        );
        const hint = hintOf(
          name,
          schema,
          raw === undefined && required.has(name) ? (
            <span className="warn-text">required: not set</span>
          ) : plain && why && !beside ? (
            <span className="warn-text">{why}</span>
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
              onChange={(v, part) => props.onChange(name, v, part)}
            />
          );
        }
        return (
          <Field key={name} id={id} label={label} invalid={why !== null} aside={aside} hint={hint}>
            <ParamControl
              id={id}
              schema={schema}
              value={raw}
              written={written}
              required={required.has(name)}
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
