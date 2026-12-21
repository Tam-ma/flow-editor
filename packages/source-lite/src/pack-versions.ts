/**
 * A Lite pack for the history, the comparisons, rollbacks and callers. The pack and each of its
 * playbooks have versions of their own: a new pack raises only the playbooks that changed.
 */
import {
  type ActionCatalog,
  cloneTracked,
  type FlowCall,
  joinPointer,
  type Need,
  type Part,
  type ProductRelease,
  type SourceVersions,
} from "@flow-editor/core";
import { liteFeatureWords, liteInfo } from "./contract.ts";
import { selectWorkflow, toGraph, workflowIds } from "./graph.ts";
import { sortReleases } from "./releases.ts";
import { featuresNeed, minimumRequires, olderGateway } from "./requires.ts";
import {
  compareLiteVersions,
  formatLiteVersion,
  type LiteVersion,
  liteSatisfies,
  nextLiteVersion,
  parseLiteVersion,
} from "./semver.ts";
import { settlePack } from "./settle.ts";
import {
  type LitePack,
  list,
  obj,
  parseRequires,
  ROUTE_FIELDS,
  stageId,
  stagesOf,
  str,
  workflowsOf,
} from "./types.ts";
import { packContent, packFindings, workflowContent, workflowsById } from "./versions.ts";

type Json = Record<string, unknown>;

const workflowOf = (doc: unknown, id: string) => workflowsById(doc).get(id);
const reads = (v: string) => parseLiteVersion(v) !== null;
const compare = (a: string, b: string) =>
  compareLiteVersions(parseLiteVersion(a) as LiteVersion, parseLiteVersion(b) as LiteVersion);

/**
 * The engine and gateway a playbook declares. Where it declares none, what cannot be read, or less
 * than its features need, it is the lowest that has those, and says why it is in doubt.
 */
function needsOf(w: Json, catalog: ActionCatalog): Need[] {
  const known = needs.get(w);
  if (known?.catalog === catalog) return known.needs;
  const found = workOutNeeds(w, catalog);
  needs.set(w, { catalog, needs: found });
  return found;
}

/** Worked out once for each playbook, as its content is: a pack may have a thousand. */
const needs = new WeakMap<object, { catalog: ActionCatalog; needs: Need[] }>();

function workOutNeeds(w: Json, catalog: ActionCatalog): Need[] {
  const { requires } = w;
  const worked = (least: ReturnType<typeof featuresNeed>): Need[] => [
    { name: "engine", least: String(least.engine), declared: false },
    { name: "gateway", least: least.gateway ?? null, declared: false },
  ];
  if (requires === undefined) return worked(featuresNeed(w, catalog));
  const told = obj(requires);
  // Each is read next to one that is right.
  const engine = parseRequires({ engine: told?.engine, gateway: ">=0.0.0" })?.engine;
  const gateway = parseRequires({ engine: ">=1", gateway: told?.gateway })?.gateway;
  const least = minimumRequires(w, catalog, engine);
  const uses =
    least.because.length <= 3
      ? ` (it uses ${least.because.map((f) => liteFeatureWords(f, catalog)).join(", ")})`
      : "";
  const unread = (key: string) =>
    told?.[key] === undefined
      ? `It does not say which ${key} it needs`
      : `The ${key} it asks for is written ${JSON.stringify(told[key])}, which cannot be read`;
  const engineDoubt =
    engine === undefined
      ? unread("engine")
      : engine < least.engine
        ? `It says engine ${engine}, but what it uses needs engine ${least.engine}${uses}`
        : undefined;
  const low = gateway !== undefined && olderGateway(gateway, least.gateway);
  const gatewayDoubt =
    gateway === undefined
      ? unread("gateway")
      : low
        ? `It says gateway ${formatLiteVersion(gateway)}, but what it uses needs ${least.gateway}`
        : undefined;
  return [
    {
      name: "engine",
      least: String(Math.max(engine ?? 0, least.engine)),
      declared: true,
      ...(engineDoubt ? { doubt: engineDoubt } : {}),
    },
    {
      name: "gateway",
      least: gateway && !low ? formatLiteVersion(gateway) : (least.gateway ?? null),
      declared: true,
      ...(gatewayDoubt ? { doubt: gatewayDoubt } : {}),
    },
  ];
}

/** What all of them need together: the highest of each, and every doubt. */
function together(all: readonly { id: string; needs: readonly Need[] }[]): Need[] {
  const out = new Map<string, Need>();
  for (const { id, needs } of all) {
    for (const { doubt, ...n } of needs) {
      const top = out.get(n.name);
      const higher =
        !top ||
        (top.least !== null &&
          (n.least === null ||
            (n.name === "engine"
              ? Number(n.least) > Number(top.least)
              : compare(n.least, top.least) > 0)));
      const doubts = [top?.doubt, doubt && `${id}: ${doubt}`].filter((d) => d !== undefined);
      out.set(n.name, {
        ...(higher ? n : top),
        ...(doubts.length ? { doubt: doubts.join("; ") } : {}),
      });
    }
  }
  return [...out.values()];
}

const PACK_STAMPS = ["pack_id", "version", "workflows"];
const FLOW_STAMPS = ["workflow_id", "version", "changelog", "stages"];
const STEP_STAMPS = ["stage_id", ...ROUTE_FIELDS.map(([field]) => field)];

function outline(doc: LitePack, part?: string): Part[] {
  if (part === undefined) return [{ key: "pack", label: "", value: doc, omit: PACK_STAMPS }];
  const w = workflowOf(doc, part);
  if (!w) return [];
  return [
    { key: "flow", label: "", value: w, omit: FLOW_STAMPS },
    ...stagesOf(w).map(({ s, index }): Part => {
      const id = stageId(s, index);
      const kind = str(s.kind);
      return {
        key: `step:${id}`,
        label: `Step ${id}`,
        step: id,
        value: s,
        omit: STEP_STAMPS,
        ...(kind ? { detail: kind } : {}),
      };
    }),
  ];
}

const calls = (doc: LitePack): FlowCall[] =>
  workflowsOf(doc).flatMap(({ w, index }) =>
    stagesOf(w).flatMap(({ s, index: stage }) =>
      list(s.spawn).flatMap((x, spawn): FlowCall[] => {
        const flow = str(obj(x)?.workflow_id);
        const range = str(obj(x)?.version);
        if (flow === undefined) return [];
        return [
          {
            part: str(w.workflow_id) ?? `#${index + 1}`,
            flow,
            ...(range === undefined ? {} : { range }),
            step: stageId(s, stage),
            within: true,
            place: [index, stage, spawn],
          },
        ];
      }),
    ),
  );

export const liteVersions: SourceVersions<LitePack> = {
  numbers: "value",
  reads,
  compare,
  satisfies: liteSatisfies,
  parts: workflowIds,
  pointer(doc, part) {
    const at = selectWorkflow(doc, part)?.index;
    return at === undefined ? undefined : joinPointer("/workflows", at);
  },
  versionOf: (doc, part) =>
    str(part === undefined ? obj(doc)?.version : workflowOf(doc, part)?.version),
  head(doc, catalog, part, before) {
    if (part !== undefined) {
      const w = workflowOf(doc, part);
      if (!w) return null;
      const note = str(w.changelog);
      return {
        version: str(w.version) ?? "",
        ...(note ? { note } : {}),
        needs: needsOf(w, catalog),
      };
    }
    const all = workflowsOf(doc).map((x) => x.w);
    // A pack has no note of its own: those of the playbooks that changed tell of it.
    const notes = all.flatMap((w) => {
      const [id, note] = [str(w.workflow_id) ?? "", str(w.changelog)];
      const old = before === undefined ? undefined : workflowOf(before, id);
      return !note || (old && old.version === w.version) ? [] : [`${id}: ${note}`];
    });
    return {
      version: str(obj(doc)?.version) ?? "",
      ...(notes.length ? { note: notes.join("; ") } : {}),
      // Looked up when it is asked for: a comparison has no use for it.
      get needs() {
        return together(
          all.map((w) => ({ id: str(w.workflow_id) ?? "", needs: needsOf(w, catalog) })),
        );
      },
    };
  },
  content: (doc, part) =>
    part === undefined ? packContent(doc) : workflowContent(workflowOf(doc, part)),
  graph: (doc, catalog, part) => toGraph(doc, part ?? 0, catalog),
  findings: (before, after, catalog, part, earlier) =>
    packFindings(before, after, catalog, earlier, part),
  outline: (doc, _catalog, part) => outline(doc, part),
  calls,
  withRange(doc, call, range) {
    // Where it was is where it is only while the pack is the same.
    const place = call.place?.join();
    const there = calls(doc).some(
      (c) =>
        c.place?.join() === place &&
        c.part === call.part &&
        c.flow === call.flow &&
        c.range === call.range,
    );
    const next = cloneTracked(doc);
    const [w, s, k] = (call.place ?? []) as [number, number, number];
    const spawn = next.workflows[w]?.stages[s]?.spawn?.[k];
    if (!there || !spawn) {
      const how = call.range === undefined ? "without a range" : `with ${call.range}`;
      throw new Error(`${call.part ?? doc.pack_id} does not spawn ${call.flow} there ${how}`);
    }
    spawn.version = range;
    return next;
  },
  nextVersion: nextLiteVersion,
  stamp: (content, options) => settlePack(liteVersions, content, { ...options, fresh: true }),
  raise: (doc, options) => settlePack(liteVersions, doc, { ...options, fresh: false }),
  amend(doc, options) {
    const settled = settlePack(liteVersions, doc, { ...options, fresh: false });
    if (!settled) throw new Error("a pack with a note is always settled");
    return settled;
  },
  withPart(doc, from, part) {
    const next = cloneTracked(doc);
    const old = selectWorkflow(from, part);
    if (!old) throw new Error(`the pack has no workflow ${part}`);
    const copy = cloneTracked(old.w) as unknown as LitePack["workflows"][number];
    const at = selectWorkflow(next, part)?.index ?? next.workflows.length;
    next.workflows[at] = copy;
    return next;
  },
  releases(catalog) {
    const { contract } = liteInfo(catalog);
    const releases = sortReleases(contract.releases ?? []).map(
      (r): ProductRelease => ({
        version: r.gateway,
        has: { engine: String(r.engine), gateway: r.gateway },
      }),
    );
    const { build } = contract;
    if (build && !releases.some((r) => r.version === build.gateway)) {
      const has = { engine: String(build.engine), gateway: build.gateway };
      releases.push({ version: build.gateway, has, building: true });
    }
    return releases.length ? { product: "Lite gateway", compare, releases } : null;
  },
};
