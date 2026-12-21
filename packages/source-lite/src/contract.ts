import {
  type ActionCatalog,
  type CatalogAction,
  type Floor,
  featureWords,
} from "@flow-editor/core";
import catalogJson from "../contract/lite-catalog.json" with { type: "json" };
import schemaJson from "../contract/lite-pack.schema.json" with { type: "json" };
import { LITE_RELEASE_SCHEMA, type LiteBuild, type LiteRelease } from "./releases.ts";

/** Where tamma-brain exports the Lite contract, relative to its checkout. */
export const LITE_SCHEMA_PATH = "schemas/flows/v1/lite-pack.schema.json";
export const LITE_CATALOG_PATH = "schemas/flows/v1/lite-catalog.json";
/** Where the source packs live, relative to a tamma-brain checkout. */
export const LITE_PACKS_PATH = "crates/tamma-brain-core/packs";

/** The tamma-brain commit the pinned copies under contract/ come from (tamma-brain main after PR #50 merged). */
export const PINNED_COMMIT = "232bfe42c77b5fae74ea2070e6e8b1d53b3a91d1";

/** One bound from the catalog's `floors[]`. */
export interface LiteFloorEntry {
  path: string;
  min?: number;
  max?: number;
  min_items?: number;
  max_items?: number;
  min_chars?: number;
  max_chars?: number;
  min_bytes?: number;
  max_bytes?: number;
  chars?: string;
  zero?: "unbounded";
  note?: string;
}

export interface LiteOutcome {
  outcome: string;
  /** The stage field the engine follows for it. */
  route?: string;
  /** Decided by code instead: `escalate`, `await_human` or `repair`. */
  fixed?: string;
  meaning?: string;
}

/** `schemas/flows/v1/lite-catalog.json`, as tamma-brain exports it. */
export interface LiteCatalogFile {
  format: number;
  engine: { baseline: number; current: number; features: Record<string, number> };
  stage_kinds: {
    id: string;
    title: string;
    description?: string;
    min_protocol: number;
    outcomes: LiteOutcome[];
  }[];
  actions: {
    id: string;
    title: string;
    description?: string;
    mutating: boolean;
    inputs: Record<string, unknown>;
    roles?: string[];
  }[];
  floors: LiteFloorEntry[];
  targets: { id: string; description?: string }[];
  delivery_actions: { id: string; counts_as_delivery: boolean }[];
  roles: { id: string; canonical_document?: string; default_tools: string[] }[];
  tiers: string[];
  template_vars: { name: string; description?: string }[];
  [key: string]: unknown;
}

export interface ReleaseProblem {
  /** The manifest, relative to the checkout. */
  file: string;
  message: string;
}

export interface LiteContract {
  /** The pack schema (JSON Schema draft-07). */
  schema: object;
  catalog: LiteCatalogFile;
  /**
   * The release manifests, which say the gateway each engine came with. `requires` must be checked
   * against the published ones: a manifest in a working tree may have been changed.
   */
  releases?: LiteRelease[];
  /**
   * The gateway this contract's source builds, with its engine. Without it the lowest gateway a
   * playbook may ask for is not known, and a new `requires` is refused as unverified.
   */
  build?: LiteBuild;
  /** What could not be read: a manifest, or the version of the gateway. */
  releaseProblems?: ReleaseProblem[];
  /** `exported`: read from a tamma-brain checkout; `stub`: the copies pinned here for tests. */
  origin: "stub" | "exported";
  /** The tamma-brain commit, when known. */
  commit?: string;
}

/** The gateways released by {@link PINNED_COMMIT}, each with its engine; not what they ship. */
const PINNED_GATEWAYS = [
  ["0.1.0", 1],
  ["0.2.0", 3],
] as const;
/** The gateway {@link PINNED_COMMIT} builds. */
const PINNED_BUILD: LiteBuild = { gateway: "0.2.0", engine: 3 };

/** The copies under contract/, pinned to {@link PINNED_COMMIT}: test fixtures, and the fallback. */
export const pinnedContract: LiteContract = {
  schema: schemaJson,
  catalog: catalogJson as unknown as LiteCatalogFile,
  releases: PINNED_GATEWAYS.map(([gateway, engine]) => ({
    schema: LITE_RELEASE_SCHEMA,
    gateway,
    engine,
    packs: [],
  })),
  build: PINNED_BUILD,
  origin: "stub",
  commit: PINNED_COMMIT,
};

export interface StageKindInfo {
  id: string;
  title: string;
  minProtocol: number;
  outcomes: LiteOutcome[];
}

/** An action catalog with the Lite catalog's own data, which the Lite checks read. */
export interface LiteActionCatalog extends ActionCatalog {
  lite: {
    contract: LiteContract;
    stageKinds: StageKindInfo[];
    /** The calls a stage can make (`provider_turn`, …), with their bounds. */
    calls: CatalogAction[];
    /** Every bound, with its path. */
    floors: Floor[];
    templateVars: string[];
    deliveryActions: { id: string; countsAsDelivery: boolean }[];
    /** Each role's tools when a stage writes no calls. */
    defaultTools: Record<string, string[]>;
    /** Whether a workflow can declare the engine and gateway it needs (`requires`, engine 3). */
    declaresEngine: boolean;
  };
}

/** The floor of a catalog entry, named by the last part of its path. */
export function floorOf(e: LiteFloorEntry): Floor {
  const last = e.path.split(".").at(-1) ?? e.path;
  // Drop a trailing selector, as in `stages[kind=fanout]` (no regex: paths come from a checkout).
  const open = last.endsWith("]") ? last.indexOf("[") : -1;
  const f: Floor = { param: open > 0 ? last.slice(0, open) : last };
  if (e.min !== undefined) f.min = e.min;
  if (e.max !== undefined) f.max = e.max;
  if (e.min_items !== undefined) f.minItems = e.min_items;
  if (e.max_items !== undefined) f.maxItems = e.max_items;
  if (e.min_chars !== undefined) f.minChars = e.min_chars;
  if (e.max_chars !== undefined) f.maxChars = e.max_chars;
  if (e.min_bytes !== undefined) f.minBytes = e.min_bytes;
  if (e.max_bytes !== undefined) f.maxBytes = e.max_bytes;
  if (e.chars !== undefined) f.chars = e.chars;
  if (e.zero === "unbounded") f.zero = "unbounded";
  f.path = e.path;
  if (e.note !== undefined) f.note = e.note;
  return f;
}

const STAGE = "workflows[].stages[].";
const LIMITS = "workflows[].limits.";

/** The bounds that apply to a stage of one kind, by field. */
export function stageFloors(floors: readonly Floor[], kind: string): Floor[] {
  const out = new Map<string, Floor>();
  for (const f of floors) {
    const path = f.path ?? "";
    if (path.startsWith(STAGE) && !path.slice(STAGE.length).includes(".")) {
      if (f.param === "spawn" && kind !== "fanout") continue; // fan-out only
      if (f.param === "template" && kind === "fanout") continue; // fan-outs have none
      if (!out.has(f.param)) out.set(f.param, f);
    }
  }
  const own = `workflows[].stages[kind=${kind}].`;
  for (const f of floors) if ((f.path ?? "").startsWith(own)) out.set(f.param, f);
  return [...out.values()];
}

/**
 * The Lite catalog as the editor's action catalog. Each stage kind is an action with that kind's
 * outcomes, and no level (Lite has no decide matrix); it mutates unless it is a fan-out (every
 * other kind runs a model turn, which the catalog marks mutating). The compiler bounds become
 * floors, the limits' bounds flow floors. The engine table is kept, plus `kind:action`: every
 * Lite stage is an action step. What a workflow declares it needs (`requires`) is checked by the
 * Lite source, because only new versions have to.
 */
export function liteCatalog(contract: LiteContract = pinnedContract): LiteActionCatalog {
  const c = contract.catalog;
  const floors = (c.floors ?? []).map(floorOf);
  const callFloors = (id: string) =>
    floors.filter((f) => (f.path ?? "").startsWith(`exact_calls[${id}].`));
  const workflowDef = (contract.schema as { definitions?: Record<string, { properties?: object }> })
    .definitions?.WorkflowDef?.properties;
  const declaresEngine = Boolean(workflowDef && "requires" in workflowDef);
  const engine = c.engine;
  return {
    source: "lite",
    origin: contract.origin,
    version: `lite catalog format ${c.format}, engine ${engine?.current ?? "?"}`,
    actions: (c.stage_kinds ?? []).map((k) => ({
      id: k.id,
      title: k.title,
      mutating: k.id !== "fanout",
      inputs: { type: "object" },
      outcomes: k.outcomes.map((o) => o.outcome),
      floors: stageFloors(floors, k.id),
    })),
    flowFloors: floors
      .filter((f) => (f.path ?? "").startsWith(LIMITS))
      .map((f) => ({ ...f, param: (f.path as string).slice(LIMITS.length) })),
    ...(engine
      ? {
          engine: {
            baseline: engine.baseline,
            current: engine.current,
            features: { "kind:action": engine.baseline, ...engine.features },
          },
        }
      : {}),
    lite: {
      contract,
      stageKinds: (c.stage_kinds ?? []).map((k) => ({
        id: k.id,
        title: k.title,
        minProtocol: k.min_protocol,
        outcomes: k.outcomes,
      })),
      calls: (c.actions ?? []).map((a) => ({
        id: a.id,
        title: a.title,
        mutating: a.mutating,
        inputs: a.inputs,
        outcomes: [],
        floors: callFloors(a.id),
        ...(a.roles ? { roles: a.roles } : {}),
      })),
      floors,
      templateVars: (c.template_vars ?? []).map((v) => v.name),
      deliveryActions: (c.delivery_actions ?? []).map((d) => ({
        id: d.id,
        countsAsDelivery: d.counts_as_delivery,
      })),
      defaultTools: Object.fromEntries((c.roles ?? []).map((r) => [r.id, r.default_tools])),
      declaresEngine,
    },
  };
}

/** The Lite catalog from the pinned contract. */
export const pinnedCatalog: LiteActionCatalog = liteCatalog(pinnedContract);

/** The Lite data of a catalog, falling back to the pinned contract's for a plain one. */
export function liteInfo(catalog: ActionCatalog): LiteActionCatalog["lite"] {
  return (catalog as Partial<LiteActionCatalog>).lite ?? pinnedCatalog.lite;
}

/**
 * A feature of Lite's engine table in words, with the catalog's titles for its calls and its kinds
 * of steps: "the Model turn call", "fan-out steps", "the Changelog field".
 */
export function liteFeatureWords(feature: string, catalog: ActionCatalog): string {
  const info = liteInfo(catalog);
  const call = feature.startsWith("call:") ? feature.slice(5) : undefined;
  const title = call === undefined ? undefined : info.calls.find((c) => c.id === call)?.title;
  if (title) return `the ${title} call`;
  return featureWords(feature, catalog, (id) => info.stageKinds.find((k) => k.id === id)?.title);
}
