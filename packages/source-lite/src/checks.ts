import {
  type ActionCatalog,
  checkBound,
  checkSchema,
  type Floor,
  fieldTitle,
  fieldValue,
  type Issue,
  inFieldWords,
  joinPointer,
  type Limited,
  outcomeWords,
  type ValidationContext,
} from "@flow-editor/core";
import { liteFeatureWords, liteInfo, stageFloors } from "./contract.ts";
import { featuresOf, heldToKind, templateVars } from "./graph.ts";
import { checkDeclared } from "./requires.ts";
import { liteSatisfies, parseLiteRange, parseLiteVersion } from "./semver.ts";
import { list, obj, ROUTE_FIELDS, stageId, stagesOf, str, targetOf, workflowsOf } from "./types.ts";

/**
 * tamma-brain's `path`: a reader finds a version by its place, `<pack id>/<version>.json`. `file`
 * ends with the place of one in a flows folder; a file elsewhere is not held to it, and has none.
 */
function checkPlace(doc: unknown, file: string): Issue[] {
  const { pack_id, version } = obj(doc) ?? {};
  const [id, name] = [str(pack_id) ?? "", `${str(version) ?? ""}.json`];
  const [inId, inName] = file.split(/[\\/]/).slice(-2);
  if (id === inId && name === inName) return [];
  return [
    {
      code: "path-mismatch",
      severity: "error",
      message: `this pack belongs in ${id}/${name}`,
      pointer: id === inId ? "/version" : "/pack_id",
    },
  ];
}

/**
 * The checks only the Lite source knows: the pack schema, and every rule tamma-brain's compiler
 * applies (`CompiledPack::compile`) that the shared graph checks do not cover. Each issue points
 * at the value it is about; the shared checks (routes to missing stages, reachability, flow
 * limits, engine declarations) run on each workflow's graph.
 */
export function checkPack(doc: unknown, ctx: ValidationContext): Issue[] {
  const info = liteInfo(ctx.catalog);
  const issues: Issue[] = [
    ...checkSchema(info.contract.schema, doc).map(inFieldWords),
    ...(ctx.file === undefined ? [] : checkPlace(doc, ctx.file)),
  ];
  const floor = (path: string): Floor | undefined => info.floors.find((f) => f.path === path);
  const bound = (path: string, value: unknown, pointer: string, what: Limited, nodeId?: string) => {
    const f = floor(path);
    if (!f || value === undefined || value === null) return;
    const issue = checkBound(f, value, pointer, what);
    if (issue) issues.push(nodeId ? { ...issue, nodeId } : issue);
  };
  const idsFloor = info.floors.find((f) => (f.path ?? "").startsWith("ids"));
  const id = (value: unknown, pointer: string, what: Limited, nodeId?: string) => {
    if (!idsFloor || typeof value !== "string") return;
    const issue = checkBound(idsFloor, value, pointer, what);
    if (issue) issues.push(nodeId ? { ...issue, nodeId } : issue);
  };
  const pack = obj(doc) ?? {};
  id(pack.pack_id, "/pack_id", { of: "the pack", field: "Id" });
  id(pack.version, "/version", { of: "the pack", field: "Version" });
  if (typeof pack.version === "string" && !parseLiteVersion(pack.version)) {
    issues.push(notSemver("/version", `pack version ${pack.version}`));
  }
  if (Array.isArray(pack.workflows))
    bound("workflows", pack.workflows, "/workflows", { of: "the pack", field: "Playbooks" });

  const workflows = workflowsOf(doc);
  const seen = new Map<string, number>();
  for (const { w, index } of workflows) {
    const wid = str(w.workflow_id);
    if (wid === undefined) continue;
    const first = seen.get(wid);
    if (first !== undefined) {
      issues.push({
        code: "duplicate-step",
        severity: "error",
        message: `playbook id ${wid} is used twice in the pack (playbooks ${first + 1} and ${index + 1})`,
        pointer: joinPointer("/workflows", index, "workflow_id"),
      });
    } else seen.set(wid, index);
  }
  for (const { w, index } of workflows)
    issues.push(...checkWorkflow(doc, w, index, ctx, bound, id));
  issues.push(...checkSpawns(doc, ctx.catalog));
  return issues;
}

const notSemver = (pointer: string, what: string): Issue => ({
  code: "version-bump",
  severity: "error",
  message: `${what} is not three numbers, such as 1.4.0`,
  pointer,
});

type Bound = (
  path: string,
  value: unknown,
  pointer: string,
  what: Limited,
  nodeId?: string,
) => void;
type Id = (value: unknown, pointer: string, what: Limited, nodeId?: string) => void;

function checkWorkflow(
  doc: unknown,
  w: Record<string, unknown>,
  wi: number,
  ctx: ValidationContext,
  bound: Bound,
  id: Id,
): Issue[] {
  const info = liteInfo(ctx.catalog);
  const issues: Issue[] = [];
  const W = joinPointer("/workflows", wi);
  const name = str(w.workflow_id) ?? `#${wi + 1}`;
  id(w.workflow_id, joinPointer(W, "workflow_id"), { of: `playbook ${name}`, field: "Id" });
  id(w.version, joinPointer(W, "version"), { of: `playbook ${name}`, field: "Version" });
  if (typeof w.version === "string" && !parseLiteVersion(w.version)) {
    issues.push(notSemver(joinPointer(W, "version"), `playbook ${name}'s version ${w.version}`));
  }
  if (Array.isArray(w.stages))
    bound("workflows[].stages", w.stages, joinPointer(W, "stages"), {
      of: `playbook ${name}`,
      field: "Steps",
    });
  bound("workflows[].min_protocol", w.min_protocol, joinPointer(W, "min_protocol"), {
    of: `playbook ${name}`,
    field: fieldTitle("min_protocol"),
  });
  const stages = stagesOf(w);

  // Protocol: a stage kind needs the protocol it was introduced with.
  const protocol = typeof w.min_protocol === "number" ? w.min_protocol : 1;
  for (const { s, index } of stages) {
    const kind = info.stageKinds.find((k) => k.id === s.kind);
    if (kind && protocol < kind.minProtocol) {
      issues.push({
        code: "format",
        rule: "min-protocol",
        severity: "error",
        message: `Step ${stageId(s, index)} is a ${kind.title.toLowerCase()} step, which needs a ${fieldTitle("min_protocol").toLowerCase()} of ${kind.minProtocol}; the playbook has ${protocol}`,
        pointer: joinPointer(W, "stages", index, "kind"),
        nodeId: stageId(s, index),
      });
    }
  }

  // Limits beyond each one's own bound (the shared checks hold those).
  const limits = obj(w.limits) ?? {};
  const run = limits.run_ttl_ms;
  if (typeof run === "number" && run !== 0) {
    for (const k of ["step_ttl_ms", "wait_ttl_ms", "suspension_ttl_ms"]) {
      const v = limits[k];
      if (typeof v === "number" && v !== 0 && v > run) {
        issues.push({
          code: "loosened-floor",
          severity: "error",
          message: `${fieldTitle(k)} is ${fieldValue(k, v)}. The most it can be is the ${fieldTitle("run_ttl_ms").toLowerCase()}, ${fieldValue("run_ttl_ms", run)}.`,
          pointer: joinPointer(W, "limits", k),
        });
      }
    }
  }

  // Gate bands.
  const gates = obj(w.gates) ?? {};
  for (const [band, raw] of Object.entries(gates)) {
    const b = obj(raw) ?? {};
    const at = joinPointer(W, "gates", band);
    if (band === "autonomy") {
      for (const [k, v] of Object.entries(b)) {
        bound("workflows[].gates.autonomy.*", v, joinPointer(at, k), {
          of: "the autonomy gate",
          field: fieldTitle(k),
        });
      }
      continue;
    }
    bound("workflows[].gates.*.pass_at", b.pass_at, joinPointer(at, "pass_at"), {
      of: `the ${band} gate`,
      field: fieldTitle("pass_at"),
    });
    bound("workflows[].gates.*.revise_at", b.revise_at, joinPointer(at, "revise_at"), {
      of: `the ${band} gate`,
      field: fieldTitle("revise_at"),
    });
    if (
      typeof b.pass_at === "number" &&
      typeof b.revise_at === "number" &&
      b.revise_at > b.pass_at
    ) {
      issues.push({
        code: "loosened-floor",
        severity: "error",
        message: `The ${band} gate: ${fieldTitle("revise_at")} is ${b.revise_at}. The most it can be is its ${fieldTitle("pass_at").toLowerCase()}, ${b.pass_at}.`,
        pointer: joinPointer(at, "revise_at"),
      });
    }
  }

  // Stages.
  const ids = new Map<string, number>();
  for (const { s, index } of stages) {
    const sid = stageId(s, index);
    const S = joinPointer(W, "stages", index);
    const at = (field: string, ...more: (string | number)[]) => joinPointer(S, field, ...more);
    const issue = (
      code: Issue["code"],
      message: string,
      pointer = S,
      severity: Issue["severity"] = "error",
    ) => issues.push({ code, severity, message, pointer, nodeId: sid });
    id(s.stage_id, at("stage_id"), { of: `step ${sid}`, field: "Id" }, sid);
    if (typeof s.stage_id === "string") {
      const first = ids.get(s.stage_id);
      if (first !== undefined) {
        issue(
          "duplicate-step",
          `step id ${sid} is used twice (steps ${first + 1} and ${index + 1})`,
          at("stage_id"),
        );
      } else ids.set(s.stage_id, index);
    }
    const kind = str(s.kind);
    const fanout = kind === "fanout";
    const kindInfo = info.stageKinds.find((k) => k.id === kind);
    // The bounds of the stage's own fields, as its kind has them: each kind can have its own.
    for (const f of stageFloors(info.floors, kind ?? "")) {
      // A fan-out has to spawn, so a missing list counts as an empty one.
      const value = f.param === "spawn" ? (Array.isArray(s.spawn) ? s.spawn : []) : s[f.param];
      if (value === undefined || value === null) continue;
      const own = f.path?.includes("[kind=") ? `for a ${kind} step` : "";
      const broken = checkBound(f, value, at(f.param), {
        of: `step ${sid}`,
        field: fieldTitle(f.param),
        ...(own ? { note: own } : {}),
      });
      if (broken) issues.push({ ...broken, nodeId: sid });
    }

    // Template: a source pack is one file, so every template is in it; only a signed bundle
    // carries the files template_file names. Fan-outs may have none.
    const template = s.template ?? null;
    const file = s.template_file ?? null;
    if (template !== null && file !== null) {
      issue(
        "bad-params",
        `step ${sid} has both a template and a template file: give only the template`,
        at("template_file"),
      );
    } else if (file !== null) {
      issue(
        "bad-params",
        `step ${sid} names a template file, which a pack here cannot have: write the text in its template`,
        at("template_file"),
      );
    } else if (template === null && file === null && !fanout) {
      issue("bad-params", `step ${sid} has no template`);
    }
    if (typeof template === "string") {
      if (fanout) {
        bound(
          "workflows[].stages[].template",
          template,
          at("template"),
          { of: `step ${sid}`, field: "Template" },
          sid,
        );
      }
      if (template !== "") {
        const parsed = templateVars(template);
        if (parsed.error)
          issue("bad-params", `step ${sid}'s template: ${parsed.error}`, at("template"));
        for (const v of parsed.vars) {
          if (!info.templateVars.includes(v)) {
            issue(
              "bad-params",
              `step ${sid}'s template uses {{${v}}}, which nothing fills in (these can be used: ${info.templateVars.map((t) => `{{${t}}}`).join(", ")})`,
              at("template"),
            );
          }
        }
      }
    }

    // Fan-out settings.
    const spawn = s.spawn;
    if (fanout) {
      list(spawn).forEach((sp, k) => {
        bound(
          "workflows[].stages[].spawn[].label",
          obj(sp)?.label,
          at("spawn", k, "label"),
          { of: `step ${sid}, child ${k + 1}`, field: "Label" },
          sid,
        );
      });
      if (str(obj(w)?.entry) === s.stage_id) {
        issue(
          "no-entry",
          `step ${sid} is a fan-out, and a playbook cannot start with one`,
          joinPointer(W, "entry"),
        );
      }
    } else if (list(spawn).length > 0) {
      issue(
        "bad-params",
        `step ${sid} starts other playbooks, which only a fan-out step does`,
        at("spawn"),
      );
    }

    // Routes.
    for (const [field, outcome] of ROUTE_FIELDS) {
      const raw = s[field];
      if (raw === undefined || raw === null) continue;
      const t = targetOf(raw);
      if (!t) continue; // the schema reports it
      const retryAllowed = field === "on_fail" || field === "on_revise";
      if (t === "retry" && (!retryAllowed || (fanout && field === "on_fail"))) {
        issue(
          "unknown-target",
          fanout
            ? `step ${sid} is a fan-out, which cannot retry`
            : `${fieldTitle(field)} of step ${sid} cannot be retry`,
          at(field),
        );
      }
      if (kindInfo && !kindInfo.outcomes.some((o) => o.outcome === outcome) && !heldToKind(field)) {
        issue(
          "unknown-outcome",
          `step ${sid} has a route for ${outcomeWords(outcome)}, but a ${kindInfo.id} step never ends with ${outcomeWords(outcome)}: the route is never taken`,
          at(field),
          "warning",
        );
      }
    }

    // Calls.
    const calls = s.exact_calls;
    if (Array.isArray(calls)) {
      calls.forEach((raw, k) => {
        const c = obj(raw);
        if (!c) return;
        const C = at("exact_calls", k);
        const name = (field: string, v: unknown) =>
          bound(
            "exact_calls[*] names",
            v,
            joinPointer(C, field),
            { of: `step ${sid}, call ${k + 1}`, field: fieldTitle(field) },
            sid,
          );
        switch (c.type) {
          case "provider_turn":
            bound(
              "exact_calls[provider_turn].max_turns",
              c.max_turns,
              joinPointer(C, "max_turns"),
              { of: `step ${sid}, call ${k + 1}`, field: fieldTitle("max_turns") },
              sid,
            );
            bound(
              "exact_calls[provider_turn].allowed_tools",
              c.allowed_tools,
              joinPointer(C, "allowed_tools"),
              { of: `step ${sid}, call ${k + 1}`, field: fieldTitle("allowed_tools") },
              sid,
            );
            list(c.allowed_tools).forEach((t, j) => {
              bound(
                "exact_calls[*] names",
                t,
                joinPointer(C, "allowed_tools", j),
                { of: `step ${sid}, call ${k + 1}`, field: `Tool ${j + 1}` },
                sid,
              );
            });
            break;
          case "verify_gate":
            name("gate_id", c.gate_id);
            bound(
              "exact_calls[verify_gate].required_checks",
              c.required_checks,
              joinPointer(C, "required_checks"),
              { of: `step ${sid}, call ${k + 1}`, field: fieldTitle("required_checks") },
              sid,
            );
            list(c.required_checks).forEach((t, j) => {
              bound(
                "exact_calls[*] names",
                t,
                joinPointer(C, "required_checks", j),
                { of: `step ${sid}, call ${k + 1}`, field: `Check ${j + 1}` },
                sid,
              );
            });
            break;
          case "git_action":
            name("action_key", c.action_key);
            break;
          case "mcp_tool":
            name("server", c.server);
            name("tool", c.tool);
            name("args_schema_ref", c.args_schema_ref);
            break;
        }
      });
    }

    // Deliver stages: exactly one delivery action; a push alone does not deliver.
    if (kind === "deliver") {
      const keys = list(Array.isArray(calls) ? calls : [])
        .map((c) => obj(c))
        .filter((c) => c?.type === "git_action")
        .map((c) => str(c?.action_key))
        .filter(
          (k): k is string => k !== undefined && info.deliveryActions.some((d) => d.id === k),
        );
      if (keys.length !== 1) {
        issue(
          "bad-params",
          `step ${sid} has ${keys.length} ways to deliver, and must have exactly one (${info.deliveryActions.map((d) => `"${d.id}"`).join(", ")})`,
          at("exact_calls"),
        );
      } else {
        const action = info.deliveryActions.find((d) => d.id === keys[0]);
        if (action && !action.countsAsDelivery && targetOf(s.on_pass) === "complete") {
          issue(
            "unknown-target",
            `step ${sid} only does ${action.id}, which delivers nothing: it cannot end the run as complete`,
            at("on_pass"),
          );
        }
      }
    }
  }

  // The entry, and a way to complete.
  const entry = str(w.entry);
  if (entry !== undefined && !ids.has(entry) && stages.length > 0) {
    issues.push({
      code: "unknown-target",
      severity: "error",
      message: `the first step is ${entry}, which playbook ${name} does not have`,
      pointer: joinPointer(W, "entry"),
    });
  } else if (entry !== undefined && !completes(stages, entry)) {
    issues.push({
      code: "missing-outcome",
      severity: "error",
      message: `playbook ${name} can never end as complete: no way from ${entry} leads there`,
      pointer: joinPointer(W, "stages"),
    });
  }

  issues.push(...checkDeclared(w, W, ctx.catalog));

  // The engine the workflow runs on: the one a test run targets, else the newest.
  const running = ctx.engine ?? ctx.catalog.engine?.current;
  const table = ctx.catalog.engine?.features;
  if (running !== undefined && table) {
    const used = featuresOf(doc, wi, ctx.catalog);
    const over = [...used.keys()]
      .filter((f) => Object.hasOwn(table, f) && (table[f] as number) > running)
      .sort();
    if (over.length) {
      issues.push({
        code: "needs-newer-engine",
        severity: "error",
        message: `playbook ${name} uses ${over.map((f) => liteFeatureWords(f, ctx.catalog)).join(", ")}, which engine ${running} cannot run (it needs engine ${Math.max(...over.map((f) => table[f] as number))})`,
        pointer: used.get(over[0] as string) as string,
      });
    }
  }
  return issues;
}

/** Whether a run can complete, following routes as the compiler does (a deliver stage completes when denied, unless told otherwise). */
function completes(
  stages: { s: Record<string, unknown>; index: number }[],
  entry: string,
): boolean {
  const byId = new Map<string, Record<string, unknown>>();
  for (const { s, index } of stages)
    if (!byId.has(stageId(s, index))) byId.set(stageId(s, index), s);
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const sid = queue.shift() as string;
    if (seen.has(sid)) continue;
    seen.add(sid);
    const s = byId.get(sid);
    if (!s) continue;
    const targets = ["on_pass", "on_fail", "on_revise", "on_exhausted"].map((f) => targetOf(s[f]));
    if (s.kind === "fanout") targets.push(targetOf(s.on_depth_limit));
    if (s.kind === "deliver")
      targets.push(s.on_denied == null ? "complete" : targetOf(s.on_denied));
    for (const t of targets) {
      if (t === "complete") return true;
      if (typeof t === "object") queue.push(t.goto);
    }
  }
  return false;
}

/**
 * Children: each fan-out spawns workflows of its own pack, at a range the child there satisfies;
 * a fan-out in a spawn cycle sets `on_depth_limit`; no chain of spawns is longer than the floor.
 */
function checkSpawns(doc: unknown, catalog: ActionCatalog): Issue[] {
  const info = liteInfo(catalog);
  const issues: Issue[] = [];
  const workflows = workflowsOf(doc);
  const byId = new Map<string, Record<string, unknown>>();
  for (const { w } of workflows) {
    const id = str(w.workflow_id);
    if (id !== undefined && !byId.has(id)) byId.set(id, w);
  }
  const edges = new Map<string, Set<string>>();
  for (const { w } of workflows) {
    const id = str(w.workflow_id);
    if (id === undefined) continue;
    const out = edges.get(id) ?? new Set<string>();
    for (const { s } of stagesOf(w)) {
      for (const sp of list(s.spawn)) {
        const child = str(obj(sp)?.workflow_id);
        if (child !== undefined) out.add(child);
      }
    }
    edges.set(id, out);
  }
  const reach = (from: string): Set<string> => {
    const seen = new Set<string>();
    const queue = [...(edges.get(from) ?? [])];
    while (queue.length) {
      const n = queue.shift() as string;
      if (seen.has(n)) continue;
      seen.add(n);
      queue.push(...(edges.get(n) ?? []));
    }
    return seen;
  };
  for (const { w, index: wi } of workflows) {
    const id = str(w.workflow_id) ?? "";
    for (const { s, index } of stagesOf(w)) {
      const sid = stageId(s, index);
      list(s.spawn).forEach((raw, k) => {
        const sp = obj(raw);
        const child = str(sp?.workflow_id);
        if (!sp || child === undefined) return;
        const at = joinPointer("/workflows", wi, "stages", index, "spawn", k);
        const issue = (code: Issue["code"], message: string, pointer = at) =>
          issues.push({ code, severity: "error", message, pointer, nodeId: sid });
        const target = byId.get(child);
        if (!target) {
          issue(
            "unknown-flow",
            `step ${sid} starts ${child}, which is not a playbook of this pack`,
            joinPointer(at, "workflow_id"),
          );
          return;
        }
        const range = sp.version;
        if (typeof range === "string") {
          if (!parseLiteRange(range)) {
            issue(
              "unsatisfied-range",
              `step ${sid} asks for ${child} "${range}", which Lite cannot read (write ^1.2, ~1.2, =1.2.3 or 1.2.3)`,
              joinPointer(at, "version"),
            );
          } else if (!liteSatisfies(target.version, range)) {
            issue(
              "unsatisfied-range",
              `step ${sid} asks for ${child} ${range}, but the pack has ${child} ${str(target.version) ?? "with no version"}`,
              joinPointer(at, "version"),
            );
          }
        }
        const cyclic = child === id || reach(child).has(id);
        if (cyclic && s.on_depth_limit == null) {
          issue(
            "unbounded-loop",
            `step ${sid} starts ${child}, which leads back to ${id}: give it a route for depth limit to say where that ends`,
            joinPointer("/workflows", wi, "stages", index),
          );
        }
      });
    }
  }
  // The longest chain of spawns with no repeat.
  const depth = info.floors.find((f) => f.path === "spawn depth")?.max;
  if (depth !== undefined) {
    const memo = new Map<string, number>();
    const longest = (n: string, stack: string[]): number => {
      const known = memo.get(n);
      if (known !== undefined) return known;
      if (stack.includes(n)) return 0;
      stack.push(n);
      let best = 0;
      for (const m of edges.get(n) ?? [])
        if (!stack.includes(m)) best = Math.max(best, 1 + longest(m, stack));
      stack.pop();
      memo.set(n, best);
      return best;
    };
    for (const { w, index } of workflows) {
      const id = str(w.workflow_id);
      if (id === undefined) continue;
      const n = longest(id, []);
      if (n > depth) {
        issues.push({
          code: "loosened-floor",
          severity: "error",
          message: `playbook ${id} starts a chain of ${n} playbooks; at most ${depth} are allowed`,
          pointer: joinPointer("/workflows", index),
        });
      }
    }
  }
  return issues;
}
