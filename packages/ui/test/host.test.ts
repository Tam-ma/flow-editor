import { describe, expect, it } from "vitest";
import { HostError, settingsOf } from "../src/host.ts";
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

/** What a write names: the file it was opened from. */
const from = (id: string, version: string, checkout = "/m/desktop", folder?: string) => ({
  checkout,
  id,
  version,
  file: `${folder ?? "crates/tamma-workflows/flows"}/${id}/${version}.json`,
});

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
    const { flows, place } = await h.listFlows("desktop");
    expect(place).toEqual({
      checkout: "/m/desktop",
      kind: "old",
      folders: ["crates/tamma-workflows/flows"],
      names: [],
    });
    expect(flows.map((f) => f.id)).toEqual(["project.a", "project.b"]);
    expect(flows[0]?.versions.map((v) => v.version)).toEqual(["1.0.0", "1.2.0", "1.10.0"]);
    expect(flows[1]?.versions).toEqual([
      {
        version: "2.0.0",
        path: `${FLOWS}/project.b/2.0.0.json`,
        file: "crates/tamma-workflows/flows/project.b/2.0.0.json",
        published: false,
      },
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
    expect((await h.listFlows("desktop")).flows.map((f) => f.id)).toEqual(["project.c"]);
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
    expect((await h.flowPath("desktop", "project.z", "1.0.0")).path).toBe(
      `${FLOWS}/project.z/1.0.0.json`,
    );
    expect((await failure(h.flowPath("desktop", "../x", "1.0.0"))).kind).toBe("invalid");
    expect((await failure(h.flowPath("desktop", "project.z", "1.0"))).kind).toBe("invalid");
  });

  it("reads and writes a flow's bytes exactly", async () => {
    const h = host();
    await h.loadSettings();
    expect(await h.readFlow("desktop", "project.b", "2.0.0")).toBe("{\r\n}\r\n");
    const b = from("project.b", "2.0.0");
    // A file is replaced only with the text it has, as it was read.
    const was = await h.readFlow("desktop", "project.b", "2.0.0");
    const text = '{\n  "a": 1\n}\n';
    await h.writeFlow(
      "desktop",
      b,
      "project.b",
      "2.0.0",
      text,
      "replace",
      undefined,
      undefined,
      was,
    );
    expect(await h.readFlow("desktop", "project.b", "2.0.0")).toBe('{\n  "a": 1\n}\n');
    const { path, file } = await h.writeFlow(
      "desktop",
      from("project.n", "1.0.0"),
      "project.n",
      "1.0.0",
      "{\n}\n",
      "create",
    );
    expect(path).toBe(`${FLOWS}/project.n/1.0.0.json`);
    expect(file).toBe("crates/tamma-workflows/flows/project.n/1.0.0.json");
    expect(h.files.get(path)).toBe("{\n}\n");
  });

  it("refuses a write meant for another checkout than the one it has now", async () => {
    const h = host();
    await h.loadSettings();
    h.files.set("/other/crates/tamma-workflows/flows/project.a/1.0.0.json", "theirs");
    await h.setCheckout("desktop", "/other");
    const e = await failure(
      h.writeFlow("desktop", from("project.a", "1.0.0"), "project.a", "1.0.0", "mine", "replace"),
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
      h.writeFlow("desktop", from("project.a", "1.0.0"), "project.a", "1.0.0", "new", "create"),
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

  it("holds an operation it refuses as long as one it does", async () => {
    const h = host();
    await h.loadSettings();
    const release = h.hold("readFlow");
    let settled = false;
    const read = failure(h.readFlow("desktop", "project.x", "1.0.0")).finally(() => {
      settled = true;
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(settled).toBe(false);
    release();
    expect((await read).kind).toBe("missing");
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

/** The same rules as the Tauri host's, which src-tauri/tests/flows_checkout.rs checks. */
describe("the in-memory host's flows checkout", () => {
  const layout = (version: unknown = 1) =>
    JSON.stringify({
      layout_version: version,
      sources: {
        shared: { path: "shared" },
        local: { path: "local" },
        lite: { path: "tiers/lite" },
      },
    });
  const seeded = (files: Record<string, string> = {}, published?: string[] | null) =>
    new MemoryHost({
      settings: { flows: "/f", checkouts: { desktop: "/m/desktop" } },
      files: {
        "/f/flows.json": layout(),
        [`${FLOWS}/sample.old/1.0.0.json`]: "old",
        ...files,
      },
      ...(published !== undefined ? { published } : {}),
    });

  it("is known by its flows.json, in a layout_version it can read", async () => {
    const h = seeded({ "/g/flows.json": layout(2), "/h/x.json": "{}" });
    expect(await h.checkCheckout("flows", "/f/")).toBe("/f");
    expect((await failure(h.checkCheckout("flows", "/h"))).message).toMatch(/no flows\.json/);
    expect((await failure(h.checkCheckout("flows", "/g"))).message).toMatch(/layout_version is 2/);
    expect((await h.setCheckout("flows", "/f")).checkouts.desktop).toBe("/m/desktop");
  });

  it("has Desktop's local and shared flows, each once, and Lite's packs", async () => {
    const h = seeded({
      "/f/shared/sample.common/1.0.0.json": "{}",
      "/f/local/sample.note/1.0.0.json": "{}",
      "/f/local/sample.note/notes.json": "{}",
      "/f/tiers/lite/sample-pack/1.0.0.json": "{}",
    });
    const desktop = await h.listFlows("desktop");
    expect(desktop.place).toMatchObject({ kind: "flows", names: ["local", "shared"] });
    expect(desktop.flows.map((f) => [f.id, f.folder])).toEqual([
      ["sample.common", "shared"],
      ["sample.note", "local"],
    ]);
    const lite = await h.listFlows("lite");
    expect(lite.flows.map((f) => f.versions[0]?.file)).toEqual([
      "tiers/lite/sample-pack/1.0.0.json",
    ]);
    const e = h.writeFlow(
      "lite",
      from("sample.common", "1.0.0", "/f", "tiers/lite"),
      "sample.common",
      "1.0.0",
      "{}",
      "create",
    );
    expect((await failure(e)).message).toMatch(/shared flow's id/);
    const at = from("sample.new", "1.0.0", "/f", "shared");
    await h.writeFlow("desktop", at, "sample.new", "1.0.0", "{}", "create", "shared");
    expect(h.files.has("/f/shared/sample.new/1.0.0.json")).toBe(true);
  });

  it("leaves a source in its old folder only while it has no flows", async () => {
    const h = seeded({ "/f/tiers/lite/sample-pack/1.0.0.json": "{}" });
    expect((await h.listFlows("desktop")).place).toMatchObject({
      kind: "old",
      checkout: "/m/desktop",
    });
    h.files.set("/f/shared/sample.common/1.0.0.json", "{}");
    expect((await h.listFlows("desktop")).place).toMatchObject({ kind: "flows", checkout: "/f" });
  });

  it("never writes a published version, and says when that is unknown", async () => {
    const path = "/f/tiers/lite/sample-pack/1.0.0.json";
    const files = { [path]: "old" };
    const h = seeded(files, [path, "/f/tiers/lite/sample-pack/1.1.0.json"]);
    const [entry] = (await h.listFlows("lite")).flows;
    expect(entry?.versions[0]?.published).toBe(true);
    expect(entry?.ahead).toEqual(["1.1.0"]);
    const write = async (host: MemoryHost, mode: "replace" | "replace-unchecked") =>
      host.writeFlow(
        "lite",
        from("sample-pack", "1.0.0", "/f", "tiers/lite"),
        "sample-pack",
        "1.0.0",
        "x",
        mode,
        undefined,
        undefined,
        await host.readFlow("lite", "sample-pack", "1.0.0"),
      );
    expect((await failure(write(h, "replace"))).kind).toBe("published");
    expect((await failure(write(h, "replace-unchecked"))).kind).toBe("published");

    const u = seeded(files, null);
    const listed = await u.listFlows("lite");
    expect(listed.published.known).toBe(false);
    expect(listed.flows[0]?.versions[0]?.published).toBeNull();
    expect((await failure(write(u, "replace"))).kind).toBe("published-unknown");
    await write(u, "replace-unchecked");
    expect(u.files.get(path)).toBe("x");
  });

  it("writes only to the file it was opened from, whatever flows.json says now", async () => {
    const opened = "/f/tiers/lite/sample-pack/1.0.0.json";
    const h = seeded({ [opened]: "mine" });
    const at = from("sample-pack", "1.0.0", "/f", "tiers/lite");
    h.files.set("/f/next/sample-pack/1.0.0.json", "theirs");
    h.files.set("/f/flows.json", layout().replace("tiers/lite", "next"));
    const e = h.writeFlow("lite", at, "sample-pack", "1.0.0", "x", "replace");
    expect(await failure(e)).toMatchObject({ kind: "checkout-changed" });
    const c = h.writeFlow("lite", at, "sample-pack", "1.0.1", "x", "create");
    expect(await failure(c)).toMatchObject({ kind: "checkout-changed" });
    const r = h.readFlow("lite", "sample-pack", "1.0.0", at.file);
    expect(await failure(r)).toMatchObject({ kind: "checkout-changed" });
    expect([...h.files.values()]).not.toContain("x");
  });

  it("reads the published text of a version, at the revision that was listed", async () => {
    const dir = "/f/tiers/lite/sample-pack";
    const h = new MemoryHost({
      settings: { flows: "/f", checkouts: {} },
      files: { "/f/flows.json": layout(), [`${dir}/1.0.0.json`]: "changed here" },
      published: [`${dir}/1.0.0.json`, `${dir}/1.1.0.json`, "/f/tiers/lite/gone/1.0.0.json"],
      publishedTexts: { [`${dir}/1.0.0.json`]: "as published", [`${dir}/1.1.0.json`]: "ahead" },
    });
    const { published, flows } = await h.listFlows("lite");
    const at = published.revision!;
    expect(at).toMatch(/^[0-9a-f]{40}$/);
    expect(await h.readPublished("lite", "sample-pack", "1.0.0", at)).toBe("as published");
    expect(await h.readPublished("lite", "sample-pack", "1.1.0", at)).toBe("ahead");
    const e = h.readPublished("lite", "sample-pack", "2.0.0", at);
    expect(await failure(e)).toMatchObject({ kind: "missing" });
    // A flow that is only published is known too, with no version here.
    expect(flows.find((f) => f.id === "gone")).toMatchObject({ versions: [], ahead: ["1.0.0"] });
  });
});

describe("the settings file, which a person may have edited", () => {
  const whole = {
    flows: "/f",
    checkouts: { desktop: "/d", lite: "/l" },
    panels: { sidebar: false, inspector: true },
  };

  it("is taken as it is when it is right, and as the defaults when there is none", () => {
    expect(settingsOf(whole)).toEqual(whole);
    const none = { checkouts: {}, panels: { sidebar: true, inspector: true } };
    for (const s of [null, undefined, 7, "x", [], {}]) expect(settingsOf(s)).toEqual(none);
  });

  it("keeps each value that is right, whatever the others are", () => {
    expect(settingsOf({ ...whole, flows: 7 })).toEqual({
      checkouts: whole.checkouts,
      panels: whole.panels,
    });
    expect(
      settingsOf({ ...whole, checkouts: { desktop: ["/d"], lite: "/l", other: "/o" } }),
    ).toEqual({ ...whole, checkouts: { lite: "/l" } });
    expect(settingsOf({ ...whole, checkouts: "/d" }).checkouts).toEqual({});
    expect(settingsOf({ ...whole, flows: "" }).flows).toBeUndefined();
    expect(settingsOf({ ...whole, panels: { sidebar: "no", inspector: false } }).panels).toEqual({
      sidebar: true,
      inspector: false,
    });
    expect(settingsOf({ ...whole, panels: null }).panels).toEqual({
      sidebar: true,
      inspector: true,
    });
  });

  it("keeps the colours chosen, and no others", async () => {
    for (const mode of ["light", "dark", "system"] as const)
      expect(settingsOf({ ...whole, mode })).toEqual({ ...whole, mode });
    for (const mode of ["sepia", "", 1, null])
      expect(settingsOf({ ...whole, mode })).toEqual(whole);
    const h = host();
    await h.saveMode("dark");
    expect((await h.loadSettings()).mode).toBe("dark");
  });
});
