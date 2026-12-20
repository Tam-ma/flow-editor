import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { END, validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { type DesktopDoc, desktopAdapter, desktopCatalog } from "../src/index.ts";

const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../fixtures/flows/${name}`, import.meta.url)), "utf8");
const discover = fixture("project.repos.discover/1.0.0.json");
const sample = fixture("project.review.sample/1.2.0.json");
// The format-2 stub needs engine 2, which Desktop does not run yet: check against it explicitly.
const ctx = { catalog: desktopCatalog, engine: 2 };

function edited(text: string, change: (doc: DesktopDoc) => void): string {
  const doc = JSON.parse(text) as DesktopDoc;
  change(doc);
  return desktopAdapter.serialize(doc);
}

describe("format 1 (#947, semver and requires.engine)", () => {
  it("parses the shipped definition and writes it back byte for byte", () => {
    const parsed = desktopAdapter.parse(discover);
    expect(parsed.issues).toEqual([]);
    expect(desktopAdapter.serialize(parsed.doc as DesktopDoc)).toBe(discover);
  });

  it("projects a linear graph", () => {
    const doc = desktopAdapter.parse(discover).doc as DesktopDoc;
    const g = desktopAdapter.toGraph(doc, desktopCatalog);
    expect(g.version).toBe("1.0.0");
    expect(g.requires).toEqual({ engine: ">=1", pointer: "/requires/engine" });
    expect(g.entry).toBe("find");
    expect(g.nodes.map((n) => [n.id, n.action, n.pointer])).toEqual([
      ["find", "repos.find", "/stages/0"],
      ["record", "repos.record", "/stages/1"],
      ["report", "repos.report", "/stages/2"],
    ]);
    expect(g.edges).toEqual([
      { from: "find", to: "record", kind: "next" },
      { from: "record", to: "report", kind: "next" },
      { from: "report", to: END, kind: "next" },
    ]);
    expect(g.triggers).toEqual([
      "chat-request",
      "person-request",
      "project-added",
      "project-opened",
    ]);
    expect(g.expectedOutcomes).toEqual([
      { outcome: "changed", pointer: "/triggers/project-opened/outcomes/0" },
      { outcome: "unchanged", pointer: "/triggers/project-opened/outcomes/1" },
    ]);
  });

  it("validates clean", () => {
    expect(validateText(desktopAdapter, discover, ctx).issues).toEqual([]);
  });

  it("refuses a step that loosens a code floor, with its line", () => {
    const text = edited(discover, (d) => {
      (d.stages[0] as unknown as { params: Record<string, unknown> }).params.max_depth = 7;
    });
    const { issues } = validateText(desktopAdapter, text, ctx);
    expect(issues.map((i) => i.code)).toEqual(["loosened-floor"]);
    expect(issues[0]?.pointer).toBe("/stages/0/params/max_depth");
    expect(issues[0]?.line).toBe(30);
  });

  it("reports an action that is not in the catalog", () => {
    const text = edited(discover, (d) => {
      (d.stages[2] as unknown as { action: string }).action = "repos.vanish";
    });
    expect(validateText(desktopAdapter, text, ctx).issues.map((i) => i.code)).toEqual([
      "unknown-action",
    ]);
  });

  it("reports parameters the action does not take", () => {
    const text = edited(discover, (d) => {
      (d.stages[1] as unknown as { params: Record<string, unknown> }).params = {
        on_gone: "explode",
      };
    });
    const { issues } = validateText(desktopAdapter, text, ctx);
    expect(issues.map((i) => i.code)).toEqual(["bad-params"]);
    expect(issues[0]?.pointer).toBe("/stages/1/params/on_gone");
  });

  it("reports schema errors and duplicate step ids", () => {
    const text = edited(discover, (d) => {
      (d as unknown as Record<string, unknown>).bogus = 1;
      (d.stages[1] as unknown as { stage_id: string }).stage_id = "find";
    });
    const codes = validateText(desktopAdapter, text, ctx).issues.map((i) => i.code);
    expect(codes).toContain("schema");
    expect(codes).toContain("duplicate-step");
  });

  it("reports a trigger outcome the flow cannot end with", () => {
    const text = edited(discover, (d) => {
      d.triggers["project-opened"]!.outcomes = ["changed", "teleported"];
    });
    const { issues } = validateText(desktopAdapter, text, ctx);
    expect(issues.map((i) => i.code)).toEqual(["missing-outcome"]);
    expect(issues[0]?.pointer).toBe("/triggers/project-opened/outcomes/1");
  });

  it("reports text that is not JSON without throwing", () => {
    const { issues, graph } = validateText(desktopAdapter, '{ "id": ', ctx);
    expect(graph).toBeNull();
    expect(issues.map((i) => i.code)).toEqual(["parse"]);
    expect(issues[0]?.line).toBe(1);
  });

  it("applies the version rules against the shipped text", () => {
    const changed = edited(discover, (d) => {
      (d.stages[0] as unknown as { params: Record<string, unknown> }).params.max_depth = 2;
    });
    const same = validateText(desktopAdapter, changed, { ...ctx, shipped: discover });
    expect(same.issues.map((i) => i.code)).toEqual(["version-bump"]);
    const bumped = edited(changed, (d) => {
      d.version = "1.0.1";
    });
    expect(validateText(desktopAdapter, bumped, { ...ctx, shipped: discover }).issues).toEqual([]);
  });
});

describe("format 2 (stub of #962)", () => {
  const known = new Map([["project.repos.discover", ["1.0.0"]]]);

  it("validates the sample using every step kind", () => {
    const { issues } = validateText(desktopAdapter, sample, { ...ctx, knownFlows: known });
    expect(issues).toEqual([]);
  });

  it("projects every route as an edge", () => {
    const doc = desktopAdapter.parse(sample).doc as DesktopDoc;
    const g = desktopAdapter.toGraph(doc, desktopCatalog);
    const e = (from: string) =>
      g.edges
        .filter((x) => x.from === from)
        .map((x) => `${x.kind}${x.label ? `:${x.label}` : ""}>${x.to}`);
    expect(g.version).toBe("1.2.0");
    expect(e("find")).toEqual(["on:failed>rejected", "next>any"]);
    expect(e("any")).toEqual(["case:steps.find.output.count > 0>discover", "else>rejected"]);
    expect(e("discover")).toEqual(["next>record"]);
    expect(e("record")).toEqual(["next>again"]);
    expect(e("again")).toEqual(["body>report", "next>settle"]);
    expect(e("report")).toEqual(["next>again"]);
    expect(e("settle")).toEqual(["next>ask"]);
    expect(e("ask")).toEqual(["approved>approved", "rejected>rejected"]);
    expect(e("approved")).toEqual([]);
    expect(g.calls).toEqual([{ flow: "project.repos.discover", range: "^1", nodeId: "discover" }]);
    const find = g.nodes.find((n) => n.id === "find");
    expect(find?.retry).toEqual({ max: 2 });
    expect(find?.routedOutcomes).toEqual(["failed"]);
    expect(g.params.depth?.default).toBe(3);
    expect(g.limits).toEqual({ max_steps: 50 });
  });

  it("wait with on_timeout routes both ways", () => {
    const text = edited(sample, (d) => {
      (d.stages[6] as Record<string, unknown>).on_timeout = "rejected";
    });
    const g = desktopAdapter.toGraph(desktopAdapter.parse(text).doc as DesktopDoc, desktopCatalog);
    expect(g.edges.filter((x) => x.from === "settle").map((x) => `${x.kind}>${x.to}`)).toEqual([
      "timeout>rejected",
      "next>ask",
    ]);
  });

  it("refuses an integer version in either format", () => {
    for (const text of [sample, discover]) {
      const bad = edited(text, (d) => {
        (d as { version: unknown }).version = 3;
      });
      const codes = validateText(desktopAdapter, bad, ctx).issues.map((i) => i.code);
      expect(codes).toEqual(["schema"]);
    }
  });

  it("refuses a parallel step: the Desktop engine runs none", () => {
    const text = edited(sample, (d) => {
      d.stages.splice(2, 0, {
        kind: "parallel",
        stage_id: "fan",
        branches: ["discover", "record"],
        join: "meet",
      } as never);
    });
    const codes = validateText(desktopAdapter, text, ctx).issues.map((i) => i.code);
    expect(codes).toContain("unsupported-kind");
  });

  it("reports a step using format-2 features without format 2", () => {
    const text = edited(discover, (d) => {
      d.stages.push({ kind: "outcome", stage_id: "done", outcome: "changed" } as never);
    });
    const codes = validateText(desktopAdapter, text, ctx).issues.map((i) => i.code);
    expect(codes).toContain("format");
  });

  it("checks a loop bound against the flow floor", () => {
    const text = edited(sample, (d) => {
      (d.stages[4] as Record<string, unknown>).max_iterations = 50;
    });
    const { issues } = validateText(desktopAdapter, text, { ...ctx, knownFlows: known });
    expect(issues.map((i) => [i.code, i.pointer])).toEqual([
      ["loosened-floor", "/stages/4/max_iterations"],
    ]);
  });

  it("reports a call to an unknown flow or one outside its pinned range", () => {
    const text = edited(sample, (d) => {
      (d.stages[2] as Record<string, unknown>).range = "^2";
    });
    expect(
      validateText(desktopAdapter, text, { ...ctx, knownFlows: known }).issues.map((i) => i.code),
    ).toEqual(["unsatisfied-range"]);
  });
});

describe("engine requirement (stub table)", () => {
  it("refuses a format-2 flow declaring an engine too old for its features", () => {
    const text = edited(sample, (d) => {
      d.requires = { engine: ">=1" };
    });
    const known = new Map([["project.repos.discover", ["1.0.0"]]]);
    const { issues } = validateText(desktopAdapter, text, { ...ctx, knownFlows: known });
    expect(issues.map((i) => [i.code, i.pointer])).toEqual([
      ["engine-too-low", "/requires/engine"],
    ]);
  });
});
