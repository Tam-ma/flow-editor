// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { MemoryHost, type MemoryHostSeed } from "../src/memoryHost.ts";

// jsdom replaces URL, so build the path from this file's own path.
const here = dirname(fileURLToPath(import.meta.url));
const flowText = readFileSync(
  join(here, "../../source-desktop/fixtures/flows/sample.repos.list/1.0.0.json"),
  "utf8",
);
const packText = (name: string) =>
  readFileSync(join(here, "../../source-lite/fixtures/packs/sample-pack", name), "utf8");

const ROOT = "/m/flows";
const LAYOUT = JSON.stringify({
  layout_version: 1,
  sources: {
    shared: { path: "shared" },
    local: { path: "local" },
    brain: { path: "brain" },
    lite: { path: "lite" },
  },
});
const flow = (id: string, version = "1.0.0") =>
  flowText
    .replace('"id": "sample.repos.list"', `"id": "${id}"`)
    .replace('"version": "1.0.0"', `"version": "${version}"`);
const LOCAL = `${ROOT}/local/sample.one`;
const PACK = `${ROOT}/lite/sample-pack`;

function seeded(seed: MemoryHostSeed = {}): MemoryHost {
  return new MemoryHost({
    settings: { flows: ROOT, checkouts: {} },
    published: [`${LOCAL}/1.0.0.json`, `${PACK}/1.0.0.json`, `${PACK}/1.1.0.json`],
    ...seed,
    files: {
      [`${ROOT}/flows.json`]: LAYOUT,
      [`${LOCAL}/1.0.0.json`]: flow("sample.one"),
      [`${ROOT}/shared/sample.common/1.0.0.json`]: flow("sample.common"),
      [`${PACK}/1.0.0.json`]: packText("pack.json"),
      [`${PACK}/1.1.0.json`]: packText("pack-1.1.0.json"),
      [`${PACK}/1.1.1.json`]: packText("pack-1.1.1.json"),
      ...seed.files,
    },
  });
}

beforeAll(() => {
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
  await screen.findByTestId("flow-sample.one");
  return host;
}
const fileShown = () =>
  (screen.getByTestId("version-select") as HTMLSelectElement).selectedOptions[0]?.textContent;
const click = (id: string) => fireEvent.click(screen.getByTestId(id));
const saveButton = () => screen.getByTestId("save") as HTMLButtonElement;
const note = () => screen.queryByTestId("note")?.textContent ?? "";
const setTitle = (v: string) =>
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: v } });
const open = async (id: string) => {
  click(`flow-${id}`);
  await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe(id));
};
const json = (host: MemoryHost, path: string) => JSON.parse(host.files.get(path) ?? "null");

async function lite(host = seeded()) {
  await start(host);
  click("source-lite");
  await screen.findByTestId("part-quick-card");
  return host;
}
const openPart = async (id: string) => {
  click(`part-${id}`);
  await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toContain(id));
};

describe("a published version", () => {
  it("cannot be edited or saved, and says to make a new version", async () => {
    const host = await start();
    await open("sample.one");
    await screen.findByTestId("published-note");
    expect(screen.getByTestId("published")).toBeTruthy();
    expect(screen.getByLabelText("Title").closest("fieldset")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("add-step")).toHaveProperty("disabled", true);
    expect(document.querySelector(".cm-content")?.getAttribute("aria-readonly")).toBe("true");
    setTitle("Sneaked in");
    expect(saveButton().disabled).toBe(true);
    expect(host.calls).not.toContain("writeFlow");
  });

  it("goes on as a new version, raised to what its changes need", async () => {
    const host = await start();
    await open("sample.one");
    fireEvent.click(await screen.findByTestId("new-version"));
    await waitFor(() => expect(screen.getByTestId("flow-version").textContent).toBe("v1.0.1"));
    expect(host.files.has(`${LOCAL}/1.0.1.json`)).toBe(false);
    setTitle("Changed");
    fireEvent.click(saveButton());
    await waitFor(() => expect(json(host, `${LOCAL}/1.0.1.json`)?.title).toBe("Changed"));
    expect(host.files.get(`${LOCAL}/1.0.0.json`)).toBe(flow("sample.one"));
    expect(host.files.get(`${LOCAL}/1.0.1.json`)).not.toContain("\r");
    // Taking a step away is more than a patch: the app says so and raises it on a click.
    click("step-item-share");
    fireEvent.click(screen.getByRole("button", { name: "Remove step" }));
    const raise = await screen.findByTestId("raise-note");
    expect(raise.textContent).toMatch(/need a higher version, sample\.one 2\.0\.0/);
    click("raise");
    await waitFor(() => expect(screen.queryByTestId("raise-note")).toBeNull());
    expect(screen.getByTestId("flow-version").textContent).toBe("v2.0.0");
  });

  it("is above a version that is published but not in the checkout", async () => {
    const host = seeded({
      published: [`${LOCAL}/1.0.0.json`, `${LOCAL}/1.0.1.json`],
    });
    await start(host);
    await open("sample.one");
    expect((await screen.findByTestId("ahead-note")).textContent).toContain("1.0.1");
    fireEvent.click(screen.getByTestId("new-version"));
    await waitFor(() => expect(screen.getByTestId("flow-version").textContent).toBe("v1.0.2"));
  });

  it("is refused by the host when it was published meanwhile", async () => {
    const host = await start(seeded({ published: [] }));
    await open("sample.one");
    setTitle("Mine");
    host.published!.add(`${LOCAL}/1.0.0.json`);
    fireEvent.click(saveButton());
    await waitFor(() => expect(note()).toMatch(/published/));
    expect(host.files.get(`${LOCAL}/1.0.0.json`)).toBe(flow("sample.one"));
    // The list is read again, and the changes can go on in a new version.
    fireEvent.click(await screen.findByTestId("new-version"));
    await waitFor(() => expect(screen.getByTestId("flow-version").textContent).toBe("v1.0.1"));
    expect(screen.getByLabelText("Title")).toHaveProperty("value", "Mine");
  });
});

describe("when nobody can say what is published", () => {
  const dialogue = async () => {
    fireEvent.click(saveButton());
    return screen.findByRole("dialog");
  };

  it("says so, and asks each time before it replaces a file", async () => {
    const host = await start(seeded({ published: null }));
    await open("sample.one");
    expect((await screen.findByTestId("published-unknown")).textContent).toMatch(/git cannot read/);
    expect(screen.queryByTestId("published")).toBeNull();
    for (const title of ["First", "Second"]) {
      setTitle(title);
      const d = await dialogue();
      expect(d.textContent).toMatch(/git cannot read origin\/main/);
      const first = within(d).getByRole("button", { name: "Save as a new version" });
      expect(document.activeElement).toBe(first);
      expect(json(host, `${LOCAL}/1.0.0.json`).title).not.toBe(title);
      fireEvent.click(within(d).getByRole("button", { name: "Replace this file" }));
      await waitFor(() => expect(json(host, `${LOCAL}/1.0.0.json`).title).toBe(title));
      await waitFor(() => expect(saveButton().disabled).toBe(true));
    }
  });

  it("saves as a new version, and leaves the file", async () => {
    const host = await start(seeded({ published: null }));
    await open("sample.one");
    setTitle("First");
    const d = await dialogue();
    fireEvent.click(within(d).getByRole("button", { name: "Save as a new version" }));
    await waitFor(() => expect(json(host, `${LOCAL}/1.0.1.json`)?.title).toBe("First"));
    expect(json(host, `${LOCAL}/1.0.1.json`).version).toBe("1.0.1");
    expect(host.files.get(`${LOCAL}/1.0.0.json`)).toBe(flow("sample.one"));
  });

  it("writes nothing when it is cancelled, by Escape or by the button", async () => {
    const host = await start(seeded({ published: null }));
    await open("sample.one");
    setTitle("First");
    fireEvent.keyDown(await dialogue(), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(within(await dialogue()).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(host.files.get(`${LOCAL}/1.0.0.json`)).toBe(flow("sample.one"));
    expect(saveButton().disabled).toBe(false);
  });
});

describe("folders of the flows checkout", () => {
  it("lists shared flows once, under their own heading", async () => {
    await start();
    expect(screen.getAllByTestId("flow-sample.common")).toHaveLength(1);
    expect(screen.getByTestId("group-shared")).toBeTruthy();
    expect(screen.getByTestId("group-local")).toBeTruthy();
    expect(screen.getByTestId("place").textContent).toBe("Flows from local and shared");
  });

  it("asks where a new imported flow goes", async () => {
    const host = await start();
    host.next.importFile = { name: "new.json", text: flow("sample.new") };
    fireEvent.click(screen.getByRole("button", { name: /Import/ }));
    const d = await screen.findByRole("dialog");
    fireEvent.click(within(d).getByRole("button", { name: "In shared" }));
    await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe("sample.new"));
    fireEvent.click(saveButton());
    await waitFor(() => expect(host.files.has(`${ROOT}/shared/sample.new/1.0.0.json`)).toBe(true));
  });

  it("duplicates into the folder chosen", async () => {
    const host = await start();
    await open("sample.one");
    fireEvent.click(screen.getByRole("button", { name: "Duplicate…" }));
    fireEvent.change(screen.getByLabelText("New flow id"), { target: { value: "sample.two" } });
    fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "shared" } });
    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe("sample.two"));
    fireEvent.click(saveButton());
    await waitFor(() => expect(host.files.has(`${ROOT}/shared/sample.two/1.0.0.json`)).toBe(true));
  });

  it("shows a folder with no flows as empty, not as an error", async () => {
    const host = seeded();
    for (const p of [...host.files.keys()]) if (p.includes("/lite/")) host.files.delete(p);
    await start(host);
    click("source-lite");
    await waitFor(() =>
      expect(screen.getByTestId("flow-list").textContent).toMatch(/No packs in this checkout/),
    );
    expect(note()).toBe("");
  });
});

describe("Lite packs", () => {
  it("lists a pack's playbooks under it, and opens one", async () => {
    await lite();
    expect(screen.getByTestId("flow-sample-pack").textContent).toMatch(/not published/);
    await openPart("quick-card");
    expect(fileShown()).toBe("pack 1.1.1");
    expect(screen.getByTestId("part-quick-card").getAttribute("aria-current")).toBe("true");
    await openPart("paper-plane");
    expect(screen.getByLabelText("Playbook version")).toHaveProperty("value", "1.1.1");
    expect(screen.getByTestId("step-list").querySelectorAll("li")).toHaveLength(9);
  });

  it("saves an edit of a playbook into its pack, and nothing else of it changes", async () => {
    const host = await lite();
    await openPart("quick-card");
    setTitle("Make a better card");
    fireEvent.click(saveButton());
    const path = `${PACK}/1.1.1.json`;
    await waitFor(() => expect(json(host, path).workflows[1].title).toBe("Make a better card"));
    const was = JSON.parse(packText("pack-1.1.1.json"));
    was.workflows[1].title = "Make a better card";
    expect(json(host, path)).toEqual(was);
  });

  it("makes a new version of the pack from a published one", async () => {
    const host = await lite();
    await openPart("quick-card");
    fireEvent.change(screen.getByTestId("version-select"), { target: { value: "1.1.0" } });
    fireEvent.click(await screen.findByTestId("new-version"));
    await waitFor(() => expect(fileShown()).toBe("pack 1.1.2"));
    setTitle("Better");
    const raise = await screen.findByTestId("raise-note");
    expect(raise).toBeTruthy();
    click("raise");
    fireEvent.click(saveButton());
    await waitFor(() => {
      const saved = [...host.files.entries()].find(([, t]) => t.includes('"Better"'));
      expect(saved?.[0]).toMatch(/lite\/sample-pack\/1\.\d+\.\d+\.json$/);
      const doc = JSON.parse(saved![1]);
      expect(doc.workflows[1].version).not.toBe("1.1.0");
    });
    expect(host.files.get(`${PACK}/1.1.0.json`)).toBe(packText("pack-1.1.0.json"));
  });

  it("copies a playbook inside its pack; undoing it goes back to one that is there", async () => {
    await lite();
    await openPart("quick-card");
    fireEvent.click(screen.getByRole("button", { name: "Duplicate…" }));
    fireEvent.change(screen.getByLabelText("New playbook id"), { target: { value: "new-card" } });
    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toContain("new-card"));
    expect(screen.getByTestId("part-new-card")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.queryByTestId("part-new-card")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toContain("quick-card"));
  });

  it("imports a pack and exports the open one", async () => {
    const host = await lite();
    const text = packText("pack.json").replace('"sample-pack"', '"other-pack"');
    host.next.importFile = { name: "other.json", text };
    fireEvent.click(screen.getByRole("button", { name: /Import/ }));
    await waitFor(() => expect(screen.getByTestId("flow-other-pack")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Export/ }));
    await waitFor(() => expect(host.files.get("/exports/other-pack-1.0.0.json")).toBe(text));
    fireEvent.click(saveButton());
    await waitFor(() => expect(host.files.has(`${ROOT}/lite/other-pack/1.0.0.json`)).toBe(true));
  });
});

describe("changing the source", () => {
  it("keeps each source's open flow and unsaved changes", async () => {
    await start(seeded({ published: [] }));
    await open("sample.one");
    setTitle("Unsaved");
    click("source-lite");
    expect(screen.queryByTestId("flow-id")).toBeNull();
    await screen.findByTestId("part-quick-card");
    await openPart("quick-card");
    click("source-desktop");
    expect(screen.getByTestId("flow-id").textContent).toBe("sample.one");
    expect(screen.getByLabelText("Title")).toHaveProperty("value", "Unsaved");
    click("source-lite");
    await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toContain("quick-card"));
  });

  it("drops the list of the source left behind, however late it comes", async () => {
    const host = await start();
    const release = host.hold("listFlows");
    click("source-lite");
    click("source-desktop");
    await act(async () => release());
    await waitFor(() => expect(screen.getByTestId("flow-sample.one")).toBeTruthy());
    expect(screen.queryByTestId("flow-sample-pack")).toBeNull();
  });

  it("finishes an unknown-state save in its own source after another is shown", async () => {
    const host = await start(seeded({ published: null }));
    await open("sample.one");
    setTitle("Late");
    const release = host.hold("writeFlow");
    fireEvent.click(saveButton());
    click("source-lite");
    await screen.findByTestId("part-quick-card");
    await act(async () => release());
    const d = await screen.findByRole("dialog");
    fireEvent.click(within(d).getByRole("button", { name: "Save as a new version" }));
    await waitFor(() => expect(json(host, `${LOCAL}/1.0.1.json`)?.title).toBe("Late"));
    expect(screen.getByTestId("source-lite").getAttribute("aria-current")).toBe("true");
  });
});

describe("choosing the flows checkout", () => {
  it("asks for it when nothing is chosen, and opens both sources from it", async () => {
    const host = seeded({ settings: { checkouts: {} } });
    render(<App host={host} />);
    await waitFor(() => expect(screen.getByText("Choose the flows checkout")).toBeTruthy());
    host.next.folder = ROOT;
    click("change-flows");
    await screen.findByTestId("flow-sample.one");
    expect(screen.getByTestId("stub-banner").textContent).toMatch(/No Desktop checkout is chosen/);
    click("source-lite");
    await screen.findByTestId("part-quick-card");
    expect(screen.getByTestId("stub-banner").textContent).toMatch(/No Lite checkout is chosen/);
  });

  it("refuses a layout it does not know, and keeps the one in use", async () => {
    const host = await start();
    host.files.set("/newer/flows.json", LAYOUT.replace('"layout_version":1', '"layout_version":2'));
    host.next.folder = "/newer";
    click("change-flows");
    await waitFor(() => expect(note()).toMatch(/layout_version is 2/));
    expect(screen.getByTestId("flows-path").textContent).toBe(ROOT);
  });

  it("asks before it drops unsaved changes of any source", async () => {
    const host = await lite(seeded({ published: [] }));
    await openPart("quick-card");
    setTitle("Unsaved");
    click("source-desktop");
    host.files.set("/other/flows.json", LAYOUT);
    host.next.folder = "/other";
    click("change-flows");
    const d = await screen.findByRole("dialog");
    expect(d.textContent).toMatch(/sample-pack 1\.1\.1/);
    fireEvent.click(within(d).getByRole("button", { name: "Keep them" }));
    await waitFor(() => expect(screen.getByTestId("flows-path").textContent).toBe(ROOT));
  });
});
