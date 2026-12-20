/** The made-up flows with a history in the App, and what the tests of the Versions view do there. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EditorView } from "@codemirror/view";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect } from "vitest";
import { VERSIONS_ROOT as ROOT, versionsSeed } from "../fixtures/versions.ts";
import { App } from "../src/App.tsx";
import { MemoryHost, type MemoryHostSeed } from "../src/memoryHost.ts";

export { VERSIONS_ROOT as ROOT } from "../fixtures/versions.ts";

const here = dirname(fileURLToPath(import.meta.url));
const brain = readFileSync(
  join(here, "../../source-brain/fixtures/flows/sample-build/1.1.0.json"),
  "utf8",
);
export const TIDY = `${ROOT}/shared/sample.tidy`;
export const CRAFT = `${ROOT}/lite/craft-pack`;

export function seeded(seed: MemoryHostSeed = {}): MemoryHost {
  const { files, published } = versionsSeed(brain);
  return new MemoryHost({
    settings: { flows: ROOT, checkouts: {} },
    published,
    ...seed,
    files: { ...files, ...seed.files },
  });
}

export const click = (id: string) => fireEvent.click(screen.getByTestId(id));
export const textOf = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
export const setTitle = (v: string) =>
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: v } });
export const choose = (id: string, value: string) =>
  fireEvent.change(screen.getByTestId(id), { target: { value } });
export const pressed = (name: string | RegExp, inside: HTMLElement = document.body) =>
  fireEvent.click(within(inside).getByRole("button", { name }));
export const openVersion = () => textOf(screen.getByTestId("flow-version"));

export async function tidy(host = seeded()) {
  render(<App host={host} initialTab="json" />);
  fireEvent.click(await screen.findByTestId("flow-sample.tidy"));
  await waitFor(() => expect(textOf(screen.getByTestId("flow-id"))).toBe("sample.tidy"));
  return host;
}

export async function craft(part: string, host = seeded()) {
  render(<App host={host} initialTab="json" />);
  fireEvent.click(await screen.findByTestId("source-lite"));
  fireEvent.click(await screen.findByTestId(`part-${part}`));
  await waitFor(() => expect(textOf(screen.getByTestId("flow-id"))).toContain(part));
  return host;
}

/** Opens the Versions view, and one of its pages once everything has been read. */
export async function versions(page?: "history" | "compare" | "callers" | "releases") {
  click("tab-versions");
  await screen.findByTestId("history");
  if (page && page !== "history") {
    click(`versions-${page}`);
    await screen.findByTestId(page);
  }
}

export const rows = () =>
  within(screen.getByTestId("history"))
    .getAllByRole("listitem")
    .map((li) => li.getAttribute("data-version"));
export const changes = () => screen.getAllByTestId("change").map((li) => textOf(li));

/** Puts another text in the JSON view, once that is there: it comes just after the flow's name. */
export async function typeText(text: string) {
  const editor = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(".cm-editor");
    expect(found).not.toBeNull();
    return found as HTMLElement;
  });
  const view = EditorView.findFromDOM(editor)!;
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }));
}
/** A document as its file has it. */
export const written = (doc: unknown) => `${JSON.stringify(doc, null, 2)}\n`;
