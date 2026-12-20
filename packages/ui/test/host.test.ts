import { describe, expect, it } from "vitest";
import { MemoryHost } from "../src/memoryHost.ts";

const FLOWS = "/m/desktop/crates/tamma-workflows/flows";

function host() {
  return new MemoryHost({
    settings: { checkouts: { desktop: "/m/desktop" } },
    files: {
      [`${FLOWS}/project.a/1.0.0.json`]: "{}\n",
      [`${FLOWS}/project.a/1.10.0.json`]: "{}\n",
      [`${FLOWS}/project.a/1.2.0.json`]: "{}\n",
      [`${FLOWS}/project.b/2.0.0.json`]: "{\r\n}\r\n",
      [`${FLOWS}/project.b/flow.schema.json`]: "{}",
      [`${FLOWS}/flow-catalog.v1.json`]: "{}",
      [`${FLOWS}/shared.schema.json`]: "{}",
      "/elsewhere/project.c/1.0.0.json": "{}",
    },
  });
}

describe("the in-memory host", () => {
  it("lists the Desktop flows by id, each with its versions in order", async () => {
    const flows = await host().listFlows("desktop", "/m/desktop");
    expect(flows.map((f) => f.id)).toEqual(["project.a", "project.b"]);
    expect(flows[0]?.versions.map((v) => v.version)).toEqual(["1.0.0", "1.2.0", "1.10.0"]);
    expect(flows[1]?.versions).toEqual([
      { version: "2.0.0", path: `${FLOWS}/project.b/2.0.0.json` },
    ]);
  });

  it("lists nothing for another checkout or another source", async () => {
    expect(await host().listFlows("desktop", "/nowhere")).toEqual([]);
    expect(await host().listFlows("lite", "/m/desktop")).toEqual([]);
  });

  it("names the file of a flow version", async () => {
    expect(await host().flowPath("desktop", "/m/desktop", "project.z", "1.0.0")).toBe(
      `${FLOWS}/project.z/1.0.0.json`,
    );
  });

  it("reads and writes files, keeping a CRLF file CRLF", async () => {
    const h = host();
    await h.writeFile(`${FLOWS}/project.b/2.0.0.json`, '{\n  "a": 1\n}\n');
    expect(await h.readFile(`${FLOWS}/project.b/2.0.0.json`)).toBe('{\r\n  "a": 1\r\n}\r\n');
    await h.writeFile(`${FLOWS}/project.n/1.0.0.json`, "{\n}\n");
    expect(await h.readFile(`${FLOWS}/project.n/1.0.0.json`)).toBe("{\n}\n");
    await expect(h.readFile("/missing.json")).rejects.toThrow(/missing/);
  });

  it("keeps settings", async () => {
    const h = host();
    expect((await h.loadSettings()).checkouts.desktop).toBe("/m/desktop");
    await h.saveSettings({ checkouts: { desktop: "/other" } });
    expect((await h.loadSettings()).checkouts.desktop).toBe("/other");
  });

  it("answers pickers from a queue the test sets", async () => {
    const h = host();
    expect(await h.pickFolder()).toBe(null);
    h.next.folder = "/m/desktop";
    expect(await h.pickFolder()).toBe("/m/desktop");
    h.next.importFile = { name: "x.json", text: "{}" };
    expect(await h.importFile()).toEqual({ name: "x.json", text: "{}" });
    expect(await h.exportFile("x.json", "{}")).toBe("/exports/x.json");
    expect(await h.readFile("/exports/x.json")).toBe("{}");
  });
});
