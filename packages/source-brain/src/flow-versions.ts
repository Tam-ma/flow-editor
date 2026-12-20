/** Brain's flows for the history, the comparisons, rollbacks and callers. */
import {
  adoptSource,
  type Bump,
  cloneTracked,
  engineNeeds,
  type FlowCall,
  type Need,
  neededVersion,
  type Part,
  type SourceVersions,
  type VersionFile,
  versionFor,
} from "@flow-editor/core";
import { brainInfo, CALLEE, CALLS } from "./contract.ts";
import { toGraph } from "./graph.ts";
import {
  type BrainVersion,
  brainSatisfies,
  compareBrainVersions,
  nextVersion,
  parseBrainVersion,
} from "./semver.ts";
import {
  activitiesOf,
  type BrainFlow,
  FLOW_VERSION,
  flowTag,
  heldBy,
  list,
  obj,
  ROLLBACK_OF,
  str,
} from "./types.ts";
import { brainFindings, contentOf, placeIn } from "./versions.ts";

const parse = (v: string) => parseBrainVersion(v) as BrainVersion;
const compare = (a: string, b: string) => compareBrainVersions(parse(a), parse(b));

/** `maxSteps.expression.value` is the input `maxSteps`, and so on. */
function short(path: readonly string[]): readonly string[] {
  const [name = "", holder, field, ...rest] = path;
  if (holder === "expression" && field === "value") return [name, ...rest];
  return holder === "memoryReference" && field === "id" ? [name, ...rest] : path;
}

/** What an input holds, in words; undefined for what only its fields can tell. */
function inWords(input: unknown): string | undefined {
  const held = heldBy(input);
  if (held.kind === "variable") {
    // Studio keeps a copy of the variable's declaration where it is used.
    const name = str(obj(obj(obj(input)?.expression)?.value)?.name);
    return `the variable ${name ?? held.id ?? "?"}`;
  }
  if (held.kind !== "literal") return undefined;
  const text = JSON.stringify(held.value ?? null);
  return text.length <= 60 ? text : undefined;
}

function outline(doc: BrainFlow): Part[] {
  const { root } = doc;
  const custom = obj(doc.customProperties);
  const chart = obj(root);
  const links = new Map<string, number>();
  return [
    {
      key: "flow",
      label: "",
      value: doc,
      omit: ["$schema", "definitionId", "version", "customProperties", "root"],
    },
    ...(custom
      ? [{ key: "custom", label: "", value: custom, omit: [FLOW_VERSION, ROLLBACK_OF] }]
      : []),
    ...(chart
      ? [{ key: "chart", label: "Flowchart", value: chart, omit: ["activities", "connections"] }]
      : []),
    ...activitiesOf(doc).map(({ a, index }): Part => {
      const id = str(a.id) ?? `#${index + 1}`;
      const type = str(a.type);
      return {
        key: `step:${id}`,
        label: `Step ${id}`,
        step: id,
        value: a,
        omit: ["id"],
        ...(type ? { detail: type } : {}),
        short,
        whole(was, now, path) {
          if (path.length !== 1) return null;
          const [x, y] = [inWords(was), inWords(now)];
          const literal = heldBy(was).kind === "literal" && heldBy(now).kind === "literal";
          return literal || !x || !y || x === y ? null : `changed from ${x} to ${y}`;
        },
        look: {
          is: ([field, place]) => field === "metadata" && place === "designer",
          text: `Step ${id} moved on the canvas`,
        },
      };
    }),
    ...list(chart?.connections).flatMap((x): Part[] => {
      const c = obj(x);
      const [source, target] = [obj(c?.source), obj(c?.target)];
      if (!c || !source || !target) return [];
      const name = JSON.stringify([source.activity, source.port, target.activity]);
      const nth = links.get(name) ?? 0;
      links.set(name, nth + 1);
      const label = `The route from ${source.activity} to ${target.activity}`;
      return [
        {
          key: `link:${name}${nth || ""}`,
          label,
          value: c,
          omit: ["source", "target"],
          paired: true,
          look: { is: ([field]) => field === "vertices", text: `${label} is drawn another way` },
        },
      ];
    }),
  ];
}

/** The flows it pins a range for, and those a step starts without one. */
function calls(doc: BrainFlow): FlowCall[] {
  const steps = new Map<string, string | undefined>();
  for (const { a } of activitiesOf(doc)) {
    if (!CALLS.has(str(a.type) ?? "")) continue;
    const held = heldBy(a[CALLEE]);
    const id = held.kind === "literal" ? str(held.value)?.trim() : undefined;
    if (id && !steps.has(id)) steps.set(id, str(a.id));
  }
  const pins = new Map(Object.entries(obj(obj(doc.requires)?.flows) ?? {}));
  return [...new Set([...pins.keys(), ...steps.keys()])].map((flow): FlowCall => {
    const [range, step] = [str(pins.get(flow)), steps.get(flow)];
    return {
      flow,
      ...(range === undefined ? {} : { range }),
      ...(step === undefined ? {} : { step }),
    };
  });
}

function next(from: string, bump: Bump, taken: readonly string[]): string | null {
  const least = nextVersion(parse(from), bump === "none" ? "patch" : bump);
  const last = taken
    .filter((v) => parseBrainVersion(v))
    .reduce<string | null>((m, v) => (m === null || compare(v, m) > 0 ? v : m), null);
  const above = (v: string) => last === null || compare(v, last) > 0;
  if (!parseBrainVersion(least)) return null;
  const version = above(least) ? least : nextVersion(parse(last as string), "patch");
  return parseBrainVersion(version) ? version : null;
}

/**
 * `doc` with Elsa's number for its place among the files that are there, those only on origin/main
 * included. An open text has no file yet, so it does not count, also when its version is taken.
 */
function settled(doc: BrainFlow, files: readonly VersionFile[]): BrainFlow {
  const version = parseBrainVersion(flowTag(doc).version);
  if (!version) return doc;
  const there = files.flatMap((f) => {
    const v = f.unsaved ? null : parseBrainVersion(f.version);
    return v ? [v] : [];
  });
  const place = placeIn(there, version);
  if (doc.version === place) return doc;
  const next = cloneTracked(doc);
  next.version = place;
  return next;
}

/** Whether a flow that says it goes back to a version is something else than that version by now. */
function movedOn(doc: BrainFlow, files: readonly VersionFile[]): boolean {
  const target = str(obj(doc.customProperties)?.[ROLLBACK_OF]);
  const was = files.find((f) => !f.unsaved && f.version === target)?.doc;
  return !!was && contentOf(was) !== contentOf(doc);
}

export const brainVersions: SourceVersions<BrainFlow> = {
  numbers: "written",
  // The file has no place for one: a rollback has the exact content of the version it goes back to.
  takesNote: () => false,
  reads: (v) => parseBrainVersion(v) !== null,
  compare,
  satisfies: brainSatisfies,
  versionOf: (doc) => flowTag(doc).version,
  head(doc, catalog) {
    // Tamma wants every flow to say it.
    const needs = engineNeeds(toGraph(doc, catalog), catalog).map((n): Need => {
      const doubt = n.doubt ?? (n.declared ? undefined : "It does not say which engine it needs");
      return doubt === undefined ? n : { ...n, doubt };
    });
    const back = str(obj(doc.customProperties)?.[ROLLBACK_OF]);
    return {
      version: flowTag(doc).version ?? "",
      needs,
      ...(back === undefined ? {} : { rollbackOf: back }),
    };
  },
  content: contentOf,
  graph: (doc, catalog) => toGraph(doc, catalog),
  findings: (before, after, _catalog, _part, earlier) => brainFindings(before, after, earlier),
  outline: (doc) => outline(doc),
  calls,
  withRange(doc, call, range) {
    if (!calls(doc).some((c) => c.flow === call.flow && c.range === call.range)) {
      throw new Error(
        `${doc.definitionId} does not call ${call.flow} with ${call.range ?? "no range"}`,
      );
    }
    const copy = cloneTracked(doc);
    const flows = Object.entries(copy.requires.flows ?? {}).filter(([id]) => id !== call.flow);
    const place = Object.keys(copy.requires.flows ?? {}).indexOf(call.flow);
    flows.splice(place < 0 ? flows.length : place, 0, [call.flow, range]);
    const next = Object.fromEntries(flows);
    if (copy.requires.flows) adoptSource(next, copy.requires.flows);
    copy.requires.flows = next;
    return copy;
  },
  nextVersion: next,
  stamp(content, options) {
    const doc = cloneTracked(content);
    const props = doc.customProperties;
    if (options.rollbackOf === undefined) delete props[ROLLBACK_OF];
    else props[ROLLBACK_OF] = options.rollbackOf;
    const at = versionFor(brainVersions, doc, options);
    if (!at) return null;
    props[FLOW_VERSION] = at.version;
    return {
      ...at,
      doc: settled(doc, options.files),
      raised: [`${doc.definitionId} ${at.version}`],
    };
  },
  raise(content, options) {
    const doc = cloneTracked(content);
    // A version of its own goes on from the rollback, and is none.
    if (options.next || movedOn(doc, options.files)) delete doc.customProperties[ROLLBACK_OF];
    const at = neededVersion(brainVersions, doc, options);
    if (!at) return null;
    doc.customProperties[FLOW_VERSION] = at.version;
    const raised = [`${doc.definitionId} ${at.version}`];
    return { ...at, doc: settled(doc, options.files), raised };
  },
  settle: settled,
  releases(catalog) {
    const releases = brainInfo(catalog).contract.releases ?? [];
    if (!releases.length) return null;
    return {
      product: "Brain cell",
      // A cell needs an engine alone, and its own version is only a name.
      compare: () => 0,
      releases: releases.map((r) => ({
        version: r.cell_version,
        has: { engine: String(r.engine_version) },
      })),
    };
  },
};
