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
    // Nothing is run in its place.
    expect(screen.queryByTestId("run")).toBeNull();
    expect(screen.queryByTestId("simulated")).toBeNull();
  });

  it("is unavailable on Windows, with the reason, and the flow can still be edited", async () => {
    await open({ state: "unavailable", why: "Lite's runner works on macOS and Linux only." });
    const note = await screen.findByTestId("no-runner");
    expect(note.textContent).toContain("Not on this computer");
    expect(note.textContent).toContain("macOS and Linux only");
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
    expect(program.textContent).toContain("tamma-brain-flows");
    expect(program.title).toContain("Worker: /");
    expect(program.title).toContain("Node: /");
  });

  it("runs the playbook, pauses, steps and aborts, as its runner wrote it", async () => {
    const host = await open(liteReady(), { text: recorded("paused-aborted"), code: 3 });
    await screen.findByTestId("run");
    click("run");
    await waitFor(() => expect(status()).toBe("Paused"));
    expect(host.runner.requests[0]).toMatchObject({ source: "lite", workflow: "paper-plane" });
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
    await screen.findByTestId("mode-sandbox");
    click("mode-sandbox");
    fireEvent.change(screen.getByTestId("add-stand-in"), { target: { value: "show" } });
    const choose = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    choose("Outcome for show, visit 1", "needs_approval");
    click("add-answer-show");
    const answers = screen.getByLabelText("Answer for show, visit 1") as HTMLSelectElement;
    expect([...answers.options].map((o) => o.value)).toContain("deny");
    choose("Answer for show, visit 1", "deny");
    click("run");
    await waitFor(() => expect(status()).toBe("Finished"));
    expect(JSON.parse(host.runner.requests[0]?.standIns ?? "")).toEqual({
      schema: "tamma.flow-receipts.v1",
      stages: { show: [{ outcome: "needs_approval" }] },
      waits: { show: [{ choice: "deny" }] },
    });
    expect(text("run-unused")).toContain("the answer for judge");
  });

  it("an answer alone needs no result", async () => {
    const host = await open(liteReady(), { text: recorded("sandbox"), code: 0 });
    await screen.findByTestId("mode-sandbox");
    click("mode-sandbox");
    fireEvent.change(screen.getByTestId("add-stand-in"), { target: { value: "judge" } });
    click("add-answer-judge");
    fireEvent.click(screen.getByLabelText("Remove the result of judge, visit 1"));
    fireEvent.change(screen.getByLabelText("Answer for judge, visit 1"), {
      target: { value: "resume" },
    });
    click("run");
    await waitFor(() => expect(status()).toBe("Finished"));
    expect(JSON.parse(host.runner.requests[0]?.standIns ?? "")).toMatchObject({
      stages: {},
      waits: { judge: [{ choice: "resume" }] },
    });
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
    host.runner.lite = { status: { state: "missing", why: "It is gone." }, play: null };
    click("run");
    await waitFor(() => expect(text("run-error")).toContain("It is gone."));
    expect(screen.queryByTestId("simulated")).toBeNull();
    expect(screen.queryByTestId("run-item")).toBeNull();
  });
});
