/**
 * A Lite pack as tamma-brain keeps it, `crates/tamma-brain-core/packs/<pack_id>/pack-<version>.json`
 * (schema: `schemas/flows/v1/lite-pack.schema.json`). The types say what a valid pack holds; a
 * document being edited may hold anything, so code reading one checks each value.
 */

import { parseEngineRequirement } from "@flow-editor/core";
import { type LiteVersion, parseLiteVersion } from "./semver.ts";

/** Where a route goes: a stage (`goto`), or what the engine does instead. */
export type LiteTargetWord = "complete" | "retry" | "escalate" | "halt";
export type LiteTarget = LiteTargetWord | { goto: string };

export interface LiteSpawn {
  workflow_id: string;
  role: string;
  label: string;
  /** The child's version range, `^1.2`, `~1.2`, `=1.2.3` or `1.2.3` (engine 2). */
  version?: string | null;
}

export interface LiteExactCall {
  type: string;
  role?: string;
  tier?: string;
  allowed_tools?: string[];
  max_turns?: number | null;
  gate_id?: string;
  required_checks?: string[];
  action_key?: string;
  server?: string;
  tool?: string;
  args_schema_ref?: string;
}

export interface LiteRequirements {
  documents?: string[];
  document_aliases?: Record<string, string[]>;
  tests_pass?: boolean;
  lint_pass?: boolean;
}

export interface LiteStage {
  stage_id: string;
  title: string;
  role: string;
  tier: string;
  kind: string;
  template?: string | null;
  template_file?: string | null;
  acceptance_checks?: string[];
  max_retries: number;
  requires?: LiteRequirements;
  on_pass: LiteTarget;
  on_fail: LiteTarget;
  on_revise?: LiteTarget | null;
  on_exhausted?: LiteTarget | null;
  on_depth_limit?: LiteTarget | null;
  on_denied?: LiteTarget | null;
  spawn?: LiteSpawn[];
  await_all?: boolean;
  exact_calls?: LiteExactCall[] | null;
}

export interface LiteBand {
  pass_at: number;
  revise_at: number;
}

/** `{"engine": ">=3", "gateway": ">=0.2.0"}`: minimums only, and both. */
export interface LiteRequires {
  engine: string;
  gateway: string;
}

export interface LiteWorkflow {
  workflow_id: string;
  version: string;
  title: string;
  /** Required on each new version (engine 2). */
  changelog?: string | null;
  child_only?: boolean;
  min_protocol?: number;
  entry: string;
  limits: {
    max_total_steps: number;
    max_loops: number;
    run_ttl_ms: number;
    step_ttl_ms: number;
    wait_ttl_ms?: number | null;
    suspension_ttl_ms?: number | null;
  };
  gates: {
    ambiguity: LiteBand;
    plan: LiteBand;
    gate: LiteBand;
    autonomy: { guided: number; autonomous: number };
  };
  stages: LiteStage[];
  /** The oldest engine and gateway that can run it (engine 3); each new version declares it. */
  requires?: LiteRequires | null;
}

export interface LitePack {
  pack_id: string;
  version: string;
  orc?: { role_providers?: Record<string, string[]>; cross_provider_review?: boolean };
  workflows: LiteWorkflow[];
}

/** The route fields of a stage, each with the outcome it routes. */
export const ROUTE_FIELDS = [
  ["on_pass", "pass"],
  ["on_fail", "fail"],
  ["on_revise", "revise"],
  ["on_exhausted", "exhausted"],
  ["on_depth_limit", "depth_limit"],
  ["on_denied", "denied"],
] as const;

export type RouteField = (typeof ROUTE_FIELDS)[number][0];

export const TARGET_WORDS: readonly LiteTargetWord[] = ["complete", "retry", "escalate", "halt"];

export const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
export const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Whether a stage starts children instead of doing work of its own. */
export const isFanout = (stage: unknown): boolean => obj(stage)?.kind === "fanout";

/** A route field's value as a target, or undefined when it is not one. */
export function targetOf(v: unknown): LiteTarget | undefined {
  if (typeof v === "string")
    return (TARGET_WORDS as string[]).includes(v) ? (v as LiteTargetWord) : undefined;
  const o = obj(v);
  return o && typeof o.goto === "string" && Object.keys(o).length === 1
    ? { goto: o.goto }
    : undefined;
}

/**
 * The actions a stage runs by its kind, as the compiler writes them for one that names none: a
 * fan-out runs none, every other kind a model turn, and a check its gate too.
 */
export function callsByKind(s: Record<string, unknown>): string[] {
  if (Array.isArray(s.exact_calls) || s.kind === "fanout") return [];
  return s.kind === "verify" ? ["provider_turn", "verify_gate"] : ["provider_turn"];
}

/** What a `requires` says, or null when it is not two minimums (as tamma-brain reads it). */
export function parseRequires(v: unknown): { engine: number; gateway: LiteVersion } | null {
  const r = obj(v);
  if (!r || Object.keys(r).some((k) => k !== "engine" && k !== "gateway")) return null;
  const engine = parseEngineRequirement(str(r.engine) ?? "");
  const written = str(r.gateway) ?? "";
  const gateway = written.startsWith(">=") ? parseLiteVersion(written.slice(2)) : null;
  return engine !== null && gateway ? { engine, gateway } : null;
}

/** The workflows of a pack, each with its index in the file. */
export function workflowsOf(doc: unknown): { w: Record<string, unknown>; index: number }[] {
  return list(obj(doc)?.workflows)
    .map((w, index) => ({ w: obj(w), index }))
    .filter((x): x is { w: Record<string, unknown>; index: number } => x.w !== undefined);
}

/** The stages of a workflow, each with its index in the file. */
export function stagesOf(
  w: Record<string, unknown>,
): { s: Record<string, unknown>; index: number }[] {
  return list(w.stages)
    .map((s, index) => ({ s: obj(s), index }))
    .filter((x): x is { s: Record<string, unknown>; index: number } => x.s !== undefined);
}

/** A stage's id for the graph: its own when it is a string, else a stand-in that names its place. */
export const stageId = (s: Record<string, unknown>, index: number): string =>
  typeof s.stage_id === "string" ? s.stage_id : `#${index + 1}`;
