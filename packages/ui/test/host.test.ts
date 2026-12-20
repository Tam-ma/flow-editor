import { describe, expect, it } from "vitest";
import { HostError } from "../src/host.ts";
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
      "/other/crates/tamma-workflows/flows/project.c/1.0.0.json": "{}",
      "/elsewhere/project.c/1.0.0.json": "{}",
    },
  });
}

/** The error a promise rejects with. */
async function failure(p: Promise<unknown>): Promise<HostError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(HostError);
    return e as HostError;
  }
  throw new Error("expected a failure");
}

describe("the in-memory host", () => {
  it("lists the Desktop flows of the checkout by id, each with its versions in order", async () => {
    const h = host();
    await h.loadSettings();
    const flows = await h.listFlows("desktop");
    expect(flows.map((f) => f.id)).toEqual(["project.a", "project.b"]);
    expect(flows[0]?.versions.map((v) => v.version)).toEqual(["1.0.0", "1.2.0", "1.10.0"]);
    expect(flows[1]?.versions).toEqual([
      { version: "2.0.0", path: `${FLOWS}/project.b/2.0.0.json` },
    ]);
  });

  it("lists nothing for a source with no checkout", async () => {
    const h = host();
    await h.loadSettings();
    expect((await failure(h.listFlows("lite"))).kind).toBe("not-a-checkout");
  });

  it("gives a source's contract files by fixed name, saying which are missing or unreadable", async () => {
    const h = host();
    await h.loadSettings();
    h.unreadable.set(`${FLOWS}/shared-flow.schema.json`, "permission denied");
    expect(await h.readContract("desktop")).toEqual([
      { state: "unreadable", name: "shared-flow.schema.json", message: "permission denied" },
      { state: "missing", name: "flow-definition.v2.schema.json" },
      { state: "present", name: "flow-catalog.v1.json", text: "{}" },
    ]);
    expect((await failure(h.readContract("lite"))).kind).toBe("not-a-checkout");
  });

  it("remembers which panels are open, next to the checkout", async () => {
    const h = host();
    await h.savePanels({ sidebar: false, inspector: true });
    await h.setCheckout("desktop", "/other");
    expect(await h.loadSettings()).toEqual({
      checkouts: { desktop: "/other" },
      panels: { sidebar: false, inspector: true },
    });
  });

  it("switches only to a folder that is a checkout", async () => {
    const h = host();
    await h.loadSettings();
    const e = await failure(h.setCheckout("desktop", "/elsewhere"));
    expect(e.kind).toBe("not-a-checkout");
    expect((await h.loadSettings()).checkouts.desktop).toBe("/m/desktop");
    const s = await h.setCheckout("desktop", "/other/");
    expect(s.checkouts.desktop).toBe("/other");
    expect((await h.listFlows("desktop")).map((f) => f.id)).toEqual(["project.c"]);
    expect((await h.loadSettings()).checkouts.desktop).toBe("/other");
  });

  it("trims a folder's trailing slashes in linear time", async () => {
    const h = host();
    const many = `/m/desktop${"/".repeat(50_000)}`;
    const start = performance.now();
    expect((await h.setCheckout("desktop", many)).checkouts.desktop).toBe("/m/desktop");
    expect(performance.now() - start).toBeLessThan(500);
    const e = await failure(h.setCheckout("desktop", `${"/".repeat(50_000)}x`));
    expect(e.kind).toBe("not-a-checkout");
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("names the file of a flow version, refusing ids and versions that are not", async () => {
    const h = host();
    await h.loadSettings();
    expect(await h.flowPath("desktop", "project.z", "1.0.0")).toBe(`${FLOWS}/project.z/1.0.0.json`);
    expect((await failure(h.flowPath("desktop", "../x", "1.0.0"))).kind).toBe("invalid");
    expect((await failure(h.flowPath("desktop", "project.z", "1.0"))).kind).toBe("invalid");
  });

  it("reads and writes a flow's bytes exactly", async () => {
    const h = host();
    await h.loadSettings();
    expect(await h.readFlow("desktop", "project.b", "2.0.0")).toBe("{\r\n}\r\n");
    await h.writeFlow("desktop", "/m/desktop", "project.b", "2.0.0", '{\n  "a": 1\n}\n', "replace");
    expect(await h.readFlow("desktop", "project.b", "2.0.0")).toBe('{\n  "a": 1\n}\n');
    const path = await h.writeFlow(
      "desktop",
      "/m/desktop",
      "project.n",
      "1.0.0",
      "{\n}\n",
      "create",
    );
    expect(path).toBe(`${FLOWS}/project.n/1.0.0.json`);
    expect(h.files.get(path)).toBe("{\n}\n");
  });

  it("refuses a write meant for another checkout than the one it has now", async () => {
    const h = host();
    await h.loadSettings();
    h.files.set("/other/crates/tamma-workflows/flows/project.a/1.0.0.json", "theirs");
    await h.setCheckout("desktop", "/other");
    const e = await failure(
      h.writeFlow("desktop", "/m/desktop", "project.a", "1.0.0", "mine", "replace"),
    );
    expect(e.kind).toBe("checkout-changed");
    expect(e.message).toContain("/m/desktop");
    expect([...h.files.values()]).not.toContain("mine");
  });

  it("tells a missing flow apart, and never replaces a file it creates", async () => {
    const h = host();
    await h.loadSettings();
    expect((await failure(h.readFlow("desktop", "project.x", "1.0.0"))).kind).toBe("missing");
    const e = await failure(
      h.writeFlow("desktop", "/m/desktop", "project.a", "1.0.0", "new", "create"),
    );
    expect(e.kind).toBe("exists");
    expect(h.files.get(`${FLOWS}/project.a/1.0.0.json`)).toBe("{}\n");
  });

  it("fails an operation the test asks to fail, once", async () => {
    const h = host();
    await h.loadSettings();
    h.failNext.readFlow = new HostError("io", "disk on fire");
    expect((await failure(h.readFlow("desktop", "project.a", "1.0.0"))).message).toBe(
      "disk on fire",
    );
    expect(await h.readFlow("desktop", "project.a", "1.0.0")).toBe("{}\n");
  });

  it("answers pickers from a queue the test sets", async () => {
    const h = host();
    expect(await h.pickFolder()).toBe(null);
    h.next.folder = "/m/desktop";
    expect(await h.pickFolder()).toBe("/m/desktop");
    h.next.importFile = { name: "x.json", text: "{}" };
    expect(await h.importFile()).toEqual({ name: "x.json", text: "{}" });
    expect(await h.exportFile("x.json", "{}")).toBe("/exports/x.json");
    expect(h.files.get("/exports/x.json")).toBe("{}");
  });
});
