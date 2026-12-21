// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { BETWEEN, SOMEWHERE } from "../src/actions/words.ts";
import {
  ACTIONS,
  begin,
  CATALOG,
  catalogText,
  flowOf,
  KITE,
  key,
  marked,
  PRODUCT,
  SHOP,
  search,
  workshop,
} from "./actions-app.tsx";
import { click, fillJsdom, json, open, openPart, saveButton, setTitle } from "./flows-app.tsx";
import { clickSetting } from "./in-settings.ts";
import { typeText, written } from "./versions-app.tsx";

beforeAll(fillJsdom);
afterEach(cleanup);

const view = () => screen.queryByTestId("actions-close");
const page = () => screen.getByTestId("action-page").textContent ?? "";
const pick = (id: string) => click(`action-step:${id}`);
const uses = () =>
  screen
    .queryAllByTestId(/^used-by-/)
    .map((b) => `${b.dataset.testid?.slice(8)} ${b.lastElementChild?.textContent}`);
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));

describe("the way through the actions by key", () => {
  it("goes from the search to the list to the button, and adds the step", async () => {
    const host = await begin();
    await open("sample.kite");
    click("step-item-look");
    screen.getByTestId("actions").focus();
    click("actions");
    expect(document.activeElement).toBe(search());
    await userEvent.keyboard("water{ArrowDown}{ArrowDown}");
    expect(marked()).toBe("action-step:sample.beds.water");
    await userEvent.keyboard("{Enter}");
    expect(document.activeElement).toBe(screen.getByTestId("add-action"));
    await userEvent.keyboard("{Enter}");
    expect(view()).toBeNull();
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(json(host, KITE).stages.map((s: { action: string }) => s.action)).toEqual([
        "sample.paper.count",
        "sample.beds.water",
        "sample.paper.fold",
      ]),
    );
  });

  it("goes back by Escape: to the search, through it, and to where the focus was", async () => {
    await begin();
    await open("sample.kite");
    screen.getByTestId("actions").focus();
    click("actions");
    await userEvent.keyboard("water{Enter}");
    expect(document.activeElement).toBe(screen.getByTestId("add-action"));
    await userEvent.keyboard("{Escape}");
    expect(document.activeElement).toBe(search());
    expect(search().value).toBe("water");
    await userEvent.keyboard("{Escape}");
    expect(search().value).toBe("");
    await userEvent.keyboard("{Escape}");
    expect(view()).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("actions"));
  });

  it("stops at the page of an action that cannot be added", async () => {
    await begin();
    click("actions");
    await userEvent.keyboard("order{Enter}");
    expect(page()).toContain("No flow step does this yet. Only a person can spend money.");
    expect(document.activeElement?.contains(screen.getByTestId("action-page"))).toBe(true);
    key("Escape");
    expect(document.activeElement).toBe(search());
  });

  it("closes the list of a step's action, and gives its button the focus back", async () => {
    await begin();
    await open("sample.kite");
    click("step-item-look");
    click("pick-action");
    screen.getByTestId("show-all").focus();
    key("Escape");
    expect(screen.queryByTestId("pick-panel")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("pick-action"));
  });
});

describe("what is being typed when the view opens", () => {
  it("is written to the flow", async () => {
    await begin();
    await open("sample.kite");
    const title = screen.getByLabelText<HTMLInputElement>("Expects outcomes", { exact: false });
    act(() => title.focus());
    fireEvent.change(title, { target: { value: "mine, still typ" } });
    click("actions");
    click("actions-close");
    expect(screen.getByLabelText<HTMLInputElement>("Expects outcomes").value).toBe(title.value);
    expect(saveButton().disabled).toBe(false);
  });

  it("leaves the undo and delete keys to the list", async () => {
    await begin();
    await open("sample.kite");
    setTitle("Changed");
    click("step-item-look");
    click("actions");
    fireEvent.keyDown(search(), { key: "z", ctrlKey: true });
    fireEvent.keyDown(screen.getByTestId("show-all"), { key: "Delete" });
    click("actions-close");
    expect(screen.getAllByTestId(/^step-item-/)).toHaveLength(2);
    expect(screen.getByTestId("flow-title").textContent).toBe("Changed");
  });
});

describe("the keys of the window while a list is open", () => {
  const steps = () => screen.getAllByTestId(/^step-item-/).length;
  const begun = async () => {
    await begin();
    await open("sample.kite");
    setTitle("Changed");
    click("step-item-look");
  };
  const still = () => {
    expect(steps()).toBe(2);
    expect(screen.getByTestId("flow-title").textContent).toBe("Changed");
  };
  const press = (el: Element) => {
    for (const k of ["Delete", "Backspace"]) {
      fireEvent.keyDown(el, { key: k });
      still();
    }
    fireEvent.keyDown(el, { key: "z", ctrlKey: true });
    fireEvent.keyDown(el, { key: "b", ctrlKey: true });
    fireEvent.keyDown(el, { key: "s", ctrlKey: true });
  };

  it.each([
    ["the action of a step", "pick-action"],
    ["Add step", "add-step"],
  ])("leave the flow alone, for %s", async (_what, opener) => {
    await begun();
    click(opener);
    press(screen.getByTestId("show-all"));
    press(screen.getByTestId(opener));
    still();
    expect(saveButton().disabled).toBe(false);
    expect(document.querySelector(".no-sidebar")).toBeNull();
  });

  it("do not delete the step from the button that shows its action", async () => {
    await begun();
    fireEvent.keyDown(screen.getByTestId("pick-action"), { key: "Backspace" });
    still();
  });

  it("do not fold the panels behind a dialog", async () => {
    await begun();
    fireEvent.click(screen.getByTitle(/^Duplicate this/));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "b", ctrlKey: true });
    expect(document.querySelector(".no-sidebar")).toBeNull();
  });
});

describe("the panel that adds a step", () => {
  it("keeps the keyboard in it, and the graph behind it out of reach, while it is open", async () => {
    await begin(workshop());
    await open("sample.kite");
    fireEvent.click(screen.getByTestId("tab-graph"));
    const views = () => document.querySelector(".views")!;
    // The list of problems is behind the panel too, where a row with the focus would be hidden.
    const issues = () => document.querySelector("section.issues")!;
    expect(views().hasAttribute("inert")).toBe(false);
    expect(issues().hasAttribute("inert")).toBe(false);
    click("add-step");
    expect(views().hasAttribute("inert")).toBe(true);
    expect(issues().hasAttribute("inert")).toBe(true);
    const panel = screen.getByRole("dialog", { name: "Add a step" });
    const stops = [...panel.querySelectorAll<HTMLElement>("input, button")];
    stops.at(-1)!.focus();
    fireEvent.keyDown(stops.at(-1)!, { key: "Tab" });
    expect(document.activeElement).toBe(stops[0]);
    key("Escape", search());
    expect(views().hasAttribute("inert")).toBe(false);
    expect(issues().hasAttribute("inert")).toBe(false);
    click("add-step");
    fireEvent.click(screen.getByTestId("tab-versions"));
    fireEvent.click(screen.getByTestId("tab-graph"));
    expect(views().hasAttribute("inert")).toBe(false);
  });
});

describe("Escape that only ends the composing of a character", () => {
  const composing = { key: "Escape", isComposing: true };
  it("closes no list, by the search box or a button beside it", async () => {
    await begin();
    await open("sample.kite");
    click("step-item-look");
    for (const [opener, panel] of [
      ["pick-action", "pick-panel"],
      ["add-step", "action-search"],
      ["actions", "actions-close"],
    ] as const) {
      click(opener);
      fireEvent.keyDown(search(), composing);
      // Safari says it by the key code alone.
      fireEvent.keyDown(search(), { key: "Escape", keyCode: 229 });
      fireEvent.keyDown(screen.getByTestId("show-all"), composing);
      expect(screen.queryByTestId(panel)).toBeTruthy();
      key("Escape", search());
      expect(screen.queryByTestId(panel)).toBeNull();
    }
  });
});

describe("the messages above the actions", () => {
  it("lead to the problems list by leaving the actions, where that list is", async () => {
    const host = await begin();
    await open("sample.kite");
    setTitle("Changed");
    host.failNext.writeFlow = new Error("the disk is full");
    fireEvent.click(saveButton());
    await waitFor(() => expect(document.body.textContent).toContain("Not saved, sample.kite"));
    // Its changes need a higher version: a note with something to do, in the problems list.
    await open("sample.shop");
    setTitle("Changed too");
    click("actions");
    expect(view()).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /more below/ }));
    expect(view()).toBeNull();
    expect(document.activeElement?.id).toBe("problems");
    expect(document.activeElement?.textContent).toContain("These changes need a higher version");
  });
});

describe("the names on an action's page", () => {
  it("are in words, with the name a flow uses in a tooltip, and the details say no catalog", async () => {
    const tidy = {
      id: "sample.paper.tidy",
      title: "Tidy the shelf",
      level: 60,
      mutating: true,
      group: { id: "paper", title: "Paper shop" },
      callable: true,
      inputs: {
        type: "object",
        additionalProperties: false,
        required: ["shelf_id"],
        properties: {
          shelf_id: { type: "string" },
          maxSheets: { type: "integer", title: "At most" },
        },
      },
      outcomes: ["done"],
      floors: [],
    };
    await begin(workshop({ files: { [CATALOG]: catalogText([...ACTIONS, tidy]) } }));
    click("actions");
    pick("sample.paper.tidy");
    const names = [...document.querySelectorAll(".ap-list .ap-line")].map((l) => [
      l.querySelector(".ap-name")?.textContent,
      l.querySelector(".ap-name")?.getAttribute("title"),
    ]);
    const lines = [...document.querySelectorAll(".ap-list .ap-line")].map((l) => l.textContent);
    expect(lines.join(" ")).not.toMatch(/shelf_id|maxSheets/);
    expect(names).toEqual([
      ["Shelf id", "shelf_id"],
      ["At most", "maxSheets"],
      ["Done", "done"],
    ]);
    expect(page()).not.toMatch(/catalog/i);
  });
});

describe("the words for an approval level", () => {
  it("have no number, in the list and on the page; that is under Details", async () => {
    await begin();
    click("actions");
    pick("sample.paper.count");
    expect(screen.getByTestId("action-step:sample.paper.count").textContent).toContain(SOMEWHERE);
    const details = document.querySelector(".ap-details")!;
    expect(details.textContent).toContain("Runs on its own from automation level 60");
    expect(document.querySelector(".ap-facts")?.textContent).toBe(
      `Approval${SOMEWHERE}${BETWEEN}EffectChanges things`,
    );
  });

  it("are said to be missing when the catalog names no level", async () => {
    await begin(workshop({ files: { [CATALOG]: catalogText(ACTIONS, []) } }));
    click("actions");
    pick("sample.paper.count");
    expect(document.querySelector(".ap-facts")?.textContent).toMatch(
      /ApprovalIt cannot be shown in words.*under Details/,
    );
    expect(screen.getByTestId("action-step:sample.paper.count").textContent).not.toMatch(
      /60|asks/i,
    );
  });
});

describe("used by", () => {
  it("counts the newest version and the published one", async () => {
    await begin();
    click("actions");
    pick("sample.paper.count");
    await waitFor(() =>
      expect(uses()).toEqual(["sample.kite 1.0.0, 1 step", "sample.shop 1.0.0, published, 1 step"]),
    );
    pick("sample.beds.water");
    expect(uses()).toEqual(["sample.shop 1.1.0, 1 step"]);
    pick("sample.paper.fold");
    expect(uses()).toEqual(["sample.kite 1.0.0, 1 step"]);
  });

  it("counts what is open and not saved, and opens the version that is named", async () => {
    await begin();
    await open("sample.shop");
    setTitle("Changed too");
    click("actions");
    pick("sample.paper.fold");
    click("add-action");
    click("actions");
    await waitFor(() =>
      expect(uses()).toEqual(["sample.kite 1.0.0, 1 step", "sample.shop 1.1.0, not saved, 1 step"]),
    );
    pick("sample.paper.count");
    await waitFor(() => expect(uses()).toHaveLength(2));
    click("used-by-sample.shop");
    await waitFor(() => expect(screen.getByTestId("flow-version").textContent).toBe("v1.0.0"));
    expect(view()).toBeNull();
    expect(screen.getByTestId("step-item-look").className).toMatch(/selected|active/);
  });

  it("reads no file again when the view is opened, once or twice", async () => {
    const host = await begin();
    await settle();
    const reads = (op: string) => host.calls.filter((c) => c === op).length;
    const was = reads("readFlow");
    click("actions");
    pick("sample.paper.count");
    await waitFor(() => expect(uses()).toHaveLength(2));
    // Only the published version that is not the newest was still to be read.
    expect([reads("readFlow"), reads("readPublished")]).toEqual([was, 1]);
    click("actions-close");
    click("actions");
    await waitFor(() => expect(uses()).toHaveLength(2));
    expect([reads("readFlow"), reads("readPublished")]).toEqual([was, 1]);
  });

  it("names the flows that could not be read", async () => {
    await begin(workshop({ files: { [KITE]: "{" } }));
    click("actions");
    pick("sample.paper.fold");
    await waitFor(() => expect(page()).toContain("Could not be read: sample.kite."));
  });
});

describe("a flow that is read-only here", () => {
  it("says why nothing is added to it, as the inspector does", async () => {
    const format1 = { ...JSON.parse(catalogText()), definitionFormat: 1 };
    await begin(workshop({ files: { [CATALOG]: JSON.stringify(format1) } }));
    await open("sample.kite");
    const locked = screen.getByTestId("locked-banner").textContent ?? "";
    expect(locked).toMatch(/read-only here/);
    click("actions");
    pick("sample.paper.fold");
    expect(screen.getByTestId<HTMLButtonElement>("add-action").disabled).toBe(true);
    expect(screen.getByTestId("why-not").textContent).toBe(locked);
  });
});

describe("the newest published version", () => {
  const AHEAD = `${SHOP}/1.0.5.json`;
  const fold = flowOf("sample.shop", "1.0.5", [
    { kind: "action", stage_id: "bend", action: "sample.paper.fold", params: {} },
  ]);

  it("counts when it is only on origin/main, and opens as it is there", async () => {
    await begin(
      workshop({
        published: [`${SHOP}/1.0.0.json`, AHEAD],
        publishedTexts: { [AHEAD]: fold },
      }),
    );
    click("actions");
    pick("sample.paper.count");
    await waitFor(() => expect(uses()).toEqual(["sample.kite 1.0.0, 1 step"]));
    pick("sample.paper.fold");
    expect(uses()).toEqual(["sample.kite 1.0.0, 1 step", "sample.shop 1.0.5, published, 1 step"]);
    click("used-by-sample.shop");
    await waitFor(() => expect(screen.getByTestId("flow-version").textContent).toBe("v1.0.5"));
    expect(screen.getByTestId("step-item-bend").className).toMatch(/selected|active/);
    expect(saveButton().disabled).toBe(true);
    // It is published, so nothing can be added to it either.
    click("actions");
    expect(screen.getByTestId("why-not").textContent).toMatch(/published, and never changes/);
  });

  it("counts by its own text, not the checkout's, and opens that", async () => {
    const path = `${SHOP}/1.0.0.json`;
    const there = flowOf("sample.shop", "1.0.0", [
      { kind: "action", stage_id: "bend", action: "sample.paper.fold", params: {} },
    ]);
    const host = await begin(
      workshop({ published: [path], publishedTexts: { [path]: there }, files: {} }),
    );
    click("actions");
    pick("sample.paper.fold");
    await waitFor(() =>
      expect(uses()).toEqual(["sample.kite 1.0.0, 1 step", "sample.shop 1.0.0, published, 1 step"]),
    );
    click("used-by-sample.shop");
    expect(await screen.findByTestId("step-item-bend")).toBeTruthy();
    expect(screen.queryByTestId("step-item-look")).toBeNull();
    expect(json(host, path).stages[0].stage_id).toBe("look");
  });

  it("opens the published text though the checkout's other one is open", async () => {
    const path = `${SHOP}/1.1.0.json`;
    const there = flowOf("sample.shop", "1.1.0", [
      { kind: "action", stage_id: "bend", action: "sample.paper.fold", params: {} },
    ]);
    await begin(workshop({ published: [path], publishedTexts: { [path]: there } }));
    await open("sample.shop");
    expect(screen.getByTestId("step-item-wet")).toBeTruthy();
    click("actions");
    pick("sample.paper.fold");
    await waitFor(() => expect(uses()).toHaveLength(2));
    click("used-by-sample.shop");
    expect(await screen.findByTestId("step-item-bend")).toBeTruthy();
  });
});

describe("what a step of Lite runs", () => {
  it("counts by its kind too, when the step names no calls", async () => {
    await begin();
    click("source-lite");
    await screen.findByTestId("part-quick-card");
    click("actions");
    fireEvent.click(await screen.findByTestId("action-inside:verify_gate"));
    await waitFor(() =>
      expect(uses()).toEqual([
        "paper-plane 1.1.1, 1 step",
        "quick-card 1.1.1, 1 step, by its kind",
      ]),
    );
    fireEvent.click(screen.getByTestId("action-inside:provider_turn"));
    expect(uses().find((u) => u.startsWith("quick-card"))).toBe(
      "quick-card 1.1.1, 3 steps, by their kind",
    );
  });
});

describe("a search with no match", () => {
  it("leaves nothing to add, and brings the action back with the words that find it", async () => {
    await begin();
    await open("sample.kite");
    click("actions");
    pick("sample.paper.fold");
    fireEvent.change(search(), { target: { value: "submarine" } });
    expect(screen.queryByTestId("add-action")).toBeNull();
    key("Enter", search());
    expect(view()).toBeTruthy();
    fireEvent.change(search(), { target: { value: "fold" } });
    expect(screen.getByTestId("add-action")).toBeTruthy();
  });
});

describe("a catalog with more in it than it should", () => {
  it.each(["lite", "brain"])("does not take the window down: %s", async (field) => {
    const odd = JSON.stringify({ ...JSON.parse(catalogText()), [field]: {} });
    await begin(workshop({ files: { [CATALOG]: odd } }));
    expect(screen.getByTestId("actions").textContent).toBe(`Actions${ACTIONS.length}`);
    click("actions");
    expect(screen.getAllByTestId(/^action-step:/)).toHaveLength(ACTIONS.length);
  });
});

describe("another list while the view is open", () => {
  it("shows the actions of the source that is chosen, and keeps the place in each", async () => {
    await begin();
    click("actions");
    expect(screen.getByRole("heading", { name: "Desktop: actions" })).toBeTruthy();
    fireEvent.change(search(), { target: { value: "fold" } });
    click("source-lite");
    expect(await screen.findByRole("heading", { name: "Lite: actions" })).toBeTruthy();
    expect(search().placeholder).toBe("Search actions");
    expect(screen.getByTestId("actions").textContent).toMatch(/^Actions\d/);
    expect(search().value).toBe("");
    click("source-desktop");
    expect(search().value).toBe("fold");
  });

  it("goes by the folder that is chosen", async () => {
    const other = "/m/other";
    const host = await begin(
      workshop({
        files: {
          [`${other}/crates/tamma-workflows/Cargo.toml`]: "",
          [CATALOG.replace(PRODUCT, other)]: catalogText(ACTIONS.slice(0, 1)),
        },
      }),
    );
    click("actions");
    pick("sample.paper.fold");
    host.next.folder = other;
    clickSetting("change-product");
    await waitFor(() => expect(screen.getAllByTestId(/^action-step:/)).toHaveLength(1));
    expect(screen.queryByTestId("action-page")).toBeNull();
  });

  it("says when the list cannot be read any more, and shows it once it can", async () => {
    const host = await begin();
    await open("sample.kite");
    const save = async (title: string) => {
      // By the JSON: with no catalog it can read, the checkout offers no format 2, and the flow is
      // read-only but for that.
      await typeText(written({ ...json(host, KITE), title }));
      click("actions");
      fireEvent.keyDown(window, { key: "s", ctrlKey: true });
      await waitFor(() => expect(json(host, KITE).title).toBe(title));
      await settle();
    };
    host.files.set(CATALOG, "{");
    await save("One");
    expect(screen.getByTestId("actions-empty").textContent).toContain("The list cannot be read");
    expect(screen.getByTestId("actions").textContent).toBe("Actions");
    fireEvent.click(screen.getByRole("button", { name: "Show the editor's own copy" }));
    expect(screen.getByTestId("actions-copy").textContent).toContain("own copy");
    click("actions-close");
    host.files.set(CATALOG, catalogText(ACTIONS.slice(0, 2)));
    await save("Two");
    expect(screen.queryByTestId("actions-copy")).toBeNull();
    expect(screen.getAllByTestId(/^action-step:/)).toHaveLength(2);
  });
});

describe("adding from the view", () => {
  const button = () => screen.getByTestId<HTMLButtonElement>("add-action");

  it("is off with no flow open, and for a published version, and says why", async () => {
    await begin(workshop({ published: [`${SHOP}/1.0.0.json`, `${SHOP}/1.1.0.json`] }));
    click("actions");
    pick("sample.paper.fold");
    expect(button().disabled).toBe(true);
    expect(screen.getByTestId("why-not").textContent).toBe("Open a flow first, to add it to.");
    click("actions-close");
    await open("sample.shop");
    setTitle("Changed too");
    click("actions");
    expect(button().disabled).toBe(true);
    expect(screen.getByTestId("why-not").textContent).toMatch(/published, and never changes/);
  });

  it("makes the first step of an empty flow, and undo takes it away", async () => {
    await begin(workshop({ files: { [KITE]: flowOf("sample.kite", "1.0.0", []) } }));
    await open("sample.kite");
    click("actions");
    pick("sample.paper.fold");
    expect(page()).toContain("As the first step of Flow sample.kite.");
    fireEvent.click(button());
    expect(screen.getAllByTestId(/^step-item-/)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /undo/i }));
    expect(screen.queryAllByTestId(/^step-item-/)).toHaveLength(0);
  });

  it("adds a kind of step to a playbook of Lite, and not what a step runs inside", async () => {
    await begin();
    click("source-lite");
    await screen.findByTestId("part-quick-card");
    await openPart("quick-card");
    click("actions");
    pick("verify");
    expect(button().textContent).toBe("Add to the playbook");
    fireEvent.click(screen.getByTestId("action-inside:provider_turn"));
    expect(screen.queryByTestId("add-action")).toBeNull();
    expect(screen.getByTestId("why-not").textContent).toMatch(/a step runs it/);
  });
});

it("is found with no folder chosen at all", async () => {
  render(<App host={workshop({ settings: { checkouts: {} }, files: {} })} />);
  fireEvent.click(await screen.findByTestId("actions"));
  expect(screen.getByTestId("actions-copy").textContent).toContain("No Desktop folder is chosen");
});
