import { useSyncExternalStore } from "react";
import type { EditorState, EditorStore } from "./store.ts";

/** The store's current state; re-renders on every change. */
export function useEditorState<Doc>(store: EditorStore<Doc>): EditorState<Doc> {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}

const NOTHING = () => () => {};

/** What went wrong in the store last, while it is not put away; none without a store. */
export function useStoreError<Doc>(store: EditorStore<Doc> | null): string | null {
  return useSyncExternalStore(
    store ? store.subscribe : NOTHING,
    () => store?.getState().error ?? null,
    () => store?.getState().error ?? null,
  );
}
