import {
  type ActionCatalog,
  type NodeKind,
  type SourceId,
  supportedKinds,
} from "@flow-editor/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GraphView } from "./components/GraphView.tsx";
import { Inspector } from "./components/Inspector.tsx";
import { IssuesPanel } from "./components/IssuesPanel.tsx";
import { JsonView } from "./components/JsonView.tsx";
import { type FlowListItem, Sidebar } from "./components/Sidebar.tsx";
import { AddStepMenu, TopBar } from "./components/TopBar.tsx";
import type { FlowEntry, Host, Settings } from "./host.ts";
import { SOURCES } from "./sources.ts";
import { EditorStore } from "./store.ts";
import { useEditorState } from "./useStore.ts";

export type Tab = "graph" | "json" | "split";

interface Session {
  flowId: string;
  version: string;
  path: string;
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>;
}

interface Note {
  kind: "ok" | "error";
  text: string;
}

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

function peek(text: string): { id?: string; version?: string; title?: string } {
  try {
    const v = obj(JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)) ?? {};
    const s = (x: unknown) => (typeof x === "string" ? x : undefined);
    return { id: s(v.id), version: s(v.version), title: s(v.title) };
  } catch {
    return {};
  }
}

/** A path inside a checkout, relative to it, as the source's layout rules read it. */
function relativeTo(checkout: string, path: string): string {
  return path.slice(checkout.length).replace(/^[\\/]+/, "");
}

/** The engines a flow can be checked against: the baseline up to one past the current. */
export function enginesOf(catalog: ActionCatalog): { version: number; note: string }[] {
  const e = catalog.engine;
  if (!e) return [];
  const out = [];
  for (let v = e.baseline; v <= e.current + 1; v++) {
    out.push({
      version: v,
      note: v === e.current ? "current" : v > e.current ? "assumed, not released" : "older",
    });
  }
  return out;
}

/** Whether an engine version runs a kind of step, by the catalog's engine table. */
export function kindRuns(catalog: ActionCatalog, kind: NodeKind, engine: number): boolean {
  const supported = supportedKinds(catalog);
  if (!supported) return true;
  const since = catalog.engine?.features[`kind:${kind}`];
  return supported.has(kind) && since !== undefined && since <= engine;
}

const isEditable = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return (
    !!el &&
    (el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT" ||
      el.isContentEditable)
  );
};

/** The whole window: sources and flows, the flow's graph and JSON, the inspector and issues. */
export function App(props: { host: Host; initialTab?: Tab }) {
  const { host } = props;
  const [sourceId] = useState<SourceId>("desktop");
  const source = SOURCES.find((s) => s.id === sourceId) ?? SOURCES[0]!;
  const catalog = source.catalog!;
  const [settings, setSettings] = useState<Settings | null>(null);
  const [entries, setEntries] = useState<FlowEntry[]>([]);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const sessions = useRef(new Map<string, Session>());
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [, bump] = useState(0);
  const [tab, setTab] = useState<Tab>(props.initialTab ?? "graph");
  const engines = enginesOf(catalog);
  const [engine, setEngine] = useState<number>(catalog.engine?.current ?? 1);
  const [note, setNote] = useState<Note | null>(null);
  const [dupOpen, setDupOpen] = useState(false);
  const checkout = settings?.checkouts[sourceId];
  const open = openPath ? (sessions.current.get(openPath) ?? null) : null;
  const store = open?.store ?? null;

  const knownFlows = useMemo(
    () => new Map(entries.map((e) => [e.id, e.versions.map((v) => v.version)])),
    [entries],
  );

  const refresh = useCallback(async () => {
    if (!checkout) {
      setEntries([]);
      return;
    }
    setLoading(true);
    try {
      const list = await host.listFlows(sourceId, checkout);
      setEntries(list);
      const t: Record<string, string> = {};
      await Promise.all(
        list.map(async (e) => {
          const latest = e.versions[e.versions.length - 1];
          if (!latest) return;
          try {
            t[e.id] = peek(await host.readFile(latest.path)).title ?? "";
          } catch {
            t[e.id] = "";
          }
        }),
      );
      setTitles(t);
    } catch (e) {
      setNote({ kind: "error", text: `Could not list flows: ${String(e)}` });
    } finally {
      setLoading(false);
    }
  }, [host, sourceId, checkout]);

  useEffect(() => {
    host
      .loadSettings()
      .then(setSettings, (e) =>
        setNote({ kind: "error", text: `Could not load settings: ${String(e)}` }),
      );
  }, [host]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    for (const s of sessions.current.values()) s.store.setKnownFlows(knownFlows);
  }, [knownFlows]);

  const newStore = useCallback(
    (path: string) =>
      new EditorStore({
        adapter: source.adapter!,
        catalog,
        knownFlows,
        engine,
        file: checkout && path.startsWith(checkout) ? relativeTo(checkout, path) : path,
      }),
    [source, catalog, knownFlows, engine, checkout],
  );

  useEffect(() => {
    for (const s of sessions.current.values()) s.store.setEngine(engine);
  }, [engine]);

  const openVersion = useCallback(
    async (flowId: string, version: string, path: string) => {
      let s = sessions.current.get(path);
      if (!s) {
        try {
          const text = await host.readFile(path);
          const st = newStore(path);
          st.open({ path, text });
          s = { flowId, version, path, store: st };
          sessions.current.set(path, s);
        } catch (e) {
          setNote({ kind: "error", text: `Could not read ${path}: ${String(e)}` });
          return;
        }
      }
      setOpenPath(path);
    },
    [host, newStore],
  );

  const openFlow = useCallback(
    (flowId: string) => {
      const pending = [...sessions.current.values()].find(
        (s) => s.flowId === flowId && s.store.getState().isNew,
      );
      if (pending) {
        setOpenPath(pending.path);
        return;
      }
      const e = entries.find((x) => x.id === flowId);
      const latest = e?.versions[e.versions.length - 1];
      if (latest) void openVersion(flowId, latest.version, latest.path);
    },
    [entries, openVersion],
  );

  // Rerender the list when any open flow changes (its unsaved dot).
  useEffect(() => {
    const offs = [...sessions.current.values()].map((s) =>
      s.store.subscribe(() => bump((n) => n + 1)),
    );
    return () => {
      for (const off of offs) off();
    };
  });

  const save = useCallback(async () => {
    if (!open) return;
    try {
      const text = open.store.fileText();
      await host.writeFile(open.path, text);
      open.store.markSaved();
      setNote({ kind: "ok", text: `Saved ${open.flowId} ${open.version}` });
      if (!entries.some((e) => e.versions.some((v) => v.path === open.path))) await refresh();
    } catch (e) {
      setNote({ kind: "error", text: `Not saved: ${e instanceof Error ? e.message : String(e)}` });
    }
  }, [open, host, entries, refresh]);

  const addNew = useCallback(
    async (text: string, label: string) => {
      const { id, version } = peek(text);
      if (!id || !version || !checkout) {
        setNote({ kind: "error", text: `${label}: the file has no id and version` });
        return false;
      }
      const exists = entries.some(
        (e) => e.id === id && e.versions.some((v) => v.version === version),
      );
      if (exists) {
        setNote({
          kind: "error",
          text: `${id} ${version} is already in the checkout: give it another id or version first`,
        });
        return false;
      }
      const path = await host.flowPath(sourceId, checkout, id, version);
      const st = newStore(path);
      st.open({ path, text, isNew: true });
      sessions.current.set(path, { flowId: id, version, path, store: st });
      setOpenPath(path);
      setNote({ kind: "ok", text: `${label} ${id} ${version}: save to write it to the checkout` });
      return true;
    },
    [checkout, entries, host, newStore, sourceId],
  );

  const doImport = useCallback(async () => {
    const file = await host.importFile();
    if (file) await addNew(file.text, "Imported");
  }, [host, addNew]);

  const doExport = useCallback(async () => {
    if (!open) return;
    try {
      const where = await host.exportFile(
        `${open.flowId}-${open.version}.json`,
        open.store.fileText(),
      );
      if (where) setNote({ kind: "ok", text: `Exported to ${where}` });
    } catch (e) {
      setNote({
        kind: "error",
        text: `Not exported: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }, [open, host]);

  const changeCheckout = useCallback(async () => {
    const folder = await host.pickFolder();
    if (!folder || !settings) return;
    const next = { ...settings, checkouts: { ...settings.checkouts, [sourceId]: folder } };
    await host.saveSettings(next);
    sessions.current.clear();
    setOpenPath(null);
    setSettings(next);
  }, [host, settings, sourceId]);

  // Keyboard: undo, redo, save, delete the selected step.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!store) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && key === "z") {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
      } else if (mod && key === "y") {
        e.preventDefault();
        store.redo();
      } else if (mod && key === "s") {
        e.preventDefault();
        void save();
      } else if ((e.key === "Delete" || e.key === "Backspace") && !isEditable(e.target)) {
        const inJson = (e.target as HTMLElement | null)?.closest?.(".cm-editor");
        const sel = store.getState().selected;
        if (sel && !inJson) {
          e.preventDefault();
          store.removeStep(sel);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store, save]);

  // Recomputed on every render: an open flow's unsaved state bumps a render.
  const flowItems: FlowListItem[] = (() => {
    const list: FlowListItem[] = entries.map((e) => {
      const mine = [...sessions.current.values()].filter((s) => s.flowId === e.id);
      return {
        id: e.id,
        title: titles[e.id] ?? "",
        latest: e.versions[e.versions.length - 1]?.version ?? "",
        versions: e.versions.length,
        dirty: mine.some((s) => s.store.getState().dirty),
        isNew: false,
      };
    });
    for (const s of sessions.current.values()) {
      if (s.store.getState().isNew && !list.some((x) => x.id === s.flowId)) {
        list.push({
          id: s.flowId,
          title: s.store.getState().graph?.title ?? "",
          latest: s.version,
          versions: 1,
          dirty: true,
          isNew: true,
        });
      }
    }
    return list.sort((a, b) => a.id.localeCompare(b.id));
  })();

  const kinds = useMemo(
    () => (store?.editor?.stepKinds ?? []).filter((k) => kindRuns(catalog, k, engine)),
    [catalog, store, engine],
  );

  const entry = open ? entries.find((e) => e.id === open.flowId) : undefined;

  return (
    <div className="app" data-host={host.kind}>
      <Sidebar
        sources={SOURCES}
        active={sourceId}
        checkout={checkout}
        flows={flowItems}
        openId={open?.flowId ?? null}
        loading={loading}
        onChangeCheckout={() => void changeCheckout()}
        onOpen={openFlow}
        store={store}
      />
      <div className="main">
        <TopBar
          store={store}
          versions={entry?.versions.map((v) => v.version) ?? []}
          version={open?.version ?? null}
          onVersion={(v) => {
            const f = entry?.versions.find((x) => x.version === v);
            if (f && open) void openVersion(open.flowId, f.version, f.path);
          }}
          onSave={() => void save()}
          onImport={() => void doImport()}
          onExport={() => void doExport()}
          onDuplicate={() => setDupOpen(true)}
          canImport={!!checkout}
          engines={engines}
          engine={engine}
          onEngine={setEngine}
        />
        {source.stubNote ? (
          <div className="banner stub" role="note" data-testid="stub-banner">
            <strong>Stub contract</strong>
            <span>{source.stubNote.replace(/^Stub contract: /, "")}</span>
          </div>
        ) : null}
        {note ? (
          <div className={`banner note ${note.kind}`} role="status" data-testid="note">
            <span>{note.text}</span>
            <button
              type="button"
              className="link"
              onClick={() => setNote(null)}
              aria-label="Dismiss"
            >
              ×
            </button>
          </div>
        ) : null}
        <div className="workspace">
          <div className="center">
            {store ? (
              <Center store={store} tab={tab} setTab={setTab} kinds={kinds} catalog={catalog} />
            ) : (
              <div className="center-empty">
                <div className="empty-card">
                  <h2>{checkout ? "Pick a flow" : "Choose a checkout"}</h2>
                  <p className="muted">
                    {checkout
                      ? `Choose a flow on the left to see its graph and JSON. Definitions live in ${source.layout}.`
                      : `Point the ${source.displayName} source at a ${source.repo} checkout.`}
                  </p>
                </div>
              </div>
            )}
          </div>
          {store ? (
            <Inspector store={store} catalog={catalog} flowIds={entries.map((e) => e.id)} />
          ) : (
            <aside className="inspector">
              <div className="empty">Nothing selected.</div>
            </aside>
          )}
        </div>
      </div>
      {dupOpen && store ? (
        <DuplicateDialog
          currentId={open?.flowId ?? ""}
          taken={new Set(entries.map((e) => e.id))}
          onCancel={() => setDupOpen(false)}
          onDuplicate={async (id) => {
            let text: string;
            try {
              text = store.duplicateText(id);
            } catch (e) {
              return e instanceof Error ? e.message : String(e);
            }
            const ok = await addNew(text, "Duplicated as");
            if (ok) setDupOpen(false);
            return ok ? null : "could not duplicate";
          }}
        />
      ) : null}
    </div>
  );
}

function Center(props: {
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>;
  tab: Tab;
  setTab: (t: Tab) => void;
  kinds: NodeKind[];
  catalog: NonNullable<(typeof SOURCES)[number]["catalog"]>;
}) {
  const { store, tab, setTab } = props;
  const state = useEditorState(store);
  return (
    <>
      <div className="tabbar">
        <div className="tabs" role="tablist" aria-label="View">
          {(["graph", "json", "split"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              className={tab === t ? "tab active" : "tab"}
              onClick={() => setTab(t)}
              data-testid={`tab-${t}`}
            >
              {t === "graph" ? "Graph" : t === "json" ? "JSON" : "Split"}
            </button>
          ))}
        </div>
        {state.stale ? (
          <span className="stale-pill" data-testid="stale">
            JSON does not parse · graph shows the last good state
          </span>
        ) : null}
        <span className="spacer" />
        <AddStepMenu
          kinds={props.kinds}
          onAdd={(k) => store.addStep(k)}
          disabled={!store.editor || state.doc === null}
        />
      </div>
      {state.error && !state.selected ? (
        <div className="error-bar" role="status">
          {state.error}
          <button
            type="button"
            className="link"
            onClick={() => store.clearError()}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      ) : null}
      <div className={`views ${tab}`}>
        {tab !== "json" ? <GraphView store={store} catalog={props.catalog} /> : null}
        {tab !== "graph" ? <JsonView store={store} /> : null}
      </div>
      <IssuesPanel
        issues={state.issues}
        graph={state.graph}
        stale={state.stale}
        onPick={(issue) => {
          store.revealIssue(issue);
          if (tab === "graph") setTab("split");
        }}
      />
    </>
  );
}

function DuplicateDialog(props: {
  currentId: string;
  taken: Set<string>;
  onCancel: () => void;
  onDuplicate: (id: string) => Promise<string | null>;
}) {
  const [id, setId] = useState(`${props.currentId}-copy`);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="dialog-backdrop">
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dup-title"
        onSubmit={async (e) => {
          e.preventDefault();
          const next = id.trim();
          if (props.taken.has(next)) {
            setError(`${next} is already a flow in this checkout`);
            return;
          }
          setError(await props.onDuplicate(next));
        }}
      >
        <h2 id="dup-title">Duplicate flow</h2>
        <p className="muted small">
          The copy gets a new id and starts again at version 1.0.0, with no changelog.
        </p>
        <label htmlFor="dup-id">New flow id</label>
        <input
          id="dup-id"
          className="mono"
          // biome-ignore lint/a11y/noAutofocus: the dialog asks for one thing
          autoFocus
          value={id}
          onChange={(e) => {
            setId(e.target.value);
            setError(null);
          }}
        />
        {error ? (
          <div className="error-note" role="alert">
            {error}
          </div>
        ) : null}
        <div className="dialog-actions">
          <button type="button" onClick={props.onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Duplicate
          </button>
        </div>
      </form>
    </div>
  );
}
