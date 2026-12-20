// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { HostError } from "../src/host.ts";
import { MemoryHost, type MemoryHostSeed } from "../src/memoryHost.ts";

// jsdom replaces URL, so build the path from this file's own path.
const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) =>
  readFileSync(join(here, "../../source-desktop/fixtures/flows", name), "utf8");
const contract = (name: string) =>
  readFileSync(join(here, "../../source-desktop/contract", name), "utf8");

const ROOT = "/m/desktop";
const FLOWS = `${ROOT}/crates/tamma-workflows/flows`;
const MOD = /Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };

function seeded(
  settings: MemoryHostSeed["settings"] = {
    checkouts: { desktop: ROOT },
  },
): MemoryHost {
  return new MemoryHost({
    settings,
    files: {
      [`${FLOWS}/sample.repos.list/1.0.0.json`]: fixture("sample.repos.list/1.0.0.json"),
      [`${FLOWS}/sample.review/1.2.0.json`]: fixture("sample.review/1.2.0.json"),
    },
  });
}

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

async function start(host = seeded()) {
  render(<App host={host} initialTab="json" />);
  await screen.findByTestId("flow-sample.repos.list");
  return host;
}

async function openFlow(id: string) {
  fireEvent.click(screen.getByTestId(`flow-${id}`));
  await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe(id));
}

const settings = () => screen.queryByRole("dialog", { name: "Settings" });

describe("the settings", () => {
  it("hold the folders, the colours and the engine, and none of them is in the sidebar", async () => {
    await start();
    const sidebar = screen.getByTestId("sidebar");
    expect(within(sidebar).queryByTestId("change-flows")).toBeNull();
    expect(within(sidebar).queryByTestId("mode")).toBeNull();
    expect(screen.queryByTestId("engine")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = settings() as HTMLElement;
    expect(within(dialog).getByTestId("product-path").textContent).toBe(ROOT);
    expect(within(dialog).getByTestId("change-flows")).toBeTruthy();
    expect(within(dialog).getByTestId("change-product")).toBeTruthy();
    expect(within(dialog).getByTestId("mode")).toBeTruthy();
    const engine = within(dialog).getByTestId("engine") as HTMLSelectElement;
    expect([...engine.options].map((o) => o.textContent)).toContain("Engine 1, in use today");
    // Words a person can read, with what each is for.
    expect(dialog.textContent).toMatch(/Flows folder/);
    expect(dialog.textContent).not.toMatch(/checkout|stub|contract|assumed|current/i);
  });

  it("open with the keyboard, close with Escape, and give the focus back", async () => {
    await start();
    const gear = screen.getByRole("button", { name: "Settings" });
    gear.focus();
    fireEvent.keyDown(window, { key: ",", ...MOD });
    expect(settings()).toBeTruthy();
    fireEvent.keyDown(settings() as HTMLElement, { key: "Escape" });
    expect(settings()).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(gear));
  });

  it("change the engine the flows are checked against", async () => {
    const host = seeded();
    const catalog = JSON.parse(contract("action-catalog.stub.json"));
    catalog.engine.current = 2;
    host.files.set(`${FLOWS}/flow-catalog.v1.json`, JSON.stringify(catalog));
    await start(host);
    await openFlow("sample.review");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const engine = screen.getByTestId("engine") as HTMLSelectElement;
    expect(engine.value).toBe("2");
    fireEvent.change(engine, { target: { value: "1" } });
    fireEvent.keyDown(settings() as HTMLElement, { key: "Escape" });
    // The problems say what they were checked for.
    await waitFor(() =>
      expect(screen.getByTestId("checked-for").textContent).toBe("Checked for engine 1, older"),
    );
  });

  it("say which of the editor's own copies the open flow is checked by, only when it matters", async () => {
    const host = seeded();
    // A catalog that offers format 2, whose rules the folder does not have.
    const offers2 = { ...JSON.parse(contract("action-catalog.stub.json")), definitionFormat: 2 };
    host.files.set(`${FLOWS}/flow-catalog.v1.json`, JSON.stringify(offers2));
    host.files.set(`${FLOWS}/shared-flow.schema.json`, contract("shared-flow.schema.v1.json"));
    await start(host);
    const own = () => {
      fireEvent.click(screen.getByRole("button", { name: "Settings" }));
      const text = within(settings() as HTMLElement).queryByTestId("own-copies")?.textContent;
      fireEvent.keyDown(settings() as HTMLElement, { key: "Escape" });
      return text ?? "";
    };
    expect(own()).toBe("");
    // Its format has its rules in the folder.
    await openFlow("sample.repos.list");
    expect(own()).toBe("");
    await openFlow("sample.review");
    expect(own()).toContain("flow-definition.v2.schema.json");
    expect(own()).toContain("the rules for flows of format 2");
    // Nothing of it is above the work.
    expect(screen.queryByTestId("stub-banner")).toBeNull();
  });
});

describe("the first start", () => {
  it("has one clear button to choose the flows folder", async () => {
    const host = seeded({ checkouts: {} });
    render(<App host={host} />);
    const card = await screen.findByRole("heading", { name: "Choose your flows folder" });
    expect(card).toBeTruthy();
    expect(screen.getByTestId("folder-state").textContent).toBe("No flows folder");
    host.next.folder = ROOT;
    fireEvent.click(screen.getByTestId("choose-flows"));
    await waitFor(() => expect(host.calls).toContain("pickFolder"));
  });
});

describe("a folder that was chosen and is no longer there", () => {
  it("is told from one never chosen: in the sidebar, above the work and in the settings", async () => {
    const host = seeded({ checkouts: { desktop: "/m/gone" } });
    await expect(host.readContract("desktop")).rejects.toMatchObject({ kind: "missing" });
    render(<App host={host} />);
    const lost = await screen.findByTestId("folder-lost");
    expect(lost.textContent).toContain("The Desktop folder /m/gone cannot be opened");
    expect(lost.textContent).toContain("the editor's own copies");
    expect(screen.getByTestId("folder-state").textContent).toBe("Desktop folder cannot be opened");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = settings() as HTMLElement;
    expect(within(dialog).getByTestId("product-path").textContent).toContain("/m/gone");
    expect(within(dialog).getByTestId("product-lost").textContent).toContain("cannot be opened");
    expect(dialog.textContent).not.toContain("No Desktop folder is chosen");
  });

  it("is never taken for none chosen", async () => {
    const host = seeded({ checkouts: {} });
    await expect(host.readContract("desktop")).rejects.toMatchObject({ kind: "not-a-checkout" });
  });
});

describe("the sidebar", () => {
  it("says in a word when a folder cannot be read, and opens the settings", async () => {
    const host = seeded();
    host.failNext.readContract = new HostError("io", "disk on fire");
    await start(host);
    const state = await screen.findByTestId("folder-state");
    expect(state.textContent).toBe("Desktop folder unreadable");
    fireEvent.click(state);
    expect(settings()).toBeTruthy();
  });

  it("says so when the flows cannot be listed, and offers the settings", async () => {
    const host = seeded();
    host.failNext.listFlows = new HostError("io", "permission denied");
    render(<App host={host} initialTab="json" />);
    const state = await screen.findByTestId("folder-state");
    expect(state.textContent).toBe("Flows folder unreadable");
    const card = screen.getByTestId("unlisted");
    expect(card.textContent).toContain("No flows to show");
    expect(card.textContent).not.toContain("undefined");
    expect(screen.getByTestId("flow-list").textContent).toBe("No flows to show yet.");
    fireEvent.click(within(card).getByRole("button", { name: "Open settings" }));
    expect(settings()).toBeTruthy();
  });

  it("keeps the failure to list the flows until they are listed: it cannot be put away", async () => {
    const host = seeded();
    host.failNext.listFlows = new HostError("io", "permission denied");
    render(<App host={host} initialTab="json" />);
    const failed = await screen.findByTestId("list-error");
    expect(failed.textContent).toContain("permission denied");
    expect(within(failed).queryByRole("button", { name: "Put this message away" })).toBeNull();
    expect(screen.getByTestId("unlisted")).toBeTruthy();
    // Read again, it works: the failure goes.
    fireEvent.click(within(failed).getByRole("button", { name: "Read again" }));
    await screen.findByTestId("flow-sample.repos.list");
    expect(screen.queryByTestId("list-error")).toBeNull();
    expect(screen.queryByTestId("unlisted")).toBeNull();
  });
});
