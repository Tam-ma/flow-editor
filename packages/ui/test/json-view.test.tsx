// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { desktopAdapter, desktopCatalog } from "@flow-editor/source-desktop";
import { cleanup, render } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, beforeAll, expect, it } from "vitest";
import { JsonView } from "../src/components/JsonView.tsx";
import { EditorStore } from "../src/store.ts";
import { fillJsdom, flow } from "./flows-app.tsx";

beforeAll(fillJsdom);
afterEach(cleanup);

const storeOf = (id: string) => {
  const store = new EditorStore({ adapter: desktopAdapter, catalog: desktopCatalog });
  store.open({ path: `/${id}`, text: flow(id) });
  return store;
};

it("is the editor of the flow that is drawn, from the moment it is drawn", () => {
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
  const [one, two] = [storeOf("sample.one"), storeOf("sample.two")];
  const { rerender } = render(<AtOnce store={one} />);
  rerender(<AtOnce store={two} type />);
  expect(one.getState().text).toBe(flow("sample.one"));
  expect(two.getState().text).toBe(typed);
});
