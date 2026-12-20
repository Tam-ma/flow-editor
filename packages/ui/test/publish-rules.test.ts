import { describe, expect, it } from "vitest";
import { type Candidate, rulesOf, summaryOf } from "../src/publish/rules.ts";
import { sourceOf } from "../src/sources.ts";
import { flow, packText } from "./flows-app.tsx";

const lite = sourceOf("lite");
const desktop = sourceOf("desktop");
const packRules = rulesOf(lite, lite.contract!([]));
const flowRules = rulesOf(desktop, desktop.contract!([]));

const OLD = ["pack.json", "pack-1.1.0.json"].map(packText);
/** The newest sample pack, with its playbooks changed. */
function pack(change: (w: Record<string, unknown>, i: number) => void = () => {}): Candidate {
  const doc = JSON.parse(packText("pack-1.1.1.json"));
  for (const [i, w] of doc.workflows.entries()) change(w, i);
  return {
    id: "sample-pack",
    version: "1.1.1",
    text: JSON.stringify(doc, null, 2),
    published: ["1.0.0", "1.1.0"],
    base: OLD[1]!,
    earlier: OLD.map((t) => JSON.parse(t)),
  };
}
const NEEDS = { engine: ">=3", gateway: ">=0.2.0" };
const ready = () =>
  pack((w) => {
    if (w.workflow_id === "paper-plane") w.requires = NEEDS;
  });

describe("a Lite pack", () => {
  it("is ready when each playbook with a new version says what it needs and what changed", () => {
    expect(packRules.problems(ready())).toEqual([]);
    expect(packRules.note(ready())).toBe("Fold slowly");
    const without = (field: string) => {
      const c = pack((w) => {
        if (w.workflow_id !== "paper-plane") return;
        w.requires = NEEDS;
        delete w[field];
      });
      return packRules.problems(c).join("\n");
    };
    expect(without("requires")).toContain('{"engine": ">=3", "gateway": ">=0.2.0"}');
    expect(without("changelog")).toContain("changelog note");
  });

  it("needs both in its first version too, for every playbook", () => {
    const first = { ...pack(), published: [], earlier: [] };
    delete (first as Partial<Candidate>).base;
    const said = packRules.problems(first);
    for (const id of ["paper-plane", "quick-card"]) {
      expect(said.some((p) => p.startsWith(`${id}: `) && p.includes("requires"))).toBe(true);
    }
  });

  it("names each changed playbook when there are several notes", () => {
    const both = pack((w) => {
      w.version = "1.1.9";
      w.changelog = `About ${w.workflow_id}`;
    });
    expect(packRules.note(both)).toBe(
      "- paper-plane: About paper-plane\n- quick-card: About quick-card",
    );
  });
});

describe("any version", () => {
  const next = (version: string, title = "Other"): Candidate => ({
    id: "sample.one",
    version,
    text: JSON.stringify({ ...JSON.parse(flow("sample.one", version)), title }, null, 2),
    published: ["1.0.0"],
    base: flow("sample.one"),
    earlier: [],
  });

  it("is new, above every published one, and raised enough", () => {
    expect(flowRules.problems(next("1.0.1"))).toEqual([]);
    expect(flowRules.problems(next("1.0.0"))[0]).toContain("published already");
    expect(flowRules.problems({ ...next("1.0.1"), published: ["1.0.0", "1.2.0"] })[0]).toBe(
      "1.2.0 is published, and newer",
    );
    const renamed = next("1.0.1");
    const doc = JSON.parse(renamed.text);
    doc.stages[0].stage_id = "renamed-step";
    const said = flowRules.problems({ ...renamed, text: JSON.stringify(doc) });
    expect(said.join("\n")).toContain("major");
  });

  it("is refused with each error the editor shows", () => {
    expect(flowRules.problems({ ...next("1.0.1"), text: "{" })[0]).toContain("not valid JSON");
  });

  it("is not published while the checkout's contract cannot be used", () => {
    const contract = desktop.contract!([]);
    const broken = { ...contract, errors: [{ file: "flow.schema.json", message: "no" }] };
    expect(rulesOf(desktop, broken).problems(next("1.0.1"))[0]).toContain("flow.schema.json");
  });
});

it("makes a short line of the note for the title", () => {
  expect(summaryOf("\n- Folds it twice.\n\nMore.")).toBe("Folds it twice");
  expect(summaryOf("")).toBe("");
  const long = summaryOf("word ".repeat(60));
  expect(long.length).toBeLessThan(102);
  expect(long.endsWith("word…")).toBe(true);
});
