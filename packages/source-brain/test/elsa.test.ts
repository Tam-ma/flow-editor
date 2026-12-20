/** What the editor takes from Elsa itself, against the Elsa the Brain checkout pins. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { catalog } from "./helpers.ts";

const elsa = JSON.parse(
  readFileSync(new URL("../contract/elsa-join-modes.json", import.meta.url), "utf8"),
) as { elsa: string; enum: string; source: string; modes: string[] };

describe("the modes of a join", () => {
  it("are those of the Elsa that Brain pins, read from its published source", () => {
    expect(elsa.elsa).toBe("3.5.3");
    expect(elsa.enum).toBe("Elsa.Workflows.Activities.Flowchart.Models.FlowJoinMode");
    expect(elsa.source).toMatch(
      /^https:\/\/github\.com\/elsa-workflows\/elsa-core\/blob\/[0-9a-f]{40}\//,
    );
    expect(elsa.modes).toEqual(["WaitAll", "WaitAllActive", "WaitAny"]);
  });

  it("are what a join offers, in Elsa's order", () => {
    const join = catalog.actions.find((a) => a.id === "Elsa.FlowJoin");
    const inputs = join?.inputs.properties as Record<string, { enum?: unknown }> | undefined;
    expect(inputs?.mode?.enum).toEqual(elsa.modes);
  });
});
