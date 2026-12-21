// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeAll, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import type { MemoryHost } from "../src/memoryHost.ts";
import {
  click,
  fillJsdom,
  flow,
  json,
  note,
  open,
  ROOT,
  saveButton,
  seeded,
  setTitle,
  start,
} from "./flows-app.tsx";
import { clickSetting } from "./in-settings.ts";

beforeAll(fillJsdom);
afterEach(cleanup);

// Two flows that are not published, so both can be changed.
const two = () =>
  seeded({ files: { [`${ROOT}/shared/sample.other/1.0.0.json`]: flow("sample.other") } });
const box = () => screen.getAllByLabelText<HTMLInputElement>("Expects outcomes")[0]!;
const title = () => screen.getByLabelText<HTMLInputElement>("Title").value;

const COMMON = `${ROOT}/shared/sample.common/1.0.0.json`;
const shown = () => screen.getByTestId("flow-id").textContent;
const type = (el: HTMLInputElement, value: string) => {
  act(() => el.focus());
  fireEvent.change(el, { target: { value } });
};

/** Holds the host's answers to `op`; gives what lets them go and waits for what comes of it. */
function hold(host: MemoryHost, op: Parameters<MemoryHost["hold"]>[0]) {
  const go = host.hold(op);
  return async () => {
    go();
    await act(() => new Promise((r) => setTimeout(r, 20)));
  };
}

it("writes a field to the flow it was typed for, when another one opens meanwhile", async () => {
  const host = await start(two());
  await open("sample.other");
  const others = box().value;
  await open("sample.common");
  const go = hold(host, "readFlow");
  click("flow-sample.one");
  type(box(), "mine, still typ");
  await go();
  expect(shown()).toBe("sample.one");
  fireEvent.blur(box());
  expect(box().value).toBe(others);
  await open("sample.common");
  expect(box().value).toBe("mine, still typ");
});

it("gives no step half an id when another flow opens meanwhile", async () => {
  const host = await start(two());
  await open("sample.common");
  fireEvent.click(
    screen.getByTestId("step-item-scan").querySelector("button") ??
      screen.getByTestId("step-item-scan"),
  );
  const go = hold(host, "readFlow");
  click("flow-sample.one");
  type(screen.getByLabelText<HTMLInputElement>("Id"), "sca");
  await go();
  expect(shown()).toBe("sample.one");
  await open("sample.common");
  expect(screen.getByTestId("step-item-scan")).toBeTruthy();
  expect(saveButton().disabled).toBe(true);
});

it("takes a field still being typed in along to the new version", async () => {
  // Whether it is published is unknown, so it can be changed and gone on from.
  const host = await start(seeded({ published: null }));
  await open("sample.common");
  const go = hold(host, "flowPath");
  click("new-version");
  await act(() => new Promise((r) => setTimeout(r, 20)));
  type(box(), "mine");
  await go();
  // What is typed counts for which version it has to be.
  expect(screen.getByTestId("flow-version").textContent).toBe("v2.0.0");
  expect(box().value).toBe("mine");
});

it("asks before a field still being typed in is dropped with the checkout", async () => {
  const host = await start(two());
  await open("sample.common");
  const go = hold(host, "checkCheckout");
  host.next.folder = ROOT;
  clickSetting("change-flows");
  await act(async () => {});
  type(box(), "mine");
  await go();
  expect(await screen.findByText("Drop unsaved changes?")).toBeTruthy();
});

it("copies the flow the dialog was opened on, not one that was still being opened", async () => {
  const host = await start(two());
  await open("sample.common");
  setTitle("Common");
  const go = hold(host, "readFlow");
  click("flow-sample.one");
  fireEvent.click(screen.getByRole("button", { name: "Duplicate…" }));
  await go();
  fireEvent.submit(screen.getByRole("dialog"));
  await waitFor(() => expect(shown()).toBe("sample.common-copy"));
  expect(title()).toBe("Common");
});

it("saves a field that is still being typed in, and leaves the focus there", async () => {
  const host = await start(two());
  await open("sample.common");
  setTitle("Mine");
  type(box(), "one, two");
  fireEvent.keyDown(box(), { key: "s", ctrlKey: true });
  await waitFor(() => expect(note()).toMatch(/^Saved/));
  expect(JSON.stringify(json(host, COMMON))).toContain('"outcomes":["one","two"]');
  expect(document.activeElement).toBe(box());
});

it("leaves the keys that end the composing of a character to that", async () => {
  await start(two());
  await open("sample.common");
  type(box(), "mine");
  fireEvent.keyDown(box(), { key: "Escape", isComposing: true });
  expect(box().value).toBe("mine");
});

it("undoes in the filter when that is where the key was pressed", async () => {
  await start(two());
  await open("sample.common");
  setTitle("Mine");
  const filter = screen.getByPlaceholderText<HTMLInputElement>(/^Filter/);
  type(filter, "sam");
  fireEvent.keyDown(filter, { key: "z", ctrlKey: true });
  expect(title()).toBe("Mine");
});

it("undoes in the flow that is drawn, from the moment it is drawn", async () => {
  const host = two();
  let press = false;
  // Called as soon as a flow is drawn, before the effects that come after that.
  const drawn = () => {
    if (!press || screen.queryByTestId("flow-id")?.textContent !== "sample.other") return;
    press = false;
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
  };
  render(
    <Profiler id="app" onRender={drawn}>
      <App host={host} initialTab="json" />
    </Profiler>,
  );
  await screen.findByTestId("flow-sample.one");
  await open("sample.other");
  await open("sample.common");
  setTitle("Mine");
  press = true;
  await open("sample.other");
  expect(press).toBe(false);
  await open("sample.common");
  expect(title()).toBe("Mine");
});
