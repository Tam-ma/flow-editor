import type { NodeKind } from "@flow-editor/core";
import { useEffect, useRef, useState } from "react";
import type { EditorStore } from "../store.ts";
import { useEditorState } from "../useStore.ts";
import { KIND_INFO } from "./kinds.tsx";

export function TopBar(props: {
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any> | null;
  versions: string[];
  version: string | null;
  onVersion: (v: string) => void;
  onSave: () => void;
  /** The save button's words: "Save", or "Save as …" when it writes a new file. */
  saveLabel?: string;
  onImport: () => void;
  onExport: () => void;
  onDuplicate: () => void;
  canImport: boolean;
  engines: { version: number; note: string }[];
  engine: number;
  onEngine: (v: number) => void;
}) {
  const state = props.store ? props.store.getState() : null;
  return (
    <header className="topbar">
      {props.store && state ? (
        <FlowTitle
          store={props.store}
          versions={props.versions}
          version={props.version}
          onVersion={props.onVersion}
        />
      ) : (
        <div className="title-block">
          <h1 className="muted">No flow open</h1>
        </div>
      )}
      <div className="toolbar">
        {props.engines.length ? (
          <label className="engine-pick" title="The engine version the flow is checked against">
            <span>Engine</span>
            <select
              aria-label="Target engine"
              value={props.engine}
              onChange={(e) => props.onEngine(Number(e.target.value))}
              data-testid="engine"
            >
              {props.engines.map((e) => (
                <option key={e.version} value={e.version}>
                  {e.version} · {e.note}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <span className="sep" />
        {props.store ? <UndoRedo store={props.store} /> : null}
        <span className="sep" />
        <button type="button" onClick={props.onImport} disabled={!props.canImport}>
          Import…
        </button>
        <button type="button" onClick={props.onExport} disabled={!props.store}>
          Export…
        </button>
        <button type="button" onClick={props.onDuplicate} disabled={!props.store}>
          Duplicate…
        </button>
        <span className="sep" />
        {props.store ? (
          <SaveButton store={props.store} onSave={props.onSave} label={props.saveLabel ?? "Save"} />
        ) : (
          <button type="button" className="primary" disabled data-testid="save">
            Save
          </button>
        )}
      </div>
    </header>
  );
}

function FlowTitle(props: {
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>;
  versions: string[];
  version: string | null;
  onVersion: (v: string) => void;
}) {
  const s = useEditorState(props.store);
  const g = s.graph;
  return (
    <div className="title-block">
      <h1 data-testid="flow-title" title={g?.title}>
        {g?.title || g?.id || "(untitled)"}
      </h1>
      <div className="title-meta">
        <span className="mono" data-testid="flow-id">
          {g?.id}
        </span>
        <span className="version mono" data-testid="flow-version">
          v{g?.version}
        </span>
        {props.versions.length > 1 ? (
          <select
            aria-label="Open another version"
            title="Open another version"
            className="version-select mono"
            value={props.version ?? ""}
            onChange={(e) => props.onVersion(e.target.value)}
            data-testid="version-select"
          >
            {props.versions.map((v) => (
              <option key={v} value={v}>
                {v === props.version ? `file ${v}` : `open ${v}`}
              </option>
            ))}
          </select>
        ) : null}
        {s.isNew ? <span className="tag new">new file</span> : null}
        {s.dirty ? <span className="tag dirty">unsaved</span> : null}
      </div>
    </div>
  );
}

function UndoRedo(props: {
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>;
}) {
  const s = useEditorState(props.store);
  return (
    <>
      <button
        type="button"
        onClick={() => props.store.undo()}
        disabled={!s.canUndo}
        title="Undo (Ctrl/⌘ Z)"
        aria-label="Undo"
      >
        ↶ Undo
      </button>
      <button
        type="button"
        onClick={() => props.store.redo()}
        disabled={!s.canRedo}
        title="Redo (Ctrl/⌘ Shift Z)"
        aria-label="Redo"
      >
        ↷ Redo
      </button>
    </>
  );
}

function SaveButton(props: {
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>;
  onSave: () => void;
  label: string;
}) {
  const s = useEditorState(props.store);
  return (
    <button
      type="button"
      className="primary"
      onClick={props.onSave}
      disabled={!s.dirty || s.stale}
      title={s.stale ? "Fix the JSON before saving" : "Save (Ctrl/⌘ S)"}
      data-testid="save"
    >
      {props.label}
    </button>
  );
}

/** The palette: add a step of a kind after the selected one. */
export function AddStepMenu(props: {
  kinds: NodeKind[];
  onAdd: (kind: NodeKind) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <div className="add-menu" ref={ref}>
      <button
        type="button"
        className="accent"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={props.disabled}
        onClick={() => setOpen(!open)}
        data-testid="add-step"
      >
        + Add step
      </button>
      {open ? (
        <div className="menu" role="menu">
          <div className="menu-head">Add after the selected step</div>
          {props.kinds.map((k) => (
            <button
              key={k}
              type="button"
              role="menuitem"
              className="menu-item"
              data-testid={`add-${k}`}
              onClick={() => {
                setOpen(false);
                props.onAdd(k);
              }}
            >
              <span className={`menu-glyph k-${k}`} aria-hidden>
                {KIND_INFO[k].glyph}
              </span>
              <span className="menu-text">
                <span className="menu-kind">{k}</span>
                <span className="menu-blurb">{KIND_INFO[k].blurb}</span>
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
