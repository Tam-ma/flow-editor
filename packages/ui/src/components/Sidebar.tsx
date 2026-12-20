import type { SourceId } from "@flow-editor/core";
import { useState } from "react";
import type { SourceDef } from "../sources.ts";
import type { EditorStore } from "../store.ts";
import { useEditorState } from "../useStore.ts";
import { KIND_INFO } from "./kinds.tsx";

export interface FlowListItem {
  id: string;
  title: string;
  latest: string;
  versions: number;
  dirty: boolean;
  isNew: boolean;
}

/** The middle of a long path, elided, so both ends stay readable. */
function elide(path: string, max = 34): string {
  if (path.length <= max) return path;
  const keep = Math.floor((max - 1) / 2);
  return `${path.slice(0, keep)}…${path.slice(path.length - keep)}`;
}

export function Sidebar(props: {
  sources: readonly SourceDef[];
  active: SourceId;
  checkout: string | undefined;
  flows: FlowListItem[];
  openId: string | null;
  loading: boolean;
  /** Nothing here can be used for now. */
  inert?: boolean;
  onChangeCheckout: () => void;
  onOpen: (id: string) => void;
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any> | null;
  hidden?: boolean;
}) {
  const [filter, setFilter] = useState("");
  const f = filter.trim().toLowerCase();
  const shown = props.flows.filter(
    (x) => !f || x.id.toLowerCase().includes(f) || x.title.toLowerCase().includes(f),
  );
  const active = props.sources.find((s) => s.id === props.active);
  return (
    <nav
      className="sidebar"
      id="sidebar"
      data-testid="sidebar"
      aria-label="Sources and flows"
      hidden={props.hidden}
      inert={props.inert}
    >
      <div className="brand">
        <span className="brand-mark" aria-hidden>
          ⟡
        </span>
        Tamma Flow Editor
      </div>
      <div className="side-section">
        <h4>Sources</h4>
        <ul className="sources">
          {props.sources.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                className={s.id === props.active ? "source-button active" : "source-button"}
                disabled={!s.available}
                aria-current={s.id === props.active ? "true" : undefined}
                title={s.available ? s.repo : `${s.displayName}: not yet (a later PR)`}
              >
                <span className="source-name">{s.displayName}</span>
                {s.available ? (
                  <span className="source-meta">
                    {s.id === props.active ? props.flows.length : ""}
                  </span>
                ) : (
                  <span className="not-yet">not yet</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="side-section">
        <h4>Checkout</h4>
        <div className="checkout">
          <span
            className="checkout-path mono"
            title={props.checkout ?? ""}
            data-testid="checkout-path"
          >
            {props.checkout ? elide(props.checkout) : "No checkout chosen"}
          </span>
          <button type="button" onClick={props.onChangeCheckout} data-testid="change-checkout">
            {props.checkout ? "Change…" : "Choose…"}
          </button>
        </div>
        {active ? <div className="checkout-hint">{active.repo}</div> : null}
      </div>
      <div className="side-section flows-section">
        <h4>Flows</h4>
        <input
          type="search"
          className="filter"
          placeholder="Filter by title or id"
          aria-label="Filter flows"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <ul className="flow-list" data-testid="flow-list">
          {props.loading ? <li className="muted small pad">Loading…</li> : null}
          {!props.loading && shown.length === 0 ? (
            <li className="muted small pad">
              {props.flows.length ? "No flow matches." : "No flows in this checkout."}
            </li>
          ) : null}
          {shown.map((x) => (
            <li key={x.id}>
              <button
                type="button"
                className={x.id === props.openId ? "flow-item open" : "flow-item"}
                onClick={() => props.onOpen(x.id)}
                data-testid={`flow-${x.id}`}
              >
                <span className="flow-title">
                  {x.title || x.id}
                  {x.dirty ? (
                    <span className="dirty-dot" title="unsaved changes">
                      <span className="sr-only">unsaved</span>
                    </span>
                  ) : null}
                </span>
                <span className="flow-meta mono">
                  {x.id} · {x.isNew ? "new" : `v${x.latest}`}
                  {x.versions > 1 ? ` (+${x.versions - 1})` : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {props.store ? <StepList store={props.store} /> : null}
    </nav>
  );
}

/** The steps in list order: click to select, drag to reorder. */
function StepList(props: {
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>;
}) {
  const state = useEditorState(props.store);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const nodes = state.graph?.nodes ?? [];
  return (
    <div className="side-section steps-section">
      <h4>Steps in order</h4>
      <ol className="step-list" data-testid="step-list">
        {nodes.map((n, i) => (
          <li
            key={n.id}
            draggable={!state.stale}
            data-testid={`step-item-${n.id}`}
            className={[
              "step-item",
              n.id === state.selected ? "selected" : "",
              over === i && dragging !== n.id ? "drop" : "",
            ].join(" ")}
            onDragStart={(e) => {
              setDragging(n.id);
              e.dataTransfer.setData("text/plain", n.id);
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(i);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              e.preventDefault();
              const id = e.dataTransfer.getData("text/plain") || dragging;
              setOver(null);
              setDragging(null);
              if (id && id !== n.id) props.store.moveStep(id, i);
            }}
            onDragEnd={() => {
              setDragging(null);
              setOver(null);
            }}
            onClick={() => props.store.select(n.id)}
            onKeyDown={(e) => e.key === "Enter" && props.store.select(n.id)}
          >
            <span className="grip" aria-hidden>
              ⠿
            </span>
            <span className={`step-glyph k-${n.kind}`} aria-hidden>
              {KIND_INFO[n.kind].glyph}
            </span>
            <span className="mono">{n.id}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
