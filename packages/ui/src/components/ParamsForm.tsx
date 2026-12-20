import {
  type CatalogAction,
  type Floor,
  type FlowGraph,
  floorOf,
  inputFields,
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
  if (typeof value !== "number") return "a code floor applies: this must be a number";
  if (f.max !== undefined && value > f.max) {
    return `${fmt(value)} loosens the code floor: the ceiling is ${fmt(f.max)}`;
  }
  if (f.min !== undefined && value < f.min) {
    return `${fmt(value)} loosens the code floor: the floor is ${fmt(f.min)}`;
  }
  return null;
}

/** The floor's ceiling beside a value, and a flag when the value loosens it. */
export function FloorNote(props: { name: string; floor: Floor | undefined; value: unknown }) {
  if (!props.floor) return null;
  const why = loosens(props.floor, props.value);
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
  required: boolean;
  onChange: (v: unknown) => void;
}) {
  const { schema, value, id, name } = props;
  if (Array.isArray(schema.enum)) {
    const options = schema.enum as unknown[];
    const key = (o: unknown) => (typeof o === "string" ? o : JSON.stringify(o));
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
    case "number":
      return (
        <NumberInput
          id={id}
          value={typeof value === "number" ? value : undefined}
          integer={schema.type === "integer"}
          min={typeof schema.minimum === "number" ? schema.minimum : undefined}
          optional={!props.required}
          onChange={props.onChange}
        />
      );
    case "boolean":
      return (
        <label className="check">
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            onChange={(e) => props.onChange(e.target.checked)}
          />
          <span>{value === true ? "yes" : "no"}</span>
        </label>
      );
    case "string":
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
        return (
          <LinesInput
            id={id}
            value={Array.isArray(value) ? value.map(String) : []}
            onChange={props.onChange}
          />
        );
      }
      return <JsonInput id={id} value={value} onChange={props.onChange} />;
    default:
      return (
        <JsonInput id={id} value={value} onChange={props.onChange} label={titleOf(schema, name)} />
      );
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
        const why = floor ? loosens(floor, raw) : null;
        return (
          <Field
            key={name}
            id={id}
            label={titleOf(properties[name], name)}
            invalid={why !== null}
            aside={<FloorNote name={name} floor={floor} value={raw} />}
            hint={
              <>
                <RawName name={name} />
                {raw === undefined && required.has(name) ? (
                  <span className="warn-text"> · required: not set</span>
                ) : null}
              </>
            }
          >
            <ParamControl
              id={id}
              name={name}
              schema={properties[name] ?? {}}
              value={raw}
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
