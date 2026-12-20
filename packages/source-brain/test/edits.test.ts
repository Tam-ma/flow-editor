import { END, edgeHandles } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { type BrainFlow, kindOf, toGraph, writeFlow } from "../src/index.ts";
import { adapter, build, catalog, issuesOf, step } from "./helpers.ts";

const editor = adapter.editor!;
const open = (text = build) => adapter.parse(text).doc as BrainFlow;
/** The lines an edit took out of and put into the text. */
function diff(doc: BrainFlow, from = build) {
  const a = from.split("\n");
  const b = adapter.serialize(doc).split("\n");
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  return { out: a.slice(start, a.length - end), in: b.slice(start, b.length - end) };
}
const trim = (lines: string[]) => lines.map((l) => l.trim());
const routes = (doc: BrainFlow, id: string) =>
  toGraph(doc, catalog)
    .edges.filter((e) => e.from === id)
    .map((e) => `${e.label ?? "-"}>${e.to}`);

describe("writing a flow back", () => {
  it("gives the same bytes when nothing changed", () => {
    expect(adapter.serialize(open())).toBe(build);
    const odd = build
      .replace('"value": 30', '"value": 3.0e1')
      .replace("Sample Build", "Sample \\u00b7 Build")
      .replace(
        '"outcomes": [],',
        '"outcomes" : [ ],\n  "somethingNew": {"big": 9007199254740993},',
      );
    expect(adapter.serialize(open(odd))).toBe(odd);
    const crlf = `\uFEFF${build.replaceAll("\n", "\r\n")}`;
    expect(writeFlow(crlf, open(crlf))).toBe(crlf);
  });

  it("changes only the value that was set, and never the document it was given", () => {
    const doc = open();
    const next = editor.setStepField(doc, "Begin", ["params", "maxSteps"], 12);
    expect(diff(next)).toEqual({
      out: ['            "value": 30'],
      in: ['            "value": 12'],
    });
    expect(adapter.serialize(doc)).toBe(build);
  });

  it("keeps fields it does not know", () => {
    const text = build.replace(
      '"type": "Sample.PickActivity",',
      '"type": "Sample.PickActivity",\n        "fromTheFuture": null,',
    );
    const next = editor.renameStep(open(text), "Pick", "Choose");
    expect(adapter.serialize(next)).toContain('"fromTheFuture": null,');
  });
});

describe("inputs", () => {
  it("shows a step with its values, variables and routes", () => {
    const s = editor.step(open(), "Pick");
    expect(s).toMatchObject({
      id: "Pick",
      name: "Pick the next task",
      action: "Sample.PickActivity",
      params: { stateJson: { $variable: "stateVariable" } },
      outputs: { taskJson: "taskVariable", question: "questionVariable" },
      on: { Run: "RunTask", Ask: "AskPerson", End: "Split" },
    });
    expect(editor.step(open(), "Begin")).toMatchObject({
      params: { maxSteps: 30, waitSeconds: -1, dryRun: false },
      on: { Done: "Pick" },
    });
    expect(editor.step(open(), "nobody")).toBeUndefined();
  });

  it("takes a variable, with a copy of its declaration as Elsa writes one", () => {
    const next = editor.setStepField(open(), "WriteDocs", ["params", "taskJson"], {
      $variable: "taskVariable",
    });
    expect(step(next, "WriteDocs").taskJson).toEqual(step(open(), "RunTask").taskJson);
    expect(issuesOf(adapter.serialize(next))).toEqual([]);
    expect(() =>
      editor.setStepField(open(), "WriteDocs", ["params", "taskJson"], { $variable: "nope" }),
    ).toThrow(/nope/);
  });

  it("changes only the variable when another one is picked", () => {
    const odd = build.replace(
      '"resultJson": {\n          "typeName": "String",\n          "expression": {\n            "type": "Variable",',
      '"resultJson": {\n          "typeName": "String",\n          "note": 1,\n          "expression": {\n            "metadata": { "kept": true },\n            "type": "Variable",',
    );
    expect(odd).not.toBe(build);
    const next = editor.setStepField(open(odd), "Record", ["params", "resultJson"], {
      $variable: "answerVariable",
    });
    expect(step(next, "Record").resultJson).toMatchObject({
      typeName: "String",
      note: 1,
      expression: { metadata: { kept: true }, type: "Variable", value: { id: "answerVariable" } },
    });
    const { out } = diff(next, odd);
    expect(out.join("\n")).not.toMatch(/metadata|note|typeName": "String",\n.*expression/);
    // The same when it is written out instead.
    const text = editor.setStepField(open(odd), "Record", ["params", "resultJson"], "{}");
    expect(step(text, "Record").resultJson).toEqual({
      typeName: "String",
      note: 1,
      expression: { metadata: { kept: true }, type: "Literal", value: "{}" },
    });
  });

  it("writes a bounded number again when the cell cannot read it as it is, and else leaves it", () => {
    const at = ["params", "maxSteps"];
    for (const written of ["30.0", "3e1"]) {
      const odd = build.replace('"value": 30', `"value": ${written}`);
      const doc = open(odd);
      expect(issuesOf(odd).map((i) => i.code)).toEqual(["bad-params"]);
      const next = adapter.serialize(editor.setStepField(doc, "Begin", at, 30));
      expect(next).toBe(build);
      expect(issuesOf(next)).toEqual([]);
      // Another field of the step, or all of them at once, is no edit of this one.
      const other = editor.setStepField(doc, "Begin", ["params", "maxRounds"], 5);
      expect(adapter.serialize(other)).toContain(`"value": ${written}`);
    }
    // One with no bound is read either way, so it stays as it was written.
    const free = build.replace('"value": 30', '"value": 30.0').replaceAll("maxSteps", "priority");
    expect(
      adapter.serialize(editor.setStepField(open(free), "Begin", ["params", "priority"], 30)),
    ).toBe(free);
  });

  it("adds an input with the catalog's type, and takes one away", () => {
    const added = editor.setStepField(open(), "Begin", ["params", "width"], 2);
    expect(step(added, "Begin").width).toEqual({
      typeName: "Int32",
      expression: { type: "Literal", value: 2 },
    });
    const gone = editor.setStepField(added, "Begin", ["params", "width"], undefined);
    expect(adapter.serialize(gone)).toBe(build);
    expect(() => editor.setStepField(open(), "Begin", ["params", "wdith"], 2)).toThrow(/wdith/);
  });

  it("writes only what differs when all inputs are set at once", () => {
    const params = editor.step(open(), "Begin")?.params as Record<string, unknown>;
    expect(adapter.serialize(editor.setStepField(open(), "Begin", ["params"], params))).toBe(build);
    const next = editor.setStepField(open(), "Begin", ["params"], { ...params, maxRounds: 5 });
    expect(diff(next).in).toHaveLength(1);
  });

  it("takes no variable for an input with a safety bound, which the cell would refuse", () => {
    for (const name of ["maxSteps", "retriesJson"]) {
      expect(() =>
        editor.setStepField(open(), "Begin", ["params", name], { $variable: "taskVariable" }),
      ).toThrow(new RegExp(`${name}.*written out`));
    }
  });

  it("points an output at a variable", () => {
    const next = editor.setStepField(
      open(),
      "MakePackage",
      ["outputs", "resultJson"],
      "resultVariable",
    );
    expect(step(next, "MakePackage").resultJson).toEqual({
      typeName: "String",
      memoryReference: { id: "resultVariable" },
    });
  });

  it("gives a step another activity, with that one's version", () => {
    const next = editor.setStepField(open(), "Report", ["action"], "Sample.SummaryActivity");
    expect(trim(diff(next).in)).toEqual(['"type": "Sample.SummaryActivity",']);
  });

  it("refuses a whole number it could not write exactly, and names that are not fields", () => {
    expect(() => editor.setStepField(open(), "Begin", ["params", "maxSteps"], 2 ** 53)).toThrow(
      /too large/,
    );
    expect(() => editor.setStepField(open(), "Begin", ["id"], "x")).toThrow(/rename/);
    expect(() => editor.setStepField(open(), "Begin", ["metadata", "__proto__", "x"], 1)).toThrow(
      /not a field/,
    );
  });
});

describe("steps", () => {
  it("adds a new step of each kind the catalog has, without a route", () => {
    for (const kind of editor.stepKinds) {
      const s = editor.newStep(kind, "New", catalog);
      const next = editor.addStep(open(), s, "Pick");
      expect(editor.stepIds(next).indexOf("New")).toBe(2);
      expect(step(next, "New").nodeId).toBe("Workflow1:BuildChart:New");
      expect(toGraph(next, catalog).nodes.find((n) => n.id === "New")?.kind).toBe(
        kind === "call" ? "action" : kind,
      );
      expect(diff(next).out).toEqual([]);
    }
    expect(() => editor.newStep("gate", "x", catalog)).toThrow(/gate/);
  });

  it("refuses an id that is taken or that Tamma would not read", () => {
    const s = editor.newStep("action", "Pick", catalog);
    expect(() => editor.addStep(open(), s, null)).toThrow(/Pick/);
    expect(() => editor.renameStep(open(), "Pick", "Record")).toThrow(/already/);
    expect(() => editor.renameStep(open(), "Pick", "BuildChart")).toThrow(/already/);
    expect(() => editor.renameStep(open(), "Pick", "pick-one")).toThrow(/letters/);
  });

  it("removes a step and leads what led to it to the step after it", () => {
    const next = editor.removeStep(open(), "Record");
    expect(routes(next, "RunTask")).toEqual(["Succeeded>Pick", "Failed>Pick", "Expired>Pick"]);
    expect(editor.stepIds(next)).not.toContain("Record");
    expect(issuesOf(adapter.serialize(next))).toEqual([]);
  });

  it("leaves routes open when the removed step led to several", () => {
    const next = editor.removeStep(open(), "Pick");
    expect(routes(next, "Begin")).toEqual([]);
    expect(routes(next, "Record")).toEqual([]);
    expect(next.root.connections.some((c) => c.source.activity === "Pick")).toBe(false);
  });

  it("renames a step in its connections and its node id, and nothing else", () => {
    const next = editor.renameStep(open(), "Record", "Keep");
    expect(step(next, "Keep").nodeId).toBe("Workflow1:BuildChart:Keep");
    expect(routes(next, "RunTask")).toEqual(["Succeeded>Keep", "Failed>Keep", "Expired>Keep"]);
    const text = adapter.serialize(next);
    expect(text.replaceAll('"Keep"', '"Record"').replaceAll(":Keep", ":Record")).toBe(build);
  });

  it("moves a step in the list, its text with it", () => {
    const next = editor.moveStep(open(), "End", 1);
    expect(editor.stepIds(next)[1]).toBe("End");
    expect(adapter.serialize(editor.moveStep(next, "End", 99))).toBe(build);
  });

  it("refuses an id two steps share", () => {
    const text = build.replace('"id": "Report"', '"id": "Record"');
    expect(() => editor.removeStep(open(text), "Record")).toThrow(/2 steps/);
  });
});

describe("routes", () => {
  it("has a slot for each outcome", () => {
    const slots = (id: string) => editor.routeSlots(open(), id, catalog).map((s) => s.handle);
    expect(slots("Pick")).toEqual(["on:Run", "on:Ask", "on:End"]);
    expect(slots("Begin")).toEqual(["next"]);
    expect(slots("Meet")).toEqual(["next"]);
    expect(slots("Split")).toEqual(["on:docs", "on:package"]);
    expect(slots("End")).toEqual([]);
    const g = toGraph(open(), catalog);
    edgeHandles(g.edges).forEach((h, i) => {
      expect(slots(g.edges[i]!.from)).toContain(h);
    });
  });

  it("leads an outcome to another step and changes only that name", () => {
    const next = editor.connect(open(), "RunTask", "on:Failed", "AskPerson");
    expect(trim(diff(next).in)).toEqual(['"activity": "AskPerson"']);
  });

  it("drops the bends of a line that now goes elsewhere", () => {
    const next = editor.connect(open(), "Pick", "on:End", "Report");
    expect(next.root.connections[3]).toMatchObject({
      target: { activity: "Report" },
      vertices: [],
    });
    expect(adapter.serialize(editor.connect(open(), "Pick", "on:End", "Split"))).toBe(build);
  });

  it("adds a connection where there was none, as the file writes them", () => {
    const cut = editor.setStepField(open(), "Report", ["on", "Done"], undefined);
    expect(routes(cut, "Report")).toEqual([]);
    const next = editor.connect(cut, "Report", "next", "End");
    expect(next.root.connections.at(-1)).toEqual({
      source: { activity: "Report" },
      target: { activity: "End" },
      vertices: [],
    });
    expect(adapter.serialize(next)).toBe(build);
  });

  it("leads to the end through the step that finishes the flow", () => {
    expect(routes(editor.connect(open(), "Record", "next", END), "Record")).toEqual(["->End"]);
    const none = editor.removeStep(open(), "End");
    expect(() => editor.connect(none, "Record", "next", END)).toThrow(/Finish/);
  });

  it("refuses an outcome the activity does not have, and a step that is not there", () => {
    expect(() => editor.connect(open(), "Pick", "on:Stop", "End")).toThrow(/Stop/);
    expect(() => editor.connect(open(), "Pick", "on:Run", "Nobody")).toThrow(/Nobody/);
  });

  it("sets several steps that run side by side", () => {
    const next = editor.setStepField(open(), "Record", ["on", "Done"], ["Pick", "Report"]);
    expect(routes(next, "Record")).toEqual(["->Pick", "->Report"]);
    expect(editor.step(next, "Record")?.on).toEqual({ Done: ["Pick", "Report"] });
    expect(() => editor.connect(next, "Record", "next", "End")).toThrow(/several/);
  });
});

describe("layout", () => {
  it("moves a step on the canvas as Studio stores it", () => {
    const next = editor.setStepField(open(), "Begin", ["metadata", "designer", "position"], {
      x: 10,
      y: 0,
    });
    expect(trim(diff(next).in)).toEqual(['"x": 10,']);
    const first = editor.setStepField(open(), "End", ["metadata", "designer", "position", "x"], 4);
    expect(step(first, "End").metadata).toEqual({ designer: { position: { x: 4 } } });
  });
});

describe("what the inspector offers for a step", () => {
  it("is no variable that cannot become what the input takes", () => {
    const doc = open();
    const types = ["String", "Boolean", "Int32", "Object", "DateTime"];
    doc.variables = types.flatMap((typeName) => [
      { id: typeName, name: typeName, typeName, value: null },
      { id: `${typeName}[]`, name: `${typeName}[]`, typeName, isArray: true, value: null },
    ]) as BrainFlow["variables"];
    const ids = (step: string, input: string) =>
      editor.variablesFor!(doc, step, input).map((v) => v.id);
    // A list may also be the JSON of one, in a text.
    expect(ids("Split", "branches")).toEqual([
      "String",
      "String[]",
      "Boolean[]",
      "Int32[]",
      "Object",
      "Object[]",
      "DateTime[]",
    ]);
    expect(ids("Meet", "mode")).toEqual(["String", "Int32", "Object"]);
    expect(ids("RunTask", "strict")).toEqual(["Boolean", "Object"]);
    expect(ids("RunTask", "taskJson")).toHaveLength(10);
    // Of any of them it can be said what it is called.
    expect(editor.variableName!(doc, "Boolean[]")).toBe("Boolean[]");
    expect(editor.variableName!(doc, "nope")).toBeUndefined();
  });

  it("is found without going through the flow again for each step", () => {
    const size = 400;
    const doc = JSON.parse(build) as BrainFlow;
    const [first] = doc.root.activities;
    let read = 0;
    const counted = <T extends object>(all: T[]): T[] =>
      new Proxy(all, {
        get(target, key, self) {
          if (typeof key === "string" && /^\d+$/.test(key)) read++;
          return Reflect.get(target, key, self);
        },
      });
    doc.root.activities = counted(
      Array.from({ length: size }, (_, i) => ({ ...structuredClone(first!), id: `s${i}` })),
    );
    doc.root.connections = counted(
      Array.from({ length: size - 1 }, (_, i) => ({
        source: { activity: `s${i}`, port: "Done" },
        target: { activity: `s${i + 1}` },
      })),
    );
    const work = (of: (id: string) => void) => {
      read = 0;
      for (let i = 0; i < size; i++) of(`s${i}`);
      return read;
    };
    const asked = {
      slots: (id: string) => editor.routeSlots(doc, id, catalog),
      step: (id: string) => editor.step(doc, id),
      outcomes: (id: string) => editor.outcomes!(doc, id),
      variables: (id: string) => editor.variablesFor!(doc, id, "stateJson"),
    };
    expect(editor.routeSlots(doc, "s3", catalog).map((s) => s.handle)).toEqual(["next"]);
    expect(editor.step(doc, "s3")).toMatchObject({ id: "s3", on: { Done: "s4" } });
    for (const [name, of] of Object.entries(asked)) {
      expect(work(of), name).toBeLessThanOrEqual(4 * size);
    }
  });

  it("is the variables an input can be taken from, and none for one with a safety bound", () => {
    const ids = (step: string, input: string) =>
      editor.variablesFor!(open(), step, input).map((v) => v.id);
    expect(ids("Pick", "stateJson")).toEqual(open().variables.map((v) => v.id));
    expect(editor.variablesFor!(open(), "Pick", "stateJson")[0]).toEqual({
      id: "stateVariable",
      name: "State",
    });
    // Elsa makes no number or yes and no of a text.
    expect(ids("Begin", "priority")).toEqual([]);
    expect(ids("RunTask", "strict")).toEqual([]);
    expect(ids("Begin", "maxSteps")).toEqual([]);
    for (const [step, input] of [
      ["Begin", "nothing"],
      ["Nobody", "stateJson"],
    ] as const) {
      expect(ids(step, input)).toEqual([]);
    }
    const counted = open(build.replace('"typeName": "String"', '"typeName": "Int32"'));
    expect(editor.variablesFor!(counted, "Begin", "priority").map((v) => v.id)).toEqual([
      "stateVariable",
    ]);
  });

  it("is the outcomes it can end with, and any other that leads somewhere", () => {
    const outcomes = (step: string, doc = open()) => editor.outcomes!(doc, step);
    expect(outcomes("Pick")).toEqual(["Run", "Ask", "End"]);
    // A fork ends with its branches, whatever the catalog lists.
    expect(outcomes("Split")).toEqual(["docs", "package"]);
    expect(outcomes("Begin")).toEqual(["Done"]);
    expect(outcomes("End")).toEqual([]);
    expect(outcomes("Nobody")).toEqual([]);
    const old = open(build.replace('"port": "Ask"', '"port": "Asked"'));
    expect(outcomes("Pick", old)).toEqual(["Run", "Ask", "End", "Asked"]);
  });
});

describe("the flow itself", () => {
  it("sets its version, title and engine where Brain keeps them", () => {
    let d = editor.setField(open(), ["version"], "1.0.1");
    d = editor.setField(d, ["elsaVersion"], 2);
    d = editor.setField(d, ["title"], "Other");
    d = editor.setField(d, ["requires", "flows", "sample-check"], "~1.0.0");
    expect(d).toMatchObject({
      version: 2,
      name: "Other",
      customProperties: { "tamma:flowVersion": "1.0.1" },
      requires: { engine: ">=1", flows: { "sample-check": "~1.0.0" } },
    });
  });

  it("has its own fields, each read and set where Brain keeps it", () => {
    const doc = open();
    const flow = editor.flow!(doc)!;
    const at = (o: unknown, path: readonly string[]) =>
      path.reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], o);
    const fields = editor.flowFields!(doc);
    expect(fields.map((f) => [f.path.join("."), at(flow, f.path)])).toEqual([
      ["title", "Sample Build"],
      ["description", doc.description],
      ["version", "1.0.0"],
      ["elsaVersion", 1],
      ["requires.engine", ">=1"],
      ["requires.flows", { "sample-check": "^1.0.0" }],
      ["customProperties.tamma:pools", ["desktop"]],
      ["variables", doc.variables],
    ]);
    for (const f of fields) {
      const value = at(flow, f.path);
      // Setting a field to what it has changes no byte.
      expect(adapter.serialize(editor.setField(doc, [...f.path], value))).toBe(build);
    }
    expect(editor.flow!(open("[]"))).toBeUndefined();
  });

  it("says which engine its steps need", () => {
    const needs = (text: string) => editor.requirements!(open(text), catalog);
    expect(needs(build)).toEqual([
      {
        path: ["requires", "engine"],
        label: "Engine",
        declared: ">=1",
        minimum: ">=1",
        met: true,
        why: expect.any(String),
      },
    ]);
    const summary = build.replace(
      '"type": "Sample.ReportActivity"',
      '"type": "Sample.SummaryActivity"',
    );
    expect(needs(summary)).toMatchObject([
      { minimum: ">=2", met: false, why: "it uses Sample.SummaryActivity" },
    ]);
    expect(needs(summary.replace('"engine": ">=1"', '"engine": ">=1.1"'))).toMatchObject([
      { declared: ">=1.1", met: true },
    ]);
    const silent = needs(build.replace('"engine": ">=1"', '"engine": 1'));
    expect(silent).toMatchObject([{ minimum: ">=1", met: false }]);
    expect(silent[0]).not.toHaveProperty("declared");
  });

  it("leaves steps and connections to their own edits", () => {
    expect(() => editor.setField(open(), ["root", "activities"], [])).toThrow(/step/);
    expect(() => editor.setField(open(), ["root"], {})).toThrow(/step/);
  });

  it("copies a flow under a new id, at its first version", () => {
    const back = open(
      build.replace('"tamma:pools"', '"tamma:rollbackOf": "0.9.0",\n    "tamma:pools"'),
    );
    const copy = editor.duplicate(back, "sample-copy");
    expect(copy).toMatchObject({ definitionId: "sample-copy", version: 1 });
    expect(copy.customProperties).toEqual({
      "tamma:flowVersion": "1.0.0",
      "tamma:pools": ["desktop"],
    });
    expect(() => editor.duplicate(open(), "Sample Copy")).toThrow(/id/);
  });
});

describe("a step added after another", () => {
  const add = (type: string, after: string, text = build) => {
    const kind = kindOf(catalog.brain.activities.get(type)!);
    return editor.addStep(open(text), editor.newStep(kind, "New", catalog, type), after);
  };

  it("comes into that step's plain way forward", () => {
    const next = add("Sample.ReportActivity", "Report");
    expect(routes(next, "Report")).toEqual(["->New"]);
    expect(routes(next, "New")).toEqual(["->End"]);
    expect(issuesOf(adapter.serialize(next)).filter((i) => i.severity === "error")).toEqual([]);
  });

  it("moves the plain way alone when there are others, and none when there is no plain one", () => {
    const next = add("Sample.SummaryActivity", "Pick");
    expect(routes(next, "Pick")).toEqual(routes(open(), "Pick"));
    expect(routes(next, "New")).toEqual([]);
  });

  it("goes on from the first outcome of a step with several", () => {
    const next = add("Sample.AskActivity", "Report");
    expect(routes(next, "Report")).toEqual(["->New"]);
    expect(routes(next, "New")).toEqual(["Answered>End"]);
  });

  it("goes on to every step the one before it led to", () => {
    const text = build.replace(
      /"connections": \[/,
      `"connections": [{"source": {"activity": "Report"}, "target": {"activity": "Meet"}},`,
    );
    const next = add("Sample.SummaryActivity", "Report", text);
    expect(routes(next, "Report")).toEqual(["->New"]);
    expect(routes(next, "New").sort()).toEqual(["->End", "->Meet"]);
  });

  it("cuts nothing off when it ends the flow", () => {
    expect(routes(add("Elsa.Finish", "Report"), "Report")).toEqual(["->End"]);
  });

  it("has the name of the activity picked, with a number when a step has it already", () => {
    const next = add("Sample.SummaryActivity", "Record");
    expect(step(next, "New").name).toBe("Summary");
    expect(step(add("Sample.ReportActivity", "Record"), "New").name).toBe("Report 2");
    expect(() => editor.newStep("action", "x", catalog, "No.Such")).toThrow(/No\.Such/);
  });
});
