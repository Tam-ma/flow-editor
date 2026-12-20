// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { MemoryHost } from "../src/memoryHost.ts";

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

async function start(prepare: (host: MemoryHost) => void = () => {}) {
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
  render(<App host={host} initialTab="json" />);
  fireEvent.click(await screen.findByTestId("flow-sample.review"));
  await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe("sample.review"));
  fireEvent.change(screen.getByTestId("engine"), { target: { value: "2" } });
  fireEvent.click(screen.getByTestId("side-run"));
  return host;
}

const status = () => screen.getByTestId("run-status").textContent;
const click = (id: string) => fireEvent.click(screen.getByTestId(id));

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
          modes: ["sandbox"],
          orders: ["resume", "abort"],
          project: false,
          engine: false,
          standIns: null,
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
    expect(screen.getByTestId("step-detail").textContent).toContain("max_entries");
    const step = screen.getByTestId("order-step");
    fireEvent.click(step);
    fireEvent.click(step);
    await waitFor(() => expect(screen.queryByTestId("ran-any-1")).not.toBeNull());
    await waitFor(() => expect(status()).toBe("Paused"));
    expect(host.runner.orders).toEqual(["step"]);
    click("order-resume");
    await waitFor(() => expect(status()).toBe("Finished"));
    click("ran-scan-1");
    expect(screen.getByTestId("step-detail").textContent).toContain("Outputs");
  });

  it("stands in for a step's result, visit by visit, and saves and loads it", async () => {
    const host = await start();
    await screen.findByTestId("mode-sandbox");
    click("mode-sandbox");
    fireEvent.change(screen.getByTestId("add-stand-in"), { target: { value: "scan" } });
    const outputs = screen.getByLabelText("Outputs for scan");
    fireEvent.change(outputs, { target: { value: '{"count": 9' } });
    expect(outputs.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(outputs, { target: { value: '{"count": 9}' } });
    fireEvent.change(screen.getByTestId("add-stand-in"), { target: { value: "ask" } });
    fireEvent.change(screen.getByLabelText("Answer for ask"), { target: { value: "rejected" } });
    fireEvent.change(screen.getByLabelText("When ask gets it"), { target: { value: "visits" } });
    expect(screen.getByLabelText("Answer for ask, visit 1")).toBeDefined();
    click("run");
    await waitFor(() => expect(status()).toBe("Finished"));
    // Version 1.3.0 wants more than 5; and then the person says no.
    expect(screen.getByTestId("ran-any-1").textContent).toContain("case 1");
    expect(screen.getByTestId("ran-ask-1").textContent).toContain("rejected");
    expect(screen.getByTestId("ran-ask-1").textContent).toContain("scripted");

    click("run-back");
    // The form is as it was left.
    expect(screen.getByTestId("mode-sandbox").getAttribute("aria-selected")).toBe("true");
    click("save-stand-ins");
    await waitFor(() => expect(host.runner.saved.size).toBe(1));
    const [name, text] = [...host.runner.saved][0]!;
    expect(name).toBe("sample.review-stand-ins.json");
    fireEvent.click(screen.getByLabelText("Remove the stand-in for scan"));
    expect(screen.queryByLabelText("Outputs for scan")).toBeNull();
    host.runner.next.standIns = { path: "/saved/x.json", text };
    click("load-stand-ins");
    await waitFor(() =>
      expect((screen.getByLabelText("Outputs for scan") as HTMLInputElement).value).toBe(
        '{"count":9}',
      ),
    );
    host.runner.next.standIns = { path: "/saved/x.json", text: text.replace("review", "other") };
    click("load-stand-ins");
    expect((await screen.findByTestId("run-error")).textContent).toContain("sample.other");
  });

  it("notes a step whose result is not declared, on the step and in the events", async () => {
    const host = await start();
    await screen.findByTestId("mode-sandbox");
    click("mode-sandbox");
    host.runner.extra = [
      { kind: "line", text: '{"type":"stage.started","flowId":"sample.review","stage":"x"}' },
      { kind: "line", text: '{"type":"stub.undeclared","flowId":"sample.review","stage":"x"}' },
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
  });

  it("does not replay the run of another flow", async () => {
    const host = await start();
    await screen.findByTestId("mode-replay");
    click("mode-replay");
    host.runner.next.recording = {
      path: "/runs/other.jsonl",
      text: [
        '{"type":"run.started","flowId":"sample.other","flowVersion":"1.0.0"}',
        '{"type":"stage.started","flowId":"sample.other","stage":"a"}',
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
