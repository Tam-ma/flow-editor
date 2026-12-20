import type { Choice, StepField, ValueControl } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  type LitePack,
  liteCatalog,
  liteEditor,
  pinnedContract,
  setStageField,
} from "../src/index.ts";
import { pack } from "./helpers.ts";

const editor = liteEditor(1, liteCatalog(pinnedContract));
const fields = (doc: LitePack, id: string) => editor.stepFields("action", { doc, id });
const field = (all: readonly StepField[], name: string) => all.find((f) => f.path[0] === name);
const of = (f: StepField | undefined): ValueControl => {
  if (f?.control.type !== "value") throw new Error("not a value");
  return f.control.of;
};
const part = <T extends ValueControl["type"]>(c: ValueControl, type: T) => {
  if (c.type !== type) throw new Error(`${c.type}, not ${type}`);
  return c as Extract<ValueControl, { type: T }>;
};
const offered = (f: StepField | undefined) =>
  part(of(f), "choice").options.map((o: Choice) => [o.group ?? "", o.label]);

describe("the fields of a Lite stage", () => {
  const doc = pack("1.1.1");

  it("have no JSON box among them", () => {
    for (const id of editor.stepIds(doc)) {
      for (const f of fields(doc, id)) expect(f.control.type).not.toBe("json");
    }
    expect(editor.flowFields!(doc).map((f) => f.control.type)).not.toContain("json");
  });

  it("lead to another stage or to one of four words, each said plainly", () => {
    expect(offered(field(fields(doc, "draw"), "on_fail"))).toEqual([
      ["", "Finish"],
      ["", "Try again"],
      ["", "Ask a person"],
      ["", "Stop"],
      ["Next step", "cut"],
      ["Next step", "press"],
      ["Next step", "wrap"],
      ["Next step", "file"],
    ]);
    const options = part(of(field(fields(doc, "draw"), "on_fail")), "choice").options;
    expect(options.map((o) => o.written)).toContain('"escalate"');
    expect(options.map((o) => o.written)).toContain('{"goto": "cut"}');
    expect(options.map((o) => o.value)).toContainEqual({ goto: "cut" });
  });

  it("offer to try again only where a stage may", () => {
    const again = (id: string, route: string, d = doc) =>
      offered(field(fields(d, id), route)).some(([, label]) => label === "Try again");
    expect(again("draw", "on_fail")).toBe(true);
    expect(again("draw", "on_pass")).toBe(false);
    expect(again("draw", "on_exhausted")).toBe(false);
    // A fan-out has started its children by then.
    const fan = setStageField(doc, "quick-card", "draw", ["kind"], "fanout");
    expect(again("draw", "on_fail", fan)).toBe(false);
  });

  it("are the routes its kind has, and any other it has already", () => {
    const routes = (d: LitePack, id: string) =>
      fields(d, id).flatMap((f) => (f.path[0]?.startsWith("on_") ? [f.path[0]] : []));
    expect(routes(doc, "wrap")).toContain("on_denied");
    expect(routes(doc, "draw")).not.toContain("on_denied");
    const odd = setStageField(doc, "quick-card", "draw", ["on_denied"], "halt");
    expect(routes(odd, "draw")).toContain("on_denied");
  });

  it("say that a stage which leads to itself does", () => {
    const self = setStageField(doc, "quick-card", "draw", ["on_fail"], { goto: "draw" });
    expect(offered(field(fields(self, "draw"), "on_fail"))).toContainEqual([
      "Next step",
      "draw (this step)",
    ]);
  });

  it("have children for a fan-out only, with the limits of the catalog", () => {
    expect(field(fields(doc, "draw"), "spawn")).toBeUndefined();
    const fan = setStageField(doc, "quick-card", "draw", ["kind"], "fanout");
    const spawn = part(of(field(fields(fan, "draw"), "spawn")), "rows");
    expect([spawn.min, spawn.max]).toEqual([1, 8]);
    const names = part(spawn.item, "record").fields.map((f) => f.name);
    expect(names).toEqual(["label", "workflow_id", "role", "version"]);
  });

  it("have at most 16 calls, each kind with its own fields and limits", () => {
    const calls = part(of(field(fields(doc, "draw"), "exact_calls")), "rows");
    expect(calls.max).toBe(16);
    expect(calls.unset).toContain("Not set");
    const kinds = part(calls.item, "variant").variants;
    const turn = kinds.find((v) => v.id === "provider_turn")!;
    const limits = Object.fromEntries(
      turn.fields.map((f) => [f.name, typeof f.control === "function" ? null : f.control]),
    );
    expect(limits.max_turns).toMatchObject({ type: "number", min: 1, max: 500 });
    expect(limits.allowed_tools).toMatchObject({ type: "rows", max: 64 });
    const gate = kinds.find((v) => v.id === "verify_gate")!;
    const checks = gate.fields.find((f) => f.name === "required_checks")!.control;
    expect(checks).toMatchObject({ type: "rows", max: 32 });
    for (const k of kinds) expect(k.start.type).toBe(k.id);
  });

  it("have marks from 0 to 1, with that for another try no higher than that to pass", () => {
    const gates = part(
      of(editor.flowFields!(doc).find((f) => f.path[0] === "gates")),
      "record",
    ).fields;
    expect(gates.map((f) => f.name)).toEqual(["ambiguity", "plan", "gate", "autonomy"]);
    const plan = part(gates[1]!.control as ValueControl, "record").fields;
    expect(plan.map((f) => f.control)).toEqual([
      { type: "number", min: 0, max: 1 },
      { type: "number", min: 0, max: 1, notAbove: { field: "pass_at", label: "Pass at" } },
    ]);
  });
});
