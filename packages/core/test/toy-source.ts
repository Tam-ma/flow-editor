/**
 * A small made-up source for the version tests: a file holds one or more flows, each with a list
 * of steps that run in order unless a step says where to go.
 */
import {
  type Bump,
  bumpFindings,
  canonicalSource,
  cloneTracked,
  compareVersions,
  END,
  type FlowGraph,
  neededVersion,
  nextVersion,
  parseVersion,
  type SourceVersions,
  satisfies,
  trackSource,
  versionFor,
} from "../src/index.ts";
import { catalog } from "./helpers.ts";

export interface ToyStep {
  id: string;
  does: string;
  with?: Record<string, unknown>;
  on?: Record<string, string>;
}
export interface ToyFlow {
  id: string;
  version: string;
  note?: string;
  engine?: number;
  title?: string;
  inputs?: Record<string, { type?: string; default?: unknown }>;
  uses?: Record<string, string>;
  steps: ToyStep[];
}

export const toy = (id: string, version: string, steps: ToyStep[] = [], extra = {}): ToyFlow => ({
  id,
  version,
  steps,
  ...extra,
});

export const text = (d: unknown) => `${JSON.stringify(d, null, 2)}\n`;
export const read = (t: string): ToyFlow => trackSource(t, JSON.parse(t) as ToyFlow);

export function toyGraph(d: ToyFlow): FlowGraph {
  return {
    source: "desktop",
    id: d.id,
    version: d.version,
    title: d.title ?? "",
    entry: d.steps[0]?.id ?? null,
    nodes: d.steps.map((s, i) => ({
      id: s.id,
      kind: "action",
      action: s.does,
      pointer: `/steps/${i}`,
    })),
    edges: d.steps.flatMap((s, i) => [
      ...Object.entries(s.on ?? {}).map(([label, to]) => ({
        from: s.id,
        to: to === "end" ? END : to,
        kind: "on" as const,
        label,
      })),
      { from: s.id, to: d.steps[i + 1]?.id ?? END, kind: "next" as const },
    ]),
    limits: {},
    params: d.inputs ?? {},
    triggers: [],
    expectedOutcomes: [],
    calls: Object.entries(d.uses ?? {}).map(([flow, range]) => ({ flow, range })),
  };
}

const content = (d: ToyFlow) => canonicalSource(d, ["version", "note"]);

export const toyVersions: SourceVersions<ToyFlow> = {
  numbers: "value",
  reads: (v) => parseVersion(v) !== null,
  compare: compareVersions,
  satisfies,
  versionOf: (d) => d.version,
  head: (d) => ({
    version: d.version,
    ...(d.note ? { note: d.note } : {}),
    needs: [{ name: "engine", least: String(d.engine ?? 1), declared: d.engine !== undefined }],
  }),
  content,
  graph: toyGraph,
  findings: (a, b) =>
    bumpFindings(toyGraph(a), content(a), toyGraph(b), content(b), catalog, {
      input: (name) => `flow/inputs/${name}`,
      step: (id) => `step:${id}/does`,
    }),
  outline: (d) => [
    { key: "flow", label: "", value: d, omit: ["id", "version", "note", "steps"] },
    ...d.steps.map((s) => ({
      key: `step:${s.id}`,
      label: `Step ${s.id}`,
      step: s.id,
      value: s,
      omit: ["id", "on"],
      detail: s.does,
      short: (path: readonly string[]) => (path[0] === "with" ? path.slice(1) : path),
    })),
  ],
  calls: (d) => Object.entries(d.uses ?? {}).map(([flow, range]) => ({ flow, range })),
  withRange(d, call, range) {
    const next = cloneTracked(d);
    next.uses = { ...next.uses, [call.flow]: range };
    return next;
  },
  stamp(d, opts) {
    const at = versionFor(toyVersions, d, opts);
    if (!at) return null;
    const next = { ...cloneTracked(d), version: at.version, note: opts.note };
    return { doc: next, raised: [`${d.id} ${at.version}`], ...at };
  },
  raise(d, opts) {
    const at = neededVersion(toyVersions, d, opts);
    if (!at) return null;
    const next = { ...cloneTracked(d), version: at.version };
    return { doc: next, raised: [`${d.id} ${at.version}`], ...at };
  },
  nextVersion: (from: string, bump: Bump, taken: readonly string[]) =>
    nextVersion(from, bump, taken),
};
