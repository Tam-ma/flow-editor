import {
  checkBound,
  checkSchema,
  type Floor,
  type FlowGraph,
  fieldTitle,
  fieldValue,
  type Issue,
  inFieldWords,
  joinPointer,
  limitedText,
  parseJson,
  pointerSegments,
  timeIn,
  timeTitle,
  trackSource,
  unboundedCycles,
  type ValidationContext,
  writtenNumber,
} from "@flow-editor/core";
import {
  type BrainActivityEntry,
  type BrainInput,
  brainInfo,
  CALLEE,
  COMPLETE,
  isNumeric,
  plainType,
  titleFor,
} from "./contract.ts";
import {
  calleeOf,
  DONE,
  invalidLoops,
  namesIn,
  portsOf,
  reach,
  successors,
  toGraph,
} from "./graph.ts";
import { brainSatisfies, parseBrainRange, parseBrainVersion } from "./semver.ts";
import {
  activitiesOf,
  type Declaration,
  declarationsOf,
  FLOW_VERSION,
  flowTag,
  heldBy,
  INT32_MAX,
  linksOf,
  list,
  OWN_FIELDS,
  obj,
  str,
  strayActivities,
} from "./types.ts";

type Step = Record<string, unknown>;
type Severity = Issue["severity"];

const VERSION_AT = joinPointer("/customProperties", FLOW_VERSION);

/** An input as its field shows it: by the catalog's title, or a time by its own. */
const titled = (i: { name: string; display_name?: string; description?: string }) =>
  timeIn(i.name) ? timeTitle(titleFor(i)) : titleFor(i);

const issue = (
  code: Issue["code"],
  message: string,
  pointer: string,
  nodeId?: string,
  severity: Severity = "error",
): Issue => ({ code, severity, message, pointer, ...(nodeId !== undefined ? { nodeId } : {}) });

/** One definition of the flow schema, as a schema of its own. */
const parts = new WeakMap<object, Map<string, object>>();
function part(schema: object, name: string): object {
  let known = parts.get(schema);
  if (!known) {
    known = new Map();
    parts.set(schema, known);
  }
  let found = known.get(name);
  if (!found) {
    const { $schema, definitions } = schema as Record<string, unknown>;
    found = { $schema, definitions, allOf: [{ $ref: `#/definitions/${name}` }] };
    known.set(name, found);
  }
  return found;
}

/** Whether a pointer is at or inside an input or output of a step. */
function inValue(pointer: string): boolean {
  const at = pointerSegments(pointer);
  return at[0] === "root" && at[1] === "activities" && at.length > 3 && !OWN_FIELDS.has(at[3]!);
}

/**
 * The flow schema. An input or output of a step can have one of three forms, and the schema can only
 * say that it has none; so each is checked against the form it was meant to have.
 */
function checkShape(doc: unknown, schema: object): { issues: Issue[]; bad: Set<string> } {
  const issues = checkSchema(schema, doc)
    .filter((i) => !inValue(i.pointer ?? ""))
    .map(inFieldWords);
  const bad = new Set<string>();
  for (const { a, index } of activitiesOf(doc)) {
    for (const [name, v] of Object.entries(a)) {
      if (OWN_FIELDS.has(name) || v === null) continue;
      const at = joinPointer("/root/activities", index, name);
      const form =
        obj(v) &&
        ("expression" in (v as object)
          ? "input"
          : "memoryReference" in (v as object)
            ? "output"
            : undefined);
      const found = form
        ? checkSchema(part(schema, form), v, at).map(inFieldWords)
        : [
            issue(
              "schema",
              `${fieldTitle(name)} must be an input (a type and an expression), an output (a type and where it is kept) or nothing`,
              at,
            ),
          ];
      if (found.length) bad.add(at);
      const nodeId = str(a.id);
      issues.push(...found.map((i) => ({ ...i, ...(nodeId !== undefined ? { nodeId } : {}) })));
    }
  }
  return { issues, bad };
}

/** The version and Elsa's own number, as the cell reads them, and the path the file must have. */
function checkIdentity(doc: unknown, file: string | undefined): Issue[] {
  const issues: Issue[] = [];
  const { id, version } = flowTag(doc);
  const whole = obj(doc)?.version;
  // The schema reports what is not shaped like a version.
  if (version !== undefined && /^\d+\.\d+\.\d+$/.test(version) && !parseBrainVersion(version)) {
    issues.push(
      issue(
        "version-bump",
        `version ${version} has a number Brain cannot read (at most nine digits, with no leading zero)`,
        VERSION_AT,
      ),
    );
  }
  if (typeof whole === "number" && Number.isInteger(whole) && whole > INT32_MAX) {
    issues.push(issue("version-bump", `Brain takes no version above ${INT32_MAX}`, "/version"));
  }
  if (file !== undefined && id !== undefined && version !== undefined) {
    const [folder, name] = file.split(/[\\/]/).slice(-2);
    const is = `a file for ${id} ${version} must be named ${id}/${version}.json`;
    if (name === undefined || folder !== id) {
      issues.push(issue("path-mismatch", is, "/definitionId"));
    } else if (name !== `${version}.json`) {
      issues.push(issue("path-mismatch", is, VERSION_AT));
    }
  }
  return issues;
}

/**
 * What the schema lets through and Elsa cannot load: a whole number written as 1.0, or above what
 * it holds, and a variable of the flow that starts as anything but text.
 */
function checkLoads(doc: unknown): Issue[] {
  const issues: Issue[] = [];
  const otherwise = "Brain cannot load the flow otherwise";
  const held = (o: Record<string, unknown> | undefined, pointer: string, id?: string) => {
    const n = o?.version;
    if (!o || typeof n !== "number" || !Number.isInteger(n) || n < 1) return; // the schema says so
    const at = `${pointer}/version`;
    const written = writtenNumber(o, "version") ?? "";
    if (!/^\d+$/.test(written)) {
      const message = `must be written as a plain whole number, not ${written}: ${otherwise}`;
      issues.push(issue("schema", message, at, id));
    } else if (n > INT32_MAX && pointer) {
      issues.push(issue("schema", `must be at most ${INT32_MAX}: ${otherwise}`, at, id));
    }
  };
  held(obj(doc), "");
  held(obj(obj(doc)?.root), "/root");
  for (const { a, index } of activitiesOf(doc)) {
    held(a, joinPointer("/root/activities", index), str(a.id));
  }
  list(obj(doc)?.variables).forEach((x, i) => {
    const value = obj(x)?.value;
    if (value === undefined || value === null || typeof value === "string") return;
    const message = `a variable starts as text or null, so write "5" for 5: ${otherwise}`;
    issues.push(issue("schema", message, `/variables/${i}/value`));
  });
  return issues;
}

/** The flow's inputs and outputs, which Tamma compares by name: it stops at two of one name. */
function checkNames(doc: unknown): Issue[] {
  return (["inputs", "outputs"] as const).flatMap((what) => {
    const seen = new Set<string>();
    return list(obj(doc)?.[what]).flatMap((x, i) => {
      const name = obj(x)?.name;
      if (name === undefined || name === null) return [];
      const at = `/${what}/${i}/name`;
      if (typeof name !== "string") return [issue("bad-params", "a name must be text", at)];
      if (!seen.has(name)) {
        seen.add(name);
        return [];
      }
      const message = `there are two ${what} named ${name}: versions of the flow cannot be compared`;
      return [issue("bad-params", message, at)];
    });
  });
}

/**
 * Activities anywhere but in the flowchart's own list. Tamma's tests look up the type of each and
 * count the engine it needs; nothing here draws or checks one, so none is accepted.
 */
function checkStrays(w: World): Issue[] {
  const known = new Set(w.info.contract.catalog.activities.map((a) => a.type));
  return strayActivities(w.doc).map(({ type, pointer }) => {
    const step = /^\/root\/activities\/(\d+)\//.exec(pointer)?.[1];
    const id = step && str(obj(list(obj(obj(w.doc)?.root)?.activities)[Number(step)])?.id);
    return known.has(type)
      ? issue(
          "unsupported-kind",
          `this is an activity (${type}) inside something else: only the flowchart's own list of steps is drawn and checked`,
          pointer,
          id,
        )
      : issue(
          "unknown-action",
          `this object has a type and an id, so Brain takes it for an activity, and the list of activities has no ${type}`,
          pointer,
          id,
        );
  });
}

/** The options Elsa reads into a type of its own; it cannot load a file with another there. */
const OPTIONS: Record<string, [test: (v: unknown) => boolean, what: string]> = {
  autoUpdateConsumingWorkflows: [(v) => typeof v === "boolean", "true or false"],
  usableAsActivity: [(v) => v === null || typeof v === "boolean", "true, false or nothing"],
  activityCategory: [(v) => v === null || typeof v === "string", "text or nothing"],
};

function checkOptions(doc: unknown): Issue[] {
  return Object.entries(obj(obj(doc)?.options) ?? {}).flatMap(([name, v]) => {
    const option = Object.hasOwn(OPTIONS, name) ? OPTIONS[name] : undefined;
    return !option || option[0](v)
      ? []
      : [
          issue(
            "schema",
            `${fieldTitle(name)} must be ${option[1]}: Brain cannot load the flow otherwise`,
            joinPointer("/options", name),
          ),
        ];
  });
}

function checkIds(doc: unknown): Issue[] {
  const chart = str(obj(obj(doc)?.root)?.id);
  const seen = new Map<string, string>();
  const issues: Issue[] = [];
  for (const { a, index } of activitiesOf(doc)) {
    const id = str(a.id);
    if (id === undefined) continue;
    const at = joinPointer("/root/activities", index, "id");
    const other = seen.get(id);
    if (other) {
      issues.push(
        issue(
          "duplicate-step",
          `${id} is also the id of ${other}: Brain cannot load a flow with two steps of one id`,
          at,
          id,
        ),
      );
    } else seen.set(id, `step ${index + 1}`);
    if (id === chart) {
      const message = `${id} is also the id of the flowchart: the version rules see only one of the two`;
      issues.push(issue("duplicate-step", message, at, id, "warning"));
    }
  }
  return issues;
}

interface World {
  doc: unknown;
  ctx: ValidationContext;
  graph: FlowGraph;
  info: ReturnType<typeof brainInfo>;
  /** Steps by id; the first when an id is used twice. */
  steps: Map<string, { a: Step; index: number }>;
  /** The steps a run can reach. */
  live: Set<string>;
  next: Map<string, string[]>;
}

/** Each connection leaves a step that is there, from an outcome that step can have. */
function checkConnections(w: World): Issue[] {
  const issues: Issue[] = [];
  const routed = new Map<string, Set<string>>();
  for (const l of linksOf(w.doc)) {
    const at = joinPointer("/root/connections", l.index);
    const from = w.steps.get(l.from);
    if (!from) {
      issues.push(
        issue(
          "unknown-target",
          `a connection leaves ${l.from}, which is not a step`,
          `${at}/source/activity`,
        ),
      );
      continue;
    }
    const ports = portsOf(from.a, w.info);
    const name = l.port ?? DONE;
    const used = routed.get(l.from) ?? new Set();
    routed.set(l.from, used.add(name));
    if (ports === null || ports.includes(name)) continue;
    const type = str(from.a.type);
    issues.push(
      issue(
        "unknown-outcome",
        ports.length === 0
          ? `step ${l.from} (${type}) ends the flow: nothing after it runs`
          : l.port === undefined
            ? `this connection names no outcome of step ${l.from}, so it is never followed: name one of ${ports.join(", ")}`
            : `step ${l.from} (${type}) never ends with ${l.port} (it can end with ${ports.join(", ")})`,
        l.port === undefined ? `${at}/source` : `${at}/source/port`,
        l.from,
      ),
    );
  }
  for (const [id, { a, index }] of w.steps) {
    const used = routed.get(id);
    if (!w.live.has(id) || !used) continue; // never runs, or a dead end: the shared checks say so
    const open = (portsOf(a, w.info) ?? []).filter((p) => !used.has(p));
    if (open.length) {
      issues.push(
        issue(
          "missing-outcome",
          `step ${id} has no connection for ${open.join(", ")}: a run that gets there stops without an end`,
          joinPointer("/root/activities", index),
          id,
        ),
      );
    }
  }
  return issues;
}

/** Elsa's rule for going back, and loops in which a run would never wait. */
function checkLoops(w: World): Issue[] {
  const at = (id: string) => joinPointer("/root/activities", w.steps.get(id)?.index ?? 0);
  const issues = invalidLoops(w.graph.entry, w.graph.edges).map((b) =>
    issue(
      "invalid-loop",
      `step ${b.from} goes back to ${b.to}, but a run can reach ${b.from} without ${b.to}: Brain stops the run there. Go back to a step every way to ${b.from} passes through`,
      at(b.from),
      b.from,
    ),
  );
  const waits = new Set(
    [...w.steps]
      .filter(([, s]) => w.info.activities.get(str(s.a.type) ?? "")?.suspends)
      .map(([id]) => id),
  );
  const busy = { nodes: w.graph.nodes.filter((n) => w.live.has(n.id) && !waits.has(n.id)) };
  for (const loop of unboundedCycles(busy, w.graph.edges)) {
    const first = loop[0] as string;
    issues.push(
      issue(
        "unbounded-cycle",
        `steps ${loop.join(", ")} can repeat without waiting for anything: make sure one of them ends the loop`,
        at(first),
        first,
        "warning",
      ),
    );
  }
  return issues;
}

/**
 * Steps that run side by side come together before one of them ends the flow: a finish stops the
 * others where they are.
 */
function checkBranches(w: World): Issue[] {
  const issues: Issue[] = [];
  const ends = new Set(w.graph.nodes.filter((n) => n.kind === "outcome").map((n) => n.id));
  for (const [id, { a, index }] of w.steps) {
    if (!w.live.has(id)) continue;
    const ports = portsOf(a, w.info);
    const starts = new Map<string, string[]>();
    for (const e of w.graph.edges) {
      if (e.from !== id || !w.steps.has(e.to)) continue;
      // Every branch of a fork runs; of other steps, every connection of the one outcome.
      const slot =
        w.graph.nodes.find((n) => n.id === id)?.kind === "parallel" ? "" : (e.label ?? "");
      const l = starts.get(slot) ?? [];
      if (!l.includes(e.to)) l.push(e.to);
      starts.set(slot, l);
    }
    for (const [slot, branches] of starts) {
      if (branches.length < 2) continue;
      const each = branches.map((b) => reach(w.next, b, id));
      const shared = new Set([...each[0]!].filter((s) => each.every((r) => r.has(s))));
      const early = branches.find((b) =>
        [...reach(w.next, b, new Set([...shared, id]))].some((s) => ends.has(s)),
      );
      if (early === undefined) continue;
      const when = slot && (ports?.length ?? 0) > 1 ? ` after ${slot}` : "";
      issues.push(
        issue(
          "unjoined-parallel",
          `steps ${branches.join(", ")} run side by side${when}, and the one from ${early} can end the flow while the others still run: bring them together first`,
          joinPointer("/root/activities", index),
          id,
          "warning",
        ),
      );
    }
  }
  return issues;
}

/** A type name without its assembly and namespace, and without the mark of one that may be empty. */
/** A type of value as the field's list of types says it, in a sentence. */
const TYPE_WORDS: Record<string, string> = {
  String: "text",
  Boolean: "yes or no",
  Int32: "a whole number",
  Int64: "a large whole number",
  Double: "a number",
  Decimal: "an exact decimal number",
  Object: "any type",
};

const typeWords = (type: string) => TYPE_WORDS[shortType(type)] ?? shortType(type);

function shortType(type: string): string {
  const name = type.split(",")[0]!.trim();
  return plainType(name.slice(name.lastIndexOf(".") + 1));
}

/** A value as the number it stands for; undefined when it is none. Studio may write one as text. */
function numberOf(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || !/^\s*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$/i.test(value)) {
    return undefined;
  }
  return Number(value);
}

const WHOLE: Record<string, [number, number]> = {
  Byte: [0, 255],
  Int16: [-32768, 32767],
  Int32: [-INT32_MAX - 1, INT32_MAX],
  Int64: [-(2 ** 63), 2 ** 63],
};

/** What a literal of a type must be, when `value` is not; undefined when it is fine. */
function wrongType(type: string, value: unknown): string | undefined {
  const t = plainType(type);
  const range = Object.hasOwn(WHOLE, t) ? WHOLE[t] : undefined;
  if (range) {
    const n = numberOf(value);
    // Elsa reads 40.0 as 40, and the text "40.0" as 0.
    const plain = typeof value !== "string" || /^\s*[-+]?\d+\s*$/.test(value);
    if (n === undefined || !Number.isInteger(n) || !plain) return "a whole number";
    return n < range[0] || n > range[1]
      ? `a whole number from ${range[0]} to ${range[1]}`
      : undefined;
  }
  if (isNumeric(t)) return numberOf(value) === undefined ? "a number" : undefined;
  if (t === "Boolean") {
    const ok =
      typeof value === "boolean" ||
      (typeof value === "string" && /^\s*(true|false)\s*$/i.test(value));
    return ok ? undefined : "true or false";
  }
  if (t === "String") return typeof value === "object" ? "text" : undefined;
  return undefined;
}

const blank = (v: unknown) => v === undefined || v === null || (typeof v === "string" && !v.trim());

/** A whole number as the cell reads a bounded one: `40.0` and `4e1` are none to it. */
export const PLAIN = /^[\t-\r ]*[-+]?\d+[\t-\r ]*$/;
const [INT32_MIN] = WHOLE.Int32 as [number, number];

/**
 * What a bounded input holds, against its bound. The cell refuses a flow unless the value is
 * written out and within it.
 */
function checkBounded(
  input: BrainInput,
  floor: Floor,
  value: Step,
  at: string,
  id: string,
): Issue[] {
  const field = titled(input);
  // "Step Begin: Steps before the run halts", as every limit problem starts.
  const what = limitedText({ of: `step ${id}`, field });
  const end = (n: number | undefined) => (n === undefined ? "?" : fieldValue(input.name, n));
  const range = `${end(floor.min)} to ${end(floor.max)}${floor.note ? ` (${floor.note})` : ""}`;
  const there = `${at}/expression/value`;
  const held = heldBy(value);
  if (held.kind !== "literal") {
    const message = `${what} must be written out, from ${range}: the cell refuses a variable there`;
    return [issue("loosened-floor", message, `${at}/expression`, id)];
  }
  const numeric = isNumeric(input.type);
  // Empty text means the built-in numbers.
  if (held.value === "" && !numeric) return [];
  if (blank(held.value)) {
    const message = `${what} has no value: write one from ${range}, or leave it out for the default`;
    return [issue("loosened-floor", message, at, id)];
  }
  const named = (n: number, name: string) => {
    const head = limitedText({ of: `step ${id}`, field: name });
    // It is read before it is compared, also one so low that it would mean the default.
    if (n < INT32_MIN || n > INT32_MAX) {
      const message = `${head} must be a number the cell can read, from ${INT32_MIN} to ${INT32_MAX}`;
      return [issue("bad-params", message, there, id)];
    }
    const found = checkBound(floor, n, there, {
      of: `step ${id}`,
      field: name,
      ...(floor.note ? { note: floor.note } : {}),
    });
    return found ? [{ ...found, nodeId: id }] : [];
  };
  if (numeric) {
    const written =
      writtenNumber(obj(value.expression) ?? {}, "value") ??
      (typeof held.value === "string" ? held.value : "");
    return PLAIN.test(written)
      ? named(Number(written), field)
      : [issue("bad-params", `${what} must be a whole number, written plainly`, there, id)];
  }
  // Text: a JSON object of numbers, each held to the bound.
  const text = typeof held.value === "string" ? held.value : "";
  const { value: read, issues: wrong } = parseJson(text);
  const each = wrong.length ? undefined : obj(read);
  if (each) trackSource(text, each);
  const names = Object.keys(each ?? {});
  if (!each || !names.every((k) => PLAIN.test(writtenNumber(each, k) ?? ""))) {
    const message = `${what} must be a JSON object of whole numbers, written plainly`;
    return [issue("bad-params", message, there, id)];
  }
  return names.flatMap((k) => named(each[k] as number, `${field} for ${k}`));
}

/** The names of number types Elsa knows for a variable. It has none for a byte. */
const NUMBERS = new Set(["Int16", "Int32", "Int64", "Long", "Single", "Double", "Decimal"]);

/** Whether Elsa gives a variable's value to an input as it is. Anything can become text. */
export function fits({ v }: Declaration, type: string): boolean {
  const want = shortType(type);
  const is = `${shortType(str(v.typeName) ?? "")}${v.isArray === true ? "[]" : ""}`;
  if (want === "String" || want === "Object" || is === "Object") return true;
  if (isNumeric(want)) return NUMBERS.has(is);
  if (want === "Boolean") return is === want;
  // A list may also be written as a text, and so may a word of a fixed set, or as its number.
  if (want.endsWith("[]")) return is.endsWith("[]") || is === "String";
  return is === "String" || NUMBERS.has(is);
}

/**
 * An input that takes a variable: one the flow declares, of a type that fits, whose first value is
 * what the input takes.
 */
function checkVariable(
  declared: ReadonlyMap<string, readonly Declaration[]>,
  input: BrainInput,
  variable: string | undefined,
  at: string,
  id: string,
): Issue[] {
  const what = `${titled(input)} of step ${id}`;
  const there = `${at}/expression/value`;
  if (variable === undefined) {
    const message = `${what} takes a variable and does not say which`;
    return [issue("unknown-param", message, `${at}/expression`, id)];
  }
  const all = declared.get(variable);
  if (!all) {
    const message = `step ${id} uses variable ${variable}, which the flow does not declare`;
    return [issue("unknown-param", message, `${there}/id`, id)];
  }
  const other = all.find((d) => !fits(d, input.type));
  if (other) {
    const is = `${other.v.typeName}${other.v.isArray === true ? " (a list)" : ""}`;
    const message = `${what} is ${input.type}, and variable ${variable} is ${is}`;
    return [issue("bad-params", message, there, id)];
  }
  return all.flatMap(({ v, pointer }) => {
    const need = blank(v.value) ? undefined : wrongType(input.type, v.value);
    if (!need) return [];
    const message = `${what}, from the first value of variable ${variable}, must be ${need}`;
    return [issue("bad-params", message, `${pointer}/value`, id)];
  });
}

/** One step's inputs and outputs against its catalog entry. */
function checkValues(
  w: World,
  step: { a: Step; index: number },
  entry: BrainActivityEntry,
  bad: ReadonlySet<string>,
  declared: ReadonlyMap<string, readonly Declaration[]>,
): Issue[] {
  const { a, index } = step;
  const id = str(a.id) ?? `#${index + 1}`;
  const issues: Issue[] = [];
  const floors = w.ctx.catalog.actions.find((x) => x.id === entry.type)?.floors ?? [];
  for (const [name, v] of Object.entries(a)) {
    const at = joinPointer("/root/activities", index, name);
    const value = obj(v);
    if (OWN_FIELDS.has(name) || !value || bad.has(at)) continue;
    const input = entry.inputs.find((i) => i.name === name);
    const output = entry.outputs.find((o) => o.name === name);
    const isInput = "expression" in value;
    const known = isInput ? input : output;
    if (!known) {
      const other = input ? "an input" : output ? "an output" : undefined;
      issues.push(
        issue(
          "bad-params",
          other
            ? `${titled(input ?? output ?? { name })} of step ${id} is ${other}, so it ${input ? "takes an expression" : "goes to a variable"}`
            : `step ${id} has no input or output ${fieldTitle(name)}`,
          at,
          id,
        ),
      );
      continue;
    }
    if (shortType(str(value.typeName) ?? "") !== shortType(known.type)) {
      issues.push(
        issue(
          "bad-params",
          `${titled(known)} of step ${id} is ${typeWords(known.type)}, not ${typeWords(str(value.typeName) ?? "")}`,
          `${at}/typeName`,
          id,
        ),
      );
      continue;
    }
    if (!isInput) {
      const to = str(obj(value.memoryReference)?.id);
      if (to !== undefined && !declared.has(to)) {
        const message = `step ${id} uses variable ${to}, which the flow does not declare`;
        issues.push(issue("unknown-param", message, `${at}/memoryReference/id`, id));
      }
      continue;
    }
    if (!input) continue;
    const floor = floors.find((f) => f.param === name);
    if (floor) {
      issues.push(...checkBounded(input, floor, value, at, id));
      continue;
    }
    const held = heldBy(value);
    if (held.kind === "variable") {
      issues.push(...checkVariable(declared, input, held.id, at, id));
      continue;
    }
    const need =
      held.kind === "literal" && !blank(held.value) ? wrongType(input.type, held.value) : undefined;
    if (need) {
      const message = `${titled(input)} of step ${id} must be ${need}`;
      issues.push(issue("bad-params", message, `${at}/expression/value`, id));
    }
  }
  return issues;
}

/**
 * Each sub-flow is pinned, to a range one known version is in. `reported` has the places the
 * schema found something wrong with.
 */
function checkSubflows(w: World, reported: ReadonlySet<string | undefined>): Issue[] {
  const issues: Issue[] = [];
  const requires = obj(obj(w.doc)?.requires);
  const pins = obj(requires?.flows) ?? {};
  const named = new Set<string>();
  for (const [id, { a, index }] of w.steps) {
    const callee = calleeOf(a, w.info);
    if (!callee) continue;
    const at = joinPointer("/root/activities", index);
    if (callee.variable) {
      issues.push(
        issue(
          "unknown-flow",
          `step ${id} takes the flow it starts from a variable, so which version it is cannot be checked`,
          joinPointer(at, CALLEE),
          id,
          "warning",
        ),
      );
    } else if (callee.id === undefined) {
      issues.push(issue("unknown-flow", `step ${id} does not say which flow it starts`, at, id));
    } else {
      named.add(callee.id);
      if (requires && !Object.hasOwn(pins, callee.id)) {
        issues.push(
          issue(
            "unsatisfied-range",
            `step ${id} starts ${callee.id}, and its sub-flows do not say which versions of it fit`,
            joinPointer(at, CALLEE),
            id,
          ),
        );
      }
    }
  }
  const known = w.ctx.knownFlows;
  for (const [flow, range] of Object.entries(pins)) {
    const at = joinPointer("/requires/flows", flow);
    if (typeof range !== "string" || !parseBrainRange(range)) {
      if (reported.has(at)) continue;
      const message = `Brain cannot read the range ${range}: it takes at most nine digits in each number`;
      issues.push(issue("schema", message, at));
      continue;
    }
    if (!known) continue;
    const versions = known.get(flow);
    if (!versions) {
      // The shared checks report it on the step that starts it.
      if (!named.has(flow)) issues.push(issue("unknown-flow", `${flow} is not a known flow`, at));
    } else if (!versions.some((v) => brainSatisfies(v, range))) {
      issues.push(
        issue(
          "unsatisfied-range",
          `no version of ${flow} is in ${range} (its versions are ${versions.join(", ")})`,
          at,
        ),
      );
    }
  }
  return issues;
}

/** Outcomes the flow declares and no step that ends it names. */
function checkOutcomes(w: World): Issue[] {
  const ends = new Set([DONE]);
  for (const { a } of w.steps.values()) {
    if (a.type !== COMPLETE || a.outcomes === undefined || a.outcomes === null) continue;
    const names = namesIn(a.outcomes);
    if (names === null) return []; // only known in a run
    for (const n of names) ends.add(n);
  }
  return list(obj(w.doc)?.outcomes).flatMap((o, i) =>
    typeof o === "string" && !ends.has(o)
      ? [
          issue(
            "missing-outcome",
            `the flow declares outcome ${o}, but no step ends it with that`,
            `/outcomes/${i}`,
            undefined,
            "warning",
          ),
        ]
      : [],
  );
}

/** Everything the shared checks do not know about a Brain flow. Takes a document of any shape. */
export function checkFlow(doc: unknown, ctx: ValidationContext): Issue[] {
  const info = brainInfo(ctx.catalog);
  const graph = toGraph(doc, ctx.catalog);
  const steps: World["steps"] = new Map();
  for (const s of activitiesOf(doc)) {
    const id = str(s.a.id);
    if (id !== undefined && !steps.has(id)) steps.set(id, s);
  }
  const next = successors(graph.edges);
  const live = graph.entry === null ? new Set<string>() : reach(next, graph.entry);
  const w: World = { doc, ctx, graph, info, steps, live, next };
  const { issues, bad } = checkShape(doc, info.contract.schema);
  const variables = declarationsOf(doc);
  return [
    ...issues,
    ...checkIdentity(doc, ctx.file),
    ...checkLoads(doc),
    ...checkOptions(doc),
    ...checkNames(doc),
    ...checkIds(doc),
    ...checkStrays(w),
    ...checkConnections(w),
    ...checkLoops(w),
    ...checkBranches(w),
    ...activitiesOf(doc).flatMap((s) => {
      const entry = info.activities.get(str(s.a.type) ?? "");
      return entry ? checkValues(w, s, entry, bad, variables) : [];
    }),
    ...checkSubflows(w, new Set(issues.map((i) => i.pointer))),
    ...checkOutcomes(w),
  ];
}
