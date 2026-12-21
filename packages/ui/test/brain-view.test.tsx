// @vitest-environment jsdom
/** Brain's flows in the window: the inspector, and the App on a made-up flows checkout. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FlowNode } from "@flow-editor/core";
import { brainCheckoutContract, createBrainAdapter } from "@flow-editor/source-brain";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { brainSeed, TAMMA } from "../fixtures/brain.ts";
import { App } from "../src/App.tsx";
import { nameWords } from "../src/components/controls.tsx";
import { subtitleOf } from "../src/components/GraphView.tsx";
import { Inspector } from "../src/components/Inspector.tsx";
import { MemoryHost } from "../src/memoryHost.ts";
import { sourceOf } from "../src/sources.ts";
import { EditorStore } from "../src/store.ts";
import { LAYOUT, ROOT } from "./flows-app.tsx";
import { inSettings, settingText } from "./in-settings.ts";
import { click, openVersion, pressed, textOf, versions } from "./versions-app.tsx";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../source-brain/fixtures");
const read = (path: string) => readFileSync(join(fixtures, path), "utf8");
const BUILD = `${ROOT}/brain/sample-build`;
const CHECK = `${ROOT}/brain/sample-check`;

beforeAll(() => {
  // What jsdom lacks and the app uses.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

/** An input is named in words, such as "Max steps" for `maxSteps`; other fields are as they are. */
const named = (label: string) => (/^[a-z]+[A-Z]/.test(label) ? nameWords(label) : label);
const value = (label: string) => (screen.getByLabelText(named(label)) as HTMLInputElement).value;
const set = (label: string, to: string) =>
  fireEvent.change(screen.getByLabelText(named(label)), { target: { value: to } });

/** What the catalog says `maxSteps` is. */
const STEPS = "Steps before the run halts";

describe("the inspector of a Brain flow", () => {
  type Doc = ReturnType<ReturnType<typeof createBrainAdapter>["parse"]>["doc"];
  function setup(select: string | null, text = read("flows/sample-build/1.1.0.json")) {
    const files = sourceOf("brain").contractFiles.map((name) => ({
      state: "present" as const,
      name,
      text: read(`checkout/${name}`),
    }));
    const { catalog, errors } = brainCheckoutContract(files);
    const store = new EditorStore({
      adapter: createBrainAdapter(catalog, errors),
      catalog,
      knownFlows: new Map([["sample-check", ["1.0.0"]]]),
    });
    store.open({ path: "/c/x.json", text });
    if (select) store.select(select);
    render(<Inspector store={store} catalog={catalog} />);
    const doc = () => store.getState().doc as NonNullable<Doc>;
    const step = (id: string) =>
      doc().root.activities.find((a) => a.id === id) as unknown as Record<string, unknown>;
    const leads = (from: string) =>
      doc()
        .root.connections.filter((c) => c.source.activity === from)
        .map((c) => `${c.source.port ?? "Done"}>${c.target.activity}`);
    return { store, doc, step, leads };
  }

  it("shows the flow's own fields, and none of Desktop's", () => {
    const { doc } = setup(null);
    expect(value("Name")).toBe("Sample Build");
    expect(value("Version")).toBe("1.1.0");
    expect(value("Elsa version")).toBe("2");
    expect(textOf(screen.getByTestId("needs"))).toContain("Engine: has >=1, needs >=1");
    for (const none of ["Triggers", "Parameters", "Limits"]) {
      expect(screen.queryByText(none)).toBeNull();
    }
    set("Name", "Another name");
    expect(doc()).toMatchObject({ name: "Another name", definitionId: "sample-build" });
    expect(doc()).not.toHaveProperty("title");
  });

  it("shows the variable an input is taken from, and takes another, or none", () => {
    const { step } = setup("Record");
    const input = screen.getByLabelText("Result") as HTMLSelectElement;
    expect(input.tagName).toBe("SELECT");
    expect(input.selectedOptions[0]!.textContent).toBe("variable Result");
    set("Result", "answerVariable");
    expect(step("Record").resultJson).toMatchObject({
      expression: { type: "Variable", value: { id: "answerVariable", name: "Answer" } },
    });
    pressed("write out Result");
    expect(step("Record")).not.toHaveProperty("resultJson");
    expect(screen.getByLabelText("Result").tagName).toBe("TEXTAREA");
    set("Result", "{}");
    expect(step("Record").resultJson).toMatchObject({
      expression: { type: "Literal", value: "{}" },
    });
    pressed("take Result from a variable");
    expect(value("Result")).toBe("stateVariable");
  });

  it("names a variable the flow does not declare, rather than another", () => {
    const text = read("flows/sample-build/1.1.0.json").replace(
      '"id": "resultVariable",\n      "name": "Result"',
      '"id": "otherVariable",\n      "name": "Result"',
    );
    setup("Record", text);
    const input = screen.getByLabelText("Result") as HTMLSelectElement;
    expect(input.selectedOptions[0]!.textContent).toBe("variable resultVariable (missing)");
  });

  it("says of a declared variable that it is of another type, not that it is missing", () => {
    const text = read("flows/sample-build/1.1.0.json").replace(
      '"type": "Literal",\n            "value": false',
      '"type": "Variable",\n            "value": { "id": "stateVariable", "name": "State", "typeName": "String" }',
    );
    expect(text).not.toBe(read("flows/sample-build/1.1.0.json"));
    setup("Begin", text);
    const input = screen.getByLabelText("Dry run") as HTMLSelectElement;
    expect(input.selectedOptions[0]!.textContent).toBe("variable State (another type)");
  });

  it("shows a value as the file has it, with the verdict of the check", () => {
    const odd = (name: string, from: string, to: string) => {
      const text = read("flows/sample-build/1.1.0.json");
      const at = text.indexOf(`"${name}": {`);
      const next = text.slice(0, at) + text.slice(at).replace(`"value": ${from}`, `"value": ${to}`);
      expect(next).not.toBe(text);
      cleanup();
      return setup("Begin", next);
    };
    const field = (name: string) => screen.getByLabelText(named(name)) as HTMLInputElement;
    const wrong = (name: string) => field(name).closest(".field")!.className.includes("invalid");
    const issues = (s: ReturnType<typeof setup>) => s.store.getState().issues.map((i) => i.code);

    // A number and a yes may be written as text: the cell reads them.
    let s = odd("maxSteps", "30", '"30"');
    expect(issues(s)).toEqual([]);
    expect([field(STEPS).value, wrong(STEPS)]).toEqual(["30", false]);
    s = odd("dryRun", "false", '"true"');
    expect(issues(s)).toEqual([]);
    expect([field("Dry run").checked, wrong("Dry run")]).toEqual([true, false]);

    // 30.0 is no whole number to the cell.
    s = odd("maxSteps", "30", "30.0");
    expect(issues(s)).toEqual(["bad-params"]);
    expect([field(STEPS).value, wrong(STEPS)]).toEqual(["30.0", true]);
    expect(textOf(field(STEPS).closest(".field")!)).toContain("written plainly");
    set(STEPS, "30");
    expect(issues(s)).toEqual([]);
    expect([field(STEPS).value, wrong(STEPS)]).toEqual(["30", false]);

    // What no field can show is there as JSON.
    s = odd("dryRun", "false", '"perhaps"');
    expect(issues(s)).toEqual(["bad-params"]);
    expect([field("Dry run").value, wrong("Dry run")]).toEqual(['"perhaps"', true]);
  });

  it("offers no variable for an input with a safety bound, or of another type", () => {
    setup("Begin");
    for (const name of [STEPS, "Retries", "Priority", "Dry run"]) {
      expect(screen.queryByRole("button", { name: `take ${name} from a variable` })).toBeNull();
    }
  });

  it("flags a bounded input as the checks do: a low number is the default, and text has a bound too", () => {
    const { store } = setup("Begin");
    const codes = () => store.getState().issues.map((i) => i.code);
    expect(value("Max probes")).toBe("-1");
    expect(codes()).toEqual([]);
    expect(document.querySelectorAll(".loosened")).toHaveLength(0);
    set(STEPS, "101");
    expect(codes()).toEqual(["loosened-floor"]);
    expect(textOf(screen.getByTestId("loosened-maxSteps"))).toContain("100");
    set(STEPS, "100");
    expect(document.querySelectorAll(".loosened")).toHaveLength(0);
    set("compile", "9");
    expect(codes()).toEqual(["loosened-floor"]);
    const row = screen.getByTestId("entry-compile");
    expect(textOf(row.querySelector(".loosened"))).toBe("This must be 0 to 5.");
  });

  it("says in words which numbers outside its bound mean something else", () => {
    setup("Begin");
    // What the hint says besides the name in the file.
    const said = (name: string) =>
      textOf(screen.getByLabelText(name).closest(".field")!.querySelector(".field-hint > div"));
    expect(said("Max probes")).toBe("below 0 means the default");
    expect(said("Wait")).toBe("0 or less means no timeout");
    // Nothing more: its name in the file is only in a tooltip on its title.
    expect(said(STEPS)).toBe("");
    const label = screen.getByLabelText(STEPS).closest(".field")!.querySelector("label");
    expect(label?.getAttribute("title")).toBe("maxSteps");
  });

  it("shows another kind of expression as it is", () => {
    const text = read("flows/sample-build/1.1.0.json").replace(
      '"type": "Literal",\n            "value": "docs"',
      '"type": "Liquid",\n            "value": "{{ State }}"',
    );
    setup("WriteDocs", text);
    expect(value("Task")).toContain('"$expression"');
    expect(value("Task")).toContain("{{ State }}");
  });

  it("routes each outcome a step really has, and says when one leads to several steps", () => {
    const { store, leads } = setup("Split");
    expect(screen.queryByLabelText("on Done")).toBeNull();
    expect(value("on docs")).toBe("WriteDocs");
    set("on docs", "");
    expect(leads("Split")).toEqual(["package>MakePackage"]);
    const shown = () =>
      (screen.getByLabelText("on Run") as HTMLSelectElement).selectedOptions[0]!.textContent;
    act(() => {
      store.select("Pick");
      store.setStepField("Pick", ["on", "Run"], ["RunTask", "AskPerson"]);
    });
    expect(shown()).toBe("RunTask and AskPerson, side by side");
    set("on Run", "");
    expect(shown()).toBe("(nowhere)");
    const options = [...(screen.getByLabelText("on Run") as HTMLSelectElement).options];
    // It ends at its own last step.
    expect(options.map((o) => o.value)).not.toContain("end");
    expect(options.map((o) => o.value)).toContain("End");
  });
});

describe("what a join waits for, in the graph", () => {
  const join = { id: "Meet", kind: "join" } as FlowNode;
  it.each([
    ["WaitAny", "waits for any"],
    ["WaitAll", "waits for all"],
    ["WaitAllActive", "waits for all"],
  ])("is what its mode %s says", (mode, said) => {
    expect(subtitleOf(join, { params: { mode } })).toBe(said);
  });
  it("is what Desktop's mode says, and all when there is none", () => {
    expect(subtitleOf(join, { mode: "any" })).toBe("waits for any");
    expect(subtitleOf(join, {})).toBe("waits for all");
    // Only the run knows.
    expect(subtitleOf(join, { params: { mode: { $variable: "m" } } })).toBe("waits for branches");
  });
});

describe("Brain in the window", () => {
  async function opened(id = "sample-build") {
    const host = new MemoryHost({
      settings: { flows: ROOT, checkouts: { brain: TAMMA } },
      ...brainSeed(ROOT, read),
      files: { [`${ROOT}/flows.json`]: LAYOUT, ...brainSeed(ROOT, read).files },
    });
    render(<App host={host} initialTab="json" />);
    fireEvent.click(await screen.findByTestId("source-brain"));
    fireEvent.click(await screen.findByTestId(`flow-${id}`));
    await waitFor(() => expect(textOf(screen.getByTestId("flow-id"))).toBe(id));
    return host;
  }

  it("lists and opens its flows, with the tooling of a tamma folder", async () => {
    await opened();
    expect(screen.getByTestId("flow-sample-check")).toBeTruthy();
    expect(openVersion()).toBe("v1.1.0");
    expect(screen.queryByTestId("contract-error")).toBeNull();
    expect(settingText("product-path")).toBe(TAMMA);
    expect(settingText("place")).toBe("Brain flows are read from brain.");
    expect(inSettings((d) => within(d).queryByTestId("own-copies"))).toBeNull();
    expect(textOf(screen.getByTestId("issue-counts"))).toBe("0 errors · 0 warnings");
  });

  it("names both copies in use when one contract file is broken and its partner is fine", async () => {
    const host = new MemoryHost({
      settings: { flows: ROOT, checkouts: { brain: TAMMA } },
      ...brainSeed(ROOT, read),
      files: { [`${ROOT}/flows.json`]: LAYOUT, ...brainSeed(ROOT, read).files },
    });
    const schema = sourceOf("brain").contractFiles.find((f) => f.includes("schema"))!;
    const catalog = sourceOf("brain").contractFiles.find((f) => f.includes("catalog"))!;
    host.files.set(`${TAMMA}/${schema}`, "{");
    render(<App host={host} initialTab="json" />);
    fireEvent.click(await screen.findByTestId("source-brain"));
    const said = await waitFor(() => textOf(screen.getByTestId("contract-error")));
    expect(said).toContain(`Can't read ${schema}`);
    expect(said).toMatch(
      new RegExp(`checked against the editor's own copies of ${schema} and ${catalog}\\.`),
    );
  });

  it("saves an edit to the file that is not published, changing that line only", async () => {
    const host = await opened();
    const before = host.files.get(`${BUILD}/1.1.0.json`)!.split("\n");
    fireEvent.click(screen.getByTestId("step-item-Begin"));
    set(STEPS, "50");
    click("save");
    await waitFor(() => expect(textOf(screen.getByTestId("note"))).toContain("Saved sample-build"));
    const after = host.files.get(`${BUILD}/1.1.0.json`)!.split("\n");
    expect(after.filter((l, i) => l !== before[i])).toEqual(['            "value": 50']);
  });

  it("goes on from a published version as a new one, with Elsa's number, and updates its caller", async () => {
    const host = await opened("sample-check");
    expect(screen.getByTestId("published-note")).toBeTruthy();
    click("new-version");
    await waitFor(() => expect(openVersion()).toBe("v1.0.1"));
    // Without a step that others may wait for, it breaks its callers.
    fireEvent.click(screen.getByTestId("step-item-Same"));
    pressed("Remove step");
    click("save");
    fireEvent.click(await screen.findByRole("button", { name: "Raise it to 2.0.0 and save" }));
    const path = `${CHECK}/2.0.0.json`;
    await waitFor(() => expect(host.files.has(path)).toBe(true));
    expect(JSON.parse(host.files.get(path)!)).toMatchObject({
      version: 2,
      customProperties: { "tamma:flowVersion": "2.0.0" },
    });

    await versions("callers");
    const caller = await screen.findByTestId("caller-brain-sample-build");
    expect(textOf(caller)).toContain("^1.0.0");
    expect(textOf(caller)).toContain("Left behind");
    fireEvent.click(within(caller).getByRole("button"));
    await waitFor(() => expect(textOf(screen.getByTestId("flow-id"))).toBe("sample-build"));
    click("save");
    await waitFor(() => expect(host.files.has(`${BUILD}/1.2.0.json`)).toBe(true));
    expect(JSON.parse(host.files.get(`${BUILD}/1.2.0.json`)!)).toMatchObject({
      version: 3,
      requires: { flows: { "sample-check": "^2.0.0" } },
    });
  });

  it("says that it cannot run them yet", async () => {
    await opened();
    click("side-run");
    expect(textOf(await screen.findByTestId("no-runner"))).toContain("brain");
  });
});
