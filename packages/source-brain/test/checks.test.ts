import { describe, expect, it } from "vitest";
import type { BrainFlow } from "../src/index.ts";
import { brief, build, build11, changed, issuesOf, route, sampleCheck, step } from "./helpers.ts";

const after = (change: (d: BrainFlow) => void, source = build) => issuesOf(changed(source, change));
const errors = (change: (d: BrainFlow) => void, source = build) =>
  after(change, source).filter((i) => i.severity === "error");
const literal = (typeName: string, value: unknown) => ({
  typeName,
  expression: { type: "Literal", value },
});

describe("a Brain flow that is fine", () => {
  it.each([
    ["sample-build 1.0.0", build],
    ["sample-build 1.1.0", build11],
    ["sample-check 1.0.0", sampleCheck],
  ])("has nothing to report: %s", (_, source) => {
    expect(issuesOf(source)).toEqual([]);
  });
});

describe("schema", () => {
  it("says what is wrong with one input, not with every form it could have had", () => {
    const found = errors((d) => {
      step(d, "Begin").maxSteps = { typeName: "Int32", expression: { type: "JavaScript" } };
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      code: "schema",
      pointer: "/root/activities/0/maxSteps/expression/type",
      message: 'must be one of "Literal", "Variable"',
    });
  });

  it("refuses a value where an input or an output belongs", () => {
    const found = errors((d) => {
      step(d, "Begin").maxSteps = 3 as never;
    });
    expect(found.map((i) => i.pointer)).toEqual(["/root/activities/0/maxSteps"]);
    expect(found[0]?.message).toMatch(/input.*output/);
  });

  it("refuses a flow without what Tamma adds", () => {
    expect(brief(errors((d) => void delete (d as Partial<BrainFlow>).requires))).toEqual([
      "error schema ",
    ]);
    expect(
      brief(
        errors((d) => {
          d.customProperties["tamma:pools"] = ["moon"];
        }),
      ),
    ).toEqual(["error schema /customProperties/tamma:pools/0"]);
  });
});

describe("Elsa's own options", () => {
  it("refuses a value Elsa could not load, and keeps options it does not know", () => {
    const set = (options: Record<string, unknown>) =>
      brief(
        after((d) => {
          d.options = options;
        }),
      );
    expect(set({ autoUpdateConsumingWorkflows: "true" })).toEqual([
      "error schema /options/autoUpdateConsumingWorkflows",
    ]);
    expect(set({ usableAsActivity: null, activityCategory: "x", other: 1 })).toEqual([]);
  });
});

describe("versions and paths in the file", () => {
  it("refuses a version the cell cannot read", () => {
    const found = errors((d) => {
      d.customProperties["tamma:flowVersion"] = "1.0.1234567890";
    });
    expect(brief(found)).toEqual(["error version-bump /customProperties/tamma:flowVersion"]);
  });

  it("refuses an Elsa version above what Elsa holds", () => {
    const found = errors((d) => {
      d.version = 3_000_000_000;
    });
    expect(brief(found)).toEqual(["error version-bump /version"]);
  });

  it("holds the path to the id and the version", () => {
    expect(issuesOf(build, { file: "/x/flows/sample-build/1.0.0.json" })).toEqual([]);
    expect(issuesOf(build, { file: "C:\\flows\\sample-build\\1.0.0.json" })).toEqual([]);
    expect(brief(issuesOf(build, { file: "/x/flows/sample-build/1.0.1.json" }))).toEqual([
      "error path-mismatch /customProperties/tamma:flowVersion",
    ]);
    expect(brief(issuesOf(build, { file: "/x/flows/other/1.0.0.json" }))).toEqual([
      "error path-mismatch /definitionId",
    ]);
  });
});

describe("steps and connections", () => {
  it("refuses an activity the catalog does not list", () => {
    const found = errors((d) => {
      step(d, "Report").type = "Sample.NoSuchActivity";
    });
    expect(found).toContainEqual(
      expect.objectContaining({ code: "unknown-action", nodeId: "Report" }),
    );
  });

  it("refuses an id used twice, and warns when it is the flowchart's own", () => {
    expect(
      brief(
        errors((d) => {
          d.root.activities.push({ ...structuredClone(step(d, "Record")) });
        }),
      ),
    ).toContain("error duplicate-step /root/activities/12/id");
    expect(
      brief(
        after((d) => {
          d.root.id = "End";
        }),
      ),
    ).toEqual(["warning duplicate-step /root/activities/11/id"]);
  });

  it("refuses a port the activity does not have", () => {
    const found = errors((d) => {
      route(d, "Pick", "Ask").source.port = "Aks";
    });
    expect(found).toContainEqual(
      expect.objectContaining({
        code: "unknown-outcome",
        nodeId: "Pick",
        pointer: "/root/connections/2/source/port",
      }),
    );
    expect(found).toContainEqual(
      expect.objectContaining({ code: "missing-outcome", nodeId: "Pick" }),
    );
  });

  it("refuses a connection without a port where Elsa would never follow it", () => {
    const found = errors((d) => {
      delete route(d, "Pick", "Run").source.port;
    });
    expect(found).toContainEqual(
      expect.objectContaining({
        code: "unknown-outcome",
        pointer: "/root/connections/1/source",
      }),
    );
  });

  it("wants a way on for every outcome", () => {
    const found = errors((d) => {
      d.root.connections = d.root.connections.filter(
        (c) => !(c.source.activity === "RunTask" && c.source.port === "Expired"),
      );
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ code: "missing-outcome", nodeId: "RunTask" });
    expect(found[0]?.message).toMatch(/Expired/);
  });

  it("takes a fork's outcomes from its branches", () => {
    const found = errors((d) => {
      step(d, "Split").branches = literal("String[]", ["docs", "package", "notes"]);
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ code: "missing-outcome", nodeId: "Split" });
    expect(
      errors((d) => {
        step(d, "Split").branches = literal("String[]", '["docs","package"]');
      }),
    ).toEqual([]);
  });

  it("finds steps that never run, and steps that lead nowhere", () => {
    const found = errors((d) => {
      d.root.connections = d.root.connections.filter((c) => c.source.activity !== "CheckIt");
    });
    expect(found).toContainEqual(expect.objectContaining({ code: "dead-end", nodeId: "CheckIt" }));
    expect(found.filter((i) => i.code === "unreachable").map((i) => i.nodeId)).toEqual([
      "Report",
      "End",
    ]);
  });

  it("refuses a connection from or to a step that is not there", () => {
    const found = errors((d) => {
      d.root.connections.push({ source: { activity: "Ghost" }, target: { activity: "Pick" } });
      route(d, "Report").target.activity = "Gone";
    });
    expect(found.filter((i) => i.code === "unknown-target")).toHaveLength(2);
    expect(brief(found)).toContain("error unknown-target /root/connections/21/source/activity");
  });

  it("refuses a connection that leaves a step that ends the flow", () => {
    const found = errors((d) => {
      d.root.connections.push({ source: { activity: "End" }, target: { activity: "Pick" } });
    });
    expect(found).toContainEqual(
      expect.objectContaining({ code: "unknown-outcome", nodeId: "End" }),
    );
  });
});

describe("loops and parallel steps", () => {
  it("refuses a loop back into the middle of another path, which Elsa stops at", () => {
    // Ask leads back to RunTask, but a run can reach Ask without RunTask.
    const found = errors((d) => {
      route(d, "AskPerson", "Expired").target.activity = "RunTask";
      route(d, "RunTask", "Expired").target.activity = "AskPerson";
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ code: "invalid-loop" });
    expect(found[0]?.message).toMatch(/RunTask|AskPerson/);
  });

  it("warns of a loop that waits for nobody", () => {
    const found = after((d) => {
      route(d, "Pick", "Ask").target.activity = "Record";
    }).filter((i) => i.code === "unbounded-cycle");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: "warning" });
    expect(found[0]?.message).toMatch(/Pick/);
  });

  it("warns when one branch ends the flow under the others", () => {
    const apart = (d: BrainFlow) => {
      d.root.activities.push({ id: "Stop", type: "Elsa.Finish", version: 1 });
      for (const p of ["Succeeded", "Failed", "Expired"]) {
        route(d, "WriteDocs", p).target.activity = "Stop";
      }
    };
    expect(after(apart)).toEqual([
      expect.objectContaining({ code: "unjoined-parallel", severity: "warning", nodeId: "Split" }),
    ]);
  });

  it("sees parallel steps in one outcome with several connections", () => {
    const found = after((d) => {
      d.root.activities.push({ id: "Stop", type: "Elsa.Finish", version: 1 });
      d.root.connections.push({ source: { activity: "Record" }, target: { activity: "Stop" } });
    });
    expect(found).toEqual([
      expect.objectContaining({ code: "unjoined-parallel", severity: "warning", nodeId: "Record" }),
    ]);
  });
});

describe("inputs against the catalog", () => {
  it("refuses an input or output the activity does not have", () => {
    const found = errors((d) => {
      step(d, "Begin").maxStep = literal("Int32", 3);
      step(d, "Pick").tasksJson = { typeName: "String", memoryReference: { id: "taskVariable" } };
    });
    expect(brief(found)).toEqual([
      "error bad-params /root/activities/0/maxStep",
      "error bad-params /root/activities/1/tasksJson",
    ]);
  });

  it("refuses an output given where an input belongs", () => {
    const found = errors((d) => {
      step(d, "Begin").maxSteps = { typeName: "Int32", memoryReference: { id: "stateVariable" } };
    });
    expect(found[0]?.message).toMatch(/is an input/);
  });

  it.each([
    ["maxSteps", "Int32", "many"],
    ["maxSteps", "Int32", 1.5],
    ["maxSteps", "Int32", 3_000_000_000],
    ["dryRun", "Boolean", "perhaps"],
    ["retriesJson", "String", { compile: 1 }],
  ])("refuses a value of the wrong type: %s", (name, type, value) => {
    const found = errors((d) => {
      step(d, "Begin")[name] = literal(type, value);
    });
    expect(brief(found)).toEqual([
      `error bad-params ${`/root/activities/0/${name}`}/expression/value`,
    ]);
  });

  it("takes numbers and flags written as text, as Studio may write them", () => {
    expect(
      after((d) => {
        step(d, "Begin").maxSteps = literal("Int32", "30");
        step(d, "Begin").dryRun = literal("Boolean?", "True");
      }),
    ).toEqual([]);
  });

  it("refuses a type that is not the catalog's", () => {
    const found = errors((d) => {
      step(d, "Begin").maxSteps = literal("Double", 3);
    });
    expect(brief(found)).toEqual(["error bad-params /root/activities/0/maxSteps/typeName"]);
  });

  it("refuses a variable the flow does not declare", () => {
    const found = errors((d) => {
      d.variables = d.variables.filter((v) => v.id !== "questionVariable");
    });
    expect(brief(found)).toEqual([
      "error unknown-param /root/activities/1/question/memoryReference/id",
      "error unknown-param /root/activities/3/question/expression/value/id",
    ]);
  });
});

describe("safety bounds", () => {
  const set = (name: string, value: unknown) =>
    errors((d) => {
      step(d, "Begin")[name] = literal(name === "retriesJson" ? "String" : "Int32", value);
    });

  it.each([
    ["maxSteps", 1],
    ["maxSteps", 100],
    ["maxRounds", 0],
    ["maxRounds", -7],
    ["maxProbes", -1],
    ["maxProbes", 0],
    ["waitSeconds", -1],
    ["waitSeconds", 60],
    ["retriesJson", '{"compile":0,"test":5}'],
    ["retriesJson", ""],
  ])("takes %s = %j", (name, value) => {
    expect(set(name, value)).toEqual([]);
  });

  it.each([
    ["maxSteps", 101, /ceiling of 100/],
    ["maxSteps", 0, /floor of 1/],
    ["maxSteps", "500", /ceiling of 100/],
    ["maxRounds", 11, /ceiling of 10/],
    ["maxProbes", 6, /ceiling of 5/],
    ["waitSeconds", 30, /floor of 60.*0 or less means no timeout/],
    ["retriesJson", '{"compile":6}', /compile.*ceiling of 5/],
  ])("refuses to loosen %s = %j", (name, value, why) => {
    const found = set(name, value);
    expect(brief(found)).toEqual([
      `error loosened-floor /root/activities/0/${name}/expression/value`,
    ]);
    expect(found[0]?.message).toMatch(why);
  });

  it.each(["[1", '"two"', '{"compile":"two"}', '{"compile":1.5}'])(
    "refuses bounded text that holds no whole numbers: %s",
    (value) => {
      expect(brief(set("retriesJson", value))).toEqual([
        "error bad-params /root/activities/0/retriesJson/expression/value",
      ]);
    },
  );

  it("warns when a bounded number has no value", () => {
    const found = after((d) => {
      step(d, "Begin").maxSteps = { typeName: "Int32", expression: { type: "Literal" } };
    });
    expect(brief(found)).toEqual(["warning bad-params /root/activities/0/maxSteps"]);
  });
});

describe("engine", () => {
  it("works out the engine from the activities and inputs used", () => {
    const found = errors((d) => {
      step(d, "Begin").width = literal("Int32", 2);
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ code: "engine-too-low", pointer: "/requires/engine" });
    expect(found[0]?.message).toMatch(/input:Sample\.StartActivity\.width.*engine 2/);
    expect(
      errors((d) => {
        step(d, "Begin").width = literal("Int32", 2);
        d.requires.engine = ">=2";
      }),
    ).toEqual([]);
  });

  it("refuses a flow that needs a newer engine than it is checked against", () => {
    expect(
      brief(
        errors((d) => {
          d.requires.engine = ">=3";
        }),
      ),
    ).toEqual(["error needs-newer-engine /requires/engine"]);
    const two = changed(build, (d) => {
      d.requires.engine = ">=2";
    });
    expect(issuesOf(two)).toEqual([]);
    expect(issuesOf(two, { engine: 1 })).toHaveLength(1);
  });
});

describe("sub-flows", () => {
  const pin = (range: string, id = "sample-check") =>
    errors((d) => {
      d.requires.flows = { "sample-check": "^1.0.0", [id]: range };
    });

  it("takes a range one version is in", () => {
    for (const r of ["^1.0.0", "~1.0.1", "1.0.1"]) expect(pin(r)).toEqual([]);
  });

  it("refuses a range no version is in, and a flow nobody has", () => {
    expect(brief(pin("^2.0.0"))).toEqual(["error unsatisfied-range /requires/flows/sample-check"]);
    expect(brief(pin("^1.0.0", "sample-nothing"))).toEqual([
      "error unknown-flow /requires/flows/sample-nothing",
    ]);
  });

  it("reads ^0.x as Tamma does: any version of that major", () => {
    const knownFlows = new Map([["sample-check", ["0.9.0"]]]);
    const doc = changed(build, (d) => {
      d.requires.flows = { "sample-check": "^0.1.0" };
    });
    expect(issuesOf(doc, { knownFlows })).toEqual([]);
  });

  it("wants a range for every flow a step starts", () => {
    expect(brief(errors((d) => void delete d.requires.flows))).toEqual([
      "error unsatisfied-range /root/activities/9/workflowDefinitionId",
    ]);
  });

  it("does not look for versions it was given no list of", () => {
    expect(
      issuesOf(
        changed(build, () => {}),
        { knownFlows: undefined },
      ),
    ).toEqual([]);
  });
});

describe("what a run can end with", () => {
  it("warns of a declared outcome no step ends with", () => {
    const found = after((d) => {
      d.outcomes = ["Done", "Shipped"];
    });
    expect(brief(found)).toEqual(["warning missing-outcome /outcomes/1"]);
  });
});

it("never throws on a document that is not a flow", () => {
  for (const doc of [
    "{}",
    "[]",
    "3",
    '{"root":{"activities":[null,{"id":3}],"connections":[null,{"source":3}]}}',
    '{"definitionId":4,"variables":{},"outcomes":3}',
  ]) {
    expect(issuesOf(doc).some((i) => i.severity === "error")).toBe(true);
  }
});
