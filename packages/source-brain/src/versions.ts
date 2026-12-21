import {
  type BumpFinding,
  canonicalSource,
  type Issue,
  joinPointer,
  parseEngineRequirement,
  verdictOf,
} from "@flow-editor/core";
import {
  atLeast,
  type BrainBump,
  type BrainVersion,
  bumpBetween,
  compareBrainVersions,
  nextVersion,
  parseBrainRange,
  parseBrainVersion,
} from "./semver.ts";
import { FLOW_VERSION, flowTag, list, obj, POOLS, ROLLBACK_OF, str } from "./types.ts";

export interface BumpVerdict {
  bump: BrainBump;
  reasons: string[];
}

const CUSTOM = "customProperties";
const VERSION_AT = joinPointer(`/${CUSTOM}`, FLOW_VERSION);
const ROLLBACK_AT = joinPointer(`/${CUSTOM}`, ROLLBACK_OF);

/**
 * A flow without what only marks its version: two versions with the same content are equal here,
 * whatever the key order and spacing. Numbers are compared as written, as Tamma does: 0.70 is not
 * 0.7.
 */
export function contentOf(doc: unknown): string {
  const d = obj(doc);
  if (!d) return canonicalSource(doc, [], "written");
  const props = obj(d[CUSTOM]);
  const rest = canonicalSource(d, ["$schema", "version", ...(props ? [CUSTOM] : [])], "written");
  return props ? `${rest}${canonicalSource(props, [FLOW_VERSION, ROLLBACK_OF], "written")}` : rest;
}

type Named = Map<string, string>;

function fields(values: unknown): Named {
  return new Map(
    list(values).flatMap((x) => {
      const o = obj(x);
      const name = str(o?.name);
      const type = o?.type ?? o?.typeName;
      return name === undefined
        ? []
        : [[name, type === undefined ? "" : canonicalSource(type, [], "written")]];
    }),
  );
}

/** Every object under the root with an id and a type is a step, the flowchart itself included. */
function stepTypes(root: unknown): Named {
  const out: Named = new Map();
  const stack = [root];
  while (stack.length) {
    const v = stack.pop();
    if (v === null || typeof v !== "object") continue;
    const { id, type } = v as Record<string, unknown>;
    if (typeof id === "string" && typeof type === "string") out.set(id, type);
    stack.push(...Object.values(v).reverse());
  }
  return out;
}

function compare(
  what: string,
  before: Named,
  after: Named,
  need: Need,
  at: (key: string) => string,
): void {
  for (const [key, type] of before) {
    const now = after.get(key);
    if (now === undefined) need("major", `${what} '${key}' removed`, at(key));
    else if (now !== type) {
      const where = what === "step" ? `${at(key)}/type` : at(key);
      need("major", `${what} '${key}' changed from ${type} to ${now}`, where);
    }
  }
  for (const key of after.keys()) {
    if (!before.has(key)) need("minor", `${what} '${key}' added`, at(key));
  }
}

type Need = (bump: BumpFinding["bump"], why: string, at?: string) => void;

const engineOf = (doc: unknown) =>
  parseEngineRequirement(str(obj(obj(doc)?.requires)?.engine) ?? "", { parts: true }) ?? 0;
const poolsOf = (doc: unknown) =>
  list(obj(obj(doc)?.[CUSTOM])?.[POOLS])
    .map(String)
    .sort()
    .join(", ");
function pinsOf(doc: unknown): string {
  return Object.entries(obj(obj(obj(doc)?.requires)?.flows) ?? {})
    .map(([id, range]) => {
      const r = parseBrainRange(range);
      return `${id} ${r ? `${r.operator === "=" ? "" : r.operator}${r.floor.join(".")}` : range}`;
    })
    .sort()
    .join(", ");
}

/** The earlier version a flow says it goes back to. */
const rollbackOf = (doc: unknown) => str(obj(obj(doc)?.[CUSTOM])?.[ROLLBACK_OF]);

/**
 * Why a change needs the bump it needs, by Tamma's rules. Major: an input, output, outcome or step
 * was removed or is now something else. Minor: one was added, or the engine rose, or the pools or
 * sub-flow ranges differ. Patch: anything else. A rollback, which has the very content of the
 * version it names among `earlier` (the ones before the last), needs a patch.
 */
export function brainFindings(
  before: unknown,
  after: unknown,
  earlier: readonly unknown[] = [],
): BumpFinding[] {
  const target = rollbackOf(after);
  const same = (doc: unknown) =>
    flowTag(doc).version === target && contentOf(doc) === contentOf(after);
  if (target !== undefined && earlier.some(same)) {
    return [{ bump: "patch", reason: `rollback to ${target}` }];
  }
  const out: BumpFinding[] = [];
  const need: Need = (bump, reason, at) => {
    out.push({ bump, reason, ...(at === undefined ? {} : { at }) });
  };
  const [a, b] = [obj(before), obj(after)];
  compare("input", fields(a?.inputs), fields(b?.inputs), need, (k) => `flow/inputs/[${k}]`);
  compare("output", fields(a?.outputs), fields(b?.outputs), need, (k) => `flow/outputs/[${k}]`);
  const names = (v: unknown): Named => new Map(list(v).map((o) => [String(o), ""]));
  compare("outcome", names(a?.outcomes), names(b?.outcomes), need, () => "flow/outcomes");
  compare("step", stepTypes(a?.root), stepTypes(b?.root), need, (k) => `step:${k}`);
  const [was, now] = [engineOf(before), engineOf(after)];
  if (was !== now) {
    need(now > was ? "minor" : "patch", `engine ${was} is now ${now}`, "flow/requires/engine");
  }
  const [pools, others] = [poolsOf(before), poolsOf(after)];
  if (pools !== others) need("minor", `pools ${pools} are now ${others}`, `custom/${POOLS}`);
  const [pins, moved] = [pinsOf(before), pinsOf(after)];
  if (pins !== moved) {
    need("minor", `sub-flows ${pins || "none"} are now ${moved || "none"}`, "flow/requires/flows");
  }
  if (!out.length && contentOf(before) !== contentOf(after)) {
    need("patch", "values, connections, names or layout changed");
  }
  return out;
}

/** The bump a change needs, with the reasons of that size (see {@link brainFindings}). */
export function brainBump(
  before: unknown,
  after: unknown,
  earlier: readonly unknown[] = [],
): BumpVerdict {
  return verdictOf(brainFindings(before, after, earlier));
}

/** The version rules a file can break; `RULE_WORDS` has each in plain words. */
export const BRAIN_VERSION_RULES = [
  "bump-too-small",
  "needless-bump",
  "history-position",
  "duplicate",
  "mutated",
  "older-than-published",
  "removed",
  "not-a-rollback",
] as const;

export interface VersionFinding {
  /** The place of the file among those checked; left out when the file is not there. */
  file?: number;
  code: (typeof BRAIN_VERSION_RULES)[number];
  severity: "error" | "warning";
  message: string;
  pointer: string;
}

/** A flow file: what it holds, and its text. */
export interface FlowEntry {
  doc: unknown;
  text: string;
}

/** A file's text as it counts for a published version: LF line endings, no byte-order mark. */
export const publishedText = (text: string) => text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");

export interface FlowSetOptions {
  /** Other files of the same flows folder, which are not checked themselves. */
  others?: readonly FlowEntry[];
  /**
   * The published versions themselves: what the flows repository has on `origin/main`. They must
   * still be there unchanged, and are not held to the version rules again.
   * An empty list says that nothing is published; leaving it out, that it is not known.
   */
  published?: readonly FlowEntry[];
  /**
   * Whether the files are all there is. Then Elsa's version is the place in the history, and a
   * published version with no file is an error.
   */
  complete?: boolean;
}

interface Member extends FlowEntry {
  version: BrainVersion;
  name: string;
  elsa: number | undefined;
  file?: number;
  /** The revision has it. */
  published?: true;
  /** Only the revision has it: its file is not there. */
  gone?: true;
}

function member(e: FlowEntry, extra: Partial<Member> = {}): (Member & { id: string }) | null {
  const { id, version: name } = flowTag(e.doc);
  const version = parseBrainVersion(name);
  if (id === undefined || name === undefined || !version) return null;
  const elsa = obj(e.doc)?.version;
  return { ...e, id, name, version, elsa: typeof elsa === "number" ? elsa : undefined, ...extra };
}

/**
 * Elsa's number of a version: its place among the versions of the flow that are there, in order,
 * from 1. This is the one rule for it, for the history check and for each version the editor makes.
 */
export function placeIn(there: readonly BrainVersion[], version: BrainVersion): number {
  const before = there.filter((v) => compareBrainVersions(v, version) < 0);
  return new Set(before.map((v) => v.join("."))).size + 1;
}

const byVersion = (a: Member, b: Member) => compareBrainVersions(a.version, b.version);

/**
 * The version rules over a set of files: a published version never changes, each new version is
 * higher than the one before it by as much as the change needs, and Elsa's own number follows the
 * history. Files whose id or version cannot be read are left to the other checks.
 */
export function checkFlowSet(
  head: readonly FlowEntry[],
  options: FlowSetOptions = {},
): VersionFinding[] {
  const { others = [], published, complete = false } = options;
  const findings: VersionFinding[] = [];
  const flows = new Map<string, Map<string, Member>>();
  const flowOf = (id: string) => {
    const found = flows.get(id) ?? new Map<string, Member>();
    flows.set(id, found);
    return found;
  };
  const report = (
    file: number | undefined,
    code: VersionFinding["code"],
    message: string,
    pointer = VERSION_AT,
    severity: VersionFinding["severity"] = "error",
  ) => findings.push({ ...(file !== undefined ? { file } : {}), code, severity, message, pointer });

  for (const e of others) {
    const m = member(e);
    if (m) flowOf(m.id).set(m.name, m);
  }
  const mine = head.flatMap((e, file) => {
    const m = member(e, { file });
    if (!m) return [];
    if (flowOf(m.id).has(m.name)) {
      report(file, "duplicate", `${m.id} ${m.name} is in another file too`);
      return [];
    }
    flowOf(m.id).set(m.name, m);
    return [m];
  });

  /** The newest published version of each flow. */
  const newest = new Map<string, BrainVersion>();
  for (const e of published ?? []) {
    const p = member(e, { published: true, gone: true });
    if (!p) continue;
    const top = newest.get(p.id);
    if (!top || compareBrainVersions(p.version, top) > 0) newest.set(p.id, p.version);
    const here = flowOf(p.id).get(p.name);
    if (!here) {
      if (complete) {
        report(undefined, "removed", `${p.id}@${p.name} is published, and its file is gone`, "");
      }
      flowOf(p.id).set(p.name, p);
      continue;
    }
    if (here.file !== undefined && publishedText(here.text) !== publishedText(p.text)) {
      report(
        here.file,
        "mutated",
        `${p.id} ${p.name} is published and must not change: undo the change, or make it a new version`,
      );
    }
    here.published = true;
  }
  for (const m of mine) {
    const top = newest.get(m.id);
    if (!m.published && top && compareBrainVersions(m.version, top) <= 0) {
      report(
        m.file,
        "older-than-published",
        `version ${m.name} is not newer than the published ${top.join(".")}`,
      );
    }
  }

  for (const members of flows.values()) {
    const history = [...members.values()].sort(byVersion);
    const there = history.map((m) => m.version);
    history.forEach((m, i) => {
      if (m.file === undefined || m.published) return;
      const before = history[i - 1];
      checkStep(m, before, history.slice(0, Math.max(0, i - 1)), report);
      if (m.elsa === undefined) return;
      const why = "Elsa's version is the file's place in the flow's history";
      const place = placeIn(there, m.version);
      if (complete && m.elsa !== place) {
        report(
          m.file,
          "history-position",
          `version must be ${place}, not ${m.elsa}: ${why}`,
          "/version",
        );
      } else if (!complete && before?.elsa !== undefined && m.elsa <= before.elsa) {
        report(
          m.file,
          "history-position",
          `version must be above ${before.elsa}, which ${before.name} has: ${why}`,
          "/version",
        );
      }
    });
  }
  return findings.sort((a, b) => (a.file ?? Infinity) - (b.file ?? Infinity) || 0);
}

/** One version against the one before it. */
function checkStep(
  m: Member,
  before: Member | undefined,
  earlier: readonly Member[],
  report: (
    file: number | undefined,
    code: VersionFinding["code"],
    message: string,
    pointer?: string,
    severity?: VersionFinding["severity"],
  ) => void,
): void {
  const target = rollbackOf(m.doc);
  const verdict =
    before &&
    brainBump(
      before.doc,
      m.doc,
      earlier.map((x) => x.doc),
    );
  if (target !== undefined && verdict?.reasons[0] !== `rollback to ${target}`) {
    const there = earlier.some((x) => x.name === target);
    report(
      m.file,
      "not-a-rollback",
      there
        ? `${m.name} says it goes back to ${target}, but its content is not that version's, so the usual rules apply`
        : `${m.name} says it goes back to ${target}, which is not an earlier version here (the one just before does not count)`,
      ROLLBACK_AT,
      "warning",
    );
  }
  if (!before || !verdict) return;
  const step = `${before.name} -> ${m.name}`;
  if (verdict.bump === "none") {
    report(m.file, "needless-bump", `${step}: nothing changed, so there is nothing to publish`);
  } else if (!atLeast(bumpBetween(before.version, m.version), verdict.bump)) {
    report(
      m.file,
      "bump-too-small",
      `${step}: needs version ${nextVersion(before.version, verdict.bump)} or higher: ${verdict.reasons.join("; ")}`,
    );
  }
}

/** Version findings as the editor's issues, without their file. */
export function versionIssues(findings: readonly VersionFinding[]): Issue[] {
  return findings.map(({ code, severity, message, pointer }) => ({
    code: "version-bump",
    rule: code,
    severity,
    message,
    pointer,
  }));
}

/**
 * The flow being edited against the last published version, or the one before it (`from`) when
 * nothing says what is published. It may still have that version's number: the issue then says
 * which one the change needs.
 */
export function checkAgainst(
  doc: unknown,
  shipped: unknown,
  earlier: readonly unknown[] = [],
  from: "published" | "previous" = "published",
): Issue[] {
  const version = flowTag(doc).version;
  const was = flowTag(shipped).version;
  const [now, then] = [parseBrainVersion(version), parseBrainVersion(was)];
  if (!now || !then) return [];
  const { bump, reasons } = brainBump(shipped, doc, earlier);
  const order = compareBrainVersions(now, then);
  const at = (
    message: string,
    pointer = VERSION_AT,
    severity: Issue["severity"] = "error",
  ): Issue => ({
    code: "version-bump",
    severity,
    message,
    pointer,
  });
  if (order < 0) return [at(`version ${version} is not newer than the ${from} ${was}`)];
  const issues: Issue[] = [];
  if (bump === "none") {
    if (order > 0) issues.push(at(`nothing changed since the ${from} ${was}`));
  } else if (!atLeast(bumpBetween(then, now), bump)) {
    const target = rollbackOf(doc);
    const message = `this change needs version ${nextVersion(then, bump)} or higher (now ${version}, ${from} ${was}): ${reasons.join("; ")}`;
    // Only the version it goes back to can tell whether a patch is enough.
    issues.push(
      target !== undefined && order > 0
        ? at(
            `${message}. A change of the last number is enough if its content is that of ${target}`,
            VERSION_AT,
            "warning",
          )
        : at(message),
    );
  }
  const [mine, theirs] = [obj(doc)?.version, obj(shipped)?.version];
  if (order > 0 && typeof mine === "number" && typeof theirs === "number" && mine <= theirs) {
    issues.push(
      at(`Elsa's version must be above ${theirs}, which the ${from} ${was} has`, "/version"),
    );
  }
  return issues;
}
