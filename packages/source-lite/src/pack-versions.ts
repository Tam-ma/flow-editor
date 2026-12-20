/**
 * A Lite pack for the history, the comparisons, rollbacks and callers. The pack and each of its
 * playbooks have versions of their own: a new pack raises only the playbooks that changed.
 */
import {
  type ActionCatalog,
  type BumpFinding,
  cloneTracked,
  type FlowCall,
  joinPointer,
  type Need,
  nextVersion,
  type Part,
  type ProductRelease,
  type SourceVersions,
  type StampOptions,
  type VersionFile,
  versionFor,
} from "@flow-editor/core";
import { liteInfo } from "./contract.ts";
import { flowId, selectWorkflow, toGraph, workflowIds } from "./graph.ts";
import { sortReleases } from "./releases.ts";
import { featuresNeed } from "./requires.ts";
import {
  compareLiteVersions,
  formatLiteVersion,
  type LiteVersion,
  liteSatisfies,
  parseLiteVersion,
} from "./semver.ts";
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
import { packContent, workflowContent, workflowFindings } from "./versions.ts";

type Json = Record<string, unknown>;

const workflowOf = (doc: unknown, id: string) => selectWorkflow(doc, id)?.w;
const reads = (v: string) => parseLiteVersion(v) !== null;
const compare = (a: string, b: string) =>
  compareLiteVersions(parseLiteVersion(a) as LiteVersion, parseLiteVersion(b) as LiteVersion);
/** Without its pre-release: what comes after one is counted from the release it leads to. */
const release = (v: string) => v.split("-")[0] as string;

/** The engine and gateway a playbook declares, or else the lowest its features need. */
function needsOf(w: Json, catalog: ActionCatalog): Need[] {
  const declared = parseRequires(w.requires);
  if (declared) {
    return [
      { name: "engine", least: String(declared.engine), declared: true },
      { name: "gateway", least: formatLiteVersion(declared.gateway), declared: true },
    ];
  }
  const { engine, gateway } = featuresNeed(w, catalog);
  return [
    { name: "engine", least: String(engine), declared: false },
    ...(gateway === undefined ? [] : [{ name: "gateway", least: gateway, declared: false }]),
  ];
}

/** What all of them need together: the highest of each. */
function together(needs: readonly (readonly Need[])[]): Need[] {
  const out = new Map<string, Need>();
  for (const n of needs.flat()) {
    const top = out.get(n.name);
    const higher =
      !top ||
      (n.name === "engine" ? Number(n.least) > Number(top.least) : compare(n.least, top.least) > 0);
    if (higher) out.set(n.name, n);
  }
  return [...out.values()];
}

function findings(
  before: unknown,
  after: unknown,
  catalog: ActionCatalog,
  part?: string,
): BumpFinding[] {
  if (part !== undefined) {
    const [a, b] = [workflowOf(before, part), workflowOf(after, part)];
    const at = `part:${part}`;
    if (a && b) return workflowFindings(a, b, catalog);
    if (b) return [{ bump: "minor", reason: `workflow '${part}' added`, at }];
    return a ? [{ bump: "major", reason: `workflow '${part}' removed`, at }] : [];
  }
  const ids = new Set([...workflowIds(after), ...workflowIds(before)]);
  const out = [...ids].flatMap((id) =>
    findings(before, after, catalog, id).map((f) =>
      f.at === `part:${id}` ? f : { ...f, reason: `${id}: ${f.reason}` },
    ),
  );
  if (!out.length && packContent(before) !== packContent(after)) {
    out.push({ bump: "patch", reason: "pack settings changed" });
  }
  return out;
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

/** Each version of a playbook in the packs there are, with the first pack's content. */
function historyOfPart(files: readonly VersionFile<LitePack>[], id: string): VersionFile<Json>[] {
  const out = new Map<string, VersionFile<Json>>();
  for (const f of files) {
    const doc = workflowOf(f.doc, id);
    const version = str(doc?.version);
    if (!doc || version === undefined || f.unsaved) continue;
    const there = out.get(version);
    const published = there?.published || f.published;
    out.set(version, { version, published, doc: there?.doc ?? doc });
  }
  return [...out.values()];
}

/** Gives a playbook of a new pack the version and note it has to have. */
function stampPart(w: Json, options: StampOptions<LitePack>): string | null {
  const id = str(w.workflow_id) ?? "";
  const files = historyOfPart(options.files, id).filter((f) => reads(f.version));
  const newest = files.reduce<VersionFile<Json> | undefined>(
    (m, f) => (!m || compare(f.version, m.version) > 0 ? f : m),
    undefined,
  );
  const next =
    newest &&
    versionFor<Json>(
      {
        reads,
        compare,
        findings: (a, b, catalog) => workflowFindings(a, b, catalog),
        nextVersion: liteVersions.nextVersion,
      },
      w,
      { files, catalog: options.catalog },
    );
  if (newest?.doc && !next) {
    // As it was: the version it has, with the note of that version.
    w.version = newest.version;
    const note = newest.doc.changelog;
    if (note === undefined) delete w.changelog;
    else w.changelog = note;
    return null;
  }
  if (next) w.version = next.version;
  w.changelog = options.note;
  return `${id} ${str(w.version) ?? ""}`;
}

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
      needs: together(all.map((w) => needsOf(w, catalog))),
    };
  },
  content: (doc, part) =>
    part === undefined ? packContent(doc) : workflowContent(workflowOf(doc, part)),
  graph: (doc, catalog, part) => toGraph(doc, part ?? 0, catalog),
  findings: (before, after, catalog, part) => findings(before, after, catalog, part),
  outline: (doc, _catalog, part) => outline(doc, part),
  calls,
  withRange(doc, call, range) {
    const next = cloneTracked(doc);
    const [w, s, k] = (call.place ?? []) as [number, number, number];
    const spawn = next.workflows[w]?.stages[s]?.spawn?.[k];
    if (!spawn) throw new Error(`no spawn of ${call.flow}`);
    spawn.version = range;
    return next;
  },
  nextVersion: (from, bump, taken) => nextVersion(release(from), bump, taken.map(release)),
  stamp(content, options) {
    const next = versionFor(liteVersions, content, options);
    if (!next) return null;
    const doc = cloneTracked(content);
    const raised = workflowsOf(doc).flatMap(({ w }) => stampPart(w, options) ?? []);
    doc.version = next.version;
    return { ...next, doc, raised: [`${doc.pack_id} ${next.version}`, ...raised] };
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
    const releases = sortReleases(contract.releases ?? []).map((r): ProductRelease => {
      const packs = r.packs.map((p) => {
        const playbooks = p.playbooks.map((w) => {
          const q = parseRequires(w.requires);
          const needs: Need[] = q
            ? [
                { name: "engine", least: String(q.engine), declared: true },
                { name: "gateway", least: formatLiteVersion(q.gateway), declared: true },
              ]
            : [];
          return { flow: flowId(p.pack_id, w.flow_id), version: w.flow_version, needs };
        });
        const needs = together(playbooks.map((w) => w.needs));
        return [{ flow: p.pack_id, version: p.version, needs }, ...playbooks];
      });
      return {
        version: r.gateway,
        has: { engine: String(r.engine), gateway: r.gateway },
        carries: packs.flat(),
      };
    });
    const { build } = contract;
    if (build && !releases.some((r) => r.version === build.gateway)) {
      const has = { engine: String(build.engine), gateway: build.gateway };
      releases.push({ version: build.gateway, has, carries: [], building: true });
    }
    return releases.length ? { product: "Lite gateway", compare, releases } : null;
  },
};
