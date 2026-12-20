/**
 * The form of a playbook's and a stage's own fields. What each can hold comes from the catalog:
 * stage kinds with their routes, roles, documents, calls and bounds.
 */
import {
  type Choice,
  fieldsOf,
  type StepField,
  startWith,
  titleOf,
  type ValueControl,
  type ValueField,
} from "@flow-editor/core";
import type { LiteActionCatalog } from "./contract.ts";
import {
  isFanout,
  type LitePack,
  list,
  obj,
  ROUTE_FIELDS,
  type RouteField,
  str,
  workflowsOf,
} from "./types.ts";

type Info = LiteActionCatalog["lite"];

const named = (values: readonly string[]): Choice[] =>
  values.map((value) => ({ value, label: titleOf(value) }));

const boundOf = (info: Info, path: string) => info.floors.find((f) => f.path === path);

/** A share from 0 to 1, as the catalog bounds it. */
function share(
  info: Info,
  path: string,
  notAbove?: { field: string; label: string },
): ValueControl {
  const f = boundOf(info, path);
  return {
    type: "number",
    ...(f?.min !== undefined ? { min: f.min } : {}),
    ...(f?.max !== undefined ? { max: f.max } : {}),
    ...(notAbove ? { notAbove } : {}),
  };
}

/** The gates of a playbook: two marks for each score, and how sure it must be to act alone. */
export function gatesControl(info: Info): ValueControl {
  const band = (name: string, label: string): ValueField => ({
    name,
    label,
    required: true,
    control: {
      type: "record",
      pair: true,
      fields: [
        {
          name: "pass_at",
          label: "Pass at",
          required: true,
          control: share(info, "workflows[].gates.*.pass_at"),
        },
        {
          name: "revise_at",
          label: "Revise at",
          required: true,
          control: share(info, "workflows[].gates.*.revise_at", {
            field: "pass_at",
            label: "Pass at",
          }),
        },
      ],
    },
  });
  const alone = (name: string): ValueField => ({
    name,
    label: titleOf(name),
    required: true,
    control: share(info, "workflows[].gates.autonomy.*"),
  });
  return {
    type: "record",
    fields: [
      band("ambiguity", "Ambiguity"),
      band("plan", "Plan"),
      band("gate", "Gate"),
      {
        name: "autonomy",
        label: "Autonomy",
        required: true,
        control: { type: "record", pair: true, fields: [alone("guided"), alone("autonomous")] },
      },
    ],
  };
}

/** What the words of a route mean, in the order they are offered. */
const WAYS = [
  ["complete", "Finish"],
  ["retry", "Try again"],
  ["escalate", "Ask a person"],
  ["halt", "Stop"],
] as const;
/** The routes that may run the same stage again. */
const MAY_RETRY: readonly RouteField[] = ["on_fail", "on_revise"];
/** The routes a stage must have. */
const MUST: readonly RouteField[] = ["on_pass", "on_fail"];

const ROUTE_LABELS: Record<RouteField, string> = {
  on_pass: "On pass",
  on_fail: "On fail",
  on_revise: "On revise",
  on_exhausted: "On exhausted",
  on_depth_limit: "On depth limit",
  on_denied: "On denied",
};

/** Where a stage, `own`, goes after an outcome: another stage, or one of four words. */
function routeField(
  field: RouteField,
  ids: readonly string[],
  fanout: boolean,
  own: string,
): StepField {
  const retry = MAY_RETRY.includes(field) && !(fanout && field === "on_fail");
  const options: Choice[] = [
    ...WAYS.flatMap(([value, label]) =>
      value === "retry" && !retry ? [] : [{ value, label, written: `"${value}"` }],
    ),
    ...ids.map((id) => ({
      value: { goto: id },
      label: id === own ? `${id} (this step)` : id,
      group: "Next step",
      written: `{"goto": "${id}"}`,
    })),
  ];
  return {
    path: [field],
    label: ROUTE_LABELS[field],
    ...(MUST.includes(field) ? { required: true } : {}),
    control: {
      type: "value",
      of: {
        type: "choice",
        options,
        other(v) {
          if (typeof v === "string") return WAYS.find(([w]) => w === v)?.[1] ?? v;
          const o = obj(v);
          return o && Object.keys(o).length === 1 ? str(o.goto) : undefined;
        },
      },
    },
  };
}

function requiresControl(info: Info): ValueControl {
  const kinds = named(
    list(info.contract.catalog.document_kinds).flatMap((k) => str(obj(k)?.id) ?? []),
  );
  return {
    type: "record",
    fields: [
      { name: "documents", label: "Documents", control: { type: "checks", options: kinds } },
      { name: "tests_pass", label: "The tests pass", control: { type: "flag" } },
      { name: "lint_pass", label: "The lint passes", control: { type: "flag" } },
      {
        name: "document_aliases",
        label: "Documents that count for another",
        control: {
          type: "entries",
          key: { label: "document", options: kinds },
          value: { type: "checks", options: kinds },
          noun: "document",
          start: [],
        },
      },
    ],
  };
}

/** The calls a stage makes, each with the fields that its kind takes. */
function callsControl(info: Info): ValueControl {
  const most = boundOf(info, "workflows[].stages[].exact_calls")?.maxItems;
  return {
    type: "rows",
    noun: "call",
    ...(most !== undefined ? { max: most } : {}),
    unset: "Not set: the stage makes the calls its kind makes on its own.",
    item: {
      type: "variant",
      tag: "type",
      label: "Kind of call",
      variants: info.calls.map((c) => {
        const fields = fieldsOf(c.inputs, c.floors).filter((f) => f.name !== "type");
        return {
          id: c.id,
          label: c.title,
          fields,
          start: { type: c.id, ...startWith(fields) },
        };
      }),
    },
    start: {
      type: info.calls[0]?.id,
      ...startWith(fieldsOf(info.calls[0]?.inputs ?? {}, info.calls[0]?.floors)),
    },
  };
}

function spawnControl(info: Info, doc: LitePack | undefined): ValueControl {
  const bound = boundOf(info, "workflows[].stages[].spawn");
  const roles = named(info.contract.catalog.roles.map((r) => r.id));
  return {
    type: "rows",
    noun: "child",
    min: bound?.minItems ?? 1,
    ...(bound?.maxItems !== undefined ? { max: bound.maxItems } : {}),
    item: {
      type: "record",
      fields: [
        {
          name: "label",
          label: "Label",
          required: true,
          hint: "at most 64 bytes",
          control: { type: "text" },
        },
        {
          name: "workflow_id",
          label: "Playbook",
          required: true,
          control: {
            type: "text",
            mono: true,
            suggest: workflowsOf(doc).flatMap(({ w }) => str(w.workflow_id) ?? []),
          },
        },
        {
          name: "role",
          label: "Role",
          required: true,
          control: { type: "choice", options: roles },
        },
        {
          name: "version",
          label: "Version range",
          control: { type: "text", mono: true, placeholder: "^1.0.0" },
        },
      ],
    },
    start: { label: "", workflow_id: "", role: roles[0]?.value ?? "" },
  };
}

/** The fields of a stage that are more than a line of text; of every kind of stage without `stage`. */
export function stageFields(
  info: Info,
  at?: { doc: LitePack; stage: Record<string, unknown>; ids: readonly string[] },
): StepField[] {
  const { doc, stage, ids = [] } = at ?? {};
  const kind = info.stageKinds.find((k) => k.id === stage?.kind);
  const fanout = isFanout(stage);
  const takes = (field: RouteField) => !kind || kind.outcomes.some((o) => o.route === field);
  const own = str(stage?.stage_id) ?? "";
  /** A stage that leads to itself still shows as that. */
  const goesTo = (field: string, id: string) => obj(stage?.[field])?.goto === id;
  const has = (field: string) => stage !== undefined && stage[field] != null;
  return [
    {
      path: ["acceptance_checks"],
      label: "Acceptance checks",
      control: {
        type: "value",
        of: { type: "rows", noun: "check", item: { type: "text" }, start: "" },
      },
    },
    {
      path: ["requires"],
      label: "Receipts required",
      control: { type: "value", of: requiresControl(info) },
      hint: "what the step has to hand in before it passes",
    },
    {
      path: ["exact_calls"],
      label: "Exact calls",
      control: { type: "value", of: callsControl(info) },
    },
    ...(!stage || fanout || has("spawn")
      ? [
          {
            path: ["spawn"],
            label: "Spawn",
            required: true,
            control: { type: "value" as const, of: spawnControl(info, doc) },
            hint: "the playbooks it starts side by side",
          },
        ]
      : []),
    ...ROUTE_FIELDS.flatMap(([field]) =>
      !stage || MUST.includes(field) || takes(field) || has(field)
        ? [routeField(field, has(field) && goesTo(field, own) ? [...ids, own] : ids, fanout, own)]
        : [],
    ),
  ];
}
