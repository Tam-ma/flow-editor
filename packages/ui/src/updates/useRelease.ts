import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Page, type ReleaseHost, Updates, type Work } from "./model.ts";

/**
 * Why the note on the system's warning shows: by itself, the first time the install opens, or
 * because the owner asked for it again.
 */
export type Warning = "first" | "asked";

/**
 * The editor's updates, looked for from when the window opens, and the note on the system's
 * warning: shown by itself the first time the install opens, and again when asked.
 */
export function useRelease(
  release: ReleaseHost | undefined,
  /** What a restart would lose, read when it is asked for. */
  work: () => Work,
  /** Tells of changes to the work that do not render the window, such as a run's. */
  watch: (listener: () => void) => () => void,
  /** Stops editing and new operations at once, for a restart; gives what lets them go on. */
  freeze: () => () => void = () => () => {},
  /** What a restart forgets, and how the person is told so. */
  forgets?: Pick<Page, "open" | "leave">,
) {
  const updates = useMemo(() => (release ? new Updates(release) : null), [release]);
  const latest = useRef({ work, freeze, forgets });
  latest.current = { work, freeze, forgets };
  useEffect(() => {
    if (!updates) return;
    updates.page({
      work: () => latest.current.work(),
      freeze: () => latest.current.freeze(),
      open: async () => (await latest.current.forgets?.open?.()) ?? [],
      leave: async (points) => (await latest.current.forgets?.leave?.(points)) ?? true,
    });
    updates.start();
    return () => updates.stop();
  }, [updates]);
  // What a restart would lose: looked at after every render, which each change to it brings.
  useEffect(() => {
    updates?.setWork(work());
  });
  useEffect(() => {
    if (!updates) return;
    return watch(() => updates.setWork(latest.current.work()));
  }, [updates, watch]);

  const [warning, setWarning] = useState<Warning | null>(null);
  /** The mark could not be written when the note showed: it is tried again when it is closed. */
  const unmarked = useRef(false);
  useEffect(() => {
    if (!release) return;
    let live = true;
    release.firstRun().then(
      (first) => {
        if (!live || !first) return;
        setWarning((w) => w ?? "first");
        // Seen once it shows: closing the window or the editor ending does not bring it back.
        release.sawFirstRun().then(
          () => {
            unmarked.current = false;
          },
          () => {
            unmarked.current = true;
          },
        );
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [release]);
  const closeWarning = useCallback(() => {
    setWarning(null);
    if (unmarked.current) {
      unmarked.current = false;
      // Once more; if it fails again, the note shows again when the editor next opens.
      release?.sawFirstRun().catch(() => {});
    }
  }, [release]);
  const showWarning = useCallback(() => setWarning("asked"), []);
  return { updates, warning, showWarning, closeWarning };
}
