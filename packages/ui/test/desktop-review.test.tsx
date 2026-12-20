// @vitest-environment jsdom
// What the review of the Desktop checks found (#26), in the window.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  click,
  fillJsdom,
  flow,
  flowText,
  json,
  LOCAL,
  note,
  open,
  ROOT,
  saveButton,
  seeded,
  setTitle,
  start,
} from "./flows-app.tsx";
import { typeText, written } from "./versions-app.tsx";

const here = dirname(fileURLToPath(import.meta.url));
const DESKTOP = "/m/desktop";
const contract = JSON.parse(
  readFileSync(join(here, "../../source-desktop/contract/action-catalog.stub.json"), "utf8"),
);
Object.assign(contract, { definitionFormat: 1, built_in: ["sample.core"] });
const V2 = `${ROOT}/local/sample.two`;
const two = (version = "1.0.0") =>
  JSON.stringify({ format: 2, changelog: "First.", ...JSON.parse(flow("sample.two", version)) });

/** A flows checkout, next to a Desktop one whose catalog has only format 1. */
const host = (files: Record<string, string> = {}, published: string[] = []) =>
  seeded({
    settings: { flows: ROOT, checkouts: { desktop: DESKTOP } },
    published: [`${LOCAL}/1.0.0.json`, ...published],
    files: {
      [`${DESKTOP}/crates/tamma-workflows/flows/flow-catalog.v1.json`]: JSON.stringify(contract),
      ...files,
    },
  });
const error = () => screen.queryByRole("alert")?.textContent ?? note();

beforeAll(fillJsdom);
afterEach(cleanup);

describe("a flow of format 2 on a checkout of format 1", () => {
  const files = { [`${V2}/1.0.0.json`]: two() };

  it("is read-only in the form and the graph, with one reason, and its JSON can be edited", async () => {
    await start(host(files));
    await open("sample.two");
    const inspector = screen.getByTestId("inspector");
    expect(inspector.textContent).toMatch(/format 2.*format 1.*JSON/);
    expect(inspector.querySelector("fieldset.inspector-body")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("add-step")).toHaveProperty("disabled", true);
    click("tab-graph");
    await waitFor(() => expect(document.querySelector(".react-flow__node")).toBeTruthy());
    expect(document.querySelector(".port-button")).toBeNull();
    click("tab-json");
    const { EditorView } = await import("@codemirror/view");
    const view = EditorView.findFromDOM(document.querySelector(".cm-editor") as HTMLElement)!;
    expect(view.state.readOnly).toBe(false);
  });

  it("has no new version and no copy", async () => {
    const h = host(files, [`${V2}/1.0.0.json`]);
    const before = new Map(h.files);
    await start(h);
    await open("sample.two");
    await waitFor(() => expect(screen.getByTestId("published-note")).toBeTruthy());
    click("new-version");
    await waitFor(() => expect(note()).toMatch(/No new version.*format 2.*format 1/));
    expect(h.files).toEqual(before);
  });

  it("is not imported", async () => {
    const h = host();
    await start(h);
    h.next.importFile = { name: "two.json", text: two() };
    fireEvent.click(screen.getByRole("button", { name: /Import/ }));
    await waitFor(() => expect(note()).toMatch(/format 2.*format 1/));
    expect(screen.queryByTestId("flow-sample.two")).toBeNull();
  });

  it("is not imported when Desktop cannot read it at all, and says why", async () => {
    const h = host();
    await start(h);
    const deep = `${"[".repeat(130)}${"]".repeat(130)}`;
    h.next.importFile = { name: "two.json", text: two().replace(/}\s*$/, `,"x":${deep}}`) };
    fireEvent.click(screen.getByRole("button", { name: /Import/ }));
    await waitFor(() => expect(note()).toMatch(/^Not imported: .*nested more than 127/));
    expect(screen.queryByTestId("flow-sample.two")).toBeNull();
  });
});

describe("an id Desktop does not load", () => {
  it.each([
    ["sample", /needs a dot/],
    ["sample.core", /built into Tamma/],
  ])("%s is not imported", async (id, why) => {
    const h = host();
    await start(h);
    h.next.importFile = { name: "new.json", text: flow(id) };
    fireEvent.click(screen.getByRole("button", { name: /Import/ }));
    await waitFor(() => expect(note()).toMatch(why));
    expect(screen.queryByTestId(`flow-${id}`)).toBeNull();
  });
});

describe("saving what Desktop refuses", () => {
  const wrong = flowText
    .replace('"id": "sample.repos.list"', '"id": "sample.wip"')
    .replace('"max_depth": 1', '"max_depth": 9');
  const WIP = `${ROOT}/local/sample.wip/1.0.0.json`;

  it("saves it, and says plainly how many problems are left", async () => {
    const h = host({ [WIP]: wrong });
    await start(h);
    await open("sample.wip");
    setTitle("Not done yet");
    fireEvent.click(saveButton());
    await waitFor(() => expect(json(h, WIP).title).toBe("Not done yet"));
    await waitFor(() =>
      expect(note()).toMatch(
        /^Saved sample\.wip 1\.0\.0\. Desktop can't run this flow until 1 problem is fixed\.\W*$/,
      ),
    );
    expect(screen.getByTestId("note").className).not.toContain("ok");
  });

  it.each([
    ["an id built into Desktop", { id: "sample.core" }, /built into Tamma/],
    ["an id with no dot", { id: "sample" }, /needs a dot/],
    ["format 2, at another version", { format: 2, version: "1.1.0" }, /format 2.*format 1/],
  ])("makes no new file of it: %s", async (_, change, why) => {
    const h = host({ [WIP]: flow("sample.wip") });
    const before = new Map(h.files);
    await start(h);
    await open("sample.wip");
    await typeText(written({ ...json(h, WIP), ...change }));
    fireEvent.click(saveButton());
    await waitFor(() => expect(error()).toMatch(why));
    expect(error()).toMatch(/^Not saved, sample\.wip 1\.0\.0: /);
    expect(h.files).toEqual(before);
  });

  it("still saves the file that is being worked on, of format 2", async () => {
    const h = host({ [`${V2}/1.0.0.json`]: two() });
    await start(h);
    await open("sample.two");
    await typeText(written({ ...JSON.parse(two()), title: "Changed" }));
    fireEvent.click(saveButton());
    await waitFor(() => expect(json(h, `${V2}/1.0.0.json`).title).toBe("Changed"));
  });

  it("is not saved when no version can be high enough for the change, and says why", async () => {
    const BIG = `${ROOT}/local/sample.big`;
    const at = (v: string) => `${BIG}/${v}.json`;
    const h = host(
      {
        [at("4294967295.0.0")]: flow("sample.big", "4294967295.0.0"),
        [at("4294967295.0.1")]: flow("sample.big", "4294967295.0.1"),
      },
      [at("4294967295.0.0")],
    );
    const before = new Map(h.files);
    await start(h);
    await open("sample.big");
    const doc = json(h, at("4294967295.0.1"));
    doc.stages.pop();
    await typeText(written(doc));
    fireEvent.click(saveButton());
    await waitFor(() => expect(error()).toMatch(/^Not saved, .*no version after 4294967295/));
    expect(h.files).toEqual(before);
  });

  it("says nothing more when all is well", async () => {
    const h = host({ [WIP]: flow("sample.wip") });
    await start(h);
    await open("sample.wip");
    setTitle("Done");
    fireEvent.click(saveButton());
    await waitFor(() => expect(note()).toMatch(/^Saved sample\.wip 1\.0\.0\W*$/));
  });

  it("never goes back to it", async () => {
    const h = host({ [WIP]: wrong, [WIP.replace("1.0.0", "2.0.0")]: flow("sample.wip", "2.0.0") }, [
      WIP,
      WIP.replace("1.0.0", "2.0.0"),
    ]);
    const before = new Map(h.files);
    await start(h);
    await open("sample.wip");
    click("tab-versions");
    const row = (await screen.findByTestId("history")).querySelector('[data-version="1.0.0"]');
    fireEvent.click(within(row as HTMLElement).getByRole("button", { name: /go back/i }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(
      /cannot go back.*Max depth of step scan, 9, is above what the app allows, 6/,
    );
    expect(within(dialog).getByRole("button", { name: /Make/ })).toHaveProperty("disabled", true);
    expect(h.files).toEqual(before);
  });
});

describe("an earlier draft that changes", () => {
  it("is offered the number that the draft after it allows", async () => {
    const dir = `${ROOT}/local/sample.one`;
    const without = JSON.parse(flow("sample.one", "1.1.0"));
    const extra = { ...without.stages[2], stage_id: "again" };
    const first = JSON.stringify({ ...without, stages: [...without.stages, extra] });
    const second = JSON.stringify({ ...JSON.parse(first), version: "1.1.1", title: "Other" });
    const h = host({ [`${dir}/1.1.0.json`]: first, [`${dir}/1.1.1.json`]: second });
    await start(h);
    await open("sample.one");
    fireEvent.change(screen.getByTestId("version-select"), { target: { value: "1.1.0" } });
    await waitFor(() => expect(screen.getByLabelText("Version")).toHaveProperty("value", "1.1.0"));
    const { typeText } = await import("./versions-app.tsx");
    await typeText(JSON.stringify(without));
    await waitFor(() => expect(screen.getByTestId("issues").textContent).toContain("1.1.1"));
    fireEvent.click(saveButton());
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/2\.0\.0.*1\.1\.1/);
    fireEvent.click(within(dialog).getByRole("button", { name: /^Raise it to 2\.0\.0/ }));
    await waitFor(() => expect(h.files.has(`${dir}/2.0.0.json`)).toBe(true));
    expect(h.files.get(`${dir}/1.1.0.json`)).toBe(first);
  });
});

describe("a byte order mark", () => {
  it("goes with the next edit, as Desktop cannot read one", async () => {
    const file = `${ROOT}/local/sample.wip/1.0.0.json`;
    const h = host({ [file]: `\ufeff${flow("sample.wip")}` });
    await start(h);
    await open("sample.wip");
    expect(error()).not.toContain("JSON does not parse");
    setTitle("Other");
    fireEvent.click(saveButton());
    await waitFor(() => expect(h.files.get(file)?.startsWith("{")).toBe(true));
  });
});
