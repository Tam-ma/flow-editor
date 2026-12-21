// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type DesktopDoc,
  desktopAdapter,
  desktopCatalog,
  desktopContract,
} from "@flow-editor/source-desktop";
import { liteAdapter, pinnedCatalog } from "@flow-editor/source-lite";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  checkout,
  flow,
  catalog as sampleCatalog,
} from "../../source-desktop/test/desktop/catalog.ts";
import { Inspector } from "../src/components/Inspector.tsx";
import { EditorStore } from "../src/store.ts";

// jsdom replaces URL, so build the path from this file's own path.
const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) =>
  readFileSync(join(here, "../../source-desktop/fixtures/flows", name), "utf8");
const listing = fixture("sample.repos.list/1.0.0.json");
const sample = fixture("sample.review/1.2.0.json");

function setup(
  text = listing,
  select: string | null = null,
  engine?: number,
  catalog = desktopCatalog,
) {
  const store = new EditorStore({
    adapter: desktopAdapter,
    catalog,
    knownFlows: new Map([["sample.repos.list", ["1.0.0"]]]),
    ...(engine ? { engine } : {}),
  });
  store.open({ path: "/c/x.json", text });
  if (select) store.select(select);
  render(<Inspector store={store} catalog={catalog} flowIds={["sample.repos.list"]} />);
  const doc = () => store.getState().doc as DesktopDoc;
  const stage = (id: string) =>
    doc().stages.find((s) => s.stage_id === id) as unknown as Record<string, unknown> & {
      params: Record<string, unknown>;
    };
  return { store, doc, stage };
}

/** Picks an action from the list its button opens. */
const pick = (label: string, id: string) => {
  fireEvent.click(screen.getByLabelText(label));
  fireEvent.click(screen.getByTestId(`action-step:${id}`));
};

beforeAll(() => {
  // What jsdom lacks and the condition box uses.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(cleanup);

describe("the step inspector", () => {
  it("shows a whole number as the file writes it, and writes it plainly when set", () => {
    const { store, stage } = setup(listing.replace('"max_depth": 1', '"max_depth": 1.0'), "scan");
    const box = screen.getByLabelText("Max depth");
    expect(box).toHaveProperty("value", "1.0");
    expect(store.getState().issues.map((i) => i.code)).toEqual(["bad-params"]);
    fireEvent.change(box, { target: { value: "1" } });
    expect(store.getState().text).toContain('"max_depth": 1,');
    expect(stage("scan").params.max_depth).toBe(1);
    expect(store.getState().issues).toEqual([]);
  });

  it("shows the step's id, kind and action", () => {
    setup(listing, "scan");
    expect(screen.getByLabelText("Id")).toHaveProperty("value", "scan");
    expect(screen.getByTestId("step-kind").textContent).toMatch(/action/i);
    expect(screen.getByLabelText("Action")).toHaveProperty("value", "repos.find");
  });

  it("names each input in words, with the name the flow's JSON has only in a tooltip", () => {
    setup(listing, "scan");
    const field = screen.getByLabelText("Max depth").closest(".field") as HTMLElement;
    expect(field.textContent).not.toContain("max_depth");
    expect(field.querySelector("label")?.getAttribute("title")).toBe("max_depth");
    expect(screen.queryByLabelText("max_depth")).toBeNull();
  });

  it("generates a typed form from the action's inputs", () => {
    setup(listing, "scan");
    expect(screen.getByLabelText("Max depth").getAttribute("inputmode")).toBe("decimal");
    expect(screen.getByLabelText("Descend into repos")).toHaveProperty("type", "checkbox");
    expect(screen.getByLabelText("Skip case").tagName).toBe("SELECT");
    expect(screen.getByLabelText("Roots").tagName).toBe("TEXTAREA");
  });

  it("finds inputs behind local references, and starts them from values they take", () => {
    const catalog = structuredClone(desktopCatalog);
    const find = catalog.actions[0]!;
    const { properties, required } = find.inputs as Record<string, unknown>;
    find.inputs = {
      $ref: "#/$defs/Find",
      $defs: {
        Depth: { type: "integer", minimum: 0 },
        Find: {
          type: "object",
          additionalProperties: false,
          required,
          properties: { ...(properties as object), max_depth: { $ref: "#/$defs/Depth" } },
        },
      },
    };
    const { stage } = setup(listing, "scan", undefined, catalog);
    expect(screen.queryByText(/not an input of/)).toBeNull();
    expect(screen.getByLabelText("Max depth").getAttribute("inputmode")).toBe("decimal");
    expect(screen.getByLabelText("Roots").tagName).toBe("TEXTAREA");
    pick("Action", "repos.record");
    pick("Action", "repos.find");
    expect(stage("scan").params.max_depth).toBe(6);
    expect(stage("scan").params.roots).toEqual([]);
  });

  it("shows each value with its floor's ceiling", () => {
    setup(listing, "scan");
    expect(screen.getByTestId("ceiling-max_depth").textContent).toMatch(/6/);
    expect(screen.getByTestId("ceiling-max_entries").textContent).toMatch(/50,?000/);
    expect(screen.queryByTestId("ceiling-roots")).toBeNull();
  });

  it("edits a parameter in the document", () => {
    const { stage } = setup(listing, "scan");
    fireEvent.change(screen.getByLabelText("Max depth"), { target: { value: "4" } });
    expect(stage("scan").params.max_depth).toBe(4);
    fireEvent.click(screen.getByLabelText("Descend into repos"));
    expect(stage("scan").params.descend_into_repos).toBe(true);
    fireEvent.change(screen.getByLabelText("Roots"), { target: { value: ".\nsrc" } });
    expect(stage("scan").params.roots).toEqual([".", "src"]);
    fireEvent.change(screen.getByLabelText("Skip case"), { target: { value: "sensitive" } });
    expect(stage("scan").params.skip_case).toBe("sensitive");
  });

  it("flags a loosened floor as it is typed", () => {
    setup(listing, "scan");
    expect(screen.queryByTestId("loosened-max_depth")).toBeNull();
    fireEvent.change(screen.getByLabelText("Max depth"), { target: { value: "9" } });
    expect(screen.getByTestId("loosened-max_depth").textContent).toMatch(
      /^The most the app allows is 6\.$/,
    );
  });

  it("shows a value taken from a flow parameter, with its default", () => {
    const { stage } = setup(sample, "scan");
    const ref = screen.getByTestId("param-ref-max_depth");
    expect(ref.textContent).toMatch(/depth/);
    expect(ref.textContent).toMatch(/3/);
    fireEvent.click(within(ref).getByRole("button", { name: /unlink/i }));
    expect(stage("scan").params.max_depth).toBe(3);
  });

  it("renames a step and its routes", () => {
    const { store, stage } = setup(sample, "share");
    const id = screen.getByLabelText("Id");
    fireEvent.change(id, { target: { value: "tell" } });
    fireEvent.blur(id);
    expect(store.getState().selected).toBe("tell");
    expect(stage("again").body).toBe("tell");
  });

  it("refuses an id it cannot rename to, and keeps the step", () => {
    const { store } = setup(sample, "share");
    const id = screen.getByLabelText("Id");
    fireEvent.change(id, { target: { value: "scan" } });
    fireEvent.keyDown(id, { key: "Enter" });
    expect(store.getState().selected).toBe("share");
    expect(store.getState().error).toMatch(/already used/);
  });

  it("picks another action and resets its parameters", () => {
    const { stage } = setup(listing, "note");
    pick("Action", "repos.report");
    expect(stage("note").action).toBe("repos.report");
    expect(stage("note").params).toEqual({});
  });

  it("routes an outcome to a step", () => {
    const { stage } = setup(sample, "scan");
    fireEvent.change(screen.getByLabelText("on found"), { target: { value: "ask" } });
    expect(stage("scan").on).toEqual({ failed: "rejected", found: "ask" });
  });

  it("edits the fields of other kinds", () => {
    const { stage } = setup(sample, "ask");
    fireEvent.change(screen.getByLabelText("Question"), { target: { value: "Keep?" } });
    expect(stage("ask").question).toBe("Keep?");
    fireEvent.change(screen.getByLabelText("Rejected"), { target: { value: "end" } });
    expect(stage("ask").rejected).toBe("end");
  });

  it("sets and clears a retry", () => {
    const { stage } = setup(sample, "scan");
    fireEvent.change(screen.getByLabelText("Retry max"), { target: { value: "4" } });
    expect(stage("scan").retry).toEqual({ max: 4 });
    fireEvent.change(screen.getByLabelText("Retry max"), { target: { value: "" } });
    expect(stage("scan").retry).toBeUndefined();
  });

  it("moves and removes the step", () => {
    const { store, doc } = setup(listing, "note");
    fireEvent.click(screen.getByRole("button", { name: /move up/i }));
    expect(doc().stages.map((s) => s.stage_id)).toEqual(["note", "scan", "share"]);
    fireEvent.click(screen.getByRole("button", { name: /remove step/i }));
    expect(doc().stages.map((s) => s.stage_id)).toEqual(["scan", "share"]);
    expect(store.getState().selected).toBe(null);
  });

  it("follows the store when the step changes elsewhere", () => {
    const { store } = setup(listing, "scan");
    act(() => store.setStepField("scan", ["params", "max_depth"], 2));
    expect(screen.getByLabelText("Max depth")).toHaveProperty("value", "2");
  });
});

describe("a Lite stage", () => {
  const pack = readFileSync(
    join(here, "../../source-lite/fixtures/packs/sample-pack/pack-1.1.1.json"),
    "utf8",
  );
  const setup = (change: (stage: Record<string, unknown>) => void = () => {}) => {
    const doc = JSON.parse(pack);
    change(doc.workflows[1].stages[0]);
    const store = new EditorStore({
      adapter: liteAdapter(1, pinnedCatalog),
      catalog: pinnedCatalog,
    });
    store.open({ path: "/c/x.json", text: JSON.stringify(doc, null, 2) });
    store.select("draw");
    render(<Inspector store={store} catalog={pinnedCatalog} />);
    const stage = () => JSON.parse(store.getState().text).workflows[1].stages[0];
    return { stage, was: doc.workflows[1].stages[0] };
  };

  it("sets its stage kind where Lite keeps it, and adds no parameters", () => {
    const { stage, was } = setup();
    pick("Stage kind", "verify");
    expect(stage()).toEqual({ ...was, kind: "verify" });
  });

  it("shows a role that is missing, or that nobody has, as what it is", () => {
    const role = () => screen.getByLabelText("Role") as HTMLSelectElement;
    const shown = () => role().selectedOptions[0]?.textContent;
    const { stage } = setup((s) => {
      delete s.role;
    });
    expect(role().value).toBe("");
    expect(shown()).toMatch(/missing/);
    fireEvent.change(role(), { target: { value: role().options[1]!.value } });
    expect(stage().role).toBe(role().value);
    expect(shown()).not.toMatch(/missing/);
    cleanup();
    setup((s) => {
      s.role = "juggler";
    });
    expect(shown()).toBe("juggler (not one of these)");
  });

  it("makes up no level for its kind", () => {
    setup();
    expect(screen.getByTestId("inspector").textContent).not.toMatch(/level 0/);
  });
});

describe("the flow panel", () => {
  it("shows when no step is selected and edits the title", () => {
    const { doc } = setup(listing);
    const title = screen.getByLabelText("Title");
    expect(title).toHaveProperty("value", "List the sample repositories");
    fireEvent.change(title, { target: { value: "Find repos" } });
    expect(doc().title).toBe("Find repos");
  });

  it("lists triggers, params with defaults and limits with ceilings", () => {
    setup(sample);
    expect(screen.getByTestId("trigger-project-opened")).toBeTruthy();
    expect(screen.getByLabelText("depth default")).toHaveProperty("value", "3");
    expect(screen.getByLabelText("Max steps")).toHaveProperty("value", "50");
    expect(screen.getByTestId("ceiling-max_steps").textContent).toMatch(/200/);
  });

  it("flags a loosened flow limit", () => {
    setup(sample);
    fireEvent.change(screen.getByLabelText("Max steps"), { target: { value: "500" } });
    expect(screen.getByTestId("loosened-max_steps").textContent).toMatch(/200/);
  });

  it("edits a parameter default, requires.engine and the changelog", () => {
    const { doc } = setup(sample);
    fireEvent.change(screen.getByLabelText("depth default"), { target: { value: "4" } });
    expect(doc().params?.depth?.default).toBe(4);
    fireEvent.change(screen.getByLabelText("requires.engine"), { target: { value: ">=3" } });
    expect(doc().requires?.engine).toBe(">=3");
    fireEvent.change(screen.getByLabelText("Changelog"), { target: { value: "Faster." } });
    expect(doc().changelog).toBe("Faster.");
  });

  it("shows the engine the flow needs", () => {
    setup(sample);
    expect(screen.getByTestId("engine-needed").textContent).toMatch(/>=2/);
  });
});

describe("entries the schema does not allow", () => {
  it("shows a branch whose cases are not all cases, and leaves them to the JSON", () => {
    const broken = sample.replace(
      '"cases": [\n        {',
      '"cases": [\n        null,\n        "x",\n        {',
    );
    expect(broken).not.toBe(sample);
    const { store } = setup(broken, "any", 2);
    expect(store.getState().stale).toBe(false);
    expect(screen.getByLabelText("case 3 when")).toHaveProperty(
      "value",
      "steps.scan.output.count > 0",
    );
    expect(screen.getAllByTestId("malformed")).toHaveLength(2);
    // Editing a good case keeps the malformed ones as they are.
    fireEvent.change(screen.getByLabelText("case 3 when"), { target: { value: "true" } });
    const any = (store.getState().doc as DesktopDoc).stages.find((x) => x.stage_id === "any");
    expect((any as unknown as { cases: unknown[] }).cases).toEqual([
      null,
      "x",
      { when: "true", goto: "listing" },
    ]);
  });

  it("shows triggers, parameters, limits and routes that are not objects", () => {
    const broken = listing
      .replace('"person-request": {}', '"person-request": null')
      .replace('"skip_if_completed_within_secs": 60,', '"skip_if_completed_within_secs": "soon",')
      .replace(
        /"outcomes": \[\s*"changed",\s*"unchanged"\s*\]/,
        '"outcomes": [1, null, "changed"]',
      );
    expect(broken).not.toBe(listing);
    setup(broken);
    expect(screen.getByTestId("trigger-person-request")).toBeTruthy();
    expect(screen.getAllByLabelText("Expects outcomes")[1]).toHaveProperty("value", "changed");
  });

  it("shows a step whose routes and retry are not objects", () => {
    const broken = listing.replace(
      '"stage_id": "scan",',
      '"stage_id": "scan",\n      "on": ["x"],\n      "retry": 3,\n      "params": null,',
    );
    const { store } = setup(broken, "scan");
    expect(store.getState().doc).not.toBeNull();
    expect(screen.getByLabelText("Id")).toHaveProperty("value", "scan");
  });
});

describe("trigger outcomes", () => {
  it("keeps what is typed, commas and all, and splits it on leaving the field", async () => {
    const { doc } = setup();
    const input = screen.getAllByLabelText("Expects outcomes")[0] as HTMLInputElement;
    await userEvent.type(input, "changed, failed");
    expect(input.value).toBe("changed, failed");
    await userEvent.tab();
    expect(doc().triggers?.["person-request"]).toEqual({ outcomes: ["changed", "failed"] });
    expect(input.value).toBe("changed, failed");
  });
});

describe("while the JSON does not parse", () => {
  it("shows the last good version read-only, with a way back to it", () => {
    const { store } = setup(listing, "scan");
    act(() => store.setText(`${store.getState().text}}`));
    expect(screen.getByTestId("stale-banner").textContent).toMatch(/does not parse/);
    expect(screen.getByLabelText("Id").matches(":disabled")).toBe(true);
    expect(screen.getByLabelText("Max depth").matches(":disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Remove step" }).matches(":disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Discard the text/ }));
    expect(store.getState().stale).toBe(false);
    expect(store.getState().text).toBe(listing);
    expect(screen.getByLabelText("Id").matches(":disabled")).toBe(false);
  });
});

describe("a Desktop checkout that reads format 1 only", () => {
  const contract = desktopContract(checkout());
  const open = (select: string | null = null, catalog = contract.catalog) => {
    const store = new EditorStore<DesktopDoc>({ adapter: contract.adapter, catalog });
    store.open({ path: "/c/x.json", text: JSON.stringify(flow) });
    if (select) store.select(select);
    render(<Inspector store={store} catalog={catalog} />);
    return store;
  };
  const isOff = (field: HTMLElement) => {
    const group = field.closest("fieldset.off") as HTMLFieldSetElement | null;
    return group?.disabled === true && /format 2/.test(group.textContent ?? "");
  };

  it("has the fields of format 2 off, each saying why, and the others on", () => {
    open("look");
    for (const name of ["Title", "Role", "Retry max", "on failed", "Next"]) {
      expect(isOff(screen.getByLabelText(name)), name).toBe(true);
    }
    for (const name of ["Action", "Depth", "Id"]) {
      expect(isOff(screen.getByLabelText(name)), name).toBe(false);
    }
    cleanup();
    open();
    for (const name of ["Changelog", "new parameter"]) {
      expect(isOff(screen.getByLabelText(name)), name).toBe(true);
    }
    for (const name of ["Title", "requires.engine", "new trigger"]) {
      expect(isOff(screen.getByLabelText(name)), name).toBe(false);
    }
  });

  it("offers the triggers the catalog has and the flow does not", async () => {
    const store = open();
    const pick = screen.getByLabelText("new trigger") as HTMLSelectElement;
    expect([...pick.options].map((o) => [o.value, o.text])).toEqual([
      ["", "(choose a trigger)"],
      ["sample-late", "It is late (sample-late)"],
    ]);
    await userEvent.selectOptions(pick, "sample-late");
    await userEvent.click(within(pick.closest("form")!).getByRole("button", { name: "Add" }));
    expect(Object.keys(store.getState().doc!.triggers)).toContain("sample-late");
    expect(sampleCatalog.triggers.map((t) => t.id).sort()).toEqual(
      Object.keys(store.getState().doc!.triggers).sort(),
    );
    expect([...pick.options].map((o) => o.value)).toEqual([""]);
  });
});
