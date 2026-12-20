import { type KeyboardEvent, useEffect, useRef } from "react";

/**
 * Gives the focus back when a dialog closes: to what had it when `open` became true, or, when
 * that can no longer take it, to the element called `fallback`.
 */
export function useFocusBack(open: boolean, fallback: string): void {
  const from = useRef<Element | null>(null);
  const was = useRef(false);
  // While it is drawn: once it is there, the dialog has the focus.
  if (open && !was.current) from.current = document.activeElement;
  was.current = open;
  useEffect(() => {
    const back = from.current;
    if (open || !back) return;
    from.current = null;
    // Something else took it on purpose.
    if (document.activeElement && document.activeElement !== document.body) return;
    if (back instanceof HTMLElement && back !== document.body) back.focus();
    if (document.activeElement !== back) document.getElementById(fallback)?.focus();
  }, [open, fallback]);
}

/**
 * Ends what is being typed in the inspector, so that it is written to the flow it was typed for.
 * For before another flow takes its place, which may be a while after it was asked for. Half an
 * id is no id: a box marked `data-until-left` is written only when the person leaves it.
 */
export function leaveField(): void {
  const at = typing();
  if (at && !at.hasAttribute("data-until-left")) at.blur();
}

/** Writes what is being typed in the inspector, and leaves the focus there: for a save. */
export function writeField(): void {
  const at = typing();
  at?.blur();
  at?.focus();
}

function typing(): HTMLElement | null {
  const at = document.activeElement;
  return at instanceof HTMLElement && at.closest(".inspector") ? at : null;
}

/**
 * Whether a key only ends or picks a character that is being composed. Safari, and so the Mac app,
 * says it by the key code alone.
 */
export const composing = (e: { nativeEvent: { isComposing: boolean; keyCode: number } }): boolean =>
  e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229;

const FOCUSABLE = "button, input, select, textarea, a[href], [tabindex]";

/** Tab goes round inside a dialog: from its last control to its first, and back. */
export function trapTab(e: KeyboardEvent<HTMLElement>): void {
  if (e.key !== "Tab") return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled,
  );
  const [first, last] = [all[0], all.at(-1)];
  if (!first || !last) return;
  const at = document.activeElement;
  const inside = e.currentTarget.contains(at);
  if (e.shiftKey ? at === first || !inside : at === last || !inside) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  }
}

/**
 * Keeps what the keyboard goes to whole in view, with the ring around it. The browser scrolls a
 * field of several lines only as far as its cursor, and may leave the rest of it cut off.
 * Under the pointer nothing moves, and the graph and the JSON view follow the focus themselves.
 */
export function useFocusInView(): void {
  useEffect(() => {
    let byKey = false;
    const onKey = (e: globalThis.KeyboardEvent) => {
      byKey = e.key === "Tab";
    };
    const onPointer = () => {
      byKey = false;
    };
    const onFocus = ({ target }: FocusEvent) => {
      if (!byKey || !(target instanceof HTMLElement)) return;
      if (target.closest(".react-flow, .cm-editor")) return;
      target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("focusin", onFocus);
    };
  }, []);
}
