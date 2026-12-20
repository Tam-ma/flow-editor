/** Who calls a flow, with which range, and who a new version leaves behind. */
import type { ActionCatalog, SourceId } from "../model.ts";
import {
  type FlowCall,
  newestFile,
  type SourceVersions,
  type Stamped,
  type VersionFile,
} from "./model.ts";

/** A flow of a checkout, of any source, with its versions. */
// biome-ignore lint/suspicious/noExplicitAny: flows of several sources, each with its own documents
export interface KnownFlow<Doc = any> {
  source: SourceId;
  /** Its folder of `flows.json`; null in a source's old folder. */
  folder: string | null;
  id: string;
  versions: SourceVersions<Doc>;
  /** Its versions, those that are only on origin/main and the open texts included. */
  files: readonly VersionFile<Doc>[];
}

export interface CallTarget {
  source: SourceId;
  folder: string | null;
  id: string;
  /** A flow of that file. */
  part?: string;
}

/** A call in the newest version of a flow, or in a text of it that is open and not saved. */
export interface Caller extends FlowCall {
  source: SourceId;
  folder: string | null;
  id: string;
  version: string;
  published: boolean | null;
  /** The text that is open, not the file. */
  unsaved?: boolean;
  /** The version is only on origin/main, not in the checkout. */
  away?: boolean;
  /** The version the call gets now: the highest in its range; null when there is none. */
  gets: string | null;
  satisfies(version: string, range: string): boolean;
}

/** The folder everyone may call into. */
const SHARED = "shared";
const TIER: Record<SourceId, string> = { desktop: "local", lite: "lite", brain: "brain" };
const tierOf = (f: { source: SourceId; folder: string | null }) => f.folder ?? TIER[f.source];

/** The flow an id means for a caller: one of its own tier, or else a shared one. */
function resolve(
  from: KnownFlow,
  id: string,
  at: ReadonlyMap<string, KnownFlow>,
): KnownFlow | undefined {
  return at.get(`${tierOf(from)}\0${id}`) ?? at.get(`${SHARED}\0${id}`);
}

const inRange = (c: Pick<Caller, "satisfies">, version: string, range: string) => {
  try {
    return c.satisfies(version, range);
  } catch {
    // a range it cannot read takes nothing
    return false;
  }
};

const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** What of a flow counts as a caller: its newest version, and the texts that are not saved. */
function callingFiles(f: KnownFlow): VersionFile[] {
  const open = f.files.filter((x) => x.unsaved);
  const saved = newestFile(
    f.versions,
    f.files.filter((x) => !x.unsaved),
  );
  const replaced = open.some((x) => x.version === saved?.version);
  return saved && !replaced ? [saved, ...open] : open;
}

/** The calls of a flow by every other one, and its own of itself (see {@link Caller}). */
export function callersOf(target: CallTarget, flows: readonly KnownFlow[]): Caller[] {
  const at = new Map(flows.map((f) => [`${tierOf(f)}\0${f.id}`, f]));
  const wanted = at.get(`${tierOf(target)}\0${target.id}`);
  const out: Caller[] = [];
  for (const { f, file } of flows.flatMap((f) => callingFiles(f).map((file) => ({ f, file })))) {
    if (file.doc === null) continue;
    for (const call of f.versions.calls(file.doc)) {
      const callee = call.within ? f : resolve(f, call.flow, at);
      if (!callee || callee !== wanted) continue;
      if ((call.within ? call.flow : undefined) !== target.part) continue;
      const caller: Caller = {
        ...call,
        source: f.source,
        folder: f.folder,
        id: f.id,
        version: file.version,
        published: file.published,
        ...(file.unsaved ? { unsaved: true } : {}),
        ...(file.away ? { away: true } : {}),
        gets: null,
        satisfies: f.versions.satisfies,
      };
      // A flow in the same file has the version it has there, and no other.
      const own = call.within ? f.versions.versionOf(file.doc, call.flow) : undefined;
      const there = call.within
        ? [own].filter((v) => v !== undefined)
        : callee.files.filter((x) => !x.unsaved).map((x) => x.version);
      const { range } = call;
      const fits = newestFile(
        callee.versions,
        there.map((version) => ({ version, published: null, doc: null })),
        (x) => range === undefined || inRange(caller, x.version, range),
      );
      caller.gets = fits?.version ?? null;
      out.push(caller);
    }
  }
  return out.sort(
    (a, b) =>
      text(a.source, b.source) ||
      text(a.id, b.id) ||
      text(a.version, b.version) ||
      text(a.part ?? "", b.part ?? "") ||
      text(a.step ?? "", b.step ?? ""),
  );
}

/** Whether a caller would not get `version`. One that pins no range takes any. */
export const leftBehind = (caller: Pick<Caller, "range" | "satisfies">, version: string) =>
  caller.range !== undefined && !inRange(caller, version, caller.range);

/**
 * A range like the one a caller has that starts at `version`: with the same operator and as many
 * numbers. One of another kind becomes `^` and the whole version. A pre-release is in no range but
 * its own, so it is pinned.
 */
export function widen(range: string | undefined, version: string): string {
  if (version.includes("-")) {
    return /^\d/.test(range?.trim() ?? "") ? version : `=${version}`;
  }
  const m = /^([\^~=]?)\d+((?:\.\d+)*)$/.exec(range?.trim() ?? "");
  if (!m) return `^${version}`;
  const [, operator = "", rest = ""] = m;
  if (operator !== "^" && operator !== "~") return `${operator}${version}`;
  return `${operator}${version.split(".").slice(0, rest.split(".").length).join(".")}`;
}

/**
 * `doc` with ranges that take `version` on some of its calls. Each is looked for where it was and,
 * when the file changed since, wherever it is now; throws when it is not there any more.
 */
export function withRanges<Doc>(
  versions: Pick<SourceVersions<Doc>, "calls" | "withRange">,
  doc: Doc,
  id: string,
  calls: readonly FlowCall[],
  version: string,
): Doc {
  return calls.reduce<Doc>((d, call) => {
    const same = (c: FlowCall) =>
      c.flow === call.flow && c.range === call.range && c.part === call.part;
    const at = (c: FlowCall) => (c.place ?? []).join("\0");
    const there = versions.calls(d).filter(same);
    const now =
      there.find((c) => c.step === call.step && at(c) === at(call)) ??
      there.find((c) => c.step === call.step);
    if (!now) {
      const from = call.part === undefined ? id : `${id}, ${call.part},`;
      const how = call.range === undefined ? "" : ` with ${call.range}`;
      throw new Error(`${from} does not call ${call.flow}${how} any more: look again`);
    }
    return versions.withRange(d, now, widen(call.range, version));
  }, doc);
}

/** A caller's newest version with ranges that take `version`, as the next version of that flow. */
export function updateRanges<Doc>(
  flow: KnownFlow<Doc>,
  calls: readonly FlowCall[],
  version: string,
  options: { catalog: ActionCatalog; note?: string; taken?: readonly string[] },
): Stamped<Doc> {
  const { versions, files } = flow;
  const newest = newestFile(versions, files, (f) => !f.unsaved);
  if (!newest?.doc) {
    throw new Error(`${flow.id} ${newest?.version ?? ""} cannot be read`.replace("  ", " "));
  }
  const doc = withRanges(versions, newest.doc, flow.id, calls, version);
  const stamped = versions.stamp(doc, {
    files,
    catalog: options.catalog,
    note: options.note ?? `Calls ${calls[0]?.flow ?? ""} ${version}`,
    ...(options.taken ? { taken: options.taken } : {}),
  });
  if (!stamped) throw new Error(`${flow.id} takes ${version} already`);
  return stamped;
}
