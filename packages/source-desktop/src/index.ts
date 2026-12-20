import {
  type ActionCatalog,
  checkSchema,
  END,
  type FlowEdge,
  type FlowGraph,
  type FlowNode,
  type Issue,
  joinPointer,
  type NodeKind,
  parseJson,
  type SourceAdapter,
} from "@flow-editor/core";
import catalogJson from "../contract/action-catalog.stub.json" with { type: "json" };
import schemaV2 from "../contract/flow-definition.v2.stub.schema.json" with { type: "json" };
import schemaV1 from "../contract/shared-flow.schema.v1.json" with { type: "json" };

export { desktopEditor } from "./editor.ts";
export * from "./edits.ts";

import { desktopEditor } from "./editor.ts";

export interface TriggerRule {
  skip_if_completed_within_secs?: number;
  outcomes?: string[];
}

export interface Stage {
  kind: NodeKind;
  stage_id: string;
  [field: string]: unknown;
}

/**
 * A Desktop flow definition. Format 1 is the shared local flow format of #947 (integer
 * version, action steps in order). Format 2 is the stub of #962's format (semver, every step
 * kind), marked by `"format": 2`.
 */
export interface DesktopDoc {
  format?: 2;
  id: string;
  version: number | string;
  title: string;
  description: string;
  changelog?: string;
  requires?: { engine?: string };
  triggers: Record<string, TriggerRule>;
  params?: Record<string, { type?: string; default?: unknown; description?: string }>;
  limits?: Record<string, number>;
  stages: Stage[];
}

export const desktopCatalog = catalogJson as unknown as ActionCatalog;
export const desktopSchemas = { v1: schemaV1, v2: schemaV2 } as const;

/** Fields a stage may use only in format 2. */
const V2_FIELDS = ["title", "role", "retry", "on", "next"] as const;

export function needsFormat2(stage: Stage): boolean {
  return stage.kind !== "action" || V2_FIELDS.some((f) => f in stage);
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const target = (v: unknown): string | undefined =>
  typeof v === "string" ? (v === "end" ? END : v) : undefined;
const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

function toGraph(doc: DesktopDoc): FlowGraph {
  const stages = Array.isArray(doc.stages) ? doc.stages.filter((s) => obj(s)) : [];
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const calls: FlowGraph["calls"] = [];
  stages.forEach((s, i) => {
    const id = String(s.stage_id);
    const pointer = `/stages/${doc.stages.indexOf(s)}`;
    const following = stages[i + 1] ? String(stages[i + 1]?.stage_id) : END;
    const next = target(s.next) ?? following;
    const n: FlowNode = { id, kind: s.kind, pointer };
    const t = str(s.title);
    if (t) n.title = t;
    if (str(s.role)) n.role = str(s.role);
    const add = (to: string | undefined, kind: FlowEdge["kind"], label?: string) => {
      if (to !== undefined)
        edges.push(label === undefined ? { from: id, to, kind } : { from: id, to, kind, label });
    };
    const routes = (field: unknown) => {
      const on = obj(field) ?? {};
      for (const [outcome, to] of Object.entries(on)) add(target(to), "on", outcome);
      return Object.keys(on);
    };
    const retry = obj(s.retry);
    if (retry && typeof retry.max === "number") {
      n.retry = {
        max: retry.max,
        ...(typeof retry.backoff_ms === "number" ? { backoffMs: retry.backoff_ms } : {}),
      };
    }
    switch (s.kind) {
      case "action": {
        n.action = str(s.action);
        n.params = obj(s.params) ?? {};
        const routed = routes(s.on);
        if (routed.length) n.routedOutcomes = routed;
        add(next, "next");
        break;
      }
      case "call": {
        n.callee = str(s.flow);
        if (str(s.range)) n.calleeRange = str(s.range);
        n.params = obj(s.params) ?? {};
        const routed = routes(s.on);
        if (routed.length) n.routedOutcomes = routed;
        if (n.callee)
          calls.push({
            flow: n.callee,
            ...(n.calleeRange ? { range: n.calleeRange } : {}),
            nodeId: id,
          });
        add(next, "next");
        break;
      }
      case "branch": {
        for (const c of Array.isArray(s.cases) ? s.cases : []) {
          const cc = obj(c);
          if (cc) add(target(cc.goto), "case", str(cc.when) ?? "");
        }
        add(target(s.else), "else");
        break;
      }
      case "parallel": {
        for (const b of Array.isArray(s.branches) ? s.branches : []) add(target(b), "fork");
        if (str(s.join)) n.join = str(s.join);
        break;
      }
      case "loop": {
        if (typeof s.max_iterations === "number") n.maxIterations = s.max_iterations;
        add(target(s.body), "body");
        add(next, "next");
        break;
      }
      case "wait":
        add(target(s.on_timeout), "timeout");
        add(next, "next");
        break;
      case "gate":
        add(target(s.approved), "approved");
        add(target(s.rejected), "rejected");
        break;
      case "outcome":
        n.outcome = str(s.outcome);
        break;
      default: // join and anything unknown
        add(next, "next");
    }
    nodes.push(n);
  });

  const triggers = obj(doc.triggers) ?? {};
  const expectedOutcomes: FlowGraph["expectedOutcomes"] = [];
  for (const [name, rule] of Object.entries(triggers)) {
    const outcomes = obj(rule)?.outcomes;
    if (Array.isArray(outcomes)) {
      outcomes.forEach((o, i) => {
        if (typeof o === "string") {
          expectedOutcomes.push({
            outcome: o,
            pointer: joinPointer("/triggers", name, "outcomes", i),
          });
        }
      });
    }
  }
  const params: FlowGraph["params"] = {};
  for (const [k, v] of Object.entries(obj(doc.params) ?? {}))
    params[k] = (obj(v) ?? {}) as FlowGraph["params"][string];
  const limits: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj(doc.limits) ?? {}))
    if (typeof v === "number") limits[k] = v;
  const version =
    typeof doc.version === "number"
      ? `${doc.version}.0.0`
      : typeof doc.version === "string"
        ? doc.version
        : "";
  const requires = obj(doc.requires);
  return {
    source: "desktop",
    id: String(doc.id ?? ""),
    version,
    title: String(doc.title ?? ""),
    ...(typeof doc.description === "string" ? { description: doc.description } : {}),
    entry: nodes[0]?.id ?? null,
    nodes,
    edges,
    limits,
    params,
    triggers: Object.keys(triggers).sort(),
    expectedOutcomes,
    calls,
    ...(requires
      ? {
          requires: {
            ...(str(requires.engine) ? { engine: str(requires.engine) } : {}),
            pointer: "/requires/engine",
          },
        }
      : doc.format === 2
        ? { requires: { pointer: "" } }
        : {}),
  };
}

function validateSource(doc: DesktopDoc): Issue[] {
  const issues: Issue[] = [];
  const v2 = doc.format === 2;
  issues.push(...checkSchema(v2 ? schemaV2 : schemaV1, doc));
  if (!v2 && Array.isArray(doc.stages)) {
    doc.stages.forEach((s, i) => {
      if (obj(s) && needsFormat2(s)) {
        issues.push({
          code: "format",
          severity: "error",
          message: `step ${s.stage_id} uses a format-2 feature (${s.kind === "action" ? V2_FIELDS.filter((f) => f in s).join(", ") : `a ${s.kind} step`}): set "format": 2, which needs Desktop #962`,
          pointer: `/stages/${i}`,
          nodeId: String(s.stage_id),
        });
      }
    });
  }
  const seen = new Map<string, number>();
  (Array.isArray(doc.stages) ? doc.stages : []).forEach((s, i) => {
    const id = obj(s)?.stage_id;
    if (typeof id !== "string") return;
    if (seen.has(id)) {
      issues.push({
        code: "duplicate-step",
        severity: "error",
        message: `step id ${id} is used twice (steps ${(seen.get(id) as number) + 1} and ${i + 1})`,
        pointer: `/stages/${i}/stage_id`,
        nodeId: id,
      });
    } else seen.set(id, i);
  });
  return issues;
}

export const desktopAdapter: SourceAdapter<DesktopDoc> = {
  source: "desktop",
  displayName: "Desktop",
  parse(text) {
    const { value, issues } = parseJson(text);
    if (issues.length) return { doc: null, issues };
    if (!obj(value)) {
      return {
        doc: null,
        issues: [
          {
            code: "parse",
            severity: "error",
            message: "a flow definition is a JSON object",
            pointer: "",
          },
        ],
      };
    }
    return { doc: value as unknown as DesktopDoc, issues: [] };
  },
  serialize: (doc) => `${JSON.stringify(doc, null, 2)}\n`,
  toGraph: (doc) => toGraph(doc),
  validateSource: (doc) => validateSource(doc),
  canonical(doc) {
    const { version: _v, changelog: _c, ...rest } = doc;
    return rest;
  },
  editor: desktopEditor,
};
