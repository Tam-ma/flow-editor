// Every problem the Lite checks find speaks of a field by its title and of a time in its unit:
// the names and numbers the file has are for the details. Run over every case the agreement
// with tamma-brain has, and over a change that brings out each of the other problems.
import { type Issue, namesShown } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  type LitePack,
  type LiteStage,
  liteCatalog,
  pinnedContract,
  validatePack,
} from "../src/index.ts";
import { build, cases } from "./agreement/cases.ts";
import { buildVersion, versionCases } from "./agreement/version-cases.ts";
import { changed, pack, packText, text } from "./helpers.ts";

const catalog = liteCatalog(pinnedContract);
const any = (v: unknown) => v as never;
const st = (p: LitePack, id: string): LiteStage & Record<string, unknown> =>
  p.workflows.flatMap((w) => w.stages).find((s) => s.stage_id === id) as never;

/** A change to sample-pack 1.1.1 for each problem the agreement cases do not bring out. */
const more: Record<string, (p: LitePack) => void> = {
  "a template and a template file": (p) => {
    st(p, "mark").template_file = "mark.md";
  },
  "a template file alone": (p) => {
    const s = st(p, "mark");
    s.template_file = "mark.md";
    s.template = null as never;
  },
  "a route that cannot retry": (p) => {
    st(p, "mark").on_pass = "retry" as never;
  },
  "a route for an outcome its kind never has": (p) => {
    st(p, "shelve").on_revise = "escalate" as never;
  },
  "a field the schema does not know": (p) => {
    st(p, "mark").surprise_field = 1;
  },
  "a field the schema needs, missing": (p) => {
    delete (st(p, "mark") as Record<string, unknown>).on_fail;
  },
  "a deliver step with no way to deliver": (p) => {
    st(p, "show").exact_calls = [];
  },
  "a template word nothing fills": (p) => {
    st(p, "mark").template = "Read {{issue.nothing_here}}";
  },
  "times out of their bounds": (p) => {
    const limits = p.workflows[0]?.limits as Record<string, number>;
    limits.run_ttl_ms = 999;
    limits.step_ttl_ms = 1;
  },
  "a protocol below what a kind needs": (p) => {
    p.workflows[0]!.min_protocol = any(0);
  },
};

const said = (issues: readonly Issue[], doc: unknown) =>
  issues
    .map((i) => ({ message: i.message, shown: namesShown(i.message, doc, pinnedContract.schema) }))
    .filter((x) => x.shown.length);

describe("every Lite problem", () => {
  it("names no field the way the file does, in any agreement case", () => {
    const wrong = cases.flatMap((c) => {
      const doc = build(c);
      return said(validatePack(text(doc), { catalog }), doc);
    });
    expect(wrong).toEqual([]);
  });

  it("names no field the way the file does, in any change of version", () => {
    const wrong = versionCases.flatMap((c) => {
      const doc = buildVersion(c);
      const issues = validatePack(text(doc), {
        catalog,
        published: [pack("1.0.0"), pack("1.1.0")],
      });
      return said(issues, doc);
    });
    expect(wrong).toEqual([]);
  });

  it("names no field the way the file does, when it asks for what the engine must be", () => {
    const doc = changed("1.1.1", (p) => {
      p.version = "1.1.2";
      p.workflows[0]!.version = "1.1.2";
      p.workflows[0]!.changelog = "Says what it needs";
      p.workflows[0]!.title = "Another title";
      delete p.workflows[0]!.requires;
    });
    const issues = validatePack(text(doc), { catalog, shipped: packText["1.1.1"] });
    expect(issues.length).toBeGreaterThan(0);
    expect(said(issues, doc)).toEqual([]);
  });

  for (const [name, change] of Object.entries(more)) {
    it(`names no field the way the file does: ${name}`, () => {
      const doc = changed("1.1.1", change);
      const issues = validatePack(text(doc), { catalog });
      expect(issues.length, name).toBeGreaterThan(0);
      expect(said(issues, doc)).toEqual([]);
    });
  }
});
