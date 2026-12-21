import type { SourceId } from "@flow-editor/core";
import { Fragment, type ReactNode, useState } from "react";
import type { FilePart, SourceDef } from "../sources.ts";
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
  /** Its newest version is not published yet. */
  draft: boolean;
  /** The folder it is listed under, when the source has several; empty otherwise. */
  group: string;
  /** The flows the file holds, when it holds several: a pack's playbooks. */
  parts: FilePart[];
}

/** A flow of a file: by its id, and by its place in the list it was picked from. */
export interface PartAt {
  id: string;
  at: number;
}

/** A gear: the settings. */
const GEAR =
  "M6.9.8h2.2l.4 1.9 1.2.5 1.6-1.1 1.6 1.6-1.1 1.6.5 1.2 1.9.4v2.2l-1.9.4-.5 1.2 1.1 1.6-1.6 1.6-1.6-1.1-1.2.5-.4 1.9H6.9l-.4-1.9-1.2-.5-1.6 1.1-1.6-1.6 1.1-1.6-.5-1.2-1.9-.4V6.9l1.9-.4.5-1.2-1.1-1.6 1.6-1.6 1.6 1.1 1.2-.5ZM8 5.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8Z";

const cap = (word: string) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

/** One flow of the list, or a pack with its playbooks under it. */
function FlowRow(props: {
  item: FlowListItem;
  open: boolean;
  openPart: number | null;
  onOpen: (id: string, part?: PartAt) => void;
}) {
  const { item: x, open } = props;
  const status = x.isNew ? "new" : x.draft ? "not published" : "";
  return (
    <li>
      <button
        type="button"
        className={open && !x.parts.length ? "flow-item open" : "flow-item"}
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
          {x.title ? <span className="flow-name">{x.id}</span> : null}
          <span>
            v{x.latest}
            {x.versions > 1 ? ` (+${x.versions - 1})` : ""}
          </span>
          {status ? (
            <span className="flow-state" data-testid="flow-state">
              {status}
            </span>
          ) : null}
        </span>
      </button>
      {x.parts.length ? (
        <ul className="part-list" aria-label={`Playbooks of ${x.id}`}>
          {x.parts.map((p, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a playbook is known by its place
            <li key={i}>
              <button
                type="button"
                className={open && props.openPart === i ? "part-item open" : "part-item"}
                aria-current={open && props.openPart === i ? "true" : undefined}
                onClick={() => props.onOpen(x.id, { id: p.id, at: i })}
                title={p.title}
                data-testid={`part-${p.id}`}
              >
                <span className="part-title">{p.title || p.id}</span>
                <span className="flow-meta mono">{p.id}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** A cog with a hole, in the colour of the text. */
export function Sidebar(props: {
  sources: readonly SourceDef[];
  active: SourceId;
  flows: FlowListItem[];
  openId: string | null;
  openPart: number | null;
  words: SourceDef["words"];
  /** A folder that is missing or cannot be read, in a word; a button to the settings but at first. */
  folder: { word: string; first: boolean } | null;
  /** The flows are read from a folder that was chosen; without one, none is named. */
  chosen?: boolean;
  onSource: (id: SourceId) => void;
  loading: boolean;
  /** Nothing here can be used for now. */
  inert?: boolean;
  onSettings: () => void;
  /** Opens the settings at the developer's own folders. */
  onFolders: () => void;
  onOpen: (id: string, part?: PartAt) => void;
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any> | null;
  hidden?: boolean;
  /** The way to the actions of the source. */
  actions?: ReactNode;
  /** Status of the app's own copy from GitHub, when used. */
  copy?: ReactNode;
}) {
  const [filter, setFilter] = useState("");
  const f = filter.trim().toLowerCase();
  const shown = props.flows.filter(
    (x) =>
      !f ||
      [x.id, x.title, ...x.parts.flatMap((p) => [p.id, p.title])].some((t) =>
        t.toLowerCase().includes(f),
      ),
  );
  const groups = [...new Set(shown.map((x) => x.group))].sort();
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
        <span className="brand-name">Tamma Flow Editor</span>
        <button
          type="button"
          className="settings-button"
          id="settings-button"
          aria-label="Settings"
          title="Settings: folders, engine, colours and updates"
          onClick={props.onSettings}
          data-testid="settings"
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path d={GEAR} fill="currentColor" fillRule="evenodd" />
          </svg>
        </button>
      </div>
      {props.copy}
      <div className="side-section">
        <h4>Sources</h4>
        <ul className="sources">
          {props.sources.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                className={s.id === props.active ? "source-button active" : "source-button"}
                onClick={() => props.onSource(s.id)}
                data-testid={`source-${s.id}`}
                aria-current={s.id === props.active ? "true" : undefined}
                title={s.repo}
              >
                <span className="source-name">{s.displayName}</span>
                <span className="source-meta">
                  {s.id === props.active ? props.flows.length : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {props.folder ? (
        props.folder.first ? (
          <p className="folder-state" data-testid="folder-state">
            {props.folder.word}
          </p>
        ) : (
          <button
            type="button"
            className="folder-state"
            onClick={props.onFolders}
            title="Open the settings to choose the folder"
            data-testid="folder-state"
          >
            {props.folder.word}
          </button>
        )
      ) : null}
      {props.actions}
      <div className="side-section flows-section">
        <h4>{cap(props.words.file)}s</h4>
        <input
          type="search"
          className="filter"
          placeholder="Filter by title or id"
          aria-label="Filter flows"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <ul className="flow-list" data-testid="flow-list">
          {props.loading && !props.flows.length ? (
            <li className="muted small pad">Loading…</li>
          ) : null}
          {!props.loading && shown.length === 0 ? (
            <li className="muted small pad">
              {props.folder
                ? `No ${props.words.file}s to show yet.`
                : `No ${props.words.file}${props.flows.length ? " matches." : props.chosen === false ? "s yet." : "s in this folder."}`}
            </li>
          ) : null}
          {groups.map((g) => (
            <Fragment key={g}>
              {g ? (
                <li className="flow-group" data-testid={`group-${g}`}>
                  {cap(g)}
                </li>
              ) : null}
              {shown
                .filter((x) => x.group === g)
                .map((x) => (
                  <FlowRow
                    key={x.id}
                    item={x}
                    open={x.id === props.openId}
                    openPart={props.openPart}
                    onOpen={props.onOpen}
                  />
                ))}
            </Fragment>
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
            draggable={!state.stale && state.readOnly === null && state.locked === null}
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
