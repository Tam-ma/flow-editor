// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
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

describe("the words for an approval level", () => {
  it("have no number, in the list and on the page; that is under Details", async () => {
    await begin();
    click("actions");
    pick("sample.paper.count");
    expect(screen.getByTestId("action-step:sample.paper.count").textContent).toContain(
      "Runs on its own when trusted",
    );
    const details = document.querySelector(".ap-details")!;
    expect(details.textContent).toContain("Runs on its own from automation level 60");
    expect(document.querySelector(".ap-facts")?.textContent).toBe(
      "ApprovalRuns on its own when trustedBelow that it asks first.EffectChanges things",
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
    click("change-product");
    await waitFor(() => expect(screen.getAllByTestId(/^action-step:/)).toHaveLength(1));
    expect(screen.queryByTestId("action-page")).toBeNull();
  });

  it("says when the list cannot be read any more, and shows it once it can", async () => {
    const host = await begin();
    await open("sample.kite");
    const save = async (title: string) => {
      setTitle(title);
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
