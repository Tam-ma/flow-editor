// @vitest-environment jsdom
/** The JSON view while it is being put in place: no text may be lost, whoever writes it. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EditorView } from "@codemirror/view";
import { type DesktopDoc, desktopAdapter, desktopCatalog } from "@flow-editor/source-desktop";
import { act, cleanup, render } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, beforeAll, expect, it } from "vitest";
import { JsonView } from "../src/components/JsonView.tsx";
import { EditorStore } from "../src/store.ts";
import { fillJsdom, flow } from "./flows-app.tsx";

beforeAll(fillJsdom);
afterEach(cleanup);

const text = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    "../../source-desktop/fixtures/flows/sample.repos.list/1.0.0.json",
  ),
  "utf8",
);
const worded = (title: string) => {
  const doc = JSON.parse(text);
  return `${JSON.stringify({ ...doc, title }, null, 2)}\n`;
};
const editor = () =>
  EditorView.findFromDOM(document.querySelector(".cm-editor") as HTMLElement) as EditorView;

/** Acts once it is drawn. Put before the JSON view, that is before the editor is made. */
function Meanwhile({ act }: { act: () => void }) {
  useLayoutEffect(act, [act]);
  return null;
}

it("keeps what was written after it was drawn and before its editor was there", () => {
  const store = new EditorStore<DesktopDoc>({ adapter: desktopAdapter, catalog: desktopCatalog });
  store.open({ path: "/c/x.json", text });
  let written = false;
  const write = () => {
    if (written) return;
    written = true;
    expect(document.querySelector(".cm-editor")).toBeNull();
    store.setText(worded("Written meanwhile"));
  };
  render(
    <>
      <Meanwhile act={write} />
      <JsonView store={store} />
    </>,
  );
  expect(store.getState().text).toBe(worded("Written meanwhile"));
  expect(editor().state.doc.toString()).toBe(worded("Written meanwhile"));
});

it("keeps each key of several that come before it is drawn again", () => {
  const store = new EditorStore<DesktopDoc>({ adapter: desktopAdapter, catalog: desktopCatalog });
  store.open({ path: "/c/x.json", text });
  render(<JsonView store={store} />);
  const view = editor();
  act(() => {
    for (const key of ["\n", " ", "\n"]) {
      const end = view.state.doc.length;
      view.dispatch({ changes: { from: end, insert: key }, selection: { anchor: end + 1 } });
    }
  });
  expect(view.state.doc.toString()).toBe(`${text}\n \n`);
  expect(store.getState().text).toBe(`${text}\n \n`);
  expect(view.state.selection.main.head).toBe(text.length + 3);
});

const storeOf = (id: string) => {
  const store = new EditorStore({ adapter: desktopAdapter, catalog: desktopCatalog });
  store.open({ path: `/${id}`, text: flow(id) });
  return store;
};

const typed = `${flow("sample.two")}\n`;
/** Types as soon as a flow is drawn, before the effects that come after that. */
function AtOnce({ store, type }: { store: ReturnType<typeof storeOf>; type?: boolean }) {
  useLayoutEffect(() => {
    if (!type) return;
    const view = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: typed } });
  }, [type]);
  return <JsonView store={store} />;
}

it("is the editor of the flow that is drawn, from the moment it is drawn", () => {
  const [one, two] = [storeOf("sample.one"), storeOf("sample.two")];
  const { rerender } = render(<AtOnce store={one} />);
  rerender(<AtOnce store={two} type />);
  expect(one.getState().text).toBe(flow("sample.one"));
  expect(two.getState().text).toBe(typed);
});
