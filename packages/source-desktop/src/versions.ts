/** Desktop's files for the history, the comparisons, rollbacks and callers. */
import {
  type ActionCatalog,
  bumpFindings,
  compareVersions,
  type FlowCall,
  nextVersion,
  type Part,
  parseEngineRequirement,
  parseVersion,
  type SourceVersions,
  satisfies,
  stableStringify,
  versionFor,
} from "@flow-editor/core";
import { type DesktopDoc, desktopGraph } from "./index.ts";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined;
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** A step's fields that are its id or its routes, which the graph compares. */
const ROUTES = [
  "stage_id",
  "next",
  "on",
  "cases",
  "else",
  "branches",
  "body",
  "on_timeout",
  "approved",
  "rejected",
];

const content = (doc: DesktopDoc): string => {
  const { version: _v, changelog: _c, ...rest } = doc;
  return stableStringify(rest);
};

const stagesOf = (doc: DesktopDoc): Json[] =>
  (Array.isArray(doc.stages) ? (doc.stages as unknown[]) : []).flatMap((s): Json[] => {
    const step = obj(s);
    return step ? [step] : [];
  });

function outline(doc: DesktopDoc): Part[] {
  const names = desktopGraph(doc).nodes.map((n) => n.id);
  return [
    { key: "flow", label: "", value: doc, omit: ["id", "version", "changelog", "stages"] },
    ...stagesOf(doc).map((s, i): Part => {
      const id = names[i] as string;
      const what = str(s.action) ?? str(s.flow) ?? str(s.kind);
      return {
        key: `step:${id}`,
        label: `Step ${id}`,
        step: id,
        value: s,
        omit: ROUTES,
        ...(what ? { detail: what } : {}),
        short: (path) => (path[0] === "params" && path.length > 1 ? path.slice(1) : path),
      };
    }),
  ];
}

/** Calls by the flow's steps, and those it only pins in `requires.flows`. */
function calls(doc: DesktopDoc): FlowCall[] {
  const pins = obj(obj(doc.requires)?.flows) ?? {};
  const called = new Set<string>();
  const steps = stagesOf(doc).flatMap((s, i): FlowCall[] => {
    const flow = s.kind === "call" ? str(s.flow) : undefined;
    if (flow === undefined) return [];
    called.add(flow);
    const own = str(s.range);
    const range = own ?? str(pins[flow]);
    const step = str(s.stage_id);
    return [
      {
        flow,
        ...(range === undefined ? {} : { range }),
        ...(step === undefined ? {} : { step }),
        place:
          own === undefined && flow in pins ? ["requires", "flows", flow] : ["stages", i, "range"],
      },
    ];
  });
  const pinned = Object.entries(pins).flatMap(([flow, range]): FlowCall[] =>
    called.has(flow) || typeof range !== "string"
      ? []
      : [{ flow, range, place: ["requires", "flows", flow] }],
  );
  return [...steps, ...pinned];
}

/** The schema of format 1 refuses a note. */
const takesNote = (doc: DesktopDoc) => doc.format === 2;

/** The document with a note, which stands before the steps when it is new. */
function withNote(doc: DesktopDoc, note: string): DesktopDoc {
  if (!takesNote(doc)) return doc;
  if (doc.changelog !== undefined) return { ...doc, changelog: note };
  const out: Json = {};
  for (const [k, v] of Object.entries(doc)) {
    if (k === "stages") out.changelog = note;
    out[k] = v;
    if (k === "description") out.changelog = note;
  }
  return { ...out, changelog: note } as unknown as DesktopDoc;
}

export const desktopVersions: SourceVersions<DesktopDoc> = {
  numbers: "value",
  reads: (v) => parseVersion(v) !== null,
  compare: compareVersions,
  satisfies,
  takesNote,
  versionOf: (doc) => str(doc.version),
  head(doc, catalog) {
    const note = str(doc.changelog);
    const declared = parseEngineRequirement(str(obj(doc.requires)?.engine) ?? "");
    const engine = declared ?? catalog.engine?.baseline;
    return {
      version: str(doc.version) ?? "",
      ...(note ? { note } : {}),
      needs:
        engine === undefined
          ? []
          : [{ name: "engine", least: String(engine), declared: declared !== null }],
    };
  },
  content,
  graph: desktopGraph,
  findings: (before, after, catalog: ActionCatalog) =>
    bumpFindings(
      desktopGraph(before),
      content(before),
      desktopGraph(after),
      content(after),
      catalog,
    ),
  outline,
  calls,
  withRange(doc, call, range) {
    const next = structuredClone(doc);
    let holder: unknown = next;
    const path = [...(call.place ?? [])];
    const last = path.pop();
    for (const key of path) holder = Reflect.get(holder as object, key);
    if (last === undefined || !holder) throw new Error(`no call of ${call.flow}`);
    Reflect.set(holder as object, last, range);
    return next;
  },
  nextVersion,
  stamp(doc, options) {
    const next = versionFor(desktopVersions, doc, options);
    if (!next) return null;
    return {
      ...next,
      doc: withNote({ ...structuredClone(doc), version: next.version }, options.note),
      raised: [`${doc.id} ${next.version}`],
    };
  },
};
