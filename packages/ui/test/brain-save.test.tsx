// @vitest-environment jsdom
/** Brain's files as the app saves them: Elsa's number is right whatever was saved before. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EditorView } from "@codemirror/view";
import { checkFlowSet } from "@flow-editor/source-brain";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { MemoryHost } from "../src/memoryHost.ts";
import { sourceOf } from "../src/sources.ts";
import { raiseOf } from "../src/versions.ts";
import { click, fillJsdom, note } from "./flows-app.tsx";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../source-brain/fixtures");
const read = (path: string) => readFileSync(join(fixtures, path), "utf8");
const brain = sourceOf("brain");
const DIR = "/f/brain/sample-build/";
const PUBLISHED = `${DIR}1.0.0.json`;

beforeAll(fillJsdom);
afterEach(() => {
  cleanup();
  alsoPublished = [];
});

/** The versions that are published, besides 1.0.0. */
let alsoPublished: readonly string[] = [];
async function start(): Promise<MemoryHost> {
  const host = new MemoryHost({
    settings: { flows: "/f", checkouts: { brain: "/m/tamma" } },
    files: {
      "/f/flows.json": JSON.stringify({ layout_version: 1, sources: { brain: { path: "brain" } } }),
      ...Object.fromEntries(
        ["sample-build/1.0.0", "sample-build/1.1.0", "sample-check/1.0.0"].map((f) => [
          `/f/brain/${f}.json`,
          read(`flows/${f}.json`),
        ]),
      ),
      ...Object.fromEntries(
        brain.contractFiles.map((name) => [`/m/tamma/${name}`, read(`checkout/${name}`)]),
      ),
    },
    published: [PUBLISHED, "/f/brain/sample-check/1.0.0.json", ...alsoPublished],
  });
  render(<App host={host} initialTab="json" />);
  click("source-brain");
  fireEvent.click(await screen.findByTestId("flow-sample-build"));
  await shows("1.1.0");
  return host;
}

const shows = (version: string) =>
  waitFor(() => expect(screen.getByTestId("flow-version").textContent).toBe(`v${version}`));
const edit = (change: (text: string) => string) =>
  act(() => {
    const view = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
    const now = view.state.doc.toString();
    const next = change(now);
    expect(next).not.toBe(now);
    view.dispatch({ changes: { from: 0, to: now.length, insert: next } });
  });
const name = (to: string) => edit((t) => t.replace(/"name": "[^"]*"/, `"name": "${to}"`));
const go = async (version: string) => {
  fireEvent.change(screen.getByTestId("version-select"), { target: { value: version } });
  await shows(version);
};
const save = async (as: string) => {
  click("save");
  await waitFor(() => expect(note()).toContain(`Saved sample-build ${as}`));
};
const saved = (host: MemoryHost) =>
  [...host.files]
    .filter(([path]) => path.startsWith(DIR))
    .map(([path, text]) => ({ path, text, doc: JSON.parse(text) }));
/** Elsa's number of each version there is, when the whole history holds. */
function numbers(host: MemoryHost): Record<string, number> {
  const files = saved(host);
  const published = files.filter((f) => [PUBLISHED, ...alsoPublished].includes(f.path));
  expect(checkFlowSet(files, { complete: true, published })).toEqual([]);
  // What is published stays as it is.
  for (const { path, text } of published) {
    expect(text).toBe(read(`flows/${path.slice("/f/brain/".length)}`));
  }
  return Object.fromEntries(
    files.map((f) => [f.doc.customProperties["tamma:flowVersion"], f.doc.version]),
  );
}
const fileOf = (v: string) => `${DIR}${v}.json`;

describe("Elsa's number of a file the app saves", () => {
  it("counts the draft it was raised from, which stays where it is", async () => {
    const host = await start();
    edit((t) => t.replaceAll('"Pick"', '"Choose"'));
    expect((await screen.findByTestId("raise-note")).textContent).toContain("2.0.0");
    click("raise");
    await save("2.0.0");
    expect(host.files.has(fileOf("1.1.0"))).toBe(true);
    expect(numbers(host)).toEqual({ "1.0.0": 1, "1.1.0": 2, "2.0.0": 3 });
  });

  it("is right when it is raised twice before it is saved", async () => {
    const host = await start();
    edit((t) => t.replace('"engine": ">=1"', '"engine": ">=2"').replace(/"1\.1\.0"/, '"1.0.1"'));
    await screen.findByTestId("raise-note");
    click("raise");
    edit((t) => t.replaceAll('"Pick"', '"Choose"'));
    await screen.findByTestId("raise-note");
    click("raise");
    await waitFor(() => expect(screen.queryByTestId("raise-note")).toBeNull());
    await save("2.0.0");
    expect(numbers(host)).toEqual({ "1.0.0": 1, "1.1.0": 2, "2.0.0": 3 });
  });

  /** Two new versions of a published one, neither of them saved. */
  async function two(): Promise<MemoryHost> {
    alsoPublished = [fileOf("1.1.0")];
    const host = await start();
    click("new-version");
    await shows("1.1.1");
    name("First");
    await go("1.1.0");
    click("new-version");
    await shows("1.1.2");
    name("Second");
    return host;
  }

  it("is right for two unsaved versions, saved in their order", async () => {
    const host = await two();
    await go("1.1.1");
    await save("1.1.1");
    expect(numbers(host)).toEqual({ "1.0.0": 1, "1.1.0": 2, "1.1.1": 3 });
    await go("1.1.2");
    await save("1.1.2");
    expect(numbers(host)).toEqual({ "1.0.0": 1, "1.1.0": 2, "1.1.1": 3, "1.1.2": 4 });
  });

  it("is right when the later one is saved first: the other comes after it", async () => {
    const host = await two();
    await save("1.1.2");
    expect(numbers(host)).toEqual({ "1.0.0": 1, "1.1.0": 2, "1.1.2": 3 });
    await go("1.1.1");
    click("save");
    // Below 1.1.2 it would take that file's place in the history.
    fireEvent.click(await screen.findByText("Raise it to 1.1.3 and save"));
    await waitFor(() => expect(note()).toContain("Saved sample-build 1.1.3"));
    expect(numbers(host)).toEqual({ "1.0.0": 1, "1.1.0": 2, "1.1.2": 3, "1.1.3": 4 });
  });

  it("is right when both are saved at once: the second waits for the first", async () => {
    const host = await two();
    const write = host.writeFlow.bind(host);
    let going = 0;
    let most = 0;
    let open = () => {};
    const gate = new Promise<void>((r) => {
      open = r;
    });
    host.writeFlow = async (...args) => {
      most = Math.max(most, ++going);
      await gate;
      return write(...args).finally(() => going--);
    };
    await go("1.1.1");
    click("save");
    await go("1.1.2");
    click("save");
    await act(async () => {
      for (let i = 0; i < 50; i++) await Promise.resolve();
      open();
    });
    await waitFor(() => expect(host.files.has(fileOf("1.1.2"))).toBe(true));
    expect(most).toBe(1);
    expect(numbers(host)).toEqual({ "1.0.0": 1, "1.1.0": 2, "1.1.1": 3, "1.1.2": 4 });
  });

  it("is counted again when a file came in from outside just before the write", async () => {
    alsoPublished = [fileOf("1.1.0")];
    const host = await start();
    click("new-version");
    await shows("1.1.1");
    edit((t) => t.replace('"tamma:flowVersion": "1.1.1"', '"tamma:flowVersion": "1.2.0"'));
    name("Ours");
    const write = host.writeFlow.bind(host);
    const theirs = read("flows/sample-build/1.1.0.json")
      .replace('"tamma:flowVersion": "1.1.0"', '"tamma:flowVersion": "1.1.1"')
      .replace('"name": "Sample Build"', '"name": "Theirs"')
      .replace(/^ {2}"version": 2,$/m, '  "version": 3,');
    let writes = 0;
    host.writeFlow = (...args) => {
      if (++writes === 1) host.files.set(fileOf("1.1.1"), theirs);
      return write(...args);
    };
    await save("1.2.0");
    expect(writes).toBe(2);
    expect(numbers(host)).toEqual({ "1.0.0": 1, "1.1.0": 2, "1.1.1": 3, "1.2.0": 4 });
  });

  it("says so when the folder never holds still", async () => {
    const host = await start();
    name("Again");
    let n = 0;
    const write = host.writeFlow.bind(host);
    host.writeFlow = (...args) => {
      host.files.set(`${DIR}9.0.${++n}.json`, read("flows/sample-build/1.1.0.json"));
      return write(...args);
    };
    click("save");
    await waitFor(() => expect(note()).toContain("Not saved"));
    expect(note()).toContain("keeps changing");
    expect(n).toBeLessThan(10);
    // It is this flow's failure: saving it at last says so in its place.
    host.writeFlow = write;
    click("save");
    await waitFor(() => expect(note()).toContain("Saved sample-build"));
    expect(document.body.textContent).not.toContain("keeps changing");
  });

  it("is put right when the file is saved again in its place", async () => {
    const host = await start();
    edit((t) => t.replace(/^ {2}"version": 2,$/m, '  "version": 7,'));
    name("Again");
    await save("1.1.0");
    expect(numbers(host)).toEqual({ "1.0.0": 1, "1.1.0": 2 });
  });
});

it("a version that other sources put below a saved one stays there", async () => {
  const { adapter, catalog } = sourceOf("desktop").contract!([]);
  const own = adapter(0);
  const text = readFileSync(
    join(fixtures, "../../source-desktop/fixtures/flows/sample.repos.list/1.0.0.json"),
    "utf8",
  );
  const doc = (version: string, title: string) => ({
    ...(own.parse(text).doc as object),
    version,
    title,
  });
  const files = [
    { version: "1.0.0", published: true, doc: doc("1.0.0", "One"), path: "/1.0.0.json" },
    { version: "1.0.2", published: false, doc: doc("1.0.2", "Two"), path: "/1.0.2.json" },
  ];
  const at = { path: "/1.0.1.json", version: "1.0.1" };
  expect(raiseOf(own.versions!, doc("1.0.1", "Three"), at, { files, catalog })).toBeNull();
});
