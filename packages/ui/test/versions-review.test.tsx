// @vitest-environment jsdom
import * as core from "@flow-editor/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TIDY as FLOWS, CRAFT as PACKS, versionsSeed } from "../fixtures/versions.ts";
import { App } from "../src/App.tsx";
import { HostError } from "../src/host.ts";
import type { MemoryHost, MemoryHostSeed } from "../src/memoryHost.ts";
import { fillJsdom } from "./flows-app.tsx";
import {
  CRAFT,
  changes,
  choose,
  click,
  craft,
  openVersion,
  pressed,
  ROOT,
  rows,
  seeded,
  setTitle,
  TIDY,
  textOf,
  tidy,
  typeText,
  versions,
  written,
} from "./versions-app.tsx";

beforeAll(fillJsdom);
afterEach(cleanup);
afterEach(() => vi.restoreAllMocks());

// Each checkout's adapter has versions of its own: what counts is how often a rollback is worked out.
vi.mock("@flow-editor/core", async (original) => {
  const actual = await original<typeof core>();
  return { ...actual, rollback: vi.fn(actual.rollback) };
});

// biome-ignore lint/suspicious/noExplicitAny: made-up JSON
type Json = any;
const copy = (doc: unknown): Json => structuredClone(doc);
const { files: FILES, published: PUBLISHED } = versionsSeed();
const json = (host: MemoryHost, path: string): Json => JSON.parse(host.files.get(path) ?? "null");
const idShown = () => textOf(screen.getByTestId("flow-id"));
const items = () => within(screen.getByTestId("history")).getAllByRole("listitem");
const row = (version: string) =>
  items().find((li) => li.getAttribute("data-version") === version) as HTMLElement;
const note = () => textOf(screen.queryByTestId("note"));
const open = async (id: string, host = seeded()) => {
  render(<App host={host} initialTab="json" />);
  fireEvent.click(await screen.findByTestId(`flow-${id}`));
  await waitFor(() => expect(idShown()).toBe(id));
  return host;
};
/** The flows with `sample.tidy` 2.0.0 published, and not in this checkout. */
function behind(seed: MemoryHostSeed = {}): MemoryHost {
  const path = `${TIDY}/2.0.0.json`;
  const host = seeded({
    ...seed,
    published: [...PUBLISHED, path],
    publishedTexts: { [path]: FILES[path] as string },
  });
  host.files.delete(path);
  return host;
}

describe("a version that is only on origin/main", () => {
  it("has its content in the history and in comparisons", async () => {
    await tidy(behind());
    await versions();
    expect(rows()).toEqual(["2.0.0", "1.1.1", "1.1.0", "1.0.0"]);
    const last = row("2.0.0");
    expect(textOf(last)).toContain("not in this checkout");
    expect(textOf(last)).toContain("Stops recording");
    expect(textOf(last)).toContain("step note was removed or renamed");
    expect(within(last).queryByRole("button", { name: /^Open/ })).toBeNull();
    pressed("What changed in 2.0.0");
    await screen.findByTestId("compare");
    expect(changes().join("\n")).toContain("Step note was removed");
  });

  it("counts for the version a rollback makes", async () => {
    const host = await tidy(behind());
    await versions();
    pressed("Go back to 1.1.0");
    const dialog = await screen.findByRole("dialog");
    pressed("Make 3.0.0", dialog);
    await waitFor(() => expect(openVersion()).toBe("v3.0.0"));
    expect([...host.files.keys()].some((p) => p.endsWith("3.0.0.json"))).toBe(false);
  });

  it("is gone back to like any other", async () => {
    const extra = { ...copy(FLOWS[1]), version: "1.1.2", title: "Only there" };
    const path = `${TIDY}/1.1.2.json`;
    await tidy(
      seeded({ published: [...PUBLISHED, path], publishedTexts: { [path]: written(extra) } }),
    );
    await versions();
    pressed("Go back to 1.1.2");
    pressed(/^Make /, await screen.findByRole("dialog"));
    await waitFor(() => expect(openVersion()).toBe("v3.0.0"));
    expect(screen.getByLabelText("Title")).toHaveProperty("value", "Only there");
  });

  it("is a caller", async () => {
    const digest = JSON.parse(FILES[`${ROOT}/local/sample.digest/1.0.0.json`] as string);
    const calls = copy(digest);
    calls.id = "sample.friday";
    calls.stages[0].flow = "sample.monday";
    const path = `${ROOT}/local/sample.friday/1.0.0.json`;
    await open(
      "sample.monday",
      seeded({ published: [...PUBLISHED, path], publishedTexts: { [path]: written(calls) } }),
    );
    await versions("callers");
    const caller = await screen.findByTestId("caller-desktop-sample.friday");
    expect(textOf(caller)).toContain("not in this checkout");
    expect(textOf(screen.getByTestId("callers"))).not.toContain("No flow");
  });

  it("says why when its text cannot be read, and takes no other for it", async () => {
    const host = behind();
    const read = host.readPublished.bind(host);
    host.readPublished = (source, id, version, revision) =>
      version === "2.0.0"
        ? Promise.reject(new HostError("io", "git is away"))
        : read(source, id, version, revision);
    await tidy(host);
    await versions();
    expect(textOf(row("2.0.0"))).toContain("git is away");
    expect(within(row("2.0.0")).queryByRole("button", { name: /^Go back/ })).toBeNull();
  });
});

describe("a published version whose file here is another", () => {
  const path = `${TIDY}/1.1.0.json`;
  const other = () =>
    seeded({
      files: { [path]: written({ ...copy(FLOWS[1]), title: "Only here" }) },
      publishedTexts: { [path]: FILES[path] as string },
    });

  it("is shown as it was published, and says that the file is not that", async () => {
    await tidy(other());
    await versions();
    expect(textOf(row("1.1.0"))).toContain("not the published one");
    expect(textOf(row("1.1.1"))).not.toContain("not the published one");
    pressed("What changed in 1.1.0");
    await screen.findByTestId("compare");
    expect(changes().join("\n")).not.toContain("Only here");
  });

  it("is gone back to as it was published", async () => {
    const host = await tidy(other());
    await versions();
    pressed("Go back to 1.1.0");
    pressed(/^Make /, await screen.findByRole("dialog"));
    await waitFor(() => expect(openVersion()).toBe("v3.0.0"));
    click("save");
    await waitFor(() => expect(host.files.has(`${TIDY}/3.0.0.json`)).toBe(true));
    expect(json(host, `${TIDY}/3.0.0.json`).title).toBe(FLOWS[1]?.title);
  });
});

describe("saving", () => {
  const setVersion = (v: string) =>
    fireEvent.change(screen.getByLabelText("Version"), { target: { value: v } });

  it("refuses a version that is too small for the change, and offers the right one", async () => {
    const host = await tidy();
    await screen.findByTestId("flow-version");
    const before = new Map(host.files);
    setVersion("1.1.2");
    click("save");
    const dialog = await screen.findByRole("dialog");
    expect(textOf(dialog)).toContain("1.1.2");
    expect(textOf(dialog)).toContain("step note was removed or renamed");
    pressed("Cancel", dialog);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(host.files).toEqual(before);
    click("save");
    pressed(/^Raise it to 2\.0\.0/, await screen.findByRole("dialog"));
    // That is what the draft was to begin with, so nothing is left to write.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(host.files).toEqual(before);
    expect(screen.getByLabelText("Version")).toHaveProperty("value", "2.0.0");
  });

  it("measures a new version from the draft before it too", async () => {
    const host = await tidy();
    const next = { ...copy(FLOWS[3]), version: "2.0.1" };
    next.stages = next.stages.slice(0, 1);
    await typeText(written(next));
    click("save");
    pressed(/^Raise it to 3\.0\.0/, await screen.findByRole("dialog"));
    await waitFor(() => expect(host.files.has(`${TIDY}/3.0.0.json`)).toBe(true));
    expect(host.files.has(`${TIDY}/2.0.1.json`)).toBe(false);
    expect(json(host, `${TIDY}/3.0.0.json`).stages).toHaveLength(1);
  });

  it("writes an unpublished version's own file when its version is enough", async () => {
    const host = await tidy();
    setTitle("Tidy more");
    click("save");
    await waitFor(() => expect(json(host, `${TIDY}/2.0.0.json`).title).toBe("Tidy more"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("holds a pack and each of its playbooks to their changes", async () => {
    const host = await craft("one-sheet");
    const next = copy(PACKS[2]);
    next.workflows[0].stages.length = 1;
    next.workflows[0].stages[0].on_pass = "complete";
    await typeText(written(next));
    click("save");
    const dialog = await screen.findByRole("dialog");
    expect(textOf(dialog)).toContain("one-sheet 2.0.0");
    pressed(/^Raise them/, dialog);
    await waitFor(() => expect(host.files.has(`${CRAFT}/2.0.0.json`)).toBe(true));
    expect(json(host, `${CRAFT}/2.0.0.json`).workflows[0].version).toBe("2.0.0");
    expect(host.files.get(`${CRAFT}/1.1.1.json`)).toBe(FILES[`${CRAFT}/1.1.1.json`]);
  });

  it("says the same as the issues when a draft comes before the new version", async () => {
    await craft("album");
    choose("version-select", "1.1.0");
    await waitFor(() => expect(screen.getByTestId("published-note")).toBeTruthy());
    click("new-version");
    await waitFor(() => expect(openVersion()).toContain("1.0.2"));
    // The draft 1.1.1 has another album 1.0.1, so going back to the old one is a new version.
    expect(screen.getByTestId("issues").textContent).not.toContain("keep version");
  });

  it("says when it could not check the version against all of them", async () => {
    const host = seeded({ files: { [`${TIDY}/1.1.2.json`]: "{ not json" } });
    await tidy(host);
    setTitle("Tidy more");
    click("save");
    await waitFor(() => expect(note()).toContain("Saved sample.tidy 2.0.0"));
    expect(note()).toContain("1.1.2");
    expect(note()).toContain("could not be read");
  });
});

describe("the comparison of what is open", () => {
  it("goes on when that is saved", async () => {
    const host = await tidy();
    setTitle("Tidy more");
    await versions("compare");
    choose("compare-after", "open");
    click("save");
    await waitFor(() => expect(json(host, `${TIDY}/2.0.0.json`).title).toBe("Tidy more"));
    await waitFor(() =>
      expect(screen.getByTestId("compare-after")).toHaveProperty("value", "2.0.0"),
    );
    expect(textOf(screen.getByTestId("compare"))).not.toContain("only one version");
    choose("compare-before", "1.1.1");
    expect(changes().join("\n")).toContain("Tidy more");
    click("versions-history");
    pressed("What changed in 2.0.0");
    expect(changes().join("\n")).toContain("Tidy more");
  });

  it("has a playbook's text that does not parse, and says so", async () => {
    await craft("one-sheet");
    await typeText("{ not json");
    await waitFor(() => expect(screen.getByTestId("stale")).toBeTruthy());
    await versions();
    expect(rows()[0]).toBe("open");
    click("versions-compare");
    await screen.findByTestId("compare");
    expect(screen.getByTestId("compare-after")).toHaveProperty("value", "open");
    expect(textOf(screen.getByTestId("verdict"))).toContain("The open text does not parse");
  });

  it("says what the history says of the same two", async () => {
    const reverted = { ...copy(FLOWS[1]), version: "1.1.2" };
    await tidy(seeded({ files: { [`${TIDY}/1.1.2.json`]: written(reverted) } }));
    await versions();
    const said = textOf(row("1.1.2"));
    pressed("What changed in 1.1.2");
    await screen.findByTestId("compare");
    const verdict = textOf(screen.getByTestId("verdict"));
    expect(said.includes("needs a major")).toBe(verdict.includes("a major version"));
    expect(said.includes("needs a minor")).toBe(verdict.includes("a minor version"));
  });
});

describe("a playbook version that two packs give other content", () => {
  it("has a row for each, which says so, and can be compared", async () => {
    const pack = copy(PACKS[2]);
    pack.workflows[0].title = "Sample: fold it otherwise";
    await craft("one-sheet", seeded({ files: { [`${CRAFT}/1.1.1.json`]: written(pack) } }));
    await versions();
    expect(rows()).toHaveLength(3);
    const again = items()[0] as HTMLElement;
    expect(textOf(again)).toContain("1.1.0");
    expect(textOf(again)).toContain("other content");
    pressed(/^What changed/, again);
    await screen.findByTestId("compare");
    expect(changes().join("\n")).toContain("fold it otherwise");
  });
});

describe("what a version needs, when it cannot be relied on", () => {
  it("is never shown as running anywhere", async () => {
    const pack = copy(PACKS[2]);
    pack.workflows[0].requires = { engine: ">=0", gateway: "soon" };
    await craft("one-sheet", seeded({ files: { [`${CRAFT}/1.1.1.json`]: written(pack) } }));
    await versions();
    click("scope-file");
    await waitFor(() => expect(textOf(row("1.1.1"))).toContain("cannot be read"));
    click("versions-releases");
    const table = within(await screen.findByTestId("releases")).getByRole("table");
    const newest = within(table)
      .getAllByRole("row")
      .find((r) => textOf(r).startsWith("1.1.1"));
    expect(newest?.querySelector(".v-cell.runs")).toBeNull();
    expect(textOf(newest as HTMLElement)).toContain("not known");
  });
});

describe("the callers", () => {
  it("that are open and not saved are there too", async () => {
    await open("sample.nightly");
    const text = FILES[`${ROOT}/local/sample.nightly/1.0.0.json`] as string;
    // Its version is published, so the change is in a new one.
    click("new-version");
    await waitFor(() => expect(openVersion()).toBe("v1.0.1"));
    await typeText(text.replace("sample.tidy", "sample.monday").replace('"1.0.0"', '"1.0.1"'));
    click("flow-sample.monday");
    await waitFor(() => expect(idShown()).toBe("sample.monday"));
    await versions("callers");
    const caller = await screen.findByTestId(/^caller-desktop-sample.nightly/);
    expect(textOf(caller)).toContain("not saved");
    expect(textOf(screen.getByTestId("callers"))).not.toContain("No flow");
  });

  it("are never said to be none while something was not read", async () => {
    await open(
      "sample.monday",
      seeded({ files: { [`${ROOT}/local/sample.broken/1.0.0.json`]: "{" } }),
    );
    await versions("callers");
    await waitFor(() =>
      expect(textOf(screen.getByTestId("callers"))).toContain("sample.broken 1.0.0"),
    );
    expect(textOf(screen.getByTestId("callers"))).not.toContain("No flow");
    expect(textOf(screen.getByTestId("callers"))).toContain("not everything could be read");
  });

  it("may be missing while nobody knows what is on origin/main", async () => {
    await open("sample.monday", seeded({ published: null }));
    await versions("callers");
    await waitFor(() =>
      expect(textOf(screen.getByTestId("callers"))).toContain("only on origin/main"),
    );
    expect(textOf(screen.getByTestId("callers"))).not.toContain("No flow");
  });

  it("are written to no other checkout than the one they were read in", async () => {
    const files = Object.fromEntries(
      Object.entries(versionsSeed().files)
        .filter(([p]) => p.endsWith("/flows.json") || p.includes("/sample.monday/"))
        .map(([p, t]) => [p.replace(ROOT, "/other"), t]),
    );
    const host = await tidy(seeded({ files }));
    await versions("callers");
    const caller = await screen.findByTestId("caller-desktop-sample.digest");
    const go = host.hold("readFlow");
    pressed(/new version/i, caller);
    host.next.folder = "/other";
    click("change-flows");
    await waitFor(() => expect(screen.getByTestId("flows-path").textContent).toBe("/other"));
    await screen.findByTestId("flow-sample.monday");
    const before = new Map(host.files);
    go();
    await waitFor(() => expect(note()).toContain("sample.digest"));
    expect(screen.queryByTestId("flow-sample.digest")).toBeNull();
    expect(host.files).toEqual(before);
  });

  it("do not take the place of what was opened meanwhile", async () => {
    const host = await tidy();
    await versions("callers");
    const caller = await screen.findByTestId("caller-desktop-sample.digest");
    const go = host.hold("readFlow");
    pressed(/new version/i, caller);
    click("flow-sample.nightly");
    await waitFor(() => expect(idShown()).toBe("sample.nightly"));
    go();
    await waitFor(() => expect(note()).toContain("sample.digest 1.1.1"));
    expect(idShown()).toBe("sample.nightly");
  });

  it("of a playbook get a version and a note of their own with the new range", async () => {
    const host = await craft("one-sheet");
    const next = copy(PACKS[2]);
    next.version = "2.0.0";
    Object.assign(next.workflows[0], { version: "2.0.0", changelog: "Only folds" });
    next.workflows[0].stages.length = 1;
    next.workflows[0].stages[0].on_pass = "complete";
    await typeText(written(next));
    await versions("callers");
    pressed("Change to ^2.0.0", await screen.findByTestId("caller-lite-craft-pack"));
    click("save");
    await waitFor(() => expect(host.files.has(`${CRAFT}/2.0.0.json`)).toBe(true));
    const [, album] = json(host, `${CRAFT}/2.0.0.json`).workflows;
    expect(album.stages[1].spawn[0].version).toBe("^2.0.0");
    expect(album.version).not.toBe("1.0.1");
    expect(album.changelog).toContain("one-sheet 2.0.0");
  });
});

describe("a rollback", () => {
  it("that is cancelled opens nothing, however late the answer is", async () => {
    const host = await tidy();
    await versions();
    pressed("Go back to 1.1.0");
    const dialog = await screen.findByRole("dialog");
    const go = host.hold("flowPath");
    pressed("Make 3.0.0", dialog);
    pressed("Cancel", dialog);
    go();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(openVersion()).toBe("v2.0.0");
    click("tab-json");
    expect(textOf(screen.getByTestId("version-select"))).not.toContain("3.0.0");
  });

  it("works out the version once, not at each key of its note", async () => {
    const stamp = vi.mocked(core.rollback);
    stamp.mockClear();
    await tidy();
    await versions();
    pressed("Go back to 1.1.0");
    const dialog = await screen.findByRole("dialog");
    const before = stamp.mock.calls.length;
    expect(before).toBeGreaterThan(0);
    const field = within(dialog).getByLabelText("Changelog note");
    for (const value of ["R", "Re", "Rec"]) fireEvent.change(field, { target: { value } });
    expect(stamp.mock.calls.length).toBe(before);
    pressed("Make 3.0.0", dialog);
    await waitFor(() => expect(openVersion()).toBe("v3.0.0"));
    click("tab-json");
    expect(document.querySelector(".cm-editor")?.textContent).toContain('"changelog": "Rec"');
  });

  it("takes the focus, keeps it and closes with Escape, with no note to write too", async () => {
    await tidy();
    await versions();
    const button = screen.getByRole("button", { name: "Go back to 1.0.0" });
    button.focus();
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    const all = within(dialog).getAllByRole("button");
    (all.at(-1) as HTMLElement).focus();
    fireEvent.keyDown(all.at(-1) as HTMLElement, { key: "Tab" });
    expect(document.activeElement).toBe(all[0]);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(button);
  });
});

describe("the shortcuts of the editor", () => {
  it("leave the open flow alone while the Versions view is there", async () => {
    await tidy();
    setTitle("Tidy more");
    click("step-item-scan");
    await versions("compare");
    const change = screen.getAllByRole("button", { name: /Step note was removed/ })[0]!;
    change.focus();
    fireEvent.click(change);
    fireEvent.keyDown(change, { key: "Delete" });
    fireEvent.keyDown(change, { key: "Backspace" });
    fireEvent.keyDown(change, { key: "z", ctrlKey: true });
    fireEvent.keyDown(change, { key: "z", metaKey: true });
    click("tab-json");
    expect(screen.getByTestId("step-item-scan")).toBeTruthy();
    expect(document.querySelector(".cm-editor")?.textContent).toContain("Tidy more");
  });
});

describe("the list of flows", () => {
  it("says in a badge of its own what is not published", async () => {
    await tidy();
    const item = screen.getByTestId("flow-sample.tidy");
    const badge = within(item).getByTestId("flow-state");
    expect(textOf(badge)).toBe("not published");
    expect(within(screen.getByTestId("flow-sample.monday")).queryByTestId("flow-state")).toBeNull();
  });
});

describe("a run that is going", () => {
  async function going() {
    const host = seeded({
      settings: { flows: ROOT, checkouts: { desktop: "/m/desktop" } },
      files: { "/m/desktop/crates/tamma-workflows/Cargo.toml": "" },
    });
    await tidy(host);
    fireEvent.change(screen.getByTestId("engine"), { target: { value: "2" } });
    click("side-run");
    await screen.findByTestId("mode-sandbox");
    click("mode-sandbox");
    click("run-steps");
    await waitFor(() => expect(screen.getByTestId("run-status").textContent).toBe("Paused"));
    return host;
  }
  const chip = () => screen.getByTestId("run-going");

  it("is shown in the Versions view, where it can be stopped", async () => {
    const host = await going();
    expect(screen.queryByTestId("run-going")).toBeNull();
    await versions();
    expect(textOf(chip())).toContain("sample.tidy");
    expect(screen.queryByTestId("graph-simulated")).toBeNull();
    click("versions-compare");
    await screen.findByTestId("graph-diff");
    expect(document.querySelector(".graph.diff .breakpoint, .graph.diff .run-mark")).toBeNull();
    pressed("Stop", chip());
    await waitFor(() => expect(host.runner.alive).toBe(0));
    await waitFor(() => expect(screen.queryByTestId("run-going")).toBeNull());
  });

  it("stays what it is while another version, a rollback or a caller opens", async () => {
    const host = await going();
    await versions();
    pressed("Open 1.1.0");
    await waitFor(() => expect(openVersion()).toBe("v1.1.0"));
    await screen.findByTestId("history");
    expect(host.runner.alive).toBe(1);
    expect(textOf(chip())).toContain("2.0.0");
    pressed("Go back to 1.1.0");
    pressed(/^Make /, await screen.findByRole("dialog"));
    await waitFor(() => expect(openVersion()).toBe("v3.0.0"));
    expect(textOf(chip())).toContain("2.0.0");
    click("versions-callers");
    pressed(/new version/i, await screen.findByTestId("caller-desktop-sample.digest"));
    await waitFor(() => expect(idShown()).toBe("sample.digest"));
    expect(textOf(chip())).toContain("sample.tidy");
    expect(host.runner.alive).toBe(1);
    pressed(/^Show/, chip());
    // The Run panel has it, though another flow is open, and can stop it.
    expect(screen.getByTestId("run-status").textContent).toBe("Paused");
    expect(screen.getByTestId("run-misfit").textContent).toContain("sample.tidy");
    click("order-abort");
    await waitFor(() => expect(host.runner.alive).toBe(0));
  });
});
