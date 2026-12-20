import { readFileSync } from "node:fs";
import { type IssueCode, validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  brainBump,
  brainSatisfies,
  checkFlowSet,
  invalidLoops,
  publishedHash,
} from "../src/index.ts";
import { cases } from "./agreement/cases.ts";
import { adapter, catalog, sha256 } from "./helpers.ts";

/** What Tamma's own code said about the same cases: see contract/README.md. */
const tamma = JSON.parse(
  readFileSync(new URL("../fixtures/agreement/tamma.json", import.meta.url), "utf8"),
) as {
  files: Record<string, { parses: boolean; valid: boolean; loads: boolean }>;
  bumps: Record<string, string>;
  ranges: boolean[];
  graphs: Record<string, string[]>;
  sets: Record<string, { history: boolean; lock: boolean; subflows: boolean }>;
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
    const head = c.files.map((f) => ({ doc: doc(f.text), text: f.text }));
    const codes = checkFlowSet(head, { lock: { entries, hash }, complete: true }).map(
      (f) => f.code,
    );
    const lock = ["mutated", "removed", "not-locked"];
    const said = {
      history: !codes.some((x) => !lock.includes(x) && x !== "not-a-rollback"),
      lock: !codes.some((x) => lock.includes(x)),
    };
    expect(said).toEqual({ history: tamma.sets[name]!.history, lock: tamma.sets[name]!.lock });
  });
});
