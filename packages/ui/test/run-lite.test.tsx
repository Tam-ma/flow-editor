// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RunnerStatus } from "@flow-editor/runner";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { liteReady } from "../src/run/memoryRunner.ts";
import { click, fillJsdom, lite, openPart, seeded } from "./flows-app.tsx";

beforeAll(fillJsdom);
afterEach(cleanup);

const here = dirname(fileURLToPath(import.meta.url));
/** A run of the made-up pack that Lite's real runner made, to be played again. */
const recorded = (name: string) =>
  readFileSync(join(here, `../../runner/fixtures/lite/${name}.jsonl`), "utf8");

/** The Run panel with a playbook of the made-up pack open. */
async function open(status: RunnerStatus, play = { text: "", code: 0 }) {
  const host = seeded();
  host.runner.lite = { status, play };
  await lite(host);
  await openPart("paper-plane");
  click("side-run");
  return host;
}
const text = (id: string) => screen.getByTestId(id).textContent ?? "";
const status = () => text("run-status");
const pick = (id: string, value: string) =>
  fireEvent.change(screen.getByTestId(id), { target: { value } });
const choose = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Sets the results and the answers that the recorded sandbox run was made with. */
async function asSandbox() {
  await screen.findByTestId("mode-sandbox");
  click("mode-sandbox");
  pick("add-stand-in", "fly");
  choose("Outcome for fly, visit 1", "fail");
  pick("add-stand-in", "show");
  choose("Outcome for show, visit 1", "needs_approval");
  click("add-answer-show");
  choose("Answer for show, visit 1", "deny");
  choose("Words with the answer for show, visit 1", "not yet");
  pick("add-stand-in", "judge");
  click("add-answer-judge");
  // An answer alone needs no result.
  fireEvent.click(screen.getByLabelText("Remove the result of judge, visit 1"));
  choose("Answer for judge, visit 1", "resume");
}

describe("running a Lite flow", () => {
  it("says all that its runner lacks, with the commands that build it", async () => {
    await open({
      state: "missing",
      why: "Lite's runner cannot start yet:",
      needs: [
        {
          what: "The Lite Worker is not built.",
          dir: "/co/tamma-brain",
          commands: ["cargo install worker-build", "(cd worker && worker-build --release)"],
        },
        { what: "Node 22.12 or newer was not found." },
      ],
    });
    const note = await screen.findByTestId("no-runner");
    expect(note.textContent).toContain("Lite's runner cannot start yet");
    expect(screen.getAllByTestId("runner-need")).toHaveLength(2);
    expect(screen.getAllByTestId("runner-need")[0]?.textContent).toContain("/co/tamma-brain");
    expect(note.querySelector("pre")?.textContent).toBe(
      "cargo install worker-build\n(cd worker && worker-build --release)",
    );
    expect(screen.getByTestId("pick-runner")).toBeTruthy();
    expect(text("look-again")).toBe("Look again");
    // Nothing is run in its place.
    expect(screen.queryByTestId("run")).toBeNull();
    expect(screen.queryByTestId("simulated")).toBeNull();
  });

  it("says only that this version's runner isn't available when it is the editor's own, and tries again", async () => {
    const host = await open({
      state: "missing",
      why: "This version's runner isn't available.",
      from: "editor",
      needs: [
        {
          what: "Part of the editor is missing. Install the editor again.",
          details: "/app/lite-runner/node/node is missing.",
        },
      ],
    });
    const note = await screen.findByTestId("no-runner");
    expect(note.textContent).toContain("This version's runner isn't available.");
    expect(screen.getAllByTestId("runner-need")).toHaveLength(1);
    // The reason is plain; where it is, is under Details, closed.
    const details = note.querySelector("details");
    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toBe("Details");
    expect(details?.textContent).toContain("/app/lite-runner/node/node is missing.");
    const shown = screen.getByTestId("runner-need").cloneNode(true) as HTMLElement;
    shown.querySelector("details")?.remove();
    expect(shown.textContent).toBe("Part of the editor is missing. Install the editor again.");
    // Nothing to build or install, and no program to pick in its place.
    expect(note.querySelector("pre")).toBeNull();
    expect(note.textContent).not.toContain("Build it in");
    expect(screen.queryByTestId("pick-runner")).toBeNull();
    expect(screen.queryByTestId("forget-runner")).toBeNull();
    expect(text("look-again")).toBe("Try again");
    if (!host.runner.lite) throw new Error("it is");
    host.runner.lite.status = liteReady();
    click("look-again");
    expect((await screen.findByTestId("run-program")).textContent).toBe("Came with the editor");
  });

  it("is unavailable on another system, with the reason, and the flow can still be edited", async () => {
    const why = "Lite's runner works on macOS, Windows and Linux only.";
    await open({ state: "unavailable", why });
    const note = await screen.findByTestId("no-runner");
    expect(note.textContent).toContain("Not on this computer");
    expect(note.textContent).toContain("macOS, Windows and Linux only");
    expect(screen.queryByTestId("pick-runner")).toBeNull();
    click("side-inspector");
    const title = screen.getByLabelText("Title") as HTMLInputElement;
    expect(title.disabled).toBe(false);
  });

  it("asks for no project, and says what its own kinds of run do", async () => {
    await open(liteReady());
    await screen.findByTestId("run");
    expect(screen.queryByTestId("pick-project")).toBeNull();
    expect(screen.getByTestId("run-panel").textContent).toContain("every step passes");
    expect(screen.queryByTestId("stand-ins")).toBeNull();
    const program = screen.getByTestId("run-program");
    expect(program.title).toContain("tamma-brain-flows");
    expect(program.title).toContain("Worker: /");
    // The Node that came with the editor, beside its runner.
    expect(program.title).toContain(
      "Node: /Applications/Tamma Flow Editor.app/Contents/Resources/lite-runner/node",
    );
  });

  it("names the runner that came with the editor, and another can still be chosen", async () => {
    await open(liteReady());
    const program = await screen.findByTestId("run-program");
    expect(program.textContent).toBe("Came with the editor");
    expect(program.title.split("\n").slice(0, 2)).toEqual([
      "/Applications/Tamma Flow Editor.app/Contents/MacOS/tamma-brain-flows",
      "engine 3",
    ]);
    expect(screen.queryByTestId("forget-runner")).toBeNull();
    expect(text("pick-runner")).toBe("Change…");
  });

  it("names a program chosen in its place by its path, and can let go of it", async () => {
    const ready = liteReady();
    if (ready.state !== "ready" || !ready.program) throw new Error("it is");
    const path = "/Users/owner/code/tamma-brain/target/release/tamma-brain-flows";
    await open({ ...ready, program: { ...ready.program, path, from: "picked" } });
    expect((await screen.findByTestId("run-program")).textContent).toBe(path);
    expect(screen.getByTestId("forget-runner").title).toBe("Stop using the program you chose");
  });

  it("goes back to the editor's own when a chosen program is no runner", async () => {
    const picked = "/Users/owner/bin/old";
    const why = `${picked} cannot run flows.`;
    await open({ state: "missing", why, picked, instead: "editor" });
    expect((await screen.findByTestId("forget-runner")).textContent).toBe("Use the editor's own");
    cleanup();
    await open({ state: "missing", why, picked, instead: "checkout" });
    expect((await screen.findByTestId("forget-runner")).textContent).toBe("Use the checkout's");
  });

  it("runs the playbook, pauses, steps and aborts, as its runner wrote it", async () => {
    const host = await open(liteReady(), { text: recorded("paused-aborted"), code: 3 });
    await screen.findByTestId("run");
    pick("add-breakpoint", "fold");
    pick("add-breakpoint", "judge");
    click("run");
    await waitFor(() => expect(status()).toBe("Paused"));
    expect(host.runner.requests[0]).toMatchObject({
      source: "lite",
      workflow: "paper-plane",
      breakpoints: ["fold", "judge"],
    });
    expect(screen.queryByTestId("simulated")).toBeNull();
    // It is the flow that is open, so its steps are shown on it.
    expect(screen.queryByTestId("run-misfit")).toBeNull();
    const may = (id: string) =>
      waitFor(() => expect((screen.getByTestId(id) as HTMLButtonElement).disabled).toBe(false));
    await may("order-step");
    click("order-step");
    await screen.findByTestId("ran-fly-1");
    await may("order-resume");
    click("order-resume");
    await screen.findByTestId("ran-judge-1");
    await may("order-abort");
    click("order-abort");
    await waitFor(() => expect(status()).toBe("Aborted"));
    expect(text("ran-judge-1")).toContain("abort");
    expect(host.runner.orders).toEqual(["step", "resume", "abort"]);
  });

  it("shows the whole of what went wrong, which may be many lines", async () => {
    const why = "the local gateway did not start:\nsh: npx: command not found";
    const line = JSON.stringify({
      schema: "tamma.flow-runner.v1",
      type: "error",
      code: "RUNNER.GATEWAY",
      message: why,
    });
    await open(liteReady(), { text: line, code: 2 });
    await screen.findByTestId("run");
    click("run");
    await waitFor(() => expect(status()).toBe("Not run"));
    expect(text("run-why-ended")).toContain(why);
    expect(screen.queryByTestId("simulated")).toBeNull();
  });

  it("gives a sandbox results and answers in the runner's own file", async () => {
    const host = await open(liteReady(), { text: recorded("sandbox"), code: 0 });
    await asSandbox();
    click("run");
    await waitFor(() => expect(status()).toBe("Finished"));
    expect(JSON.parse(host.runner.requests[0]?.standIns ?? "")).toEqual({
      schema: "tamma.flow-receipts.v1",
      stages: { fly: [{ outcome: "fail" }], show: [{ outcome: "needs_approval" }] },
      waits: { show: [{ choice: "deny", answer: "not yet" }], judge: [{ choice: "resume" }] },
    });
    expect(text("run-unused")).toContain("the answer for judge");
  });

  it("marks a step by how it ended, and not by colour alone", async () => {
    await open(liteReady(), { text: recorded("sandbox"), code: 0 });
    await asSandbox();
    click("run");
    await waitFor(() => expect(status()).toBe("Finished"));
    const sign = (id: string) => screen.getByTestId(id).querySelector(".run-sign") as HTMLElement;
    expect([sign("ran-fly-1").textContent, sign("ran-fly-1").title]).toEqual(["✕", "ended fail"]);
    expect(sign("ran-show-1").textContent).toBe("!");
    expect(sign("ran-fly-2").textContent).toBe("✓");
    expect(sign("ran-fly-1").className).toContain("bad");
  });

  it("shows nothing of another source's runner while it still looks for this one's", async () => {
    const host = await open(liteReady());
    await asSandbox();
    click("source-desktop");
    await screen.findByTestId("simulated");
    const ask = host.runner.runnerStatus.bind(host.runner);
    let answer = () => {};
    const late = new Promise<void>((r) => {
      answer = r;
    });
    host.runner.runnerStatus = async (source) => {
      await late;
      return ask(source);
    };
    click("source-lite");
    await openPart("paper-plane");
    await waitFor(() => expect(text("run-panel")).toContain("Looking for the runner"));
    expect(screen.queryByTestId("simulated")).toBeNull();
    expect(screen.queryByTestId("run")).toBeNull();
    answer();
    await screen.findByTestId("run");
    expect(screen.queryByTestId("simulated")).toBeNull();
    // What was set for it is still there.
    expect(screen.getByTestId("stand-in-fly")).toBeTruthy();
  });

  it("says that a replay that did not run cannot be compared", async () => {
    const line = JSON.stringify({
      schema: "tamma.flow-runner.v1",
      type: "error",
      code: "RUNNER.USAGE",
      message: "the arguments make no sense",
    });
    const host = await open(liteReady(), { text: line, code: 2 });
    await screen.findByTestId("mode-replay");
    click("mode-replay");
    host.runner.next.recording = { path: "/r/sandbox.jsonl", text: recorded("sandbox") };
    click("pick-recording");
    await screen.findByTestId("recording-about");
    pick("replay-against", "1.1.0");
    click("run");
    await waitFor(() => expect(text("diff-summary")).toContain("Cannot be compared"));
    expect(text("diff-summary")).toContain("1.1.1: it was not run");
    expect(text("diff-summary")).toContain("1.1.0: it was not run");
    expect(text("run-body")).not.toContain("No difference");
    expect(screen.queryByTestId("diff-run")).toBeNull();
    click("run-back");
    expect(text("run-item")).toContain("Not run");
  });

  it("a runner that was stopped before the run started is no failure, and no result", async () => {
    await open(liteReady(), { text: "", code: 3 });
    await screen.findByTestId("run");
    click("run");
    await waitFor(() => expect(status()).toBe("Stopped"));
    expect(text("run-why-ended")).toContain("stopped before the run started");
  });

  it("replays a recording with the pack's version, and puts the differences in their place", async () => {
    const host = await open(liteReady(), { text: recorded("replay-differs"), code: 1 });
    await screen.findByTestId("mode-replay");
    click("mode-replay");
    host.runner.next.recording = { path: "/r/sandbox.jsonl", text: recorded("sandbox") };
    click("pick-recording");
    await waitFor(() => expect(text("recording-about")).toContain("sample-pack/paper-plane 1.1.1"));
    expect((screen.getByTestId("replay-version") as HTMLSelectElement).value).toBe("1.1.1");
    click("run");
    await waitFor(() => expect(status()).toBe("Finished"));
    expect(screen.getByTestId("diff-smooth-1").dataset.kind).toBe("only-a");
    // Once, not again in the runner's own words.
    expect(text("diff-smooth-1").match(/only in/g)).toHaveLength(1);
    expect(screen.getByTestId("diff-fold-1").dataset.kind).toBe("same");
    expect(screen.getByTestId("diff-fold-2").dataset.kind).toBe("only-b");
  });

  it("a runner that is gone by the time of the run is said to be, and nothing is made up", async () => {
    const host = await open(liteReady());
    await screen.findByTestId("run");
    const needs = [{ what: "The Lite Worker is not built.", commands: ["worker-build --release"] }];
    const gone = { state: "missing", why: "Lite's runner cannot start yet:", needs } as const;
    host.runner.lite = { status: gone, play: null };
    click("run");
    await waitFor(() => expect(text("run-error")).toContain("The Lite Worker is not built."));
    // What it lacks now is listed, with the commands, as before any run.
    await waitFor(() => expect(text("no-runner")).toContain("worker-build --release"));
    expect(screen.queryByTestId("run")).toBeNull();
    expect(screen.queryByTestId("simulated")).toBeNull();
    expect(screen.queryByTestId("run-item")).toBeNull();
  });
});
