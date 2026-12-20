import type { ActionCatalog, NodeKind } from "@flow-editor/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { composing } from "../focus.ts";
import type { Listing } from "../host.ts";
import type { SourceContract, SourceDef } from "../sources.ts";
import type { EditorStore } from "../store.ts";
import type { Reader } from "../versions/read.ts";
import { ActionList, type ListPlace, listedOf } from "./ActionList.tsx";
import { ActionPage, type Adding } from "./ActionPage.tsx";
import { addAction, afterOf } from "./edit.ts";
import { type ActionEntry, entriesOf, unreadable } from "./entries.ts";
import { type Draft, type Heading, type UsedIn, useUsage } from "./usage.ts";

const usable = (e: ActionEntry) => e.use !== "none";

/** Why nothing can be added to the open flow now, or null when it can. */
function whyNot(
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any> | null,
  kinds: readonly NodeKind[],
  entry: ActionEntry,
  flowWord: string,
): string | null {
  if (entry.use !== "step") return entry.why ?? null;
  if (!store) return `Open a ${flowWord} first, to add it to`;
  const { readOnly, stale, doc, locked } = store.getState();
  if (locked !== null) return locked.replace(/\.$/, "");
  if (readOnly !== null) {
    return "The version that is open is published, and never changes: make a new version first";
  }
  if (stale || doc === null) return "The JSON of the open flow cannot be read: fix it first";
  if (!kinds.includes(entry.kind)) return "The engine chosen for this flow cannot run it";
  return null;
}

/**
 * Every action of the source shown, where the flow is otherwise: the list in the middle, and what
 * is known of the one picked where the inspector is.
 */
export function ActionsView(props: {
  reader: Reader;
  source: SourceDef;
  catalog: ActionCatalog;
  /** Null until the checkout has been read. */
  contract: SourceContract | null;
  listing: Listing | null;
  /** The newest version of each flow, as the list of flows was read with it. */
  headings: Readonly<Record<string, Heading>>;
  loading: boolean;
  /** The product checkout the catalog is read from, when one is chosen. */
  product: string | undefined;
  drafts: readonly Draft[];
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any> | null;
  /** The name of the open flow. */
  flow: string;
  /** The kinds of step its source and engine take. */
  kinds: readonly NodeKind[];
  place: ListPlace;
  onPlace: (place: ListPlace) => void;
  onAdded: () => void;
  onOpen: (use: UsedIn) => void;
  onReadAgain: () => void;
  onClose: () => void;
}) {
  const { source, catalog, contract, store, place } = props;
  const entries = useMemo(() => entriesOf(catalog, source.id), [catalog, source]);
  const usage = useUsage(props);
  /** The editor's own copy is asked for, as the checkout's cannot be read. */
  const [copyFor, setCopyFor] = useState<string | null>(null);
  const wrong = contract?.errors.find((e) => e.file.includes("catalog"));
  const odd = unreadable(catalog, source.id);
  const broken = wrong?.message ?? odd;
  // There is a copy only in place of a file that was refused.
  const copy = wrong !== undefined && odd === undefined && copyFor === broken;
  const reading = contract === null && props.loading;
  // One the search no longer finds is out of sight: it is not what Add would be taken for.
  const { listed: found } = useMemo(() => listedOf(entries, place, usable), [entries, place]);
  const picked = found.find((e) => e.key === place.at);
  const flowWord = source.words.part ?? source.words.file;
  const why = picked ? whyNot(store, props.kinds, picked, flowWord) : null;
  const adding: Adding =
    why !== null ? { why } : { after: store ? afterOf(store) : null, flow: props.flow };
  const count = entries.filter(usable).length;
  const listed = !reading && (!broken || copy) && entries.length > 0;
  const view = useRef<HTMLDivElement>(null);
  const aside = useRef<HTMLElement>(null);
  /** Enter was pressed on an action: the focus goes to its page once that is drawn. */
  const toPage = useRef(false);
  const [, draw] = useState(0);
  useEffect(() => {
    if (!toPage.current) return;
    toPage.current = false;
    const add = aside.current?.querySelector<HTMLElement>("[data-testid=add-action]:enabled");
    (add ?? aside.current)?.focus();
  });
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape, from whatever has the focus
    <div
      className="actions-view"
      ref={view}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented || composing(e)) return;
        e.preventDefault();
        const box = view.current?.querySelector<HTMLElement>("[data-testid=action-search]");
        if (box && aside.current?.contains(document.activeElement)) box.focus();
        else props.onClose();
      }}
    >
      <section className="center actions-center" aria-label={`${source.displayName}: actions`}>
        <div className="tabbar">
          <h2 className="actions-title">{source.displayName}: actions</h2>
          {listed ? (
            <span className="muted" data-testid="actions-count">
              {count < entries.length
                ? `${count} of ${entries.length} can be used in a ${flowWord}`
                : `${entries.length} in all`}
            </span>
          ) : null}
          <span className="spacer" />
          <button type="button" onClick={props.onClose} data-testid="actions-close">
            {store ? `Back to the ${flowWord}` : "Close"}
          </button>
        </div>
        {listed && catalog.origin === "stub" ? (
          <div className="actions-note" role="note" data-testid="actions-copy">
            {broken
              ? `The editor's own copy, which may be another than ${source.displayName} has.`
              : props.product
                ? `This ${source.displayName} folder has no list of its actions. These are the ones the editor came with.`
                : `No ${source.displayName} folder is chosen. These are the actions the editor came with.`}
          </div>
        ) : null}
        {listed ? (
          <ActionList
            entries={entries}
            place={place}
            onPlace={props.onPlace}
            onPick={(_, by) => {
              if (by !== "key") return;
              toPage.current = true;
              draw((n) => n + 1);
            }}
            follow
            usable={usable}
            usableWord="Usable in a flow"
            onEscape={props.onClose}
          />
        ) : (
          <div className="center-empty">
            <div className="empty-card" role="status" data-testid="actions-empty">
              {reading ? (
                <p className="muted">Reading the list…</p>
              ) : broken ? (
                <>
                  <h2>The list cannot be read</h2>
                  <p className="muted">
                    {source.displayName}'s own list of its actions is there, but cannot be used:{" "}
                    {broken}.
                  </p>
                  <div className="empty-actions">
                    <button type="button" className="primary" onClick={props.onReadAgain}>
                      Read it again
                    </button>
                    {wrong && odd === undefined ? (
                      <button type="button" onClick={() => setCopyFor(broken)}>
                        Show the editor's own copy
                      </button>
                    ) : null}
                  </div>
                </>
              ) : (
                <>
                  <h2>Nothing in the list</h2>
                  <p className="muted">{source.displayName}'s list of its actions is empty.</p>
                </>
              )}
            </div>
          </div>
        )}
      </section>
      <div className="inspector-slot">
        <aside
          ref={aside}
          tabIndex={-1}
          className="inspector action-page"
          aria-label="The action picked"
        >
          {picked && listed ? (
            <ActionPage
              key={picked.key}
              entry={picked}
              source={source.displayName}
              flowWord={flowWord}
              adding={adding}
              onAdd={() => {
                if (store && addAction(store, catalog, picked)) props.onAdded();
              }}
              usage={usage}
              onOpen={props.onOpen}
            />
          ) : (
            <div className="empty">
              {listed ? `Pick one to see what it does, and which ${flowWord}s use it.` : ""}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
