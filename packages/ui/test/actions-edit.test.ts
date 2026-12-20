import { type DesktopDoc, desktopContract } from "@flow-editor/source-desktop";
import { describe, expect, it } from "vitest";
import { addAction, afterOf, setAction } from "../src/actions/edit.ts";
import { entriesOf } from "../src/actions/entries.ts";
import { EditorStore } from "../src/store.ts";
import { catalogText, flowOf, stage } from "./actions-app.tsx";

const { adapter, catalog } = desktopContract([
  { state: "present", name: "flow-catalog.v1.json", text: catalogText() },
]);
const entry = (id: string) => entriesOf(catalog).find((e) => e.id === id)!;

function open(stages: object[]) {
  const store = new EditorStore({ adapter, catalog });
  store.open({ path: "/x.json", text: flowOf("sample.kite", "1.0.0", stages) });
  const steps = () =>
    (store.getState().doc as DesktopDoc).stages as unknown as Record<string, unknown>[];
  return { store, steps };
}
const two = () => [
  stage("look", "sample.paper.count", { shelf: "left", most: 5 }),
  stage("fold", "sample.paper.fold", { sheet: "a", shelf: "b" }),
];

describe("adding an action", () => {
  it("puts it after the selected step, and selects it", () => {
    const { store, steps } = open(two());
    store.select("look");
    expect(afterOf(store)).toBe("look");
    expect(addAction(store, catalog, entry("sample.beds.water"))).toBe(true);
    expect(steps().map((s) => s.action)).toEqual([
      "sample.paper.count",
      "sample.beds.water",
      "sample.paper.fold",
    ]);
    expect(store.getState().selected).toBe(steps()[1]!.stage_id);
    expect(steps()[1]!.params).toEqual({ bed: "" });
  });

  it("puts it last when no step is selected", () => {
    const { store, steps } = open(two());
    expect(afterOf(store)).toBe("fold");
    addAction(store, catalog, entry("sample.beds.water"));
    expect(steps().at(-1)!.action).toBe("sample.beds.water");
  });

  it("makes it the first step of an empty flow", () => {
    const { store, steps } = open([]);
    expect(afterOf(store)).toBeNull();
    expect(addAction(store, catalog, entry("sample.paper.fold"))).toBe(true);
    expect(steps().map((s) => s.action)).toEqual(["sample.paper.fold"]);
  });

  it("is one step to undo, and to redo", () => {
    const { store } = open(two());
    store.select("look");
    const was = store.getState().text;
    addAction(store, catalog, entry("sample.beds.water"));
    const then = store.getState().text;
    store.undo();
    expect(store.getState()).toMatchObject({ text: was, selected: "look", canUndo: false });
    store.redo();
    expect(store.getState().text).toBe(then);
  });

  it("refuses what no flow can call, and a version that cannot change", () => {
    const { store } = open(two());
    const was = store.getState().text;
    expect(addAction(store, catalog, entry("sample.paper.order"))).toBe(false);
    store.setReadOnly("published");
    expect(addAction(store, catalog, entry("sample.beds.water"))).toBe(false);
    expect(store.getState().text).toBe(was);
  });
});

describe("another action for a step", () => {
  it("keeps the parameters both have, and only those", () => {
    const { store, steps } = open(two());
    const fold = catalog.actions.find((a) => a.id === "sample.paper.fold")!;
    setAction(store, { id: "look", kind: "action" }, fold);
    expect(steps()[0]).toMatchObject({
      stage_id: "look",
      action: "sample.paper.fold",
      params: { sheet: "", shelf: "left" },
    });
    expect((steps()[0]!.params as object) && "most" in (steps()[0]!.params as object)).toBe(false);
    store.undo();
    expect(steps()[0]).toEqual(two()[0]);
  });
});
