import {
  type ActionCatalog,
  type ContractFile,
  type NodeKind,
  type SourceId,
  supportedKinds,
} from "@flow-editor/core";
import { ReactFlowProvider } from "@xyflow/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GraphView, ZoomControls } from "./components/GraphView.tsx";
import { Inspector } from "./components/Inspector.tsx";
import { IssuesPanel } from "./components/IssuesPanel.tsx";
import { JsonView } from "./components/JsonView.tsx";
import { type FlowListItem, Sidebar } from "./components/Sidebar.tsx";
import { AddStepMenu, TopBar } from "./components/TopBar.tsx";
import type { View } from "./geometry.ts";
import {
  type CheckoutOf,
  type FlowEntry,
  failure,
  type Host,
  HostError,
  type Listing,
  type Panels,
  type Settings,
} from "./host.ts";
import { isShortcut } from "./keys.ts";
import { RunMarksContext, SimulatedBadge } from "./run/marks.tsx";
import { RunPanel, runsAs } from "./run/RunPanel.tsx";
import { RunSession } from "./run/session.ts";
import { useRunMarks } from "./run/useRunSession.ts";
import { SOURCES, type SourceContract, type SourceDef } from "./sources.ts";
import { EditorStore } from "./store.ts";
import { useEditorState } from "./useStore.ts";

export type Tab = "graph" | "json" | "split";

interface Session {
  /** The flow id and version of the file it was read from, or will be created as. */
  flowId: string;
  version: string;
  path: string;
  /** The checkout it was opened from: the only one it may be written to. */
  checkout: string;
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>;
  /** The saves of this flow, one after another. */
  saving: Promise<void>;
}

interface Note {
  kind: "ok" | "warn" | "error";
  text: string;
}

interface Question {
  title: string;
  body: string;
  yes: string;
  no: string;
  answer: (yes: boolean) => void;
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
function relativeTo(checkout: string | undefined, path: string): string {
  if (!checkout || !path.startsWith(checkout)) return path;
  return path.slice(checkout.length).replace(/^[\\/]+/, "");
}

/** The most engines listed below the current one, besides the baseline and those that matter. */
const OLDER_ENGINES = 20;

/**
 * The engines a flow can be checked against: the baseline up to one past the current. When that
 * is a long way, only the latest of them, and the first few that added something.
 */
export function enginesOf(catalog: ActionCatalog): { version: number; note: string }[] {
  const e = catalog.engine;
  if (!e) return [];
  const { baseline, current } = e;
  const versions = new Set([baseline, current, current + 1]);
  for (let i = 1; i <= OLDER_ENGINES && current - i > baseline; i++) versions.add(current - i);
  const added = [...new Set(Object.values(e.features))].sort((a, b) => a - b);
  for (const v of added.filter((v) => v > baseline && v < current).slice(0, OLDER_ENGINES)) {
    versions.add(v);
  }
  return [...versions]
    .sort((a, b) => a - b)
    .map((version) => ({
      version,
      note: version === current ? "current" : version > current ? "assumed" : "older",
    }));
}

/** Whether an engine version runs a kind of step, by the catalog's engine table. */
export function kindRuns(catalog: ActionCatalog, kind: NodeKind, engine: number): boolean {
  const supported = supportedKinds(catalog);
  if (!supported) return true;
  const since = catalog.engine?.features[`kind:${kind}`];
  return supported.has(kind) && since !== undefined && since <= engine;
}

/**
 * The contract read from a checkout. When the host cannot read it, or reading it fails in any
 * way, no file of it was read: never an exception, which would leave the contract before in use.
 */
async function contractOf(host: Host, source: SourceDef): Promise<SourceContract | null> {
  try {
    return source.contract?.(await host.readContract(source.id)) ?? null;
  } catch (e) {
    // No checkout to read: listing its flows says so.
    if (e instanceof HostError && e.kind === "not-a-checkout") return null;
    const message = failure(e);
    const files = source.contractFiles.map(
      (name): ContractFile => ({ state: "unreadable", name, message }),
    );
    return source.contract?.(files) ?? null;
  }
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

/** Whether an event is in a field whose text is its own, not the flow's. */
const ownText = (t: EventTarget | null) =>
  isEditable(t) && !!(t as HTMLElement).closest(".run-panel");

const NO_FLOWS: FlowEntry[] = [];
const BOTH_OPEN: Panels = { sidebar: true, inspector: true };

/** Where saving the session's current text writes: its own file, or a new one. */
function saveTarget(s: Session): { id: string; version: string; moved: boolean } {
  const { id, version } = peek(s.store.getState().text);
  const to = { id: id ?? s.flowId, version: version ?? s.version };
  return { ...to, moved: to.id !== s.flowId || to.version !== s.version };
}

/** The whole window: sources and flows, the flow's graph and JSON, the inspector and issues. */
export function App(props: {
  host: Host;
  initialTab?: Tab;
  /** Called once the window is drawn with the loaded settings. */
  onReady?: () => void;
}) {
  const { host, onReady } = props;
  const [sourceId] = useState<SourceId>("desktop");
  const source = SOURCES.find((s) => s.id === sourceId) ?? SOURCES[0]!;
  /** What the checkout's definitions are checked against; null until it has been read. */
  const [contract, setContract] = useState<SourceContract | null>(null);
  const catalog = useMemo(() => (contract ?? source.contract!([])).catalog, [contract, source]);
  const [settings, setSettings] = useState<Settings | null>(null);
  /** The source's flows, and where they are; null until they have been read. */
  const [listing, setListing] = useState<Listing | null>(null);
  const entries = listing?.flows ?? NO_FLOWS;
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [listTick, setListTick] = useState(0);
  const sessions = useRef(new Map<string, Session>());
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [, bump] = useState(0);
  const [tab, setTab] = useState<Tab>(props.initialTab ?? "graph");
  const engines = enginesOf(catalog);
  /** The engine chosen to check against; the catalog's current one until then. */
  const [chosen, setChosen] = useState<number | null>(null);
  const engine = engines.some((e) => e.version === chosen)
    ? (chosen as number)
    : (catalog.engine?.current ?? 1);
  const [runs] = useState(() => new RunSession(host.runner));
  /** What the panel beside the graph shows. */
  const [side, setSide] = useState<"inspector" | "run">("inspector");
  const [note, setNote] = useState<Note | null>(null);
  const [dupOpen, setDupOpen] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);
  /** The panels as chosen here; as the settings have them until then. */
  const [chosenPanels, setChosenPanels] = useState<Panels | null>(null);
  const panels = chosenPanels ?? settings?.panels ?? BOTH_OPEN;
  /** The checkout the source's flows are in. */
  const checkout = listing?.place.checkout;
  /** Whether any checkout is chosen that may hold the source's flows. */
  const chosenAny = !!(settings?.flows || settings?.checkouts[sourceId]);
  /**
   * While the checkout is being changed: nothing can be edited, opened or saved from before the
   * unsaved changes are counted, and no flow is shown once the host is asked to switch (`to`).
   */
  const [switching, setSwitching] = useState<{ to?: string } | null>(null);
  const locked = useRef(false);
  const open = openPath && !switching?.to ? (sessions.current.get(openPath) ?? null) : null;
  const store = open?.store ?? null;
  const running = panels.inspector && side === "run";
  const marks = useRunMarks(
    runs,
    open
      ? {
          source: sourceId,
          checkout: open.checkout,
          flowId: runsAs(sourceId, open),
          text: open.store.getState().text,
        }
      : null,
    running,
  );
  // Whether there is a runner depends on the checkout, and it may have been built meanwhile.
  const product = settings?.checkouts[sourceId];
  // biome-ignore lint/correctness/useExhaustiveDependencies: another checkout may have another
  useEffect(() => {
    if (running) void runs.look(sourceId);
  }, [running, runs, sourceId, product]);
  /** Bumped when the checkout changes: answers asked for before then are dropped. */
  const epoch = useRef(0);
  /** Bumped by each open: an open overtaken by a later one is dropped. */
  const openSeq = useRef(0);
  /** Bumped by each reading of the checkout: one overtaken by a later one is dropped. */
  const refreshSeq = useRef(0);

  const knownFlows = useMemo(
    () => new Map(entries.map((e) => [e.id, e.versions.map((v) => v.version)])),
    [entries],
  );
  // What a store made now is checked against: read when it is made, not when it was asked for.
  const context = useRef({ engine, knownFlows, checkout, contract });
  context.current = { engine, knownFlows, checkout, contract };

  const error = useCallback((text: string) => setNote({ kind: "error", text }), []);

  const ask = useCallback(
    (q: Omit<Question, "answer">) =>
      new Promise<boolean>((resolve) =>
        setQuestion({
          ...q,
          answer: (yes) => {
            setQuestion(null);
            resolve(yes);
          },
        }),
      ),
    [],
  );

  const refresh = useCallback(async () => {
    const at = epoch.current;
    const seq = ++refreshSeq.current;
    const live = () => at === epoch.current && seq === refreshSeq.current;
    if (!chosenAny) {
      setListing(null);
      return;
    }
    setLoading(true);
    // Set together with the list: no flow opens before its contract is known.
    const reading = contractOf(host, source);
    const adopt = async () => {
      const c = await reading;
      if (c && live()) setContract(c);
    };
    try {
      const list = await host.listFlows(sourceId);
      await adopt();
      if (!live()) return;
      setListing(list);
      const t: Record<string, string> = {};
      await Promise.all(
        list.flows.map(async (e) => {
          const latest = e.versions[e.versions.length - 1];
          if (!latest) return;
          try {
            t[e.id] = peek(await host.readFlow(sourceId, e.id, latest.version)).title ?? "";
          } catch {
            t[e.id] = "";
          }
        }),
      );
      if (live()) setTitles(t);
    } catch (e) {
      await adopt();
      if (live()) error(`Could not list flows: ${failure(e)}`);
    } finally {
      if (live()) setLoading(false);
    }
  }, [host, source, sourceId, chosenAny, error]);

  useEffect(() => {
    host.loadSettings().then(setSettings, (e) => error(`Could not load settings: ${failure(e)}`));
  }, [host, error]);

  const ready = settings !== null;
  useEffect(() => {
    if (ready) onReady?.();
  }, [ready, onReady]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: listTick asks for a fresh list
  useEffect(() => {
    void refresh();
  }, [refresh, listTick]);

  useEffect(() => {
    for (const s of sessions.current.values()) s.store.setKnownFlows(knownFlows);
  }, [knownFlows]);

  useEffect(() => {
    if (!contract) return;
    for (const s of sessions.current.values()) {
      s.store.setContract(contract.adapter, contract.catalog);
    }
  }, [contract]);

  useEffect(() => {
    for (const s of sessions.current.values()) s.store.setEngine(engine);
  }, [engine]);

  /** A store for a file, checked against what is known now; null before the contract is read. */
  const newStore = useCallback((path: string) => {
    const c = context.current;
    if (!c.contract) return null;
    return new EditorStore({
      adapter: c.contract.adapter,
      catalog: c.contract.catalog,
      knownFlows: c.knownFlows,
      engine: c.engine,
      file: relativeTo(c.checkout, path),
    });
  }, []);

  const openVersion = useCallback(
    async (flowId: string, version: string, path: string) => {
      const from = context.current.checkout;
      if (locked.current || !from) return;
      const seq = ++openSeq.current;
      const at = epoch.current;
      if (sessions.current.has(path)) {
        setOpenPath(path);
        return;
      }
      let text: string;
      try {
        text = await host.readFlow(sourceId, flowId, version);
      } catch (e) {
        if (seq !== openSeq.current || at !== epoch.current) return;
        if (e instanceof HostError && e.kind === "missing") {
          error(`${flowId} ${version} is no longer in the checkout`);
          setListTick((n) => n + 1);
        } else {
          error(`Could not read ${flowId} ${version}: ${failure(e)}`);
        }
        return;
      }
      if (seq !== openSeq.current || at !== epoch.current) return;
      if (!sessions.current.has(path)) {
        const st = newStore(path);
        if (!st) return;
        st.open({ path, text });
        sessions.current.set(path, {
          flowId,
          version,
          path,
          checkout: from,
          store: st,
          saving: Promise.resolve(),
        });
      }
      setOpenPath(path);
    },
    [host, sourceId, newStore, error],
  );

  const openFlow = useCallback(
    (flowId: string) => {
      const pending = [...sessions.current.values()].find(
        (s) => s.flowId === flowId && s.store.getState().isNew,
      );
      if (pending) {
        openSeq.current++;
        setOpenPath(pending.path);
        return;
      }
      const e = entries.find((x) => x.id === flowId);
      const latest = e?.versions[e.versions.length - 1];
      if (latest) void openVersion(flowId, latest.version, latest.path);
    },
    [entries, openVersion],
  );

  // Rerender when any open flow changes (its unsaved dot, the Save button). A layout effect, so
  // no edit can land between drawing a flow just opened and listening to it.
  useLayoutEffect(() => {
    const offs = [...sessions.current.values()].map((s) =>
      s.store.subscribe(() => bump((n) => n + 1)),
    );
    return () => {
      for (const off of offs) off();
    };
  });

  /** Writes what the session holds now. A changed id or version goes to a new file. */
  const saveNow = useCallback(
    async (s: Session) => {
      const at = epoch.current;
      const state = s.store.getState();
      if (!state.dirty || sessions.current.get(s.path) !== s) return;
      let point: ReturnType<typeof s.store.savePoint>;
      try {
        point = s.store.savePoint();
      } catch (e) {
        error(`Not saved: ${failure(e)}`);
        return;
      }
      const { id, version } = peek(point.text);
      const to = { id: id ?? s.flowId, version: version ?? s.version };
      const moved = to.id !== s.flowId || to.version !== s.version;
      const mode = moved || state.isNew ? "create" : "replace";
      let written: string;
      try {
        written = await host.writeFlow(sourceId, s.checkout, to.id, to.version, point.bytes, mode);
      } catch (e) {
        if (at === epoch.current) error(`Not saved: ${failure(e)}`);
        return;
      }
      if (at !== epoch.current) return;
      const before = { id: s.flowId, version: s.version, path: s.path };
      s.store.markSaved(point, written);
      if (moved || written !== s.path) {
        sessions.current.delete(s.path);
        s.flowId = to.id;
        s.version = to.version;
        s.path = written;
        sessions.current.set(written, s);
        s.store.setFile(relativeTo(context.current.checkout, written));
        setOpenPath((p) => (p === before.path ? written : p));
      }
      const what =
        moved && !state.isNew
          ? `Saved ${to.id} ${to.version} as a new file; ${before.id} ${before.version} is unchanged`
          : `Saved ${to.id} ${to.version}`;
      setNote(
        context.current.contract?.errors.length
          ? {
              kind: "warn",
              text: `${what}, not checked: this checkout's contract cannot be used`,
            }
          : { kind: "ok", text: what },
      );
      if (moved || state.isNew) setListTick((n) => n + 1);
    },
    [host, sourceId, error],
  );

  const save = useCallback(() => {
    const s = open;
    if (!s || locked.current) return Promise.resolve();
    s.saving = s.saving.then(() => saveNow(s));
    return s.saving;
  }, [open, saveNow]);

  /** Opens a new flow file (imported or duplicated), unsaved; a reason when it cannot. */
  const addNew = useCallback(
    async (text: string, label: string): Promise<string | null> => {
      const { id, version } = peek(text);
      if (!id || !version || !checkout) return `${label}: the file has no id and version`;
      if ([...sessions.current.values()].some((s) => s.flowId === id && s.version === version)) {
        return `${id} ${version} is already open, not yet saved: save it first, or give this one another id or version`;
      }
      if (entries.some((e) => e.id === id && e.versions.some((v) => v.version === version))) {
        return `${id} ${version} is already in the checkout: give it another id or version first`;
      }
      const at = epoch.current;
      const busy = `${label}: the checkout is being changed, so nothing was opened`;
      if (locked.current) return busy;
      let path: string;
      try {
        path = (await host.flowPath(sourceId, id, version)).path;
      } catch (e) {
        return `${label}: ${failure(e)}`;
      }
      if (locked.current || at !== epoch.current) return busy;
      if (sessions.current.has(path)) return `${id} ${version} is already open`;
      const st = newStore(path);
      if (!st) return `${label}: the checkout's schema and catalog have not been read yet`;
      st.open({ path, text, isNew: true });
      sessions.current.set(path, {
        flowId: id,
        version,
        path,
        checkout,
        store: st,
        saving: Promise.resolve(),
      });
      openSeq.current++;
      setOpenPath(path);
      setNote({ kind: "ok", text: `${label} ${id} ${version}: save to write it to the checkout` });
      return null;
    },
    [checkout, entries, host, newStore, sourceId],
  );

  const doImport = useCallback(async () => {
    let file: Awaited<ReturnType<Host["importFile"]>>;
    try {
      file = await host.importFile();
    } catch (e) {
      error(`Not imported: ${failure(e)}`);
      return;
    }
    if (!file) return;
    const why = await addNew(file.text, "Imported");
    if (why) error(why);
  }, [host, addNew, error]);

  const doExport = useCallback(async () => {
    if (!open) return;
    try {
      const where = await host.exportFile(
        `${open.flowId}-${open.version}.json`,
        open.store.fileText(),
      );
      if (where) setNote({ kind: "ok", text: `Exported to ${where}` });
    } catch (e) {
      error(`Not exported: ${failure(e)}`);
    }
  }, [open, host, error]);

  /** Switches to the folder at `root` while nothing can change; whether it did. */
  const switchTo = useCallback(
    async (what: CheckoutOf, folder: string, root: string) => {
      // A save under way belongs to this checkout: it ends first, and may leave nothing unsaved.
      await Promise.all([...sessions.current.values()].map((s) => s.saving));
      const dirty = [...sessions.current.values()].filter((s) => s.store.getState().dirty);
      if (dirty.length) {
        const names = dirty.map((s) => `${s.flowId} ${s.version}`).join(", ");
        const yes = await ask({
          title: "Drop unsaved changes?",
          body: `${names} ${dirty.length === 1 ? "has" : "have"} unsaved changes. Switching to ${root} drops them.`,
          yes: "Drop them",
          no: "Keep them",
        });
        if (!yes) return;
      }
      // Its runner and its flow belong to this checkout too.
      try {
        await runs.stop();
      } catch (e) {
        error(`Not switched: the run that is going did not stop: ${failure(e)}`);
        return;
      }
      setSwitching({ to: root });
      let next: Settings;
      try {
        next = await host.setCheckout(what, folder);
      } catch (e) {
        error(`Not switched: ${failure(e)}`);
        return;
      }
      epoch.current++;
      openSeq.current++;
      sessions.current.clear();
      setOpenPath(null);
      setListing(null);
      setTitles({});
      setContract(null);
      setChosen(null);
      setSettings(next);
      setListTick((n) => n + 1);
      const name = SOURCES.find((x) => x.id === what)?.displayName ?? "Flows";
      setNote({ kind: "ok", text: `${name} checkout: ${root}` });
    },
    [host, runs, ask, error],
  );

  const changeCheckout = useCallback(
    async (what: CheckoutOf) => {
      if (locked.current) return;
      let folder: string | null;
      try {
        folder = await host.pickFolder();
      } catch (e) {
        error(`Could not choose a folder: ${failure(e)}`);
        return;
      }
      if (!folder) return;
      // Nothing changes unless the folder is a checkout.
      let root: string;
      try {
        root = await host.checkCheckout(what, folder);
      } catch (e) {
        error(`Not switched: ${failure(e)}`);
        return;
      }
      if (locked.current) return;
      locked.current = true;
      setSwitching({});
      try {
        await switchTo(what, folder, root);
      } finally {
        locked.current = false;
        setSwitching(null);
      }
    },
    [host, switchTo, error],
  );

  const togglePanel = useCallback(
    (panel: keyof Panels) => {
      const next = { ...panels, [panel]: !panels[panel] };
      // The focus does not stay behind in a panel that closes.
      if (document.getElementById(panel)?.contains(document.activeElement)) {
        document.getElementById(`${panel}-toggle`)?.focus();
      }
      setChosenPanels(next);
      host.savePanels(next).catch((e) => error(`The panels are not remembered: ${failure(e)}`));
    },
    [host, panels, error],
  );

  // Keyboard: the side panels, with or without a flow open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isShortcut(e) || e.key.toLowerCase() !== "b") return;
      // Also from the JSON editor, which must not act on the key itself.
      e.preventDefault();
      // Held down, it would flicker.
      if (!e.repeat) togglePanel(e.shiftKey ? "inspector" : "sidebar");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePanel]);

  // Keyboard: undo, redo, save, delete the selected step.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!store || locked.current || e.defaultPrevented || e.isComposing) return;
      const mod = isShortcut(e);
      const key = e.key.toLowerCase();
      if (mod && (key === "z" || key === "y") && ownText(e.target)) return;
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
        if (sel && !inJson && !store.getState().stale) {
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
  const target = open ? saveTarget(open) : null;
  const saveLabel = !target?.moved
    ? "Save"
    : target.id === open?.flowId
      ? `Save as ${target.version}`
      : `Save as ${target.id} ${target.version}`;
  const takenIds = new Set([
    ...entries.map((e) => e.id),
    ...[...sessions.current.values()].map((s) => s.flowId),
  ]);

  return (
    <div className={panels.sidebar ? "app" : "app no-sidebar"} data-host={host.kind}>
      <Sidebar
        inert={!!switching}
        sources={SOURCES}
        active={sourceId}
        settings={settings}
        listing={listing}
        flows={flowItems}
        openId={open?.flowId ?? null}
        loading={loading}
        onChangeCheckout={(what) => void changeCheckout(what)}
        onOpen={openFlow}
        store={store}
        hidden={!panels.sidebar}
      />
      <div className="main" inert={!!switching}>
        <TopBar
          store={store}
          versions={entry?.versions.map((v) => v.version) ?? []}
          version={open?.version ?? null}
          onVersion={(v) => {
            const f = entry?.versions.find((x) => x.version === v);
            if (f && open) void openVersion(open.flowId, f.version, f.path);
          }}
          onSave={() => void save()}
          saveLabel={saveLabel}
          onImport={() => void doImport()}
          onExport={() => void doExport()}
          onDuplicate={() => setDupOpen(true)}
          canImport={!!checkout && !switching}
          engines={engines}
          engine={engine}
          onEngine={setChosen}
          panels={panels}
          onPanel={togglePanel}
        />
        {contract?.errors.length ? (
          <div className="banner contract-error" role="alert" data-testid="contract-error">
            <strong>Contract error</strong>
            <span>
              {contract.errors.map((e) => (
                <span key={e.file} className="contract-file">
                  <code>{e.file}</code> in this checkout cannot be used: {e.message}
                </span>
              ))}
              <span className="contract-file">
                Until it is fixed, flows are checked against the editor's own copy of{" "}
                {contract.errors.length === 1 ? "that file" : "those files"}. Desktop may refuse
                what passes here.
              </span>
            </span>
            <button type="button" onClick={() => setListTick((n) => n + 1)} disabled={loading}>
              Read again
            </button>
          </div>
        ) : null}
        {contract?.stubNote ? (
          <div className="banner stub" role="note" data-testid="stub-banner">
            <strong>Stub contract</strong>
            <span>{contract.stubNote}</span>
          </div>
        ) : null}
        {target?.moved ? (
          <div className="banner info" role="note" data-testid="new-version-note">
            <span>
              {target.id === open?.flowId
                ? `The version is now ${target.version}: saving writes a new file, ${target.version}.json, and leaves ${open?.version}.json as it is.`
                : `The id is now ${target.id}: saving writes a new file for ${target.id} ${target.version} and leaves ${open?.flowId} as it is.`}
            </span>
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
        <div
          className={
            !panels.inspector ? "workspace no-inspector" : running ? "workspace run" : "workspace"
          }
        >
          <div className="center">
            {store ? (
              <RunMarksContext value={marks}>
                <Center store={store} tab={tab} setTab={setTab} kinds={kinds} catalog={catalog} />
              </RunMarksContext>
            ) : switching?.to ? (
              <div className="center-empty" role="status" data-testid="switching">
                <p className="muted">Switching to {switching.to}…</p>
              </div>
            ) : (
              <div className="center-empty">
                <div className="empty-card">
                  <h2>{checkout ? "Pick a flow" : "Choose the flows checkout"}</h2>
                  <p className="muted">
                    {checkout
                      ? `Choose a flow on the left to see its graph and JSON. Definitions live in ${listing?.place.folders.join(" and ")}.`
                      : "Pick the folder of the flows repository: it has a flows.json."}
                  </p>
                </div>
              </div>
            )}
          </div>
          <div
            className="inspector-slot"
            id="inspector"
            data-testid="inspector-panel"
            hidden={!panels.inspector}
          >
            <fieldset className="side-tabs" aria-label="Side panel">
              {(["inspector", "run"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={side === t}
                  className={side === t ? "active" : ""}
                  onClick={() => setSide(t)}
                  data-testid={`side-${t}`}
                >
                  {t === "inspector" ? "Inspector" : "Run"}
                </button>
              ))}
            </fieldset>
            {side === "run" ? (
              <RunPanel
                host={host}
                session={runs}
                source={sourceId}
                flow={
                  open
                    ? {
                        store: open.store,
                        checkout: open.checkout,
                        flowId: open.flowId,
                        version: open.version,
                        versions: entry?.versions.map((v) => v.version) ?? [],
                      }
                    : null
                }
                catalog={catalog}
                engines={engines}
                engine={engine}
                onEngine={setChosen}
              />
            ) : store ? (
              <Inspector store={store} catalog={catalog} flowIds={entries.map((e) => e.id)} />
            ) : (
              <aside className="inspector">
                <div className="empty">Nothing selected.</div>
              </aside>
            )}
          </div>
        </div>
      </div>
      {dupOpen && store ? (
        <DuplicateDialog
          currentId={open?.flowId ?? ""}
          taken={takenIds}
          onCancel={() => setDupOpen(false)}
          onDuplicate={async (id) => {
            let text: string;
            try {
              text = store.duplicateText(id);
            } catch (e) {
              return failure(e);
            }
            const why = await addNew(text, "Duplicated as");
            if (!why) setDupOpen(false);
            return why;
          }}
        />
      ) : null}
      {question ? <QuestionDialog question={question} /> : null}
    </div>
  );
}

function QuestionDialog(props: { question: Question }) {
  const q = props.question;
  return (
    <div className="dialog-backdrop">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="q-title">
        <h2 id="q-title">{q.title}</h2>
        <p>{q.body}</p>
        <div className="dialog-actions">
          {/* biome-ignore lint/a11y/noAutofocus: the safe answer has the focus */}
          <button type="button" autoFocus onClick={() => q.answer(false)}>
            {q.no}
          </button>
          <button type="button" className="danger" onClick={() => q.answer(true)}>
            {q.yes}
          </button>
        </div>
      </div>
    </div>
  );
}

function Center(props: {
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>;
  tab: Tab;
  setTab: (t: Tab) => void;
  kinds: NodeKind[];
  catalog: ActionCatalog;
}) {
  const { store, tab, setTab } = props;
  const state = useEditorState(store);
  /** The view the person panned or zoomed to, until another flow opens or they ask for a fit. */
  const held = useRef<View | null>(null);
  const [fit, setFit] = useState(0);
  const shown = useRef(store);
  if (shown.current !== store) {
    shown.current = store;
    held.current = null;
  }
  return (
    <ReactFlowProvider>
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
        {tab !== "json" ? <SimulatedBadge /> : null}
        <span className="spacer" />
        {tab !== "json" ? <ZoomControls held={held} onFit={() => setFit((n) => n + 1)} /> : null}
        <AddStepMenu
          kinds={props.kinds}
          onAdd={(k) => store.addStep(k)}
          disabled={!store.editor || state.doc === null || state.stale}
        />
      </div>
      {state.error ? (
        <div className="error-bar" role="alert">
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
        {tab !== "json" ? (
          <GraphView store={store} catalog={props.catalog} held={held} fit={fit} />
        ) : null}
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
    </ReactFlowProvider>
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
            setError(`${next} is already a flow in this checkout, or open and not yet saved`);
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
