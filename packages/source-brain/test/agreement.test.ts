import { readFileSync } from "node:fs";
import { type IssueCode, parseEngineRequirement, validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { brainBump, brainSatisfies, invalidLoops, validateFlows } from "../src/index.ts";
import { activitiesUnder } from "../src/types.ts";
import { type BoundKind, cases } from "./agreement/cases.ts";
import { adapter, build, catalog, changed, step, text } from "./helpers.ts";

/** What Tamma's own code said about the same cases: see contract/README.md. */
const tamma = JSON.parse(
  readFileSync(new URL("../fixtures/agreement/tamma.json", import.meta.url), "utf8"),
) as {
  files: Record<string, { parses: boolean; valid: boolean; loads: boolean }>;
  bumps: Record<string, string>;
  ranges: boolean[];
  graphs: Record<string, string[]>;
  sets: Record<string, { history: boolean; subflows: boolean }>;
  walks: Record<string, string[]>;
  numbers: (number | null)[];
  bounds: boolean[];
  engines: number[];
};
const all = cases();
const doc = (text: string) => adapter.parse(text).doc;

describe("the editor agrees with Tamma", () => {
  it("has an answer for every case", () => {
    expect(Object.keys(tamma.files).sort()).toEqual(all.files.map((c) => c.name).sort());
    expect(Object.keys(tamma.bumps).sort()).toEqual(all.bumps.map((c) => c.name).sort());
    expect(Object.keys(tamma.graphs)).toHaveLength(all.graphs.length);
    expect(Object.keys(tamma.sets)).toHaveLength(all.sets.length);
    expect(tamma.ranges).toHaveLength(all.ranges.length);
    expect(Object.keys(tamma.walks).sort()).toEqual(all.walks.map((c) => c.name).sort());
    expect(tamma.numbers).toHaveLength(all.numbers.length);
    expect(tamma.bounds).toHaveLength(all.bounds.length);
    expect(tamma.engines).toHaveLength(all.engines.length);
  });

  // The checks of a file's shape, version and path; the others look at what it does.
  const SHAPE = new Set<IssueCode>([
    "parse",
    "schema",
    "version-bump",
    "path-mismatch",
    "duplicate-step",
    "engine-too-low",
  ]);
  /** Refused here and not by Tamma's test: its validator does not look at `propertyNames`. */
  const STRICTER = new Set(["sub-flow with capitals"]);
  it.each(all.files.map((c) => [c.name, c] as const))("on a file: %s", (name, c) => {
    const { issues } = validateText(adapter, c.text, { catalog, file: c.path });
    const refused = issues.filter((i) => i.severity === "error" && SHAPE.has(i.code));
    const { parses, valid, loads } = tamma.files[name]!;
    const fine = parses && valid && loads && !STRICTER.has(name);
    expect(refused.length === 0, JSON.stringify(refused)).toBe(fine);
  });

  it.each(all.bumps.map((c) => [c.name, c] as const))("on the bump for: %s", (name, c) => {
    if (tamma.bumps[name] === "throws") {
      // Two of one name: Tamma cannot compare the files at all, so one of them must be refused.
      const named = [c.before, c.after].flatMap((t) =>
        validateText(adapter, t, { catalog }).issues.filter(
          (i) => i.severity === "error" && /^\/(in|out)puts\/\d+\/name$/.test(i.pointer ?? ""),
        ),
      );
      expect(named).toHaveLength(1);
      return;
    }
    expect(brainBump(doc(c.before), doc(c.after), c.earlier.map(doc)).bump).toBe(tamma.bumps[name]);
  });

  it("on every version and range", () => {
    const wrong = all.ranges.filter(
      (c, i) => brainSatisfies(c.version, c.range) !== tamma.ranges[i],
    );
    expect(wrong).toEqual([]);
  });

  it("on the loops Elsa stops at", () => {
    const refused = all.graphs.filter((c) => tamma.graphs[c.name]!.length > 0);
    expect(refused.length).toBeGreaterThan(50);
    for (const c of all.graphs) {
      const found = invalidLoops(
        c.entry,
        c.edges.map(([from, to]) => ({ from, to })),
      );
      expect(found.map((b) => `${b.from} ${b.to}`).sort(), c.name).toEqual(tamma.graphs[c.name]);
    }
  });

  it.each(all.sets.map((c) => [c.name, c] as const))("on a set of files: %s", (name, c) => {
    const { files, other } = validateFlows(
      c.files.map((f) => ({ text: f.text, file: f.path })),
      { catalog },
      { complete: true },
    );
    const errors = [...files.flat(), ...other].filter((i) => i.severity === "error");
    const of = (code: IssueCode) => errors.filter((i) => i.code === code);
    const said = {
      history: of("version-bump").length === 0,
      subflows: of("unsatisfied-range").length + of("unknown-flow").length === 0,
    };
    expect(said, JSON.stringify(errors.map((i) => i.message))).toEqual(tamma.sets[name]);
    // And nothing else is wrong with them.
    const codes: IssueCode[] = ["version-bump", "unsatisfied-range", "unknown-flow"];
    expect(errors.filter((i) => !codes.includes(i.code))).toEqual([]);
  });

  it.each(all.walks.map((c) => [c.name, c] as const))(
    "on the activities in a file, with one in: %s",
    (name, c) => {
      const root = (JSON.parse(c.text) as { root: unknown }).root;
      const found = activitiesUnder(root).map((a) => `${a.type} ${a.inputs.join(",")}`);
      expect(found.sort()).toEqual([...tamma.walks[name]!].sort());
    },
  );

  it.each(all.numbers.map((c, i) => [JSON.stringify(c), c, i] as const))(
    "on the number a step reads: %s",
    (_, c, i) => {
      const flow = changed(build, (d) => {
        d.variables.push(c.variable as never);
        step(d, "Begin").priority = { typeName: "Int32", expression: c.expression };
      });
      const said = validateText(adapter, text(flow), { catalog }).issues;
      // Whatever is accepted is read as the number it says.
      if (said.some((x) => x.severity === "error")) return;
      const value = c.expression.type === "Literal" ? c.expression.value : c.variable.value;
      expect(tamma.numbers[i]).toBe(Number(value ?? 0));
    },
  );

  it("on the numbers Elsa cannot read, which are all refused", () => {
    const refused = (c: (typeof all.numbers)[number]) =>
      validateText(
        adapter,
        text(
          changed(build, (d) => {
            d.variables.push(c.variable as never);
            step(d, "Begin").priority = { typeName: "Int32", expression: c.expression };
          }),
        ),
        { catalog },
      ).issues.some((x) => x.severity === "error");
    const unread = all.numbers.filter((_, i) => tamma.numbers[i] === null);
    expect(unread.length).toBeGreaterThan(4);
    expect(unread.filter((c) => !refused(c))).toEqual([]);
  });

  /** The sample catalog's inputs with each kind of bound. */
  const BOUNDED: Record<BoundKind, { name: string; min: number; max: number }> = {
    plain: { name: "maxSteps", min: 1, max: 100 },
    "zero or less": { name: "waitSeconds", min: 60, max: 86400 },
    "below zero": { name: "maxProbes", min: 0, max: 5 },
    "each number": { name: "retriesJson", min: 0, max: 5 },
  };
  it.each(all.bounds.map((c, i) => [c.kind, c.input, i] as const))(
    "on an input with a bound (%s): %s",
    (kind, input, i) => {
      const { name, min, max } = BOUNDED[kind];
      const value = input
        .replaceAll("UNDER", `${min - 1}`)
        .replaceAll("OVER", `${max + 1}`)
        .replaceAll("MIN", `${min}`)
        .replaceAll("MAX", `${max}`);
      const flow = text(
        changed(build, (d) => {
          d.variables.push({ id: "v", name: "v", typeName: "Int32", value: "5" });
          step(d, "Begin")[name] = "HERE" as never;
        }),
      ).replace('"HERE"', value);
      const said = validateText(adapter, flow, { catalog }).issues;
      expect(said.every((x) => x.severity === "error")).toBe(true);
      // Tamma's validator takes a lone number for budgets, which the step then cannot read.
      const alone = kind === "each number" && input.includes('"value":"MAX"');
      expect(said.length === 0, JSON.stringify(said)).toBe(tamma.bounds[i] && !alone);
    },
  );

  it.each(all.engines.map((text, i) => [text, i] as const))("on the engine %j needs", (text, i) => {
    expect(parseEngineRequirement(text, { parts: true }) ?? 0).toBe(tamma.engines[i]);
  });
});
