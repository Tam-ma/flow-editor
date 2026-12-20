import { describe, expect, it } from "vitest";
import { liteCatalog, pinnedContract, validatePack } from "../src/index.ts";
import { changed, pack, text } from "./helpers.ts";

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
});
