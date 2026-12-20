import { describe, expect, it } from "vitest";
import {
  boundText,
  checkBound,
  checkFloors,
  END,
  fieldTitle,
  fieldValue,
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
    expect(boundText(f, -1500, "ms")).toBe("is below what the app needs, 10 seconds");
    expect(checkBound(f, -1500, "/x", "Step time limit")?.message).toBe(
      `Step time limit, -1.5 seconds, ${boundText(f, -1500, "ms")}`,
    );
    expect(boundText({ param: "n", max: 6 }, 6)).toBeNull();
    expect(boundText({ param: "n", min: 1, zero: "unbounded" }, 0)).toBeNull();
  });

  it("say what the app allows, in the field's words and units", () => {
    const f = { param: "wait_ttl_ms", max: 172_800_000 };
    const issue = checkBound(f, 259_200_000, "/limits/wait_ttl_ms", fieldTitle(f.param));
    expect(issue?.message).toBe("Wait time limit, 3 days, is above what the app allows, 2 days");
    const low = checkBound({ param: "deadline_ms", min: 60_000 }, 1000, "/x", "Deadline");
    expect(low?.message).toBe("Deadline, 1 second, is below what the app needs, 1 minute");
  });

  it("name the step a value is of", () => {
    const g = graph([node("find", { params: { max_depth: 7 } })], [next("find", END)]);
    expect(checkFloors(g, catalog)[0]?.message).toBe(
      "Max depth of step find, 7, is above what the app allows, 6",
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
