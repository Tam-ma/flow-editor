import {
  type ActionCatalog,
  END,
  type FlowEdge,
  type FlowGraph,
  type FlowNode,
  joinPointer,
  type NodeKind,
  readValue,
} from "@flow-editor/core";
import {
  type BrainActionCatalog,
  brainInfo,
  CALLEE,
  COMPLETE,
  FINISH,
  FORK,
  kindOf,
  ownOutcomes,
  START,
} from "./contract.ts";
import {
  activitiesOf,
  activitiesUnder,
  flowTag,
  heldBy,
  type Link,
  linksOf,
  obj,
  str,
} from "./types.ts";

type Step = Record<string, unknown>;
type Info = BrainActionCatalog["brain"];

/** The outcome a step ends with when it names none. Elsa reads a connection without a port as it. */
export const DONE = "Done";

/** Names in a literal list, which Studio may also store as JSON text; null when it is neither. */
export function namesIn(input: unknown): string[] | null {
  const held = heldBy(input);
  if (held.kind !== "literal") return null;
  let value = held.value;
  if (typeof value === "string") {
    try {
      value = readValue(value);
    } catch {
      return null;
    }
  }
  return Array.isArray(value) && value.every((x) => typeof x === "string") ? value : null;
}

/**
 * The outcomes a step can end with, or null when they are not known here: its type is not in the
 * catalog, or they are the step's own and not written as a plain list. A fork's are its branches.
 */
export function portsOf(a: Step, info: Info): string[] | null {
  const type = str(a.type) ?? "";
  const entry = info.activities.get(type);
  if (!entry || ownOutcomes(type)) return null;
  return type === FORK ? namesIn(a.branches) : entry.outcomes;
}

/** The slot a connection leaves from: the one way on (`next`), or an outcome by name (`on`). */
export function slotOf(
  ports: readonly string[] | null,
  port: string | undefined,
): { kind: "next" } | { kind: "on"; label: string } {
  const name = port ?? DONE;
  if (port === undefined && !ports?.includes(DONE)) return { kind: "next" };
  if (name === DONE && (ports === null || (ports.length === 1 && ports[0] === DONE)))
    return { kind: "next" };
  return { kind: "on", label: name };
}

/**
 * The flow a step starts: its id when it is written out, `variable` when it is only known in a
 * run, or undefined when the step names none. Null for a step that starts no flow.
 */
export function calleeOf(a: Step, info: Info): { id?: string; variable?: true } | null {
  const entry = info.activities.get(str(a.type) ?? "");
  if (!entry || kindOf(entry) !== "call") return null;
  const held = heldBy(a[CALLEE]);
  if (held.kind === "variable" || held.kind === "other") return { variable: true };
  const id = held.kind === "literal" ? str(held.value)?.trim() : undefined;
  return id ? { id } : {};
}

function nodeOf(a: Step, index: number, info: Info): FlowNode {
  const type = str(a.type);
  const name = str(a.name);
  const entry = info.activities.get(type ?? "");
  const callee = calleeOf(a, info);
  let kind: NodeKind = entry ? kindOf(entry) : "action";
  // A step that does not say which flow it starts is drawn as what it is: an activity.
  if (callee && callee.id === undefined) kind = "action";
  return {
    id: str(a.id) ?? `#${index + 1}`,
    kind,
    ...(name ? { title: name } : {}),
    ...(type !== undefined ? { action: type } : {}),
    ...(callee?.id !== undefined ? { callee: callee.id } : {}),
    ...(type === FINISH ? { outcome: DONE } : {}),
    ...(type === COMPLETE ? { outcome: namesIn(a.outcomes)?.join(", ") || DONE } : {}),
    pointer: joinPointer("/root/activities", index),
  };
}

/** The step a run starts at, chosen as Elsa's flowchart does (a trigger aside, which Brain has none of). */
function entryOf(steps: readonly { a: Step }[], links: readonly Link[]): string | null {
  const entered = new Set(links.map((l) => l.to));
  const first =
    steps.find((s) => s.a.type === START) ??
    steps.find((s) => obj(s.a.customProperties)?.canStartWorkflow === true) ??
    steps.find((s) => !entered.has(str(s.a.id) ?? "")) ??
    steps[0];
  return first ? (str(first.a.id) ?? null) : null;
}

/** Every activity and input in a flow, wherever it is, as the engine table names them. */
const featuresIn = (root: unknown): string[] =>
  activitiesUnder(root).flatMap((a) => [
    `action:${a.type}`,
    ...a.inputs.map((name) => `input:${a.type}.${name}`),
  ]);

/** The graph of a Brain flow. Takes a document of any shape: what cannot be read is left out. */
export function toGraph(doc: unknown, catalog: ActionCatalog): FlowGraph {
  const info = brainInfo(catalog);
  const d = obj(doc) ?? {};
  const requires = obj(d.requires);
  const engine = str(requires?.engine);
  const { id, version } = flowTag(doc);
  const steps = activitiesOf(doc);
  const byId = new Map(steps.map((s) => [str(s.a.id), s.a]));
  const links = linksOf(doc).filter((l) => byId.has(l.from));
  const nodes = steps.map((s) => nodeOf(s.a, s.index, info));
  // A connection names a step by its id. One that names none must not land on the graph's own
  // names: the end of a flow, or the stand-in of a step without an id.
  const own = new Set([END, ...nodes.map((n) => n.id)]);
  const target = (to: string) => (!byId.has(to) && own.has(to) ? `"${to}"` : to);
  const ports = new Map(steps.map((s) => [str(s.a.id), portsOf(s.a, info)]));
  const edges = links.map(
    (l): FlowEdge => ({
      from: l.from,
      to: target(l.to),
      ...slotOf(ports.get(l.from) ?? null, l.port),
    }),
  );
  const description = str(d.description);
  return {
    source: "brain",
    id: id ?? "",
    version: version ?? "",
    title: str(d.name) ?? id ?? "",
    ...(description ? { description } : {}),
    entry: entryOf(steps, links),
    nodes,
    edges,
    limits: {},
    // Steps repeat through their connections. Elsa's rule for that, and loops that never wait, are
    // among the Brain checks.
    cyclesAllowed: true,
    params: {},
    triggers: [],
    stepsPointer: "/root/activities",
    features: [...new Set(featuresIn(d.root))],
    expectedOutcomes: [],
    ...(requires
      ? {
          requires: {
            ...(engine !== undefined ? { engine } : {}),
            pointer: "/requires/engine",
          },
        }
      : {}),
    calls: Object.entries(obj(requires?.flows) ?? {}).map(([flow, range]) => {
      const caller = nodes.find((n) => n.callee === flow);
      return {
        flow,
        ...(typeof range === "string" ? { range } : {}),
        ...(caller ? { nodeId: caller.id } : {}),
        pointer: joinPointer("/requires/flows", flow),
      };
    }),
  };
}

/** Everything `start` leads to, itself included, without passing through `without`. */
export function reach(
  next: ReadonlyMap<string, readonly string[]>,
  start: string,
  without?: string | ReadonlySet<string>,
): Set<string> {
  const closed = (id: string) =>
    typeof without === "string" ? id === without : (without?.has(id) ?? false);
  const seen = new Set<string>();
  const stack = closed(start) ? [] : [start];
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const to of next.get(id) ?? []) if (!closed(to) && !seen.has(to)) stack.push(to);
  }
  return seen;
}

export function successors(pairs: readonly { from: string; to: string }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const { from, to } of pairs) {
    const l = out.get(from);
    if (l) l.push(to);
    else out.set(from, [to]);
  }
  return out;
}

/**
 * The connections Elsa would stop the run at. Its flowchart walks from the first step and takes each
 * connection as a forward one unless its target already leads to its source; any other goes back,
 * and may only go back to a step that every way to its source passes through.
 */
export function invalidLoops(
  entry: string | null,
  pairs: readonly { from: string; to: string }[],
): { from: string; to: string }[] {
  if (entry === null) return [];
  const out = successors(pairs);
  const forward = new Map<string, string[]>();
  const back: { from: string; to: string }[] = [];
  const done = new Set<string>();
  const queue = [entry];
  for (let i = 0; i < queue.length; i++) {
    const from = queue[i] as string;
    if (done.has(from)) continue;
    done.add(from);
    for (const to of new Set(out.get(from) ?? [])) {
      if (reach(forward, to).has(from)) {
        back.push({ from, to });
        continue;
      }
      const l = forward.get(from);
      if (l) l.push(to);
      else forward.set(from, [to]);
      if (!done.has(to)) queue.push(to);
    }
  }
  return back.filter((b) => b.from !== b.to && reach(forward, entry, b.to).has(b.from));
}
