/**
 * A Brain flow file: an Elsa 3 workflow definition, as Elsa Studio exports it, whose root is a
 * flowchart. Tamma adds its version and pools in `customProperties`, and what the flow needs in
 * `requires`. Every other field stays exactly as the file has it.
 */
export interface BrainFlow {
  $schema?: string;
  definitionId: string;
  name: string;
  description?: string;
  /** Elsa's own whole-number version: the place of this file in the flow's history. */
  version: number;
  requires: { engine: string; flows?: Record<string, string> };
  customProperties: Record<string, unknown>;
  variables: BrainVariable[];
  inputs?: unknown[];
  outputs?: unknown[];
  outcomes?: string[];
  options?: Record<string, unknown>;
  root: BrainFlowchart;
  [key: string]: unknown;
}

export interface BrainFlowchart {
  id: string;
  nodeId?: string;
  type: string;
  variables?: unknown[];
  activities: BrainActivity[];
  connections: BrainConnection[];
  [key: string]: unknown;
}

/** One step. Any other property is an input (an expression) or an output (a variable) of its type. */
export interface BrainActivity {
  id: string;
  nodeId?: string;
  name?: string;
  type: string;
  version?: number;
  customProperties?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface BrainConnection {
  source: { activity: string; port?: string };
  target: { activity: string; port?: string };
  vertices?: unknown[];
  [key: string]: unknown;
}

export interface BrainVariable {
  id: string;
  name: string;
  typeName: string;
  isArray?: boolean;
  value?: unknown;
  storageDriverTypeName?: string;
  [key: string]: unknown;
}

/** The keys Tamma adds to `customProperties`. */
export const FLOW_VERSION = "tamma:flowVersion";
export const POOLS = "tamma:pools";
export const ROLLBACK_OF = "tamma:rollbackOf";

/** The activity properties that are not an input or an output. */
export const OWN_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "nodeId",
  "name",
  "type",
  "version",
  "customProperties",
  "metadata",
]);

/** The flow id Tamma accepts, as the schema writes it. */
export const FLOW_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
/** The step id Tamma accepts. */
export const STEP_ID = /^[A-Za-z][A-Za-z0-9_]*$/;
/** The largest whole number Elsa and the cell read a version or an engine into. */
export const INT32_MAX = 2147483647;

export const obj = (v: unknown): Record<string, unknown> | undefined =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
export const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Each step of a document of any shape, with its place in `root.activities`. */
export function activitiesOf(doc: unknown): { a: Record<string, unknown>; index: number }[] {
  return list(obj(obj(doc)?.root)?.activities).flatMap((x, index) => {
    const a = obj(x);
    return a ? [{ a, index }] : [];
  });
}

export interface Link {
  index: number;
  from: string;
  /** The outcome it follows; undefined when the file names none, which Elsa reads as `Done`. */
  port: string | undefined;
  to: string;
}

/** Each connection that names two steps, with its place in `root.connections`. */
export function linksOf(doc: unknown): Link[] {
  return list(obj(obj(doc)?.root)?.connections).flatMap((x, index) => {
    const source = obj(obj(x)?.source);
    const from = str(source?.activity);
    const to = str(obj(obj(x)?.target)?.activity);
    return from === undefined || to === undefined
      ? []
      : [{ index, from, port: str(source?.port), to }];
  });
}

/** The version, id and Elsa version a document declares. */
export function flowTag(doc: unknown): { id?: string; version?: string } {
  const d = obj(doc);
  const id = str(d?.definitionId);
  const version = str(obj(d?.customProperties)?.[FLOW_VERSION]);
  return {
    ...(id !== undefined ? { id } : {}),
    ...(version !== undefined ? { version } : {}),
  };
}

/** The variables a flow declares: its own, and its flowchart's. */
export function variablesOf(doc: unknown): Map<string, Record<string, unknown>> {
  const d = obj(doc);
  const out = new Map<string, Record<string, unknown>>();
  for (const x of [...list(d?.variables), ...list(obj(d?.root)?.variables)]) {
    const v = obj(x);
    const id = str(v?.id);
    if (v && id !== undefined && !out.has(id)) out.set(id, v);
  }
  return out;
}

/** What an input of a step holds. */
export type Held =
  | { kind: "none" }
  | { kind: "literal"; value: unknown }
  | { kind: "variable"; id: string | undefined }
  | { kind: "other"; expression: unknown };

export function heldBy(input: unknown): Held {
  const expression = obj(obj(input)?.expression);
  if (!expression) return { kind: "none" };
  if (expression.type === "Literal") return { kind: "literal", value: expression.value };
  if (expression.type === "Variable")
    return { kind: "variable", id: str(obj(expression.value)?.id) };
  return { kind: "other", expression };
}
