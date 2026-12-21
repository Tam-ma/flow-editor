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
const more: Record<string, [change: (p: LitePack) => void, says: string]> = {
  "a template and a template file": [
    (p) => {
      st(p, "mark").template_file = "mark.md";
    },
    "step mark has both a template and a template file: give only the template",
  ],
  "a template file alone": [
    (p) => {
      const s = st(p, "mark");
      s.template_file = "mark.md";
      s.template = null as never;
    },
    "step mark names a template file, which a pack here cannot have: write the text in its template",
  ],
  "a route that cannot retry": [
    (p) => {
      st(p, "mark").on_pass = "retry" as never;
    },
    "On pass of step mark cannot be retry",
  ],
  "a route for an outcome its kind never has": [
    (p) => {
      st(p, "shelve").on_revise = "escalate" as never;
    },
    "step shelve has a route for revise, but a deliver step never ends with revise: the route is never taken",
  ],
  "a field the schema does not know": [
    (p) => {
      st(p, "mark").surprise_field = 1;
    },
    "Surprise field is not a field here",
  ],
  "two fields the schema does not know, alike but for their units": [
    (p) => {
      st(p, "mark").bogus_ms = 1;
      st(p, "mark").bogus_seconds = 1;
    },
    "Bogus ms is not a field here",
  ],
  "a field the schema needs, missing": [
    (p) => {
      delete (st(p, "mark") as Record<string, unknown>).on_fail;
    },
    "On fail is missing",
  ],
  "a deliver step with no way to deliver": [
    (p) => {
      st(p, "show").exact_calls = [];
    },
    'step show has 0 ways to deliver, and must have exactly one ("push", "open_pull_request", "merge")',
  ],
  "a template word nothing fills": [
    (p) => {
      st(p, "mark").template = "Read {{issue.nothing_here}}";
    },
    "step mark's template uses {{issue.nothing_here}}, which nothing fills in",
  ],
  "times out of their bounds": [
    (p) => {
      const limits = p.workflows[0]?.limits as Record<string, number>;
      limits.run_ttl_ms = 999;
      limits.step_ttl_ms = 1;
    },
    "Step time limit is 0.001 seconds. The least the app allows is 10 seconds.",
  ],
  "a protocol below what a kind needs": [
    (p) => {
      p.workflows[0]!.min_protocol = any(0);
    },
    "Step show is a deliver step, which needs a min protocol of 2; the playbook has 0",
  ],
};

const said = (issues: readonly Issue[], doc: unknown) =>
  issues
    .map((i) => ({ message: i.message, shown: namesShown(i.message, doc, pinnedContract.schema) }))
    .filter((x) => x.shown.length);

describe("two Lite problems that read alike", () => {
  it("are both said, each with the file's name in its details", () => {
    const doc = changed("1.1.1", (p) => {
      st(p, "mark").bogus_ms = 1;
      st(p, "mark").bogus_seconds = 1;
    });
    const unknown = validatePack(text(doc), { catalog }).filter((i) =>
      /^Bogus .* is not a field here$/.test(i.message),
    );
    expect(unknown.map((i) => i.message).sort()).toEqual([
      "Bogus ms is not a field here",
      "Bogus seconds is not a field here",
    ]);
    expect(unknown.map((i) => i.detail ?? "").join(" ")).toMatch(
      /bogus_ms[\s\S]*bogus_seconds|bogus_seconds[\s\S]*bogus_ms/,
    );
  });
});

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

  for (const [name, [change, says]] of Object.entries(more)) {
    it(`names no field the way the file does: ${name}`, () => {
      const doc = changed("1.1.1", change);
      const issues = validatePack(text(doc), { catalog });
      expect(issues.map((i) => i.message).join("\n")).toContain(says);
      expect(said(issues, doc)).toEqual([]);
    });
  }
});
