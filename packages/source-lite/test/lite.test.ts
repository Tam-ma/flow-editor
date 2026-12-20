import { END, requiredEngine, validateText } from "@flow-editor/core";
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
    it(`writes reference@${v} back byte for byte when nothing changed`, () => {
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
    expect(flowId("reference", "issue-to-pr")).toBe("reference/issue-to-pr");
    expect(parseFlowId("reference/issue-to-pr")).toEqual({
      pack: "reference",
      workflow: "issue-to-pr",
    });
    expect(parseFlowId("no-slash")).toBeNull();
    expect(workflowIds(pack("1.0.0"))).toEqual([
      "issue-to-pr",
      "bugfix-fast",
      "parallel-feature",
      "subtask",
      "recursive-decompose",
    ]);
  });

  it("picks the workflow by id or by its place in the pack", () => {
    const doc = pack("1.1.1");
    const byId = liteAdapter("bugfix-fast").toGraph(doc, catalog);
    const byIndex = liteAdapter(1).toGraph(doc, catalog);
    expect(byId).toEqual(byIndex);
    expect(byId.id).toBe("reference/bugfix-fast");
    expect(byId.version).toBe("1.1.0");
    expect(byId.title).toBe(doc.workflows[1]!.title);
  });

  it("projects stages to steps and routes to edges", () => {
    const g = liteAdapter("issue-to-pr").toGraph(pack("1.1.1"), catalog);
    expect(g.source).toBe("lite");
    expect(g.entry).toBe("clarify");
    expect(g.stepsPointer).toBe("/workflows/0/stages");
    expect(g.limitsPointer).toBe("/workflows/0/limits");
    expect(g.cyclesAllowed).toBe(true);
    expect(g.nodes.map((n) => [n.id, n.kind, n.action, n.role])).toEqual([
      ["clarify", "action", "work", "planner"],
      ["plan", "action", "work", "planner"],
      ["implement", "action", "work", "implementer"],
      ["verify", "action", "verify", "tester"],
      ["repair", "action", "work", "repairer"],
      ["review", "action", "review", "reviewer"],
      ["push", "action", "deliver", "implementer"],
      ["open_pr", "action", "deliver", "implementer"],
      ["merge_local", "action", "deliver", "implementer"],
    ]);
    const clarify = g.nodes[0]!;
    expect(clarify).toMatchObject({
      pointer: "/workflows/0/stages/0",
      title: "Clarify the request",
      retry: { max: 1 },
      routedOutcomes: ["pass", "fail", "exhausted"],
    });
    expect(clarify.params).toBeUndefined();
    expect(g.edges.filter((e) => e.from === "clarify")).toEqual([
      { from: "clarify", to: "plan", kind: "on", label: "pass", target: "goto" },
      { from: "clarify", to: "clarify", kind: "on", label: "fail", target: "retry" },
      { from: "clarify", to: END, kind: "on", label: "exhausted", target: "escalate" },
    ]);
    expect(g.edges.filter((e) => e.from === "push")).toContainEqual({
      from: "push",
      to: "merge_local",
      kind: "on",
      label: "denied",
      target: "goto",
    });
    expect(g.edges.filter((e) => e.from === "open_pr")[0]).toEqual({
      from: "open_pr",
      to: END,
      kind: "on",
      label: "pass",
      target: "complete",
    });
    expect(g.limits).toEqual({
      max_total_steps: 40,
      max_loops: 4,
      run_ttl_ms: 86400000,
      step_ttl_ms: 7200000,
      wait_ttl_ms: 1800000,
      suspension_ttl_ms: 1800000,
    });
  });

  it("maps a fan-out's children to calls within the pack", () => {
    const g = liteAdapter("parallel-feature").toGraph(pack("1.0.0"), catalog);
    expect(g.calls).toEqual([
      { flow: "reference/subtask", nodeId: "delegate" },
      { flow: "reference/subtask", nodeId: "delegate" },
    ]);
    const delegate = g.nodes.find((n) => n.id === "delegate");
    expect(delegate?.routedOutcomes).toEqual(["pass", "fail", "depth_limit"]);
    const ranged = changed("1.0.0", (p) => {
      p.workflows[2]!.stages[1]!.spawn![0]!.version = "^1.0";
    });
    expect(liteAdapter("parallel-feature").toGraph(ranged, catalog).calls[0]).toEqual({
      flow: "reference/subtask",
      range: "^1.0",
      nodeId: "delegate",
    });
  });

  it("gives an empty graph for a workflow the pack does not have", () => {
    const g = liteAdapter("nope").toGraph(pack("1.1.1"), catalog);
    expect(g.nodes).toEqual([]);
    expect(g.entry).toBeNull();
    expect(g.id).toBe("reference/nope");
  });
});

describe("the Lite catalog as an action catalog", () => {
  it("makes each stage kind an action with its outcomes, at level 0", () => {
    expect(catalog.source).toBe("lite");
    expect(catalog.origin).toBe("stub");
    expect(catalog.actions.map((a) => [a.id, a.level, a.outcomes])).toEqual([
      ["work", 0, ["pass", "fail", "revise", "blocked", "exhausted"]],
      ["verify", 0, ["pass", "fail", "revise", "blocked", "exhausted"]],
      ["review", 0, ["pass", "fail", "revise", "blocked", "exhausted", "review_approval_unknown"]],
      ["fanout", 0, ["pass", "fail", "depth_limit"]],
      [
        "deliver",
        0,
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
    expect(catalog.engine?.current).toBe(2);
    expect(catalog.engine?.features["kind:action"]).toBe(1);
    expect(catalog.engine?.features["stage_kind:deliver"]).toBe(1);
    expect(catalog.engine?.features["field:WorkflowDef.changelog"]).toBe(2);
  });
});

describe("engine", () => {
  it("works out the engine each workflow needs from the features it uses", () => {
    const doc = pack("1.1.1");
    const need = (wf: string) => requiredEngine(liteAdapter(wf).toGraph(doc, catalog), catalog);
    expect(need("issue-to-pr")).toEqual({ version: 2, because: ["field:WorkflowDef.changelog"] });
    expect(need("bugfix-fast")?.version).toBe(1);
    const g = liteAdapter("issue-to-pr").toGraph(doc, catalog);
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
    expect(issues[0]?.message).toContain("field:WorkflowDef.changelog");
    expect(validatePack(packText["1.1.0"], { catalog, engine: 1 })).toEqual([]);
  });

  it("needs no declaration while the pack format has none", () => {
    expect(validatePack(packText["1.1.1"], { catalog })).toEqual([]);
  });
});

describe("validation", () => {
  for (const v of ["1.0.0", "1.1.0", "1.1.1"] as const) {
    it(`passes reference@${v}, as tamma-brain does`, () => {
      expect(validatePack(packText[v], { catalog })).toEqual([]);
    });
  }

  it("validates one workflow through the shared validateText", () => {
    const r = validateText(liteAdapter("bugfix-fast"), packText["1.1.1"], { catalog });
    expect(r.issues).toEqual([]);
    expect(r.graph?.id).toBe("reference/bugfix-fast");
  });

  it("reports a problem in one workflow once, at its line", () => {
    const t = text(
      changed("1.1.1", (p) => {
        p.workflows[1]!.stages[0]!.on_exhausted = { goto: "nowhere" };
      }),
    );
    const issues = validatePack(t, { catalog });
    expect(issues.map((i) => [i.code, i.nodeId])).toEqual([["unknown-target", "reproduce"]]);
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
});
