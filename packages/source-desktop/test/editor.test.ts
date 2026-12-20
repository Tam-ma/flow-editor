import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { edgeHandles, validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { type DesktopDoc, desktopAdapter, desktopCatalog, desktopEditor } from "../src/index.ts";

const load = (name: string) =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL(`../fixtures/flows/${name}`, import.meta.url)), "utf8"),
  ) as DesktopDoc;
const ed = desktopEditor;
const LISTING = "sample.repos.list/1.0.0.json";
const SAMPLE = "sample.review/1.2.0.json";
const stage = (d: DesktopDoc, id: string) =>
  d.stages.find((s) => s.stage_id === id) as Record<string, unknown>;
const ctx = {
  catalog: desktopCatalog,
  knownFlows: new Map([["sample.repos.list", ["1.0.0"]]]),
};
const issues = (d: DesktopDoc) =>
  validateText(desktopAdapter, desktopAdapter.serialize(d), ctx).issues.map((i) => i.code);

describe("the Desktop editor capability", () => {
  it("is offered by the adapter", () => {
    expect(desktopAdapter.editor).toBe(desktopEditor);
    expect(ed.stepKinds).toEqual([
      "action",
      "branch",
      "parallel",
      "join",
      "call",
      "loop",
      "wait",
      "gate",
      "outcome",
    ]);
  });

  it("makes a new action step that validates, with the catalog's first action", () => {
    const step = ed.newStep("action", "look", desktopCatalog) as Record<string, unknown>;
    expect(step).toMatchObject({ kind: "action", stage_id: "look", action: "repos.find" });
    const doc = ed.addStep(load(LISTING), step, "scan");
    expect(doc.format).toBeUndefined();
    expect(issues(doc)).toEqual([]);
  });

  it("makes a new step of every kind", () => {
    for (const kind of ed.stepKinds) {
      const step = ed.newStep(kind, `${kind}_1`, desktopCatalog) as Record<string, unknown>;
      expect(step.kind).toBe(kind);
      expect(step.stage_id).toBe(`${kind}_1`);
    }
  });

  it("reads steps and their ids", () => {
    const doc = load(SAMPLE);
    expect(ed.stepIds(doc).slice(0, 3)).toEqual(["scan", "any", "listing"]);
    expect(ed.step(doc, "ask")).toMatchObject({
      kind: "gate",
      question: "Keep these repositories?",
    });
    expect(ed.step(doc, "nope")).toBeUndefined();
  });

  it("wraps the pure edits", () => {
    const doc = load(LISTING);
    expect(ed.stepIds(ed.moveStep(doc, "share", 0))).toEqual(["share", "scan", "note"]);
    expect(ed.stepIds(ed.removeStep(doc, "note"))).toEqual(["scan", "share"]);
    expect(ed.stepIds(ed.renameStep(doc, "scan", "look"))[0]).toBe("look");
    const changed = ed.setStepField(doc, "scan", ["params", "max_depth"], 4);
    expect((stage(changed, "scan").params as Record<string, unknown>).max_depth).toBe(4);
  });

  it("lists the route slots of each kind of step", () => {
    const doc = load(SAMPLE);
    const slots = (id: string) => ed.routeSlots(doc, id, desktopCatalog).map((s) => s.handle);
    const outcomes = (id: string) =>
      desktopCatalog.actions.find((x) => x.id === id)?.outcomes.map((o) => `on:${o}`) ?? [];
    expect(slots("scan")).toEqual(["next", ...outcomes("repos.find")]);
    expect(slots("any")).toEqual(["case:0", "case:new", "else"]);
    expect(slots("listing")).toEqual(["next"]);
    expect(slots("note")).toEqual(["next", ...outcomes("repos.record")]);
    const fan = ed.addStep(doc, ed.newStep("parallel", "fan", desktopCatalog), "any");
    expect(ed.routeSlots(fan, "fan", desktopCatalog).map((s) => s.handle)).toEqual(["fork"]);
    const meet = ed.addStep(doc, ed.newStep("join", "meet", desktopCatalog), "any");
    expect(ed.routeSlots(meet, "meet", desktopCatalog).map((s) => s.handle)).toEqual(["next"]);
    expect(slots("again")).toEqual(["body", "next"]);
    expect(slots("settle")).toEqual(["next", "timeout"]);
    expect(slots("ask")).toEqual(["approved", "rejected"]);
    expect(slots("approved")).toEqual([]);
  });

  it("gives every edge of the graph a slot its step has", () => {
    const doc = load(SAMPLE);
    const g = desktopAdapter.toGraph(doc, desktopCatalog);
    for (const n of g.nodes) {
      const edges = g.edges.filter((e) => e.from === n.id);
      const have = new Set(ed.routeSlots(doc, n.id, desktopCatalog).map((s) => s.handle));
      for (const h of edgeHandles(edges)) expect(have, `${n.id} ${h}`).toContain(h);
    }
  });

  describe("connect sets the field the slot stands for", () => {
    const doc = load(SAMPLE);
    it("next, outcome routes and ends", () => {
      expect(stage(ed.connect(doc, "scan", "next", "any"), "scan").next).toBe("any");
      expect(stage(ed.connect(doc, "scan", "on:found", "$end"), "scan").on).toEqual({
        failed: "rejected",
        found: "end",
      });
    });
    it("cases, a new case and else", () => {
      const a = ed.connect(doc, "any", "case:0", "ask");
      expect(stage(a, "any").cases).toEqual([{ when: "steps.scan.output.count > 0", goto: "ask" }]);
      const b = ed.connect(doc, "any", "case:new", "approved");
      expect((stage(b, "any").cases as unknown[]).length).toBe(2);
      expect(stage(ed.connect(doc, "any", "else", "approved"), "any").else).toBe("approved");
    });
    it("forks, loop bodies, timeouts and gate answers", () => {
      const fan = ed.addStep(doc, ed.newStep("parallel", "fan", desktopCatalog), "any");
      const one = ed.connect(fan, "fan", "fork", "note");
      expect(stage(one, "fan").branches).toEqual(["note"]);
      expect(stage(ed.connect(one, "fan", "fork", "ask"), "fan").branches).toEqual(["note", "ask"]);
      expect(stage(ed.connect(one, "fan", "fork", "note"), "fan").branches).toEqual(["note"]);
      expect(() => ed.connect(fan, "fan", "fork", "$end")).toThrow(/cannot end/);
      expect(stage(ed.connect(doc, "again", "body", "scan"), "again").body).toBe("scan");
      expect(stage(ed.connect(doc, "settle", "timeout", "rejected"), "settle").on_timeout).toBe(
        "rejected",
      );
      expect(stage(ed.connect(doc, "ask", "approved", "note"), "ask").approved).toBe("note");
      expect(stage(ed.connect(doc, "ask", "rejected", "$end"), "ask").rejected).toBe("end");
    });
    it("refuses routes a step cannot have", () => {
      expect(() => ed.connect(doc, "approved", "next", "ask")).toThrow(/no route/);
      expect(() => ed.connect(doc, "again", "body", "$end")).toThrow(/cannot end/);
      expect(() => ed.connect(doc, "scan", "next", "missing")).toThrow(/no step/);
    });
    it("moves a format-1 flow to format 2 for a route only format 2 has", () => {
      const v1 = load(LISTING);
      const next = ed.connect(v1, "scan", "on:failed", "$end");
      expect(next.format).toBe(2);
      expect(stage(next, "scan").on).toEqual({ failed: "end" });
    });
  });

  it("describes the fields of each kind for the inspector", () => {
    const paths = (k: Parameters<typeof ed.stepFields>[0]) =>
      ed.stepFields(k).map((f) => f.path.join("."));
    expect(paths("action")).toEqual(["title", "action", "params", "role", "retry", "on", "next"]);
    expect(paths("branch")).toEqual(["title", "cases", "else"]);
    expect(paths("parallel")).toEqual(["title", "branches", "join"]);
    expect(paths("loop")).toContain("max_iterations");
    expect(paths("wait")).toEqual([
      "title",
      "event",
      "duration_ms",
      "timeout_ms",
      "on_timeout",
      "next",
    ]);
    expect(paths("gate")).toEqual(["title", "question", "role", "approved", "rejected"]);
    expect(paths("outcome")).toEqual(["title", "outcome"]);
  });

  describe("flow-level fields", () => {
    it("set and remove a field", () => {
      const doc = load(LISTING);
      expect(ed.setField(doc, ["title"], "New").title).toBe("New");
      expect(
        ed.setField(doc, ["triggers", "project-opened", "skip_if_completed_within_secs"], 60)
          .triggers["project-opened"],
      ).toEqual({ skip_if_completed_within_secs: 60, outcomes: ["changed", "unchanged"] });
      expect(
        "person-request" in ed.setField(doc, ["triggers", "person-request"], undefined).triggers,
      ).toBe(false);
    });
    it("move a format-1 flow to format 2 for a field only format 2 has", () => {
      const doc = load(LISTING);
      const next = ed.setField(doc, ["limits", "max_steps"], 10);
      expect(next.format).toBe(2);
      expect(next.limits).toEqual({ max_steps: 10 });
      expect(ed.setField(doc, ["changelog"], "x").format).toBe(2);
      // Format 1 declares the engine too.
      const engine = ed.setField(doc, ["requires", "engine"], ">=1");
      expect(engine.format).toBeUndefined();
      expect(engine.requires).toEqual({ engine: ">=1" });
    });
    it("refuse to set the step list or the format directly", () => {
      const doc = load(LISTING);
      expect(() => ed.setField(doc, ["stages"], [])).toThrow();
      expect(() => ed.setField(doc, [], 1)).toThrow();
    });
  });

  it("duplicates a flow under a new id with the version reset", () => {
    const v1 = ed.duplicate(load(LISTING), "project.repos.copy");
    expect(v1.id).toBe("project.repos.copy");
    expect(v1.version).toBe("1.0.0");
    const v2 = ed.duplicate(load(SAMPLE), "sample.copy");
    expect(v2.version).toBe("1.0.0");
    expect(v2.changelog).toBeUndefined();
    expect(() => ed.duplicate(v2, "Bad Id")).toThrow(/id/);
  });
});

describe("paths that would reach an object's prototype", () => {
  const BAD = [
    ["__proto__", "polluted"],
    ["constructor", "prototype", "polluted"],
    ["triggers", "__proto__", "polluted"],
    ["params", "constructor"],
    ["prototype"],
  ];

  it("are refused by flow and step field edits", () => {
    const doc = load(LISTING);
    for (const path of BAD) {
      expect(() => ed.setField(doc, path, 1), path.join(".")).toThrow(/not a field/);
      expect(() => ed.setStepField(doc, "scan", path, 1), path.join(".")).toThrow(/not a field/);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("are refused for an action outcome route", () => {
    const doc = load(LISTING);
    expect(() => ed.connect(doc, "scan", "on:__proto__", "note")).toThrow();
    expect((Object.prototype as Record<string, unknown>).record).toBeUndefined();
  });
});

describe("a step added after another", () => {
  const add = (kind: "action" | "branch" | "gate" | "parallel", after: string, id = "new") =>
    ed.addStep(load(SAMPLE), ed.newStep(kind, id, desktopCatalog), after);
  const at = (doc: DesktopDoc, id: string) => ed.step(doc, id)!;

  it("comes into that step's way forward, wherever the next step is in the list", () => {
    // `again` goes on to `settle`, with `share` between them in the list.
    const doc = add("action", "again");
    expect(at(doc, "again")).toMatchObject({ next: "new", body: "share" });
    expect(at(doc, "new").next).toBe("settle");
    const inBody = add("action", "share");
    expect(at(inBody, "share").next).toBe("new");
    expect(at(inBody, "new").next).toBe("again");
  });

  it("needs no written route where the list already has it so", () => {
    const doc = add("action", "note");
    expect(at(doc, "note").next).toBeUndefined();
    expect(at(doc, "new").next).toBeUndefined();
  });

  it("leaves every other way as it is", () => {
    const doc = add("action", "any");
    expect(at(doc, "any")).toEqual(at(load(SAMPLE), "any"));
    const after = add("action", "scan");
    expect(at(after, "scan")).toEqual(at(load(SAMPLE), "scan"));
  });

  it("goes on from a gate that is approved, and from each way of a branch", () => {
    const gate = add("gate", "listing");
    expect(at(gate, "listing").next).toBe("new");
    expect(at(gate, "new")).toMatchObject({ approved: "note", rejected: "end" });
    const branch = add("branch", "note");
    expect(at(branch, "new")).toMatchObject({ cases: [{ goto: "again" }], else: "again" });
  });

  it("cuts nothing off when it has no way on", () => {
    expect(at(add("parallel", "listing"), "listing").next).toBe("note");
  });

  it("runs the action it is made for", () => {
    const { id } = desktopCatalog.actions[1]!;
    expect(ed.newStep("action", "x", desktopCatalog, id)).toMatchObject({ action: id });
    expect(() => ed.newStep("action", "x", desktopCatalog, "no.such")).toThrow(/no\.such/);
  });
});

describe("a large flow", () => {
  it("has its steps and their ports found without a look through all of them for each", () => {
    const size = 400;
    const doc = load(LISTING);
    let read = 0;
    const all = Array.from({ length: size }, (_, i) => ({
      ...structuredClone(doc.stages[0]!),
      stage_id: `s${i}`,
    }));
    doc.stages = new Proxy(all, {
      get(target, key, self) {
        if (typeof key === "string" && /^\d+$/.test(key)) read++;
        return Reflect.get(target, key, self);
      },
    });
    for (const { stage_id } of all) {
      expect(ed.step(doc, stage_id)).toBe(all.find((s) => s.stage_id === stage_id));
      ed.routeSlots(doc, stage_id, desktopCatalog);
    }
    expect(read).toBeLessThanOrEqual(4 * size);
  });
});
