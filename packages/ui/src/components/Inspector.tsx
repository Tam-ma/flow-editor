import {
  type ActionCatalog,
  actionOf,
  type CatalogAction,
  type FlowGraph,
  featureWords,
  issueNodeId,
  issueWords,
  type LocatedIssue,
  outcomeWords,
  requiredEngine,
  type SourceEditor,
  type StepField,
  TYPE_WORDS,
  timeOf,
  timeText,
  timeTitle,
  triggersOf,
  typeWord,
  type ValueControl,
  writtenNumber,
} from "@flow-editor/core";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { ActionPick } from "../actions/ActionPick.tsx";
import { setAction } from "../actions/edit.ts";
import { levelWords } from "../actions/words.ts";
import type { EditorStore } from "../store.ts";
import { useTyping } from "../typing.ts";
import { useEditorState } from "../useStore.ts";
import {
  ConditionInput,
  Field,
  IdInput,
  JsonInput,
  ListInput,
  NumberInput,
  nameWords,
  TextInput,
  tipOf,
} from "./controls.tsx";
import { WORDS } from "./fieldWords.ts";
import { KindBadge } from "./kinds.tsx";
import { FloorNote, loosens, ParamsForm } from "./ParamsForm.tsx";
import { type Edit, editKey, ReportProblem, ValueField } from "./ValueField.tsx";

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

export interface InspectorProps {
  // biome-ignore lint/suspicious/noExplicitAny: the inspector works on any source's document
  store: EditorStore<any>;
  catalog: ActionCatalog;
  /** Flow ids known in the checkout, for sub-flow calls. */
  flowIds?: string[];
  /** What the flow a step calls takes, by JSON Schema; null when that is not known. */
  readParams?: (flow: string, range: string) => Promise<Record<string, unknown> | null>;
}

/** Names in one sentence: `a, b and c`. */
const listed = (names: readonly string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** What the catalog says of an action; not every source gives it a level or says what it changes. */
const aboutAction = (a: CatalogAction, levels: ActionCatalog["levels"]) =>
  [
    a.level === undefined ? "" : (levelWords(a.level, levels)?.name ?? ""),
    a.mutating === undefined ? "" : a.mutating ? "changes things" : "read-only",
    a.outcomes?.length ? `outcomes: ${a.outcomes.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

/** The right-hand panel: the selected step, or the flow itself when nothing is selected. */
export function Inspector(props: InspectorProps) {
  const state = useEditorState(props.store);
  const editor = props.store.editor;
  const step =
    state.selected && state.doc !== null && editor
      ? editor.step(state.doc, state.selected)
      : undefined;
  const flowFields =
    state.doc === null ? undefined : editor?.flowFields?.(state.doc, props.flowIds);
  return (
    <aside className="inspector" data-testid="inspector" aria-label="Inspector">
      {state.stale && state.doc !== null ? (
        <div className="stale-banner" role="status" data-testid="stale-banner">
          <p>
            The JSON does not parse. This is the last version that did, read-only until the JSON is
            fixed.
          </p>
          <button type="button" onClick={() => props.store.restoreLastGood()}>
            Discard the text and go back to it
          </button>
        </div>
      ) : null}
      {state.locked !== null ? (
        <div className="stale-banner" role="note" data-testid="locked-banner">
          <p>{state.locked}</p>
        </div>
      ) : null}
      <fieldset
        className="inspector-body"
        disabled={state.stale || state.readOnly !== null || state.locked !== null}
      >
        <ReportProblem.Provider value={(message) => props.store.report(message)}>
          {state.doc === null ? (
            <div className="empty">Open a flow to inspect it.</div>
          ) : !editor ? (
            <div className="empty">This source is read-only.</div>
          ) : step && state.selected ? (
            <StepInspector
              // What is being typed belongs to its step: another one starts with nothing typed.
              key={state.selected}
              {...props}
              editor={editor}
              id={state.selected}
              step={step}
              doc={state.doc}
              graph={state.graph}
              issues={state.issues}
            />
          ) : flowFields ? (
            <FieldsPanel
              {...props}
              editor={editor}
              fields={flowFields}
              doc={state.doc}
              graph={state.graph}
              found={state.issues}
            />
          ) : (
            <FlowPanel {...props} doc={state.doc} graph={state.graph} found={state.issues} />
          )}
        </ReportProblem.Provider>
      </fieldset>
    </aside>
  );
}

function StepIssues(props: { issues: LocatedIssue[] }) {
  if (props.issues.length === 0) return null;
  return (
    <ul className="step-issues">
      {props.issues.map((i) => (
        <li key={`${i.code}:${i.pointer ?? ""}:${i.message}`} className={i.severity}>
          <strong className="what">{issueWords(i)}</strong> {i.message}
        </li>
      ))}
    </ul>
  );
}

function StepInspector(
  props: InspectorProps & {
    // biome-ignore lint/suspicious/noExplicitAny: any source's document
    editor: SourceEditor<any>;
    // biome-ignore lint/suspicious/noExplicitAny: any source's document
    doc: any;
    id: string;
    step: Record<string, unknown>;
    graph: FlowGraph | null;
    issues: LocatedIssue[];
  },
) {
  const { store, editor, id, doc } = props;
  const base = useId();
  const kind = props.graph?.nodes.find((n) => n.id === id)?.kind ?? "action";
  const ids = editor.stepIds(doc);
  const index = ids.indexOf(id);
  const mine = props.issues.filter((i) => issueNodeId(i, props.graph) === id);
  return (
    <div className="panel-body">
      <div className="inspector-head">
        <KindBadge kind={kind} />
        <h2 className="mono">{id}</h2>
        <span className="muted small">
          step {index + 1} of {ids.length}
        </span>
      </div>
      <div className="row-actions">
        <button
          type="button"
          onClick={() => store.moveStep(id, index - 1)}
          disabled={index <= 0}
          aria-label="Move up"
        >
          ↑ Up
        </button>
        <button
          type="button"
          onClick={() => store.moveStep(id, index + 1)}
          disabled={index >= ids.length - 1}
          aria-label="Move down"
        >
          ↓ Down
        </button>
        <span className="spacer" />
        <button
          type="button"
          className="danger"
          onClick={() => store.removeStep(id)}
          aria-label="Remove step"
        >
          Remove
        </button>
      </div>
      <StepIssues issues={mine} />
      <Field id={`${base}-id`} label="Id" hint="renaming updates every route to it">
        <IdInput id={`${base}-id`} value={id} onCommit={(to) => store.renameStep(id, to.trim())} />
      </Field>
      <div className="field">
        <div className="field-head">
          <span className="label">Kind</span>
        </div>
        <div className="kind-line" data-testid="step-kind">
          {kind}
        </div>
      </div>
      {editor.stepFields(kind, { doc, id }).map((f) => (
        <StepFieldEditor
          key={f.path.join(".")}
          {...props}
          field={f}
          issues={mine}
          ids={ids.filter((x) => x !== id)}
          base={base}
        />
      ))}
    </div>
  );
}

/** No step has such an id. */
const SEVERAL = " ";

function TargetSelect(props: {
  id: string;
  value: string | undefined;
  ids: string[];
  end: boolean;
  empty: string | null;
  onChange: (v: string | undefined) => void;
  label?: string;
  /** The step the route is of, which it may lead back to. */
  self?: string;
  /** What it leads to when that is more than one step. */
  several?: string | undefined;
}) {
  const known = props.value === undefined || props.value === "" || props.ids.includes(props.value);
  const self = props.value === props.self;
  return (
    <select
      id={props.id}
      aria-label={props.label}
      value={props.several ? SEVERAL : (props.value ?? "")}
      onChange={(e) => props.onChange(e.target.value === "" ? undefined : e.target.value)}
    >
      {props.several ? <option value={SEVERAL}>{props.several}</option> : null}
      {props.empty !== null || props.value === undefined || props.value === "" ? (
        <option value="">{props.empty ?? "(choose a step)"}</option>
      ) : null}
      {props.ids.map((x) => (
        <option key={x} value={x}>
          {x}
        </option>
      ))}
      {props.end ? <option value="end">end (finish the flow)</option> : null}
      {!known && props.value !== "end" ? (
        <option value={props.value}>
          {props.value} ({self ? "this step" : "missing"})
        </option>
      ) : null}
    </select>
  );
}

/** What the controls of one value can show. */
const HOLDS: Partial<Record<StepField["control"]["type"], string>> = {
  text: "string",
  condition: "string",
  enum: "string",
  target: "string",
  role: "string",
  flow: "string",
  integer: "number",
  boolean: "boolean",
};

/** Fields that cannot be used here, with the reason; without one, they are as they are. */
function Off({ why, children }: { why: string | undefined; children: ReactNode }) {
  if (why === undefined) return children;
  return (
    <fieldset className="off" disabled>
      {children}
      <div className="field-hint">{why}</div>
    </fieldset>
  );
}

interface StepFieldProps extends InspectorProps {
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  editor: SourceEditor<any>;
  id: string;
  step: Record<string, unknown>;
  graph: FlowGraph | null;
  field: StepField;
  /** What is wrong with the step. */
  issues?: LocatedIssue[];
  ids: string[];
  base: string;
  /** Sets the field, when it is not a step's. */
  put?: (path: string[], value: unknown, merge: string) => boolean;
}

function StepFieldEditor(props: StepFieldProps) {
  return (
    <Off why={props.field.off}>
      <StepFieldControl {...props} />
    </Off>
  );
}

function StepFieldControl(props: StepFieldProps) {
  const { store, id, step, field, catalog } = props;
  const put = props.put ?? ((path, v, merge) => store.setStepField(id, path, v, merge));
  const fid = `${props.base}-${field.path.join("-")}`;
  const value = field.path.reduce<unknown>((v, k) => obj(v)?.[k], step);
  /** How the file writes the number, which can be more than the number read from it. */
  const held = obj(field.path.slice(0, -1).reduce<unknown>((v, k) => obj(v)?.[k], step));
  const last = field.path.at(-1);
  const written = held && last !== undefined ? writtenNumber(held, last) : undefined;
  const merge = `${id}:${field.path.join(".")}`;
  const set = (v: unknown, path = field.path) => put([...path], v, `${id}:${path.join(".")}`);
  const c = field.control;
  const holds = HOLDS[c.type];
  if (holds && value !== undefined && value !== null && typeof value !== holds) {
    // Its own control would show nothing: what the file says is there as JSON.
    return (
      <Field id={fid} label={field.label} hint={field.hint}>
        <JsonInput id={fid} value={value} onChange={(v) => set(v)} />
      </Field>
    );
  }
  switch (c.type) {
    case "text":
      return (
        <Field id={fid} label={field.label} hint={field.hint}>
          <TextInput
            id={fid}
            value={str(value)}
            multiline={c.multiline}
            placeholder={c.placeholder}
            optional={!field.required}
            onChange={(v) => set(v)}
          />
        </Field>
      );
    case "condition":
      return (
        <Field id={fid} label={field.label} hint={field.hint}>
          <ConditionInput
            id={fid}
            value={str(value)}
            placeholder="condition"
            optional={!field.required}
            onChange={(v) => set(v)}
          />
        </Field>
      );
    case "integer": {
      const floor =
        field.path[0] === "max_iterations"
          ? catalog.flowFloors.find((f) => f.param === "max_iterations")
          : undefined;
      return (
        <Field
          id={fid}
          label={field.label}
          hint={field.hint}
          error={floor ? loosens(floor, value) : undefined}
          errorTestId="loosened-max_iterations"
          aside={floor ? <FloorNote name="max_iterations" floor={floor} /> : undefined}
        >
          <NumberInput
            id={fid}
            value={typeof value === "number" ? value : undefined}
            written={field.path.length === 1 ? writtenNumber(step, field.path[0]!) : undefined}
            integer
            min={c.min}
            optional={!field.required}
            onChange={(v) => set(v)}
          />
        </Field>
      );
    }
    case "boolean":
      return (
        <Field id={fid} label={field.label} hint={field.hint}>
          <select
            id={fid}
            value={typeof value === "boolean" ? String(value) : ""}
            onChange={(e) => set(e.target.value === "" ? undefined : e.target.value === "true")}
          >
            {field.required && typeof value === "boolean" ? null : (
              <option value="">{field.required ? "(missing)" : "(not set)"}</option>
            )}
            <option value="true">yes</option>
            <option value="false">no</option>
          </select>
        </Field>
      );
    case "enum": {
      const now = str(value) ?? "";
      return (
        <Field id={fid} label={field.label} hint={field.hint}>
          <select
            id={fid}
            value={now}
            onChange={(e) => set(e.target.value === "" ? undefined : e.target.value)}
          >
            {field.required && now !== "" ? null : (
              <option value="">{field.required ? "(missing)" : "(not set)"}</option>
            )}
            {c.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
            {now === "" || c.options.includes(now) ? null : (
              <option value={now}>{now} (not one of these)</option>
            )}
          </select>
        </Field>
      );
    }
    case "target":
      return (
        <Field id={fid} label={field.label} hint={field.hint}>
          <TargetSelect
            id={fid}
            self={id}
            value={str(value)}
            ids={props.ids}
            end={c.end}
            empty={
              field.path[0] === "next" ? "(the following step)" : field.required ? null : "(none)"
            }
            onChange={(v) => set(v)}
          />
        </Field>
      );
    case "targets": {
      const list = Array.isArray(value)
        ? value.filter((x): x is string => typeof x === "string")
        : [];
      return (
        <Field id={fid} label={field.label} hint={field.hint}>
          <div className="chips">
            {list.map((t) => (
              <span key={t} className="chip mono">
                {t}
                <button
                  type="button"
                  aria-label={`remove ${t}`}
                  onClick={() => set(list.filter((x) => x !== t))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <TargetSelect
            id={fid}
            value={undefined}
            ids={props.ids.filter((x) => !list.includes(x))}
            end={false}
            empty="+ add a branch"
            onChange={(v) => v && set([...list, v])}
          />
        </Field>
      );
    }
    case "cases": {
      // Entries that are not cases stay as they are, for the JSON view to fix.
      const cases: unknown[] = Array.isArray(value) ? value : [];
      const put = (next: unknown[]) => store.setStepField(id, field.path, next, merge);
      const edit = (i: number, patch: Record<string, unknown>) =>
        put(cases.map((x, j) => (j === i ? { ...obj(x), ...patch } : x)));
      return (
        <fieldset className="group">
          <legend>{field.label}</legend>
          {cases.map((entry, i) => {
            const cs = obj(entry);
            if (!cs) {
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: cases are positional
                <div key={i} className="malformed" data-testid="malformed">
                  case {i + 1} is not a case ({JSON.stringify(entry) ?? "nothing"}): fix it in the
                  JSON
                </div>
              );
            }
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: cases are positional
              <div key={i} className="case-row">
                <ConditionInput
                  id={`${fid}-${i}-when`}
                  label={`case ${i + 1} when`}
                  value={str(cs.when)}
                  placeholder="condition"
                  onChange={(v) => edit(i, { when: v ?? "" })}
                />
                <TargetSelect
                  id={`${fid}-${i}-goto`}
                  label={`case ${i + 1} goto`}
                  self={id}
                  value={str(cs.goto)}
                  ids={props.ids}
                  end
                  empty={null}
                  onChange={(v) => edit(i, { goto: v ?? "end" })}
                />
                <button
                  type="button"
                  aria-label={`remove case ${i + 1}`}
                  onClick={() => put(cases.filter((_, j) => j !== i))}
                >
                  ×
                </button>
              </div>
            );
          })}
          <button type="button" onClick={() => put([...cases, { when: "true", goto: "end" }])}>
            + Add case
          </button>
        </fieldset>
      );
    }
    case "routes": {
      const on = obj(value) ?? {};
      const action = actionOf(catalog, str(step.action));
      const outcomes = props.editor.outcomes?.(store.getState().doc, id) ?? [
        ...(action?.outcomes ?? []),
        ...Object.keys(on).filter((k) => !action?.outcomes.includes(k)),
      ];
      if (outcomes.length === 0) return null;
      return (
        <fieldset className="group">
          <legend>{field.label}</legend>
          {field.hint ? <div className="field-hint">{field.hint}</div> : null}
          {outcomes.map((o) => {
            const several = Array.isArray(on[o]) ? (on[o] as unknown[]).map(String) : null;
            return (
              <div key={o} className="route-row">
                <label htmlFor={`${fid}-${o}`} title={tipOf(o, outcomeWords(o))}>
                  {outcomeWords(o)}
                </label>
                <TargetSelect
                  id={`${fid}-${o}`}
                  label={`on ${o}`}
                  self={id}
                  several={several ? `${listed(several)}, side by side` : undefined}
                  value={str(on[o])}
                  ids={props.ids}
                  end={c.end ?? true}
                  empty={c.unset ?? "(next)"}
                  onChange={(v) => set(v, [...field.path, o])}
                />
              </div>
            );
          })}
        </fieldset>
      );
    }
    case "retry": {
      const retry = obj(value);
      return (
        <fieldset className="group">
          <legend>{field.label}</legend>
          <div className="pair">
            <Field id={`${fid}-max`} label="Retry max">
              <NumberInput
                id={`${fid}-max`}
                value={typeof retry?.max === "number" ? retry.max : undefined}
                written={retry && writtenNumber(retry, "max")}
                integer
                min={0}
                optional
                placeholder="no retry"
                onChange={(v) =>
                  v === undefined
                    ? store.setStepField(id, field.path, undefined)
                    : set(v, [...field.path, "max"])
                }
              />
            </Field>
            <ValueField
              id={`${fid}-backoff`}
              label="Backoff"
              control={{ type: "time", unit: "ms", min: 0 }}
              value={retry?.backoff_ms}
              written={retry ? writtenNumber(retry, "backoff_ms") : undefined}
              onChange={(v) => set(v, [...field.path, "backoff_ms"])}
            />
          </div>
        </fieldset>
      );
    }
    case "action": {
      const current = actionOf(catalog, str(value));
      return (
        <Field
          id={fid}
          label={field.label}
          hint={
            current ? (
              <span>{aboutAction(current, catalog.levels)}</span>
            ) : (
              <span className="warn-text">not in the list of actions</span>
            )
          }
        >
          <ActionPick
            id={fid}
            source={props.store.source}
            catalog={catalog}
            value={str(value)}
            onPick={(picked) => {
              const next = actionOf(catalog, picked);
              const kind = props.graph?.nodes.find((n) => n.id === id)?.kind ?? "action";
              if (next) setAction(store, { id, kind }, next);
            }}
          />
        </Field>
      );
    }
    case "params": {
      const action = actionOf(catalog, str(step.action));
      if (!action) return null;
      const params = obj(value) ?? {};
      return (
        <fieldset className="group">
          <legend>{field.label}</legend>
          <ParamsForm
            action={action}
            params={params}
            graph={props.graph}
            variables={(name) => props.editor.variablesFor?.(store.getState().doc, id, name) ?? []}
            variableName={(v) => props.editor.variableName?.(store.getState().doc, v)}
            written={(name) => props.editor.writtenInput?.(store.getState().doc, id, name)}
            issues={props.issues}
            onChange={(name, v, edit) =>
              put([...field.path, name], v, `${merge}.${name}${editKey(edit)}`)
            }
          />
        </fieldset>
      );
    }
    case "callParams":
      return (
        <fieldset className="group">
          <legend>{field.label}</legend>
          {obj(value) || value === undefined ? (
            <CallParams
              readParams={props.readParams}
              flow={str(step.flow)}
              range={str(step.range)}
              params={obj(value) ?? {}}
              graph={props.graph}
              onChange={(name, v, edit) =>
                put([...field.path, name], v, `${merge}.${name}${editKey(edit)}`)
              }
            />
          ) : (
            <ValueField
              id={fid}
              label={field.label}
              control={{ type: "record", fields: [] }}
              value={value}
              onChange={(v) => set(v)}
            />
          )}
        </fieldset>
      );
    case "role": {
      const action = actionOf(catalog, str(step.action));
      const roles = action?.roles ?? [];
      return (
        <Field
          id={fid}
          label={field.label}
          hint={roles.length ? `allowed: ${roles.join(", ")}` : "any role may run it"}
        >
          <TextInput
            id={fid}
            value={str(value)}
            suggest={roles}
            optional
            onChange={(v) => set(v)}
          />
        </Field>
      );
    }
    case "flow":
      return (
        <Field id={fid} label={field.label} hint={field.hint}>
          <TextInput
            id={fid}
            mono
            value={str(value)}
            suggest={props.flowIds ?? []}
            onChange={(v) => set(v)}
          />
        </Field>
      );
    case "value":
      return (
        <ValueField
          id={fid}
          label={field.label}
          hint={field.hint}
          control={c.of}
          value={value}
          written={written}
          required={field.required}
          onChange={(v, edit) => {
            // A group whose members are written each by itself: only the one that changed.
            const name = field.apart ? edit?.at[0] : undefined;
            if (name !== undefined) {
              put([...field.path, name], obj(v)?.[name], `${merge}${editKey(edit)}`);
            } else put([...field.path], v, `${merge}${editKey(edit)}`);
          }}
        />
      );
    default:
      return null;
  }
}

/** A flow's limits: those the catalog has a floor for, and the others it sets. */
function Limits(props: {
  base: string;
  catalog: ActionCatalog;
  limits: Record<string, unknown>;
  /** What is wrong in the file, and where the flow's own object is in it. */
  issues: readonly LocatedIssue[];
  at: string;
  set: (path: string[], v: unknown) => void;
}) {
  const { base, catalog, limits, set } = props;
  /**
   * What the checks say of a limit beyond its own bounds, in words: a part of a run that may not
   * outlast the run, or else the check's own message.
   */
  const beyond = (name: string): string | undefined => {
    const said = props.issues.find((i) => i.pointer === `${props.at}/limits/${name}`);
    if (!said) return undefined;
    const run = limits.run_ttl_ms;
    const v = limits[name];
    return name !== "run_ttl_ms" && typeof run === "number" && typeof v === "number" && v > run
      ? WORDS.longerThan(timeTitle("run_ttl_ms").toLowerCase(), timeText(run, "ms"))
      : said.message;
  };
  const limitNames = [
    ...catalog.flowFloors.map((f) => f.param),
    ...Object.keys(limits).filter((k) => !catalog.flowFloors.some((f) => f.param === k)),
  ];
  if (limitNames.length === 0) return null;
  return (
    <fieldset className="group">
      <legend>Limits</legend>
      {limitNames.map((name) => {
        const floor = catalog.flowFloors.find((f) => f.param === name);
        const time = timeOf(name, { type: "integer" });
        if (time) {
          // The bounds are beside it, and what is wrong is said in the floor's words.
          const zero = floor?.zero === "unbounded";
          return (
            <ValueField
              key={name}
              id={`${base}-l-${name}`}
              label={timeTitle(name)}
              name={name}
              control={{ ...time, ...(zero ? { zero: true as const } : {}) }}
              value={limits[name]}
              aside={<FloorNote name={name} floor={floor} time={time.unit} />}
              problem={
                (floor ? loosens(floor, limits[name], time.unit) : undefined) ?? beyond(name)
              }
              problemTestId={`loosened-${name}`}
              onChange={(v) => set(["limits", name], v)}
            />
          );
        }
        const value = typeof limits[name] === "number" ? (limits[name] as number) : undefined;
        return (
          <Field
            key={name}
            id={`${base}-l-${name}`}
            label={nameWords(name)}
            name={name}
            error={(floor ? loosens(floor, value) : undefined) ?? beyond(name)}
            errorTestId={`loosened-${name}`}
            aside={<FloorNote name={name} floor={floor} />}
          >
            <NumberInput
              id={`${base}-l-${name}`}
              value={value}
              written={writtenNumber(limits, name)}
              min={0}
              optional
              placeholder="not set"
              onChange={(v) => set(["limits", name], v)}
            />
          </Field>
        );
      })}
    </fieldset>
  );
}

/** A flow whose source says which fields it has: a playbook of a Lite pack. */
function FieldsPanel(
  props: InspectorProps & {
    // biome-ignore lint/suspicious/noExplicitAny: any source's document
    editor: SourceEditor<any>;
    fields: readonly StepField[];
    // biome-ignore lint/suspicious/noExplicitAny: any source's document
    doc: any;
    graph: FlowGraph | null;
    /** What is wrong in the file. */
    found: readonly LocatedIssue[];
  },
) {
  const { store, catalog, editor, doc } = props;
  const base = useId();
  const flow = editor.flow?.(doc);
  if (!flow) return <div className="empty">This file has no such flow.</div>;
  const needs = editor.requirements?.(doc, catalog) ?? [];
  return (
    <div className="panel-body">
      <div className="inspector-head">
        <span className="kind-badge flow">flow</span>
        <h2 className="mono">{props.graph?.id ?? "(no id)"}</h2>
      </div>
      <p className="muted small">Select a step in the graph to edit it.</p>
      {props.fields.map((field) => (
        <StepFieldEditor
          key={field.path.join(".")}
          {...props}
          id="flow"
          step={flow}
          field={field}
          ids={editor.stepIds(doc)}
          base={base}
          put={(path, v, merge) => store.setField(path, v, merge)}
        />
      ))}
      <Limits
        base={base}
        catalog={catalog}
        limits={obj(flow.limits) ?? {}}
        issues={props.found}
        at={editor.flowPointer?.(doc) ?? ""}
        set={(path, v) => store.setField(path, v, `flow:${path.join(".")}`)}
      />
      {needs.length ? (
        <div className="field" data-testid="needs">
          <div className="field-head">
            <span className="label">Needs</span>
          </div>
          <ul className="needs">
            {needs.map((n) => (
              <li key={n.path.join(".")} className={n.met ? undefined : "warn-text"}>
                <span className="mono">{n.label}</span>:{" "}
                {n.declared ? `has ${n.declared}` : "not set"}
                {n.minimum ? `, needs ${n.minimum}` : ""}
                {n.why ? ` (${n.why})` : ""}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** The choice of a type the editor has no words for. */
const ODD = "\u0000odd";

const ANY: ValueControl = { type: "any" };
/** The control for a parameter's default, by its type. */
const DEFAULTS: Record<string, ValueControl> = {
  string: { type: "text" },
  integer: { type: "number", integer: true },
  number: { type: "number" },
  boolean: {
    type: "choice",
    options: [
      { value: true, label: "yes" },
      { value: false, label: "no" },
    ],
  },
  array: { type: "rows", item: ANY, noun: "item", start: "", unset: "No default." },
  object: { type: "entries", key: { label: "name" }, value: ANY, noun: "value", start: "" },
};

/**
 * The parameters a step gives the flow it calls: the ones that flow declares, or any name while
 * it is not known what it declares.
 */
function CallParams(
  props: Pick<InspectorProps, "readParams"> & {
    flow: string | undefined;
    range: string | undefined;
    params: Record<string, unknown>;
    graph: FlowGraph | null;
    onChange: (name: string, value: unknown, edit?: Edit) => void;
  },
) {
  const { flow, range, readParams } = props;
  const [read, setRead] = useState<{ of: string; params: Record<string, unknown> | null }>();
  const of = JSON.stringify([flow, range]);
  useEffect(() => {
    let on = true;
    const done = (params: Record<string, unknown> | null) => on && setRead({ of, params });
    if (!flow || !range || !readParams) done(null);
    else readParams(flow, range).then(done, () => done(null));
    return () => {
      on = false;
    };
  }, [of, flow, range, readParams]);
  const declared = read?.of === of ? read.params : null;
  const asking = Boolean(flow && range && readParams) && read?.of !== of;
  const action = useMemo(
    (): CatalogAction => ({
      id: flow ?? "the flow",
      title: flow ?? "",
      inputs: { type: "object", properties: declared ?? {} },
      outcomes: [],
      floors: [],
    }),
    [flow, declared],
  );
  if (asking) return <p className="muted small">{WORDS.lookingUp(flow as string)}</p>;
  return (
    <>
      {declared ? null : (
        <p className="muted small">
          {flow ? `What ${flow} takes is not known here, so any name can be given.` : ""}
        </p>
      )}
      <ParamsForm
        action={action}
        params={props.params}
        graph={props.graph}
        open={!declared}
        given={Boolean(declared)}
        onChange={props.onChange}
      />
    </>
  );
}

/** The flow itself: title, description, triggers, parameters, limits, engine, changelog. */
function FlowPanel(
  props: InspectorProps & {
    doc: unknown;
    graph: FlowGraph | null;
    /** What is wrong in the file. */
    found: readonly LocatedIssue[];
  },
) {
  const { store, catalog, graph } = props;
  const base = useId();
  const doc = (obj(props.doc) ?? {}) as Record<string, unknown>;
  const set = (path: string[], v: unknown) => store.setField(path, v, `flow:${path.join(".")}`);
  const triggers = obj(doc.triggers) ?? {};
  const params = obj(doc.params) ?? {};
  const limits = obj(doc.limits) ?? {};
  const need = graph ? requiredEngine(graph, catalog) : null;
  const [newTrigger, setNewTrigger] = useState("");
  const [newParam, setNewParam] = useState("");
  useTyping(newTrigger.trim() !== "" || newParam.trim() !== "");
  const off = (field: string) => store.editor?.fieldOff?.([field]);
  const fired = triggersOf(catalog);
  return (
    <div className="panel-body">
      <div className="inspector-head">
        <span className="kind-badge flow">flow</span>
        <h2 className="mono">{str(doc.id) ?? "(no id)"}</h2>
      </div>
      <p className="muted small">Select a step in the graph to edit it.</p>
      <Field id={`${base}-title`} label="Title">
        <TextInput
          id={`${base}-title`}
          value={str(doc.title)}
          onChange={(v) => set(["title"], v)}
        />
      </Field>
      <Field id={`${base}-desc`} label="Description">
        <TextInput
          id={`${base}-desc`}
          multiline
          value={str(doc.description)}
          onChange={(v) => set(["description"], v)}
        />
      </Field>
      <Field
        id={`${base}-version`}
        label="Version"
        hint="Three numbers, such as 1.4.0: the first for a change that breaks what calls it"
      >
        <TextInput
          id={`${base}-version`}
          mono
          value={str(doc.version)}
          onChange={(v) => set(["version"], v)}
        />
      </Field>

      <fieldset className="group">
        <legend>Triggers</legend>
        {Object.entries(triggers).map(([name, rule]) => {
          const r = obj(rule) ?? {};
          const outcomes = Array.isArray(r.outcomes)
            ? r.outcomes.filter((x): x is string => typeof x === "string")
            : [];
          return (
            <div key={name} className="trigger" data-testid={`trigger-${name}`}>
              <div className="trigger-head">
                <span className="mono">{name}</span>
                <button
                  type="button"
                  className="link"
                  aria-label={`remove trigger ${name}`}
                  onClick={() => set(["triggers", name], undefined)}
                >
                  Remove
                </button>
              </div>
              <div className="pair">
                <ValueField
                  id={`${base}-t-${name}-skip`}
                  label="Skip if done within"
                  control={{ type: "time", unit: "s", min: 0 }}
                  value={r.skip_if_completed_within_secs}
                  written={writtenNumber(r, "skip_if_completed_within_secs")}
                  onChange={(v) => set(["triggers", name, "skip_if_completed_within_secs"], v)}
                />
                <Field id={`${base}-t-${name}-out`} label="Expects outcomes">
                  <ListInput
                    id={`${base}-t-${name}-out`}
                    placeholder="any"
                    value={outcomes}
                    onCommit={(list) =>
                      set(["triggers", name, "outcomes"], list.length ? list : undefined)
                    }
                  />
                </Field>
              </div>
            </div>
          );
        })}
        <form
          className="add-row"
          onSubmit={(e) => {
            e.preventDefault();
            const n = newTrigger.trim();
            if (n && !Object.hasOwn(triggers, n) && store.setField(["triggers", n], {}))
              setNewTrigger("");
          }}
        >
          {fired ? (
            <select
              aria-label="new trigger"
              value={newTrigger}
              onChange={(e) => setNewTrigger(e.target.value)}
            >
              <option value="">(choose a trigger)</option>
              {fired
                .filter((t) => !Object.hasOwn(triggers, t.id))
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title ? `${t.title} (${t.id})` : t.id}
                  </option>
                ))}
            </select>
          ) : (
            <input
              aria-label="new trigger"
              placeholder="new trigger, e.g. person-request"
              value={newTrigger}
              onChange={(e) => setNewTrigger(e.target.value)}
            />
          )}
          <button type="submit">Add</button>
        </form>
      </fieldset>

      <Off why={off("params")}>
        <fieldset className="group">
          <legend>Parameters</legend>
          {Object.keys(params).length === 0 ? (
            <p className="muted small">
              No parameters. Steps refer to one as {'{"$param": name}'}.
            </p>
          ) : null}
          {Object.entries(params).map(([name, spec]) => {
            const p = obj(spec) ?? {};
            const type = str(p.type);
            // A type the editor has no words for is shown as the file has it, and kept.
            const odd =
              p.type !== undefined && (type === undefined || !Object.hasOwn(TYPE_WORDS, type));
            return (
              <div key={name} className="param-decl">
                <div className="trigger-head">
                  <span className="mono">{name}</span>
                  <select
                    aria-label={`${name} type`}
                    value={odd ? ODD : (type ?? "")}
                    onChange={(e) => {
                      if (e.target.value === ODD) return;
                      set(
                        ["params", name, "type"],
                        e.target.value === "" ? undefined : e.target.value,
                      );
                    }}
                  >
                    <option value="">(any type)</option>
                    {Object.entries(TYPE_WORDS).map(([t, word]) => (
                      <option key={t} value={t}>
                        {word}
                      </option>
                    ))}
                    {odd ? (
                      <option value={ODD}>
                        {typeWord(p.type)} ({WORDS.notOffered})
                      </option>
                    ) : null}
                  </select>
                  <button
                    type="button"
                    className="link"
                    aria-label={`remove parameter ${name}`}
                    onClick={() => set(["params", name], undefined)}
                  >
                    Remove
                  </button>
                </div>
                <ValueField
                  id={`${base}-p-${name}-default`}
                  label={`${name} default`}
                  control={
                    type !== undefined && Object.hasOwn(DEFAULTS, type)
                      ? (DEFAULTS[type] as ValueControl)
                      : ANY
                  }
                  value={p.default}
                  written={writtenNumber(p, "default")}
                  hint={str(p.description)}
                  onChange={(v, edit) =>
                    store.setField(
                      ["params", name, "default"],
                      v,
                      `flow:params.${name}.default${editKey(edit)}`,
                    )
                  }
                />
              </div>
            );
          })}
          <form
            className="add-row"
            onSubmit={(e) => {
              e.preventDefault();
              const n = newParam.trim();
              if (
                n &&
                !Object.hasOwn(params, n) &&
                store.setField(["params", n], { type: "string" })
              ) {
                setNewParam("");
              }
            }}
          >
            <input
              aria-label="new parameter"
              placeholder="new parameter name"
              value={newParam}
              onChange={(e) => setNewParam(e.target.value)}
            />
            <button type="submit">Add</button>
          </form>
        </fieldset>
      </Off>

      <Off why={off("limits")}>
        <Limits
          base={base}
          catalog={catalog}
          limits={limits}
          issues={props.found}
          at=""
          set={set}
        />
      </Off>

      <Field
        id={`${base}-engine`}
        label="Engine"
        name="requires.engine"
        hint={
          need ? (
            <span data-testid="engine-needed">
              needs &gt;={need.version} (it uses{" "}
              {need.because.map((f) => featureWords(f, catalog)).join(", ")})
            </span>
          ) : undefined
        }
      >
        <TextInput
          id={`${base}-engine`}
          mono
          placeholder={`>=${catalog.engine?.baseline ?? 1}`}
          value={str(obj(doc.requires)?.engine)}
          optional
          onChange={(v) => set(["requires", "engine"], v)}
        />
      </Field>
      <Off why={off("changelog")}>
        <Field id={`${base}-changelog`} label="Changelog" hint="what changed in this version">
          <TextInput
            id={`${base}-changelog`}
            multiline
            optional
            value={str(doc.changelog)}
            onChange={(v) => set(["changelog"], v)}
          />
        </Field>
      </Off>
    </div>
  );
}
