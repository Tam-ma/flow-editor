import { useLayoutEffect, useState } from "react";

/**
 * Text being typed that is not in any document yet: a box that writes when it is left, a name
 * not added yet, a note for a dialog. A restart into a new version would lose it, so the editor
 * does not restart while there is any, in any open flow.
 */
const open = new Map<symbol, string>();
const listeners = new Set<() => void>();

const told = () => {
  for (const l of listeners) l();
};

/** What is being typed and is not written yet, each kind once. */
export function typing(): string[] {
  return [...new Set(open.values())];
}

/** Tells when what {@link typing} says changes. */
export function watchTyping(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** While `active`, this component holds text that is typed and not written yet. */
export function useTyping(active: boolean, what = "A box you are typing in"): void {
  const [key] = useState(() => Symbol(what));
  // Before the browser paints: a restart asked for right after a key finds it.
  useLayoutEffect(() => {
    if (!active) return;
    open.set(key, what);
    told();
    return () => {
      open.delete(key);
      told();
    };
  }, [active, what, key]);
}
