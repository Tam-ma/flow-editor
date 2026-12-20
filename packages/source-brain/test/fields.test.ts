import type { StepField, ValueControl } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { type BrainFlow, brainCatalog, createBrainAdapter, titleFor } from "../src/index.ts";
import { adapter, build, catalog, contract, issuesOf } from "./helpers.ts";

const editor = adapter.editor!;
const open = (text = build) => adapter.parse(text).doc as BrainFlow;
const flowField = (doc: BrainFlow, name: string, flows?: string[]) =>
  editor.flowFields!(doc, flows).find((f) => f.path.at(-1) === name);
const of = (f: StepField | undefined): ValueControl => {
  if (f?.control.type !== "value") throw new Error("not a value");
  return f.control.of;
};
const part = <T extends ValueControl["type"]>(c: ValueControl, type: T) => {
  if (c.type !== type) throw new Error(`${c.type}, not ${type}`);
  return c as Extract<ValueControl, { type: T }>;
};
// biome-ignore lint/suspicious/noExplicitAny: the JSON of a flow
type Json = any;
const variables = (doc: BrainFlow) => structuredClone(doc.variables) as Json[];
const changed = (doc: BrainFlow, edit: (all: Json[]) => unknown) => {
  const all = variables(doc);
  return editor.setField(doc, ["variables"], (edit(all) as Json[] | undefined) ?? all);
};
const text = (doc: BrainFlow) => adapter.serialize(doc);

describe("the title of an input", () => {
  it.each([
    [{ name: "stateJson" }, "State"],
    [{ name: "x", display_name: "The state" }, "The state"],
    [{ name: "x", description: "Steps before the run halts." }, "Steps before the run halts"],
    [{ name: "stateJson", description: "One of: a | b" }, "State"],
    [{ name: "stateJson", description: `Long ${"and longer ".repeat(9)}` }, "State"],
  ])("%j is %s", (input, title) => expect(titleFor(input)).toBe(title));

  it("is in the catalog's schema, where the field finds it", () => {
    const start = catalog.actions.find((a) => a.id === "Sample.StartActivity")!;
    const inputs = start.inputs.properties as Record<string, Json>;
    expect(inputs.maxSteps).toMatchObject({ title: "Steps before the run halts" });
    expect(inputs.retriesJson).toMatchObject({
      title: "Retries",
      type: "string",
    });
    expect(start.jsonTexts).toMatchObject({
      retriesJson: {
        of: { additionalProperties: { type: "integer", minimum: 0, maximum: 5 } },
      },
    });
  });
});

describe("the fields of a Brain flow", () => {
  const doc = open();

  it("have no JSON box among them", () => {
    expect(editor.flowFields!(doc).map((f) => f.control.type)).not.toContain("json");
    for (const kind of ["action", "call", "outcome"] as const) {
      expect(editor.stepFields(kind).map((f) => f.control.type)).not.toContain("json");
    }
  });

  it("offer the pools of the schema of the checkout, not of the copy here", () => {
    const schema = structuredClone(contract.schema) as Json;
    schema.properties.customProperties.properties["tamma:pools"].items.enum.push("edge");
    const other = createBrainAdapter(brainCatalog({ ...contract, schema }));
    const field = other.editor!.flowFields!(doc).find((f) => f.path.at(-1) === "tamma:pools");
    expect(part(of(field), "checks").options.map((o) => o.value)).toEqual([
      "desktop",
      "saas",
      "edge",
    ]);
  });

  it("offer the flows there are, and the pools the schema knows, at least one", () => {
    const flows = part(of(flowField(doc, "flows", ["sample-check"])), "entries");
    expect(flows.key.suggest).toEqual(["sample-check"]);
    const pools = part(of(flowField(doc, "tamma:pools")), "checks");
    expect(pools.min).toBe(1);
    expect(pools.options.map((o) => o.value)).toEqual(["desktop", "saas"]);
  });

  it("say which steps use a variable", () => {
    const rows = part(of(flowField(doc, "variables")), "rows");
    expect(rows.note!(variables(doc)[3])).toBe("used by Pick, AskPerson");
    expect(rows.note!({ id: "nobodyTakesIt" })).toBeUndefined();
  });

  it("show where a variable is kept only when that is not the usual place", () => {
    const rows = part(of(flowField(doc, "variables")), "rows");
    const kept = part(rows.item, "record").fields.find((f) => f.name === "storageDriverTypeName")!;
    expect(kept.usual).toBe(variables(doc)[0].storageDriverTypeName);
    expect((rows.start as Json).storageDriverTypeName).toBe(kept.usual);
  });

  it("give each output one of the flow's variables", () => {
    const outputs = editor
      .stepFields("action", { doc, id: "AskPerson" })
      .find((f) => f.path[0] === "outputs");
    const [answer, ...more] = part(of(outputs), "record").fields;
    expect(more).toEqual([]);
    expect(answer).toMatchObject({ name: "answer", label: "Answer" });
    const options = part(answer!.control as ValueControl, "choice").options;
    expect(options.map((o) => o.label)).toEqual(["State", "Task", "Result", "Question", "Answer"]);
    // Nothing to show for a step without any.
    const names = (id: string) => editor.stepFields("action", { doc, id }).map((f) => f.path[0]);
    expect(names("CheckIt")).not.toContain("outputs");
  });
});

describe("a change of the variables", () => {
  it("changes no byte when nothing is changed", () => {
    const doc = open();
    expect(text(changed(doc, () => undefined))).toBe(build);
  });

  it("goes to the steps when an id does", () => {
    const doc = open();
    const next = changed(doc, (all) => {
      all[3].id = "askedVariable";
    });
    expect(text(next)).not.toContain("questionVariable");
    expect(text(next).split("askedVariable")).toHaveLength(4);
    expect(issuesOf(next)).toEqual([]);
    // The order, and everything else, stays.
    expect(text(next).replaceAll("askedVariable", "questionVariable")).toBe(build);
  });

  it("goes to the copies the steps have of it", () => {
    const next = changed(open(), (all) => {
      all[3].name = "Reply";
    });
    expect(text(next).match(/"name": "Reply"/g)).toHaveLength(2);
    expect(text(next)).not.toContain('"name": "Question"');
  });

  it("leaves a copy that differed before as it was", () => {
    const at = build.lastIndexOf('"name": "Question"');
    const odd = `${build.slice(0, at)}"name": "Old question"${build.slice(at + 18)}`;
    const next = changed(open(odd), (all) => {
      all[3].name = "Reply";
    });
    expect(text(next)).toContain('"name": "Old question"');
  });

  it("takes nothing from the steps when one is removed", () => {
    const next = changed(open(), (all) => all.toSpliced(3, 1));
    expect(text(next)).toContain("questionVariable");
    expect(issuesOf(next).length).toBeGreaterThan(0);
  });

  it("refuses an id another variable has, and changes nothing", () => {
    expect(() =>
      changed(open(), (all) => {
        all[3].id = "taskVariable";
      }),
    ).toThrow(/taskVariable/);
  });

  /** The sample with a variable of the flowchart's own, beside those of the flow. */
  const rooted = (id: string) =>
    build.replace(
      '"variables": [],',
      `"variables": [{ "id": "${id}", "name": "Root", "typeName": "String", "value": "" }],`,
    );

  it("refuses an id a variable of the flowchart has", () => {
    const text = rooted("rootOnly");
    expect(text).not.toBe(build);
    expect(() =>
      changed(open(text), (all) => {
        all[3].id = "rootOnly";
      }),
    ).toThrow(/rootOnly/);
  });

  it("refuses an id another has for a variable that had none, and changes nothing", () => {
    const blank = { id: "", name: "", typeName: "String", isArray: false, value: "" };
    const two = changed(open(rooted("rootOnly")), (all) => [...all, { ...blank }, { ...blank }]);
    expect(() =>
      changed(two, (all) => {
        all.at(-2).id = "rootOnly";
        all.at(-1).id = "other";
      }),
    ).toThrow(/rootOnly/);
    expect(() =>
      changed(two, (all) => {
        all.at(-2).id = "taskVariable";
      }),
    ).toThrow(/taskVariable/);
  });

  it("refuses to take a new id to the steps when the old one is declared twice", () => {
    expect(() =>
      changed(open(rooted("questionVariable")), (all) => {
        all[3].id = "askedVariable";
      }),
    ).toThrow(/questionVariable/);
  });

  it("changes a list's copy in a step in place, in the order it has", () => {
    const listed = build
      .replace(
        '"id": "questionVariable",\n      "name": "Question",\n      "typeName": "String",\n      "isArray": false,',
        '"id": "questionVariable",\n      "name": "Question",\n      "typeName": "String",\n      "isArray": true,',
      )
      .replace(
        '"name": "Question",\n              "typeName": "String",\n              "value": "",\n              "storageDriverTypeName": "Elsa.Workflows.WorkflowInstanceStorageDriver, Elsa.Workflows.Core"\n',
        '"name": "Question",\n              "typeName": "String",\n              "value": "",\n              "storageDriverTypeName": "Elsa.Workflows.WorkflowInstanceStorageDriver, Elsa.Workflows.Core",\n              "isArray": true\n',
      );
    expect(listed.match(/"isArray": true/g)).toHaveLength(2);
    const next = changed(open(listed), (all) => {
      all[3].id = "askedVariable";
    });
    expect(text(next)).toBe(listed.replaceAll("questionVariable", "askedVariable"));
  });

  it("adds one, and moves one, without touching a step", () => {
    const doc = open();
    const steps = (d: BrainFlow) => JSON.stringify(d.root);
    const more = changed(doc, (all) => [...all, { ...all[0], id: "moreVariable", name: "More" }]);
    expect(steps(more)).toBe(steps(doc));
    const moved = changed(doc, (all) => [all[1], all[0], ...all.slice(2)]);
    expect(steps(moved)).toBe(steps(doc));
  });
});
