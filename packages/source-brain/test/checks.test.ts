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

  it.each(["1.0", "1e0"])(
    "refuses a version written %s: Elsa only reads a plain whole number",
    (n) => {
      for (const [before, pointer] of [
        ['"version": ', "/version"],
        ['"type": "Elsa.Flowchart",\n    "version": ', "/root/version"],
        ['"type": "Sample.StartActivity",\n        "version": ', "/root/activities/0/version"],
      ] as const) {
        const source = build.replace(`${before}1,`, `${before}${n},`);
        expect(source).not.toBe(build);
        const found = issuesOf(source);
        expect(brief(found)).toEqual([`error schema ${pointer}`]);
        expect(found[0]?.message).toContain(n);
      }
    },
  );

  it("refuses a step or flowchart version above what Elsa holds", () => {
    expect(brief(after((d) => void Object.assign(d.root, { version: 3e9 })))).toEqual([
      "error schema /root/version",
    ]);
    expect(brief(after((d) => void Object.assign(step(d, "Begin"), { version: 3e9 })))).toEqual([
      "error schema /root/activities/0/version",
    ]);
  });

  it("refuses two inputs or outputs of one name, which Tamma cannot compare", () => {
    const twice = [{ name: "a", type: "String" }, { name: "b" }, { name: "a", type: "Int32" }];
    for (const what of ["inputs", "outputs"] as const) {
      const found = after((d) => void Object.assign(d, { [what]: twice }));
      expect(brief(found)).toEqual([`error bad-params /${what}/2/name`]);
      expect(found[0]?.message).toMatch(/two .*puts named a/);
      expect(
        brief(after((d) => void Object.assign(d, { [what]: [{ name: 1 }, { name: null }, {}] }))),
      ).toEqual([`error bad-params /${what}/0/name`]);
    }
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

  it("takes no name of the graph's own for a step that is there", () => {
    for (const name of ["$end", "#1"]) {
      const found = errors((d) => void Object.assign(route(d, "Begin").target, { activity: name }));
      expect(found.map((i) => i.code)).toContain("unknown-target");
      expect(found.find((i) => i.code === "unknown-target")?.message).toContain(name);
    }
    // The stand-in for a step without an id.
    const source = changed(build, (d) => {
      delete (step(d, "Report") as Partial<typeof d.root>).id;
      const n = d.root.activities.findIndex((a) => a.id === undefined) + 1;
      Object.assign(route(d, "Begin").target, { activity: `#${n}` });
    });
    expect(issuesOf(source).map((i) => i.code)).toContain("unknown-target");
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

describe("activities in other places than the flowchart's list", () => {
  const aside = (type: string, more: object = {}) => ({ id: "Aside", type, ...more });
  const places: Record<string, (d: BrainFlow, a: object) => void> = {
    "the flowchart's metadata": (d, a) => void Object.assign(d.root, { metadata: { deep: [[a]] } }),
    "the flowchart's custom properties": (d, a) =>
      void Object.assign(d.root, { customProperties: { a } }),
    "a step's metadata": (d, a) => void Object.assign(step(d, "Begin"), { metadata: { a } }),
    "a connection": (d, a) => void Object.assign(route(d, "Begin"), { a }),
    "a literal": (d, a) => {
      step(d, "Begin").retriesJson = literal("String", a) as never;
    },
  };

  it.each(Object.entries(places))("refuses an unknown one in %s, as Tamma does", (_, put) => {
    const found = errors((d) => put(d, aside("Sample.NoSuchActivity")));
    const one = found.find((i) => i.code === "unknown-action");
    expect(one?.message).toContain("Sample.NoSuchActivity");
    expect(one?.pointer).toMatch(/^\/root\//);
  });

  it.each(Object.entries(places))("refuses one it knows in %s: nothing checks it", (_, put) => {
    const found = errors((d) => put(d, aside("Elsa.Finish")));
    expect(found.map((i) => i.code)).toContain("unsupported-kind");
  });

  it("looks inside an activity that holds others", () => {
    const inner = aside("Sample.NoSuchActivity");
    const found = errors((d) => {
      d.root.metadata = { outer: aside("Elsa.Flowchart", { activities: [inner] }) };
    });
    expect(brief(found)).toEqual([
      "error unsupported-kind /root/metadata/outer",
      "error unknown-action /root/metadata/outer/activities/0",
    ]);
  });

  it("refuses a step that holds others", () => {
    const found = errors((d) => {
      Object.assign(step(d, "Report"), { type: "Elsa.Flowchart", activities: [], connections: [] });
    });
    expect(found.map((i) => i.code)).toEqual(expect.arrayContaining(["schema", "unknown-action"]));
  });

  it("counts the engine they need", () => {
    const needs = (a: object) =>
      errors((d) => {
        d.root.metadata = { a };
      }).filter((i) => i.code === "engine-too-low");
    expect(needs(aside("Elsa.Finish"))).toEqual([]);
    expect(needs(aside("Sample.SummaryActivity"))).toHaveLength(1);
    expect(
      needs(aside("Sample.StartActivity", { width: { typeName: "Int32", expression: {} } })),
    ).toHaveLength(1);
  });

  it("is not misled by data that only looks like one", () => {
    const data = { a: { type: "x" }, b: { id: "x" }, c: { id: "x", type: 1 } };
    expect(after((d) => void Object.assign(d.root, { metadata: data }))).toEqual([]);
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
    expect(found[0]?.message).toBe("step Begin has no input or output Max step");
    expect(found[1]?.message).not.toMatch(/Sample\./);
  });

  it("refuses an output given where an input belongs", () => {
    const found = errors((d) => {
      step(d, "Begin").maxSteps = { typeName: "Int32", memoryReference: { id: "stateVariable" } };
    });
    expect(found[0]?.message).toMatch(/ of step Begin is an input/);
    expect(found[0]?.message).not.toMatch(/maxSteps|Sample\./);
  });

  it.each([
    ["priority", "Int32", "many"],
    ["priority", "Int32", 1.5],
    ["priority", "Int32", 3_000_000_000],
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
    // In the words of the field's type list, of the step as the flow names it.
    expect(found[0]?.message).toMatch(/ of step Begin is a whole number, not a number$/);
    expect(found[0]?.message).not.toMatch(/maxSteps|Int32|Double|Sample\./);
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
    [
      "maxSteps",
      101,
      /^Step Begin: Steps before the run halts is 101\. The most the app allows is 100\.$/,
    ],
    ["maxSteps", 0, /is 0\. The least the app allows is 1\.$/],
    ["maxSteps", "500", /allows is 100\.$/],
    ["maxRounds", 11, /^Step Begin: Max rounds is 11\. The most the app allows is 10/],
    ["maxProbes", 6, /allows is 5/],
    [
      "waitSeconds",
      30,
      /^Step Begin: Wait is 30 seconds\. The least the app allows is 1 minute \(0 or less means no timeout\)\.$/,
    ],
    ["retriesJson", '{"compile":6}', /^Step Begin: Retries for compile is 6\. .*allows is 5/],
  ])("refuses to loosen %s = %j", (name, value, why) => {
    const found = set(name, value);
    expect(brief(found)).toEqual([
      `error loosened-floor /root/activities/0/${name}/expression/value`,
    ]);
    expect(found[0]?.message).toMatch(why);
  });

  it.each([
    ["maxRounds", -2147483649],
    ["maxRounds", "-2147483649"],
    ["maxProbes", -1e30],
    ["waitSeconds", "-99999999999999999999"],
    ["retriesJson", '{"compile":-2147483649}'],
    ["retriesJson", '{"compile":2147483648}'],
  ])("refuses %s = %j, which no cell can read, also where low means the default", (name, value) => {
    const found = set(name, value);
    expect(brief(found)).toHaveLength(1);
    expect(found[0]).toMatchObject({
      severity: "error",
      pointer: `/root/activities/0/${name}/expression/value`,
    });
  });

  it("takes the lowest number a cell reads, where low means the default", () => {
    for (const n of [-2147483648, "-2147483648"]) expect(set("maxRounds", n)).toEqual([]);
  });

  it.each([[["{}"]], [[]], [{}], [{ compile: 1 }], [{ toString: 1 }], [[{ toString: 1 }]]])(
    "refuses bounded text that is %j, and no text",
    (value) => {
      expect(brief(set("retriesJson", value))).toEqual([
        "error bad-params /root/activities/0/retriesJson/expression/value",
      ]);
    },
  );

  it("never throws on a value that is no value of the input", () => {
    for (const value of [{ toString: 1 }, [true], ["true"]]) {
      const found = errors((d) => {
        step(d, "Begin").dryRun = literal("Boolean", value);
      });
      expect(brief(found)).toEqual(["error bad-params /root/activities/0/dryRun/expression/value"]);
    }
  });

  it.each(["[1", '"two"', '{"compile":"two"}', '{"compile":1.5}'])(
    "refuses bounded text that holds no whole numbers: %s",
    (value) => {
      expect(brief(set("retriesJson", value))).toEqual([
        "error bad-params /root/activities/0/retriesJson/expression/value",
      ]);
    },
  );

  it.each(["40.0", "4e1", '"40.0"', '"1e1"', '""', "null", "true", "[3]"])(
    "refuses a bounded number written %s: the cell reads a plain whole number and nothing else",
    (written) => {
      const source = build.replace(
        /("maxSteps": \{\s*"typeName": "Int32",\s*"expression": \{\s*"type": "Literal",\s*"value": )[^\n]+/,
        `$1${written}`,
      );
      expect(source).not.toBe(build);
      const found = issuesOf(source);
      expect(found.map((i) => i.severity)).toEqual(["error"]);
      expect(found[0]?.pointer).toMatch(/^\/root\/activities\/0\/maxSteps/);
    },
  );

  it.each(['{"compile":1.0}', '{"compile":1e0}', '{"compile":1,"compile":9}', " ", null])(
    "refuses retries written %j, which the cell does not read",
    (value) => {
      expect(set("retriesJson", value)).toHaveLength(1);
    },
  );

  it("refuses a bounded input with no value: leaving it out is how a flow takes the default", () => {
    for (const [name, typeName] of [
      ["maxSteps", "Int32"],
      ["maxRounds", "Int32"],
      ["retriesJson", "String"],
    ] as const) {
      const found = after((d) => {
        step(d, "Begin")[name] = { typeName, expression: { type: "Literal" } };
      });
      expect(brief(found)).toEqual([`error loosened-floor /root/activities/0/${name}`]);
      expect(found[0]?.message).toContain("leave it out");
    }
    expect(after((d) => void delete step(d, "Begin").maxSteps)).toEqual([]);
  });

  it("refuses a bounded input from a variable, even one that nothing changes", () => {
    const from = (d: BrainFlow) => {
      d.variables.push({ id: "limit", name: "Limit", typeName: "Int32", value: "30" });
      step(d, "Begin").maxSteps = {
        typeName: "Int32",
        expression: { type: "Variable", value: { id: "limit", name: "Limit" } },
      };
    };
    const found = after(from);
    expect(brief(found)).toEqual(["error loosened-floor /root/activities/0/maxSteps/expression"]);
    expect(found[0]?.message).toMatch(
      /^Step Begin: Steps before the run halts.*1 to 100.*variable/,
    );
    const text = after((d) => {
      step(d, "Begin").retriesJson = {
        typeName: "String",
        expression: { type: "Variable", value: { id: "taskVariable", name: "Task" } },
      };
    });
    expect(brief(text)).toEqual(["error loosened-floor /root/activities/0/retriesJson/expression"]);
  });
});

describe("an input that comes from a variable", () => {
  const from = (id: unknown, typeName = "Boolean") => ({
    typeName,
    expression: { type: "Variable", value: { id, name: "Dry" } },
  });
  /** `Begin` takes `dryRun` from a variable, which starts as `value`. */
  const dry =
    (value: unknown, more: object = {}, typeName = "Boolean") =>
    (d: BrainFlow) => {
      d.variables.push({ id: "dry", name: "Dry", typeName, value, ...more });
      step(d, "Begin").dryRun = from("dry");
    };
  const variable = "/variables/5/value";

  it("takes one whose first value is one the input takes, whether or not a step sets it", () => {
    for (const value of ["true", "False", "", null]) expect(after(dry(value))).toEqual([]);
    expect(
      after((d) => {
        dry("true")(d);
        step(d, "Pick").taskJson = { typeName: "String", memoryReference: { id: "dry" } };
      }),
    ).toEqual([]);
  });

  it("refuses a first value that is no such thing", () => {
    const found = after(dry("perhaps"));
    expect(brief(found)).toEqual([`error bad-params ${variable}`]);
    expect(found[0]?.nodeId).toBe("Begin");
    expect(found[0]?.message).toMatch(/^Dry run of step Begin.*dry/);
  });

  it("finds a first value Elsa reads as 0", () => {
    const priority = (value: unknown) =>
      brief(
        after((d) => {
          d.variables.push({ id: "n", name: "N", typeName: "Int32", value });
          step(d, "Begin").priority = {
            typeName: "Int32",
            expression: { type: "Variable", value: { id: "n", name: "N" } },
          };
        }),
      );
    for (const value of ["30", "-5", "", null]) expect(priority(value)).toEqual([]);
    for (const value of ["abc", "1.5", "40.0", "1e1", "3000000000"]) {
      expect(priority(value)).toEqual([`error bad-params ${variable}`]);
    }
  });

  it("refuses one of another type, and an expression that names none", () => {
    const at = "/root/activities/0/dryRun/expression";
    for (const type of ["Int32", "String", "DateTime"]) {
      const found = after(dry("true", {}, type));
      expect(brief(found)).toEqual([`error bad-params ${at}/value`]);
      expect(found[0]?.message).toContain(type);
    }
    expect(brief(after(dry("[true]", { isArray: true })))).toEqual([
      `error bad-params ${at}/value`,
    ]);
    for (const value of [{ name: "Dry" }, { id: 7 }, "dry", null, undefined]) {
      const found = after((d) => {
        dry("true")(d);
        step(d, "Begin").dryRun = { typeName: "Boolean", expression: { type: "Variable", value } };
      });
      expect(brief(found)).toEqual([`error unknown-param ${at}`]);
    }
  });

  it("refuses one that cannot become a list, or a word of a fixed set", () => {
    const takes = (input: string, name: string, typeName: string, more: object = {}) =>
      brief(
        after((d) => {
          d.variables.push({ id: "v", name: "V", typeName, value: null, ...more });
          const at = input === "branches" ? "Split" : "Meet";
          step(d, at)[input] = {
            typeName: name,
            expression: { type: "Variable", value: { id: "v", name: "V" } },
          };
        }),
      ).filter((i) => i.includes("expression/value"));
    expect(takes("branches", "String[]", "Boolean")).toHaveLength(1);
    expect(takes("branches", "String[]", "String", { isArray: true })).toEqual([]);
    expect(takes("branches", "String[]", "String")).toEqual([]);
    expect(takes("mode", "FlowJoinMode", "Boolean")).toHaveLength(1);
    expect(takes("mode", "FlowJoinMode", "String", { isArray: true })).toHaveLength(1);
    expect(takes("mode", "FlowJoinMode", "String")).toEqual([]);
  });

  it("looks at every variable of one id: Elsa takes the last", () => {
    const found = after((d) => {
      d.variables.push({ id: "dry", name: "Dry", typeName: "Boolean", value: "true" });
      dry("perhaps")(d);
    });
    expect(brief(found)).toEqual(["error bad-params /variables/6/value"]);
  });

  it("refuses a first value that is not text: Elsa cannot load the file", () => {
    for (const value of [30, 101, true, {}]) {
      expect(brief(after(dry(value)))).toContain(`error schema ${variable}`);
    }
    expect(
      after((d) => {
        d.root.variables = [{ id: "dry", name: "Dry", typeName: "Boolean", value: true }];
        step(d, "Begin").dryRun = from("dry");
      }),
    ).toEqual([]);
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

  it("reads >=N.M as the cell does: 1 meets >=1.0, and >=1.1 needs 2", () => {
    const on = (written: string, engine: number) =>
      brief(
        issuesOf(
          changed(build, (d) => {
            d.requires.engine = written;
          }),
          { engine },
        ),
      );
    expect(on(">=1.0", 1)).toEqual([]);
    expect(on(">=1.0.0", 1)).toEqual([]);
    expect(on(">=1.1", 2)).toEqual([]);
    expect(on(">=1.1", 1)).toEqual(["error needs-newer-engine /requires/engine"]);
    for (const wrong of [">=1.", ">=01.0", ">=1.x"]) {
      expect(on(wrong, 2), wrong).toContain("error schema /requires/engine");
    }
    // The schema takes it, and the cell cannot hold it.
    expect(on(">=1.99999999999", 2)).toEqual(["error engine-too-low /requires/engine"]);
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

  it.each([undefined, new Map([["sample-check", ["1.0.0"]]])])(
    "refuses a range the cell cannot read, whether or not it knows the flows",
    (knownFlows) => {
      const source = changed(build, (d) => {
        d.requires.flows = { "sample-check": "^1.0.1000000000" };
      });
      const found = issuesOf(source, knownFlows ? { knownFlows } : { knownFlows: undefined });
      expect(brief(found)).toEqual(["error schema /requires/flows/sample-check"]);
      expect(found[0]?.message).toContain("nine digits");
    },
  );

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
