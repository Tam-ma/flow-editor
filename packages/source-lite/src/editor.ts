/**
 * The editing capability of a Lite flow: one workflow of a pack. The document is the whole pack,
 * so every edit returns a new pack. Stages are the only kind of step: each runs one stage kind,
 * which the catalog lists as an action.
 */
import {
  type ActionCatalog,
  cloneTracked,
  END,
  type NodeKind,
  parseEngineRequirement,
  perDocument,
  type RouteSlot,
  type SourceEditor,
  type StepField,
} from "@flow-editor/core";
import { liteInfo, pinnedCatalog } from "./contract.ts";
import {
  addStage,
  connectRoute,
  moveStage,
  removeStage,
  renameStage,
  setStageField,
  setWorkflowField,
} from "./edits.ts";
import { selectWorkflow, type WorkflowSelector } from "./graph.ts";
import { minimumRequires, requirementsOf } from "./requires.ts";
import {
  type LitePack,
  type LiteStage,
  obj,
  ROUTE_FIELDS,
  type RouteField,
  stagesOf,
  str,
  TARGET_WORDS,
} from "./types.ts";

const KINDS: readonly NodeKind[] = ["action"];

/** The route field of an outcome (`pass` → `on_pass`). */
const FIELD_OF = new Map<string, RouteField>(ROUTE_FIELDS.map(([field, o]) => [o, field]));

function refuseStageKind(kind: NodeKind): never {
  throw new Error(`a Lite stage is an action step (it runs a stage kind), not a ${kind} step`);
}

const routeHint = `{"goto": "<stage>"}, or ${TARGET_WORDS.map((w) => `"${w}"`).join(", ")}`;

const FLOW_FIELDS: readonly StepField[] = [
  { path: ["title"], label: "Title", control: { type: "text" }, required: true },
  {
    path: ["version"],
    label: "Playbook version",
    control: { type: "text" },
    required: true,
    hint: "major.minor.patch; it changes only when the playbook does",
  },
  {
    path: ["changelog"],
    label: "Changelog",
    control: { type: "text", multiline: true },
    hint: "what changed in this version of the playbook",
  },
  {
    path: ["entry"],
    label: "Entry stage",
    control: { type: "target", end: false },
    required: true,
  },
  { path: ["child_only"], label: "Only started by another playbook", control: { type: "boolean" } },
  {
    path: ["min_protocol"],
    label: "Lowest client protocol",
    control: { type: "integer", min: 1 },
  },
  { path: ["gates"], label: "Gates", control: { type: "json" }, required: true },
];

/**
 * The editor for workflow `which` (its id or its index) of a pack. `catalog` gives the roles, tiers
 * and stage kinds; the app passes the one it read from the checkout.
 */
export function liteEditor(
  which: WorkflowSelector,
  catalog: ActionCatalog = pinnedCatalog,
): SourceEditor<LitePack> {
  const stages = (doc: LitePack): LiteStage[] => {
    const w = selectWorkflow(doc, which)?.w;
    return w ? stagesOf(w).map((x) => x.s as unknown as LiteStage) : [];
  };
  const find = (doc: LitePack, id: string) => stages(doc).find((s) => s.stage_id === id);
  /** The stages by id, for what is asked of each of them. */
  const byId = perDocument((doc: LitePack) => {
    const out = new Map<string, LiteStage>();
    for (const s of stages(doc)) if (!out.has(s.stage_id)) out.set(s.stage_id, s);
    return out;
  });

  function routeSlots(doc: LitePack, id: string, cat: ActionCatalog): RouteSlot[] {
    const s = byId(doc).get(id);
    if (!s) return [];
    const kind = liteInfo(cat).stageKinds.find((k) => k.id === s.kind);
    const outcomes = (kind?.outcomes ?? []).filter((o) => o.route !== undefined);
    const listed = outcomes.map((o) => o.outcome);
    // A route the stage has but its kind does not list still shows, so it can be moved.
    const extra = ROUTE_FIELDS.filter(([field, o]) => field in s && !listed.includes(o)).map(
      ([, o]) => o,
    );
    return [...listed, ...extra].map((o) => ({ handle: `on:${o}`, kind: "on", label: o }));
  }

  function connect(doc: LitePack, from: string, handle: string, to: string): LitePack {
    const s = find(doc, from);
    if (!s) throw new Error(`no stage ${from}`);
    if (to !== END && !find(doc, to)) throw new Error(`no stage ${to}`);
    const outcome = handle.startsWith("on:") ? handle.slice(3) : undefined;
    const field = outcome === undefined ? undefined : FIELD_OF.get(outcome);
    const offered = routeSlots(doc, from, catalog).some((slot) => slot.handle === handle);
    if (!field || !offered) throw new Error(`a ${s.kind} stage has no route "${handle}"`);
    return connectRoute(doc, which, from, field, to === END ? "complete" : { goto: to });
  }

  function newStep(kind: NodeKind, id: string, cat: ActionCatalog, runs = "work"): LiteStage {
    if (kind !== "action") refuseStageKind(kind);
    const info = liteInfo(cat);
    const file = info.contract.catalog;
    const stageKind = info.stageKinds.find((k) => k.id === runs);
    if (!stageKind && runs !== "work")
      throw new Error(`${runs} is not in the list of Lite stage kinds`);
    return {
      stage_id: id,
      title: id,
      role: file.roles[0]?.id ?? "planner",
      tier: file.tiers[0] ?? "fast",
      kind: (stageKind ?? info.stageKinds[0])?.id ?? "work",
      template: "Describe the work of this stage.",
      max_retries: 1,
      on_pass: "complete",
      on_fail: "escalate",
    } as LiteStage;
  }

  function stepFields(kind: NodeKind): StepField[] {
    if (kind !== "action") return [];
    const file = liteInfo(catalog).contract.catalog;
    const route = (field: RouteField, required = false): StepField => ({
      path: [field],
      label: `On ${field.slice(3).replace("_", " ")}`,
      control: { type: "json" },
      hint: routeHint,
      ...(required ? { required } : {}),
    });
    return [
      { path: ["title"], label: "Title", control: { type: "text" }, required: true },
      { path: ["kind"], label: "Stage kind", control: { type: "action" }, required: true },
      {
        path: ["role"],
        label: "Role",
        control: { type: "enum", options: file.roles.map((r) => r.id) },
        required: true,
      },
      {
        path: ["tier"],
        label: "Model tier",
        control: { type: "enum", options: [...file.tiers] },
        required: true,
      },
      {
        path: ["template"],
        label: "Template",
        control: { type: "text", multiline: true },
        hint: "the prompt, with {{variables}} (a fan-out has none)",
      },
      {
        path: ["max_retries"],
        label: "Max retries",
        control: { type: "integer", min: 0 },
        required: true,
      },
      { path: ["acceptance_checks"], label: "Acceptance checks", control: { type: "json" } },
      { path: ["requires"], label: "Receipts required", control: { type: "json" } },
      { path: ["exact_calls"], label: "Exact calls", control: { type: "json" } },
      {
        path: ["spawn"],
        label: "Spawn",
        control: { type: "json" },
        hint: "fan-out stages: the child workflows, each with a version range",
      },
      route("on_pass", true),
      route("on_fail", true),
      route("on_revise"),
      route("on_exhausted"),
      route("on_depth_limit"),
      route("on_denied"),
    ];
  }

  /**
   * `requires` needs both its values. Setting the first of them adds the other, at the lowest it
   * may be; one that is there already is never touched.
   */
  function withBoth(doc: LitePack, path: string[], value: unknown): [string[], unknown] {
    const w = selectWorkflow(doc, which)?.w;
    const [field, key] = path;
    if (field !== "requires" || path.length !== 2 || !w || obj(w.requires)) return [path, value];
    if (value === undefined || (key !== "engine" && key !== "gateway")) return [path, value];
    const engine = key === "engine" ? parseEngineRequirement(String(value)) : null;
    const least = minimumRequires(w, catalog, engine ?? 0);
    const both = {
      engine: `>=${least.engine}`,
      ...(least.gateway !== undefined ? { gateway: `>=${least.gateway}` } : {}),
      [key]: value,
    };
    return [["requires"], both];
  }

  function duplicate(doc: LitePack, id: string): LitePack {
    const packId = str(doc.pack_id) ?? "";
    const slash = id.indexOf("/");
    if (slash >= 0 && id.slice(0, slash) !== packId) {
      throw new Error(`a Lite workflow is copied within its own pack reference ${packId}`);
    }
    const workflowId = slash >= 0 ? id.slice(slash + 1) : id;
    if (!workflowId) throw new Error("name the copy: a workflow id, or <pack_id>/<workflow_id>");
    if (selectWorkflow(doc, workflowId)) {
      throw new Error(`workflow ${workflowId} is already in pack ${packId}`);
    }
    const next = cloneTracked(doc);
    const w = selectWorkflow(next, which)?.w as LitePack["workflows"][number] | undefined;
    if (!w) throw new Error(`the pack has no workflow ${which}`);
    const copy = cloneTracked(w);
    copy.workflow_id = workflowId;
    copy.version = "1.0.0";
    delete copy.changelog;
    next.workflows.push(copy);
    return next;
  }

  return {
    stepKinds: KINDS,
    newStep,
    addStep: (doc, step, after) => addStage(doc, which, step as LiteStage, after),
    removeStep: (doc, id) => removeStage(doc, which, id),
    moveStep: (doc, id, to) => moveStage(doc, which, id, to),
    renameStep: (doc, id, to) => renameStage(doc, which, id, to),
    setStepField(doc, id, path, value) {
      if (path[0] === "stage_id") throw new Error("rename the stage to change its id");
      return setStageField(doc, which, id, path, value);
    },
    connect,
    setField(doc, path, value) {
      if (path[0] === "stages") throw new Error("edit stages with the stage edits");
      return setWorkflowField(doc, which, ...withBoth(doc, path, value));
    },
    requirements: (doc, cat) => requirementsOf(selectWorkflow(doc, which)?.w, cat),
    flow: (doc) => selectWorkflow(doc, which)?.w,
    flowFields: FLOW_FIELDS,
    duplicate,
    stepIds: (doc) => stages(doc).map((s) => s.stage_id),
    step: (doc, id) => byId(doc).get(id) as Record<string, unknown> | undefined,
    stepFields,
    routeSlots,
  };
}
