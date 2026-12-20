/**
 * Lite's version rules, as `tamma-brain-flows versions` applies them (tamma-brain
 * `crates/tamma-brain-flows/src/versions.rs`): the bump each workflow's change needs, a pack's
 * bump at least the largest of its workflows', a changelog on each changed workflow, a range on
 * each spawn of a new version, and no version reused for other content. Findings carry
 * tamma-brain's codes and wording, so the two can be compared.
 */
import { type ActionCatalog, type Bump, joinPointer, stableStringify } from "@flow-editor/core";
import { liteInfo } from "./contract.ts";
import {
  bumpFrom,
  compareLiteVersions,
  formatLiteVersion,
  type LiteVersion,
  parseLiteVersion,
} from "./semver.ts";
import { list, obj, stagesOf, str, targetOf, workflowsOf } from "./types.ts";

export interface VersionFinding {
  /** tamma-brain's code: `bump-too-small`, `changelog-missing`, `needless-bump`, … */
  code: string;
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
const max = (a: Bump, b: Bump): Bump => (RANK[a] >= RANK[b] ? a : b);

type Json = Record<string, unknown>;

const tag = (p: unknown) => `${str(obj(p)?.pack_id) ?? ""}@${str(obj(p)?.version) ?? ""}`;
const versionOf = (p: unknown) => parseLiteVersion(obj(p)?.version);
const workflowIn = (p: unknown, id: string): Json | undefined =>
  workflowsOf(p).find((x) => x.w.workflow_id === id)?.w;
const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort();
const minus = (a: Iterable<string>, b: Iterable<string>) => {
  const bs = new Set(b);
  return sorted(a).filter((x) => !bs.has(x));
};

/** What may differ between versions without being a change. */
function content(w: Json | undefined): string {
  if (!w) return "null";
  const { version: _v, changelog: _c, ...rest } = w;
  return stableStringify(rest);
}

function contentPack(p: unknown): string {
  const { version: _v, workflows, ...rest } = obj(p) ?? {};
  return stableStringify({
    ...rest,
    workflows: list(workflows).map((w) => JSON.parse(content(obj(w)))),
  });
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
        allowed_tools: liteInfo(catalog).defaultTools[str(s.role) ?? ""] ?? [],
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

/** The bump that takes workflow `a` to `b` (the same workflow id), with the reasons. */
export function workflowBump(a: Json, b: Json, catalog: ActionCatalog): Required {
  const major: string[] = [];
  const minor: string[] = [];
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
    if (!sb) {
      major.push(`stage '${id}' removed`);
      continue;
    }
    if (sa.kind !== sb.kind) major.push(`stage '${id}' kind changed`);
    if (sa.role !== sb.role) major.push(`stage '${id}' role changed`);
    for (const c of minus(calls(sb, catalog), calls(sa, catalog)))
      minor.push(`stage '${id}' adds ${c}`);
    const ra = requirements(sa);
    const rb = requirements(sb);
    for (const r of minus(rb, ra)) major.push(`stage '${id}' now requires ${r}`);
    for (const r of minus(ra, rb)) minor.push(`stage '${id}' no longer requires ${r}`);
    const aa = accepted(sa);
    const ab = accepted(sb);
    for (const d of minus(aa, ab)) major.push(`stage '${id}' no longer accepts ${d}`);
    for (const d of minus(ab, aa)) minor.push(`stage '${id}' now accepts ${d}`);
  }
  for (const id of sorted(bi.keys())) if (!ai.has(id)) minor.push(`stage '${id}' added`);
  if (a.entry !== b.entry) major.push("entry stage changed");
  const pa = typeof a.min_protocol === "number" ? a.min_protocol : 1;
  const pb = typeof b.min_protocol === "number" ? b.min_protocol : 1;
  if (pb > pa) major.push(`min_protocol raised to ${pb} (older clients lose it)`);
  else if (pb < pa) minor.push("min_protocol lowered");
  if (b.child_only === true && a.child_only !== true) {
    major.push("child_only set (no longer startable directly)");
  } else if (a.child_only === true && b.child_only !== true) minor.push("child_only cleared");
  const ea = ends(a);
  const eb = ends(b);
  for (const e of minus(ea, eb)) major.push(`a run can no longer end ${e}`);
  for (const e of minus(eb, ea)) minor.push(`a run can now end ${e}`);
  const sa = spawns(a);
  const sb = spawns(b);
  for (const c of minus(sa, sb)) major.push(`no longer spawns '${c}'`);
  for (const c of minus(sb, sa)) minor.push(`spawns '${c}'`);
  if (major.length) return { bump: "major", reasons: [...major, ...minor] };
  if (minor.length) return { bump: "minor", reasons: minor };
  if (content(a) !== content(b))
    return { bump: "patch", reasons: ["behaviour or wording changed"] };
  return { bump: "none", reasons: [] };
}

/** The bump each workflow and the pack need from `before` to `after`. */
export function packBump(
  before: unknown,
  after: unknown,
  catalog: ActionCatalog,
): Required & { workflows: Record<string, Required> } {
  const workflows: Record<string, Required> = {};
  let bump: Bump = "none";
  const reasons: string[] = [];
  for (const { w } of workflowsOf(after)) {
    const id = str(w.workflow_id) ?? "";
    const old = workflowIn(before, id);
    const r = old ? workflowBump(old, w, catalog) : { bump: "minor" as const, reasons: ["added"] };
    workflows[id] = r;
    bump = max(bump, r.bump);
    reasons.push(...r.reasons.map((x) => (old ? `${id}: ${x}` : `workflow '${id}' added`)));
  }
  for (const { w } of workflowsOf(before)) {
    const id = str(w.workflow_id) ?? "";
    if (!workflowIn(after, id)) {
      workflows[id] = { bump: "major", reasons: ["removed"] };
      bump = "major";
      reasons.push(`workflow '${id}' removed`);
    }
  }
  if (bump === "none" && contentPack(before) !== contentPack(after)) {
    bump = "patch";
    reasons.push("pack settings changed");
  }
  return { bump, reasons, workflows };
}

const changelogOf = (w: Json | undefined) => str(w?.changelog) ?? "";

/**
 * The version rules for pack `head`, a new version, against the published versions of the same
 * pack (`history`): what `tamma-brain-flows versions` reports for a pack file that is not on the
 * base revision. Removed or changed published files and bundles need git, and only
 * tamma-brain-flows reports them.
 */
export function checkVersions(
  head: unknown,
  history: readonly unknown[],
  catalog: ActionCatalog,
): VersionFinding[] {
  const out: VersionFinding[] = [];
  const t = tag(head);
  const packId = str(obj(head)?.pack_id);
  const line = history.filter((p) => str(obj(p)?.pack_id) === packId && tag(p) !== t);
  const finding = (code: string, message: string, workflow?: string, pointer?: string) =>
    out.push({
      code,
      pack: t,
      ...(workflow !== undefined ? { workflow } : {}),
      message,
      ...(pointer !== undefined ? { pointer } : {}),
    });
  const W = (w: Json) =>
    joinPointer("/workflows", workflowsOf(head).find((x) => x.w === w)?.index ?? 0);

  // A workflow_id@version names one content everywhere.
  for (const { w } of workflowsOf(head)) {
    const id = str(w.workflow_id) ?? "";
    for (const p of line) {
      const other = workflowIn(p, id);
      if (other && other.version === w.version && content(other) !== content(w)) {
        finding(
          "workflow-version-reused",
          `${id}@${str(w.version) ?? ""} differs from the one in ${tag(p)}; a changed playbook needs a new version`,
          id,
          joinPointer(W(w), "version"),
        );
        break;
      }
    }
  }

  const nv = versionOf(head);
  if (!nv) {
    finding("not-semver", "pack version must be major.minor.patch", undefined, "/version");
    return out;
  }
  const versions = line
    .map((p) => ({ p, v: versionOf(p) }))
    .filter((x): x is { p: unknown; v: LiteVersion } => x.v !== null);
  const published = versions.reduce<LiteVersion | null>(
    (m, x) => (m === null || compareLiteVersions(x.v, m) > 0 ? x.v : m),
    null,
  );
  if (published && compareLiteVersions(nv, published) <= 0) {
    finding(
      "older-than-published",
      `${formatLiteVersion(nv)} is not newer than the published ${formatLiteVersion(published)}; a rollback is a new, higher version`,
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
  const earlier = versions.filter((x) => compareLiteVersions(x.v, nv) < 0);
  const prev = earlier.reduce<{ p: unknown; v: LiteVersion } | null>(
    (m, x) => (m === null || compareLiteVersions(x.v, m.v) > 0 ? x : m),
    null,
  );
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
  let need: Bump = "none";
  const reasons: string[] = [];
  for (const { w } of workflowsOf(head)) {
    const id = str(w.workflow_id) ?? "";
    if (!workflowIn(prev.p, id)) {
      need = max(need, "minor");
      reasons.push(`workflow '${id}' added`);
    }
    // The workflow's newest earlier version anywhere in the pack's history.
    const hist = earlier
      .map((x) => ({
        ...x,
        w: workflowIn(x.p, id),
        wv: parseLiteVersion(workflowIn(x.p, id)?.version),
      }))
      .filter((x) => x.w !== undefined)
      .reduce<{ p: unknown; v: LiteVersion; w?: Json; wv: LiteVersion | null } | null>((m, x) => {
        if (m === null) return x;
        const byWorkflow =
          x.wv && m.wv ? compareLiteVersions(x.wv, m.wv) : x.wv ? 1 : m.wv ? -1 : 0;
        return byWorkflow > 0 || (byWorkflow === 0 && compareLiteVersions(x.v, m.v) >= 0) ? x : m;
      }, null);
    if (!hist?.w) {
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
    const old = hist.w;
    const r = workflowBump(old, w, catalog);
    if (r.bump === "none") {
      if (old.version !== w.version) {
        finding(
          "needless-bump",
          `unchanged since ${tag(hist.p)}; keep version ${str(old.version) ?? ""}`,
          id,
          joinPointer(W(w), "version"),
        );
      }
      continue;
    }
    need = max(need, r.bump);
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
  for (const { w } of workflowsOf(prev.p)) {
    const id = str(w.workflow_id) ?? "";
    if (!workflowIn(head, id)) {
      need = "major";
      reasons.push(`workflow '${id}' removed`);
    }
  }
  if (need === "none" && contentPack(prev.p) !== contentPack(head)) {
    need = "patch";
    reasons.push("pack settings changed");
  }
  if (need === "none") {
    finding(
      "needless-bump",
      `nothing changed since ${tag(prev.p)}; publish no new version`,
      undefined,
      "/version",
    );
    return out;
  }
  const got = bumpFrom(prev.v, nv);
  if (got === null || RANK[got] < RANK[need]) {
    finding(
      "bump-too-small",
      `${formatLiteVersion(prev.v)} -> ${formatLiteVersion(nv)}: needs a ${need} bump (${reasons.join("; ")}), got ${got ?? "none"}`,
      undefined,
      "/version",
    );
  }
  return out;
}
