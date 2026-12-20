import {
  type CatalogAction,
  type Floor,
  type FlowGraph,
  floorOf,
  inputFields,
  type LocatedIssue,
  pointerSegments,
  writtenNumber,
} from "@flow-editor/core";
import { useId, useMemo } from "react";
import {
  Field,
  JsonInput,
  LinesInput,
  NumberInput,
  nameWords,
  RawName,
  TextInput,
} from "./controls.tsx";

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
        title={props.floor.note ?? "The limit the product's own code keeps"}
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

function ParamControl(props: {
  id: string;
  name: string;
  schema: Schema;
  value: unknown;
  /** How the file writes it, when it is a number. */
  written: string | undefined;
  required: boolean;
  onChange: (v: unknown) => void;
}) {
  const { schema, value, id, name } = props;
  const unset = value === undefined || value === null;
  /** What its own control would not show, as the file has it. */
  const raw = (
    <JsonInput id={id} value={value} onChange={props.onChange} label={titleOf(schema, name)} />
  );
  if (Array.isArray(schema.enum)) {
    const options = schema.enum as unknown[];
    const key = (o: unknown) => (typeof o === "string" ? o : JSON.stringify(o));
    if (!unset && !options.some((o) => key(o) === key(value))) return raw;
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
      const text = typeof value === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(value);
      if (!unset && typeof value !== "number" && !text) return raw;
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
      // And so a yes or no.
      const said = typeof value === "string" ? value.trim().toLowerCase() : String(value);
      if (!unset && said !== "true" && said !== "false") return raw;
      const on = said === "true";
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
    case "string":
      if (!unset && typeof value !== "string") return raw;
      return (
        <TextInput
          id={id}
          value={typeof value === "string" ? value : undefined}
          optional={!props.required}
          onChange={props.onChange}
        />
      );
    case "array":
      if (obj(schema.items)?.type === "string") {
        return <LinesInput id={id} value={value} onChange={props.onChange} />;
      }
      return raw;
    default:
      return raw;
  }
}

/**
 * A form generated from an action's `inputs` JSON Schema. Each value shows its floor's ceiling,
 * and a value that loosens a floor (directly or through a flow parameter's default) is flagged
 * as it is typed.
 */
/** An input's title: the one its schema gives, or its name in words. */
const titleOf = (schema: { title?: unknown } | undefined, name: string): string =>
  typeof schema?.title === "string" && schema.title.trim() ? schema.title : nameWords(name);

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
  onChange: (name: string, value: unknown) => void;
}) {
  const base = useId();
  const fields = useMemo(() => inputFields(props.action.inputs), [props.action.inputs]);
  const { properties } = fields;
  const required = new Set(fields.required);
  const names = Object.keys(properties);
  const extra = Object.keys(props.params).filter((n) => !Object.hasOwn(properties, n));
  if (names.length === 0 && extra.length === 0) {
    return <p className="muted small">This action takes no parameters.</p>;
  }
  return (
    <div className="params">
      {names.map((name) => {
        const id = `${base}-${name}`;
        const raw = props.params[name];
        const floor = floorOf(props.action, name);
        if (isRef(raw)) {
          const p = props.graph?.params[raw.$param];
          const resolved = p?.default;
          return (
            <Field
              key={name}
              id={id}
              label={titleOf(properties[name], name)}
              invalid={!p || (floor ? loosens(floor, resolved) !== null : false)}
              aside={<FloorNote name={name} floor={floor} value={resolved} />}
              hint={<RawName name={name} />}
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
                  aria-label={`unlink ${name} from parameter ${raw.$param}`}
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
              label={titleOf(properties[name], name)}
              invalid={issue !== undefined}
              aside={
                <button
                  type="button"
                  className="link"
                  onClick={() => props.onChange(name, undefined)}
                  aria-label={`write out ${name}`}
                >
                  Write it out
                </button>
              }
              hint={
                <>
                  <RawName name={name} />
                  {issue ? <span className="warn-text"> · {issue.message}</span> : null}
                </>
              }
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
        const schema = properties[name] ?? {};
        // The checks know how the runner reads the value. A floor says the same in fewer words.
        const said = issueAt(props.issues, name)?.message ?? null;
        const why = floor && typeof raw === "number" ? (loosens(floor, raw) ?? said) : said;
        const first = variables[0];
        const beside = floor && !first;
        return (
          <Field
            key={name}
            id={id}
            label={titleOf(properties[name], name)}
            invalid={why !== null}
            aside={
              first ? (
                <button
                  type="button"
                  className="link"
                  onClick={() => props.onChange(name, { $variable: first.id })}
                  aria-label={`take ${name} from a variable`}
                >
                  Variable
                </button>
              ) : (
                <FloorNote name={name} floor={floor} value={raw} why={why} />
              )
            }
            hint={
              <>
                <RawName name={name} />
                {raw === undefined && required.has(name) ? (
                  <span className="warn-text"> · required: not set</span>
                ) : why && !beside ? (
                  <span className="warn-text"> · {why}</span>
                ) : floor?.unset ? (
                  // It takes numbers outside its bound too, so the bound alone would be misleading.
                  <> · {floor.note}</>
                ) : null}
              </>
            }
          >
            <ParamControl
              id={id}
              name={name}
              // An expression of another kind has no control of its own.
              schema={obj(raw)?.$expression ? {} : schema}
              value={raw}
              written={props.written?.(name) ?? writtenNumber(props.params, name)}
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
          <div className="field-hint">not an input of {props.action.id}</div>
        </div>
      ))}
    </div>
  );
}
