// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RunnerStatus, ToolsProgress } from "@flow-editor/runner";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { liteOlder, liteReady } from "../src/run/memoryRunner.ts";
import { click, fillJsdom, lite, openPart, seeded } from "./flows-app.tsx";

beforeAll(fillJsdom);
afterEach(cleanup);

const here = dirname(fileURLToPath(import.meta.url));
/** A run of the made-up pack that Lite's real runner made, to be played again. */
const recorded = (name: string) =>
  readFileSync(join(here, `../../runner/fixtures/lite/${name}.jsonl`), "utf8");

/** The Run panel with a playbook of the made-up pack open. */
async function open(
  status: RunnerStatus,
  play = { text: "", code: 0 },
  tools?: readonly ToolsProgress[],
  release: { downloads?: number[]; holdGet?: boolean; getFails?: string } = {},
) {
  const host = seeded();
  host.runner.lite = { status, play, ...(tools ? { tools: [...tools] } : {}), ...release };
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
  it("says plainly that the flows name no runner yet, runs nothing, and offers no other", async () => {
    const host = await open({
      state: "missing",
      why: "These flows don't name a Lite runner yet.",
      from: "release",
      needs: [],
    });
    const note = await screen.findByTestId("no-runner");
    expect(note.textContent).toContain("These flows don't name a Lite runner yet.");
    expect(note.querySelector("details")).toBeNull();
    expect(note.querySelector("pre")).toBeNull();
    // Nothing is run in its place, and no program is asked for.
    expect(screen.queryByTestId("pick-runner")).toBeNull();
    expect(screen.queryByTestId("run")).toBeNull();
    expect(screen.queryByTestId("simulated")).toBeNull();
    expect(text("look-again")).toBe("Try again");
    // Once they name one, it is got.
    if (!host.runner.lite) throw new Error("it is");
    host.runner.lite.status = liteReady();
    click("look-again");
    expect((await screen.findByTestId("run-program")).textContent).toBe("From its release");
  });

  it("says only that this version's runner isn't available when part of the editor is missing, and tries again", async () => {
    const host = await open({
      state: "missing",
      why: "This version's runner isn't available.",
      from: "release",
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
    expect((await screen.findByTestId("run-program")).textContent).toBe("From its release");
  });

  it("says plainly that a release has no runner for this computer, with why under Details", async () => {
    await open({
      state: "missing",
      why: "This version's runner isn't available.",
      details: "Not available for this version on Windows.",
      from: "release",
      needs: [],
    });
    const note = await screen.findByTestId("no-runner");
    const details = note.querySelector("details");
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain("Not available for this version on Windows.");
    const shown = note.cloneNode(true) as HTMLElement;
    shown.querySelector("details")?.remove();
    expect(shown.textContent).toContain("This version's runner isn't available.");
    expect(shown.textContent).not.toContain("Windows");
    expect(text("look-again")).toBe("Try again");
    expect(screen.queryByTestId("pick-runner")).toBeNull();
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

  it("names the runner of the release the flows name, and no other can be chosen", async () => {
    await open(liteReady());
    const program = await screen.findByTestId("run-program");
    expect(program.textContent).toBe("From its release");
    const [path, version] = program.title.split("\n");
    expect(path).toMatch(
      /\/tooling\/lite\/runner\/db3f458cf528c262adcd00e78d3bef94f92423a8\.1\/.*\/tamma-brain-flows$/,
    );
    expect(version).toBe("db3f458, engine 3");
    expect(screen.queryByTestId("forget-runner")).toBeNull();
    expect(screen.queryByTestId("pick-runner")).toBeNull();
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
    const needs = [{ what: "Part of the editor is missing. Install the editor again." }];
    const gone = {
      state: "missing",
      why: "This version's runner isn't available.",
      from: "release",
      needs,
    } as const;
    host.runner.lite = { status: gone, play: null };
    click("run");
    await waitFor(() => expect(text("run-error")).toContain("Part of the editor is missing."));
    // What it lacks now is listed, as before any run.
    await waitFor(() => expect(text("no-runner")).toContain("Install the editor again."));
    expect(screen.queryByTestId("run")).toBeNull();
    expect(screen.queryByTestId("simulated")).toBeNull();
    expect(screen.queryByTestId("run-item")).toBeNull();
  });
});

describe("getting the runner of the version the flows name", () => {
  const get = {
    // flow-runner-db3f458, which brings its own wrangler: its archive for Apple silicon.
    repository: "Tam-ma/tamma-brain",
    commit: "db3f458cf528c262adcd00e78d3bef94f92423a8",
    asset: 8,
    size: 73_968_833,
  };
  const toGet: RunnerStatus = {
    state: "missing",
    why: "This version's runner is downloaded once, then kept on this computer.",
    from: "release",
    needs: [],
    get,
  };

  it("is downloaded as soon as the Run tab opens, saying its size and how far, and then it runs", async () => {
    const host = await open(toGet, { text: recorded("dry-run"), code: 0 }, undefined, {
      downloads: [0, 30_000_000, 30_000_000, 73_968_833],
    });
    // Nothing to ask: it starts by itself, for what the status offered, and nothing else.
    const getting = await screen.findByTestId("runner-getting");
    expect(getting.textContent).toContain("Getting this version's runner, once, 74 MB");
    expect(screen.queryByTestId("get-runner")).toBeNull();
    expect(screen.queryByTestId("get-again")).toBeNull();
    expect(host.runner.got).toEqual([{ source: "lite", get }]);
    const bar = await screen.findByRole("progressbar");
    expect(bar.getAttribute("max")).toBe(String(73_968_833));
    await waitFor(() => expect(bar.getAttribute("value")).toBe(String(30_000_000)), {
      timeout: 3000,
    });
    expect(getting.textContent).toContain("41%");
    expect(screen.queryByTestId("run")).toBeNull();
    expect((await screen.findByTestId("run-program")).textContent).toBe("From its release");
    expect(screen.queryByTestId("runner-getting")).toBeNull();
    expect(host.runner.got).toHaveLength(1);
    click("run");
    await waitFor(() => expect(status()).toBe("Finished"), { timeout: 3000 });
  });

  it("shows the size its release gives, whatever it is", async () => {
    await open({ ...toGet, get: { ...get, size: 4_321_000 } }, undefined, undefined, {
      downloads: [0],
      holdGet: true,
    });
    expect((await screen.findByTestId("runner-getting")).textContent).toContain(
      "Getting this version's runner, once, 4.3 MB",
    );
  });

  it("says plainly when it could not be downloaded, tries no more by itself, and tries again when asked", async () => {
    const host = await open(toGet, { text: recorded("dry-run"), code: 0 }, undefined, {
      getFails: "could not be downloaded: Permission denied (os error 13)",
    });
    const note = await screen.findByTestId("no-runner");
    await waitFor(() =>
      expect(note.textContent).toContain("This version's runner could not be downloaded."),
    );
    // What the computer said, only under Details.
    const details = note.querySelector("details");
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain("Permission denied (os error 13)");
    const shown = note.cloneNode(true) as HTMLElement;
    shown.querySelector("details")?.remove();
    expect(shown.textContent).not.toContain("os error");
    expect(text("get-again")).toBe("Try again");
    expect(screen.queryByTestId("runner-getting")).toBeNull();
    expect(screen.queryByTestId("run")).toBeNull();
    // Looking again finds the same release to get, and does not download it again by itself.
    click("side-inspector");
    click("side-run");
    await screen.findByTestId("get-again");
    expect(host.runner.got).toHaveLength(1);
    // Meanwhile the flows name another archive: trying again asks for what there is now.
    if (!host.runner.lite) throw new Error("it is");
    const now = { ...get, asset: 9, size: 70_000_000 };
    host.runner.lite.getFails = undefined;
    host.runner.lite.status = { ...toGet, get: now };
    click("get-again");
    expect((await screen.findByTestId("run-program")).textContent).toBe("From its release");
    expect(host.runner.got).toEqual([
      { source: "lite", get },
      { source: "lite", get: now },
    ]);
  });

  it("needs the internet once: says so, and when tried again downloads it by itself", async () => {
    const host = await open({
      state: "missing",
      why: "Lite test runs need the internet once to get this version's runner.",
      from: "release",
      needs: [],
    });
    const note = await screen.findByTestId("no-runner");
    expect(note.textContent).toContain(
      "Lite test runs need the internet once to get this version's runner.",
    );
    expect(note.querySelector("details")).toBeNull();
    expect(screen.queryByTestId("runner-getting")).toBeNull();
    expect(screen.queryByTestId("pick-runner")).toBeNull();
    expect(text("look-again")).toBe("Try again");
    if (!host.runner.lite) throw new Error("it is");
    host.runner.lite.status = toGet;
    click("look-again");
    expect((await screen.findByTestId("run-program")).textContent).toBe("From its release");
    expect(host.runner.got).toEqual([{ source: "lite", get }]);
  });
});

describe("the tools that an older release of Lite's runner gets on its first run", () => {
  // flow-runner-8caf437, before releases brought their own wrangler.
  const first = (): RunnerStatus => ({ ...liteOlder(), tools: { bytes: 80_000_000 } });
  const MB = 1_000_000;

  it("are got before the first run, saying how much and how far, and then it runs", async () => {
    const host = await open(first(), { text: recorded("dry-run"), code: 0 }, [
      { state: "getting", done: 0, total: 400 * MB },
      { state: "getting", done: 160 * MB, total: 400 * MB },
      { state: "getting", done: 160 * MB, total: 400 * MB },
      { state: "ready" },
    ]);
    await screen.findByTestId("run");
    const [path, version] = screen.getByTestId("run-program").title.split("\n");
    expect(path).toContain("/8caf437077de09f30c3c34797c61b91f8dc4be0b.1/");
    expect(version).toBe("8caf437, engine 3");
    click("run");
    const tools = await screen.findByTestId("lite-tools");
    expect(tools.textContent).toContain("Getting Lite's runner tools (once, about 80 MB)");
    const bar = await screen.findByRole("progressbar");
    await waitFor(() => expect(bar.getAttribute("value")).toBe(String(160 * MB)), {
      timeout: 3000,
    });
    expect(bar.getAttribute("max")).toBe(String(400 * MB));
    // About: what is there is measured against what it was said to be.
    expect(tools.textContent).toContain("about 40%");
    // Then the run, as asked for, with nothing more to get.
    await waitFor(() => expect(status()).toBe("Finished"), { timeout: 3000 });
    expect(screen.queryByTestId("lite-tools")).toBeNull();
    expect(host.runner.toolsAsked).toBe(1);
    expect(host.runner.requests).toHaveLength(1);
    const now = await host.runner.runnerStatus("lite");
    expect(now.state === "ready" && now.tools).toBeFalsy();
  });

  it("says plainly when they could not be got, with npm's words under Details, and tries again", async () => {
    const npm =
      "npm error code ENOTFOUND\nnpm error network request to https://registry.npmjs.org/wrangler failed";
    const host = await open(first(), { text: recorded("dry-run"), code: 0 }, [
      { state: "getting", done: 0, total: 400 * MB },
      { state: "failed", details: npm },
    ]);
    await screen.findByTestId("run");
    click("run");
    const failed = await screen.findByTestId("lite-tools-failed", {}, { timeout: 3000 });
    expect(failed.textContent).toContain("Lite's runner tools could not be downloaded.");
    const details = failed.querySelector("details");
    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toBe("Details");
    expect(details?.textContent).toContain("ENOTFOUND");
    const shown = failed.cloneNode(true) as HTMLElement;
    shown.querySelector("details")?.remove();
    expect(shown.textContent).not.toContain("npm error");
    // Nothing ran.
    expect(host.runner.requests).toHaveLength(0);
    expect(screen.queryByTestId("run-status")).toBeNull();

    host.runner.lite = {
      ...(host.runner.lite as NonNullable<typeof host.runner.lite>),
      tools: [{ state: "ready" }],
    };
    click("tools-again");
    await waitFor(() => expect(status()).toBe("Finished"), { timeout: 3000 });
    expect(host.runner.toolsAsked).toBe(2);
    expect(screen.queryByTestId("lite-tools-failed")).toBeNull();
  });

  it("can be stopped while they are got, and then nothing runs", async () => {
    const host = await open(first(), { text: recorded("dry-run"), code: 0 }, [
      { state: "getting", done: 0, total: 400 * MB },
    ]);
    await screen.findByTestId("run");
    click("run");
    await screen.findByTestId("lite-tools");
    expect(text("cancel-start")).toBe("Cancel");
    click("cancel-start");
    await waitFor(() => expect(screen.queryByTestId("lite-tools")).toBeNull());
    expect(host.runner.toolsStopped).toBe(1);
    expect(host.runner.requests).toHaveLength(0);
    expect(screen.queryByTestId("run-status")).toBeNull();
    expect(screen.queryByTestId("cancel-start")).toBeNull();
  });

  it("are stopped when another source is chosen while the Inspector shows, and then nothing runs", async () => {
    const host = await open(first(), { text: recorded("dry-run"), code: 0 }, [
      { state: "getting", done: 0, total: 400 * MB },
    ]);
    await screen.findByTestId("run");
    click("run");
    await screen.findByTestId("lite-tools");
    click("side-inspector");
    click("source-desktop");
    await waitFor(() => expect(host.runner.toolsStopped).toBe(1));
    // Had they gone on, they would be there now.
    if (host.runner.lite) host.runner.lite.tools = [{ state: "ready" }];
    await new Promise((r) => setTimeout(r, 200));
    expect(host.runner.requests).toHaveLength(0);
  });

  it("never say they are all there before they are checked, nor more than all", async () => {
    await open(first(), { text: recorded("dry-run"), code: 0 }, [
      { state: "getting", done: 399.9 * MB, total: 400 * MB },
      { state: "getting", done: 399.9 * MB, total: 400 * MB },
      { state: "getting", done: 450 * MB, total: 400 * MB },
    ]);
    await screen.findByTestId("run");
    click("run");
    const tools = await screen.findByTestId("lite-tools");
    const bar = await screen.findByRole("progressbar");
    await waitFor(() => expect(tools.textContent).toContain("about 99%"), { timeout: 3000 });
    expect(tools.textContent).not.toContain("100%");
    // Past what was said: how far is not known, and not made up.
    await waitFor(() => expect(bar.hasAttribute("value")).toBe(false), { timeout: 3000 });
    expect(tools.textContent).not.toMatch(/\d%/);
    expect(tools.textContent).toContain("Getting Lite's runner tools (once, about 80 MB)");
  });

  it("are not got again once they are there", async () => {
    const host = await open(liteReady(), { text: recorded("dry-run"), code: 0 });
    await screen.findByTestId("run");
    click("run");
    await waitFor(() => expect(status()).toBe("Finished"), { timeout: 3000 });
    expect(host.runner.toolsAsked).toBe(0);
  });
});
