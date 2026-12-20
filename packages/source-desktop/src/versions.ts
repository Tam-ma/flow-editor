/** Desktop's files for the history, the comparisons, rollbacks and callers. */
import {
  type ActionCatalog,
  adoptSource,
  bumpFindings,
  canonicalSource,
  cloneTracked,
  compareVersions,
  engineNeeds,
  type FlowCall,
  neededVersion,
  nextVersion,
  type Part,
  parseVersion,
  type SourceVersions,
  versionFor,
} from "@flow-editor/core";
import { engineDoubt, idProblem, inRange, moreBumpFindings, startedBy } from "./checks.ts";
import { type DesktopDoc, desktopGraph } from "./index.ts";
import { ALL_OFFERED, NO_FORMAT_2, type Offers } from "./offers.ts";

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
  return canonicalSource(rest);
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

/**
 * Calls by the flow's steps, and those it only pins in `requires.flows`. The flows that steps start
 * through their `flow` parameter have one range each there, however many steps start them.
 */
function calls(doc: DesktopDoc): FlowCall[] {
  const pins = new Map(Object.entries(obj(obj(doc.requires)?.flows) ?? {}));
  const called = new Set<string>();
  const steps = stagesOf(doc).flatMap((s, i): FlowCall[] => {
    const started = startedBy(s);
    const flow = s.kind === "call" ? str(s.flow) : started;
    if (flow === undefined || (started !== undefined && called.has(flow))) return [];
    called.add(flow);
    const own = started === undefined ? str(s.range) : undefined;
    const range = own ?? str(pins.get(flow));
    const step = str(s.stage_id);
    return [
      {
        flow,
        ...(range === undefined ? {} : { range }),
        ...(step === undefined ? {} : { step }),
        place:
          started !== undefined || (own === undefined && pins.has(flow))
            ? ["requires", "flows", flow]
            : ["stages", i, "range"],
      },
    ];
  });
  const pinned = [...pins].flatMap(([flow, range]): FlowCall[] =>
    called.has(flow) || typeof range !== "string"
      ? []
      : [{ flow, range, place: ["requires", "flows", flow] }],
  );
  return [...steps, ...pinned];
}

/** The document with a note, which stands before the steps when it is new. */
function withNote(doc: DesktopDoc, note: string): DesktopDoc {
  if (doc.changelog !== undefined) return { ...doc, changelog: note };
  const all = Object.entries(doc);
  const [after, before] = ["description", "stages"].map((k) => all.findIndex(([x]) => x === k));
  const at = after !== undefined && after >= 0 ? after + 1 : (before ?? -1);
  all.splice(at < 0 ? all.length : at, 0, ["changelog", note]);
  return Object.fromEntries(all) as unknown as DesktopDoc;
}

/** `doc` with other stamps; all else is written as it was. */
function restamped(doc: DesktopDoc, version: string, note?: string): DesktopDoc {
  const copy = { ...cloneTracked(doc), version };
  const next = note === undefined ? copy : withNote(copy, note);
  adoptSource(next, doc);
  return next;
}

/**
 * The versions for what a checkout offers: none is made of content that needs format 2 without it,
 * or of an id no flow can have. `wrong` says why Desktop refuses a definition, to go back to none
 * that it does not take.
 */
export function versionsFor(
  offers: Offers,
  wrong?: (doc: DesktopDoc, catalog: ActionCatalog) => string | undefined,
): SourceVersions<DesktopDoc> {
  /** The schema of format 1 refuses a note. */
  const takesNote = (doc: DesktopDoc) =>
    doc.format === 2 && offers.fieldOff("changelog") === undefined;
  const refuses = (doc: DesktopDoc): string | undefined =>
    doc.format === 2 && !offers.format2
      ? `this version cannot be used: ${NO_FORMAT_2}`
      : typeof doc.id === "string"
        ? idProblem(doc.id, offers.builtIn)
        : undefined;
  const hold = (why: string | undefined) => {
    if (why !== undefined) throw new Error(why);
  };
  const versions: SourceVersions<DesktopDoc> = {
    refuses,
    numbers: "value",
    reads: (v) => parseVersion(v) !== null,
    compare: compareVersions,
    satisfies: inRange,
    takesNote,
    versionOf: (doc) => str(doc.version),
    head(doc, catalog) {
      const note = str(doc.changelog);
      const unknown = engineDoubt(catalog);
      const needs = engineNeeds(desktopGraph(doc), catalog);
      return {
        version: str(doc.version) ?? "",
        ...(note ? { note } : {}),
        needs: unknown === undefined ? needs : needs.map((n) => ({ doubt: unknown, ...n })),
      };
    },
    content,
    graph: desktopGraph,
    findings(before, after, catalog: ActionCatalog) {
      const [was, now] = [desktopGraph(before), desktopGraph(after)];
      const more = moreBumpFindings({ doc: before, graph: was }, { doc: after, graph: now });
      const shared = bumpFindings(was, content(before), now, content(after), catalog);
      // That the definition changed is what the others say already.
      return [...(more.length ? shared.filter((f) => f.bump !== "patch") : shared), ...more];
    },
    outline,
    calls,
    withRange(doc, call, range) {
      // Where it was is where it is only while the document is the same.
      const place = JSON.stringify(call.place);
      const there = calls(doc).some(
        (c) => JSON.stringify(c.place) === place && c.flow === call.flow && c.range === call.range,
      );
      const path = [...(call.place ?? [])];
      const last = path.pop();
      if (!there || last === undefined) {
        throw new Error(
          `${doc.id} does not call ${call.flow} there with ${call.range ?? "no range"}`,
        );
      }
      const next = cloneTracked(doc);
      const holder = path.reduce<object>((o, key) => {
        // A flow that a step starts and nothing declares has no `requires.flows` yet.
        if (!Object.hasOwn(o, key)) Reflect.set(o, key, {});
        return Reflect.get(o, key) as object;
      }, next);
      Reflect.set(holder, last, range);
      return next;
    },
    nextVersion,
    stamp(doc, options) {
      hold(refuses(doc));
      if (options.rollbackOf !== undefined) {
        const why = wrong?.(doc, options.catalog);
        hold(why && `Desktop would refuse ${options.rollbackOf} now: ${why}`);
      }
      const next = versionFor(versions, doc, options);
      if (!next) return null;
      const raised = [`${doc.id} ${next.version}`];
      const note = takesNote(doc) ? options.note : undefined;
      return { ...next, doc: restamped(doc, next.version, note), raised };
    },
    raise(doc, options) {
      // A version that is there can always be saved; another one is not made.
      if (options.next) hold(refuses(doc));
      const next = neededVersion(versions, doc, options);
      if (!next) return null;
      const raised = [`${doc.id} ${next.version}`];
      return { ...next, doc: restamped(doc, next.version), raised };
    },
  };
  return versions;
}

export const desktopVersions = versionsFor(ALL_OFFERED);
