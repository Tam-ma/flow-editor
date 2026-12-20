// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeAll, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { click, fillJsdom, flow, open, ROOT, seeded, setTitle, start } from "./flows-app.tsx";

beforeAll(fillJsdom);
afterEach(cleanup);

// Two flows that are not published, so both can be changed.
const two = () =>
  seeded({ files: { [`${ROOT}/shared/sample.other/1.0.0.json`]: flow("sample.other") } });
const box = () => screen.getAllByLabelText<HTMLInputElement>("Expects outcomes")[0]!;
const title = () => screen.getByLabelText<HTMLInputElement>("Title").value;

it("writes a field to the flow it was typed for, when another one opens meanwhile", async () => {
  const host = await start(two());
  await open("sample.other");
  const others = box().value;
  await open("sample.common");
  // The other flow is read again, and only after a while.
  let go = () => {};
  const read = host.readFlow.bind(host);
  host.readFlow = async (...args: Parameters<typeof read>) => {
    await new Promise<void>((r) => {
      go = r;
    });
    return read(...args);
  };
  click("flow-sample.one");
  act(() => box().focus());
  fireEvent.change(box(), { target: { value: "mine, still typ" } });
  go();
  await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe("sample.one"));
  fireEvent.blur(box());
  expect(box().value).toBe(others);
  await open("sample.common");
  expect(box().value).toBe("mine, still typ");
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
