import { readFileSync } from "node:fs";
import { type IssueCode, validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  brainBump,
  brainSatisfies,
  invalidLoops,
  publishedHash,
  validateFlows,
} from "../src/index.ts";
import { activitiesUnder } from "../src/types.ts";
import { cases } from "./agreement/cases.ts";
import { adapter, build, catalog, changed, sha256, step, text } from "./helpers.ts";

/** What Tamma's own code said about the same cases: see contract/README.md. */
const tamma = JSON.parse(
  readFileSync(new URL("../fixtures/agreement/tamma.json", import.meta.url), "utf8"),
) as {
  files: Record<string, { parses: boolean; valid: boolean; loads: boolean }>;
  bumps: Record<string, string>;
  ranges: boolean[];
  graphs: Record<string, string[]>;
  sets: Record<string, { history: boolean; lock: boolean; subflows: boolean }>;
  walks: Record<string, string[]>;
  numbers: (number | null)[];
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
    const hash = publishedHash(sha256);
    const entries = Object.fromEntries(
      Object.entries(c.lock).map(([key, v]) => {
        const file = c.files.find((f) => f.path === `${key.replace("@", "/")}.json`);
        return [key, v === "\u0000hash" ? (file ? hash(file.text) : "") : v];
      }),
    );
    const { files, other } = validateFlows(
      c.files.map((f) => ({ text: f.text, file: f.path })),
      { catalog },
      { lock: { entries, hash }, complete: true },
    );
    const errors = [...files.flat(), ...other].filter((i) => i.severity === "error");
    // The sentences that say a file and the lock do not agree.
    const lock = /published\.lock\.json|published and must not|published, and its file is gone/;
    const of = (code: IssueCode) => errors.filter((i) => i.code === code);
    const said = {
      history: of("version-bump").every((i) => lock.test(i.message)),
      lock: !of("version-bump").some((i) => lock.test(i.message)),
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
        step(d, "Begin").maxSteps = { typeName: "Int32", expression: c.expression };
      });
      const said = validateText(adapter, text(flow), { catalog }).issues;
      // Whatever is accepted, or only breaks the bound, is read as the number it says.
      const about = said.filter((x) => x.code !== "loosened-floor" && x.severity === "error");
      if (about.length) return;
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
            step(d, "Begin").maxSteps = { typeName: "Int32", expression: c.expression };
          }),
        ),
        { catalog },
      ).issues.some((x) => x.severity === "error");
    const unread = all.numbers.filter((_, i) => tamma.numbers[i] === null);
    expect(unread.length).toBeGreaterThan(4);
    expect(unread.filter((c) => !refused(c))).toEqual([]);
  });
});
