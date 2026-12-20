import { describe, expect, it } from "vitest";
import { checkVersion, contractOf, END, requiredBump } from "../src/index.ts";
import { catalog, graph, next, node } from "./helpers.ts";

const base = () =>
  graph(
    [node("scan", { params: { max_depth: 3 } }), node("share", { action: "repos.report" })],
    [next("scan", "share"), next("share", END)],
    { params: { depth: { type: "integer", default: 3 } }, triggers: ["person-request"] },
  );

describe("contractOf", () => {
  it("lists inputs, outcomes, step ids and triggers", () => {
    const c = contractOf(base(), catalog);
    expect([...c.inputs]).toEqual([["depth", { type: "integer", required: false }]]);
    expect([...c.outcomes].sort()).toEqual(["changed", "failed", "unchanged"]);
    expect([...c.steps]).toEqual([
      ["scan", "action:repos.find"],
      ["share", "action:repos.report"],
    ]);
    expect(c.triggers).toEqual(["person-request"]);
  });
});

describe("requiredBump", () => {
  const canon = (g: unknown) => JSON.stringify(g);

  it("is none when nothing changed", () => {
    const b = base();
    expect(requiredBump(b, canon(b), base(), canon(b), catalog).bump).toBe("none");
  });

  it("is patch for a parameter value change", () => {
    const a = base();
    const b = base();
    b.nodes[0]!.params = { max_depth: 2 };
    const r = requiredBump(a, canon(a), b, canon(b), catalog);
    expect(r.bump).toBe("patch");
  });

  it("is minor for an added optional input or step", () => {
    const a = base();
    const b = base();
    b.params.extra = { type: "string", default: "x" };
    expect(requiredBump(a, canon(a), b, canon(b), catalog).bump).toBe("minor");
    const c = base();
    c.nodes.push(node("more", { action: "repos.report" }));
    expect(requiredBump(a, canon(a), c, canon(c), catalog).bump).toBe("minor");
  });

  it("is major for a removed or renamed step, a removed outcome, a new required input or a changed action", () => {
    const a = base();
    const renamed = base();
    renamed.nodes[0]!.id = "search";
    const r = requiredBump(a, canon(a), renamed, canon(renamed), catalog);
    expect(r.bump).toBe("major");
    expect(r.reasons.join(" ")).toContain("scan");

    const required = base();
    required.params.must = { type: "string" };
    expect(requiredBump(a, canon(a), required, canon(required), catalog).bump).toBe("major");

    const typeChanged = base();
    typeChanged.params.depth = { type: "string", default: "3" };
    const r3 = requiredBump(a, canon(a), typeChanged, canon(typeChanged), catalog);
    expect(r3.bump).toBe("major");
    // In the words the editor shows a type by everywhere.
    expect(r3.reasons).toContain("input depth changed type from whole number to text");
    const anyType = base();
    anyType.params.depth = { type: "number", default: 3 };
    delete (anyType.params.depth as { type?: string }).type;
    expect(requiredBump(a, canon(a), anyType, canon(anyType), catalog).reasons).toContain(
      "input depth changed type from whole number to any type",
    );

    const actionChanged = base();
    actionChanged.nodes[1]!.action = "repos.find";
    const r2 = requiredBump(a, canon(a), actionChanged, canon(actionChanged), catalog);
    expect(r2.bump).toBe("major");
  });
});

describe("checkVersion", () => {
  const canon = (g: unknown) => JSON.stringify(g);

  it("accepts a new flow at any valid version and reports nothing", () => {
    expect(checkVersion({ graph: base(), canonical: "a" }, undefined, catalog)).toEqual([]);
  });

  it("refuses a bump smaller than the change needs, and says why", () => {
    const shipped = base();
    const edited = base();
    edited.nodes[0]!.id = "search";
    edited.version = "1.1.0";
    const [issue] = checkVersion(
      { graph: edited, canonical: canon(edited) },
      { graph: shipped, canonical: canon(shipped) },
      catalog,
    );
    expect(issue?.code).toBe("version-bump");
    expect(issue?.severity).toBe("error");
    expect(issue?.message).toContain("major");
    expect(issue?.message).toContain("2.0.0");
    expect(issue?.pointer).toBe("/version");
  });

  it("accepts a bump at least as big as needed", () => {
    const shipped = base();
    const edited = base();
    edited.nodes[0]!.params = { max_depth: 2 };
    edited.version = "1.1.0";
    expect(
      checkVersion(
        { graph: edited, canonical: canon(edited) },
        { graph: shipped, canonical: canon(shipped) },
        catalog,
      ),
    ).toEqual([]);
  });

  it("refuses going backwards or reusing a version for different content", () => {
    const shipped = base();
    shipped.version = "1.2.0";
    const same = base();
    same.version = "1.2.0";
    same.nodes[0]!.params = { max_depth: 2 };
    expect(
      checkVersion(
        { graph: same, canonical: canon(same) },
        { graph: shipped, canonical: canon(shipped) },
        catalog,
      ).map((i) => i.code),
    ).toEqual(["version-bump"]);
    const older = base();
    older.version = "1.1.0";
    expect(
      checkVersion(
        { graph: older, canonical: canon(shipped) },
        { graph: shipped, canonical: canon(shipped) },
        catalog,
      ).map((i) => i.code),
    ).toEqual(["version-bump"]);
  });

  it("warns when the version moved but nothing changed", () => {
    const shipped = base();
    const edited = base();
    edited.version = "1.0.1";
    const issues = checkVersion(
      { graph: edited, canonical: canon(shipped) },
      { graph: shipped, canonical: canon(shipped) },
      catalog,
    );
    expect(issues.map((i) => [i.code, i.severity])).toEqual([["version-bump", "warning"]]);
  });
});
