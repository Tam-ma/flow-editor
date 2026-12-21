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
import type { Position } from "./locate.ts";
import type { SourceVersions } from "./versions/model.ts";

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
  /**
   * The source's own name for where the route goes, when it says more than `to`: Lite's
   * `goto`, `retry` (back to the same step), and `complete`, `escalate` or `halt` (to the end).
   */
  target?: string;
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
  /** JSON pointer to the limits object; defaults to `/limits`. */
  limitsPointer?: string;
  /**
   * Set when the source lets steps repeat without a loop step (Lite: routes may go back to an
   * earlier stage, and its run limits bound the run): no `unbounded-cycle` is reported.
   */
  cyclesAllowed?: boolean;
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
  /**
   * Flows this one calls, by id, with the range each call pins. A source that pins ranges for the
   * flow as a whole (Brain) says where with `pointer`, and names the step only when it knows it.
   */
  calls: { flow: string; range?: string; nodeId?: string; pointer?: string }[];
}

/**
 * A code ceiling (or floor) on one parameter: a flow may tighten it, never loosen it. Numbers
 * have `min` and `max`; lists have an item count; text has a length in characters or UTF-8
 * bytes, and may be held to a set of characters.
 */
export interface Floor {
  /** The parameter (or limit) name. */
  param: string;
  /** The value may not be above this. */
  max?: number;
  /** The value may not be below this. */
  min?: number;
  /** A list may not have fewer items. */
  minItems?: number;
  /** A list may not have more items. */
  maxItems?: number;
  /** Text may not be shorter, in characters (code points). */
  minChars?: number;
  /** Text may not be longer, in characters (code points). */
  maxChars?: number;
  /** Text may not be shorter, in UTF-8 bytes. */
  minBytes?: number;
  /** Text may not be longer, in UTF-8 bytes. */
  maxBytes?: number;
  /**
   * The characters text may use, as a source's catalog writes them: space-separated ranges
   * (`A-Z`) and characters (`-_.:`).
   */
  chars?: string;
  /** `unbounded`: the number 0 means no bound, and is always allowed. */
  zero?: "unbounded";
  /**
   * Numbers under this one mean "not set" (the source's own default applies, or no bound), and
   * are always allowed.
   */
  unset?: { below: number };
  /** Where the bound applies, in the source's own terms (such as `workflows[].limits.run_ttl_ms`). */
  path?: string;
  note?: string;
}

/** What a catalog says of every action, whether a flow can call it or not. */
export interface ActionFacts {
  id: string;
  title: string;
  /** The level from the decide matrix (0 = never asks); left out by a source that has none. */
  level?: number;
  /** Whether it changes things; left out when the source does not say. */
  mutating?: boolean;
  /** What it does, in plain words. */
  description?: string;
  group?: { id: string; title: string };
}

/** An action the product has and no flow can call. Its inputs and outcomes are not known. */
export interface OtherAction extends ActionFacts {
  callable: false;
  not_callable_reason?: string;
}

/** An action a step can run. */
/** What is known of a text that holds JSON. */
export interface JsonText {
  /** The JSON Schema of what is in it, when that is known. */
  of?: Record<string, unknown>;
  /** Why it is edited as text, in a sentence. */
  why?: string;
}

export interface CatalogAction extends ActionFacts {
  /** The action whose approval level it uses, where that has an id of its own. */
  matrix_action?: string;
  /** JSON Schema of the parameters the action takes. */
  inputs: Record<string, unknown>;
  /** The inputs that are texts with JSON in them, by name. */
  jsonTexts?: Record<string, JsonText>;
  /** Outcomes a step running this action can end with. */
  outcomes: string[];
  outcome_descriptions?: Record<string, string>;
  floors: Floor[];
  /** Roles allowed to run it; empty means any. */
  roles?: string[];
}

export interface ActionCatalog {
  source: SourceId;
  /** Where the catalog came from: a stub kept here, or the file the source repo exports. */
  origin: "stub" | "exported";
  version: string;
  /** The actions a step can run, and no others. */
  actions: CatalogAction[];
  /** The other actions the product has, when the catalog lists them. */
  notCallable?: OtherAction[];
  /** The newest format of a definition the product reads, when the catalog says. */
  definitionFormat?: number;
  /** Every trigger something fires, when the catalog lists them: a flow can name no other. */
  triggers?: { id: string; title?: string }[];
  /** The ids of the workflows the product has built in, when the catalog lists them. */
  built_in?: string[];
  /** The approval levels that have a name. Each name is of its own level alone, none between two. */
  levels?: { level: number; title: string; description?: string }[];
  /** Ceilings on flow-level limits and loop bounds. */
  flowFloors: Floor[];
  /**
   * The engine API version (an integer) that introduced each feature a flow can use:
   * `kind:<step kind>`, `action:<action id>`, `trigger:<trigger id>`, `field:<name>` (such as
   * `field:retry`). Every step
   * kind the engine runs is listed; a kind that is not listed is refused, and the editor does not
   * offer it. Other features not listed need no particular engine.
   */
  engine?: {
    /** The engine a flow that declares nothing runs on. */
    baseline: number;
    /** The newest engine. */
    current: number;
    features: Record<string, number>;
    /** Whether `requires.engine` may have more parts, `>=N.M` (see `parseEngineRequirement`). */
    parts?: true;
  };
}

export type Severity = "error" | "warning" | "info";

export interface Issue {
  code: IssueCode;
  /** Where in the text, when no pointer applies (a parse error). */
  offset?: number;
  severity: Severity;
  /** What is wrong, as a sentence for the person. */
  message: string;
  /** The source's own name for the rule, when it has one; see `RULE_WORDS`. */
  rule?: string;
  /** What a tool or a check of the source said itself, where that is not for everyone. */
  detail?: string;
  /** The step it is about. */
  nodeId?: string;
  /** JSON pointer into the source document. */
  pointer?: string;
}

export const ISSUE_CODES = [
  "parse",
  /** What the review before a publish found. */
  "review",
  "schema",
  "duplicate-step",
  "unknown-action",
  "unknown-target",
  "unreachable",
  "dead-end",
  "no-entry",
  "missing-outcome",
  "unknown-outcome",
  "unbounded-loop",
  "unbounded-cycle",
  "invalid-loop",
  "unjoined-parallel",
  "loosened-floor",
  "bad-params",
  "role-not-allowed",
  "unknown-flow",
  "unknown-trigger",
  "requires-flows",
  "version-bump",
  "unknown-param",
  "unsatisfied-range",
  "engine-too-low",
  "unsupported-kind",
  "needs-newer-engine",
  "path-mismatch",
  "built-in-id",
  "contract",
  "format",
] as const;

export type IssueCode = (typeof ISSUE_CODES)[number];

/**
 * A file of a source's contract (a definition schema, the action catalog) as the host found it
 * in the checkout. One that is there but cannot be read is never taken for a missing one.
 */
export type ContractFile =
  | { state: "present"; name: string; text: string }
  | { state: "missing"; name: string }
  | { state: "unreadable"; name: string; message: string };

/**
 * A file of a product's folder that the editor uses its own copy of, as the folder has none. The
 * flows are then checked by that copy, which the product may not agree with.
 */
export interface OwnCopy {
  /** The file's name in the product's folder. */
  file: string;
  /** What it holds, in plain words. */
  what: string;
  /** The format of flow it matters to; to every flow when left out. */
  format?: number;
  /**
   * The folder does not have it. Without this or {@link unusable}, the folder's own file is passed
   * over all the same, as the copies are used together.
   */
  missing?: true;
  /** The folder has it, but it cannot be used. */
  unusable?: true;
}

/** Everything a check may look at besides the document itself. */
export interface ValidationContext {
  catalog: ActionCatalog;
  /**
   * Checks what a definition has also when it needs an engine newer than the one checked against,
   * which otherwise stops the checks there: for content that is to come back as it is.
   */
  pastEngine?: boolean;
  /** The shipped (main branch) text of the same flow, for the version rules. */
  shipped?: string;
  /**
   * What `shipped` is: the published version (when left out), or only the one before this, as
   * nothing says what is published. The problems call it so.
   */
  measuredFrom?: "published" | "previous";
  /**
   * Every published version of the flow there is, when they are known, `shipped` among them: for
   * rules that look further back than the last one. Empty when there is none, so it is new.
   */
  published?: readonly unknown[];
  /**
   * The versions in the checkout that are not published, as their files have them: a new version
   * comes after them too. One with the document's own version is the file that it was read from.
   */
  unpublished?: readonly unknown[];
  /** The engine to check against (a test run may target one); defaults to the catalog's current. */
  engine?: number;
  /** The file's path, for sources whose layout ties a path to the id and version. */
  file?: string;
  /** Flows known in the workspace, by id, with every version kept, for sub-flow calls. */
  knownFlows?: ReadonlyMap<string, readonly string[]>;
  /** Whether a version is in a range, as the source's runtime reads one; set for every check. */
  satisfies?(version: string, range: string): boolean;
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
  /**
   * Whether the source's runtime can read a version, when it reads them another way than
   * `major.minor.patch` with u32 numbers (Lite: u64 numbers and pre-releases). Such a source
   * reports the versions it cannot read in {@link validateSource}.
   */
  readsVersion?(version: string): boolean;
  /**
   * Set when the source checks what a flow declares it needs (`requires`) itself, because it
   * declares more than an engine, or only new versions have to (Lite). The shared checks then
   * only refuse a step kind no engine runs, and a flow that needs a newer engine.
   */
  checksRequires?: boolean;
  /**
   * The source's own version rules, run in place of the shared ones when the context has a
   * shipped version (Lite follows tamma-brain's).
   */
  checkVersion?(doc: Doc, shipped: Doc, ctx: ValidationContext): Issue[];
  /**
   * The version rules next to the versions that are not published (`ctx.unpublished`), for a source
   * that does not look at them itself. `shipped` is the newest published one, when there is one.
   */
  checkDrafts?(doc: Doc, shipped: Doc | undefined, ctx: ValidationContext): Issue[];
  /**
   * Every issue of the file, once each, for a source whose file holds more than the flow this
   * adapter is for (the other playbooks of a Lite pack): a save writes them all. Issues of
   * another flow name no step of this one's, only their place.
   */
  validateWhole?(text: string, ctx: ValidationContext): (Issue & Partial<Position>)[];
  /** The smallest bump from `before` to `after` by the source's own rules, with the reasons. */
  requiredBump?(
    before: Doc,
    after: Doc,
    catalog: ActionCatalog,
  ): { bump: "none" | "patch" | "minor" | "major"; reasons: string[] };
  /** The source cannot read a byte order mark, so a file that is changed is written without one. */
  noByteOrderMark?: true;
  /** Structured edits, for the graph view and the inspector; a source without it is read-only. */
  editor?: SourceEditor<Doc>;
  /** What the history, the comparisons, rollbacks and callers need of the source's files. */
  versions?: SourceVersions<Doc>;
}
