// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { VERSIONS_ROOT as ROOT, versionsSeed } from "../fixtures/versions.ts";
import { App } from "../src/App.tsx";
import { HostError } from "../src/host.ts";
import { MemoryHost, type MemoryHostSeed } from "../src/memoryHost.ts";

const here = dirname(fileURLToPath(import.meta.url));
const brain = readFileSync(
  join(here, "../../source-brain/fixtures/flows/sample-build/1.1.0.json"),
  "utf8",
);
const TIDY = `${ROOT}/shared/sample.tidy`;
const CRAFT = `${ROOT}/lite/craft-pack`;

function seeded(seed: MemoryHostSeed = {}): MemoryHost {
  const { files, published } = versionsSeed(brain);
  return new MemoryHost({
    settings: { flows: ROOT, checkouts: {} },
    published,
    ...seed,
    files: { ...files, ...seed.files },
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

const click = (id: string) => fireEvent.click(screen.getByTestId(id));
const textOf = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const setTitle = (v: string) =>
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: v } });
const choose = (id: string, value: string) =>
  fireEvent.change(screen.getByTestId(id), { target: { value } });
const pressed = (name: string | RegExp, inside: HTMLElement = document.body) =>
  fireEvent.click(within(inside).getByRole("button", { name }));
const openVersion = () => textOf(screen.getByTestId("flow-version"));

async function tidy(host = seeded()) {
  render(<App host={host} initialTab="json" />);
  fireEvent.click(await screen.findByTestId("flow-sample.tidy"));
  await waitFor(() => expect(textOf(screen.getByTestId("flow-id"))).toBe("sample.tidy"));
  return host;
}

async function craft(part: string, host = seeded()) {
  render(<App host={host} initialTab="json" />);
  fireEvent.click(await screen.findByTestId("source-lite"));
  fireEvent.click(await screen.findByTestId(`part-${part}`));
  await waitFor(() => expect(textOf(screen.getByTestId("flow-id"))).toContain(part));
  return host;
}

/** Opens the Versions view, and one of its pages once everything has been read. */
async function versions(page?: "history" | "compare" | "callers" | "releases") {
  click("tab-versions");
  await screen.findByTestId("history");
  if (page && page !== "history") {
    click(`versions-${page}`);
    await screen.findByTestId(page);
  }
}

const rows = () =>
  within(screen.getByTestId("history"))
    .getAllByRole("listitem")
    .map((li) => li.getAttribute("data-version"));
const changes = () => screen.getAllByTestId("change").map((li) => textOf(li));

describe("the history", () => {
  it("has every version, newest first, with what each is and why", async () => {
    await tidy();
    await versions();
    expect(rows()).toEqual(["2.0.0", "1.1.1", "1.1.0", "1.0.0"]);
    const [last, , second, first] = within(screen.getByTestId("history")).getAllByRole("listitem");
    expect(textOf(last!)).toContain("not published");
    expect(textOf(last!)).toContain("Stops recording: callers read the report.");
    expect(textOf(last!)).toContain("engine 2");
    expect(textOf(last!)).toContain("major");
    expect(textOf(last!)).toContain("step note was removed or renamed");
    expect(textOf(second!)).toContain("minor");
    expect(textOf(second!)).toContain("step share was added");
    expect(textOf(first!)).toMatch(/published.*engine 1/);
    expect(textOf(first!)).toContain("No changelog note");
  });

  it("leaves the inspector and the issues out of the way", async () => {
    await tidy();
    await versions();
    expect(screen.getByTestId("inspector-panel").hidden).toBe(true);
    expect(screen.queryByTestId("issues")).toBeNull();
    expect(screen.queryByTestId("add-step")).toBeNull();
    click("tab-json");
    expect(screen.getByTestId("inspector-panel").hidden).toBe(false);
  });

  it("has the open text as the newest, while it is not saved", async () => {
    await tidy();
    setTitle("Tidy more");
    await versions();
    expect(rows()).toEqual(["open", "2.0.0", "1.1.1", "1.1.0", "1.0.0"]);
    const open = within(screen.getByTestId("history")).getAllByRole("listitem")[0]!;
    expect(textOf(open)).toContain("not saved");
  });

  it("opens a version", async () => {
    await tidy();
    await versions();
    pressed("Open 1.1.0");
    await waitFor(() => expect(openVersion()).toBe("v1.1.0"));
    await screen.findByTestId("history");
    expect(screen.queryByRole("button", { name: "Open 1.1.0" })).toBeNull();
  });

  it("of a playbook has its own versions, and that of its pack the pack's", async () => {
    await craft("one-sheet");
    await versions();
    expect(rows()).toEqual(["1.1.0", "1.0.0"]);
    const newest = within(screen.getByTestId("history")).getAllByRole("listitem")[0]!;
    expect(textOf(newest)).toContain("Presses each sheet");
    expect(textOf(newest)).toContain("in packs 1.1.0 and 1.1.1");
    click("scope-file");
    await waitFor(() => expect(rows()).toEqual(["1.1.1", "1.1.0", "1.0.0"]));
    expect(textOf(screen.getByTestId("history"))).toContain("album: Says what to plan");
  });

  it("says of a version that is not here, or cannot be read, that it is so", async () => {
    const { published } = versionsSeed();
    const host = seeded({
      published: [...published, `${TIDY}/1.2.0.json`],
      files: { [`${TIDY}/1.1.0.json`]: "{ not json" },
    });
    await tidy(host);
    await versions();
    expect(rows()).toEqual(["2.0.0", "1.2.0", "1.1.1", "1.1.0", "1.0.0"]);
    const items = within(screen.getByTestId("history")).getAllByRole("listitem");
    expect(textOf(items[1]!)).toContain("not in this checkout");
    expect(within(items[1]!).queryByRole("button")).toBeNull();
    expect(textOf(items[3]!)).toContain("cannot be read");
  });

  it("says why when a file cannot be read", async () => {
    const host = seeded();
    host.unreadable.set(`${TIDY}/1.0.0.json`, "no permission");
    const readFlow = host.readFlow.bind(host);
    host.readFlow = (source, id, version) =>
      id === "sample.tidy" && version === "1.0.0"
        ? Promise.reject(new HostError("io", "no permission"))
        : readFlow(source, id, version);
    await tidy(host);
    await versions();
    expect(textOf(screen.getByTestId("history"))).toContain("no permission");
  });

  it("says when nobody knows what is published", async () => {
    await tidy(seeded({ published: null }));
    await versions();
    expect(textOf(screen.getByTestId("history"))).toContain("published or not is unknown");
  });
});

describe("a comparison", () => {
  it("lists the changes in words, those that break callers first", async () => {
    await tidy();
    await versions();
    pressed("What changed in 2.0.0");
    await screen.findByTestId("compare");
    expect(screen.getByTestId("compare-before")).toHaveProperty("value", "1.1.1");
    expect(screen.getByTestId("compare-after")).toHaveProperty("value", "2.0.0");
    expect(textOf(screen.getByTestId("verdict"))).toContain("need a major version");
    const first = screen.getAllByTestId("change")[0]!;
    expect(textOf(first)).toContain("Breaks callers");
    expect(textOf(first)).toContain("Step note was removed");
    choose("compare-before", "1.0.0");
    choose("compare-after", "1.1.1");
    await waitFor(() => expect(changes().join("\n")).toContain("Step share was added"));
    expect(changes().join("\n")).not.toContain("Breaks callers");
  });

  it("takes the open text, as it is typed", async () => {
    await tidy();
    setTitle("Tidy more");
    await versions("compare");
    expect(screen.getByTestId("compare-before")).toHaveProperty("value", "1.1.1");
    expect(screen.getByTestId("compare-after")).toHaveProperty("value", "open");
    choose("compare-before", "2.0.0");
    expect(changes()).toEqual([
      expect.stringContaining(
        'title changed from "Tidy the sample folders" to "Tidy more"',
      ) as unknown as string,
    ]);
  });

  it("shows both versions in one graph, and the step a change is about", async () => {
    await tidy();
    await versions("compare");
    expect(screen.getByTestId("compare-graph").getAttribute("aria-selected")).toBe("true");
    const graph = within(screen.getByTestId("graph-diff"));
    const gone = await graph.findByTestId("node-note");
    expect(gone.getAttribute("data-mark")).toBe("removed");
    expect(textOf(gone)).toContain("removed");
    expect(graph.getByTestId("node-scan").getAttribute("data-mark")).toBeNull();
    // It is for looking at: nothing in it can be routed.
    expect(document.querySelector(".graph .out-handle.connectable")).toBeNull();
    pressed(/Step note was removed/);
    await waitFor(() => expect(screen.getByTestId("node-note").className).toContain("selected"));
  });

  it("shows the text inline and side by side, with signs and line numbers", async () => {
    await tidy();
    setTitle("Tidy more");
    await versions("compare");
    choose("compare-before", "2.0.0");
    click("compare-inline");
    const inline = screen.getByTestId("text-diff");
    const lines = [...inline.querySelectorAll("[data-sign]")].map(
      (l) => `${l.getAttribute("data-sign")} ${textOf(l.querySelector(".code"))}`,
    );
    expect(lines.filter((l) => !l.startsWith("="))).toEqual([
      '- "title": "Tidy the sample folders",',
      '+ "title": "Tidy more",',
    ]);
    click("compare-side");
    const side = screen.getByTestId("text-diff");
    expect(side.className).toContain("side");
    expect(textOf(side)).toContain("Tidy more");
  });

  it("folds the lines that are the same, and unfolds them", async () => {
    await tidy();
    setTitle("Tidy more");
    await versions("compare");
    choose("compare-before", "2.0.0");
    click("compare-inline");
    const diff = screen.getByTestId("text-diff");
    expect(textOf(diff)).not.toContain('"share"');
    const folds = within(diff).getAllByRole("button", { name: /Show \d+ more lines/ });
    fireEvent.click(folds.at(-1)!);
    expect(textOf(diff)).toContain('"share"');
  });

  it("tells a change of formatting from one of the flow", async () => {
    const { files } = versionsSeed();
    const flat = JSON.stringify(JSON.parse(files[`${TIDY}/2.0.0.json`]!));
    await tidy();
    // Typed into the JSON view.
    const { EditorView } = await import("@codemirror/view");
    const view = EditorView.findFromDOM(document.querySelector(".cm-editor") as HTMLElement)!;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: flat } });
    await versions("compare");
    choose("compare-before", "2.0.0");
    await waitFor(() => expect(textOf(screen.getByTestId("verdict"))).toContain("formatting"));
    expect(screen.queryAllByTestId("change")).toEqual([]);
  });

  it("says that nothing can be told of a text that does not parse", async () => {
    await tidy();
    const { EditorView } = await import("@codemirror/view");
    const view = EditorView.findFromDOM(document.querySelector(".cm-editor") as HTMLElement)!;
    view.dispatch({ changes: { from: 0, to: 1, insert: "" } });
    await waitFor(() => expect(screen.getByTestId("stale")).toBeTruthy());
    await versions("compare");
    expect(textOf(screen.getByTestId("verdict"))).toContain("does not parse");
    expect(screen.getByTestId("text-diff")).toBeTruthy();
  });

  it("of two packs names each playbook's changes", async () => {
    await craft("album");
    await versions();
    click("scope-file");
    await waitFor(() => expect(rows()).toHaveLength(3));
    pressed("What changed in 1.1.0");
    await screen.findByTestId("compare");
    expect(textOf(screen.getByTestId("changes"))).toContain("one-sheet");
    // Each playbook has a graph of its own; the pack has none.
    expect(screen.queryByTestId("compare-graph")).toBeNull();
    expect(screen.getByTestId("text-diff")).toBeTruthy();
    expect(changes().join("\n")).toContain("Step press was added");
  });

  it("of a playbook has its own text only", async () => {
    await craft("one-sheet");
    await versions();
    pressed("What changed in 1.1.0");
    await screen.findByTestId("compare");
    click("compare-inline");
    const diff = textOf(screen.getByTestId("text-diff"));
    expect(diff).toContain('"workflow_id": "one-sheet"');
    expect(diff).not.toContain("craft-pack");
  });

  it("has nothing to compare when there is one version", async () => {
    render(<App host={seeded()} initialTab="json" />);
    fireEvent.click(await screen.findByTestId("flow-sample.monday"));
    await waitFor(() => expect(textOf(screen.getByTestId("flow-id"))).toBe("sample.monday"));
    await versions("compare");
    expect(textOf(screen.getByTestId("compare"))).toContain("only one version");
  });
});

describe("going back", () => {
  it("makes a new version with the old content, and changes no file", async () => {
    const host = await tidy();
    const before = new Map(host.files);
    await versions();
    pressed("Go back to 1.1.0");
    const dialog = await screen.findByRole("dialog");
    expect(textOf(dialog)).toContain("3.0.0");
    const note = within(dialog).getByLabelText("Changelog note");
    expect(note).toHaveProperty("value", "Goes back to 1.1.0");
    fireEvent.change(note, { target: { value: "Records again." } });
    pressed("Make 3.0.0", dialog);
    await waitFor(() => expect(openVersion()).toBe("v3.0.0"));
    expect(host.files).toEqual(before);
    click("save");
    await waitFor(() => expect(host.files.has(`${TIDY}/3.0.0.json`)).toBe(true));
    const made = JSON.parse(host.files.get(`${TIDY}/3.0.0.json`)!);
    const was = JSON.parse(host.files.get(`${TIDY}/1.1.0.json`)!);
    expect(made).toEqual({ ...was, version: "3.0.0", changelog: "Records again." });
    for (const [path, text] of before) expect(host.files.get(path)).toBe(text);
  });

  it("says when the old version has no place for a note", async () => {
    await tidy();
    await versions();
    pressed("Go back to 1.0.0");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByLabelText("Changelog note")).toBeNull();
    expect(textOf(dialog)).toContain("no place for a note");
    pressed("Cancel", dialog);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(openVersion()).toBe("v2.0.0");
  });

  it("is not offered for what the newest version has", async () => {
    await tidy();
    await versions();
    expect(screen.queryByRole("button", { name: "Go back to 2.0.0" })).toBeNull();
  });

  it("takes one playbook back, and leaves the rest of the pack", async () => {
    const host = await craft("one-sheet");
    await versions();
    pressed("Go back to 1.0.0");
    const dialog = await screen.findByRole("dialog");
    expect(textOf(dialog)).toContain("one-sheet 2.0.0");
    pressed(/^Make /, dialog);
    await waitFor(() => expect(screen.getByTestId("note").textContent).toContain("craft-pack"));
    click("save");
    await waitFor(() => expect(host.files.has(`${CRAFT}/2.0.0.json`)).toBe(true));
    const made = JSON.parse(host.files.get(`${CRAFT}/2.0.0.json`)!);
    const was = JSON.parse(host.files.get(`${CRAFT}/1.1.1.json`)!);
    expect(made.workflows[0].stages).toHaveLength(1);
    expect(made.workflows[0].changelog).toBe("Goes back to 1.0.0");
    expect(made.workflows[1]).toEqual(was.workflows[1]);
  });
});

describe("the callers", () => {
  it("are found in every source, with the range each has", async () => {
    await tidy();
    await versions("callers");
    const list = await screen.findByTestId("caller-desktop-sample.digest");
    expect(textOf(list)).toContain("^1.1");
    expect(textOf(list)).toContain("gets 1.1.1");
    expect(screen.getByTestId("caller-desktop-sample.monday")).toBeTruthy();
    expect(screen.getByTestId("caller-desktop-sample.nightly")).toBeTruthy();
    expect(textOf(screen.getByTestId("caller-brain-sample-build"))).toContain("^1.0.0");
  });

  it("that a version leaves behind are marked, and can take it in a new version", async () => {
    const host = await tidy();
    const before = new Map(host.files);
    await versions("callers");
    await screen.findByTestId("caller-desktop-sample.digest");
    expect(screen.getByTestId("callers-version")).toHaveProperty("value", "2.0.0");
    expect(textOf(screen.getByTestId("callers"))).toContain("leaves 3 of 4 callers behind");
    expect(textOf(screen.getByTestId("caller-desktop-sample.digest"))).toContain("Left behind");
    expect(textOf(screen.getByTestId("caller-desktop-sample.nightly"))).not.toContain(
      "Left behind",
    );
    // Brain's flows cannot be opened here yet.
    const other = screen.getByTestId("caller-brain-sample-build");
    expect(within(other).queryByRole("button")).toBeNull();
    pressed(/new version/i, screen.getByTestId("caller-desktop-sample.digest"));
    await waitFor(() => expect(textOf(screen.getByTestId("flow-id"))).toBe("sample.digest"));
    expect(openVersion()).toBe("v1.1.1");
    expect(host.files).toEqual(before);
    click("save");
    const path = `${ROOT}/local/sample.digest/1.1.1.json`;
    await waitFor(() => expect(host.files.has(path)).toBe(true));
    expect(JSON.parse(host.files.get(path)!).stages[0].range).toBe("^2.0");
  });

  it("can all take it at once, and the flow stays open", async () => {
    await tidy();
    await versions("callers");
    await screen.findByTestId("caller-desktop-sample.digest");
    pressed("Update both");
    await waitFor(() =>
      expect(textOf(screen.getByTestId("note"))).toContain("sample.digest 1.1.1"),
    );
    expect(textOf(screen.getByTestId("note"))).toContain("sample.monday 1.0.1");
    expect(textOf(screen.getByTestId("flow-id"))).toBe("sample.tidy");
  });

  it("with unsaved changes are left alone", async () => {
    await tidy();
    await versions("callers");
    pressed(/new version/i, await screen.findByTestId("caller-desktop-sample.digest"));
    await waitFor(() => expect(textOf(screen.getByTestId("flow-id"))).toBe("sample.digest"));
    click("flow-sample.tidy");
    await waitFor(() => expect(textOf(screen.getByTestId("flow-id"))).toBe("sample.tidy"));
    // Still on the page that was open.
    const caller = await screen.findByTestId("caller-desktop-sample.digest");
    expect(within(caller).queryByRole("button")).toBeNull();
    expect(textOf(caller)).toContain("not saved");
  });

  it("of a version that does not exist yet are shown, and not changed", async () => {
    await tidy();
    await versions("callers");
    await screen.findByTestId("caller-desktop-sample.nightly");
    choose("callers-version", "3.0.0");
    expect(textOf(screen.getByTestId("callers"))).toContain("3.0.0 is not made yet");
    expect(
      within(screen.getByTestId("caller-desktop-sample.monday")).queryByRole("button"),
    ).toBeNull();
  });

  it("are asked about the next major version when the newest reaches everyone", async () => {
    render(<App host={seeded()} initialTab="json" />);
    fireEvent.click(await screen.findByTestId("source-lite"));
    fireEvent.click(await screen.findByTestId("part-one-sheet"));
    await waitFor(() => expect(textOf(screen.getByTestId("flow-id"))).toContain("one-sheet"));
    await versions("callers");
    await screen.findByTestId("caller-lite-craft-pack");
    expect(screen.getByTestId("callers-version")).toHaveProperty("value", "2.0.0");
    expect(textOf(screen.getByTestId("callers"))).toContain("2.0.0 leaves 1 of 1 caller behind");
  });

  it("of a playbook are in its pack, and change with it", async () => {
    await craft("one-sheet");
    await versions();
    // The playbook as it was is a major version, which the album's range does not take.
    pressed("Go back to 1.0.0");
    pressed(/^Make /, await screen.findByRole("dialog"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    click("versions-callers");
    const list = await screen.findByTestId("caller-lite-craft-pack");
    expect(textOf(list)).toContain("album");
    expect(textOf(list)).toContain("Left behind");
    pressed("Change to ^2.0.0", list);
    await waitFor(() =>
      expect(textOf(screen.getByTestId("caller-lite-craft-pack"))).not.toContain("Left behind"),
    );
    expect(textOf(screen.getByTestId("caller-lite-craft-pack"))).toContain("takes 2.0.0");
  });

  it("says which flows could not be read", async () => {
    await tidy(seeded({ files: { [`${ROOT}/local/sample.broken/1.0.0.json`]: "{" } }));
    await versions("callers");
    await screen.findByTestId("caller-desktop-sample.digest");
    expect(textOf(screen.getByTestId("callers"))).toContain("sample.broken 1.0.0");
  });

  it("says when there are none", async () => {
    render(<App host={seeded()} initialTab="json" />);
    fireEvent.click(await screen.findByTestId("flow-sample.monday"));
    await waitFor(() => expect(textOf(screen.getByTestId("flow-id"))).toBe("sample.monday"));
    await versions("callers");
    await waitFor(() =>
      expect(textOf(screen.getByTestId("callers"))).toContain("No flow here calls"),
    );
  });
});

describe("the releases", () => {
  it("are not known for Desktop, which gives no data", async () => {
    await tidy();
    await versions("releases");
    const page = textOf(screen.getByTestId("releases"));
    expect(page).toContain("not known");
    expect(page).toContain("engine 2");
  });

  it("of Lite say which gateway runs which version, and the lowest", async () => {
    await craft("one-sheet");
    await versions("releases");
    const table = within(screen.getByTestId("releases")).getByRole("table");
    const [head, newest] = within(table).getAllByRole("row");
    expect(textOf(head!)).toContain("Lowest");
    expect(textOf(head!)).toContain("0.1.0");
    expect(textOf(newest!)).toMatch(/^1\.1\.0/);
    expect(textOf(newest!)).toContain("runs");
  });
});
