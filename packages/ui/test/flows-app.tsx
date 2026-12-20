/** A made-up flows checkout, and what the App tests do with it. Import it from a jsdom test. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import { App } from "../src/App.tsx";
import { MemoryHost, type MemoryHostSeed } from "../src/memoryHost.ts";

// jsdom replaces URL, so build the path from this file's own path.
const here = dirname(fileURLToPath(import.meta.url));
export const flowText = readFileSync(
  join(here, "../../source-desktop/fixtures/flows/sample.repos.list/1.0.0.json"),
  "utf8",
);
export const packText = (name: string) =>
  readFileSync(join(here, "../../source-lite/fixtures/packs/sample-pack", name), "utf8");

export const ROOT = "/m/flows";
export const LAYOUT = JSON.stringify({
  layout_version: 1,
  sources: {
    shared: { path: "shared" },
    local: { path: "local" },
    brain: { path: "brain" },
    lite: { path: "lite" },
  },
});
export const flow = (id: string, version = "1.0.0") =>
  flowText
    .replace('"id": "sample.repos.list"', `"id": "${id}"`)
    .replace('"version": "1.0.0"', `"version": "${version}"`);
export const LOCAL = `${ROOT}/local/sample.one`;
export const PACK = `${ROOT}/lite/sample-pack`;

export function seeded(seed: MemoryHostSeed = {}): MemoryHost {
  return new MemoryHost({
    settings: { flows: ROOT, checkouts: {} },
    published: [`${LOCAL}/1.0.0.json`, `${PACK}/1.0.0.json`, `${PACK}/1.1.0.json`],
    ...seed,
    files: {
      [`${ROOT}/flows.json`]: LAYOUT,
      [`${LOCAL}/1.0.0.json`]: flow("sample.one"),
      [`${ROOT}/shared/sample.common/1.0.0.json`]: flow("sample.common"),
      [`${PACK}/1.0.0.json`]: packText("pack.json"),
      [`${PACK}/1.1.0.json`]: packText("pack-1.1.0.json"),
      [`${PACK}/1.1.1.json`]: packText("pack-1.1.1.json"),
      ...seed.files,
    },
  });
}

/** What jsdom lacks and the views use. */
export function fillJsdom() {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
}

export async function start(host = seeded()) {
  render(<App host={host} initialTab="json" />);
  await screen.findByTestId("flow-sample.one");
  return host;
}
export const fileShown = () =>
  (screen.getByTestId("version-select") as HTMLSelectElement).selectedOptions[0]?.textContent;
export const click = (id: string) => fireEvent.click(screen.getByTestId(id));
export const saveButton = () => screen.getByTestId("save") as HTMLButtonElement;
export const note = () => screen.queryByTestId("note")?.textContent ?? "";
export const setTitle = (v: string) =>
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: v } });
export const open = async (id: string) => {
  click(`flow-${id}`);
  await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe(id));
};
export const json = (host: MemoryHost, path: string) => JSON.parse(host.files.get(path) ?? "null");

export async function lite(host = seeded()) {
  await start(host);
  click("source-lite");
  await screen.findByTestId("part-quick-card");
  return host;
}
export const openPart = async (id: string) => {
  click(`part-${id}`);
  await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toContain(id));
};
