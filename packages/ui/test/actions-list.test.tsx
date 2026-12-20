// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { ActionList, START } from "../src/actions/ActionList.tsx";
import type { ActionEntry } from "../src/actions/entries.ts";

afterEach(cleanup);

/** 350 entries in 16 groups, and how often the list has drawn one. */
function many() {
  const drawn = { rows: 0 };
  const entries = Array.from({ length: 350 }, (_, i): ActionEntry => {
    const group = { id: `g${i % 16}`, title: `Group ${i % 16}` };
    return {
      key: `step:a${i}`,
      id: `a${i}`,
      title: `Action ${i}`,
      group,
      use: i < 8 ? "step" : "none",
      kind: "action",
      // Only a row that is drawn asks for this.
      get waits() {
        drawn.rows++;
        return false;
      },
      limits: [],
      missing: [],
      details: [],
      raw: null,
    };
  });
  return { drawn, entries };
}
const usable = (e: ActionEntry) => e.use !== "none";

function List(props: { entries: ActionEntry[] }) {
  const [place, setPlace] = useState(START);
  return (
    <ActionList
      entries={props.entries}
      place={place}
      onPlace={setPlace}
      onPick={() => {}}
      follow
      usable={usable}
      usableWord="Usable"
    />
  );
}

it("draws only the headings of a long list, those with something usable first", () => {
  const { drawn, entries } = many();
  render(<List entries={entries} />);
  expect(drawn.rows).toBe(0);
  const headings = screen.getAllByTestId(/^action-group-/);
  expect(headings).toHaveLength(16);
  expect(headings[0]!.textContent).toContain("1 of 22 usable");
  expect(headings[15]!.textContent).not.toContain("usable");
});

it("draws the rows of the group that is opened, and then only the two an arrow key changes", () => {
  const { drawn, entries } = many();
  render(<List entries={entries} />);
  fireEvent.click(screen.getByTestId("action-group-g0"));
  expect(drawn.rows).toBe(22);
  const box = screen.getByTestId("action-search");
  fireEvent.keyDown(box, { key: "ArrowDown" });
  fireEvent.keyDown(box, { key: "ArrowDown" });
  drawn.rows = 0;
  fireEvent.keyDown(box, { key: "ArrowDown" });
  expect(drawn.rows).toBe(2);
});

it("draws no row again that a longer search still finds", () => {
  const { drawn, entries } = many();
  render(<List entries={entries} />);
  const box = screen.getByTestId("action-search");
  fireEvent.change(box, { target: { value: "action 3" } });
  expect(drawn.rows).toBeGreaterThan(0);
  drawn.rows = 0;
  fireEvent.change(box, { target: { value: "action 34" } });
  expect(screen.getAllByTestId(/^action-step:/)).toHaveLength(14);
  expect(drawn.rows).toBe(0);
});

it("goes through headings and actions by key, folds with Enter, and clears with Escape", () => {
  const { entries } = many();
  render(<List entries={entries} />);
  const box = screen.getByTestId<HTMLInputElement>("action-search");
  const at = () =>
    document.getElementById(box.getAttribute("aria-activedescendant") ?? "")?.dataset.testid;
  fireEvent.keyDown(box, { key: "ArrowDown" });
  expect(at()).toBe("action-group-g0");
  fireEvent.keyDown(box, { key: "Enter" });
  fireEvent.keyDown(box, { key: "ArrowDown" });
  expect(at()).toBe("action-step:a0");
  fireEvent.keyDown(box, { key: "ArrowUp" });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(screen.queryByTestId("action-step:a0")).toBeNull();
  fireEvent.change(box, { target: { value: "submarine" } });
  expect(screen.getByTestId("no-match").textContent).toContain("submarine");
  fireEvent.keyDown(box, { key: "Escape" });
  expect(box.value).toBe("");
});

it("points to no list, and adds nothing, when nothing matches", () => {
  const { entries } = many();
  render(<List entries={entries} />);
  const box = screen.getByTestId<HTMLInputElement>("action-search");
  expect(document.getElementById(box.getAttribute("aria-controls") ?? "")).toBeTruthy();
  fireEvent.change(box, { target: { value: "submarine" } });
  expect(box.hasAttribute("aria-controls")).toBe(false);
  expect(box.getAttribute("aria-expanded")).toBe("false");
  expect(box.hasAttribute("aria-activedescendant")).toBe(false);
});
