// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import { HostError } from "../src/host.ts";
import { MemoryHost, type MemoryHostSeed } from "../src/memoryHost.ts";
import { clickSetting, inSettings, pickSetting, settingValue } from "./in-settings.ts";

// jsdom replaces URL, so build the path from this file's own path.
const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) =>
  readFileSync(join(here, "../../source-desktop/fixtures/flows", name), "utf8");
const listing = fixture("sample.repos.list/1.0.0.json");
const sample = fixture("sample.review/1.2.0.json");

const ROOT = "/m/desktop";
const FLOWS = `${ROOT}/crates/tamma-workflows/flows`;
const LISTING = `${FLOWS}/sample.repos.list/1.0.0.json`;
/** This machine's shortcut key. */
const MOD = /Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };

const OTHER = "/other";
const OTHER_FLOW = `${OTHER}/crates/tamma-workflows/flows/project.other/1.0.0.json`;

function seeded(release?: MemoryHostSeed["release"]): MemoryHost {
  return new MemoryHost({
    ...(release ? { release } : {}),
    settings: { checkouts: { desktop: ROOT } },
    files: {
      [LISTING]: listing,
      [`${FLOWS}/sample.review/1.2.0.json`]: sample,
      [OTHER_FLOW]: listing.replace('"id": "sample.repos.list"', '"id": "project.other"'),
      "/elsewhere/readme.json": "{}",
    },
  });
}

beforeAll(() => {
  // What jsdom lacks and the views use.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});

afterEach(cleanup);

async function start(host = seeded()) {
  render(<App host={host} initialTab="json" />);
  await screen.findByTestId("flow-sample.repos.list");
  return host;
}

async function openFlow(id: string) {
  fireEvent.click(screen.getByTestId(`flow-${id}`));
  await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe(id));
}

const saveButton = () => screen.getByTestId("save") as HTMLButtonElement;
const note = () => screen.queryByTestId("note")?.textContent ?? "";
const setTitle = (v: string) =>
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: v } });

describe("what came of a save", () => {
  it("is kept for each flow: saving another flow leaves this one's failure, which names it", async () => {
    const host = await start();
    await openFlow("sample.repos.list");
    setTitle("Changed");
    host.failNext.writeFlow = new HostError("io", "the disk is full");
    fireEvent.click(saveButton());
    const failed = "Not saved, sample.repos.list 1.0.0: the disk is full";
    await waitFor(() => expect(document.body.textContent).toContain(failed));
    await openFlow("sample.review");
    setTitle("Other");
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(JSON.parse(host.files.get(`${FLOWS}/sample.review/1.2.0.json`)!).title).toBe("Other"),
    );
    await waitFor(() => expect(saveButton().disabled).toBe(true));
    expect(document.body.textContent).toContain(failed);
    // Saved at last, it says so in place of its failure.
    await openFlow("sample.repos.list");
    fireEvent.click(saveButton());
    await waitFor(() => expect(document.body.textContent).not.toContain(failed));
  });
});

describe("a save's failure and other folders", () => {
  it("stays when another source's folder is changed", async () => {
    const host = seeded();
    host.files.set("/m/brain/apps/tamma-elsa/readme.json", "{}");
    await start(host);
    await openFlow("sample.repos.list");
    setTitle("Changed");
    host.failNext.writeFlow = new HostError("io", "the disk is full");
    fireEvent.click(saveButton());
    const failed = "Not saved, sample.repos.list 1.0.0: the disk is full";
    await waitFor(() => expect(document.body.textContent).toContain(failed));
    host.next.folder = "/m/brain";
    clickSetting("change-brain");
    await waitFor(async () => expect((await host.loadSettings()).checkouts.brain).toBe("/m/brain"));
    // The open flow is closed by the switch, after the folder is kept.
    await waitFor(() => expect(screen.queryByTestId("flow-id")).toBeNull());
    expect(document.body.textContent).toContain(failed);
  });
});

describe("saving", () => {
  it("keeps an edit made while the file is being written unsaved, and writes it next", async () => {
    const host = await start();
    await openFlow("sample.repos.list");
    setTitle("First");
    const release = host.hold("writeFlow");
    fireEvent.click(saveButton());
    await waitFor(() => expect(host.calls).toContain("writeFlow"));
    setTitle("Second");
    await act(async () => release());
    await waitFor(() => expect(note()).toMatch(/Saved/));
    expect(JSON.parse(host.files.get(LISTING)!).title).toBe("First");
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(JSON.parse(host.files.get(LISTING)!).title).toBe("Second"));
    await waitFor(() => expect(saveButton().disabled).toBe(true));
  });

  it("writes one save at a time", async () => {
    const host = await start();
    await openFlow("sample.repos.list");
    setTitle("First");
    const release = host.hold("writeFlow");
    fireEvent.click(saveButton());
    await waitFor(() => expect(host.calls).toContain("writeFlow"));
    setTitle("Second");
    fireEvent.click(saveButton());
    await waitFor(() => expect(host.calls.filter((c) => c === "writeFlow")).toHaveLength(1));
    await act(async () => release());
    await waitFor(() => expect(host.calls.filter((c) => c === "writeFlow")).toHaveLength(2));
    expect(host.maxConcurrent.writeFlow).toBe(1);
    await waitFor(() => expect(JSON.parse(host.files.get(LISTING)!).title).toBe("Second"));
  });

  it("saves a changed version as a new file and leaves the old version as it was", async () => {
    const host = await start();
    await openFlow("sample.repos.list");
    fireEvent.change(screen.getByLabelText("Version"), { target: { value: "1.1.0" } });
    expect(saveButton().textContent).toMatch(/Save as 1\.1\.0/);
    fireEvent.click(saveButton());
    const created = `${FLOWS}/sample.repos.list/1.1.0.json`;
    await waitFor(() => expect(host.files.has(created)).toBe(true));
    expect(JSON.parse(host.files.get(created)!).version).toBe("1.1.0");
    expect(host.files.get(LISTING)).toBe(listing);
    await waitFor(() => expect(screen.getByTestId("flow-version").textContent).toMatch(/1\.1\.0/));
    expect(saveButton().disabled).toBe(true);
    // The old version is still there to open, unchanged.
    fireEvent.change(screen.getByTestId("version-select"), { target: { value: "1.0.0" } });
    await waitFor(() => expect(screen.getByLabelText("Version")).toHaveProperty("value", "1.0.0"));
  });

  it("refuses to save as a version that already has a file", async () => {
    const host = seeded();
    const older = `${FLOWS}/sample.repos.list/0.9.0.json`;
    host.files.set(older, listing.replace('"version": "1.0.0"', '"version": "0.9.0"'));
    await start(host);
    await openFlow("sample.repos.list");
    fireEvent.change(screen.getByLabelText("Version"), { target: { value: "0.9.0" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(note()).toMatch(/already exists/));
    expect(host.files.get(older)).toContain('"version": "0.9.0"');
    expect(host.files.get(LISTING)).toBe(listing);
  });
});

describe("new flows", () => {
  it("will not duplicate under an id an unsaved duplicate already has", async () => {
    const host = await start();
    await openFlow("sample.repos.list");
    fireEvent.click(screen.getByRole("button", { name: /Duplicate/ }));
    fireEvent.change(screen.getByLabelText("New flow id"), { target: { value: "project.copy" } });
    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe("project.copy"));
    setTitle("Edited copy");

    await openFlow("sample.repos.list");
    fireEvent.click(screen.getByRole("button", { name: /Duplicate/ }));
    fireEvent.change(screen.getByLabelText("New flow id"), { target: { value: "project.copy" } });
    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByRole("alert")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // An import with the same id and version is refused too.
    host.next.importFile = {
      name: "copy.json",
      text: listing.replace('"id": "sample.repos.list"', '"id": "project.copy"'),
    };
    fireEvent.click(screen.getByRole("button", { name: /Import/ }));
    await waitFor(() => expect(note()).toMatch(/already open/));
    await openFlow("project.copy");
    expect(screen.getByLabelText("Title")).toHaveProperty("value", "Edited copy");
    expect([...host.files.keys()].some((p) => p.includes("project.copy"))).toBe(false);
  });
});

describe("changing the folder", () => {
  it("changes nothing when the folder is not a checkout", async () => {
    const host = await start();
    await openFlow("sample.repos.list");
    setTitle("Unsaved");
    host.next.folder = "/elsewhere";
    clickSetting("change-product");
    await waitFor(() => expect(note()).toMatch(/is not the right folder/));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("flow-id").textContent).toBe("sample.repos.list");
    expect(screen.getByLabelText("Title")).toHaveProperty("value", "Unsaved");
    expect((await host.loadSettings()).checkouts.desktop).toBe(ROOT);
  });

  it("asks before dropping unsaved changes", async () => {
    const host = await start();
    await openFlow("sample.repos.list");
    setTitle("Unsaved");
    host.next.folder = OTHER;
    clickSetting("change-product");
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/sample\.repos\.list/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep them" }));
    expect(screen.getByLabelText("Title")).toHaveProperty("value", "Unsaved");
    expect((await host.loadSettings()).checkouts.desktop).toBe(ROOT);

    // The settings can be used again once the question is answered.
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const change = screen.getByTestId("change-product") as HTMLButtonElement;
    await waitFor(() => expect(change.closest("[inert]") ?? change.disabled).toBe(false));
    host.next.folder = OTHER;
    fireEvent.click(change);
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Drop them" }),
    );
    await screen.findByTestId("flow-project.other");
    expect(screen.queryByTestId("flow-sample.repos.list")).toBeNull();
    expect((await host.loadSettings()).checkouts.desktop).toBe(OTHER);
  });

  it("drops answers from the old checkout that arrive after the switch", async () => {
    const host = seeded();
    const releaseList = host.hold("listFlows");
    render(<App host={host} initialTab="json" />);
    await waitFor(() => expect(host.calls).toContain("listFlows"));
    host.next.folder = OTHER;
    clickSetting("change-product");
    await screen.findByTestId("flow-project.other");
    await act(async () => releaseList());
    expect(screen.queryByTestId("flow-sample.repos.list")).toBeNull();

    // A flow still being read from the old checkout does not open.
    host.next.folder = ROOT;
    clickSetting("change-product");
    await screen.findByTestId("flow-sample.repos.list");
    const releaseRead = host.hold("readFlow");
    fireEvent.click(screen.getByTestId("flow-sample.repos.list"));
    await waitFor(() => expect(host.calls.at(-1)).toBe("readFlow"));
    host.next.folder = OTHER;
    clickSetting("change-product");
    await screen.findByTestId("flow-project.other");
    await act(async () => releaseRead());
    expect(screen.queryByTestId("flow-id")).toBeNull();
  });
});

describe("while the folder is being changed", () => {
  const edit = (title: string) => {
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: title } });
    fireEvent.blur(screen.getByLabelText("Title"));
  };
  const copy = `${OTHER}/crates/tamma-workflows/flows/sample.repos.list/1.0.0.json`;
  const saveKey = () => fireEvent.keyDown(window, { key: "s", ...MOD });

  it("neither edits nor saves the flow that was open", async () => {
    const host = seeded();
    host.files.set(copy, "theirs");
    await start(host);
    await openFlow("sample.repos.list");
    host.next.folder = OTHER;
    const release = host.hold("setCheckout");
    clickSetting("change-product");
    await waitFor(() => expect(host.calls).toContain("setCheckout"));
    expect((await screen.findByTestId("switching")).textContent).toContain(OTHER);
    expect(screen.queryByLabelText("Title")).toBeNull();
    expect(screen.queryByTestId("json-input")).toBeNull();
    expect(saveButton().disabled).toBe(true);
    saveKey();
    fireEvent.click(saveButton());
    await act(async () => release());
    await screen.findByTestId("flow-project.other");
    expect(host.calls).not.toContain("writeFlow");
    expect(host.files.get(copy)).toBe("theirs");
  });

  it("gives the flow back, unsaved, when the switch fails", async () => {
    const host = await start();
    await openFlow("sample.repos.list");
    edit("Changed");
    host.next.folder = OTHER;
    host.failNext.setCheckout = new HostError("io", "disk on fire");
    clickSetting("change-product");
    fireEvent.click(await screen.findByRole("button", { name: "Drop them" }));
    await waitFor(() => expect(screen.getByTestId("note").textContent).toContain("disk on fire"));
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Changed");
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(host.files.get(LISTING)).toContain("Changed"));
  });

  it("takes no edit or save by keyboard while it asks about unsaved changes", async () => {
    const host = await start();
    await openFlow("sample.repos.list");
    edit("Changed");
    host.next.folder = OTHER;
    clickSetting("change-product");
    await screen.findByText("Drop unsaved changes?");
    saveKey();
    fireEvent.keyDown(window, { key: "z", ...MOD });
    fireEvent.click(screen.getByRole("button", { name: "Keep them" }));
    expect(host.calls).not.toContain("writeFlow");
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Changed");
  });

  it("finishes a save that is under way first, in the checkout it was made in", async () => {
    const host = seeded();
    host.files.set(copy, "theirs");
    await start(host);
    await openFlow("sample.repos.list");
    edit("Changed");
    const release = host.hold("writeFlow");
    fireEvent.click(saveButton());
    await waitFor(() => expect(host.calls).toContain("writeFlow"));
    host.next.folder = OTHER;
    clickSetting("change-product");
    await waitFor(() => expect(host.calls).toContain("checkCheckout"));
    expect(host.calls).not.toContain("setCheckout");
    await act(async () => release());
    // Saved, so there is nothing to ask about.
    await screen.findByTestId("flow-project.other");
    expect(host.files.get(LISTING)).toContain("Changed");
    expect(host.files.get(copy)).toBe("theirs");
  });

  it("writes to no other checkout when the host changed it by itself", async () => {
    const host = seeded();
    host.files.set(copy, "theirs");
    await start(host);
    await openFlow("sample.repos.list");
    edit("Changed");
    await host.setCheckout("desktop", OTHER);
    fireEvent.click(saveButton());
    await waitFor(() => expect(screen.getByTestId("note").textContent).toContain("Not saved"));
    expect(host.files.get(copy)).toBe("theirs");
    expect(saveButton().disabled).toBe(false);
  });
});

describe("opening flows", () => {
  it("checks a flow that arrives after the engine changed against the new engine", async () => {
    const host = await start();
    const release = host.hold("readFlow");
    fireEvent.click(screen.getByTestId("flow-sample.review"));
    await waitFor(() => expect(host.calls.at(-1)).toBe("readFlow"));
    pickSetting("engine", "2");
    await act(async () => release());
    await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe("sample.review"));
    expect(screen.getByTestId("issue-counts").textContent).toMatch(/^0 errors/);
  });

  it("drops an open overtaken by a later one", async () => {
    const host = await start();
    const release = host.hold("readFlow");
    fireEvent.click(screen.getByTestId("flow-sample.repos.list"));
    await openFlow("sample.review");
    await act(async () => release());
    expect(screen.getByTestId("flow-id").textContent).toBe("sample.review");
  });
});

describe("host failures reach the owner", () => {
  it("shows a failed import", async () => {
    const host = await start();
    host.failNext.importFile = new HostError("io", "cannot read copy.json");
    fireEvent.click(screen.getByRole("button", { name: /Import/ }));
    await waitFor(() => expect(note()).toMatch(/cannot read copy\.json/));
  });

  it("says a flow left the checkout, and lists what is there now", async () => {
    const host = await start();
    host.files.delete(LISTING);
    fireEvent.click(screen.getByTestId("flow-sample.repos.list"));
    await waitFor(() => expect(note()).toMatch(/no longer in the folder/));
    await waitFor(() => expect(screen.queryByTestId("flow-sample.repos.list")).toBeNull());
  });

  it("shows settings that could not be loaded", async () => {
    const host = seeded();
    host.failNext.loadSettings = new HostError("io", "settings unreadable");
    const onReady = vi.fn();
    render(<App host={host} initialTab="json" onReady={onReady} />);
    await waitFor(() => expect(note()).toMatch(/settings unreadable/));
    expect(onReady).not.toHaveBeenCalled();
  });

  it("says it is ready once, when the settings are loaded", async () => {
    const onReady = vi.fn();
    render(<App host={seeded()} initialTab="json" onReady={onReady} />);
    expect(onReady).not.toHaveBeenCalled();
    await screen.findByTestId("flow-sample.repos.list");
    expect(onReady).toHaveBeenCalledTimes(1);
  });
});

describe("the rules in the folder", () => {
  const contract = (name: string) =>
    readFileSync(join(here, "../../source-desktop/contract", name), "utf8");
  const CATALOG = `${FLOWS}/flow-catalog.v1.json`;
  /** What the settings say the open flow is checked by the editor's own copy of. */
  const own = () =>
    inSettings((d) => d.querySelector("[data-testid=own-copies]")?.textContent ?? "");
  const problems = () => screen.queryByTestId("contract-error")?.textContent ?? "";
  /** The bundled catalog, as a checkout whose engine runs format 2 would publish it. */
  const engine2 = () => {
    const c = JSON.parse(contract("action-catalog.stub.json"));
    c.definitionFormat = 2;
    c.engine.current = 2;
    return JSON.stringify(c);
  };

  it("names exactly what the open flow is checked by the editor's own copy of", async () => {
    const host = seeded();
    host.files.set(CATALOG, engine2());
    host.files.set(`${FLOWS}/shared-flow.schema.json`, contract("shared-flow.schema.v1.json"));
    await start(host);
    await openFlow("sample.review");
    expect(own()).toContain("flow-definition.v2.schema.json");
    expect(own()).not.toMatch(/catalog|shared-flow/);
    expect(problems()).toBe("");
    // Nothing is said on the screen itself.
    expect(screen.queryByTestId("own-copies")).toBeNull();
  });

  it("checks flows with the folder's catalog and schema, and has no own copy to name", async () => {
    const host = seeded();
    const schema = JSON.parse(contract("shared-flow.schema.v1.json"));
    schema.required.push("owner");
    host.files.set(CATALOG, engine2());
    host.files.set(`${FLOWS}/shared-flow.schema.json`, JSON.stringify(schema));
    host.files.set(
      `${FLOWS}/flow-definition.v2.schema.json`,
      contract("flow-definition.v2.stub.schema.json"),
    );
    await start(host);
    expect(settingValue("engine")).toBe("2");
    await openFlow("sample.repos.list");
    expect(screen.getByText("Owner is missing")).toBeTruthy();
    expect(own()).toBe("");
  });

  it("shows a contract file it cannot use, and an error on each flow, until it is fixed", async () => {
    const host = seeded();
    host.files.set(CATALOG, "{");
    await start(host);
    expect(problems()).toContain(
      "Can't read flow-catalog.v1.json: line 1, column 2 isn't valid JSON.",
    );
    expect(screen.getByRole("button", { name: "Read again" })).toBeTruthy();
    // The copies in use: the one it cannot use, and the schema this folder does not have.
    expect(problems()).toContain(
      "checked against the editor's own copies of shared-flow.schema.json and flow-catalog.v1.json.",
    );
    await openFlow("sample.repos.list");
    expect(screen.getByTestId("issue-counts").textContent).toMatch(/^1 error/);
    // Said once, in the problems, with Read again: nothing above the work repeats it.
    const panel = screen.getByTestId("issues");
    expect(within(panel).getByTestId("contract-error")).toBeTruthy();
    expect(document.querySelector(".banner.message")).toBeNull();
    expect(panel.textContent).not.toContain("The rules could not be read");
    // Saving still works, and does not claim the flow was checked.
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Changed" } });
    fireEvent.blur(screen.getByLabelText("Title"));
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(screen.getByTestId("note").textContent).toContain(
        "Saved sample.repos.list 1.0.0, not checked",
      ),
    );
    expect(screen.getByTestId("note").className).not.toContain("ok");
    // Fixed on disk and read again: the open flow is checked against it.
    host.files.set(CATALOG, engine2());
    fireEvent.click(screen.getByRole("button", { name: "Read again" }));
    await waitFor(() => expect(problems()).toBe(""));
    await waitFor(() =>
      expect(screen.getByTestId("issue-counts").textContent).toMatch(/^0 errors/),
    );
  });

  it("shows every contract file as unreadable when the host cannot read them at all", async () => {
    const host = seeded();
    host.failNext.readContract = new HostError("io", "disk on fire");
    await start(host);
    expect(problems()).toContain("disk on fire");
    expect(problems()).toContain("shared-flow.schema.json");
  });

  it("keeps an unknown-feature warning from a valid catalog when a schema file is broken", async () => {
    const host = seeded();
    const cat = JSON.parse(contract("action-catalog.stub.json"));
    cat.engine.features["future:thing"] = 3;
    host.files.set(CATALOG, JSON.stringify(cat));
    host.files.set(`${FLOWS}/shared-flow.schema.json`, "{");
    await start(host);
    await openFlow("sample.repos.list");
    const panel = screen.getByTestId("issues");
    expect(within(panel).getByTestId("contract-error").textContent).toContain(
      "shared-flow.schema.json",
    );
    expect(panel.textContent).toContain("future:thing");
    expect(screen.getByTestId("issue-counts").textContent).toMatch(/1 warning/);
  });

  it("retains both comparison-version read failures when refreshing two open flows", async () => {
    const host = seeded();
    host.published = null;
    host.files.set(
      `${FLOWS}/sample.repos.list/1.1.0.json`,
      fixture("sample.repos.list/1.0.0.json").replace('"1.0.0"', '"1.1.0"'),
    );
    host.files.set(
      `${FLOWS}/sample.review/1.3.0.json`,
      fixture("sample.review/1.2.0.json").replace('"1.2.0"', '"1.3.0"'),
    );
    // Start with a broken schema so "Read again" is available to refresh the listing.
    host.files.set(`${FLOWS}/shared-flow.schema.json`, "{");
    await start(host);
    await openFlow("sample.repos.list");
    await openFlow("sample.review");
    // Now make both flows' comparison versions fail to read and trigger a refresh.
    const realRead = host.readFlow.bind(host);
    host.readFlow = async (source, id, version, file) => {
      if (
        (id === "sample.repos.list" && version === "1.0.0") ||
        (id === "sample.review" && version === "1.2.0")
      ) {
        throw new HostError("io", `unreadable ${id} ${version}`);
      }
      return realRead(source, id, version, file);
    };
    fireEvent.click(screen.getByRole("button", { name: "Read again" }));
    await waitFor(() => {
      const text = screen.getByTestId("issues").textContent ?? "";
      expect(text).toContain("Could not read sample.repos.list 1.0.0");
      expect(text).toContain("Could not read sample.review 1.2.0");
    });
  });

  it("keeps one version's unreadable comparison failure when another version of the same flow opens", async () => {
    const host = seeded();
    host.published = null;
    host.files.set(
      `${FLOWS}/sample.repos.list/2.0.0.json`,
      fixture("sample.repos.list/1.0.0.json").replace('"1.0.0"', '"2.0.0"'),
    );
    host.files.set(
      `${FLOWS}/sample.repos.list/3.0.0.json`,
      fixture("sample.repos.list/1.0.0.json").replace('"1.0.0"', '"3.0.0"'),
    );
    const realRead = host.readFlow.bind(host);
    host.readFlow = async (source, id, version, file) => {
      if (id === "sample.repos.list" && version === "2.0.0") {
        throw new HostError("io", "unreadable 2.0.0");
      }
      return realRead(source, id, version, file);
    };
    await start(host);
    await openFlow("sample.repos.list");
    await waitFor(() =>
      expect(screen.getByTestId("issues").textContent).toContain(
        "Could not read sample.repos.list 2.0.0",
      ),
    );
    // Opening 1.0.0 of the same flow (which has no earlier version) must not clear 3.0.0's failure.
    fireEvent.change(screen.getByTestId("version-select"), { target: { value: "1.0.0" } });
    await waitFor(() => expect(screen.getByTestId("flow-version").textContent).toBe("v1.0.0"));
    expect(screen.getByTestId("issues").textContent).toContain(
      "Could not read sample.repos.list 2.0.0",
    );
  });

  it.each([
    ["a $schema that is not a string", "shared-flow.schema.json", '{"$schema": 7}'],
    ["a reference to itself", "shared-flow.schema.json", '{"$ref": "#"}'],
  ])("shows %s on reading again, in place of the contract before", async (_what, name, text) => {
    const host = seeded();
    host.files.set(CATALOG, "{");
    await start(host);
    host.files.set(CATALOG, engine2());
    host.files.set(`${FLOWS}/${name}`, text);
    fireEvent.click(screen.getByRole("button", { name: "Read again" }));
    await waitFor(() => expect(problems()).toContain(name));
    expect(problems()).not.toContain("flow-catalog");
  });

  it("lists a bounded number of engines, whatever the catalog says", async () => {
    const host = seeded();
    const c = JSON.parse(engine2());
    c.engine.current = 4294967295;
    host.files.set(CATALOG, JSON.stringify(c));
    await start(host);
    const options = inSettings((d) => {
      const picker = within(d).getByTestId("engine") as HTMLSelectElement;
      expect(picker.value).toBe("4294967295");
      return [...picker.options].map((o) => o.value);
    });
    expect(options.length).toBeLessThan(30);
    expect(options).toEqual(expect.arrayContaining(["1", "2", "4294967296"]));
  });

  it("follows the checkout: another one brings its own contract", async () => {
    const host = seeded();
    host.files.set(CATALOG, "{");
    await start(host);
    expect(problems()).toContain("flow-catalog.v1.json");
    host.next.folder = OTHER;
    clickSetting("change-product");
    await screen.findByTestId("flow-project.other");
    expect(problems()).toBe("");
    await openFlow("project.other");
    expect(own()).toContain("flow-catalog.v1.json");
  });
});

describe("the side panels", () => {
  const sidebar = () => screen.getByTestId("sidebar");
  const inspector = () => screen.getByTestId("inspector-panel");
  const button = (name: string) => screen.getByRole("button", { name });

  it("collapse and open by button, and are remembered", async () => {
    const host = await start();
    expect(sidebar().hidden).toBe(false);
    fireEvent.click(button("Hide the sidebar"));
    expect(sidebar().hidden).toBe(true);
    expect(button("Show the sidebar").getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button("Hide the inspector"));
    expect(inspector().hidden).toBe(true);
    await waitFor(async () =>
      expect((await host.loadSettings()).panels).toEqual({ sidebar: false, inspector: false }),
    );
    cleanup();
    render(<App host={host} initialTab="json" />);
    await waitFor(() => expect(sidebar().hidden).toBe(true));
    expect(inspector().hidden).toBe(true);
    fireEvent.click(button("Show the sidebar"));
    expect(sidebar().hidden).toBe(false);
  });

  it("collapse and open by keyboard, with no flow open too", async () => {
    await start();
    fireEvent.keyDown(window, { key: "b", ...MOD });
    expect(sidebar().hidden).toBe(true);
    fireEvent.keyDown(window, { key: "B", shiftKey: true, ...MOD });
    expect(inspector().hidden).toBe(true);
    fireEvent.keyDown(window, { key: "b", ...MOD });
    expect(sidebar().hidden).toBe(false);
  });

  it.each([
    ["MacIntel", { metaKey: true }, { ctrlKey: true }, "⌘B", "⇧⌘B"],
    ["Win32", { ctrlKey: true }, { metaKey: true }, "Ctrl+B", "Ctrl+Shift+B"],
  ])("take the shortcut of %s, and not the other's", async (platform, own, other, b, shiftB) => {
    const real = vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    try {
      await start();
      expect(button("Hide the sidebar").title).toContain(`(${b})`);
      expect(button("Hide the inspector").title).toContain(`(${shiftB})`);
      fireEvent.keyDown(window, { key: "b", ...other });
      fireEvent.keyDown(window, { key: "b", ...own, ...other });
      expect(sidebar().hidden).toBe(false);
      fireEvent.keyDown(window, { key: "b", ...own });
      expect(sidebar().hidden).toBe(true);
    } finally {
      real.mockRestore();
    }
  });

  it("toggle once while the key is held, and not for a key that was used already", async () => {
    await start();
    fireEvent.keyDown(window, { key: "b", ...MOD });
    for (let i = 0; i < 3; i++) {
      // Held down, the key does nothing more, in the text neither.
      expect(fireEvent.keyDown(window, { key: "b", repeat: true, ...MOD })).toBe(false);
    }
    expect(sidebar().hidden).toBe(true);
    fireEvent.keyDown(window, { key: "b", isComposing: true, ...MOD });
    const used = (e: Event) => e.preventDefault();
    document.body.addEventListener("keydown", used);
    fireEvent.keyDown(document.body, { key: "b", ...MOD });
    document.body.removeEventListener("keydown", used);
    expect(sidebar().hidden).toBe(true);
  });

  it("show why an edit was refused when both are closed", async () => {
    await start();
    fireEvent.click(screen.getByTestId("flow-sample.repos.list"));
    fireEvent.click(await screen.findByTestId("step-item-scan"));
    const id = screen.getByLabelText("Id");
    fireEvent.change(id, { target: { value: "note" } });
    fireEvent.keyDown(id, { key: "Enter" });
    fireEvent.click(button("Hide the inspector"));
    fireEvent.click(button("Hide the sidebar"));
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/already used/);
    expect(alert.closest("[hidden]")).toBeNull();
  });

  it("hand the focus to their button when they close around it", async () => {
    await start();
    screen.getByLabelText("Filter flows").focus();
    fireEvent.keyDown(window, { key: "b", ...MOD });
    expect(document.activeElement).toBe(button("Show the sidebar"));
  });

  it("say so when the choice cannot be kept", async () => {
    const host = await start();
    host.failNext.savePanels = new HostError("io", "disk full");
    fireEvent.click(button("Hide the sidebar"));
    await waitFor(() => expect(note()).toContain("disk full"));
    expect(sidebar().hidden).toBe(true);
  });
});

describe("the colours", () => {
  const theme = () => document.documentElement.dataset.theme;
  const pick = (mode: string) => pickSetting("mode", mode);

  it("are the ones chosen before", async () => {
    const host = seeded();
    await host.saveMode("dark");
    await start(host);
    await waitFor(() => expect(theme()).toBe("dark"));
    expect(settingValue("mode")).toBe("dark");
  });

  it("change when picked, and are remembered", async () => {
    const host = await start();
    pick("dark");
    expect(theme()).toBe("dark");
    await waitFor(async () => expect((await host.loadSettings()).mode).toBe("dark"));
    pick("light");
    expect(theme()).toBe("light");
  });

  it("say when they cannot be remembered", async () => {
    const host = await start();
    host.failNext.saveMode = new Error("the disk is full");
    pick("dark");
    expect(theme()).toBe("dark");
    await waitFor(() => expect(note()).toMatch(/colours are not remembered: the disk is full/));
  });

  it("follow the system when the settings cannot be read, as the list says", async () => {
    let tell: (() => void) | undefined;
    const system = {
      matches: false,
      addEventListener: (_: string, f: () => void) => {
        tell = f;
      },
      removeEventListener() {},
    };
    vi.stubGlobal("matchMedia", () => system);
    try {
      document.documentElement.dataset.theme = "light";
      const host = seeded();
      host.failNext.loadSettings = new Error("no access");
      render(<App host={host} initialTab="json" />);
      await waitFor(() => expect(note()).toMatch(/no access/));
      expect(settingValue("mode")).toBe("system");
      system.matches = true;
      act(() => tell?.());
      expect(theme()).toBe("dark");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("a restart into a new version", () => {
  it("waits for a save that is still writing, also when an undo made the flow look saved", async () => {
    const host = await start(seeded({ latest: { version: "0.2.0", notes: null } }));
    await openFlow("sample.repos.list");
    setTitle("First");
    const release = host.hold("writeFlow");
    fireEvent.click(saveButton());
    await waitFor(() => expect(host.calls).toContain("writeFlow"));
    // Back to the text that was saved before: nothing looks unsaved while "First" is written.
    fireEvent.keyDown(window, { key: "z", ...MOD });
    await waitFor(() => expect(saveButton().disabled).toBe(true));
    fireEvent.click(await screen.findByRole("button", { name: "Restart to update" }));
    await screen.findByText(/sample\.repos\.list 1\.0\.0 is still being saved\./);
    expect(host.release.restarted).toEqual([]);
    // The write lands, and makes the undo an unsaved change: the restart still waits.
    await act(async () => release());
    await screen.findByText(/sample\.repos\.list 1\.0\.0 has unsaved changes\./);
    expect(host.release.restarted).toEqual([]);
  });
});
