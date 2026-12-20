/**
 * The editor's common flow model.
 *
 * Every source (Desktop local flows, Lite playbooks, Brain Elsa workflows) keeps its own file
 * format; the source file stays the document of record. A source adapter projects a document
 * into a {@link FlowGraph} for the graph view and the shared checks, and applies edits back to
 * the document. The graph and the JSON view stay in sync because both are derived from the same
 * document after every edit.
 */

import type { SourceEditor } from "./editor.ts";

/** Which repository a flow comes from. */
export type SourceId = "desktop" | "lite" | "brain";

/** The kinds of step the editor knows. A source supports a subset. */
export type NodeKind =
  "action" | "branch" | "parallel" | "join" | "call" | "loop" | "wait" | "gate" | "outcome";

/** The pseudo-node a route names to end the flow. */
export const END = "$end";

export interface RetryPolicy {
  max: number;
  backoffMs?: number;
}

export interface FlowNode {
  id: string;
  kind: NodeKind;
  title?: string;
  /** Catalog action id (kind `action`, and any source whose steps each run one action). */
  action?: string;
  role?: string;
  params?: Record<string, unknown>;
  /** Kind `call`: the flow it runs. */
  callee?: string;
  /** Kind `call`: the version range it pins, such as `^1.2`. */
  calleeRange?: string;
  /** Kind `loop`: the most times the body runs. */
  maxIterations?: number;
  /** Kind `outcome`: the outcome the flow ends with. */
  outcome?: string;
  retry?: RetryPolicy;
  /**
   * The outcomes this step routes explicitly (kind `action`/`call`); a route for an outcome
   * the action cannot produce is an error.
   */
  routedOutcomes?: string[];
  /** JSON pointer to the step in the source document. */
  pointer: string;
  /** JSON pointer to its parameters; defaults to `<pointer>/params`. */
  paramsPointer?: string;
  /** Kind `parallel`: the join its branches must meet at. */
  join?: string;
}

export type EdgeKind =
  | "next" // default successor
  | "on" // an outcome route
  | "case" // a branch condition
  | "else" // a branch fallback
  | "fork" // parallel start
  | "body" // loop body entry
  | "approved"
  | "rejected"
  | "timeout";

export interface FlowEdge {
  from: string;
  /** A node id, or {@link END}. */
  to: string;
  kind: EdgeKind;
  label?: string;
}

/** A parameter the flow declares, with its default. Steps may refer to it. */
export interface FlowParam {
  type?: string;
  default?: unknown;
  description?: string;
  /** JSON pointer to the parameter's declaration. */
  pointer?: string;
}

export interface FlowGraph {
  source: SourceId;
  id: string;
  /** Semver (`major.minor.patch`); a source with integer versions reads `N` as `N.0.0`. */
  version: string;
  title: string;
  description?: string;
  /** The first step, or null when the flow has none. */
  entry: string | null;
  nodes: FlowNode[];
  edges: FlowEdge[];
  /** Flow-level limits (tighten-only against the catalog's flow floors). */
  limits: Record<string, number>;
  params: Record<string, FlowParam>;
  /** Names of what may start the flow. */
  triggers: string[];
  /** Each trigger's rule, as stable JSON, when the source has rules: a changed rule is major. */
  triggerRules?: Record<string, string>;
  /** JSON pointer to the list of steps, for issues about the flow's steps as a whole. */
  stepsPointer?: string;
  /** Features the source knows the flow uses beyond its steps (such as `format:2`). */
  features?: string[];
  /**
   * Outcomes the flow's triggers or callers rely on, each with where it is named
   * (a JSON pointer). Each must be an outcome the flow can end with.
   */
  expectedOutcomes: { outcome: string; pointer: string }[];
  /** What the flow declares it needs to run: `engine` as written, such as `">=2"`. */
  requires?: { engine?: string; pointer: string };
  /** Flows this one calls, by id, with the range each call pins. */
  calls: { flow: string; range?: string; nodeId: string }[];
}

/** A numeric code ceiling (or floor) on one parameter: a flow may tighten it, never loosen it. */
export interface Floor {
  /** The parameter (or limit) name. */
  param: string;
  /** The value may not be above this. */
  max?: number;
  /** The value may not be below this. */
  min?: number;
  note?: string;
}

export interface CatalogAction {
  id: string;
  title: string;
  /** The level from the decide matrix (0 = never asks). */
  level: number;
  mutating: boolean;
  /** JSON Schema of the parameters the action takes. */
  inputs: Record<string, unknown>;
  /** Outcomes a step running this action can end with. */
  outcomes: string[];
  floors: Floor[];
  /** Roles allowed to run it; empty means any. */
  roles?: string[];
}

export interface ActionCatalog {
  source: SourceId;
  /** Where the catalog came from: a stub kept here, or the file the source repo exports. */
  origin: "stub" | "exported";
  version: string;
  actions: CatalogAction[];
  /** Ceilings on flow-level limits and loop bounds. */
  flowFloors: Floor[];
  /**
   * The engine API version (an integer) that introduced each feature a flow can use:
   * `kind:<step kind>`, `action:<action id>`, `field:<name>` (such as `field:retry`). Every step
   * kind the engine runs is listed; a kind that is not listed is refused, and the editor does not
   * offer it. Other features not listed need no particular engine.
   */
  engine?: {
    /** The engine a flow that declares nothing runs on. */
    baseline: number;
    /** The newest engine. */
    current: number;
    features: Record<string, number>;
  };
}

export type Severity = "error" | "warning" | "info";

export interface Issue {
  code: IssueCode;
  /** Where in the text, when no pointer applies (a parse error). */
  offset?: number;
  severity: Severity;
  message: string;
  /** The step it is about. */
  nodeId?: string;
  /** JSON pointer into the source document. */
  pointer?: string;
}

export type IssueCode =
  | "parse"
  | "schema"
  | "duplicate-step"
  | "unknown-action"
  | "unknown-target"
  | "unreachable"
  | "dead-end"
  | "no-entry"
  | "missing-outcome"
  | "unknown-outcome"
  | "unbounded-loop"
  | "unbounded-cycle"
  | "unjoined-parallel"
  | "loosened-floor"
  | "bad-params"
  | "role-not-allowed"
  | "unknown-flow"
  | "version-bump"
  | "unknown-param"
  | "unsatisfied-range"
  | "engine-too-low"
  | "unsupported-kind"
  | "needs-newer-engine"
  | "path-mismatch"
  | "contract"
  | "format";

/**
 * A file of a source's contract (a definition schema, the action catalog) as the host found it
 * in the checkout. One that is there but cannot be read is never taken for a missing one.
 */
export type ContractFile =
  | { state: "present"; name: string; text: string }
  | { state: "missing"; name: string }
  | { state: "unreadable"; name: string; message: string };

/** Everything a check may look at besides the document itself. */
export interface ValidationContext {
  catalog: ActionCatalog;
  /** The shipped (main branch) text of the same flow, for the version rules. */
  shipped?: string;
  /** The engine to check against (a test run may target one); defaults to the catalog's current. */
  engine?: number;
  /** The file's path, for sources whose layout ties a path to the id and version. */
  file?: string;
  /** Flows known in the workspace, by id, with every version kept, for sub-flow calls. */
  knownFlows?: ReadonlyMap<string, readonly string[]>;
}

/** What a source adapter gives the core. */
export interface SourceAdapter<Doc = unknown> {
  source: SourceId;
  displayName: string;
  /** Parses a definition file; never throws. */
  parse(text: string): { doc: Doc; issues: Issue[] } | { doc: null; issues: Issue[] };
  /** Writes a document in the source repo's own file style. */
  serialize(doc: Doc): string;
  toGraph(doc: Doc, catalog: ActionCatalog): FlowGraph;
  /** Checks only this source knows (its schema, its own rules). */
  validateSource(doc: Doc, ctx: ValidationContext): Issue[];
  /** The document without the parts that do not change behaviour, for the version rules. */
  canonical(doc: Doc): unknown;
  /** Structured edits, for the graph view and the inspector; a source without it is read-only. */
  editor?: SourceEditor<Doc>;
}
