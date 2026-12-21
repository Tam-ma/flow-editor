/** Brain's flows through the app's host and store, as the window will use them. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { callersOf, type KnownFlow, updateRanges, validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { HostError } from "../src/host.ts";
import { MemoryHost, type MemoryHostSeed } from "../src/memoryHost.ts";
import { headOf, sourceOf } from "../src/sources.ts";
import { EditorStore } from "../src/store.ts";
import { asNewVersion } from "../src/versions.ts";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../source-brain/fixtures");
const read = (path: string) => readFileSync(join(fixtures, path), "utf8");
const brain = sourceOf("brain");
const LAYOUT = JSON.stringify({ layout_version: 1, sources: { brain: { path: "brain" } } });
const FLOWS = ["sample-build/1.0.0", "sample-build/1.1.0", "sample-check/1.0.0"];

const seed = (over: MemoryHostSeed = {}): MemoryHostSeed => ({
  settings: { flows: "/f", checkouts: { brain: "/m/tamma" } },
  files: {
    "/f/flows.json": LAYOUT,
    ...Object.fromEntries(FLOWS.map((f) => [`/f/brain/${f}.json`, read(`flows/${f}.json`)])),
    ...Object.fromEntries(
      brain.contractFiles.map((name) => [`/m/tamma/${name}`, read(`checkout/${name}`)]),
    ),
  },
  published: ["/f/brain/sample-build/1.0.0.json", "/f/brain/sample-check/1.0.0.json"],
  ...over,
});

const contractOf = async (host: MemoryHost) => brain.contract!(await host.readContract("brain"));

describe("Brain's flows and tooling", () => {
  it("come from two checkouts: the flows from one, the schema and catalog from a tamma one", async () => {
    const host = new MemoryHost(seed());
    const { flows, place } = await host.listFlows("brain");
    expect(place).toMatchObject({ checkout: "/f", kind: "flows", folders: ["brain"] });
    expect(flows.map((f) => [f.id, f.versions.map((v) => v.version)])).toEqual([
      ["sample-build", ["1.0.0", "1.1.0"]],
      ["sample-check", ["1.0.0"]],
    ]);
    const c = await contractOf(host);
    expect(c.errors).toEqual([]);
    expect(c.catalog.origin).toBe("exported");
    expect(c.catalog.actions.map((a) => a.id)).toContain("Sample.PickActivity");
  });

  it("take a tamma checkout only", async () => {
    const host = new MemoryHost(seed());
    expect(await host.checkCheckout("brain", "/m/tamma/")).toBe("/m/tamma");
    const e = await host.checkCheckout("brain", "/f").catch((e: unknown) => e);
    expect(e).toBeInstanceOf(HostError);
    expect((e as HostError).message).toContain("apps/tamma-elsa");
  });

  it("are checked against the bundled contract without one", async () => {
    const c = brain.contract!([]);
    expect(c.catalog.origin).toBe("stub");
    expect(c.ownCopies?.map((o) => o.file)).toEqual(brain.contractFiles);
  });

  it("say their id, version and name", () => {
    expect(headOf(brain, read("flows/sample-build/1.1.0.json"))).toEqual({
      id: "sample-build",
      version: "1.1.0",
      title: JSON.parse(read("flows/sample-build/1.1.0.json")).name,
    });
    for (const text of ["{", "[]", '{"customProperties":3}']) {
      expect(headOf(brain, text)).toEqual({});
    }
  });

  it("are opened, edited, checked and saved like any other, changing only what was edited", async () => {
    const host = new MemoryHost(seed());
    const { catalog, adapter } = await contractOf(host);
    const text = await host.readFlow("brain", "sample-build", "1.1.0");
    const store = new EditorStore({
      adapter: adapter(0),
      catalog,
      knownFlows: new Map([["sample-check", ["1.0.0"]]]),
      file: "flows/sample-build/1.1.0.json",
    });
    store.open({ path: "/f/brain/sample-build/1.1.0.json", text });
    expect(store.getState().issues).toEqual([]);
    store.setStepField("Begin", ["params", "maxSteps"], 500);
    expect(store.getState().issues.map((i) => i.code)).toEqual(["loosened-floor"]);
    store.setStepField("Begin", ["params", "maxSteps"], 50);
    expect(store.getState().issues).toEqual([]);
    const saved = store.getState().text;
    const changed = saved.split("\n").filter((l, i) => l !== text.split("\n")[i]);
    expect(changed).toHaveLength(1);
    const opened = {
      checkout: "/f",
      id: "sample-build",
      version: "1.1.0",
      file: "brain/sample-build/1.1.0.json",
    };
    const was = await host.readFlow("brain", "sample-build", "1.1.0");
    await host.writeFlow(
      "brain",
      opened,
      "sample-build",
      "1.1.0",
      saved,
      "replace",
      undefined,
      undefined,
      was,
    );
    expect(await host.readFlow("brain", "sample-build", "1.1.0")).toBe(saved);
    const old = { ...opened, version: "1.0.0", file: "brain/sample-build/1.0.0.json" };
    const refused = host.writeFlow("brain", old, "sample-build", "1.0.0", saved, "replace");
    await expect(refused).rejects.toMatchObject({ kind: "published" });
  });

  it("get a new version with Elsa's number too, and callers a range that takes one", async () => {
    const host = new MemoryHost(seed());
    const { catalog, adapter } = await contractOf(host);
    const own = adapter(0);
    const versions = own.versions!;
    const file = async (id: string, version: string, published: boolean) => ({
      version,
      published,
      doc: own.parse(await host.readFlow("brain", id, version)).doc,
    });
    const builds = [
      await file("sample-build", "1.0.0", true),
      await file("sample-build", "1.1.0", false),
    ];
    const checks = [await file("sample-check", "1.0.0", true)];
    const next = asNewVersion(versions, checks[0]!.doc, { files: checks, catalog });
    expect(next.version).toBe("1.0.1");
    expect(next.doc).toMatchObject({ version: 2 });

    const flow = (id: string, files: KnownFlow["files"]): KnownFlow => ({
      source: "brain",
      folder: "brain",
      id,
      versions,
      files,
    });
    const caller = flow("sample-build", builds);
    const flows = [caller, flow("sample-check", checks)];
    const callers = callersOf({ source: "brain", folder: "brain", id: "sample-check" }, flows);
    expect(callers).toHaveLength(1);
    const updated = updateRanges<unknown>(caller, callers, "2.0.0", { catalog });
    const { issues } = validateText(own, own.serialize(updated.doc), {
      catalog,
      knownFlows: new Map([["sample-check", ["2.0.0"]]]),
    });
    expect(issues).toEqual([]);
    expect(updated.doc).toMatchObject({
      version: 3,
      requires: { flows: { "sample-check": "^2.0.0" } },
    });
  });
});

describe("a write into a folder that is not as it was read", () => {
  const dir = "/f/brain/sample-build";
  const text = read("flows/sample-build/1.1.0.json");
  const opened = {
    checkout: "/f",
    id: "sample-build",
    version: "1.1.0",
    file: "brain/sample-build/1.1.0.json",
  };
  const seenBy = (host: MemoryHost) => ({
    revision: host.revision,
    files: [
      { file: "brain/sample-build/1.0.0.json", text: null },
      { file: "brain/sample-build/1.1.0.json", text },
    ],
  });
  const write = (host: MemoryHost) =>
    host
      .writeFlow("brain", opened, "sample-build", "1.2.0", "{}", "create", undefined, seenBy(host))
      .then(
        () => "written",
        (e: unknown) => (e as HostError).kind,
      );

  it("is made while the folder is as it was read", async () => {
    expect(await write(new MemoryHost(seed()))).toBe("written");
  });

  it.each([
    ["has another file", (h: MemoryHost) => h.files.set(`${dir}/1.1.1.json`, "{}")],
    ["misses one", (h: MemoryHost) => h.files.delete(`${dir}/1.1.0.json`)],
    ["has another text", (h: MemoryHost) => h.files.set(`${dir}/1.1.0.json`, "{}")],
  ])("is refused when it %s", async (_, change) => {
    const host = new MemoryHost(seed());
    change(host);
    expect(await write(host)).toBe("folder-changed");
    expect(host.files.has(`${dir}/1.2.0.json`)).toBe(false);
  });
});
