import {
  type ActionCatalog,
  type ContractFile,
  type NodeKind,
  type SourceId,
  supportedKinds,
} from "@flow-editor/core";
import { ReactFlowProvider } from "@xyflow/react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type Choice,
  DuplicateDialog,
  type Question,
  QuestionDialog,
} from "./components/Dialogs.tsx";
import { GraphView, ZoomControls } from "./components/GraphView.tsx";
import { Inspector } from "./components/Inspector.tsx";
import { IssuesPanel } from "./components/IssuesPanel.tsx";
import { JsonView } from "./components/JsonView.tsx";
import { type FlowListItem, Sidebar } from "./components/Sidebar.tsx";
import { AddStepMenu, TopBar } from "./components/TopBar.tsx";
import { VersionNotes } from "./components/VersionNotes.tsx";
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
  type WriteMode,
} from "./host.ts";
import { isShortcut } from "./keys.ts";
import {
  type FilePart,
  headOf,
  parsed,
  type Raised,
  SOURCES,
  type SourceContract,
  type SourceDef,
  sourceOf,
} from "./sources.ts";
import { type EditorState, EditorStore } from "./store.ts";
import { useEditorState } from "./useStore.ts";
import { VersionsView } from "./versions/VersionsView.tsx";
import { asNewVersion, newest, versionState } from "./versions.ts";

export type Tab = "graph" | "json" | "split" | "versions";

interface Session {
  source: SourceId;
  /** The flow id and version of the file it was read from, or will be created as. */
  flowId: string;
  version: string;
  path: string;
  /** Which flow of the file is shown, by its place, when the file holds several. */
  part: number;
  /** The folder of `flows.json` a new flow goes in, when the person chose one. */
  folder?: string;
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

/** What is known of a file before it is opened: its title, and the flows it holds. */
interface Heading {
  title: string;
  parts: FilePart[];
}

/** What is kept of a source while another one is shown. */
interface Shown {
  listing: Listing | null;
  contract: SourceContract | null;
  headings: Record<string, Heading>;
  openPath: string | null;
}

/** The place of a file in a layout, `flows/<id>/<version>.json`, whatever its folder is called. */
const layoutPath = (path: string) => ["flows", ...path.split(/[\\/]/).slice(-2)].join("/");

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
    if (e instanceof HostError && e.kind === "not-a-checkout") {
      // No product checkout, so no file of it.
      const bundled = source.contract?.([]);
      return bundled
        ? {
            ...bundled,
            stubNote: `No ${source.displayName} checkout is chosen, so these flows are checked against the editor's bundled copies of its schema and catalog.`,
          }
        : null;
    }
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

const NO_FLOWS: FlowEntry[] = [];
const BOTH_OPEN: Panels = { sidebar: true, inspector: true };

/** Where saving the session's current text writes: its own file, or a new one. */
function saveTarget(s: Session): { id: string; version: string; moved: boolean } {
  const { id, version } = headOf(sourceOf(s.source), s.store.getState().text);
  const to = { id: id ?? s.flowId, version: version ?? s.version };
  return { ...to, moved: to.id !== s.flowId || to.version !== s.version };
}

/** The flows of a session's file, as its text has them now. */
const partsOf = (s: Session): FilePart[] =>
  sourceOf(s.source).parts?.(s.store.getState().doc) ?? [];

/** The versions an open flow's changes need, when it has smaller ones. */
function raiseOf(
  store: Session["store"],
  now: EditorState<unknown>,
  source: SourceDef,
  catalog: ActionCatalog,
  above: readonly string[],
): Raised | null {
  const before = store.shippedDoc;
  const changed = now.dirty && now.doc !== null && !now.stale && now.readOnly === null;
  if (!source.raise || !changed || before === null) return null;
  return source.raise(now.doc, before, catalog, above);
}

/** A message from the host as a sentence. */
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

/** The whole window: sources and flows, the flow's graph and JSON, the inspector and issues. */
export function App(props: {
  host: Host;
  initialTab?: Tab;
  /** Called once the window is drawn with the loaded settings. */
  onReady?: () => void;
}) {
  const { host, onReady } = props;
  const [sourceId, setSourceId] = useState<SourceId>("desktop");
  const source = sourceOf(sourceId);
  /** What the checkout's definitions are checked against; null until it has been read. */
  const [contract, setContract] = useState<SourceContract | null>(null);
  const catalog = useMemo(() => (contract ?? source.contract!([])).catalog, [contract, source]);
  const [settings, setSettings] = useState<Settings | null>(null);
  /** The source's flows, and where they are; null until they have been read. */
  const [listing, setListing] = useState<Listing | null>(null);
  const entries = listing?.flows ?? NO_FLOWS;
  const [headings, setHeadings] = useState<Record<string, Heading>>({});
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
  const inVersions = tab === "versions" && store !== null;
  const inspecting = panels.inspector && !inVersions;
  /** Bumped when the checkout changes: answers asked for before then are dropped. */
  const epoch = useRef(0);
  /** Bumped by each open: an open overtaken by a later one is dropped. */
  const openSeq = useRef(0);
  /** Bumped by each reading of the checkout: one overtaken by a later one is dropped. */
  const refreshSeq = useRef(0);

  const knownFlows = useMemo(
    () =>
      source.callsFlows
        ? new Map(entries.map((e) => [e.id, e.versions.map((v) => v.version)]))
        : undefined,
    [entries, source],
  );
  // What a store made now is checked against: read when it is made, not when it was asked for.
  const context = useRef({ sourceId, engine, knownFlows, checkout, contract, listing });
  context.current = { sourceId, engine, knownFlows, checkout, contract, listing };
  /** The open flows of the source shown. */
  const mine = () => [...sessions.current.values()].filter((s) => s.source === sourceId);

  const error = useCallback((text: string) => setNote({ kind: "error", text }), []);

  /** A dialog of the Versions view. */
  const [dialog, setDialog] = useState<ReactNode>(null);
  const asking = question !== null || dupOpen || dialog !== null;
  const ask = useCallback(
    (title: string, body: string, choices: Choice[]) =>
      new Promise<string | null>((resolve) =>
        setQuestion({
          title,
          body,
          choices,
          answer: (value) => {
            setQuestion(null);
            resolve(value);
          },
        }),
      ),
    [],
  );

  /**
   * Tells a session what its version is measured from, and whether it can change at all. The
   * published text is read once for each version: it never changes.
   */
  const shippedTexts = useRef(new Map<string, string>());
  const place = useCallback(
    async (s: Session) => {
      const { listing } = context.current;
      if (!listing || context.current.sourceId !== s.source) return;
      const at = epoch.current;
      const entry = listing.flows.find((e) => e.id === s.flowId);
      const state = versionState(entry, s.version, listing.published.known);
      s.store.setReadOnly(
        state.published && !s.store.getState().isNew
          ? `${s.flowId} ${s.version} is published and never changes: make a new version`
          : null,
      );
      const base = entry?.versions.find((v) => v.version === state.base);
      if (!base) {
        s.store.setShipped(undefined);
        return;
      }
      let text = shippedTexts.current.get(base.path);
      if (text === undefined) {
        try {
          text = await host.readFlow(s.source, s.flowId, base.version);
        } catch (e) {
          if (at === epoch.current)
            error(`Could not read ${s.flowId} ${base.version}: ${failure(e)}`);
          return;
        }
        if (at !== epoch.current) return;
        if (base.published) shippedTexts.current.set(base.path, text);
      }
      s.store.setShipped(text);
    },
    [host, error],
  );

  const refresh = useCallback(async () => {
    const at = epoch.current;
    const seq = ++refreshSeq.current;
    const live = () => at === epoch.current && seq === refreshSeq.current;
    if (!chosenAny) {
      setListing(null);
      setLoading(false);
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
      const t: Record<string, Heading> = {};
      await Promise.all(
        list.flows.map(async (e) => {
          const latest = e.versions[e.versions.length - 1];
          if (!latest) return;
          try {
            const doc = parsed(await host.readFlow(sourceId, e.id, latest.version));
            t[e.id] = { title: source.head(doc).title ?? "", parts: source.parts?.(doc) ?? [] };
          } catch {
            t[e.id] = { title: "", parts: [] };
          }
        }),
      );
      if (live()) setHeadings(t);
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: `mine` reads what is open now
  useEffect(() => {
    for (const s of mine()) s.store.setKnownFlows(knownFlows);
  }, [knownFlows]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `mine` reads what is open now
  useEffect(() => {
    if (!contract) return;
    for (const s of mine()) s.store.setContract(contract.adapter(s.part), contract.catalog);
  }, [contract]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `mine` reads what is open now
  useEffect(() => {
    for (const s of mine()) s.store.setEngine(engine);
  }, [engine, sourceId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `mine` reads what is open now
  useEffect(() => {
    if (listing) for (const s of mine()) void place(s);
  }, [listing, place]);

  /** What is kept of each source while another is shown. */
  const shown = useRef(new Map<SourceId, Shown>());
  const showSource = (id: SourceId) => {
    if (id === sourceId || locked.current) return;
    shown.current.set(sourceId, { listing, contract, headings, openPath });
    const was = shown.current.get(id);
    // Answers about the source left behind are dropped.
    openSeq.current++;
    refreshSeq.current++;
    setSourceId(id);
    setListing(was?.listing ?? null);
    setContract(was?.contract ?? null);
    setHeadings(was?.headings ?? {});
    setOpenPath(was?.openPath ?? null);
    setChosen(null);
    setNote(null);
  };

  /** Shows another flow of the open file. */
  const showPart = useCallback((s: Session, part: number) => {
    const { contract } = context.current;
    if (part === s.part || !contract) return;
    s.part = part;
    s.store.setContract(contract.adapter(part), contract.catalog);
    s.store.select(null);
    const at = partsOf(s)[part];
    if (at) s.store.revealPointer(at.pointer);
    bump((n) => n + 1);
  }, []);

  /** A store for a file, checked against what is known now; null before the contract is read. */
  const newStore = useCallback((path: string, part: number) => {
    const c = context.current;
    if (!c.contract) return null;
    return new EditorStore({
      adapter: c.contract.adapter(part),
      catalog: c.contract.catalog,
      knownFlows: c.knownFlows,
      engine: c.engine,
      file: layoutPath(path),
    });
  }, []);

  const openVersion = useCallback(
    async (flowId: string, version: string, path: string, part = 0) => {
      const from = context.current.checkout;
      if (locked.current || !from) return;
      const seq = ++openSeq.current;
      const at = epoch.current;
      const there = sessions.current.get(path);
      if (there) {
        showPart(there, part);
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
        const st = newStore(path, part);
        if (!st) return;
        st.open({ path, text });
        const s: Session = {
          source: sourceId,
          flowId,
          version,
          path,
          part,
          checkout: from,
          store: st,
          saving: Promise.resolve(),
        };
        sessions.current.set(path, s);
        const at = part ? partsOf(s)[part] : undefined;
        if (at) st.revealPointer(at.pointer);
        void place(s);
      }
      setOpenPath(path);
    },
    [host, sourceId, newStore, showPart, place, error],
  );

  const openFlow = useCallback(
    (flowId: string, part?: number) => {
      const pending = [...sessions.current.values()].find(
        (s) => s.source === sourceId && s.flowId === flowId && s.store.getState().isNew,
      );
      if (pending) {
        openSeq.current++;
        showPart(pending, part ?? pending.part);
        setOpenPath(pending.path);
        return;
      }
      const e = entries.find((x) => x.id === flowId);
      const latest = e?.versions[e.versions.length - 1];
      // A playbook of the version that is open, or else of the newest.
      const now = openPath ? sessions.current.get(openPath) : undefined;
      if (part !== undefined && now?.source === sourceId && now.flowId === flowId) {
        showPart(now, part);
      } else if (latest) void openVersion(flowId, latest.version, latest.path, part);
    },
    [entries, openVersion, openPath, showPart, sourceId],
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

  /** The document as the next version of its flow, above every version there is or that is open. */
  const nextVersionOf = useCallback(
    async (s: Session, doc: unknown) => {
      // Another source may be shown by now.
      const c = context.current;
      const of = c.sourceId === s.source ? c : shown.current.get(s.source);
      const def = sourceOf(s.source);
      const { listing, contract } = of ?? {};
      const entry = listing?.flows.find((e) => e.id === s.flowId);
      if (!contract) throw new Error("the schema and catalog have not been read yet");
      const isOpen = [...sessions.current.values()].filter(
        (x) => x.source === s.source && x.flowId === s.flowId,
      );
      const there = entry?.versions ?? [];
      // Its changes are measured from the newest published version, or else the newest there is.
      const from =
        newest(there.filter((v) => v.published).map((v) => v.version)) ??
        newest(there.map((v) => v.version));
      const last = from === undefined ? doc : parsed(await host.readFlow(s.source, s.flowId, from));
      const taken = [
        ...there.map((v) => v.version),
        ...(entry?.ahead ?? []),
        ...isOpen.map((x) => x.version),
      ];
      return asNewVersion(def, doc, last, contract.catalog, taken);
    },
    [host],
  );

  /**
   * Writes what the session holds now. A changed id or version goes to a new file. A file is
   * replaced only when it is known not to be published, or when the person, told why that is
   * unknown, says so: each time.
   */
  const saveNow = useCallback(
    async (s: Session): Promise<void> => {
      const at = epoch.current;
      const state = s.store.getState();
      if (!state.dirty || sessions.current.get(s.path) !== s) return;
      const def = sourceOf(s.source);
      let point: ReturnType<typeof s.store.savePoint>;
      try {
        point = s.store.savePoint();
      } catch (e) {
        error(`Not saved: ${failure(e)}`);
        return;
      }
      const { id, version } = headOf(def, point.text);
      const to = { id: id ?? s.flowId, version: version ?? s.version };
      const moved = to.id !== s.flowId || to.version !== s.version;
      const write = (mode: WriteMode) =>
        host.writeFlow(s.source, s.checkout, to.id, to.version, point.bytes, mode, s.folder);
      let written: string;
      try {
        written = await write(moved || state.isNew ? "create" : "replace");
      } catch (e) {
        if (at !== epoch.current) return;
        if (!(e instanceof HostError) || e.kind !== "published-unknown") {
          error(`Not saved: ${failure(e)}`);
          // The list is from before it was published.
          if (e instanceof HostError && e.kind === "published") setListTick((n) => n + 1);
          return;
        }
        const answer = await ask(
          `Save over ${to.id} ${to.version}?`,
          `${sentence(e.message)} If it is published, changing it breaks the runs that use it.`,
          [
            { label: "Cancel", value: "cancel" },
            { label: "Replace this file", value: "replace", danger: true },
            { label: "Save as a new version", value: "new", first: true },
          ],
        );
        if (at !== epoch.current) return;
        if (answer === "new") {
          try {
            const next = await nextVersionOf(s, s.store.getState().doc);
            if (!s.store.edit(() => next.doc)) return;
          } catch (why) {
            error(`Not saved: ${failure(why)}`);
            return;
          }
          return saveNow(s);
        }
        if (answer !== "replace") return;
        try {
          written = await write("replace-unchecked");
        } catch (why) {
          if (at === epoch.current) error(`Not saved: ${failure(why)}`);
          return;
        }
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
        s.store.setFile(layoutPath(written));
        setOpenPath((p) => (p === before.path ? written : p));
        const kept = shown.current.get(s.source);
        if (kept?.openPath === before.path) kept.openPath = written;
      }
      const what =
        moved && !state.isNew
          ? `Saved ${to.id} ${to.version} as a new file; ${before.id} ${before.version} is unchanged`
          : `Saved ${to.id} ${to.version}`;
      setNote(
        context.current.sourceId === s.source && context.current.contract?.errors.length
          ? {
              kind: "warn",
              text: `${what}, not checked: this checkout's contract cannot be used`,
            }
          : { kind: "ok", text: what },
      );
      if (moved || state.isNew) setListTick((n) => n + 1);
    },
    [host, ask, error, nextVersionOf],
  );

  const save = useCallback(() => {
    const s = open;
    if (!s || locked.current) return Promise.resolve();
    s.saving = s.saving.then(() => saveNow(s));
    return s.saving;
  }, [open, saveNow]);

  /** Opens a new flow file (imported or duplicated), unsaved; a reason when it cannot. */
  const addNew = useCallback(
    async (
      text: string,
      label: string,
      opts: {
        folder?: string;
        part?: number /** Leaves what is open in view. */;
        stay?: boolean;
      } = {},
    ): Promise<string | null> => {
      const { folder, part = 0 } = opts;
      const { id, version } = headOf(source, text);
      if (!id || !version || !checkout) return `${label}: the file has no id and version`;
      const isOpen = [...sessions.current.values()].some(
        (s) => s.source === sourceId && s.flowId === id && s.version === version,
      );
      if (isOpen) {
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
        const file = await host.flowPath(sourceId, id, version, folder);
        if (file.published) return `${id} ${version} is already published: give it another version`;
        path = file.path;
      } catch (e) {
        return `${label}: ${failure(e)}`;
      }
      if (locked.current || at !== epoch.current || context.current.sourceId !== sourceId) {
        return busy;
      }
      if (sessions.current.has(path)) return `${id} ${version} is already open`;
      const st = newStore(path, part);
      if (!st) return `${label}: the checkout's schema and catalog have not been read yet`;
      st.open({ path, text, isNew: true });
      const s: Session = {
        source: sourceId,
        flowId: id,
        version,
        path,
        part,
        ...(folder !== undefined ? { folder } : {}),
        checkout,
        store: st,
        saving: Promise.resolve(),
      };
      sessions.current.set(path, s);
      void place(s);
      if (opts.stay) return null;
      openSeq.current++;
      setOpenPath(path);
      setNote({ kind: "ok", text: `${label} ${id} ${version}: save to write it to the checkout` });
      return null;
    },
    [checkout, entries, host, newStore, place, source, sourceId],
  );

  /** Opens the next version of the open flow, with the text it has now. */
  const newVersion = useCallback(async () => {
    const s = open;
    if (!s) return;
    const { doc, stale } = s.store.getState();
    if (doc === null || stale) {
      error("No new version: the JSON does not parse");
      return;
    }
    try {
      const next = await nextVersionOf(s, doc);
      const text = s.store.serialize(next.doc);
      const why = await addNew(text, "New version:", { part: s.part });
      if (why) error(why);
      // Its changes go on in the new version; the file keeps what it has.
      else if (s.store.getState().dirty) sessions.current.delete(s.path);
    } catch (e) {
      error(`No new version: ${failure(e)}`);
    }
  }, [open, addNew, nextVersionOf, error]);

  const doImport = useCallback(async () => {
    let file: Awaited<ReturnType<Host["importFile"]>>;
    try {
      file = await host.importFile();
    } catch (e) {
      error(`Not imported: ${failure(e)}`);
      return;
    }
    if (!file) return;
    const { id } = headOf(source, file.text);
    const names = listing?.place.names ?? [];
    let folder: string | undefined;
    if (id && names.length > 1 && !entries.some((e) => e.id === id)) {
      const answer = await ask(
        `Where does ${id} go?`,
        `It is new here. A shared flow can be called by every ${source.displayName} flow, and its id is used nowhere else.`,
        [
          { label: "Cancel", value: "" },
          ...names.map((n, i) => ({ label: `In ${n}`, value: n, first: i === 0 })),
        ],
      );
      if (!answer) return;
      folder = answer;
    }
    const why = await addNew(file.text, "Imported", folder ? { folder } : {});
    if (why) error(why);
  }, [host, addNew, error, ask, source, listing, entries]);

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
      // Another product checkout concerns its own source; the flows checkout, every one.
      await Promise.all([...sessions.current.values()].map((s) => s.saving));
      const concerned = [...sessions.current.values()].filter(
        (s) => what === "flows" || s.source === what,
      );
      const dirty = concerned.filter((s) => s.store.getState().dirty);
      if (dirty.length) {
        const names = dirty.map((s) => `${s.flowId} ${s.version}`).join(", ");
        const answer = await ask(
          "Drop unsaved changes?",
          `${names} ${dirty.length === 1 ? "has" : "have"} unsaved changes. Switching to ${root} drops them.`,
          [
            { label: "Keep them", value: "keep", first: true },
            { label: "Drop them", value: "drop", danger: true },
          ],
        );
        if (answer !== "drop") return;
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
      for (const s of concerned) sessions.current.delete(s.path);
      shippedTexts.current.clear();
      if (what === "flows") shown.current.clear();
      else shown.current.delete(what);
      setOpenPath(null);
      setListing(null);
      setHeadings({});
      setContract(null);
      setChosen(null);
      setSettings(next);
      setListTick((n) => n + 1);
      const name = SOURCES.find((x) => x.id === what)?.displayName ?? "Flows";
      setNote({ kind: "ok", text: `${name} checkout: ${root}` });
    },
    [host, ask, error],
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
      if (e.shiftKey && inVersions) return;
      // Held down, it would flicker.
      if (!e.repeat) togglePanel(e.shiftKey ? "inspector" : "sidebar");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePanel, inVersions]);

  // Keyboard: undo, redo, save, delete the selected step.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!store || locked.current || e.defaultPrevented || e.isComposing) return;
      const mod = isShortcut(e);
      const key = e.key.toLowerCase();
      // A dialog is answered before anything behind it changes.
      if (asking) {
        if (mod && key === "s") e.preventDefault();
        return;
      }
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
  }, [store, save, asking]);

  // Recomputed on every render: an open flow's unsaved state bumps a render.
  const flowItems: FlowListItem[] = (() => {
    const names = listing?.place.names ?? [];
    const list: FlowListItem[] = entries.map((e) => {
      const own = mine().filter((s) => s.flowId === e.id);
      const now = own.find((s) => s.path === openPath) ?? own.find((s) => s.store.getState().isNew);
      const latest = e.versions[e.versions.length - 1];
      return {
        id: e.id,
        title: headings[e.id]?.title ?? "",
        latest: latest?.version ?? "",
        versions: e.versions.length,
        dirty: own.some((s) => s.store.getState().dirty),
        isNew: false,
        // A change to it is not published yet.
        draft: latest?.published === false && !!listing?.published.known,
        group: names.length > 1 ? (e.folder ?? "") : "",
        parts: now ? partsOf(now) : (headings[e.id]?.parts ?? []),
      };
    });
    for (const s of mine()) {
      if (s.store.getState().isNew && !list.some((x) => x.id === s.flowId)) {
        list.push({
          id: s.flowId,
          title: source.parts ? "" : (s.store.getState().graph?.title ?? ""),
          latest: s.version,
          versions: 1,
          dirty: true,
          isNew: true,
          draft: false,
          group: names.length > 1 ? (s.folder ?? names[0] ?? "") : "",
          parts: partsOf(s),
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
  const version = open?.version;
  const state = useMemo(
    () =>
      version !== undefined && listing
        ? versionState(entry, version, listing.published.known)
        : null,
    [entry, version, listing],
  );
  const now = store?.getState() ?? null;
  const raise = useMemo(
    () => (store && now && state ? raiseOf(store, now, source, catalog, state.above) : null),
    [store, now, state, source, catalog],
  );
  // A new version has no file yet, and is the last until it does.
  const versions = entry?.versions.map((v) => v.version) ?? [];
  if (version !== undefined && !versions.includes(version)) versions.push(version);
  const target = open ? saveTarget(open) : null;
  const saveLabel = !target?.moved
    ? "Save"
    : target.id === open?.flowId
      ? `Save as ${target.version}`
      : `Save as ${target.id} ${target.version}`;
  const takenIds = new Set(
    source.parts
      ? open
        ? partsOf(open).map((p) => p.id)
        : []
      : [...entries.map((e) => e.id), ...mine().map((s) => s.flowId)],
  );
  const parts = open ? partsOf(open) : [];
  const part = open ? parts[open.part] : undefined;
  // The playbook shown can go: its copy undone, or cut from the JSON.
  const gone = open && !part && parts.length ? open : null;
  const last = parts.length - 1;
  useEffect(() => {
    if (gone) showPart(gone, last);
  }, [gone, last, showPart]);

  /** Opens another version of the open flow. */
  const showVersion = (v: string) => {
    const f = entry?.versions.find((x) => x.version === v);
    if (f && open) void openVersion(open.flowId, f.version, f.path, open.part);
  };

  return (
    <div className={panels.sidebar ? "app" : "app no-sidebar"} data-host={host.kind}>
      <Sidebar
        inert={!!switching || asking}
        sources={SOURCES}
        active={sourceId}
        settings={settings}
        listing={listing}
        flows={flowItems}
        openId={open?.flowId ?? null}
        openPart={open?.part ?? null}
        words={source.words}
        problems={listing?.problems ?? []}
        onSource={showSource}
        loading={loading}
        onChangeCheckout={(what) => void changeCheckout(what)}
        onOpen={openFlow}
        store={store}
        hidden={!panels.sidebar}
      />
      <div className="main" inert={!!switching || asking}>
        <TopBar
          store={store}
          versions={versions}
          version={open?.version ?? null}
          file={source.parts && open ? { word: source.words.file, id: open.flowId } : undefined}
          published={open && !store?.getState().isNew ? state?.published : undefined}
          duplicates={source.words.part ?? source.words.file}
          onVersion={showVersion}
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
          noInspector={inVersions}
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
                {contract.errors.length === 1 ? "that file" : "those files"}. {source.displayName}{" "}
                may refuse what passes here.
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
        {open && state ? (
          <VersionNotes
            id={open.flowId}
            version={open.version}
            state={store?.getState().isNew ? { ...state, published: false } : state}
            why={listing?.published.why ?? null}
            ahead={entry?.ahead ?? []}
            raise={raise}
            onNewVersion={() => void newVersion()}
            onOpen={showVersion}
            onRaise={() => {
              if (raise) open.store.edit(() => raise.doc);
            }}
          />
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
        <div className={inspecting ? "workspace" : "workspace no-inspector"}>
          <div className="center">
            {store ? (
              <Center
                store={store}
                part={open?.part ?? 0}
                tab={tab}
                setTab={setTab}
                kinds={kinds}
                catalog={catalog}
                versions={
                  open && contract && listing ? (
                    <VersionsView
                      host={host}
                      source={source}
                      contract={contract}
                      listing={listing}
                      open={open}
                      entry={entry}
                      part={part?.id}
                      unsaved={mine().filter((s) => s.store.getState().dirty)}
                      onDialog={setDialog}
                      onOpen={showVersion}
                      onNew={addNew}
                      onNote={(text) => setNote({ kind: "ok", text })}
                    />
                  ) : null
                }
              />
            ) : switching?.to ? (
              <div className="center-empty" role="status" data-testid="switching">
                <p className="muted">Switching to {switching.to}…</p>
              </div>
            ) : (
              <div className="center-empty">
                <div className="empty-card">
                  <h2>{checkout ? `Pick a ${source.words.file}` : "Choose the flows checkout"}</h2>
                  <p className="muted">
                    {checkout
                      ? `Choose a ${source.words.file} on the left to see its graph and JSON. Definitions live in ${listing?.place.folders.join(" and ")}.`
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
            hidden={!inspecting}
          >
            {store ? (
              <Inspector
                store={store}
                catalog={catalog}
                flowIds={source.callsFlows ? entries.map((e) => e.id) : []}
              />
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
          what={source.words.part ?? source.words.file}
          currentId={part?.id ?? open?.flowId ?? ""}
          taken={takenIds}
          hint={
            source.parts
              ? `The copy is a new playbook of ${open?.flowId}, at version 1.0.0 and with no changelog.`
              : "The copy gets a new id and starts again at version 1.0.0, with no changelog."
          }
          folders={
            source.parts
              ? undefined
              : { names: listing?.place.names ?? [], current: entry?.folder ?? null }
          }
          onCancel={() => setDupOpen(false)}
          onDuplicate={async (id, folder) => {
            if (source.parts && open) {
              // Inside the same file, so it is an edit of it.
              if (!store.edit((d, ed) => ed.duplicate(d, id))) {
                return store.getState().error;
              }
              showPart(open, partsOf(open).length - 1);
              setDupOpen(false);
              return null;
            }
            let text: string;
            try {
              text = store.duplicateText(id);
            } catch (e) {
              return failure(e);
            }
            const why = await addNew(text, "Duplicated as", folder ? { folder } : {});
            if (!why) setDupOpen(false);
            return why;
          }}
        />
      ) : null}
      {dialog}
      {question ? <QuestionDialog question={question} /> : null}
    </div>
  );
}

function Center(props: {
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>;
  /** The flow of the file that is shown. */
  part: number;
  tab: Tab;
  setTab: (t: Tab) => void;
  kinds: NodeKind[];
  catalog: ActionCatalog;
  versions: ReactNode;
}) {
  const { store, tab, setTab } = props;
  const state = useEditorState(store);
  /** The view the person panned or zoomed to, until another flow opens or they ask for a fit. */
  const held = useRef<View | null>(null);
  const [fit, setFit] = useState(0);
  const shown = useRef({ store, part: props.part });
  if (shown.current.store !== store || shown.current.part !== props.part) {
    shown.current = { store, part: props.part };
    held.current = null;
  }
  return (
    <ReactFlowProvider>
      <div className="tabbar">
        <div className="tabs" role="tablist" aria-label="View">
          {(["graph", "json", "split", "versions"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              className={tab === t ? "tab active" : "tab"}
              onClick={() => setTab(t)}
              data-testid={`tab-${t}`}
            >
              {t === "json" ? "JSON" : `${t.charAt(0).toUpperCase()}${t.slice(1)}`}
            </button>
          ))}
        </div>
        {state.stale ? (
          <span className="stale-pill" data-testid="stale">
            JSON does not parse · graph shows the last good state
          </span>
        ) : null}
        <span className="spacer" />
        {tab === "graph" || tab === "split" ? (
          <ZoomControls held={held} onFit={() => setFit((n) => n + 1)} />
        ) : null}
        {tab === "versions" ? null : (
          <AddStepMenu
            kinds={props.kinds}
            onAdd={(k) => store.addStep(k)}
            disabled={!store.editor || state.doc === null || state.stale || state.readOnly !== null}
          />
        )}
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
      {tab === "versions" ? (
        props.versions
      ) : (
        <>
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
        </>
      )}
    </ReactFlowProvider>
  );
}
