import { describe, expect, it } from "vitest";
import {
  amountText,
  boundText,
  checkBound,
  checkFloors,
  checkSchema,
  END,
  exactAmount,
  featureWords,
  fieldTitle,
  fieldValue,
  inFieldWords,
  LIMIT_SENTENCE,
  namesShown,
  rawWords,
} from "../src/index.ts";
import { catalog, graph, next, node } from "./helpers.ts";

describe("the words for a field in a problem", () => {
  it("are its title, as its field has it", () => {
    expect(fieldTitle("run_ttl_ms")).toBe("Run time limit");
    expect(fieldTitle("wait_ttl_ms")).toBe("Wait time limit");
    expect(fieldTitle("max_steps")).toBe("Max steps");
    expect(fieldTitle("maxSteps")).toBe("Max steps");
    expect(fieldTitle("waitSeconds")).toBe("Wait");
    expect(fieldTitle("deadline_ms")).toBe("Deadline");
    expect(fieldTitle("retriesJson")).toBe("Retries");
  });

  it("give a time in its unit, and a number with its thousands marked", () => {
    expect(fieldValue("wait_ttl_ms", 259_200_000)).toBe("3 days");
    expect(fieldValue("run_ttl_ms", 7_200_000)).toBe("2 hours");
    expect(fieldValue("waitSeconds", 30)).toBe("30 seconds");
    expect(fieldValue("max_entries", 50_000)).toBe("50,000");
    expect(fieldValue("max_depth", 7)).toBe("7");
  });

  it("give a time with its unit, whatever it is: below 0, or not a whole second", () => {
    expect(fieldValue("step_ttl_ms", -1500)).toBe("-1.5 seconds");
    expect(fieldValue("step_ttl_ms", 1500)).toBe("1.5 seconds");
    expect(fieldValue("deadline_ms", 750)).toBe("0.75 seconds");
    expect(fieldValue("waitSeconds", -1)).toBe("-1 second");
    expect(fieldTitle("step_ttl_ms")).toBe("Step time limit");
  });

  it("are the same under a field as in the problem", () => {
    const f = { param: "step_ttl_ms", min: 10_000 };
    expect(boundText(f, -1500, "ms")).toBe("The least the app allows is 10 seconds");
    expect(checkBound(f, -1500, "/x", "Step time limit")?.message).toBe(
      `Step time limit is -1.5 seconds. ${boundText(f, -1500, "ms")}.`,
    );
    expect(boundText({ param: "n", min: 1, zero: "unbounded" }, -1)).toBe(
      "The least the app allows is 1 (0 means no limit)",
    );
    expect(boundText({ param: "n", max: 6 }, 6)).toBeNull();
    expect(boundText({ param: "n", min: 1, zero: "unbounded" }, 0)).toBeNull();
  });

  it("say what the app allows, in the field's words and units", () => {
    const f = { param: "wait_ttl_ms", max: 172_800_000 };
    const issue = checkBound(f, 259_200_000, "/limits/wait_ttl_ms", fieldTitle(f.param));
    expect(issue?.message).toBe("Wait time limit is 3 days. The most the app allows is 2 days.");
    const low = checkBound({ param: "deadline_ms", min: 60_000 }, 1000, "/x", {
      of: "step look",
      field: "Deadline",
    });
    expect(low?.message).toBe(
      "Step look: Deadline is 1 second. The least the app allows is 1 minute.",
    );
    const noted = checkBound({ param: "n", max: 5 }, 9, "/x", {
      of: "step Begin",
      field: "Retries for compile",
      note: "each stage's retry count",
    });
    expect(noted?.message).toBe(
      "Step Begin: Retries for compile is 9. The most the app allows is 5 (each stage's retry count).",
    );
    const many = checkBound({ param: "tools", maxItems: 2 }, ["a", "b", "c"], "/x", {
      of: "step fold, call 1",
      field: "Allowed tools",
    });
    expect(many?.message).toBe(
      "Step fold, call 1: Allowed tools has 3 items. The most the app allows is 2.",
    );
  });

  it("name the step a value is of", () => {
    const g = graph([node("find", { params: { max_depth: 7 } })], [next("find", END)]);
    expect(checkFloors(g, catalog)[0]?.message).toBe(
      "Step find: Max depth is 7. The most the app allows is 6.",
    );
  });

  it("show no raw name and no milliseconds, in any limit problem", () => {
    const g = graph(
      [
        node("find", { params: { max_depth: 7, max_entries: 60_000, deadline_ms: 20_000 } }),
        node("again", { kind: "loop", action: undefined, maxIterations: 11 }),
        node("look", { params: { deadline_ms: "soon", max_depth: [1] } }),
      ],
      [next("find", "again"), { from: "again", to: "look", kind: "body" }, next("again", END)],
      { limits: { max_steps: 500 } },
    );
    const issues = checkFloors(g, catalog);
    expect(issues).toHaveLength(7);
    for (const i of issues) expect(rawWords(i.message), i.message).toEqual([]);
  });

  it("are found raw when a file's own name or a number of ms shows", () => {
    expect(rawWords("limit wait_ttl_ms is 259200000, above run_ttl_ms (7200000)")).toEqual([
      "wait_ttl_ms",
      "run_ttl_ms",
    ]);
    expect(rawWords("maxSteps is 101")).toEqual(["maxSteps"]);
    expect(rawWords("Deadline, 1500 ms, is too short")).toEqual(["1500 ms"]);
    expect(rawWords("Deadline, 1,500.5 ms, is too short")).toEqual(["1,500.5 ms"]);
    expect(rawWords("Wait time limit, 3 days, is longer than the run time limit, 2 hours")).toEqual(
      [],
    );
  });
});

describe("the names a problem shows", () => {
  const doc = {
    stage_id: "look_around",
    template: "Read {{issue.body}} first",
    action: "repos.find",
    limits: { wait_ttl_ms: 1000 },
  };
  const schema = {
    properties: { stage_id: {}, template_file: {}, format: {} },
    required: ["kind"],
  };

  it("are the file's own names, with dots or in capitals, and a field's name in quotes", () => {
    expect(namesShown("step look_around has both template and template_file", doc, schema)).toEqual(
      ["template_file"],
    );
    expect(namesShown("takes a variable and does not say which (value.id)", doc)).toEqual([
      "value.id",
    ]);
    expect(namesShown("does not say which flow it starts (CALLEE)", doc)).toEqual(["(CALLEE)"]);
    expect(namesShown('set "format": 2', doc, schema)).toEqual(['"format"']);
    expect(namesShown('missing field "kind"', doc, schema)).toEqual(['"kind"']);
    expect(namesShown("Wait time limit, 1500 ms, is too short", doc)).toEqual(["1500 ms"]);
  });

  it("are a name in quotes the schema does not have, and one the file only writes in its prose", () => {
    expect(namesShown('Bogus is not a field here: "bogus_ms"', doc, schema)).toEqual([
      '"bogus_ms"',
    ]);
    const described = { ...doc, description: "Keep wait_ttl_ms short, as repos.find is slow" };
    expect(namesShown("wait_ttl_ms is too short", described)).toEqual(["wait_ttl_ms"]);
    // A value of its own, whole, is the person's; so is a folder of a path it has, and a value
    // the catalog lists for them to write.
    expect(namesShown("step look_around runs repos.find", described, schema)).toEqual([]);
    const filed = { ...doc, file: "flows/look_about/1.0.0.json" };
    expect(namesShown("the file is in folder look_about", filed)).toEqual([]);
    const listed = { delivery_actions: [{ id: "open_pull_request" }] };
    expect(namesShown('one of "push", "open_pull_request"', doc, schema, listed)).toEqual([]);
    expect(namesShown('one of "push", "open_pull_request"', doc, schema)).toEqual([
      '"open_pull_request"',
    ]);
  });

  it("leave out what the file holds as a value, what is quoted as one, and template words", () => {
    expect(namesShown("step look_around runs repos.find", doc, schema)).toEqual([]);
    expect(namesShown('write it as ">=2", or one of "desktop", "saas"', doc, schema)).toEqual([]);
    expect(
      namesShown("{{issue.body}} is filled by nothing: use {{prior.status_line}}", doc),
    ).toEqual([]);
  });
});

describe("a problem the schema finds, in the field's words", () => {
  const worded = (message: string, pointer = "/stages/0") =>
    inFieldWords({ code: "schema", severity: "error", message, pointer }).message;

  it("names a field by its title", () => {
    expect(worded('missing field "stage_id"')).toBe("Stage id is missing");
    expect(worded('unknown field "template_file"')).toBe("Template file is not a field here");
    expect(worded("must have property on_fail when property on_pass is present")).toBe(
      "On fail must be given with On pass",
    );
    expect(worded("must have properties gate_id, max_turns when property type is present")).toBe(
      "Gate id and Max turns must be given with Type",
    );
  });

  it("gives a bound in the field's unit, and kinds of value in words", () => {
    expect(worded("must be >= 1000", "/limits/step_ttl_ms")).toBe("must be at least 1 second");
    expect(worded("must be <= 86400", "/limits/waitSeconds")).toBe("must be at most 1 day");
    expect(worded("must be > 0", "/limits/max_steps")).toBe("must be more than 0");
    expect(worded("must be < 10", "/limits/max_steps")).toBe("must be less than 10");
    expect(worded("must be integer")).toBe("must be a whole number");
    expect(worded("must be string,null")).toBe("must be text or nothing");
    expect(worded('must be one of "a", "b"')).toBe('must be one of "a", "b"');
  });

  it("leaves every other problem as it is", () => {
    const other = { code: "unknown-target" as const, severity: "error" as const, message: "x" };
    expect(inFieldWords(other)).toBe(other);
  });
});

describe("the shape of a limit problem", () => {
  it("is the place, the field and its value, then the limit", () => {
    for (const ok of [
      "Step Begin: Steps before the run halts is 500. The most the app allows is 100.",
      "Step Begin: Retries for compile is 9. The most the app allows is 5 (each stage's retry count).",
      "Wait time limit is 3 days. The most it can be is the run time limit, 2 hours.",
      "Step look: Deadline is 0.5 seconds. The least the app allows is 1 minute.",
      "The pack: Playbooks has 11 items. The most the app allows is 10.",
    ])
      expect(ok).toMatch(LIMIT_SENTENCE);
    for (const wrong of [
      "Max depth of step find, 7, is above what the app allows, 6",
      "Wait time limit, 3 days, is longer than the run time limit, 2 hours",
    ])
      expect(wrong).not.toMatch(LIMIT_SENTENCE);
  });
});

describe("a number in a problem", () => {
  const worded = (message: string, pointer: string) =>
    inFieldWords({ code: "schema", severity: "error", message, pointer }).message;

  it("is exactly the bound the rules give, never read through a double", () => {
    expect(worded("must be <= 18446744073709551615", "/stages/0/count")).toBe(
      "must be at most 18,446,744,073,709,551,615",
    );
    expect(worded("must be >= -9223372036854775808", "/stages/0/count")).toBe(
      "must be at least -9,223,372,036,854,775,808",
    );
    expect(worded("must be <= 18446744073709551615", "/limits/run_ttl_ms")).toBe(
      "must be at most 18,446,744,073,709,551.615 seconds",
    );
  });

  it("keeps its unit when it is a fraction", () => {
    expect(amountText(1500.5, "ms")).toBe("1.5005 seconds");
    expect(amountText(-1500.5, "ms")).toBe("-1.5005 seconds");
    expect(amountText(1.25, "ms")).toBe("0.00125 seconds");
    expect(amountText(-1.25, "ms")).toBe("-0.00125 seconds");
    expect(amountText(12.345, "ms")).toBe("0.012345 seconds");
    expect(amountText(0.5, "ms")).toBe("0.0005 seconds");
    expect(exactAmount("1000.0", "ms")).toBe("1 second");
    expect(exactAmount("-0.0", "ms")).toBe("0 seconds");
    expect(amountText(2.5, "s")).toBe("2.5 seconds");
    expect(fieldValue("step_ttl_ms", 1500.5)).toBe("1.5005 seconds");
    expect(worded("must be >= 1000.5", "/limits/step_ttl_ms")).toBe(
      "must be at least 1.0005 seconds",
    );
  });

  it("keeps large safe integers exact in milliseconds without rounding through Number", () => {
    expect(amountText(9007199254740991, "ms")).toBe("9,007,199,254,740.991 seconds");
    expect(amountText(9007199254740990, "ms")).toBe("9,007,199,254,740.99 seconds");
    expect(amountText(-9007199254740991, "ms")).toBe("-9,007,199,254,740.991 seconds");
    expect(fieldValue("deadline_ms", 9007199254740991)).toBe("9,007,199,254,740.991 seconds");
  });

  it("keeps scientific notation as written with its unit when it cannot convert cleanly", () => {
    expect(amountText(1e-7, "ms")).toBe("1e-7 milliseconds");
    expect(amountText(1e-7, "s")).toBe("1e-7 seconds");
    expect(amountText(1e21, "ms")).toBe("1e+21 milliseconds");
    expect(amountText(1e-7)).toBe("1e-7");
    expect(worded("must be >= 1e-7", "/limits/step_ttl_ms")).toBe(
      "must be at least 1e-7 milliseconds",
    );
    expect(worded("must be >= 1e-7", "/limits/waitSeconds")).toBe("must be at least 1e-7 seconds");
  });

  it("handles long runs of zeros linearly without regex backtracking", () => {
    const zeros = "0".repeat(50_000);
    const start = performance.now();
    expect(exactAmount(`1.${zeros}1`, "ms")).toBe(`0.001${zeros}1 seconds`);
    expect(exactAmount(`0.${zeros}1`, "s")).toBe(`0.${zeros}1 seconds`);
    expect(exactAmount(`${zeros}1`, "s")).toBe("1 second");
    expect(exactAmount(`1.${zeros}`, "s")).toBe("1 second");
    expect(performance.now() - start).toBeLessThan(200);
  });
});

describe("an engine feature, in words", () => {
  const action = catalog.actions[0]!;
  it.each([
    ["field:WorkflowDef.changelog", "the Changelog field"],
    ["field:ExactCall.provider_turn.allowed_tools", "the Allowed tools field"],
    ["field:retry", "the Retry field"],
    ["param:max_depth", "the Max depth parameter"],
    ["kind:branch", "branch steps"],
    ["stage_kind:fanout", "fanout steps"],
    ["target:goto", "going to another step"],
    ["target:complete", "ending the run as complete"],
    ["delivery_action:open_pull_request", "the Open pull request delivery"],
    ["template_var:issue.title", "the {{issue.title}} template value"],
    ["event_field:flow_version", "the Flow version event field"],
    ["format:2", "format 2"],
    ["trigger:push", "the push trigger"],
    [`action:${action.id}`, `the ${action.title} action`],
    [`call:${action.id}`, `the ${action.title} call`],
    ["action:not.there", "the not.there action"],
    ["something:else", "something:else"],
  ])("%s is %s", (feature, words) => {
    expect(featureWords(feature, catalog)).toBe(words);
  });

  it("takes the title the source gives a kind of step", () => {
    const kinds = (id: string) => (id === "fanout" ? "Fan-out" : undefined);
    expect(featureWords("stage_kind:fanout", catalog, kinds)).toBe("fan-out steps");
  });
});

describe("problems that read alike", () => {
  it("stay apart when their rules are not the same", () => {
    const found = checkSchema({ allOf: [false, { not: {} }] }, 1);
    expect(found).toHaveLength(2);
  });

  it("stay apart when the fields are not the same, and keep the file's name in the details", () => {
    const words = (f: string) =>
      inFieldWords({
        code: "schema",
        severity: "error",
        message: `unknown field "${f}"`,
        pointer: "/stages/0",
      });
    const [ms, s] = [words("bogus_ms"), words("bogus_seconds")];
    expect(ms.message).not.toBe(s.message);
    expect(ms.detail).toContain("bogus_ms");
    expect(s.detail).toContain("bogus_seconds");
  });
});
