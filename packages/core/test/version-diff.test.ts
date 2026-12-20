import { describe, expect, it } from "vitest";
import { type DiffOptions, diffVersions } from "../src/index.ts";
import { catalog } from "./helpers.ts";
import { read, type ToyFlow, text, toy, toyVersions } from "./toy-source.ts";

const diff = (a: ToyFlow, b: ToyFlow, opts: Partial<DiffOptions> = {}) =>
  diffVersions(toyVersions, read(text(a)), read(text(b)), {
    catalog,
    texts: [text(a), text(b)],
    ...opts,
  });
const lines = (d: ReturnType<typeof diff>) =>
  d.changes.map((c) => `${c.breaks ? "! " : ""}${c.text}`);

const base = toy("sample.one", "1.0.0", [
  { id: "a", does: "repos.find", with: { max_depth: 1 } },
  { id: "b", does: "repos.report" },
]);

describe("two versions of a flow in words", () => {
  it("says what changed in a step, and that nobody is broken", () => {
    const next = { ...base, version: "1.0.1", note: "Deeper" };
    next.steps = [{ ...base.steps[0]!, with: { max_depth: 2 } }, base.steps[1]!];
    const d = diff(base, next);
    expect(lines(d)).toEqual(["Step a: max_depth changed from 1 to 2"]);
    expect(d).toMatchObject({ bump: "patch", formatting: false, same: false });
    expect(d.stamps).toEqual(["The version was 1.0.0 and is 1.0.1", 'The note is now "Deeper"']);
  });

  it("marks what breaks callers, with the rule that says so", () => {
    const d = diff(base, { ...base, steps: [{ ...base.steps[0]!, does: "pr.open" }] });
    const step = d.changes.find((c) => c.step === "a" && c.about === "step");
    expect(step).toMatchObject({ breaks: true, bump: "major" });
    expect(step?.why).toEqual(["step a changed from action:repos.find to action:pr.open"]);
    const gone = d.changes.find((c) => c.text.startsWith("Step b was removed"));
    expect(gone?.breaks).toBe(true);
    expect(d.bump).toBe("major");
  });

  it("gives a rule its own line when no one change shows it", () => {
    const d = diff(
      { ...base, inputs: { depth: { type: "integer", default: 1 } } },
      { ...base, inputs: { depth: { type: "integer" } } },
    );
    expect(d.changes).toHaveLength(1);
    expect(d.changes[0]).toMatchObject({ breaks: true, why: ["input depth is now required"] });
    const none = diff(base, { ...base, steps: [base.steps[0]!] });
    expect(none.changes.some((c) => c.about === "rule" && /outcome/.test(c.text))).toBe(true);
  });

  it("lists routes that came, went or go elsewhere", () => {
    const steps = [
      { id: "a", does: "repos.find", on: { failed: "c", limited: "c" } },
      { id: "b", does: "repos.report" },
      { id: "c", does: "repos.report" },
    ];
    const d = diff(
      toy("x", "1.0.0", steps),
      toy("x", "1.0.0", [
        { ...steps[0]!, on: { failed: "end", found: "b" } },
        steps[1]!,
        steps[2]!,
      ]),
    );
    expect(d.changes.filter((c) => c.about === "route").map((c) => c.text)).toEqual([
      "Step a, on failed: goes to the end (it went to c)",
      "Step a, on found: a new route, to b",
      "Step a, on limited: the route to c was removed",
    ]);
  });

  it("says nothing of the routes of a step that came or went", () => {
    const d = diff(base, { ...base, steps: [...base.steps, { id: "z", does: "repos.report" }] });
    const about = d.changes.filter((c) => c.step === "z");
    expect(about.map((c) => c.text)).toEqual(["Step z was added (repos.report)"]);
  });

  it("says when a step moved", () => {
    const steps = ["a", "b", "c", "d"].map((id) => ({ id, does: "repos.report" }));
    const order = [steps[0]!, steps[2]!, steps[3]!, steps[1]!];
    const d = diff(toy("x", "1.0.0", steps), toy("x", "1.0.0", order));
    expect(lines(d)).toContain("Step b moved from place 2 to place 4");
    expect(d.changes.filter((c) => c.kind === "moved" && c.about === "step")).toHaveLength(1);
  });

  it("calls a change of spacing and key order formatting, and nothing else", () => {
    const { steps, ...rest } = base;
    const a = read(text(base));
    const other = JSON.stringify({ steps, ...rest });
    const texts = [text(base), other] as const;
    const d = diffVersions(toyVersions, a, read(other), { catalog, texts });
    expect(d).toMatchObject({ changes: [], stamps: [], formatting: true, bump: "none" });
    const same = diffVersions(toyVersions, a, read(text(base)), {
      catalog,
      texts: [text(base), text(base)],
    });
    expect(same).toMatchObject({ formatting: false, same: true });
    const spaced = diffVersions(toyVersions, a, read(text(base)), {
      catalog,
      texts: [text(base), JSON.stringify(base)],
    });
    expect(spaced).toMatchObject({ formatting: true, same: false });
  });

  it("never says that nothing changed when something did", () => {
    // `on` is compared through the graph, which does not show a route to a step that is not there.
    const odd = { ...base, steps: [{ ...base.steps[0]!, on: {} }, base.steps[1]!] };
    const d = diff(base, odd);
    expect(d.formatting).toBe(false);
    expect(d.changes.map((c) => c.text)).toEqual(["Step a: its routes are written another way"]);
    const blind = { ...toyVersions, outline: () => [] };
    const other = { ...base, title: "Other" };
    expect(
      diffVersions(blind, read(text(base)), read(text(other)), { catalog }).changes[0]?.text,
    ).toBe("Something else in the definition changed: see the text");
  });
});
