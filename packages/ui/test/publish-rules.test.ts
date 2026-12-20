import { describe, expect, it } from "vitest";
import { type Candidate, rulesOf, summaryOf } from "../src/publish/rules.ts";
import { sourceOf } from "../src/sources.ts";
import { flow, packText } from "./flows-app.tsx";

const lite = sourceOf("lite");
const desktop = sourceOf("desktop");
const packRules = rulesOf(lite, lite.contract!([]));
const flowRules = rulesOf(desktop, desktop.contract!([]));

/** A version that is on origin/main, with its text there. */
const shipped = (version: string, text: string) => ({
  version,
  published: true,
  text,
  doc: JSON.parse(text),
});
const OLD = [
  shipped("1.0.0", packText("pack.json")),
  shipped("1.1.0", packText("pack-1.1.0.json")),
];
/** The newest sample pack, with its playbooks changed. */
function pack(change: (w: Record<string, unknown>, i: number) => void = () => {}): Candidate {
  const doc = JSON.parse(packText("pack-1.1.1.json"));
  for (const [i, w] of doc.workflows.entries()) change(w, i);
  return { version: "1.1.1", text: JSON.stringify(doc, null, 2), published: OLD };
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
    const plain = pack((w) => {
      delete w.changelog;
    });
    const said = packRules.problems({ ...plain, published: [] });
    for (const id of ["paper-plane", "quick-card"]) {
      for (const what of ["which engine", "changelog note"]) {
        expect(said.some((p) => p.includes(`playbook ${id}`) && p.includes(what))).toBe(true);
      }
    }
  });

  it("measures each playbook from the last version it had, not only from the newest pack", () => {
    // Gone in 1.1.0, and back as it was, but under another version.
    const without = JSON.parse(OLD[1]!.text);
    without.workflows.splice(1, 1);
    const back = JSON.parse(OLD[0]!.text).workflows[1];
    const c = ready();
    const doc = JSON.parse(c.text);
    doc.version = "1.2.0";
    doc.workflows[1] = { ...back, version: "7.0.0", changelog: "Is back" };
    const published = [OLD[0]!, shipped("1.1.0", JSON.stringify(without))];
    const said = packRules.problems({ version: "1.2.0", text: JSON.stringify(doc), published });
    expect(said.join("\n")).toContain("nothing changed in playbook quick-card");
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
    version,
    text: JSON.stringify({ ...JSON.parse(flow("sample.one", version)), title }, null, 2),
    published: [shipped("1.0.0", flow("sample.one"))],
  });

  it("is new, above every published one, and raised enough", () => {
    expect(flowRules.problems(next("1.0.1"))).toEqual([]);
    expect(flowRules.problems(next("1.0.0"))[0]).toContain("published already");
    const newer = [...next("1.0.1").published, shipped("1.2.0", flow("sample.one", "1.2.0"))];
    expect(flowRules.problems({ ...next("1.0.1"), published: newer })[0]).toBe(
      "1.2.0 is published, and newer",
    );
    const renamed = next("1.0.1");
    const doc = JSON.parse(renamed.text);
    doc.stages[0].stage_id = "renamed-step";
    const said = flowRules.problems({ ...renamed, text: JSON.stringify(doc) });
    expect(said.join("\n")).toContain("needs version 2.0.0 or higher");
  });

  it("is not measured against a published one that cannot be read", () => {
    const published = [
      { version: "1.0.0", published: true, text: null, doc: null, why: "git said no" },
    ];
    expect(flowRules.problems({ ...next("1.0.1"), published })).toContain(
      "1.0.0 is published, and cannot be read: git said no",
    );
  });

  it("does not take the note of the version before it for its own", () => {
    const noted = (version: string, changelog: string) =>
      JSON.stringify({ ...JSON.parse(flow("sample.one", version)), format: 2, changelog });
    const published = [shipped("1.0.0", noted("1.0.0", "Starts."))];
    const note = (changelog: string) =>
      flowRules.note({ version: "1.0.1", text: noted("1.0.1", changelog), published });
    expect(note("Starts.")).toBe("");
    expect(note(" Lists more. ")).toBe("Lists more.");
    const said = (changelog: string) =>
      flowRules.problems({ version: "1.0.1", text: noted("1.0.1", changelog), published }).join();
    expect(said("Starts.")).toContain("no changelog note of its own");
    expect(said("Lists more.")).not.toContain("changelog");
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
