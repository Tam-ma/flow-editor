/** Two versions of a file, or of a flow in it, compared. */
import type { ActionCatalog } from "../model.ts";
import type { Bump } from "../semver.ts";
import { type Change, compareParts, numbered, samePart } from "./compare.ts";
import {
  diffGraphs,
  type GraphDiff,
  reorderedConditions,
  routeKeys,
  routeWords,
} from "./graph-diff.ts";
import {
  type BumpFinding,
  largerBump,
  type SourceVersions,
  type VersionHead,
  verdictOf,
} from "./model.ts";

export interface DiffOptions {
  catalog: ActionCatalog;
  /** One flow of the file, by id. */
  part?: string;
  /** The two texts, to tell a change of formatting from none. */
  texts?: readonly [before: string, after: string];
}

export interface FileDiffOptions<Doc> extends DiffOptions {
  /** The versions before the older of the two, oldest first (see `earlierDocs`). */
  earlier?: readonly Doc[];
}

export interface VersionDiff {
  changes: Change[];
  /** The version, the note and the like: what marks a version, and changes nothing that runs. */
  stamps: string[];
  /** Only spacing, key order or the way a value is written differs. */
  formatting: boolean;
  /** Nothing differs at all. */
  same: boolean;
  /** The bump the changes need, with the reasons of that size. */
  bump: Bump;
  reasons: string[];
  /** The two graphs as one; null for a file with several flows, which has none of its own. */
  graph: GraphDiff | null;
}

const own = (about: Change["about"], kind: Change["kind"], key: string, text: string): Change => ({
  key,
  kind,
  about,
  text,
  bump: "patch",
  breaks: false,
  why: [],
});

function stampsOf(a: VersionHead | null, b: VersionHead | null): string[] {
  if (!a || !b) return [];
  const out: string[] = [];
  if (a.version !== b.version) out.push(`The version was ${a.version} and is ${b.version}`);
  if (a.note !== b.note) {
    out.push(b.note === undefined ? "The note was removed" : `The note is now "${b.note}"`);
  }
  if (b.rollbackOf !== undefined && a.rollbackOf !== b.rollbackOf) {
    out.push(`It says that it goes back to ${b.rollbackOf}`);
  }
  return out;
}

/** Puts each rule's finding on the changes it is about, or on a line of its own. */
function judge(changes: readonly Change[], findings: readonly BumpFinding[]): Change[] {
  const out = changes.map((c) => ({ ...c, why: [...c.why] }));
  const alone: Change[] = [];
  for (const { at, bump, reason } of findings) {
    const about = out.filter(
      (c) =>
        at !== undefined &&
        (c.key === at || c.key.startsWith(`${at}/`) || at.startsWith(`${c.key}/`)),
    );
    for (const c of about) {
      c.bump = largerBump(c.bump, bump);
      c.breaks ||= bump === "major";
      c.why.push(reason);
    }
    // That something else changed is what the list itself says.
    if (!about.length && bump !== "patch") {
      alone.push({
        ...own("rule", "changed", `rule:${reason}`, reason),
        bump,
        breaks: bump === "major",
        why: [reason],
      });
    }
  }
  return [...out, ...alone];
}

type Places = ReadonlyMap<string, number>;

const placesOf = (nodes: readonly { id: string }[]): Places => {
  const out = new Map<string, number>();
  nodes.forEach(({ id }, i) => {
    if (!out.has(id)) out.set(id, i + 1);
  });
  return out;
};

/** Where a step went; by a step it passed when its own place is the same number. */
function movedWords(id: string, was: Places, now: Places): string {
  const [from, to] = [was.get(id) as number, now.get(id) as number];
  if (from !== to) return ` from place ${from} to place ${to}`;
  const passed = [...now.keys()].findLast((x) => {
    const [a, b] = [was.get(x), now.get(x) as number];
    return a !== undefined && a > from && b < to;
  });
  if (passed !== undefined) return `: it came before ${passed}, and comes after it`;
  return ` to another place among the others`;
}

function flowDiff<Doc>(
  versions: SourceVersions<Doc>,
  before: Doc,
  after: Doc,
  catalog: ActionCatalog,
  part: string | undefined,
): { changes: Change[]; graph: GraphDiff } {
  const [a, b] = [versions.graph(before, catalog, part), versions.graph(after, catalog, part)];
  const graph = diffGraphs(a, b);
  const { numbers } = versions;
  const [was, now] = [
    numbered(versions.outline(before, catalog, part)),
    numbered(versions.outline(after, catalog, part)),
  ];
  const changes = compareParts(was, now, { numbers });
  for (const c of changes) {
    if (c.step !== undefined && c.kind !== "moved" && graph.steps.get(c.step) === "same") {
      graph.steps.set(c.step, "changed");
    }
  }
  const places = [placesOf(a.nodes), placesOf(b.nodes)] as const;
  for (const id of graph.moved) {
    const text = `Step ${id} moved${movedWords(id, ...places)}`;
    changes.push({ ...own("step", "moved", `step:${id}/place`, text), step: id });
  }
  const keys = routeKeys(graph.graph.edges);
  for (const r of graph.routes) {
    const step = r.edge.from;
    const state = graph.steps.get(step);
    const text = routeWords(r);
    // A step that came or went says it for its routes.
    if (!text || state === "added" || state === "removed") continue;
    const kind = r.state === "added" || r.state === "removed" ? r.state : "changed";
    changes.push({ ...own("route", kind, keys.get(r.edge) ?? `route:${step}`, text), step });
  }
  for (const id of reorderedConditions(a, b)) {
    const text = `Step ${id}: the order of its conditions changed`;
    changes.push({ ...own("route", "moved", `route:${id}/order`, text), step: id });
  }
  // What the graph does not show of a step's routes, such as one that says what is so anyway.
  const told = new Set(changes.map((c) => c.step));
  const olds = new Map(was.map((p) => [p.key, p]));
  for (const p of now) {
    const old = olds.get(p.key);
    if (p.step === undefined || !old || told.has(p.step) || samePart(old, p, numbers)) continue;
    const text = `${p.label}: its routes are written another way`;
    changes.push({ ...own("route", "changed", `route:${p.step}/written`, text), step: p.step });
    told.add(p.step);
  }
  return { changes, graph };
}

export function diffVersions<Doc>(
  versions: SourceVersions<Doc>,
  before: Doc,
  after: Doc,
  options: FileDiffOptions<Doc>,
): VersionDiff {
  const { catalog, part, texts, earlier } = options;
  const parts = [before, after].map((doc) => new Set(versions.parts?.(doc) ?? []));
  const [inBefore, inAfter] = parts as [Set<string>, Set<string>];
  const whole = (id: string, kind: "added" | "removed"): Change => ({
    ...own("part", kind, `part:${id}`, `${id} was ${kind}`),
    part: id,
  });
  const findingsOf = (id: string | undefined) =>
    versions.findings(before, after, catalog, id, earlier);
  const findings = findingsOf(part);
  /** A flow that came or went: what the rules say of it is about that. */
  const comeOrGone = (id: string, found: readonly BumpFinding[]) =>
    judge(
      [whole(id, inAfter.has(id) ? "added" : "removed")],
      found.map((f) => ({ ...f, at: `part:${id}` })),
    );
  let changes: Change[];
  let graph: GraphDiff | null = null;
  if (part !== undefined && !(inBefore.has(part) && inAfter.has(part))) {
    changes = inBefore.has(part) || inAfter.has(part) ? comeOrGone(part, findings) : [];
    graph = diffGraphs(versions.graph(before, catalog, part), versions.graph(after, catalog, part));
  } else if (part === undefined && versions.parts) {
    const ids = new Set([...inAfter, ...inBefore]);
    changes = judge(
      compareParts(versions.outline(before, catalog), versions.outline(after, catalog), versions),
      [],
    );
    for (const id of ids) {
      if (!inBefore.has(id) || !inAfter.has(id)) {
        changes.push(...comeOrGone(id, findingsOf(id)));
        continue;
      }
      // Most flows of a file are the same in two versions of it.
      if (versions.content(before, id) === versions.content(after, id)) continue;
      const d = flowDiff(versions, before, after, catalog, id);
      changes.push(...judge(d.changes, findingsOf(id)).map((c) => ({ ...c, part: id })));
    }
  } else {
    const d = flowDiff(versions, before, after, catalog, part);
    changes = judge(d.changes, findings);
    graph = d.graph;
  }
  if (!changes.length && versions.content(before, part) !== versions.content(after, part)) {
    changes.push(
      own("flow", "changed", "flow", "Something else in the definition changed: see the text"),
    );
  }
  // Each against the other: a note made of its flows' leaves out those that are the same.
  const stamps = stampsOf(
    versions.head(before, catalog, part, after),
    versions.head(after, catalog, part, before),
  );
  const quiet = !changes.length && !stamps.length;
  const equal = !texts || texts[0] === texts[1];
  return {
    changes,
    stamps,
    formatting: quiet && !equal,
    same: quiet && equal,
    ...verdictOf(findings),
    graph,
  };
}
