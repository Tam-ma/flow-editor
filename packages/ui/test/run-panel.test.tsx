// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RunnerStatus } from "@flow-editor/runner";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { MemoryHost } from "../src/memoryHost.ts";
import { LAYOUT } from "./flows-app.tsx";
import { clickSetting, pickSetting } from "./in-settings.ts";

const here = dirname(fileURLToPath(import.meta.url));
const sample = readFileSync(
  join(here, "../../source-desktop/fixtures/flows/sample.review/1.2.0.json"),
  "utf8",
);
const FLOWS = "/m/desktop/crates/tamma-workflows/flows";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});

afterEach(cleanup);

async function start(
  prepare: (host: MemoryHost) => void = () => {},
  tab: "json" | "split" = "json",
) {
  const host = new MemoryHost({
    settings: { checkouts: { desktop: "/m/desktop" } },
    files: {
      [`${FLOWS}/sample.review/1.2.0.json`]: sample,
      [`${FLOWS}/sample.review/1.3.0.json`]: sample
        .replace("1.2.0", "1.3.0")
        .replace("count > 0", "count > 5"),
    },
  });
  prepare(host);
  render(<App host={host} initialTab={tab} />);
  fireEvent.click(await screen.findByTestId("flow-sample.review"));
  await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe("sample.review"));
  pickSetting("engine", "2");
  fireEvent.click(screen.getByTestId("side-run"));
  return host;
}

const titleOf = (text: string): string => JSON.parse(text).title;

const status = () => screen.getByTestId("run-status").textContent;
const click = (id: string) => fireEvent.click(screen.getByTestId(id));
const disabled = (id: string) => (screen.getByTestId(id) as HTMLButtonElement).disabled;
const say = (control: string) => JSON.stringify({ control });
/** Waits until an order can be given at a pause: not for the second click of the one before. */
const paused = () =>
  waitFor(() => {
    expect(status()).toBe("Paused");
    expect(disabled("order-resume")).toBe(false);
  });
/** The status of a runner that takes results as Lite or Brain does. */
const other = (
  status: RunnerStatus,
  standIns: Record<"everyVisit" | "eachVisit" | "normalVisit" | "answers" | "whole", boolean>,
): RunnerStatus => {
  if (status.state !== "ready") throw new Error("it is");
  const { modes } = status.supports;
  return {
    ...status,
    supports: { ...status.supports, modes: { ...modes, sandbox: { ...modes.sandbox!, standIns } } },
  };
};

describe("the Run panel", () => {
  it("says that there is no runner, and where it is being built", async () => {
    const host = await start((h) => {
      h.runner.status = {
        state: "missing",
        why: "This checkout has no flow runner yet.",
        issue: "o/r#963",
      };
    });
    const note = await screen.findByTestId("no-runner");
    expect(note.textContent).toContain("no flow runner yet");
    expect(note.textContent).toContain("o/r#963");
    expect(screen.queryByTestId("run")).toBeNull();
    expect(screen.queryByTestId("simulated")).toBeNull();
    host.runner.status = { state: "unavailable", why: "Not on Windows yet." };
    fireEvent.click(within(note).getByText("Look again"));
    expect(await screen.findByText("Not on Windows yet.")).toBeDefined();
  });

  it("calls a simulated run simulated, before, during, after and in the history", async () => {
    await start();
    expect((await screen.findByTestId("simulated")).textContent).toContain("Simulated");
    click("mode-sandbox");
    click("run");
    await waitFor(() => expect(status()).toBe("Finished"));
    expect(screen.getByTestId("simulated")).toBeDefined();
    click("run-back");
    expect(within(screen.getByTestId("run-item")).getByText("simulated")).toBeDefined();
  });

  it("a dry run needs a project", async () => {
    const host = await start();
    const run = await screen.findByTestId("run");
    expect((run as HTMLButtonElement).disabled).toBe(true);
    host.runner.next.project = "/home/me/project";
    click("pick-project");
    await screen.findByText("/home/me/project");
    click("run");
    await waitFor(() => expect(host.runner.requests).toHaveLength(1));
    expect(host.runner.requests[0]).toMatchObject({ mode: "dry-run", engine: 2 });
  });

  it("offers only what the runner supports", async () => {
    await start((h) => {
      h.runner.status = {
        state: "ready",
        simulated: true,
        supports: {
          modes: {
            sandbox: {
              orders: ["resume", "abort"],
              project: false,
              standIns: null,
              versions: false,
              script: false,
            },
          },
          engine: false,
          validate: false,
        },
      };
    });
    await screen.findByTestId("mode-sandbox");
    expect(screen.queryByTestId("mode-dry-run")).toBeNull();
    expect(screen.queryByTestId("run-engine")).toBeNull();
    expect(screen.queryByTestId("stand-ins")).toBeNull();
    click("run-steps");
    await waitFor(() => expect(status()).toBe("Paused"));
    expect(screen.getByTestId("order-resume")).toBeDefined();
    expect(screen.queryByTestId("order-step")).toBeNull();
    expect(screen.queryByTestId("order-pause")).toBeNull();
    click("order-abort");
    await waitFor(() => expect(status()).toBe("Aborted"));
  });

  it("pauses, shows the step's inputs, steps once for two clicks, and goes on", async () => {
    const host = await start();
    await screen.findByTestId("add-breakpoint");
    click("mode-sandbox");
    fireEvent.change(screen.getByTestId("add-breakpoint"), { target: { value: "scan" } });
    click("run");
    await waitFor(() => expect(status()).toBe("Paused"));
    // Each input by its title, with the file's name in a tooltip, and the JSON a click away.
    const detail = screen.getByTestId("step-detail");
    const entries = within(detail).getByText("Max entries", { selector: "dt" });
    expect(entries.getAttribute("title")).toBe("max_entries");
    const deadline = within(detail).getByText("Deadline", { selector: "dt" });
    expect(deadline.getAttribute("title")).toBe("deadline_ms");
    expect(deadline.nextElementSibling?.textContent).toBe("1 second");
    const words = detail.cloneNode(true) as HTMLElement;
    for (const e of words.querySelectorAll("details")) e.remove();
    expect(words.textContent).not.toContain("max_entries");
    expect(detail.querySelector("details pre")?.textContent).toContain('"max_entries"');
    expect(detail.querySelector("details pre")?.textContent).toContain('"deadline_ms": 1000');
    await paused();
    click("order-step");
    await waitFor(() => expect(screen.queryByTestId("ran-any-1")).not.toBeNull());
    await waitFor(() => expect(status()).toBe("Paused"));
    // The second click of a slow double click, at the next pause.
    await new Promise((r) => setTimeout(r, 130));
    click("order-step");
    await paused();
    expect(host.runner.orders).toEqual([say("step")]);
    click("order-resume");
    await waitFor(() => expect(status()).toBe("Finished"));
    click("ran-scan-1");
    expect(screen.getByTestId("step-detail").textContent).toContain("Outputs");
  });

  it("stands in for a step's result as Desktop takes it, and saves and loads it", async () => {
    const host = await start((h) => {
      h.runner.next.project = "/home/me/project";
    });
    await screen.findByTestId("pick-project");
    click("pick-project");
    await screen.findByText("/home/me/project");
    fireEvent.change(screen.getByTestId("add-stand-in"), { target: { value: "scan" } });
    // Desktop takes one whole result for each step, and no result apart from its outcome.
    expect(screen.queryByLabelText("When scan gets it")).toBeNull();
    expect(screen.getByTestId("run-why").textContent).toContain("choose the outcome");
    expect(disabled("run")).toBe(true);
    fireEvent.change(screen.getByLabelText("Outcome for scan"), { target: { value: "found" } });
    expect(disabled("run")).toBe(false);

    // What cannot be read is neither run nor saved as what was there before.
    const outputs = () => screen.getByLabelText("Outputs for scan") as HTMLInputElement;
    fireEvent.change(outputs(), { target: { value: '{"count": 9}' } });
    fireEvent.change(outputs(), { target: { value: '{"count": 9' } });
    expect(outputs().getAttribute("aria-invalid")).toBe("true");
    expect(outputs().value).toBe('{"count": 9');
    for (const id of ["run", "run-steps", "save-stand-ins"]) expect(disabled(id), id).toBe(true);
    expect(screen.getByTestId("run-why").textContent).toContain("scan are not a JSON object");
    // It is still wrong after a look at something else.
    click("side-inspector");
    click("side-run");
    expect(outputs().value).toBe('{"count": 9');
    expect(disabled("run")).toBe(true);
    fireEvent.change(outputs(), { target: { value: '{"count": 9}' } });
    for (const id of ["run", "run-steps", "save-stand-ins"]) expect(disabled(id), id).toBe(false);

    fireEvent.change(screen.getByTestId("add-stand-in"), { target: { value: "ask" } });
    fireEvent.change(screen.getByLabelText("Outcome for ask"), { target: { value: "rejected" } });
    click("run");
    await waitFor(() => expect(status()).toBe("Finished"));
    expect(JSON.parse(host.runner.requests[0]?.standIns ?? "")).toEqual({
      scan: { outcome: "found", output: { count: 9 } },
      ask: { outcome: "rejected", output: {} },
    });
    // Version 1.3.0 wants more than 5; and then the person says no.
    expect(screen.getByTestId("ran-any-1").textContent).toContain("case 1");
    expect(screen.getByTestId("ran-ask-1").textContent).toContain("rejected");
    expect(screen.getByTestId("ran-ask-1").textContent).toContain("as set for this run");

    click("run-back");
    // The form is as it was left.
    expect(screen.getByTestId("mode-dry-run").getAttribute("aria-pressed")).toBe("true");
    click("save-stand-ins");
    await waitFor(() => expect(host.runner.saved.size).toBe(1));
    const [name, text] = [...host.runner.saved][0]!;
    expect(name).toBe("sample.review-stand-ins.json");
    fireEvent.click(screen.getByLabelText("Remove the stand-in for scan"));
    expect(screen.queryByLabelText("Outputs for scan")).toBeNull();
    host.runner.next.standIns = { path: "/saved/x.json", text };
    click("load-stand-ins");
    await waitFor(() => expect(outputs().value).toBe('{"count":9}'));
    host.runner.next.standIns = { path: "/saved/x.json", text: text.replace("review", "other") };
    click("load-stand-ins");
    expect((await screen.findByTestId("run-error")).textContent).toContain("sample.other");
  });

  it("offers results and answers visit by visit to a runner that takes them so", async () => {
    await start((h) => {
      h.runner.status = other(h.runner.status, {
        everyVisit: true,
        eachVisit: true,
        normalVisit: false,
        answers: true,
        whole: false,
      });
    });
    await screen.findByTestId("mode-sandbox");
    click("mode-sandbox");
    fireEvent.change(screen.getByTestId("add-stand-in"), { target: { value: "ask" } });
    fireEvent.change(screen.getByLabelText("Answer for ask"), { target: { value: "rejected" } });
    fireEvent.change(screen.getByLabelText("When ask gets it"), { target: { value: "visits" } });
    expect((screen.getByLabelText("Answer for ask, visit 1") as HTMLSelectElement).value).toBe(
      "rejected",
    );
    fireEvent.click(screen.getByText("+ visit 2"));
    expect(screen.getByTestId("stand-in-ask").textContent).toContain("an answer for every visit");
  });

  it("undo in its fields is the field's own, not the flow's", async () => {
    await start();
    await screen.findByTestId("add-stand-in");
    fireEvent.change(screen.getByTestId("add-stand-in"), { target: { value: "scan" } });
    const z = { key: "z", ctrlKey: true, metaKey: false };
    // The event goes on to the browser, which undoes the text.
    expect(fireEvent.keyDown(screen.getByLabelText("Outputs for scan"), z)).toBe(true);
    expect(fireEvent.keyDown(screen.getByTestId("run"), z)).toBe(false);
  });

  it("stops the run before it goes to another checkout", async () => {
    const host = await start();
    await screen.findByTestId("mode-sandbox");
    click("mode-sandbox");
    click("run-steps");
    await paused();
    host.next.folder = "/m/desktop";
    host.runner.failStop = new Error("it does not end");
    clickSetting("change-product");
    expect((await screen.findByTestId("note")).textContent).toContain("it does not end");
    expect(host.runner.alive).toBe(1);
    host.next.folder = "/m/desktop";
    let alive = -1;
    const set = host.setCheckout.bind(host);
    host.setCheckout = (...args) => {
      alive = host.runner.alive;
      return set(...args);
    };
    clickSetting("change-product");
    await waitFor(() => expect(alive).toBe(0));
    await waitFor(() => expect(status()).toBe("Aborted"));
  });

  describe("with the flows in a checkout of their own", () => {
    /** A sandbox run of Desktop's that has paused, with a Lite checkout chosen too. */
    async function pausedRun() {
      const host = new MemoryHost({
        settings: { flows: "/m/flows", checkouts: { desktop: "/m/desktop", lite: "/m/lite" } },
        files: {
          "/m/flows/flows.json": LAYOUT,
          "/m/flows/local/sample.review/1.2.0.json": sample,
          "/m/desktop/crates/tamma-workflows/Cargo.toml": "",
          "/m/desktop2/crates/tamma-workflows/Cargo.toml": "",
          "/m/lite/crates/tamma-brain-core/Cargo.toml": "",
        },
      });
      render(<App host={host} initialTab="json" />);
      fireEvent.click(await screen.findByTestId("flow-sample.review"));
      await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe("sample.review"));
      pickSetting("engine", "2");
      click("side-run");
      await screen.findByTestId("mode-sandbox");
      click("mode-sandbox");
      click("run-steps");
      await paused();
      const alive: number[] = [];
      const set = host.setCheckout.bind(host);
      host.setCheckout = (...args) => {
        alive.push(host.runner.alive);
        return set(...args);
      };
      return { host, alive };
    }

    it.each([
      ["flows", "change-flows", "/m/flows"],
      ["product", "change-product", "/m/desktop2"],
    ])("stops the run before it changes the %s checkout", async (_, button, folder) => {
      const { host, alive } = await pausedRun();
      host.next.folder = folder;
      host.runner.failStop = new Error("it does not end");
      clickSetting(button);
      expect((await screen.findByTestId("note")).textContent).toContain("it does not end");
      expect(host.runner.alive).toBe(1);
      expect(alive).toEqual([]);
      host.next.folder = folder;
      clickSetting(button);
      await waitFor(() => expect(alive).toEqual([0]));
      await waitFor(() => expect(status()).toBe("Aborted"));
    });

    it("gives up a start that still reads its version when the flows checkout changes", async () => {
      const { host } = await pausedRun();
      click("order-abort");
      await waitFor(() => expect(status()).toBe("Aborted"));
      let go = () => {};
      host.runner.startAfter = new Promise((r) => {
        go = r;
      });
      click("run-back");
      click("run");
      await screen.findByTestId("cancel-start");
      host.next.folder = "/m/flows";
      clickSetting("change-flows");
      await waitFor(() =>
        expect(document.getElementById("main")?.hasAttribute("inert")).toBe(true),
      );
      await new Promise((r) => setTimeout(r, 20));
      go();
      await waitFor(() => expect(screen.getByTestId("note").textContent).toContain("Flows"));
      expect(host.runner.alive).toBe(0);
      // Nothing of it came to be: only the run before it is there.
      expect(screen.queryByTestId("run-status")).toBeNull();
      expect(screen.getAllByTestId("run-item")).toHaveLength(1);
    });

    it("lets it go on when another source's product checkout changes", async () => {
      const { host, alive } = await pausedRun();
      click("source-lite");
      await waitFor(() => expect(screen.getByTestId("source-lite").className).toContain("active"));
      host.next.folder = "/m/lite";
      clickSetting("change-product");
      await waitFor(() => expect(alive).toEqual([1]));
      expect(host.runner.alive).toBe(1);
      click("source-desktop");
      fireEvent.click(await screen.findByTestId("flow-sample.review"));
      await paused();
      click("order-resume");
      await waitFor(() => expect(status()).toBe("Finished"));
    });

    it("shows what another product checkout's runner did on no graph", async () => {
      const { host } = await pausedRun();
      click("order-resume");
      await waitFor(() => expect(status()).toBe("Finished"));
      host.next.folder = "/m/desktop2";
      clickSetting("change-product");
      await waitFor(() => expect(screen.getByTestId("note").textContent).toContain("desktop2"));
      fireEvent.click(await screen.findByTestId("flow-sample.review"));
      expect((await screen.findByTestId("run-misfit")).textContent).toContain(
        "another product folder",
      );
    });
  });

  it("gives up a run that has not started yet", async () => {
    const host = await start();
    let go = () => {};
    host.runner.startAfter = new Promise((r) => {
      go = r;
    });
    await screen.findByTestId("mode-sandbox");
    click("mode-sandbox");
    click("run");
    await screen.findByTestId("cancel-start");
    click("cancel-start");
    go();
    await waitFor(() => expect(screen.queryByTestId("cancel-start")).toBeNull());
    expect(host.runner.alive).toBe(0);
    expect(screen.queryByTestId("run-item")).toBeNull();
    expect(screen.queryByTestId("run-error")).toBeNull();
  });

  it("keeps Abort for as long as the runner is there", async () => {
    const host = await start((h) => {
      h.runner.hangs = true;
    });
    await screen.findByTestId("mode-sandbox");
    click("mode-sandbox");
    click("run");
    await waitFor(() => expect(status()).toBe("Finished"));
    await screen.findByTestId("run-lingers", {}, { timeout: 3000 });
    click("order-abort");
    await waitFor(() => expect(screen.queryByTestId("order-abort")).toBeNull());
    expect(status()).toBe("Finished");
    expect(host.runner.alive).toBe(0);
  });

  it("shows results on the text that ran, and on no other", async () => {
    await start(undefined, "split");
    await screen.findByTestId("mode-sandbox");
    click("mode-sandbox");
    click("run");
    await waitFor(() => expect(status()).toBe("Finished"));
    expect(screen.queryByTestId("run-misfit")).toBeNull();
    expect(screen.getByTestId("run-mark-scan")).toBeDefined();
    expect(screen.getByTestId("graph-simulated").textContent).toContain("Simulated");

    click("side-inspector");
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Another" } });
    click("side-run");
    expect(screen.getByTestId("run-misfit").textContent).toContain("the text that is open");
    expect(screen.queryByTestId("run-mark-scan")).toBeNull();
    expect(screen.queryByTestId("graph-simulated")).toBeNull();
    click("side-inspector");
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: titleOf(sample) } });
    click("side-run");
    expect(screen.queryByTestId("run-misfit")).toBeNull();

    fireEvent.change(screen.getByTestId("version-select"), { target: { value: "1.2.0" } });
    await waitFor(() =>
      expect(screen.getByTestId("run-misfit").textContent).toContain("it ran 1.3.0"),
    );
    expect(screen.queryByTestId("run-mark-scan")).toBeNull();
  });

  it("names the program that runs the flows, and takes another", async () => {
    const program = {
      path: "/m/desktop/target/debug/tamma",
      from: "checkout" as const,
      version: "tamma 1",
    };
    const host = await start((h) => {
      if (h.runner.status.state === "ready") h.runner.status = { ...h.runner.status, program };
    });
    expect((await screen.findByTestId("run-program")).textContent).toBe(program.path);
    expect(screen.queryByTestId("forget-runner")).toBeNull();
    host.runner.next.runner = new Error("/x cannot run flows yet.");
    click("pick-runner");
    expect((await screen.findByTestId("run-error")).textContent).toContain("cannot run flows yet");
    if (host.runner.status.state !== "ready") throw new Error("it is");
    const picked = { ...program, path: "/opt/tamma", from: "picked" as const };
    host.runner.next.runner = { ...host.runner.status, program: picked };
    click("pick-runner");
    await waitFor(() => expect(screen.getByTestId("run-program").textContent).toBe("/opt/tamma"));
    click("forget-runner");
    await waitFor(() => expect(screen.queryByTestId("forget-runner")).toBeNull());
  });

  it("notes a step whose result is not declared, on the step and in the events", async () => {
    const host = await start();
    await screen.findByTestId("mode-sandbox");
    click("mode-sandbox");
    host.runner.extra = [
      { kind: "line", text: '{"type":"stage.started","flowId":"sample.review","stageId":"x"}' },
      { kind: "line", text: '{"type":"stub.undeclared","flowId":"sample.review","stageId":"x"}' },
    ];
    click("run");
    await waitFor(() => expect(status()).toBe("Finished"));
    click("ran-x-1");
    expect(screen.getByTestId("undeclared").textContent).toContain("not declared");
    click("run-tab-events");
    expect(screen.getByTestId("run-log").textContent).toContain("result not declared");
  });

  it("runs the text as it is, with the changes not saved", async () => {
    const host = await start();
    click("side-inspector");
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Changed here" } });
    click("side-run");
    click("mode-sandbox");
    await waitFor(() => expect(screen.getByTestId("run").textContent).toContain("unsaved"));
    click("run");
    await waitFor(() => expect(host.runner.requests[0]?.definition).toContain("Changed here"));
  });

  it("replays a recording against two versions and shows where they part", async () => {
    const host = await start();
    await screen.findByTestId("mode-sandbox");
    click("mode-sandbox");
    click("run");
    await waitFor(() => expect(status()).toBe("Finished"));
    const lines: string[] = [];
    const { simulateRun } = await import("@flow-editor/runner/simulated");
    await simulateRun({ mode: "sandbox", definition: sample, emit: (l) => lines.push(l) }).done;
    host.runner.next.recording = { path: "/runs/one.jsonl", text: lines.join("\n") };
    click("run-back");
    click("mode-replay");
    expect((screen.getByTestId("run") as HTMLButtonElement).disabled).toBe(true);
    click("pick-recording");
    await screen.findByTestId("recording-about");
    // The version it was recorded with, until another is chosen.
    expect((screen.getByTestId("replay-version") as HTMLSelectElement).value).toBe("1.2.0");
    fireEvent.change(screen.getByTestId("replay-against"), { target: { value: "1.3.0" } });
    click("run");
    await waitFor(() =>
      expect(screen.getByTestId("diff-summary").textContent).toMatch(/\d+ differences/),
    );
    const any = screen.getByTestId("diff-any-1");
    expect(any.textContent).toContain("case 1");
    expect(any.textContent).toContain("else");
    expect(any.textContent).toContain("differs");
    expect(screen.getByTestId("diff-scan-1").dataset.kind).toBe("same");
    // The whole run comes first; the first difference stands out, and what follows is quieter.
    const rows = within(screen.getByTestId("run-body")).getAllByRole("row");
    expect(rows[1]).toBe(screen.getByTestId("diff-run"));
    expect(any.className).toContain("first");
    expect(screen.getByTestId("diff-note-1").className).toBe("absent");
    expect(screen.getByTestId("diff-note-1").textContent).toContain("only in 1.2.0");
    // Each version has its own results.
    click("run-part-0");
    click("run-tab-steps");
    expect(screen.getByTestId("ran-any-1").textContent).toContain("case 1");
  });

  it("says that a comparison is incomplete, not that there is no difference", async () => {
    const host = await start();
    await screen.findByTestId("mode-replay");
    const lines: string[] = [];
    const { simulateRun } = await import("@flow-editor/runner/simulated");
    await simulateRun({ mode: "sandbox", definition: sample, emit: (l) => lines.push(l) }).done;
    const text = [...lines.slice(0, -4), "oops"].join("\n");
    host.runner.next.recording = { path: "/runs/cut.jsonl", text };
    click("mode-replay");
    click("pick-recording");
    expect((await screen.findByTestId("recording-about")).textContent).toContain("cannot be read");
    click("run");
    const summary = () => screen.getByTestId("diff-summary").textContent;
    await waitFor(() => expect(summary()).toContain("Comparison incomplete"));
    expect(summary()).not.toContain("No difference");
    expect(screen.getByTestId("diff-gaps").textContent).toContain("stops before its run ended");
    expect(screen.getByTestId("diff-gaps").textContent).toContain("1 line of it cannot be read");
    click("run-back");
    expect(screen.getByTestId("run-item").textContent).toContain("incomplete");
  });

  it("does not replay the run of another flow", async () => {
    const host = await start();
    await screen.findByTestId("mode-replay");
    click("mode-replay");
    host.runner.next.recording = {
      path: "/runs/other.jsonl",
      text: [
        '{"type":"run.started","flowId":"sample.other","flowVersion":"1.0.0"}',
        '{"type":"stage.started","flowId":"sample.other","stageId":"a"}',
      ].join("\n"),
    };
    click("pick-recording");
    await waitFor(() =>
      expect(screen.getByTestId("run-why").textContent).toContain("sample.other"),
    );
    expect((screen.getByTestId("run") as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows what it does not know in the events", async () => {
    await start((h) => {
      h.runner.extra = [
        { kind: "line", text: '{"type":"stage.teleported","flowId":"sample.review"}' },
        { kind: "line", text: "oops" },
      ];
    });
    await screen.findByTestId("mode-sandbox");
    click("mode-sandbox");
    click("run");
    await waitFor(() => expect(status()).toBe("Finished"));
    click("run-tab-events");
    const log = screen.getByTestId("run-log").textContent;
    expect(log).toContain("stage.teleported");
    expect(log).toContain("unknown type");
    expect(log).toContain("not an event");
  });
});
