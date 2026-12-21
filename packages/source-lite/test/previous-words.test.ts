import { describe, expect, it } from "vitest";
import { liteCatalog, pinnedContract, validatePack } from "../src/index.ts";
import { changed, pack, packText, text } from "./helpers.ts";

const catalog = liteCatalog(pinnedContract);

describe("a version measured from an unpublished one", () => {
  it("calls it the previous version, not the published one", () => {
    // 1.0.0 is published; 1.1.0 is a draft; 1.1.1 drops a playbook, and needs 2.0.0.
    const head = changed("1.1.1", (p) => {
      p.workflows.pop();
    });
    const said = validatePack(text(head), {
      catalog,
      published: [pack("1.0.0")],
      unpublished: [pack("1.1.0")],
    })
      .filter((i) => i.rule === "bump-too-small")
      .map((i) => i.message);
    expect(said.join("\n")).toContain("previous 1.1.0");
    expect(said.join("\n")).not.toContain("published 1.1.0");
  });

  it("never treats the previous local pack as published when publication status is unknown", () => {
    // Draft 1.1.1 edited down to 1.0.5 while local 1.1.0 is the baseline (measuredFrom: "previous").
    const lowered = changed("1.1.1", (p) => {
      p.version = "1.0.5";
    });
    const issues = validatePack(text(lowered), {
      catalog,
      shipped: packText["1.1.0"],
      unpublished: [pack("1.0.0"), pack("1.1.0")],
      measuredFrom: "previous",
    });
    expect(issues.filter((i) => i.rule === "older-than-published")).toEqual([]);
    expect(issues.map((i) => i.message).join("\n")).not.toMatch(/published/i);

    // A breaking change in 1.1.1 against local 1.1.0 (without unpublished list) still checks the bump
    // and refers to previous 1.1.0, never published.
    const breaking = changed("1.1.1", (p) => {
      p.workflows.pop();
    });
    const bumpIssues = validatePack(text(breaking), {
      catalog,
      shipped: packText["1.1.0"],
      measuredFrom: "previous",
    }).filter((i) => i.rule === "bump-too-small");
    expect(bumpIssues.length).toBeGreaterThan(0);
    expect(bumpIssues.map((i) => i.message).join("\n")).toContain("previous 1.1.0");
    expect(bumpIssues.map((i) => i.message).join("\n")).not.toMatch(/published/i);
  });
});
