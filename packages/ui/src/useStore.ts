import { useSyncExternalStore } from "react";
import type { EditorState, EditorStore } from "./store.ts";

/** The store's current state; re-renders on every change. */
export function useEditorState<Doc>(store: EditorStore<Doc>): EditorState<Doc> {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
