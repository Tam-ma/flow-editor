import { END, issueNodeId, requiredEngine, validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  flowId,
  type LitePack,
  liteAdapter,
  liteCatalog,
  parseFlowId,
  pinnedContract,
  validatePack,
  workflowIds,
  writePack,
} from "../src/index.ts";
import { changed, pack, packText, text } from "./helpers.ts";

const catalog = liteCatalog(pinnedContract);
const errors = <T extends { severity: string }>(issues: T[]) =>
  issues.filter((i) => i.severity === "error");

describe("the pack file is the document of record", () => {
  for (const v of ["1.0.0", "1.1.0", "1.1.1"] as const) {
    it(`writes sample-pack@${v} back byte for byte when nothing changed`, () => {
      const parsed = liteAdapter(0).parse(packText[v]);
      expect(parsed.issues).toEqual([]);
      expect(writePack(packText[v], parsed.doc as LitePack)).toBe(packText[v]);
    });
  }

  it("writes a changed pack in tamma-brain's style, keeping the file's line endings", () => {
    const crlf = packText["1.1.1"].replace(/\n/g, "\r\n");
    const doc = changed("1.1.1", (p) => {
      p.workflows[0]!.title = "Renamed";
    });
    const out = writePack(crlf, doc);
    expect(out).toContain('"title": "Renamed"');
    expect(out).not.toMatch(/[^\r]\n/);
    expect(out.replace(/\r\n/g, "\n")).toBe(text(doc));
  });

  it("refuses text that is not a JSON object", () => {
    expect(liteAdapter(0).parse("[]").doc).toBeNull();
    expect(liteAdapter(0).parse("{").issues[0]?.code).toBe("parse");
  });
});

describe("one workflow of a pack is one flow", () => {
  it("is addressed as <pack_id>/<workflow_id>", () => {
    expect(flowId("sample-pack", "paper-plane")).toBe("sample-pack/paper-plane");
    expect(parseFlowId("sample-pack/paper-plane")).toEqual({
      pack: "sample-pack",
      workflow: "paper-plane",
    });
    expect(parseFlowId("no-slash")).toBeNull();
    expect(workflowIds(pack("1.0.0"))).toEqual([
      "paper-plane",
      "quick-card",
      "many-planes",
      "one-fold",
      "nested-boxes",
    ]);
  });

  it("picks the workflow by id or by its place in the pack", () => {
    const doc = pack("1.1.1");
    const byId = liteAdapter("quick-card").toGraph(doc, catalog);
    const byIndex = liteAdapter(1).toGraph(doc, catalog);
    expect(byId).toEqual(byIndex);
    expect(byId.id).toBe("sample-pack/quick-card");
    expect(byId.version).toBe("1.1.0");
    expect(byId.title).toBe(doc.workflows[1]!.title);
  });

  it("projects stages to steps and routes to edges", () => {
    const g = liteAdapter("paper-plane").toGraph(pack("1.1.1"), catalog);
    expect(g.source).toBe("lite");
    expect(g.entry).toBe("measure");
    expect(g.stepsPointer).toBe("/workflows/0/stages");
    expect(g.limitsPointer).toBe("/workflows/0/limits");
    expect(g.cyclesAllowed).toBe(true);
    expect(g.nodes.map((n) => [n.id, n.kind, n.action, n.role])).toEqual([
      ["measure", "action", "work", "planner"],
      ["mark", "action", "work", "planner"],
      ["fold", "action", "work", "implementer"],
      ["fly", "action", "verify", "tester"],
      ["smooth", "action", "work", "repairer"],
      ["judge", "action", "review", "reviewer"],
      ["show", "action", "deliver", "implementer"],
      ["shelve", "action", "deliver", "implementer"],
      ["stack", "action", "deliver", "implementer"],
    ]);
    const measure = g.nodes[0]!;
    expect(measure).toMatchObject({
      pointer: "/workflows/0/stages/0",
      title: "Measure the sheet",
      retry: { max: 1 },
      routedOutcomes: ["pass", "fail", "exhausted"],
    });
    expect(measure.params).toBeUndefined();
    expect(g.edges.filter((e) => e.from === "measure")).toEqual([
      { from: "measure", to: "mark", kind: "on", label: "pass", target: "goto" },
      { from: "measure", to: "measure", kind: "on", label: "fail", target: "retry" },
      { from: "measure", to: END, kind: "on", label: "exhausted", target: "escalate" },
    ]);
    expect(g.edges.filter((e) => e.from === "show")).toContainEqual({
      from: "show",
      to: "shelve",
      kind: "on",
      label: "denied",
      target: "goto",
    });
    expect(g.edges.filter((e) => e.from === "show")[0]).toEqual({
      from: "show",
      to: END,
      kind: "on",
      label: "pass",
      target: "complete",
    });
    expect(g.limits).toEqual({
      max_total_steps: 30,
      max_loops: 3,
      run_ttl_ms: 7200000,
      step_ttl_ms: 600000,
      wait_ttl_ms: 900000,
      suspension_ttl_ms: 900000,
    });
  });

  it("maps a fan-out's children to calls within the pack", () => {
    const g = liteAdapter("many-planes").toGraph(pack("1.0.0"), catalog);
    expect(g.calls).toEqual([
      { flow: "sample-pack/one-fold", nodeId: "share" },
      { flow: "sample-pack/one-fold", nodeId: "share" },
    ]);
    const share = g.nodes.find((n) => n.id === "share");
    expect(share?.routedOutcomes).toEqual(["pass", "fail", "depth_limit"]);
    const ranged = changed("1.0.0", (p) => {
      p.workflows[2]!.stages[1]!.spawn![0]!.version = "^1.0";
    });
    expect(liteAdapter("many-planes").toGraph(ranged, catalog).calls[0]).toEqual({
      flow: "sample-pack/one-fold",
      range: "^1.0",
      nodeId: "share",
    });
  });

  it("gives an empty graph for a workflow the pack does not have", () => {
    const g = liteAdapter("nope").toGraph(pack("1.1.1"), catalog);
    expect(g.nodes).toEqual([]);
    expect(g.entry).toBeNull();
    expect(g.id).toBe("sample-pack/nope");
  });
});

describe("the Lite catalog as an action catalog", () => {
  it("makes each stage kind an action with its outcomes, and makes up no level", () => {
    expect(catalog.source).toBe("lite");
    expect(catalog.origin).toBe("stub");
    expect([...catalog.actions, ...catalog.lite.calls].filter((a) => "level" in a)).toEqual([]);
    expect(catalog.actions.map((a) => [a.id, a.outcomes])).toEqual([
      ["work", ["pass", "fail", "revise", "blocked", "exhausted"]],
      ["verify", ["pass", "fail", "revise", "blocked", "exhausted"]],
      ["review", ["pass", "fail", "revise", "blocked", "exhausted", "review_approval_unknown"]],
      ["fanout", ["pass", "fail", "depth_limit"]],
      [
        "deliver",
        ["pass", "fail", "blocked", "needs_approval", "denied", "checks_failed", "exhausted"],
      ],
    ]);
    expect(catalog.actions.find((a) => a.id === "fanout")?.mutating).toBe(false);
    expect(catalog.actions.find((a) => a.id === "work")?.mutating).toBe(true);
  });

  it("keeps how each outcome routes, and the calls a stage can make", () => {
    const deliver = catalog.lite.stageKinds.find((k) => k.id === "deliver");
    expect(deliver?.minProtocol).toBe(2);
    expect(deliver?.outcomes.find((o) => o.outcome === "denied")).toMatchObject({
      route: "on_denied",
    });
    expect(deliver?.outcomes.find((o) => o.outcome === "checks_failed")).toMatchObject({
      fixed: "repair",
    });
    expect(catalog.lite.calls.map((c) => c.id)).toEqual([
      "provider_turn",
      "verify_gate",
      "git_action",
      "mcp_tool",
    ]);
    expect(catalog.lite.calls[0]?.floors).toContainEqual({
      param: "max_turns",
      min: 1,
      max: 500,
      path: "exact_calls[provider_turn].max_turns",
      note: "Omitted means no turn limit.",
    });
  });

  it("turns compiler bounds into floors", () => {
    expect(catalog.flowFloors).toContainEqual({
      param: "run_ttl_ms",
      min: 60000,
      max: 172800000,
      zero: "unbounded",
      path: "workflows[].limits.run_ttl_ms",
    });
    const fanout = catalog.actions.find((a) => a.id === "fanout");
    expect(fanout?.floors).toContainEqual(
      expect.objectContaining({ param: "max_retries", min: 0, max: 0 }),
    );
    expect(fanout?.floors).toContainEqual(
      expect.objectContaining({ param: "spawn", minItems: 1, maxItems: 8 }),
    );
    const work = catalog.actions.find((a) => a.id === "work");
    expect(work?.floors).toContainEqual(
      expect.objectContaining({ param: "max_retries", min: 0, max: 10 }),
    );
    expect(work?.floors.some((f) => f.param === "spawn")).toBe(false);
  });

  it("maps the engine table, with the one step kind Lite graphs use", () => {
    expect(catalog.engine?.baseline).toBe(1);
    expect(catalog.engine?.current).toBe(3);
    expect(catalog.engine?.features["kind:action"]).toBe(1);
    expect(catalog.engine?.features["stage_kind:deliver"]).toBe(1);
    expect(catalog.engine?.features["field:WorkflowDef.changelog"]).toBe(2);
  });
});

describe("engine", () => {
  it("works out the engine each workflow needs from the features it uses", () => {
    const doc = pack("1.1.1");
    const need = (wf: string) => requiredEngine(liteAdapter(wf).toGraph(doc, catalog), catalog);
    expect(need("paper-plane")).toEqual({ version: 2, because: ["field:WorkflowDef.changelog"] });
    expect(need("quick-card")?.version).toBe(1);
    const g = liteAdapter("paper-plane").toGraph(doc, catalog);
    expect(g.features).toEqual(
      expect.arrayContaining([
        "stage_kind:deliver",
        "field:StageDef.on_denied",
        "call:git_action",
        "delivery_action:merge",
        "target:goto",
        "template_var:issue.title",
        "field:ExactCall.provider_turn.allowed_tools",
        "field:PackDocument.orc",
      ]),
    );
  });

  it("refuses a workflow on an engine that lacks a feature it uses", () => {
    const issues = validatePack(packText["1.1.1"], { catalog, engine: 1 });
    expect(errors(issues).map((i) => [i.code, i.pointer])).toEqual([
      ["needs-newer-engine", "/workflows/0/changelog"],
    ]);
    // The real baseline, with an older engine picked: the feature in words.
    expect(catalog.engine?.baseline).toBe(1);
    expect(issues[0]?.message).toMatch(
      /^playbook .+ uses the Changelog field, which engine 1 cannot run \(it needs engine 2\)$/,
    );
    const two = validatePack(packText["1.1.1"], { catalog, engine: 2 });
    expect(errors(two)).toEqual([]);
    expect(validatePack(packText["1.1.0"], { catalog, engine: 1 })).toEqual([]);
  });

  it("asks no declaration of the versions published before there was one", () => {
    for (const t of Object.values(packText)) expect(validatePack(t, { catalog })).toEqual([]);
  });
});

describe("validation", () => {
  for (const v of ["1.0.0", "1.1.0", "1.1.1"] as const) {
    it(`passes sample-pack@${v}, as tamma-brain does`, () => {
      expect(validatePack(packText[v], { catalog })).toEqual([]);
    });
  }

  it("validates one workflow through the shared validateText", () => {
    const r = validateText(liteAdapter("quick-card"), packText["1.1.1"], { catalog });
    expect(r.issues).toEqual([]);
    expect(r.graph?.id).toBe("sample-pack/quick-card");
  });

  it("reports a problem in one workflow once, at its line", () => {
    const t = text(
      changed("1.1.1", (p) => {
        p.workflows[1]!.stages[0]!.on_exhausted = { goto: "nowhere" };
      }),
    );
    const issues = validatePack(t, { catalog });
    expect(issues.map((i) => [i.code, i.nodeId])).toEqual([["unknown-target", "draw"]]);
    expect(issues[0]?.line).toBeGreaterThan(1);
  });

  it("reports a pack-level problem once, not once per workflow", () => {
    const t = text(
      changed("1.1.1", (p) => {
        (p as unknown as Record<string, unknown>).extra = true;
      }),
    );
    expect(validatePack(t, { catalog }).map((i) => i.code)).toEqual(["schema"]);
  });

  it("reports a pack with no workflows", () => {
    const t = text(
      changed("1.1.1", (p) => {
        p.workflows = [];
      }),
    );
    expect(validatePack(t, { catalog }).map((i) => [i.code, i.pointer])).toEqual([
      ["loosened-floor", "/workflows"],
    ]);
  });

  describe("checked as a whole, from one workflow of it", () => {
    const ctx = { catalog };
    const broken = text(
      changed("1.1.1", (p) => {
        // The same stage id is in the other workflow too, with nothing wrong.
        p.workflows[0]!.stages[1]!.stage_id = "draw";
        p.workflows[1]!.stages[0]!.on_exhausted = { goto: "nowhere" };
        (p as unknown as Record<string, unknown>).extra = true;
      }),
    );
    const key = (i: { code: string; message: string }) => `${i.code} ${i.message}`;

    it("has every issue once, and none of another workflow on this one's steps", () => {
      const all = validatePack(broken, ctx);
      for (const which of [0, 1]) {
        const adapter = liteAdapter(which, catalog);
        const { graph } = validateText(adapter, broken, ctx);
        const issues = adapter.validateWhole!(broken, ctx);
        expect(issues.map(key)).toEqual(all.map(key));
        const found = issues.find((i) => i.message.includes("nowhere"))!;
        expect(found.pointer).toBe("/workflows/1/stages/0");
        expect(found.line).toBeGreaterThan(1);
        expect(issueNodeId(found, graph)).toBe(which === 1 ? "draw" : undefined);
      }
    });

    it("is not cut short by a workflow that needs a newer engine", () => {
      const doc = JSON.parse(broken);
      doc.workflows[0].requires = { engine: ">=999", gateway: ">=0.1.0" };
      const issues = liteAdapter(0, catalog).validateWhole!(text(doc), ctx);
      expect(issues.map((i) => i.code)).toContain("needs-newer-engine");
      expect(issues.map((i) => i.code)).toContain("unknown-target");
    });

    it("holds every workflow to the version rules, and names a broken contract file", () => {
      const t = text(
        changed("1.1.1", (p) => {
          p.version = "1.1.2";
          p.workflows[1]!.title = "Other words";
        }),
      );
      const adapter = liteAdapter(0, catalog, [{ file: "x.json", message: "torn" }]);
      const issues = adapter.validateWhole!(t, { catalog, shipped: packText["1.1.1"] });
      expect(issues.some((i) => /needs a patch bump.*quick-card/.test(i.detail ?? ""))).toBe(true);
      expect(issues.filter((i) => i.code === "contract")).toHaveLength(1);
    });
  });
});
