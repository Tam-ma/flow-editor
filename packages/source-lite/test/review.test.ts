// Regressions for the review of PR #4.
import { checkSchema, END, stableStringify } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  type LitePack,
  liteAdapter,
  liteCatalog,
  pinnedContract,
  setStageField,
  validatePack,
  writePack,
} from "../src/index.ts";
import { changed, pack, packText, text } from "./helpers.ts";

const catalog = liteCatalog(pinnedContract);
const errors = (t: string, cat = catalog) =>
  validatePack(t, { catalog: cat }).filter((i) => i.severity === "error");
const adapter = liteAdapter(0);
const ed = adapter.editor!;
const parse = (t: string): LitePack => {
  const { doc } = adapter.parse(t);
  if (doc === null) throw new Error("not a pack");
  return doc;
};

describe("a malformed workflow", () => {
  it("is reported where it is, whatever else the pack holds", () => {
    for (const bad of [null, 7, "x", []]) {
      const t = text(
        changed("1.1.1", (p) => {
          (p.workflows as unknown[]).push(bad);
        }),
      );
      expect(errors(t).map((i) => [i.code, i.pointer])).toEqual([["schema", "/workflows/2"]]);
      // The app checks one workflow at a time: it must not hide the broken one either.
      const one = adapter.validateSource(parse(t), { catalog });
      expect(one.map((i) => i.pointer)).toContain("/workflows/2");
    }
  });
});

describe("workflows and stages with one id", () => {
  const twins = changed("1.1.1", (p) => {
    p.workflows[1]!.workflow_id = p.workflows[0]!.workflow_id;
  });

  it("edits the workflow the editor is for, by its index", () => {
    const e = liteAdapter(1).editor!;
    const next = e.setField(twins, ["title"], "Second");
    expect(next.workflows.map((w) => w.title)).toEqual([twins.workflows[0]!.title, "Second"]);
    const step = e.setStepField(twins, "fix", ["title"], "Fixed");
    expect(step.workflows[0]).toEqual(twins.workflows[0]);
    expect(e.renameStep(twins, "fix", "patch").workflows[0]).toEqual(twins.workflows[0]);
  });

  it("refuses an id two workflows have", () => {
    const e = liteAdapter("issue-to-pr").editor!;
    expect(() => e.setField(twins, ["title"], "x")).toThrow(/issue-to-pr.*2 workflows/);
  });

  it("refuses an id two stages have", () => {
    const doc = changed("1.1.1", (p) => {
      p.workflows[0]!.stages[1]!.stage_id = "clarify";
    });
    expect(() => ed.setStepField(doc, "clarify", ["title"], "x")).toThrow(/clarify.*2 stages/);
    expect(() => ed.removeStep(doc, "clarify")).toThrow(/clarify.*2 stages/);
  });

  it("reads and refuses, without crashing, a workflow whose stages are not a list", () => {
    const doc = changed("1.1.1", (p) => {
      (p.workflows[0] as unknown as Record<string, unknown>).stages = null;
      (p.workflows as unknown[]).push(null);
    });
    expect(ed.stepIds(doc)).toEqual([]);
    expect(ed.step(doc, "clarify")).toBeUndefined();
    expect(() => ed.setStepField(doc, "clarify", ["title"], "x")).toThrow(/no stage clarify/);
  });
});

describe("routes to a stage that is not there", () => {
  it("never read as the end of the flow", () => {
    const t = text(
      changed("1.1.1", (p) => {
        p.workflows[0]!.stages[1]!.on_exhausted = { goto: END };
      }),
    );
    expect(errors(t).map((i) => [i.code, i.pointer])).toEqual([
      ["unknown-target", "/workflows/0/stages/1"],
    ]);
    const g = adapter.toGraph(parse(t), catalog);
    expect(g.edges.find((e) => e.from === "plan" && e.label === "exhausted")?.to).not.toBe(END);
  });
});

describe("a checkout's bounds", () => {
  it("hold each stage kind to its own", () => {
    const c = structuredClone(pinnedContract.catalog);
    c.floors.push({ path: "workflows[].stages[kind=work].max_retries", max: 0 });
    c.floors.push({ path: "workflows[].stages[kind=verify].exact_calls", max_items: 0 });
    const issues = errors(packText["1.1.1"], liteCatalog({ ...pinnedContract, catalog: c }));
    const at = new Set(issues.map((i) => i.pointer));
    expect(issues.every((i) => i.code === "loosened-floor")).toBe(true);
    for (const [w, flow] of pack("1.1.1").workflows.entries()) {
      for (const [s, st] of flow.stages.entries()) {
        const retries = `/workflows/${w}/stages/${s}/max_retries`;
        expect(at.has(retries), retries).toBe(st.kind === "work" && st.max_retries > 0);
        const calls = `/workflows/${w}/stages/${s}/exact_calls`;
        expect(at.has(calls), calls).toBe(st.kind === "verify" && !!st.exact_calls?.length);
      }
    }
  });

  it("hold a stage field the editor has no rule of its own for", () => {
    const c = structuredClone(pinnedContract.catalog);
    c.floors.push({ path: "workflows[].stages[].title", max_chars: 3 });
    const issues = errors(packText["1.1.1"], liteCatalog({ ...pinnedContract, catalog: c }));
    expect(issues[0]).toMatchObject({
      code: "loosened-floor",
      pointer: "/workflows/0/stages/0/title",
    });
  });

  it("fail the pack when its schema cannot be used", () => {
    const schema = structuredClone(pinnedContract.schema) as {
      definitions: { WorkflowDef: { properties: Record<string, unknown> } };
    };
    schema.definitions.WorkflowDef.properties.stages = { $ref: "#/definitions/Nope" };
    const issues = errors(packText["1.1.1"], liteCatalog({ ...pinnedContract, schema }));
    expect(issues.map((i) => i.code)).toEqual(["schema"]);
    expect(checkSchema(schema, {})[0]?.severity).toBe("error");
  });
});

describe("the bump a workflow needs", () => {
  it("compares it with itself, wherever it is in the list", () => {
    const before = pack("1.1.1");
    const after = changed("1.1.1", (p) => {
      p.workflows.reverse();
    });
    for (const i of [0, 1]) {
      expect(liteAdapter(i).requiredBump?.(before, after, catalog).bump).toBe("none");
    }
    const inserted = changed("1.1.1", (p) => {
      p.workflows.unshift({ ...structuredClone(p.workflows[0]!), workflow_id: "first" });
    });
    expect(liteAdapter(0).requiredBump?.(before, inserted, catalog)).toEqual({
      bump: "minor",
      reasons: ["added"],
    });
    expect(liteAdapter(1).requiredBump?.(before, inserted, catalog).bump).toBe("none");
  });
});

describe("a version number above u32", () => {
  it("is one Lite reads, and one above u64 is refused at the workflow's version", () => {
    const at = (v: string) =>
      text(
        changed("1.1.1", (p) => {
          p.workflows[1]!.version = v;
        }),
      );
    expect(errors(at("1.4294967296.0"))).toEqual([]);
    expect(errors(at("1.9007199254740993.0"))).toEqual([]);
    expect(errors(at("1.18446744073709551616.0")).map((i) => i.pointer)).toEqual([
      "/workflows/1/version",
    ]);
  });
});

describe("what an edit writes", () => {
  // Numbers JavaScript cannot hold or would write another way, an escape, and odd spacing.
  const odd = packText["1.1.1"]
    .replace('"pass_at": 0.7', '"pass_at": 1.0')
    .replace('"revise_at": 0.4', '"revise_at": 4e-1')
    .replace(/"max_loops": \d+/, '"max_loops": 9007199254740993')
    .replace('"title": "Plan', '"title":   "\\u0050lan')
    .replace('"lint_pass": true', '"lint_pass" : true');
  const token = /9007199254740993|"pass_at": 1\.0|4e-1|\\u0050lan|"lint_pass" : true/g;
  const tokens = (t: string) => (t.match(token) ?? []).sort();

  it("has the numbers and spacing this test is about", () => {
    expect(tokens(odd)).toHaveLength(5);
    expect(adapter.serialize(parse(odd))).toBe(odd);
  });

  it("changes only the field that was set", () => {
    const next = ed.setStepField(parse(odd), "clarify", ["max_retries"], 2);
    expect(adapter.serialize(next)).toBe(odd.replace('"max_retries": 1', '"max_retries": 2'));
    const title = ed.setField(parse(odd), ["title"], "New title");
    const old = JSON.stringify(pack("1.1.1").workflows[0]!.title);
    expect(adapter.serialize(title)).toBe(odd.replace(`"title": ${old}`, '"title": "New title"'));
  });

  it("keeps every untouched value through each kind of edit", () => {
    const doc = parse(odd);
    const steps: [string, LitePack][] = [
      ["add", ed.addStep(doc, ed.newStep("action", "triage", catalog), "clarify")],
      ["remove", ed.removeStep(doc, "merge_local")],
      ["move", ed.moveStep(doc, "verify", 0)],
      ["rename", ed.renameStep(doc, "plan", "design")],
      ["connect", ed.connect(doc, "plan", "on:exhausted", "clarify")],
      ["connect a new route", ed.connect(doc, "verify", "on:exhausted", "clarify")],
      ["set", ed.setField(doc, ["limits", "max_total_steps"], 7)],
      ["remove a field", ed.setStepField(doc, "clarify", ["acceptance_checks"], undefined)],
    ];
    for (const [name, next] of steps) {
      const out = adapter.serialize(next);
      expect(tokens(out), name).toEqual(tokens(odd));
      expect(stableStringify(JSON.parse(out)), name).toBe(stableStringify(next));
      // Writing it changes lines near the edit, not the file.
      const before = new Set(odd.split("\n"));
      const fresh = out.split("\n").filter((l) => !before.has(l));
      expect(fresh.length, name).toBeLessThan(15);
      // A second edit starts from what the first wrote, or from the document it gave.
      expect(tokens(adapter.serialize(ed.setField(next, ["title"], "Again"))), name).toEqual(
        tokens(odd),
      );
    }
    const copy = adapter.serialize(ed.duplicate(doc, "copy"));
    expect(copy.startsWith(odd.slice(0, odd.lastIndexOf("}", odd.lastIndexOf("]")) + 1))).toBe(
      true,
    );
    expect(tokens(copy)).toHaveLength(10);
  });

  it("puts a removed field's neighbours back as they were", () => {
    const doc = parse(odd);
    const added = ed.connect(doc, "verify", "on:exhausted", "clarify");
    const back = ed.setStepField(added, "verify", ["on_exhausted"], undefined);
    expect(adapter.serialize(back)).toBe(odd);
    const there = ed.moveStep(doc, "verify", 0);
    const at = ed.stepIds(doc).indexOf("verify");
    expect(adapter.serialize(ed.moveStep(there, "verify", at))).toBe(odd);
  });

  it("keeps numbers inside a value the inspector gives back whole", () => {
    const t = packText["1.1.0"].replace(/"max_turns": \d+/, '"max_turns": 30.0');
    expect(t).toContain("30.0");
    const doc = parse(t);
    const s = doc.workflows[0]!.stages.find((x) => x.exact_calls?.some((c) => c.max_turns === 30))!;
    const calls = JSON.parse(JSON.stringify(s.exact_calls)) as { allowed_tools?: string[] }[];
    calls.find((c) => c.allowed_tools)!.allowed_tools!.push("extra_tool");
    const out = adapter.serialize(ed.setStepField(doc, s.stage_id, ["exact_calls"], calls));
    expect(out).toContain('"max_turns": 30.0');
    expect(out).toContain('"extra_tool"');
  });

  it("refuses a new number it could not write exactly", () => {
    expect(() => ed.setField(parse(odd), ["limits", "max_total_steps"], 2 ** 53)).toThrow(
      /exactly/,
    );
    // One that was there stays, as it was written.
    const same = ed.setField(
      parse(odd),
      ["limits"],
      structuredClone(parse(odd).workflows[0]!.limits),
    );
    expect(adapter.serialize(same)).toBe(odd);
  });

  it("keeps the file's own bytes: escapes, line endings and a byte-order mark", () => {
    const first = packText["1.0.0"];
    const edited = ed.setField(parse(first), ["title"], "T");
    expect(first).toContain("\\u00b7");
    expect(adapter.serialize(edited).split("\\u00b7")).toHaveLength(first.split("\\u00b7").length);
    const crlf = `\uFEFF${odd.replace(/\n/g, "\r\n")}`;
    const out = writePack(crlf, ed.setStepField(parse(crlf), "clarify", ["max_retries"], 2));
    expect(out).toBe(crlf.replace('"max_retries": 1', '"max_retries": 2'));
  });

  it("is the same for a document that was not read by the adapter", () => {
    const plain = setStageField(JSON.parse(odd), "issue-to-pr", "clarify", ["max_retries"], 2);
    expect(writePack(odd, plain)).toBe(odd.replace('"max_retries": 1', '"max_retries": 2'));
    expect(adapter.serialize(pack("1.1.1"))).toBe(text(pack("1.1.1")));
  });

  it("keeps a minified file minified", () => {
    const min = JSON.stringify(pack("1.1.1"));
    const out = adapter.serialize(ed.connect(parse(min), "verify", "on:exhausted", "clarify"));
    expect(out).not.toContain("\n");
    expect(out).toContain('"on_exhausted":{"goto":"clarify"}');
  });
});
