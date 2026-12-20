import type { NodeKind } from "@flow-editor/core";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Panels } from "../host.ts";
import { keysOf } from "../keys.ts";
import type { EditorStore } from "../store.ts";
import { useEditorState } from "../useStore.ts";
import { KIND_INFO } from "./kinds.tsx";

/** A version of the open flow that can be opened. */
export interface VersionChoice {
  /** Names it in the list: its version, or its path when another file has the same one. */
  value: string;
  version: string;
  /** It is open, with changes that are not saved. */
  unsaved: boolean;
}

export function TopBar(props: {
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any> | null;
  versions: VersionChoice[];
  /** The `value` of the one that is open. */
  version: string | null;
  /** The file the flow is in, when it holds several. */
  file?: { word: string; id: string };
  /** Whether the open version is published; null when nobody can say, undefined for a new file. */
  published?: boolean | null;
  /** What Duplicate copies. */
  duplicates: string;
  onVersion: (v: string) => void;
  onSave: () => void;
  /** The save button's words: "Save", or "Save as …" when it writes a new file. */
  saveLabel?: string;
  onImport: () => void;
  onExport: () => void;
  onDuplicate: () => void;
  /** Opens the publish dialog; none for a file that is not in the flows checkout. */
  onPublish?: () => void;
  publishLabel: string;
  canImport: boolean;
  engines: { version: number; note: string }[];
  engine: number;
  onEngine: (v: number) => void;
  panels: Panels;
  onPanel: (panel: keyof Panels) => void;
  /** What is shown has no use for the inspector. */
  noInspector?: boolean;
}) {
  const state = props.store ? props.store.getState() : null;
  return (
    <header className="topbar">
      <PanelButton panel="sidebar" open={props.panels.sidebar} onPanel={props.onPanel} />
      {props.store && state ? (
        <FlowTitle
          store={props.store}
          versions={props.versions}
          version={props.version}
          file={props.file}
          published={props.published}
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
        <FileMenu>
          <button type="button" onClick={props.onImport} disabled={!props.canImport}>
            Import…
          </button>
          <button type="button" onClick={props.onExport} disabled={!props.store}>
            Export…
          </button>
          <button
            type="button"
            onClick={props.onDuplicate}
            // A copy inside the same file is a change of it.
            disabled={!props.store || (!!props.file && state?.readOnly !== null)}
            title={`Duplicate this ${props.duplicates}`}
          >
            Duplicate…
          </button>
        </FileMenu>
        <button
          type="button"
          onClick={props.onPublish}
          disabled={!props.onPublish}
          title="Publish this version, or see where it is"
          data-testid="publish-open"
        >
          {props.publishLabel}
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
      <PanelButton
        panel="inspector"
        open={props.panels.inspector && !props.noInspector}
        disabled={props.noInspector ?? false}
        onPanel={props.onPanel}
      />
    </header>
  );
}

/** The file commands: side by side in the bar, and folded behind one button in a small window. */
function FileMenu(props: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("focusin", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("focusin", close);
    };
  }, [open]);
  const fold = () => {
    if (!open) return;
    // What was used is hidden now, and a dialog gives the focus back to what had it.
    toggle.current?.focus();
    setOpen(false);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape from any of its buttons
    <div
      className="file-menu"
      ref={ref}
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.stopPropagation();
          fold();
        }
      }}
    >
      <button
        type="button"
        className="file-toggle"
        aria-label="File"
        ref={toggle}
        aria-expanded={open}
        aria-controls="file-commands"
        onClick={() => setOpen(!open)}
      >
        File
      </button>
      <div
        id="file-commands"
        className={open ? "file-commands open" : "file-commands"}
        onClickCapture={fold}
      >
        {props.children}
      </div>
    </div>
  );
}

/** Opens or closes a side panel. It keeps its place, so the same spot brings the panel back. */
function PanelButton(props: {
  panel: keyof Panels;
  open: boolean;
  disabled?: boolean;
  onPanel: (panel: keyof Panels) => void;
}) {
  const { panel, open } = props;
  const what = `${open ? "Hide" : "Show"} the ${panel}`;
  const keys = keysOf("B", panel === "inspector");
  const x = panel === "sidebar" ? 2 : 10;
  return (
    <button
      type="button"
      id={`${panel}-toggle`}
      className="panel-button"
      aria-label={what}
      aria-expanded={open}
      aria-controls={panel}
      title={props.disabled ? `The ${panel} is not used here` : `${what} (${keys})`}
      disabled={props.disabled}
      onClick={() => props.onPanel(panel)}
    >
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor" />
        <rect
          x={x}
          y="3"
          width="4"
          height="10"
          fill={open ? "currentColor" : "none"}
          stroke="currentColor"
        />
      </svg>
    </button>
  );
}

function FlowTitle(props: {
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>;
  versions: VersionChoice[];
  /** The `value` of the one that is open. */
  version: string | null;
  file?: { word: string; id: string };
  published?: boolean | null;
  onVersion: (v: string) => void;
}) {
  const s = useEditorState(props.store);
  const g = s.graph;
  return (
    <div className="title-block">
      <div className="title-line">
        <h1 data-testid="flow-title" title={g?.title}>
          {g?.title || g?.id || "(untitled)"}
        </h1>
        {props.published ? (
          <span className="tag published" data-testid="published">
            published
          </span>
        ) : null}
        {s.isNew ? <span className="tag new">new file</span> : null}
        {s.dirty ? <span className="tag dirty">unsaved</span> : null}
      </div>
      <div className="title-meta">
        <span className="flow-id mono" data-testid="flow-id" title={g?.id}>
          {g?.id}
        </span>
        <span className="version mono" data-testid="flow-version">
          v{g?.version}
        </span>
        {props.versions.length > 1 ? (
          <select
            aria-label="Open another version"
            title="Open another version (• has changes that are not saved)"
            className="version-select mono"
            value={props.version ?? ""}
            onChange={(e) => props.onVersion(e.target.value)}
            data-testid="version-select"
          >
            {props.versions.map((v) => (
              <option key={v.value} value={v.value}>
                {v.value === props.version
                  ? `${props.file?.word ?? "file"} ${v.version}`
                  : `open ${v.version}${v.unsaved ? " •" : ""}`}
              </option>
            ))}
          </select>
        ) : props.file ? (
          <span className="mono" title={`${props.file.word} ${props.file.id}`}>
            {props.file.word} {props.versions[0]?.version}
          </span>
        ) : null}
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
        disabled={!s.canUndo || s.readOnly !== null}
        title={`Undo (${keysOf("Z")})`}
        aria-label="Undo"
      >
        ↶<span className="wide-only"> Undo</span>
      </button>
      <button
        type="button"
        onClick={() => props.store.redo()}
        disabled={!s.canRedo || s.readOnly !== null}
        title={`Redo (${keysOf("Z", true)})`}
        aria-label="Redo"
      >
        ↷<span className="wide-only"> Redo</span>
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
      disabled={!s.dirty || s.stale || s.readOnly !== null}
      title={s.stale ? "Fix the JSON before saving" : `Save (${keysOf("S")})`}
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
        aria-label="Add step"
        data-testid="add-step"
      >
        + <span className="add-word">Add </span>
        <span className="step-word">step</span>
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
