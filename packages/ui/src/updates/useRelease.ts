import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ReleaseHost, Updates, type Work } from "./model.ts";

/**
 * The editor's updates, looked for from when the window opens, and the note on the system's
 * warning: shown by itself the first time the install opens, and again when asked.
 */
export function useRelease(
  release: ReleaseHost | undefined,
  work: () => Work,
  /** Tells of changes to the work that do not render the window, such as a run's. */
  watch: (listener: () => void) => () => void,
) {
  const updates = useMemo(() => (release ? new Updates(release) : null), [release]);
  useEffect(() => {
    if (!updates) return;
    updates.start();
    return () => updates.stop();
  }, [updates]);
  // What a restart would lose: looked at after every render, which each change to it brings.
  useEffect(() => {
    updates?.setWork(work());
  });
  const latest = useRef(work);
  latest.current = work;
  useEffect(() => {
    if (!updates) return;
    return watch(() => updates.setWork(latest.current()));
  }, [updates, watch]);
  const [warning, setWarning] = useState(false);
  useEffect(() => {
    let live = true;
    release?.firstRun().then(
      (first) => live && first && setWarning(true),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [release]);
  const closeWarning = useCallback(() => {
    setWarning(false);
    release?.sawFirstRun().catch(() => {});
  }, [release]);
  const showWarning = useCallback(() => setWarning(true), []);
  return { updates, warning, showWarning, closeWarning };
}
