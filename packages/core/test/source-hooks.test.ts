// What a source with its own rules (Lite) needs from the core: bounds on lists and text, a limits
// object that is not at /limits, cycles the source bounds at run time, draft-07 schemas, and its
// own version rules in place of the shared ones.
import { describe, expect, it } from "vitest";
import {
  type ActionCatalog,
  checkBound,
  checkFloors,
  checkGraph,
  checkSchema,
  END,
  type Floor,
  type FlowGraph,
  type SourceAdapter,
  validateText,
} from "../src/index.ts";
import { catalog, graph, next, node } from "./helpers.ts";

const codes = (issues: { code: string }[]) => issues.map((i) => i.code);

describe("checkBound", () => {
  const at = "/x";

  it("keeps the number rules it had", () => {
    const f: Floor = { param: "n", min: 1, max: 10 };
    expect(checkBound(f, 5, at, "n")).toBeNull();
    expect(checkBound(f, 11, at, "n")?.message).toContain("10");
    expect(checkBound(f, 0, at, "n")?.message).toContain("1");
    expect(checkBound(f, "five", at, "n")?.code).toBe("loosened-floor");
  });

  it("lets zero through where zero means unbounded", () => {
    const f: Floor = { param: "run_ttl_ms", min: 60000, max: 172800000, zero: "unbounded" };
    expect(checkBound(f, 0, at, "run_ttl_ms")).toBeNull();
    expect(checkBound(f, 59999, at, "run_ttl_ms")?.code).toBe("loosened-floor");
    expect(checkBound({ ...f, zero: undefined }, 0, at, "run_ttl_ms")?.code).toBe("loosened-floor");
  });

  it("counts the items of a list", () => {
    const f: Floor = { param: "spawn", minItems: 1, maxItems: 2 };
    expect(checkBound(f, ["a"], at, "spawn")).toBeNull();
    const many = checkBound(f, ["a", "b", "c"], at, "spawn");
    expect(many?.code).toBe("loosened-floor");
    expect(many?.message).toContain("3 items");
    expect(many?.message).toContain("The most the app allows is 2.");
    expect(checkBound(f, [], at, "spawn")?.message).toContain("The least the app allows is 1.");
    expect(checkBound(f, "a", at, "spawn")?.message).toContain("must be a list");
  });

  it("counts the characters of text, and its bytes where the bound is in bytes", () => {
    const f: Floor = { param: "template", minChars: 1, maxChars: 3 };
    expect(checkBound(f, "abc", at, "template")).toBeNull();
    expect(checkBound(f, "", at, "template")?.message).toContain(
      "The least the app allows is 1 character.",
    );
    expect(checkBound(f, "abcd", at, "template")?.message).toContain(
      "The most the app allows is 3 characters.",
    );
    // Characters as people count them, not UTF-16 units.
    expect(checkBound(f, "a😀c", at, "template")).toBeNull();
    const bytes: Floor = { param: "label", minBytes: 1, maxBytes: 4 };
    expect(checkBound(bytes, "abcd", at, "label")).toBeNull();
    expect(checkBound(bytes, "ab·", at, "label")).toBeNull(); // · is two bytes
    expect(checkBound(bytes, "abc·", at, "label")?.message).toContain("5 bytes");
    expect(checkBound(f, 3, at, "template")?.message).toContain("must be text");
  });

  it("checks the characters text may use, as the catalog writes them", () => {
    const f: Floor = { param: "id", minChars: 1, chars: "A-Z a-z 0-9 - _ . :" };
    expect(checkBound(f, "issue-to_pr.v1:a", at, "id")).toBeNull();
    const bad = checkBound(f, "issue to pr", at, "id");
    expect(bad?.code).toBe("loosened-floor");
    expect(bad?.message).toContain('" "');
    const calls: Floor = { param: "tool", chars: "A-Z a-z 0-9 -_.:/#" };
    expect(checkBound(calls, "mcp/server#tool", at, "tool")).toBeNull();
    expect(checkBound(calls, "rm -rf", at, "tool")?.code).toBe("loosened-floor");
  });

  it("refuses a missing value", () => {
    expect(checkBound({ param: "n", max: 1 }, undefined, at, "n")?.code).toBe("loosened-floor");
  });
});

describe("checkFloors with a source's limits object", () => {
  it("points into the limits where the source keeps them", () => {
    const c: ActionCatalog = {
      ...catalog,
      flowFloors: [{ param: "run_ttl_ms", min: 60000, max: 172800000, zero: "unbounded" }],
    };
    const g = graph([node("a")], [next("a", END)], {
      limits: { run_ttl_ms: 10 },
      limitsPointer: "/workflows/1/limits",
    });
    const issues = checkFloors(g, c);
    expect(codes(issues)).toEqual(["loosened-floor"]);
    expect(issues[0]?.pointer).toBe("/workflows/1/limits/run_ttl_ms");
    g.limits.run_ttl_ms = 0;
    expect(checkFloors(g, c)).toEqual([]);
  });
});

describe("cycles a source bounds at run time", () => {
  const cyclic = (extra: Partial<FlowGraph> = {}) =>
    graph(
      [node("a"), node("b")],
      [next("a", "b"), { from: "b", to: "a", kind: "on", label: "failed" }, next("b", END)],
      extra,
    );

  it("are refused by default", () => {
    expect(codes(checkGraph(cyclic(), { catalog }))).toContain("unbounded-cycle");
  });

  it("are allowed when the source says its runs bound them", () => {
    expect(codes(checkGraph(cyclic({ cyclesAllowed: true }), { catalog }))).not.toContain(
      "unbounded-cycle",
    );
  });
});

describe("checkSchema with a draft-07 schema", () => {
  const schema = {
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object",
    required: ["n"],
    properties: { n: { type: "integer", format: "uint8", minimum: 0 } },
    definitions: { unused: { type: "string", format: "float" } },
    additionalProperties: false,
  };

  it("reads it, and ignores formats it has no rule for", () => {
    expect(checkSchema(schema, { n: 3 })).toEqual([]);
    expect(checkSchema(schema, { n: -1 })[0]?.pointer).toBe("/n");
    expect(checkSchema(schema, { n: 1, x: 1 })[0]?.message).toContain('"x"');
  });
});

describe("a source's own version rules", () => {
  interface Doc {
    version: string;
    body: string;
  }
  const make = (hooks: Partial<SourceAdapter<Doc>>): SourceAdapter<Doc> => ({
    source: "lite",
    displayName: "Test",
    parse: (text) => ({ doc: JSON.parse(text) as Doc, issues: [] }),
    serialize: (doc) => JSON.stringify(doc),
    toGraph: (doc) => graph([node("a")], [next("a", END)], { version: doc.version }),
    validateSource: () => [],
    canonical: (doc) => ({ body: doc.body }),
    ...hooks,
  });
  const text = (version: string, body: string) => JSON.stringify({ version, body });

  it("use the shared rules when the source has none", () => {
    const r = validateText(make({}), text("1.0.0", "b"), {
      catalog,
      shipped: text("1.0.0", "a"),
    });
    expect(codes(r.issues)).toEqual(["version-bump"]);
  });

  it("replace the shared rules when the source has them", () => {
    const seen: [string, string][] = [];
    const adapter = make({
      checkVersion(doc, shipped) {
        seen.push([shipped.body, doc.body]);
        return [{ code: "version-bump", severity: "warning", message: "own rule", pointer: "" }];
      },
    });
    const r = validateText(adapter, text("1.0.0", "b"), { catalog, shipped: text("1.0.0", "a") });
    expect(seen).toEqual([["a", "b"]]);
    expect(r.issues.map((i) => i.message)).toEqual(["own rule"]);
  });

  it("check the engine a flow declares, when the source does that itself", () => {
    const engined = {
      ...catalog,
      engine: { baseline: 1, current: 3, features: { "kind:action": 1, "field:new": 3 } },
    };
    const at = (engine: string | undefined, own: boolean) => {
      const adapter = make({
        toGraph: (doc) =>
          graph([node("a")], [next("a", END)], {
            version: doc.version,
            features: ["field:new"],
            requires: { ...(engine ? { engine } : {}), pointer: "/requires/engine" },
          }),
        ...(own ? { checksRequires: true } : {}),
      });
      return codes(validateText(adapter, text("1.0.0", "a"), { catalog: engined }).issues);
    };
    for (const engine of [undefined, ">=2", "3"]) {
      expect(at(engine, false), engine).toEqual(["engine-too-low"]);
      expect(at(engine, true), engine).toEqual([]);
    }
    // A flow that needs a newer engine is refused either way.
    expect(at(">=4", true)).toEqual(["needs-newer-engine"]);
  });
});

describe("a schema that cannot be used", () => {
  const broken = { title: "broken in a test", $ref: "#/definitions/Nope" };

  it("fails the check instead of passing it with a warning", () => {
    for (const $schema of [undefined, "http://json-schema.org/draft-07/schema#"]) {
      const schema = { ...broken, ...($schema ? { $schema } : {}) };
      expect(checkSchema(schema, {}, "/at")).toMatchObject([
        { code: "schema", severity: "error", pointer: "/at" },
      ]);
    }
  });
});
