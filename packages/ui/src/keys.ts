/** Whether this is a Mac, where the shortcuts' key is ⌘; it is Ctrl everywhere else. */
export const onMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

/** A shortcut as it is written on this machine: `⇧⌘B`, or `Ctrl+Shift+B`. */
export const keysOf = (key: string, shift = false) =>
  onMac() ? `${shift ? "⇧" : ""}⌘${key}` : `Ctrl+${shift ? "Shift+" : ""}${key}`;

/**
 * Whether an event is a shortcut for the app to act on: with this machine's shortcut key and not
 * the other's (Ctrl+B moves the cursor in a Mac's text fields), not already handled, and not part
 * of writing a character.
 */
export const isShortcut = (e: KeyboardEvent) =>
  !e.defaultPrevented &&
  !e.isComposing &&
  !e.altKey &&
  (onMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
