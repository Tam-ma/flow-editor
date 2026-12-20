import {
  canonicalSource,
  type Issue,
  joinPointer,
  parseEngineRequirement,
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
import { FLOW_VERSION, flowTag, list, obj, ROLLBACK_OF, str } from "./types.ts";

export interface BumpVerdict {
  bump: BrainBump;
  reasons: string[];
}

const CUSTOM = "customProperties";
const VERSION_AT = joinPointer(`/${CUSTOM}`, FLOW_VERSION);
const ROLLBACK_AT = joinPointer(`/${CUSTOM}`, ROLLBACK_OF);

/**
 * A flow without what only marks its version: two versions with the same content are equal here,
 * whatever the key order and spacing.
 */
export function contentOf(doc: unknown): string {
  const d = obj(doc);
  if (!d) return canonicalSource(doc);
  const props = obj(d[CUSTOM]);
  const rest = canonicalSource(d, ["$schema", "version", ...(props ? [CUSTOM] : [])]);
  return props ? `${rest}${canonicalSource(props, [FLOW_VERSION, ROLLBACK_OF])}` : rest;
}

type Named = Map<string, string>;

function fields(values: unknown): Named {
  return new Map(
    list(values).flatMap((x) => {
      const o = obj(x);
      const name = str(o?.name);
      const type = o?.type ?? o?.typeName;
      return name === undefined ? [] : [[name, type === undefined ? "" : canonicalSource(type)]];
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

function compare(what: string, before: Named, after: Named, need: Need): void {
  for (const [key, type] of before) {
    const now = after.get(key);
    if (now === undefined) need("major", `${what} '${key}' removed`);
    else if (now !== type) need("major", `${what} '${key}' changed from ${type} to ${now}`);
  }
  for (const key of after.keys()) if (!before.has(key)) need("minor", `${what} '${key}' added`);
}

type Need = (bump: BrainBump, why: string) => void;

const engineOf = (doc: unknown) =>
  parseEngineRequirement(str(obj(obj(doc)?.requires)?.engine) ?? "") ?? 0;
const poolsOf = (doc: unknown) =>
  list(obj(obj(doc)?.[CUSTOM])?.["tamma:pools"])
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
 * The bump a change needs, by Tamma's rules. Major: an input, output, outcome or step was removed
 * or is now something else. Minor: one was added, or the engine rose, or the pools or sub-flow
 * ranges differ. Patch: anything else. A rollback, which has the very content of the version it
 * names among `earlier` (the ones before the last), needs a patch.
 */
export function brainBump(
  before: unknown,
  after: unknown,
  earlier: readonly unknown[] = [],
): BumpVerdict {
  const target = rollbackOf(after);
  const same = (doc: unknown) =>
    flowTag(doc).version === target && contentOf(doc) === contentOf(after);
  if (target !== undefined && earlier.some(same)) {
    return { bump: "patch", reasons: [`rollback to ${target}`] };
  }
  let bump: BrainBump = "none";
  const why: Record<BrainBump, string[]> = { none: [], patch: [], minor: [], major: [] };
  const need: Need = (b, reason) => {
    why[b].push(reason);
    if (!atLeast(bump, b)) bump = b;
  };
  const [a, b] = [obj(before), obj(after)];
  compare("input", fields(a?.inputs), fields(b?.inputs), need);
  compare("output", fields(a?.outputs), fields(b?.outputs), need);
  const names = (v: unknown): Named => new Map(list(v).map((o) => [String(o), ""]));
  compare("outcome", names(a?.outcomes), names(b?.outcomes), need);
  compare("step", stepTypes(a?.root), stepTypes(b?.root), need);
  const [was, now] = [engineOf(before), engineOf(after)];
  if (was !== now) need(now > was ? "minor" : "patch", `engine ${was} is now ${now}`);
  const [pools, others] = [poolsOf(before), poolsOf(after)];
  if (pools !== others) need("minor", `pools ${pools} are now ${others}`);
  const [pins, moved] = [pinsOf(before), pinsOf(after)];
  if (pins !== moved) need("minor", `sub-flows ${pins || "none"} are now ${moved || "none"}`);
  if (atLeast("none", bump) && contentOf(before) !== contentOf(after)) {
    need("patch", "values, connections, names or layout changed");
  }
  return { bump, reasons: why[bump] };
}

export interface VersionFinding {
  /** The place of the file among those checked; left out when the file is not there. */
  file?: number;
  code:
    | "bump-too-small"
    | "needless-bump"
    | "history-position"
    | "duplicate"
    | "mutated"
    | "older-than-published"
    | "not-locked"
    | "removed"
    | "not-a-rollback";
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

/** The hash Tamma's lock holds, given SHA-256 of a text as lower-case hex. */
export const publishedHash = (sha256: (text: string) => string) => (text: string) =>
  sha256(publishedText(text));

export interface FlowSetOptions {
  /** Other files of the same flows folder, which are not checked themselves. */
  others?: readonly FlowEntry[];
  /**
   * The published versions themselves: what the flows repository has on `origin/main`. They must
   * still be there unchanged, and are not held to the version rules again. An empty list says that
   * nothing is published; leaving it out, that it is not known.
   */
  published?: readonly FlowEntry[];
  /**
   * Another way to know what is published: Tamma's lock file, `<id>@<version>` to a hash of the
   * text, with {@link publishedHash} to make one.
   */
  lock?: { entries: Readonly<Record<string, string>>; hash: (text: string) => string };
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
  published?: true;
}

function member(e: FlowEntry, extra: Partial<Member> = {}): (Member & { id: string }) | null {
  const { id, version: name } = flowTag(e.doc);
  const version = parseBrainVersion(name);
  if (id === undefined || name === undefined || !version) return null;
  const elsa = obj(e.doc)?.version;
  return { ...e, id, name, version, elsa: typeof elsa === "number" ? elsa : undefined, ...extra };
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
  const { others = [], published, lock, complete = false } = options;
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

  /** The published versions of each flow, newest last. */
  const newest = new Map<string, BrainVersion>();
  const publish = (id: string, version: BrainVersion) => {
    const top = newest.get(id);
    if (!top || compareBrainVersions(version, top) > 0) newest.set(id, version);
  };
  const changed = (m: { file?: number; name: string }, id: string) =>
    report(
      m.file,
      "mutated",
      `${id} ${m.name} is published and must not change: undo the change, or make it a new version`,
    );
  const known = new Set<string>();
  for (const e of published ?? []) {
    const p = member(e, { published: true });
    if (!p) continue;
    known.add(`${p.id}@${p.name}`);
    publish(p.id, p.version);
    const here = flowOf(p.id).get(p.name);
    if (!here) {
      if (complete) {
        report(undefined, "removed", `${p.id}@${p.name} is published, and its file is gone`, "");
      }
      flowOf(p.id).set(p.name, p);
    } else if (publishedText(here.text) === publishedText(p.text)) here.published = true;
    else if (here.file !== undefined) {
      changed(here, p.id);
      here.published = true; // reported once, and not for its bump as well
    }
  }
  if (lock) {
    for (const [key, hash] of Object.entries(lock.entries)) {
      const at = key.lastIndexOf("@");
      const [id, name] = [key.slice(0, at), key.slice(at + 1)];
      const version = parseBrainVersion(name);
      if (version) publish(id, version);
      const here = flows.get(id)?.get(name);
      if (!here || here.file === undefined) {
        if (!here && complete) {
          report(undefined, "removed", `${key} is published, and its file is gone`, "");
        }
      } else if (!known.has(key) && lock.hash(here.text) !== hash) changed(here, id);
      known.add(key);
    }
    for (const m of mine) {
      if (!known.has(`${m.id}@${m.name}`)) {
        report(
          m.file,
          "not-locked",
          `${m.id} ${m.name} is not in published.lock.json yet`,
          VERSION_AT,
          "warning",
        );
      }
    }
  }

  for (const m of mine) {
    const top = newest.get(m.id);
    if (known.has(`${m.id}@${m.name}`) || !top || compareBrainVersions(m.version, top) > 0)
      continue;
    report(
      m.file,
      "older-than-published",
      `version ${m.name} is not newer than the published ${top.join(".")}`,
    );
  }

  for (const members of flows.values()) {
    const history = [...members.values()].sort(byVersion);
    history.forEach((m, i) => {
      if (m.file === undefined || m.published) return;
      const before = history[i - 1];
      checkStep(m, before, history.slice(0, Math.max(0, i - 1)), report);
      if (m.elsa === undefined) return;
      const why = "Elsa's version is the file's place in the flow's history";
      if (complete && m.elsa !== i + 1) {
        report(
          m.file,
          "history-position",
          `version must be ${i + 1}, not ${m.elsa}: ${why}`,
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
      `${step}: needs a ${verdict.bump} bump, to ${nextVersion(before.version, verdict.bump)} or later: ${verdict.reasons.join("; ")}`,
    );
  }
}

/** Version findings as the editor's issues, without their file. */
export function versionIssues(findings: readonly VersionFinding[]): Issue[] {
  return findings.map(({ severity, message, pointer }) => ({
    code: "version-bump",
    severity,
    message,
    pointer,
  }));
}

/**
 * The flow being edited against the last published version. It may still have that version's
 * number: the issue then says which one the change needs.
 */
export function checkAgainst(doc: unknown, shipped: unknown): Issue[] {
  const version = flowTag(doc).version;
  const was = flowTag(shipped).version;
  const [now, then] = [parseBrainVersion(version), parseBrainVersion(was)];
  if (!now || !then) return [];
  const { bump, reasons } = brainBump(shipped, doc);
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
  if (order < 0) return [at(`version ${version} is not newer than the published ${was}`)];
  const issues: Issue[] = [];
  if (bump === "none") {
    if (order > 0) issues.push(at(`nothing changed since the published ${was}`));
  } else if (!atLeast(bumpBetween(then, now), bump)) {
    const target = rollbackOf(doc);
    const message = `this change needs a ${bump} bump, to ${nextVersion(then, bump)} or later (now ${version}, published ${was}): ${reasons.join("; ")}`;
    // Only the version it goes back to can tell whether a patch is enough.
    issues.push(
      target !== undefined && order > 0
        ? at(
            `${message}. A patch is enough if its content is that of ${target}`,
            VERSION_AT,
            "warning",
          )
        : at(message),
    );
  }
  const [mine, theirs] = [obj(doc)?.version, obj(shipped)?.version];
  if (order > 0 && typeof mine === "number" && typeof theirs === "number" && mine <= theirs) {
    issues.push(
      at(`Elsa's version must be above ${theirs}, which the published ${was} has`, "/version"),
    );
  }
  return issues;
}
