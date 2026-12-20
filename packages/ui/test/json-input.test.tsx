// @vitest-environment jsdom
// A value in a field of free JSON, with whole numbers too large for JavaScript to tell apart.
import { trackSource } from "@flow-editor/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JsonInput } from "../src/components/controls.tsx";

afterEach(cleanup);

const TEXT = '{"x": [9007199254740992, 9007199254740993]}';

function shown(onChange = vi.fn()) {
  const doc = trackSource(TEXT, JSON.parse(TEXT)) as { x: unknown };
  render(<JsonInput id="x" label="x" value={doc.x} onChange={onChange} />);
  return { box: screen.getByLabelText("x") as HTMLTextAreaElement, onChange };
}

describe("a large whole number in a field of JSON", () => {
  it("is shown as the file writes it", () => {
    expect(shown().box.value).toBe("[9007199254740992, 9007199254740993]");
  });

  it("is not written when it cannot be told from another, and the JSON view is named", () => {
    const { box, onChange } = shown();
    fireEvent.change(box, { target: { value: "[9007199254740993]" } });
    fireEvent.blur(box);
    expect(onChange).not.toHaveBeenCalled();
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("status").textContent).toMatch(
      /9007199254740993 is too large to write exactly: edit it in the JSON/,
    );
    fireEvent.change(box, { target: { value: "[1, 2]" } });
    fireEvent.blur(box);
    expect(onChange).toHaveBeenCalledWith([1, 2]);
  });
});
