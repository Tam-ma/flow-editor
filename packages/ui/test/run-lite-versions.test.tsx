// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { CRAFT } from "../fixtures/versions.ts";
import { liteReady } from "../src/run/memoryRunner.ts";
import { fillJsdom, openPart, packText } from "./flows-app.tsx";
import {
  click,
  craft,
  openVersion,
  pressed,
  ROOT,
  seeded,
  setTitle,
  textOf,
  typeText,
  versions,
  written,
} from "./versions-app.tsx";

beforeAll(fillJsdom);
afterEach(cleanup);

const here = dirname(fileURLToPath(import.meta.url));
const recorded = readFileSync(
  join(here, "../../runner/fixtures/lite/paused-aborted.jsonl"),
  "utf8",
);
const PACK = `${ROOT}/lite/sample-pack`;
const RUN = "Run of sample-pack/paper-plane 1.1.1";
const chip = () => screen.getByTestId("run-going");
const status = () => textOf(screen.getByTestId("run-status"));

/** A run of the newest version of the made-up playbook, at the pause where it was once aborted. */
async function going() {
  const host = seeded({
    files: {
      [`${PACK}/1.0.0.json`]: packText("pack.json"),
      [`${PACK}/1.1.0.json`]: packText("pack-1.1.0.json"),
      [`${PACK}/1.1.1.json`]: packText("pack-1.1.1.json"),
    },
  });
  host.runner.lite = { status: liteReady(), play: { text: recorded, code: 3 } };
  await craft("paper-plane", host);
  click("side-run");
  await screen.findByTestId("run");
  for (const value of ["fold", "judge"])
    fireEvent.change(screen.getByTestId("add-breakpoint"), { target: { value } });
  click("run");
  for (const order of ["order-step", "order-resume", "order-abort"]) {
    await waitFor(() => expect(status()).toBe("Paused"));
    const button = () => screen.getByTestId(order) as HTMLButtonElement;
    await waitFor(() => expect(button().disabled).toBe(false));
    if (order === "order-abort") break;
    click(order);
    await screen.findByTestId(order === "order-step" ? "ran-fly-1" : "ran-judge-1");
  }
  expect(host.runner.alive).toBe(1);
  return host;
}

describe("a Lite run that is going", () => {
  it("says in words where each step's outcome came from", async () => {
    await going();
    const run = textOf(screen.getByTestId("run"));
    expect(run).toContain("· stand-in result");
    expect(run).not.toMatch(/\bstub\b/);
  });

  it("is named in the Versions view with its playbook and version, and stopped there", async () => {
    const host = await going();
    await versions();
    expect(textOf(chip())).toContain(RUN);
    expect(screen.queryByTestId("graph-simulated")).toBeNull();
    click("versions-compare");
    await screen.findByTestId("graph-diff");
    expect(document.querySelector(".graph.diff .breakpoint, .graph.diff .run-mark")).toBeNull();
    pressed("Stop", chip());
    await waitFor(() => expect(host.runner.alive).toBe(0));
    await waitFor(() => expect(screen.queryByTestId("run-going")).toBeNull());
    expect(host.runner.orders).toEqual(["step", "resume", "abort"]);
  });

  it("keeps its version while another one, a rollback or an edit is open", async () => {
    const host = await going();
    await versions();
    pressed("Open 1.1.0");
    await waitFor(() => expect(openVersion()).toBe("v1.1.0"));
    await screen.findByTestId("history");
    expect(textOf(chip())).toContain(RUN);
    pressed("Go back to 1.1.0");
    pressed(/^Make /, await screen.findByRole("dialog"));
    await waitFor(() => expect(openVersion()).not.toBe("v1.1.0"));
    expect(textOf(chip())).toContain(RUN);
    expect(host.runner.alive).toBe(1);
    pressed(/^Show/, chip());
    expect(status()).toBe("Paused");
    // The same playbook is open, but not the text that runs: nothing is marked on its graph.
    expect(textOf(screen.getByTestId("run-misfit"))).toContain("1.1.1");
    expect(document.querySelector(".graph .run-mark")).toBeNull();
    click("side-inspector");
    setTitle("Another title");
    click("side-run");
    expect(JSON.parse(host.runner.requests[0]?.definition ?? "{}").version).toBe("1.1.1");
    click("order-abort");
    await waitFor(() => expect(status()).toBe("Aborted"));
    expect(textOf(document.querySelector(".run-about"))).toContain("1.1.1");
  });

  it("stays what it is while the callers of another playbook are updated", async () => {
    const host = await going();
    await openPart("one-sheet");
    type Pack = { version: string; workflows: { version: string; stages: object[] }[] };
    const [was, , next] = structuredClone(CRAFT) as [Pack, Pack, Pack];
    next.version = "2.0.0";
    Object.assign(next.workflows[0]!, { version: "2.0.0", stages: was.workflows[0]!.stages });
    click("tab-json");
    await typeText(written(next));
    await versions("callers");
    pressed("Change to ^2.0.0", await screen.findByTestId("caller-lite-craft-pack"));
    expect(textOf(chip())).toContain(RUN);
    expect(host.runner.alive).toBe(1);
    pressed(/^Show/, chip());
    expect(textOf(screen.getByTestId("run-misfit"))).toContain("sample-pack/paper-plane");
    click("order-abort");
    await waitFor(() => expect(host.runner.alive).toBe(0));
  });
});
