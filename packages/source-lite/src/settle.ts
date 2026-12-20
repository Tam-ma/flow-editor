/**
 * Giving a pack and its playbooks the versions they have to have: the least their changes need
 * since the pack's other versions, and none that another content has. For a new version of old
 * content, and for a call that takes a new range, also what the version rules ask of a new
 * version and old content may lack: a range on each spawn, `requires`, and a changelog note.
 */
import {
  type ActionCatalog,
  type AmongVersions,
  adoptSource,
  type Bump,
  cloneTracked,
  neededVersion,
  type SourceVersions,
  type Stamped,
  type VersionFile,
  versionFor,
  widen,
} from "@flow-editor/core";
import { liteInfo } from "./contract.ts";
import { minimumRequires, olderGateway } from "./requires.ts";
import {
  bumpFrom,
  compareLiteVersions,
  formatLiteVersion,
  liteSatisfies,
  nextLiteVersion,
  parseLiteVersion,
} from "./semver.ts";
import { type LitePack, list, obj, parseRequires, stagesOf, str, workflowsOf } from "./types.ts";
import { checkPackSet, workflowBump, workflowContent, workflowsById } from "./versions.ts";

type Json = Record<string, unknown>;

const RANK: Record<Bump, number> = { none: 0, patch: 1, minor: 2, major: 3 };

export interface SettleOptions extends AmongVersions<LitePack> {
  /** A new version: each playbook that changed gets one. Otherwise one that is enough stays. */
  fresh: boolean;
  /** Puts in what a new version needs, with this note where a playbook changed. */
  note?: string;
}

/** A playbook as another version of the pack has it. */
interface Known {
  w: Json;
  version: string;
  pack: string;
  published: boolean;
  saved: boolean;
  /** Its pack comes before the one that is settled: that one is measured from it. */
  base: boolean;
}

/** What a playbook's version is, and why. */
interface Decision {
  version: string;
  /** The version before it; undefined for a playbook that is new. */
  last?: Known;
  /** It is the last one, as that was. */
  same: boolean;
  need: Bump;
  reasons: string[];
  clash?: string;
}

const order = (a: string, b: string): number => {
  const [x, y] = [parseLiteVersion(a), parseLiteVersion(b)];
  return x && y ? compareLiteVersions(x, y) : x ? 1 : y ? -1 : 0;
};

const newest = (all: readonly Known[]): Known | undefined =>
  all.reduce<Known | undefined>(
    (m, x) => (m && (order(x.version, m.version) || order(x.pack, m.pack)) < 0 ? m : x),
    undefined,
  );

/** Whether going from `was` to `now` is at least the bump `need`. */
function enough(was: string, now: string, need: Bump): boolean {
  const [a, b] = [parseLiteVersion(was), parseLiteVersion(now)];
  const got = a && b ? bumpFrom(a, b) : null;
  return got !== null && RANK[got] >= RANK[need];
}

function decide(
  w: Json,
  now: string,
  known: readonly Known[],
  fresh: boolean,
  catalog: ActionCatalog,
): Decision {
  const id = str(w.workflow_id) ?? "";
  const content = workflowContent(w);
  const bases = known.filter((k) => k.base);
  const used = known.map((k) => k.version);
  /** Another pack has this version with other content. */
  const clash = known.find((k) => k.version === now && workflowContent(k.w) !== content);
  const says = clash && `${id} ${now} has other content in ${clash.pack}`;
  const last = newest(bases);
  if (!last) {
    const free = !clash && parseLiteVersion(now) !== null;
    const from = newest(known)?.version ?? now;
    const version = free ? now : (nextLiteVersion(from, "patch", used) ?? now);
    return {
      version,
      same: false,
      need: "minor",
      reasons: ["added"],
      ...(says ? { clash: says } : {}),
    };
  }
  const { bump: need, reasons } = workflowBump(last.w, w, catalog);
  if (need === "none") return { version: last.version, last, same: true, need, reasons };
  // As far as it has to be from each it may come after: a draft in between may never be kept.
  const from = new Set(
    [last, newest(bases.filter((k) => k.saved)), newest(bases.filter((k) => k.published))].filter(
      (k) => k !== undefined,
    ),
  );
  const steps = [...from].map((k) => ({
    version: k.version,
    need: k === last ? need : workflowBump(k.w, w, catalog).bump,
  }));
  const decided = { last, same: false, need, reasons };
  if (!fresh && !clash && steps.every((s) => enough(s.version, now, s.need))) {
    return { version: now, ...decided };
  }
  const version = steps
    .map((s) => nextLiteVersion(s.version, s.need, used))
    .reduce((m, v) => (m !== null && v !== null && order(v, m) > 0 ? v : m));
  if (version === null) throw new Error(`there is no version of ${id} after ${last.version}`);
  return { version, ...decided, ...(says ? { clash: says } : {}) };
}

/** A copy of a playbook with a field, which stands with the others about its version when new. */
function withField(w: Json, key: string, value: unknown): Json {
  const all = Object.entries(cloneTracked(w)).filter(([k]) => k !== key || k in w);
  const at = all.findIndex(([k]) => k === key);
  if (at >= 0) all[at] = [key, value];
  else {
    const entry = all.findIndex(([k]) => k === "entry" || k === "stages");
    all.splice(entry < 0 ? all.length : entry, 0, [key, value]);
  }
  const next = Object.fromEntries(all.filter(([, v]) => v !== undefined));
  adoptSource(next, w);
  return next;
}

/** The range a new call gets: it takes what is in the pack, and what is compatible with that. */
function rangeFor(version: string): string {
  const v = parseLiteVersion(version);
  return !v || v.pre ? widen(undefined, version) : `^${v.major}.${v.minor}`;
}

/** `requires` as a playbook has to have it; undefined when it has, or when nobody can say. */
function requiresFor(w: Json, catalog: ActionCatalog): Json | undefined {
  const declared = parseRequires(w.requires);
  const least = minimumRequires(w, catalog, declared?.engine);
  if (least.gateway === undefined) return undefined;
  const low = !declared || declared.engine < least.engine;
  const old = olderGateway(declared?.gateway ?? null, least.gateway);
  if (!low && !old) return undefined;
  const gateway = declared && !old ? formatLiteVersion(declared.gateway) : least.gateway;
  return {
    engine: `>=${Math.max(least.engine, declared?.engine ?? 0)}`,
    gateway: `>=${gateway}`,
  };
}

/**
 * `content` with the versions it has to have (see above). Null for a new version when the newest
 * one has that content, and otherwise when everything is as it has to be.
 */
export function settlePack(
  versions: SourceVersions<LitePack>,
  content: LitePack,
  options: SettleOptions,
): Stamped<LitePack> | null {
  const { files, catalog, fresh, note } = options;
  const fill = note !== undefined;
  if (fresh && !versionFor(versions, content, options)) return null;
  const now = str(content.version) ?? "";
  const target = fresh ? null : (neededVersion(versions, content, options)?.version ?? now);
  const before = (f: VersionFile<LitePack>) =>
    target === null || !parseLiteVersion(target) || order(f.version, target) < 0;

  const known = new Map<string, Known[]>();
  const shipped = new Set<string>();
  const told = files.some((f) => f.published !== null);
  for (const f of files) {
    if (f.doc === null) continue;
    for (const [id, w] of workflowsById(f.doc)) {
      const version = str(w.version) ?? "";
      if (!parseLiteVersion(version)) continue;
      const published = f.published === true;
      if (published) shipped.add(`${id}@${version}`);
      const one = { w, version, pack: f.version, published, saved: !f.unsaved, base: before(f) };
      const there = known.get(id);
      if (there) there.push(one);
      else known.set(id, [one]);
    }
  }

  const doc = cloneTracked(content);
  const flows = doc.workflows as unknown as Json[];
  const all = workflowsOf(doc).map(({ w, index }) => ({
    index,
    id: str(w.workflow_id) ?? "",
    was: str(w.version) ?? "",
  }));
  const placeOf = new Map<string, number>();
  for (const { id, index } of all) if (!placeOf.has(id)) placeOf.set(id, index);
  let decisions: Decision[] = [];
  const filled = new Set<string>();
  /** What was put into a playbook, by its index, for the note of one that nobody else changed. */
  const put = new Map<number, Set<string>>();
  const says = (index: number, what: string) =>
    put.set(index, (put.get(index) ?? new Set()).add(what));
  const written = [...flows];
  const declares = liteInfo(catalog).declaresEngine;

  // What is put into one playbook can give it a new version, and the ranges of those that start
  // it follow that. Each step only adds to what changed, so this comes to an end.
  for (let again = true; again; ) {
    again = false;
    decisions = all.map(({ index, id, was }) =>
      decide(flows[index] as Json, was, known.get(id) ?? [], fresh, catalog),
    );
    if (!fill) break;
    const versionOf = new Map(all.map(({ id }, i) => [id, decisions[i]?.version as string]));
    all.forEach(({ index, id }, i) => {
      let w = flows[index] as Json;
      for (const { s, index: stage } of stagesOf(w)) {
        list(s.spawn).forEach((raw, k) => {
          const sp = obj(raw);
          const child = versionOf.get(str(sp?.workflow_id) ?? "");
          if (!sp || child === undefined) return;
          const key = `${index}/${stage}/${k}`;
          const range = str(sp.version);
          let wanted = range;
          if (range === undefined || filled.has(key)) wanted = rangeFor(child);
          else if (fresh && !liteSatisfies(child, range)) wanted = widen(range, child);
          if (wanted === range) return;
          if (range === undefined) filled.add(key);
          w = cloneTracked(w);
          const at = (list(w.stages)[stage] as Json).spawn as Json[];
          (at[k] as Json).version = wanted;
          says(index, "Takes its playbooks as they are now");
          again = true;
        });
      }
      const { version, same } = decisions[i] as Decision;
      const isNew = told ? !shipped.has(`${id}@${version}`) : !same;
      const requires = declares && isNew ? requiresFor(w, catalog) : undefined;
      if (requires) {
        w = withField(w, "requires", requires);
        says(index, "Says which engine and gateway it needs");
        again = true;
      }
      flows[index] = w;
    });
  }

  const raised: string[] = [];
  all.forEach(({ index, id, was }, i) => {
    const { version, last, same } = decisions[i] as Decision;
    let w = flows[index] as Json;
    const old = last?.w.changelog;
    if (fill) {
      const own = str(w.changelog);
      if (same) {
        if (fresh) w = withField(w, "changelog", old);
      } else if (fresh || !own || own === old) {
        const alone =
          last && workflowContent(written[index] as Json) === workflowContent(last.w)
            ? [...(put.get(index) ?? [])].join(". ")
            : "";
        w = withField(w, "changelog", alone || note);
      }
    }
    if (w.version !== version) w = withField(w, "version", version);
    if (fresh ? !same : version !== was) raised.push(`${id} ${version}`);
    flows[index] = w;
  });

  const at = fresh ? versionFor(versions, doc, options) : neededVersion(versions, doc, options);
  if (fresh && !at) return null;
  if (at) {
    doc.version = at.version;
    raised.unshift(`${str(doc.pack_id) ?? "the pack"} ${at.version}`);
  }
  if (!fresh && !fill && !raised.length) return null;
  const clashes = decisions.flatMap((d) => d.clash ?? []);
  const why = all.flatMap(({ id, was }, i) => {
    const d = decisions[i] as Decision;
    return d.version === was ? [] : d.reasons.map((r) => `${id}: ${r}`);
  });
  const need = at ?? {
    bump: decisions.reduce<Bump>((m, d) => (RANK[d.need] > RANK[m] ? d.need : m), "none"),
    reasons: why,
  };
  return {
    doc,
    version: str(doc.version) ?? now,
    raised,
    bump: need.bump,
    reasons: [...clashes, ...need.reasons],
    ...(fill ? { problems: problemsOf(doc, files, catalog) } : {}),
  };
}

/** What the version rules say of `doc` among the pack's other versions. */
function problemsOf(
  doc: LitePack,
  files: readonly VersionFile<LitePack>[],
  catalog: ActionCatalog,
): string[] {
  const there = files.filter((f) => f.doc !== null);
  const of = (published: boolean) =>
    there.filter((f) => (f.published === true) === published).map((f) => f.doc as LitePack);
  const base = there.some((f) => f.published !== null) ? of(true) : undefined;
  return checkPackSet([doc, ...of(false)], base, catalog)
    .filter((f) => f.file === 0)
    .map((f) => (f.workflow === undefined ? f.message : `${f.workflow}: ${f.message}`));
}
