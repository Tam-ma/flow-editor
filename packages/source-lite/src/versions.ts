/**
 * Lite's version rules, as `tamma-brain-flows versions` applies them (tamma-brain
 * `crates/tamma-brain-flows/src/versions.rs`): the bump each workflow's change needs, a pack's
 * bump at least the largest of its workflows', a changelog on each changed workflow, a range on
 * each spawn of a new version, and no version reused for other content. Findings carry
 * tamma-brain's codes and wording, so the two can be compared.
 */
import {
  type ActionCatalog,
  type Bump,
  type BumpFinding,
  canonicalSource,
  joinPointer,
  verdictOf,
} from "@flow-editor/core";
import { liteInfo } from "./contract.ts";
import { checkRequires } from "./requires.ts";
import {
  bumpFrom,
  compareLiteVersions,
  formatLiteVersion,
  type LiteVersion,
  parseLiteVersion,
} from "./semver.ts";
import { list, obj, stagesOf, str, targetOf, workflowsOf } from "./types.ts";

/** tamma-brain's codes for the version rules; `RULE_WORDS` has each in plain words. */
export const LITE_VERSION_RULES = [
  "bump-too-small",
  "changelog-missing",
  "duplicate",
  "mutated",
  "needless-bump",
  "not-semver",
  "older-than-published",
  "range-missing",
  "requires-missing",
  "requires-too-low",
  "requires-unverified",
  "workflow-version-reused",
] as const;

export type LiteVersionRule = (typeof LITE_VERSION_RULES)[number];

export interface VersionFinding {
  /** tamma-brain's code. */
  code: LiteVersionRule;
  /** `pack_id@version`. */
  pack: string;
  workflow?: string;
  message: string;
  /** Where in the new pack, when it is about one value. */
  pointer?: string;
}

export interface Required {
  bump: Bump;
  reasons: string[];
}

const RANK: Record<Bump, number> = { none: 0, patch: 1, minor: 2, major: 3 };

type Json = Record<string, unknown>;

const tag = (p: unknown) => `${str(obj(p)?.pack_id) ?? ""}@${str(obj(p)?.version) ?? ""}`;
const versionOf = (p: unknown) => parseLiteVersion(obj(p)?.version);

const indexes = new WeakMap<object, Map<string, Json>>();

/**
 * A pack's workflows by their ids, the first of each. Worked out once for each pack, so it is for
 * one that does not change any more: edits make new ones.
 */
export function workflowsById(p: unknown): ReadonlyMap<string, Json> {
  const pack = obj(p);
  if (!pack) return new Map();
  let index = indexes.get(pack);
  if (!index) {
    index = new Map();
    for (const { w } of workflowsOf(pack)) {
      const id = str(w.workflow_id) ?? "";
      if (!index.has(id)) index.set(id, w);
    }
    indexes.set(pack, index);
  }
  return index;
}

const workflowIn = (p: unknown, id: string): Json | undefined => workflowsById(p).get(id);
const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort();
const minus = (a: Iterable<string>, b: Iterable<string>) => {
  const bs = new Set(b);
  return sorted(a).filter((x) => !bs.has(x));
};

const contents = new WeakMap<object, string>();

/**
 * A workflow's content: all but what may differ between versions without being a change. Worked
 * out once for each workflow object: edits make new ones.
 */
export function workflowContent(w: Json | undefined): string {
  if (!w) return "null";
  const known = contents.get(w);
  if (known !== undefined) return known;
  const text = canonicalSource(w, ["version", "changelog"]);
  contents.set(w, text);
  return text;
}

export const packContent = (p: unknown): string =>
  [
    canonicalSource(p, ["version", "workflows"]),
    ...list(obj(p)?.workflows).map((w) => workflowContent(obj(w))),
  ].join("\n");

/** The tools a stage's role has when the stage names none. */
function toolsOf(s: Json, catalog: ActionCatalog): readonly string[] {
  const { defaultTools } = liteInfo(catalog);
  const role = str(s.role) ?? "";
  return Object.hasOwn(defaultTools, role) ? (defaultTools[role] ?? []) : [];
}

/** The calls a stage makes: as written, or as the compiler writes them when it names none. */
function calls(s: Json, catalog: ActionCatalog): Set<string> {
  const out = new Set<string>();
  let written = list(s.exact_calls)
    .map(obj)
    .filter((c): c is Json => c !== undefined);
  if (!Array.isArray(s.exact_calls)) {
    written = [];
    if (s.kind !== "fanout") {
      written.push({
        type: "provider_turn",
        allowed_tools: toolsOf(s, catalog),
      });
    }
    if (s.kind === "verify") {
      const r = obj(s.requires) ?? {};
      const checks = [
        ...(r.tests_pass === true ? ["tests"] : []),
        ...(r.lint_pass === true ? ["lint"] : []),
      ];
      written.push({ type: "verify_gate", required_checks: checks });
    }
  }
  for (const c of written) {
    switch (c.type) {
      case "provider_turn":
        out.add("provider_turn");
        for (const t of list(c.allowed_tools)) out.add(`tool:${String(t)}`);
        break;
      case "verify_gate":
        out.add("verify_gate");
        for (const t of list(c.required_checks)) out.add(`check:${String(t)}`);
        break;
      case "git_action":
        out.add(`git_action:${str(c.action_key) ?? ""}`);
        break;
      case "mcp_tool":
        out.add(`mcp_tool:${str(c.server) ?? ""}/${str(c.tool) ?? ""}`);
        break;
    }
  }
  return out;
}

/** What a succeeded receipt must show. */
function requirements(s: Json): Set<string> {
  const r = obj(s.requires) ?? {};
  const out = new Set(list(r.documents).map((d) => `document ${String(d)}`));
  if (r.tests_pass === true) out.add("tests_pass");
  if (r.lint_pass === true) out.add("lint_pass");
  return out;
}

/** Documents accepted in place of a required one. */
function accepted(s: Json): Set<string> {
  const out = new Set<string>();
  for (const [kind, aliases] of Object.entries(obj(obj(s.requires)?.document_aliases) ?? {})) {
    for (const a of list(aliases)) out.add(`${String(a)} in place of ${kind}`);
  }
  return out;
}

/** How a run can end, from the routes the engine takes (on_exhausted never ends one). */
function ends(w: Json): Set<string> {
  const out = new Set(["escalated"]);
  for (const { s } of stagesOf(w)) {
    const targets = [targetOf(s.on_pass), targetOf(s.on_fail), targetOf(s.on_revise)];
    if (s.kind === "fanout")
      targets.push(s.on_depth_limit == null ? "halt" : targetOf(s.on_depth_limit));
    if (s.kind === "deliver") {
      const denied = s.on_denied == null ? "complete" : targetOf(s.on_denied);
      if (denied === "complete") out.add("not_delivered");
      else targets.push(denied);
    }
    for (const t of targets) {
      if (t === "complete") out.add("succeeded");
      if (t === "halt") out.add("halted");
    }
  }
  return out;
}

function spawns(w: Json): Set<string> {
  const out = new Set<string>();
  for (const { s } of stagesOf(w))
    for (const sp of list(s.spawn)) out.add(str(obj(sp)?.workflow_id) ?? "");
  return out;
}

/** Why workflow `b` needs the bump it needs after `a` (the same workflow id). */
export function workflowFindings(a: Json, b: Json, catalog: ActionCatalog): BumpFinding[] {
  if (a === b || workflowContent(a) === workflowContent(b)) return [];
  const out: BumpFinding[] = [];
  const major = (reason: string, at?: string) =>
    out.push({ bump: "major", reason, ...(at === undefined ? {} : { at }) });
  const minor = (reason: string, at?: string) =>
    out.push({ bump: "minor", reason, ...(at === undefined ? {} : { at }) });
  const index = (w: Json) => {
    const m = new Map<string, Json>();
    for (const { s } of stagesOf(w)) {
      const id = str(s.stage_id);
      if (id !== undefined && !m.has(id)) m.set(id, s);
    }
    return m;
  };
  const ai = index(a);
  const bi = index(b);
  for (const id of sorted(ai.keys())) {
    const sa = ai.get(id) as Json;
    const sb = bi.get(id);
    const at = `step:${id}`;
    if (!sb) {
      major(`stage '${id}' removed`, at);
      continue;
    }
    if (sa.kind !== sb.kind) major(`stage '${id}' kind changed`, `${at}/kind`);
    if (sa.role !== sb.role) major(`stage '${id}' role changed`, `${at}/role`);
    for (const c of minus(calls(sb, catalog), calls(sa, catalog)))
      minor(`stage '${id}' adds ${c}`, `${at}/exact_calls`);
    const ra = requirements(sa);
    const rb = requirements(sb);
    const field = (r: string) => `${at}/requires/${r.startsWith("document ") ? "documents" : r}`;
    for (const r of minus(rb, ra)) major(`stage '${id}' now requires ${r}`, field(r));
    for (const r of minus(ra, rb)) minor(`stage '${id}' no longer requires ${r}`, field(r));
    const aa = accepted(sa);
    const ab = accepted(sb);
    const aliases = `${at}/requires/document_aliases`;
    for (const d of minus(aa, ab)) major(`stage '${id}' no longer accepts ${d}`, aliases);
    for (const d of minus(ab, aa)) minor(`stage '${id}' now accepts ${d}`, aliases);
  }
  for (const id of sorted(bi.keys())) if (!ai.has(id)) minor(`stage '${id}' added`, `step:${id}`);
  if (a.entry !== b.entry) major("entry stage changed", "flow/entry");
  const pa = typeof a.min_protocol === "number" ? a.min_protocol : 1;
  const pb = typeof b.min_protocol === "number" ? b.min_protocol : 1;
  if (pb > pa) {
    major(`min_protocol raised to ${pb} (older clients lose it)`, "flow/min_protocol");
  } else if (pb < pa) minor("min_protocol lowered", "flow/min_protocol");
  if (b.child_only === true && a.child_only !== true) {
    major("child_only set (no longer startable directly)", "flow/child_only");
  } else if (a.child_only === true && b.child_only !== true) {
    minor("child_only cleared", "flow/child_only");
  }
  const ea = ends(a);
  const eb = ends(b);
  for (const e of minus(ea, eb)) major(`a run can no longer end ${e}`);
  for (const e of minus(eb, ea)) minor(`a run can now end ${e}`);
  const sa = spawns(a);
  const sb = spawns(b);
  for (const c of minus(sa, sb)) major(`no longer spawns '${c}'`);
  for (const c of minus(sb, sa)) minor(`spawns '${c}'`);
  if (!out.length) out.push({ bump: "patch", reason: "behaviour or wording changed" });
  return out;
}

/**
 * The newest version of a workflow in the packs before one, which are oldest first; of two packs
 * with that version, the newer one's. A workflow that comes back is measured from it.
 */
export function lastWorkflow(
  earlier: readonly unknown[],
  id: string,
): { p: unknown; w: Json } | undefined {
  let last: { p: unknown; w: Json; v: LiteVersion | null } | undefined;
  for (const p of earlier) {
    const w = workflowIn(p, id);
    if (!w) continue;
    const v = parseLiteVersion(w.version);
    const by = !last ? 1 : v && last.v ? compareLiteVersions(v, last.v) : v ? 1 : last.v ? -1 : 0;
    if (by >= 0) last = { p, w, v };
  }
  return last;
}

/**
 * Why a pack, or the workflow `only` of it, needs the bump it needs after `before`. Every answer
 * to that is from here: the version rules', the history's, and a comparison's. Each workflow is
 * measured from the last version it had in `before` or the packs `earlier` than that, oldest first.
 */
export function packFindings(
  before: unknown,
  after: unknown,
  catalog: ActionCatalog,
  earlier: readonly unknown[] = [],
  only?: string,
): BumpFinding[] {
  const line = [...earlier, before];
  const of = (id: string): BumpFinding[] => {
    const [a, b] = [workflowIn(before, id), workflowIn(after, id)];
    const at = `part:${id}`;
    if (!b) return a ? [{ bump: "major", reason: `workflow '${id}' removed`, at }] : [];
    const last = lastWorkflow(line, id)?.w;
    return [
      ...(a ? [] : [{ bump: "minor" as const, reason: `workflow '${id}' added`, at }]),
      ...(last ? workflowFindings(last, b, catalog) : []),
    ];
  };
  if (only !== undefined) return of(only);
  const ids = new Set([...workflowsById(after).keys(), ...workflowsById(before).keys()]);
  const out = [...ids].flatMap((id) =>
    of(id).map((f) => (f.at === `part:${id}` ? f : { ...f, reason: `${id}: ${f.reason}` })),
  );
  if (!out.length && packContent(before) !== packContent(after)) {
    out.push({ bump: "patch", reason: "pack settings changed" });
  }
  return out;
}

/** The bump that takes workflow `a` to `b` (the same workflow id), with the reasons. */
export function workflowBump(a: Json, b: Json, catalog: ActionCatalog): Required {
  const found = workflowFindings(a, b, catalog);
  const of = (bump: Bump) => found.filter((f) => f.bump === bump).map((f) => f.reason);
  // A major bump names what is only added too, as tamma-brain does.
  if (of("major").length) return { bump: "major", reasons: [...of("major"), ...of("minor")] };
  return verdictOf(found);
}

/** The bump a pack needs from `before` to `after`, with the reasons of that size. */
export const packBump = (before: unknown, after: unknown, catalog: ActionCatalog): Required =>
  verdictOf(packFindings(before, after, catalog));

const changelogOf = (w: Json | undefined) => str(w?.changelog) ?? "";

/** A finding about one of the files given. */
export interface SetFinding extends VersionFinding {
  /** The index of the file in `head`. */
  file: number;
}

/**
 * The version rules for a set of pack files, as `tamma-brain-flows versions` applies them to its
 * repository. `head` is the files as they are now. `base` is every published pack, newer versions
 * included: a file whose version is there is published, and must be unchanged; any other is new.
 * Published packs that `head` leaves out still count as there, so one new file can be checked
 * alone; that a published file was removed is for tamma-brain-flows to say.
 *
 * Without `base` nothing says what was published. Then each file is held to the rules for new
 * versions only when an earlier version of its pack is there to compare it with, and a workflow's
 * `requires` is checked only where it has one.
 */
export function checkPackSet(
  head: readonly unknown[],
  base: readonly unknown[] | undefined,
  catalog: ActionCatalog,
): SetFinding[] {
  const out: SetFinding[] = [];
  const isPack = (p: unknown) => typeof obj(p)?.pack_id === "string";
  const published = new Map<string, unknown>();
  for (const p of base ?? []) if (isPack(p) && !published.has(tag(p))) published.set(tag(p), p);
  const files = head.map((p, file) => ({ p, file, t: tag(p) })).filter((x) => isPack(x.p));
  const on = (
    x: { file: number; t: string },
    code: LiteVersionRule,
    message: string,
    pointer: string,
  ) => out.push({ code, pack: x.t, message, pointer, file: x.file });

  // Published versions are immutable, and a version is one file.
  const seen = new Set<string>();
  for (const x of files) {
    const record = published.get(x.t);
    if (record !== undefined && canonicalSource(record) !== canonicalSource(x.p)) {
      on(
        x,
        "mutated",
        `${x.t} differs from the published one; publish a change as a new version`,
        "/version",
      );
    }
    if (seen.has(x.t)) on(x, "duplicate", `another file also has version ${x.t}`, "/version");
    seen.add(x.t);
  }

  // A workflow_id@version names one content everywhere. The published content comes first, then
  // the older pack's, so a finding is on the file that has to change.
  const named = new Map<string, { c: string; from: string }>();
  const name = (p: unknown, file?: number) => {
    for (const { w, index } of workflowsOf(p)) {
      const id = str(w.workflow_id) ?? "";
      const key = `${id}@${str(w.version) ?? ""}`;
      const c = workflowContent(w);
      const known = named.get(key);
      if (!known) named.set(key, { c, from: tag(p) });
      else if (known.c !== c && file !== undefined) {
        out.push({
          code: "workflow-version-reused",
          pack: tag(p),
          workflow: id,
          message: `${key} differs from the one in ${known.from}; a changed playbook needs a new version`,
          pointer: joinPointer("/workflows", index, "version"),
          file,
        });
      }
    }
  };
  for (const [t, p] of published) if (!seen.has(t)) name(p);
  const older = (a: unknown, b: unknown) => {
    const va = versionOf(a);
    const vb = versionOf(b);
    return va && vb ? compareLiteVersions(va, vb) : 0;
  };
  const isNew = (x: { t: string }) => !published.has(x.t);
  for (const x of [...files].sort(
    (a, b) => Number(isNew(a)) - Number(isNew(b)) || older(a.p, b.p) || a.file - b.file,
  )) {
    name(x.p, x.file);
  }

  // A workflow version that some published pack has is published, whatever pack it is in now.
  const known =
    base &&
    new Set(
      [...published.values()].flatMap((p) =>
        workflowsOf(p).map(({ w }) => `${str(w.workflow_id) ?? ""}@${str(w.version) ?? ""}`),
      ),
    );
  for (const x of files) {
    for (const f of checkRequires(x.p, known, catalog)) out.push({ ...f, file: x.file });
  }

  const all = [
    ...files.map((x) => x.p),
    ...[...published.values()].filter((p) => !seen.has(tag(p))),
  ];
  for (const x of files) {
    if (!isNew(x)) continue;
    for (const f of checkNew(x.p, all, base && [...published.values()], catalog)) {
      out.push({ ...f, file: x.file });
    }
  }
  return out;
}

/** {@link checkPackSet} for one pack against the published ones. */
export function checkVersions(
  head: unknown,
  history: readonly unknown[],
  catalog: ActionCatalog,
): VersionFinding[] {
  return checkPackSet([head], history, catalog).map(({ file: _, ...f }) => f);
}

/**
 * The rules for a new version `head` of a pack: newer than every published one, a range on each
 * spawn, a changelog on each changed workflow, and bumps as large as the changes since the
 * versions before it, which are any in `all` (published, or new in the same change).
 */
function checkNew(
  head: unknown,
  all: readonly unknown[],
  published: readonly unknown[] | undefined,
  catalog: ActionCatalog,
): VersionFinding[] {
  const out: VersionFinding[] = [];
  const t = tag(head);
  const finding = (code: LiteVersionRule, message: string, workflow?: string, pointer?: string) =>
    out.push({
      code,
      pack: t,
      ...(workflow !== undefined ? { workflow } : {}),
      message,
      ...(pointer !== undefined ? { pointer } : {}),
    });
  const W = (w: Json) =>
    joinPointer("/workflows", workflowsOf(head).find((x) => x.w === w)?.index ?? 0);
  const line = (packs: readonly unknown[]) =>
    packs
      .filter((p) => obj(p)?.pack_id === obj(head)?.pack_id)
      .map((p) => ({ p, v: versionOf(p) }))
      .filter((x): x is { p: unknown; v: LiteVersion } => x.v !== null);

  const nv = versionOf(head);
  if (!nv) {
    finding("not-semver", "pack version must be major.minor.patch", undefined, "/version");
    return out;
  }
  const earlier = line(all).filter((x) => compareLiteVersions(x.v, nv) < 0);
  if (!published && earlier.length === 0) return out;
  const newest = line(published ?? []).reduce<LiteVersion | null>(
    (m, x) => (m === null || compareLiteVersions(x.v, m) > 0 ? x.v : m),
    null,
  );
  if (newest && compareLiteVersions(nv, newest) <= 0) {
    finding(
      "older-than-published",
      `${formatLiteVersion(nv)} is not newer than the published ${formatLiteVersion(newest)}; a rollback is a new, higher version`,
      undefined,
      "/version",
    );
  }
  for (const { w } of workflowsOf(head)) {
    const id = str(w.workflow_id) ?? "";
    if (!parseLiteVersion(w.version)) {
      finding(
        "not-semver",
        "workflow version must be major.minor.patch",
        id,
        joinPointer(W(w), "version"),
      );
    }
    for (const { s, index } of stagesOf(w)) {
      list(s.spawn).forEach((sp, k) => {
        if (typeof obj(sp)?.version !== "string") {
          finding(
            "range-missing",
            `stage '${str(s.stage_id) ?? ""}' spawns '${str(obj(sp)?.workflow_id) ?? ""}' without a version range (such as "^1.0")`,
            id,
            joinPointer(W(w), "stages", index, "spawn", k),
          );
        }
      });
    }
  }
  const before = earlier.sort((a, b) => compareLiteVersions(a.v, b.v)).map((x) => x.p);
  const prev = before.at(-1);
  if (!prev) {
    for (const { w } of workflowsOf(head)) {
      if (!changelogOf(w)) {
        finding(
          "changelog-missing",
          "a new version needs a changelog note",
          str(w.workflow_id),
          joinPointer(W(w), "changelog"),
        );
      }
    }
    return out;
  }
  const need = verdictOf(packFindings(prev, head, catalog, before.slice(0, -1))).bump;
  const reasons: string[] = [];
  for (const { w } of workflowsOf(head)) {
    const id = str(w.workflow_id) ?? "";
    if (!workflowIn(prev, id)) reasons.push(`workflow '${id}' added`);
    const last = lastWorkflow(before, id);
    if (!last) {
      if (!changelogOf(w)) {
        finding(
          "changelog-missing",
          "a new workflow needs a changelog note",
          id,
          joinPointer(W(w), "changelog"),
        );
      }
      continue;
    }
    const old = last.w;
    const r = workflowBump(old, w, catalog);
    if (r.bump === "none") {
      if (old.version !== w.version) {
        finding(
          "needless-bump",
          `unchanged since ${tag(last.p)}; keep version ${str(old.version) ?? ""}`,
          id,
          joinPointer(W(w), "version"),
        );
      }
      continue;
    }
    reasons.push(...r.reasons.map((x) => `${id}: ${x}`));
    if (!changelogOf(w) || w.changelog === old.changelog) {
      finding(
        "changelog-missing",
        "a changed workflow needs a new changelog note",
        id,
        joinPointer(W(w), "changelog"),
      );
    }
    const ov = parseLiteVersion(old.version);
    const wv = parseLiteVersion(w.version);
    if (ov && wv) {
      const got = bumpFrom(ov, wv);
      if (got === null || RANK[got] < RANK[r.bump]) {
        finding(
          "bump-too-small",
          `${formatLiteVersion(ov)} -> ${formatLiteVersion(wv)}: needs a ${r.bump} bump (${r.reasons.join("; ")}), got ${got ?? "none"}`,
          id,
          joinPointer(W(w), "version"),
        );
      }
    }
  }
  for (const { w } of workflowsOf(prev)) {
    const id = str(w.workflow_id) ?? "";
    if (!workflowIn(head, id)) reasons.push(`workflow '${id}' removed`);
  }
  if (need !== "none" && !reasons.length) reasons.push("pack settings changed");
  if (need === "none") {
    finding(
      "needless-bump",
      `nothing changed since ${tag(prev)}; publish no new version`,
      undefined,
      "/version",
    );
    return out;
  }
  const pv = versionOf(prev) as LiteVersion;
  const got = bumpFrom(pv, nv);
  if (got === null || RANK[got] < RANK[need]) {
    finding(
      "bump-too-small",
      `${formatLiteVersion(pv)} -> ${formatLiteVersion(nv)}: needs a ${need} bump (${reasons.join("; ")}), got ${got ?? "none"}`,
      undefined,
      "/version",
    );
  }
  return out;
}
