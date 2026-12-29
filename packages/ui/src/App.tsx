import {
  type ActionCatalog,
  type ContractFile,
  type Issue,
  locate,
  maxSatisfying,
  type NodeKind,
  notJsonWhere,
  type SourceId,
  type Stamped,
  supportedKinds,
} from "@flow-editor/core";
import { ReactFlowProvider } from "@xyflow/react";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type ListPlace, START } from "./actions/ActionList.tsx";
import { ActionsRow } from "./actions/ActionsRow.tsx";
import { ActionsView } from "./actions/ActionsView.tsx";
import { AddStep } from "./actions/AddStep.tsx";
import { addAction } from "./actions/edit.ts";
import { type Heading, publishedPath, type UsedIn } from "./actions/usage.ts";
import {
  type Choice,
  DuplicateDialog,
  type Question,
  QuestionDialog,
} from "./components/Dialogs.tsx";
import {
  CopyStatus,
  copyMessage,
  DetailsDialog,
  GateScreen,
  type GitHubActions,
} from "./components/GitHub.tsx";
import { GraphView, ZoomControls } from "./components/GraphView.tsx";
import { Inspector } from "./components/Inspector.tsx";
import { IssuesPanel, partOf } from "./components/IssuesPanel.tsx";
import { JsonView } from "./components/JsonView.tsx";
import { MessageBar, MessageList, PROBLEMS } from "./components/Messages.tsx";
import { SettingsDialog } from "./components/SettingsDialog.tsx";
import { type FlowListItem, type PartAt, Sidebar } from "./components/Sidebar.tsx";
import { TopBar, type VersionChoice } from "./components/TopBar.tsx";
import { versionMessages } from "./components/VersionNotes.tsx";
import type { EngineChoice } from "./engines.ts";
import { leaveField, useFocusBack, useFocusInView, writeField } from "./focus.ts";
import type { View } from "./geometry.ts";
import type { GitHubStatus, RunnerShown, SignInStarted } from "./github.ts";
import {
  type CheckoutOf,
  compareSemver,
  type FlowEntry,
  type FlowVersionFile,
  type FolderSeen,
  failure,
  type Host,
  HostError,
  type Listing,
  type Mode,
  type Panels,
  type Settings,
  type WriteMode,
} from "./host.ts";
import { isShortcut } from "./keys.ts";
import { addNote, dropNotes, type Message, type Note } from "./messages.ts";
import { useMode } from "./mode.ts";
import type { OpenPoint, ReviewFinding } from "./publish/host.ts";
import { PublishDialog, publishLabel } from "./publish/PublishDialog.tsx";
import { forgets, lines } from "./publish/points.ts";
import { notesOf, placeIn, sentences } from "./publish/review.ts";
import {
  PublishSession,
  useFound,
  useGoesOn,
  useLeft,
  useOpenPoints,
  usePublishJob,
} from "./publish/session.ts";
import { RunMarksContext, SimulatedBadge } from "./run/marks.tsx";
import { RunGoing } from "./run/RunGoing.tsx";
import { RunPanel, runsAs } from "./run/RunPanel.tsx";
import { RunSession } from "./run/session.ts";
import { useRunMarks } from "./run/useRunSession.ts";
import {
  type FilePart,
  headOf,
  parsed,
  SOURCES,
  type SourceContract,
  type SourceDef,
  sourceOf,
} from "./sources.ts";
import { EditorStore, sameText } from "./store.ts";
import { typing, watchTyping } from "./typing.ts";
import { leftToFix } from "./unfinished.ts";
import { useRelease } from "./updates/useRelease.ts";
import { FirstRunNote, UpdateNote } from "./updates/views.tsx";
import { useEditorState, useStoreError } from "./useStore.ts";
import {
  contentOf,
  type OpenText,
  type Reader,
  type ReadVersion,
  readVersions,
} from "./versions/read.ts";
import { type Moved, VersionsView } from "./versions/VersionsView.tsx";
import { listed } from "./versions/words.ts";
import { asNewVersion, raiseOf, versionState } from "./versions.ts";

export type Tab = "graph" | "json" | "split" | "versions";

interface Session {
  source: SourceId;
  /** The flow id and version of the file it was read from, or will be created as. */
  flowId: string;
  version: string;
  path: string;
  /** The same from the checkout's root: the only file a save of this version may replace. */
  file: string;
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
  /** The version being written, until the host has answered. */
  writing?: { id: string; version: string };
  /** When it was last shown, as a count: of two drafts of a flow, the later one opens first. */
  seen: number;
  /** It is the text on origin/main, which the checkout lacks or has another of: it never changes. */
  shipped?: boolean;
  /** The published version it is has another text than the file. */
  differs?: boolean;
  /** Every version of its flow, in the checkout and on origin/main, its own file too. */
  versions?: { of: Listing; files: readonly ReadVersion[] };
}

/** A text that is open and not saved, with the file it is the text of. */
type Draft = OpenText & { path: string };

/** To the list of problems below the work. */
function toProblems() {
  const list = document.getElementById(PROBLEMS);
  list?.scrollIntoView?.({ block: "nearest" });
  list?.focus();
}

/** Each session's own key, so one open flow's save or base-read note never hides or clears another's. */
const sessionKeys = new WeakMap<Session, string>();
let sessionCount = 0;
const sessionId = (s: Session): string => {
  let key = sessionKeys.get(s);
  if (!key) {
    key = `${s.source} ${++sessionCount}`;
    sessionKeys.set(s, key);
  }
  return key;
};
const saveAbout = (s: Session): string => `save ${sessionId(s)}`;
const baseAbout = (s: Session): string => `open ${sessionId(s)}`;
const isSave = (n: Note) => n.about.startsWith("save ");

/** What is kept of a source while another one is shown. */
interface Shown {
  listing: Listing | null;
  contract: SourceContract | null;
  headings: Record<string, Heading>;
  openPath: string | null;
}

/**
 * The place of a file in a layout, `flows/<id>/<version>.json`, whatever its folder is called.
 * None for a pack of tamma-brain's own folder (`pack.json`, `pack-1.1.0.json`), which has no such
 * layout.
 */
function layoutPath(source: SourceId, path: string): string | undefined {
  const [id, name] = path.split(/[\\/]/).slice(-2);
  return source === "lite" && name?.startsWith("pack") ? undefined : `flows/${id}/${name}`;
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
      note: version === current ? "in use today" : version > current ? "not released yet" : "older",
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
      return bundled ? { ...bundled, noFolder: true } : null;
    }
    if (e instanceof HostError && e.kind === "missing") {
      // One was chosen, and cannot be opened now: no file of it either, and that is a problem.
      const bundled = source.contract?.([]);
      return bundled ? { ...bundled, lost: e.message } : null;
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

/** Whether an inspector field currently has uncommitted or focused edits. */
function hasUncommittedInspectorInput(): boolean {
  if (typeof document === "undefined") return false;
  if (document.querySelector(".inspector [data-uncommitted='true']")) return true;
  const active = document.activeElement;
  return active instanceof HTMLElement && !!active.closest(".inspector") && isEditable(active);
}

/** Whether an event is in a field whose text is its own, not the flow's. */
const ownText = (t: EventTarget | null) =>
  isEditable(t) && !!(t as HTMLElement).closest(".run-panel, .sidebar, .action-list");

/** What takes the keys for itself while it is open: a dialog, a menu, or a list to pick from. */
const POPUP = '[role="dialog"], [role="menu"], .pick-panel, [aria-haspopup][aria-expanded="true"]';

const within = (t: EventTarget | null, what: string) => t instanceof Element && !!t.closest(what);

const NO_FLOWS: FlowEntry[] = [];
const BOTH_OPEN: Panels = { sidebar: true, inspector: true };

/** Where saving the session's current text writes: its own file, or a new one. */
function saveTarget(s: Session): { id: string; version: string; moved: boolean } {
  const { id, version } = headOf(sourceOf(s.source), s.store.getState().text);
  const to = { id: id ?? s.flowId, version: version ?? s.version };
  return { ...to, moved: to.id !== s.flowId || to.version !== s.version };
}

/** A version's file, whether a listing or a session has it. */
type VersionFile = Pick<FlowVersionFile, "version" | "path" | "file">;

/** Why a file was not opened: what it was made from changed while the host was asked. */
const CHANGED = "it changed meanwhile";

/** Whether a session is, or is being saved as, a version of a flow. */
const isFor = (s: Session, id: string, version: string): boolean =>
  [s.writing, { id: s.flowId, version: s.version }].some(
    (v) => v?.id === id && v.version === version,
  );

/** The flows of a session's file, as its text has them now. */
const partsOf = (s: Session): FilePart[] =>
  sourceOf(s.source).parts?.(s.store.getState().doc) ?? [];

/** The flow a session shows, as its runner is told of it: its file, and which flow of that. */
function asRun(s: Session): { flowId: string; part?: string } {
  const part = partsOf(s)[s.part]?.id;
  return { flowId: s.flowId, ...(part === undefined ? {} : { part }) };
}

/** Which flow of a file is meant, by its id; none when the file has no such flow. */
function placeOf(parts: readonly FilePart[], part: PartAt): number {
  return parts[part.at]?.id === part.id ? part.at : parts.findIndex((p) => p.id === part.id);
}

/** The same list as before while it holds the same things, so that it can be a dependency. */
function useSame<T>(list: readonly T[]): readonly T[] {
  const ref = useRef(list);
  const same = ref.current.length === list.length && list.every((x, i) => x === ref.current[i]);
  if (!same) ref.current = list;
  return ref.current;
}

/** The unsaved text of a session, under the id and version it has now. */
function draftOf(s: Session): Draft {
  const { doc, stale } = s.store.getState();
  const { id, version } = saveTarget(s);
  const { source, path, folder = null } = s;
  return { source, path, folder, id, version, doc: stale ? null : doc };
}

/** The versions that count for a change to a file: those read, and the other texts of the flow. */
const amongDrafts = (files: readonly ReadVersion[], drafts: readonly Draft[], own: string) => [
  ...files,
  ...drafts
    .filter((d) => d.path !== own)
    .map(({ version, doc }) => ({ version, published: false, doc, unsaved: true })),
];

/** A message from the host as a sentence. */
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

/** The whole window: sources and flows, the flow's graph and JSON, the inspector and issues. */
/**
 * Freezes the page for a restart, at once and not on the next render: the box being typed in is
 * left (and writes what it has, as leaving it does), nothing in the window takes a click, a key
 * or the focus, and no shortcut acts. Gives what lets it all go on again.
 */
function freezePage(): () => void {
  const typed = document.activeElement;
  if (typed instanceof HTMLElement) typed.blur();
  const app = document.querySelector<HTMLElement>(".app");
  const was = app?.inert ?? false;
  if (app) app.inert = true;
  const stop = (e: Event) => {
    e.stopImmediatePropagation();
    e.preventDefault();
  };
  const events = ["keydown", "keyup", "keypress", "paste", "cut", "drop", "beforeinput"];
  for (const type of events) window.addEventListener(type, stop, true);
  return () => {
    if (app) app.inert = was;
    for (const type of events) window.removeEventListener(type, stop, true);
  };
}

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
  const [runs] = useState(() => new RunSession(host.runner));
  /** What the panel beside the graph shows. */
  const [side, setSide] = useState<"inspector" | "run">("inspector");
  const [notes, setNotes] = useState<Note[]>([]);
  /** Why the flows could not be listed, until they are: it cannot be put away. */
  const [listError, setListError] = useState<string | null>(null);
  const [dupOpen, setDupOpen] = useState(false);
  /** What is asked, one after another: two saves may both have to ask. */
  const [questions, setQuestions] = useState<Question[]>([]);
  const question = questions[0] ?? null;
  /** The panels as chosen here; as the settings have them until then. */
  const [chosenPanels, setChosenPanels] = useState<Panels | null>(null);
  const panels = chosenPanels ?? settings?.panels ?? BOTH_OPEN;
  /** The colours as chosen here; as the settings have them until then. */
  const [chosenMode, setChosenMode] = useState<Mode | null>(null);
  /** The settings could not be read. */
  const [unread, setUnread] = useState(false);
  const mode = chosenMode ?? settings?.mode ?? (settings || unread ? "system" : undefined);
  useMode(mode);
  /** The checkout the source's flows are in. */
  const checkout = listing?.place.checkout;
  /** Whether any checkout is chosen that may hold the source's flows. */
  const chosenAny = !!(settings?.flows || settings?.checkouts[sourceId]);
  /**
   * A developer's own folders are in use: one is chosen. Only then does the window say anything of
   * folders; the flows otherwise come from GitHub, in the editor's own copy.
   */
  const ownFolders = !!(settings?.flows || Object.values(settings?.checkouts ?? {}).some(Boolean));
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  /**
   * While the checkout is being changed: nothing can be edited, opened or saved from before the
   * unsaved changes are counted, and no flow is shown once the host is asked to switch (`to`).
   */
  const [switching, setSwitching] = useState<{ to?: string } | null>(null);
  const locked = useRef(false);
  const open = openPath && !switching?.to ? (sessions.current.get(openPath) ?? null) : null;
  const store = open?.store ?? null;
  /** The source's actions are shown in place of the flow. */
  const [browsing, setBrowsing] = useState(false);
  /** What was looked for among the actions of each source. */
  const [places, setPlaces] = useState<Partial<Record<SourceId, ListPlace>>>({});
  const inVersions = tab === "versions" && store !== null && !browsing;
  /** Nothing of the open flow can be seen, so no key may change it. */
  const unseen = inVersions || browsing;
  const inspecting = panels.inspector && !(tab === "versions" && store !== null);
  const running = panels.inspector && side === "run";
  const product = settings?.checkouts[sourceId];
  const marks = useRunMarks(
    runs,
    open
      ? {
          source: sourceId,
          checkout: open.checkout,
          product,
          flowId: runsAs(sourceId, asRun(open)),
          text: open.store.getState().text,
        }
      : null,
    running,
  );
  // Whether there is a runner depends on the checkout, and it may have been built meanwhile.
  useEffect(() => {
    if (running) void runs.look(sourceId, product);
  }, [running, runs, sourceId, product]);
  /** Bumped when the checkout changes: answers asked for before then are dropped. */
  const epoch = useRef(0);
  /** Bumped by each open: an open overtaken by a later one is dropped. */
  const openSeq = useRef(0);
  /** Bumped by each reading of the checkout: one overtaken by a later one is dropped. */
  const refreshSeq = useRef(0);

  const knownFlows = useMemo(
    () =>
      source.callsFlows
        ? new Map(
            entries
              .filter((e) => e.versions.length)
              .map((e) => [e.id, e.versions.map((v) => v.version)]),
          )
        : undefined,
    [entries, source],
  );
  // What a store made now is checked against: read when it is made, not when it was asked for.
  const context = useRef({ sourceId, engine, knownFlows, checkout, contract, listing });
  context.current = { sourceId, engine, knownFlows, checkout, contract, listing };
  /** The open flows of the source shown. */
  const mine = () => [...sessions.current.values()].filter((s) => s.source === sourceId);

  /** Says what came of something done; it takes the place of what was said of the same work. */
  const say = useCallback(
    (about: string, level: Note["level"], text: string) =>
      setNotes((all) => addNote(all, { about, level, text })),
    [],
  );
  const error = useCallback((text: string, about = "work") => say(about, "error", text), [say]);

  const [publisher] = useState(() => new PublishSession(host.publisher));
  const publishJob = usePublishJob(publisher);
  const left = useLeft(publisher);
  const goesOn = useGoesOn(publisher);
  const openPoints = useOpenPoints(publisher);
  const found = useFound(publisher);
  const [publishing, setPublishing] = useState(false);
  /** A dialog of the Versions view. */
  const [dialog, setDialog] = useState<ReactNode>(null);
  /** The settings are open: folders, engine, colours and about. */
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** Details of the app's own copy from GitHub and fetched rules/runners. */
  const [detailsOpen, setDetailsOpen] = useState(false);
  /** The sign-in and the app's own copy from GitHub; null until loaded or absent. */
  const [github, setGitHub] = useState<GitHubStatus | null>(null);
  const [deviceCode, setDeviceCode] = useState<SignInStarted | null>(null);
  const [signInError, setSignInError] = useState<string | null>(null);
  const [ghBusy, setGhBusy] = useState<GitHubActions["busy"]>({
    signIn: false,
    check: false,
    update: false,
    signOut: false,
    runner: null,
  });
  const ghGen = useRef(0);
  /** Monotonic sequence for status-producing GitHub operations so stale checks never overwrite newer results. */
  const ghStatusSeq = useRef(0);
  const ghDisposed = useRef(false);
  const checkGen = useRef<number | null>(null);
  const updatingRef = useRef(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyPollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoChecked = useRef(false);
  const ownFoldersRef = useRef(ownFolders);
  ownFoldersRef.current = ownFolders;
  const openPathRef = useRef(openPath);
  openPathRef.current = openPath;
  /** The problems list of the open flow: whether the head of it, with the messages, is in view. */
  const [problemsSeen, setProblemsSeen] = useState<"seen" | "away" | undefined>(undefined);
  /** The settings open at the developer's own folders. */
  const [atFolders, setAtFolders] = useState(false);
  const openSettings = useCallback((folders = false) => {
    setAtFolders(folders);
    setSettingsOpen(true);
  }, []);
  /**
   * The saves still writing, by flow (`id version`), and who to tell when that changes. A save
   * counts from when it is asked for until its write lands.
   */
  const [writing] = useState(() => ({
    saves: new Map<string, number>(),
    listeners: new Set<() => void>(),
  }));
  /** Tells of changes to what a restart would lose that do not render the window. */
  const watchWork = useCallback(
    (listener: () => void) => {
      const runsChange = runs.subscribe(listener);
      const typingChanges = watchTyping(listener);
      const publishChanges = publisher.subscribe(listener);
      writing.listeners.add(listener);
      return () => {
        runsChange();
        typingChanges();
        publishChanges();
        writing.listeners.delete(listener);
      };
    },
    [runs, publisher, writing],
  );
  /** Asks before a restart; made further below. */
  const leavesRef = useRef<(points: OpenPoint[] | null) => Promise<boolean>>(async () => false);
  // What a restart into a new version would lose, in every open flow, read when it is asked for.
  const release = useRelease(
    host.release,
    () => {
      const run = runs.getState();
      return {
        unsaved: [...sessions.current.values()]
          .filter((s) => s.store.getState().dirty)
          .map((s) => `${s.flowId} ${s.version}`),
        running:
          run.going !== null || run.starting
            ? (run.runs.find((r) => r.id === run.going)?.flowId ?? "a flow")
            : null,
        typing: typing(),
        standIns: runs.unsavedStandIns(),
        saving: [...writing.saves.keys()],
        publishing: publisher.preparing(),
      };
    },
    watchWork,
    freezePage,
    {
      open: () => host.publisher.openPoints(),
      leave: (points) => leavesRef.current(points),
    },
  );
  const asking =
    question !== null ||
    dupOpen ||
    dialog !== null ||
    settingsOpen ||
    detailsOpen ||
    publishing ||
    release.warning !== null;
  useFocusBack(asking, "main");
  useFocusBack(browsing, "main");
  /** The problems list is to be gone to, when the actions are left for it. */
  const goToProblems = useRef(false);
  // After the focus has come back from the actions.
  useEffect(() => {
    if (!goToProblems.current || browsing) return;
    goToProblems.current = false;
    toProblems();
  });
  useFocusInView();
  const askSeq = useRef(0);
  const ask = useCallback(
    (title: string, body: string, choices: Choice[], list?: string[]) =>
      new Promise<string | null>((resolve) => {
        const id = ++askSeq.current;
        const answer = (value: string | null) => {
          setQuestions((qs) => qs.filter((q) => q.id !== id));
          resolve(value);
        };
        setQuestions((qs) => [
          ...qs,
          { id, title, body, choices, answer, ...(list ? { list } : {}) },
        ]);
      }),
    [],
  );
  // Says what a restart forgets; whether the person restarts all the same.
  leavesRef.current = async (points) => {
    const choices = [
      { label: "Close anyway", value: "close", danger: true },
      { label: "Go back", value: "stay", first: true },
    ];
    const list = points ? lines(points) : undefined;
    return (await ask("Close the editor to update?", forgets(points), choices, list)) === "close";
  };

  /** A published version's text: read once for each commit, for it never changes. */
  const publishedTexts = useRef(new Map<string, string>());
  const publishedText = useCallback(
    async (source: SourceId, id: string, version: string, revision: string | null) => {
      if (revision === null) throw new Error("nobody can say what is published");
      const key = [source, id, version, revision].join(" ");
      const known = publishedTexts.current.get(key);
      if (known !== undefined) return known;
      const at = epoch.current;
      const text = await host.readPublished(source, id, version, revision);
      if (at === epoch.current) publishedTexts.current.set(key, text);
      return text;
    },
    [host],
  );

  const reader = useMemo((): Reader => ({ host, published: publishedText }), [host, publishedText]);

  /** What a flow of the source shown takes, in the version that a range gets. */
  const readParams = useCallback(
    async (id: string, range: string) => {
      const files = entries.find((e) => e.id === id)?.versions ?? [];
      const version = maxSatisfying(
        files.map((v) => v.version),
        range,
      );
      const file = files.find((v) => v.version === version);
      if (!file) return null;
      const text = await host.readFlow(sourceId, id, file.version, file.file);
      const doc = parsed(text);
      if (!doc || typeof doc !== "object") return null;
      const { params } = doc as { params?: Record<string, unknown> };
      return params ?? {};
    },
    [host, sourceId, entries],
  );

  /** What is kept of each source while another is shown. */
  const shown = useRef(new Map<SourceId, Shown>());
  /** The flows and the contract of a source; another one may be shown by now. */
  const knownOf = useCallback((source: SourceId) => {
    const c = context.current;
    const { listing, contract } = (c.sourceId === source ? c : shown.current.get(source)) ?? {};
    return listing && contract ? { listing, contract } : null;
  }, []);

  /**
   * What a new version of flow `id` of the session's source has to fit in with: every version
   * there is, and the other texts of it that are open.
   */
  const amongFor = useCallback(
    async (s: Session, id: string) => {
      const known = knownOf(s.source);
      const adapter = known?.contract.adapter(s.part);
      if (!known || !adapter?.versions) {
        throw new Error("the rules in the folder have not been read yet");
      }
      const { contract } = known;
      // Read now: the list shown may be from before another save, or before a file came in.
      const { flows, published } = await host.listFlows(s.source);
      const entry = flows.find((e) => e.id === id);
      const files = entry ? await readVersions(reader, adapter, entry, published) : [];
      const textOf = (v: FlowVersionFile) =>
        v.published ? null : (files.find((f) => f.path === v.path)?.text ?? null);
      const seen: FolderSeen = {
        revision: published.revision,
        files: (entry?.versions ?? []).map((v) => ({ file: v.file, text: textOf(v) })),
      };
      const drafts = [...sessions.current.values()]
        .filter((x) => x.source === s.source && x.store.getState().dirty)
        .map(draftOf)
        .filter((d) => d.id === id);
      return {
        versions: adapter.versions,
        files: amongDrafts(files, drafts, s.path),
        catalog: contract.catalog,
        seen,
      };
    },
    [knownOf, reader, host],
  );

  /** Tells a session what its version is measured from, and whether it can change at all. */
  const place = useCallback(
    async (s: Session) => {
      const { listing, contract } = context.current;
      if (!listing || !contract || context.current.sourceId !== s.source) return;
      const at = epoch.current;
      const id = s.flowId;
      const entry = listing.flows.find((e) => e.id === id);
      const state = versionState(entry, s.version, listing.published.known);
      const isNew = s.store.getState().isNew;
      s.store.setReadOnly(
        s.shipped || (state.published && !isNew)
          ? `${id} ${s.version} is published and never changes: make a new version`
          : null,
      );
      const files = entry
        ? await readVersions(reader, contract.adapter(s.part), entry, listing.published)
        : [];
      if (at !== epoch.current || context.current.listing !== listing || s.flowId !== id) return;
      s.versions = { of: listing, files };
      const base = files.find((f) => f.version === state.base);
      const about = baseAbout(s);
      // What it was measured from before is better than nothing.
      if (base && base.text === null)
        error(`Could not read ${id} ${base.version}: ${base.why}`, about);
      else {
        setNotes((all) => {
          const next = dropNotes(all, [about]);
          return next.length === all.length ? all : next;
        });
        const docs = (published: boolean) =>
          files.flatMap((f) => (f.published === published && f.doc !== null ? [f.doc] : []));
        s.store.setShipped(
          base?.text ?? undefined,
          docs(true),
          docs(false),
          listing.published.known ? "published" : "previous",
        );
      }
      const own = files.find((f) => f.version === s.version);
      const { text = null } = (state.published && !isNew && own) || {};
      s.differs = text !== null && !s.store.hasSaved(text);
      bump((n) => n + 1);
    },
    [reader, error],
  );

  const stopGitHubPolling = useCallback(() => {
    if (pollTimer.current !== null) {
      clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
  }, []);

  const stopCopyPolling = useCallback(() => {
    if (copyPollTimer.current !== null) {
      clearTimeout(copyPollTimer.current);
      copyPollTimer.current = null;
    }
  }, []);

  const applyGitHubStatus = useCallback((seq: number, st: GitHubStatus): boolean => {
    if (ghDisposed.current || seq < ghStatusSeq.current) return false;
    setGitHub(st);
    return true;
  }, []);

  /** Refreshes listings and drops clean cached sessions while preserving dirty or actively edited ones. */
  const invalidateCopySessions = useCallback(() => {
    if (ghDisposed.current || ownFoldersRef.current) return;
    const keepOpen = hasUncommittedInspectorInput() ? openPathRef.current : null;
    epoch.current++;
    publishedTexts.current.clear();
    shown.current.clear();
    for (const [path, s] of [...sessions.current.entries()]) {
      if (!s.store.getState().dirty && path !== keepOpen) {
        sessions.current.delete(path);
      }
    }
    setOpenPath((cur) => (cur && sessions.current.has(cur) ? cur : null));
    setListTick((n) => n + 1);
  }, []);

  const cancelGitHubWork = useCallback(
    (opts: { cancelHostSignIn?: boolean } = {}) => {
      ghGen.current++;
      ghStatusSeq.current++;
      checkGen.current = null;
      stopGitHubPolling();
      stopCopyPolling();
      setDeviceCode(null);
      setSignInError(null);
      setGhBusy((b) => ({ ...b, signIn: false, check: false, signOut: false }));
      if (opts.cancelHostSignIn) {
        void host.github?.cancelSignIn?.().catch(() => {});
      }
    },
    [host.github, stopGitHubPolling, stopCopyPolling],
  );

  const runGitHubCheck = useCallback(
    async (gen: number, opts: { silent?: boolean } = {}) => {
      const gh = host.github;
      if (!gh || checkGen.current === gen || updatingRef.current) return;
      checkGen.current = gen;
      const seq = ++ghStatusSeq.current;
      setGhBusy((b) => ({ ...b, check: true }));
      const live = () => !ghDisposed.current && ghGen.current === gen && seq >= ghStatusSeq.current;
      try {
        await gh.check();
        if (!live()) return;
        let st = await gh.status();
        if (!live()) return;
        if (st.account && st.copy.state === "ready" && st.reach === "online") {
          try {
            const fetched = await gh.checkTools();
            if (!live()) return;
            st = { ...st, fetched };
          } catch {
            // Tool failures are already represented in `gh.tools()` / `st.fetched`.
            const fetched = await gh.tools().catch(() => st.fetched);
            if (!live()) return;
            st = { ...st, fetched };
          }
        }
        if (applyGitHubStatus(seq, st) && st.copy.state === "ready" && !ownFoldersRef.current) {
          setListTick((n) => n + 1);
        }
      } catch (e) {
        if (!live()) return;
        const st = await gh.status().catch(() => null);
        if (!live()) return;
        if (st) applyGitHubStatus(seq, st);
        if (!opts.silent && st?.copy.state === "ready" && st.reach === "online") {
          error(`Could not check for changes: ${failure(e)}`, "github");
        }
      } finally {
        if (checkGen.current === gen) {
          checkGen.current = null;
          if (!ghDisposed.current) setGhBusy((b) => ({ ...b, check: false }));
        }
      }
    },
    [host.github, error, applyGitHubStatus],
  );

  // Load initial GitHub status and subscribe to host updates when supported.
  useEffect(() => {
    ghDisposed.current = false;
    autoChecked.current = false;
    const gh = host.github;
    if (!gh) {
      setGitHub(null);
      return;
    }
    const gen = ++ghGen.current;
    const seq = ++ghStatusSeq.current;
    void gh.status().then(
      (st) => {
        if (ghDisposed.current || ghGen.current !== gen) return;
        if (!applyGitHubStatus(seq, st)) return;
        if (
          gh.autoCheck &&
          !autoChecked.current &&
          !ownFoldersRef.current &&
          st.account &&
          st.reach !== "no-access"
        ) {
          autoChecked.current = true;
          void runGitHubCheck(gen, { silent: true });
        }
      },
      (e) => {
        if (!ghDisposed.current && ghGen.current === gen) {
          error(`Could not ask about GitHub: ${failure(e)}`, "github");
        }
      },
    );
    const unwatch = gh.watch?.((st) => {
      if (!ghDisposed.current) {
        ghStatusSeq.current++;
        setGitHub(st);
      }
    });
    return () => {
      ghDisposed.current = true;
      ghGen.current++;
      ghStatusSeq.current++;
      checkGen.current = null;
      stopGitHubPolling();
      stopCopyPolling();
      unwatch?.();
    };
  }, [host.github, error, runGitHubCheck, stopGitHubPolling, stopCopyPolling, applyGitHubStatus]);

  // If the host has no push subscription (e.g., Tauri) and a legitimate signed-in clone is in
  // progress, poll status until copying completes so the UI can never get stuck on Copying.
  useEffect(() => {
    stopCopyPolling();
    const gh = host.github;
    if (!gh || gh.watch || ownFolders || !github?.account || github.copy.state !== "copying") {
      return;
    }
    const gen = ghGen.current;
    const pollEvery = gh.pollMs ?? 1500;
    const poll = async () => {
      if (ghDisposed.current || ghGen.current !== gen || ownFoldersRef.current) return;
      const seq = ++ghStatusSeq.current;
      try {
        const st = await gh.status();
        if (ghDisposed.current || ghGen.current !== gen) return;
        applyGitHubStatus(seq, st);
        if (!st.account || st.copy.state !== "copying") {
          if (st.copy.state === "ready" && !ownFoldersRef.current) {
            setListTick((n) => n + 1);
          }
          return;
        }
      } catch {
        // Keep polling while copying is in progress.
      }
      if (!ghDisposed.current && ghGen.current === gen) {
        copyPollTimer.current = setTimeout(() => void poll(), pollEvery);
      }
    };
    copyPollTimer.current = setTimeout(() => void poll(), pollEvery);
    return stopCopyPolling;
  }, [
    host.github,
    ownFolders,
    github?.account,
    github?.copy.state,
    stopCopyPolling,
    applyGitHubStatus,
  ]);

  const githubActions: GitHubActions = useMemo(() => {
    const gh = host.github;
    const refreshStatus = async () => {
      if (!gh) return;
      const gen = ghGen.current;
      const seq = ++ghStatusSeq.current;
      try {
        const st = await gh.status({ refresh: true });
        if (!ghDisposed.current && ghGen.current === gen) {
          applyGitHubStatus(seq, st);
          setSignInError(null);
        }
      } catch (e) {
        if (!ghDisposed.current && ghGen.current === gen) {
          setSignInError(failure(e));
        }
      }
    };
    const openVerification = async (url: string) => {
      if (!url.startsWith("https://github.com/login/device")) return;
      try {
        if (gh?.openVerification) {
          await gh.openVerification(url);
        } else {
          window.open(url, "_blank", "noopener,noreferrer");
        }
      } catch (e) {
        setSignInError(failure(e));
      }
    };
    const signInWithGh = async (login: string) => {
      if (!gh) return;
      stopGitHubPolling();
      setDeviceCode(null);
      setSignInError(null);
      const gen = ++ghGen.current;
      const seq = ++ghStatusSeq.current;
      checkGen.current = null;
      setGhBusy((b) => ({ ...b, signIn: true, check: false }));
      try {
        await gh.signInWithGh(login);
        if (ghDisposed.current || ghGen.current !== gen) return;
        const st = await gh.status();
        if (ghDisposed.current || ghGen.current !== gen) return;
        applyGitHubStatus(seq, st);
        if (st.account && !ownFoldersRef.current) {
          if (st.copy.state !== "ready") {
            void runGitHubCheck(gen, { silent: true });
          } else if (gh.autoCheck) {
            void runGitHubCheck(gen, { silent: true });
          }
        }
      } catch (e) {
        if (ghDisposed.current || ghGen.current !== gen) return;
        setSignInError(failure(e));
        const st = await gh.status().catch(() => null);
        if (!ghDisposed.current && ghGen.current === gen && st) applyGitHubStatus(seq, st);
      } finally {
        if (!ghDisposed.current && ghGen.current === gen) {
          setGhBusy((b) => ({ ...b, signIn: false }));
        }
      }
    };
    const startSignIn = async () => {
      if (!gh) return;
      stopGitHubPolling();
      setSignInError(null);
      const gen = ++ghGen.current;
      ghStatusSeq.current++;
      checkGen.current = null;
      setGhBusy((b) => ({ ...b, signIn: true, check: false }));
      try {
        const started = await gh.startSignIn();
        if (ghDisposed.current || ghGen.current !== gen) return;
        setDeviceCode(started);
        setGhBusy((b) => ({ ...b, signIn: false }));
        const pollEvery = gh.pollMs ?? 1500;
        const poll = async () => {
          if (ghDisposed.current || ghGen.current !== gen) return;
          const seq = ++ghStatusSeq.current;
          try {
            const st = await gh.status();
            if (ghDisposed.current || ghGen.current !== gen) return;
            applyGitHubStatus(seq, st);
            const si = st.signIn;
            if (si && si.attempt === started.attempt) {
              if (si.state === "done") {
                stopGitHubPolling();
                setDeviceCode(null);
                if (st.account && !ownFoldersRef.current) {
                  void runGitHubCheck(gen, { silent: true });
                }
                return;
              }
              if (si.state === "failed") {
                stopGitHubPolling();
                setDeviceCode(null);
                setSignInError(si.why);
                return;
              }
            } else if (st.account) {
              stopGitHubPolling();
              setDeviceCode(null);
              if (!ownFoldersRef.current) void runGitHubCheck(gen, { silent: true });
              return;
            } else if (!si || si.attempt !== started.attempt) {
              stopGitHubPolling();
              setDeviceCode(null);
              return;
            }
          } catch {
            // Keep polling while online/transient status read fails.
          }
          if (!ghDisposed.current && ghGen.current === gen) {
            pollTimer.current = setTimeout(() => void poll(), pollEvery);
          }
        };
        pollTimer.current = setTimeout(() => void poll(), pollEvery);
      } catch (e) {
        if (ghDisposed.current || ghGen.current !== gen) return;
        setSignInError(failure(e));
        setGhBusy((b) => ({ ...b, signIn: false }));
      }
    };
    const signOut = async () => {
      if (!gh) return;
      cancelGitHubWork();
      const gen = ghGen.current;
      const seq = ++ghStatusSeq.current;
      setGhBusy((b) => ({ ...b, signOut: true }));
      try {
        await gh.signOut();
        if (ghDisposed.current || ghGen.current !== gen) return;
        const st = await gh.status();
        if (ghDisposed.current || ghGen.current !== gen) return;
        applyGitHubStatus(seq, st);
      } catch (e) {
        if (!ghDisposed.current && ghGen.current === gen) {
          error(`Could not sign out: ${failure(e)}`, "github");
        }
      } finally {
        if (!ghDisposed.current && ghGen.current === gen) {
          setGhBusy((b) => ({ ...b, signOut: false }));
        }
      }
    };
    const check = async () => {
      if (!gh) return;
      await runGitHubCheck(ghGen.current);
    };
    const update = async () => {
      if (!gh || updatingRef.current) return;
      const gen = ghGen.current;
      // Supersede any in-flight background check so its stale status can never overwrite Update.
      const seq = ++ghStatusSeq.current;
      checkGen.current = null;
      updatingRef.current = true;
      setGhBusy((b) => ({ ...b, update: true, check: false }));
      try {
        await gh.update();
        // Disk was mutated by update(): immediately refresh listings and drop clean non-editing
        // sessions BEFORE awaiting checkTools(), so signing out mid-checkTools never leaves stale
        // flows on screen.
        invalidateCopySessions();
        if (ghDisposed.current || ghGen.current !== gen) return;
        const st = await gh.status();
        if (ghDisposed.current || ghGen.current !== gen) return;
        applyGitHubStatus(seq, st);
        if (st.account && st.reach === "online") {
          const fetched = await gh.checkTools().catch(() => st.fetched);
          if (ghDisposed.current || ghGen.current !== gen) return;
          applyGitHubStatus(seq, { ...st, fetched });
          if (!ownFoldersRef.current) setListTick((n) => n + 1);
        }
      } catch (e) {
        if (!ghDisposed.current && ghGen.current === gen) {
          error(failure(e), "github");
        }
      } finally {
        updatingRef.current = false;
        if (!ghDisposed.current) setGhBusy((b) => ({ ...b, update: false }));
      }
    };
    const getRunner = gh?.getRunner
      ? async (src: SourceId, shownRunner: RunnerShown) => {
          const gen = ghGen.current;
          setGhBusy((b) => ({ ...b, runner: src }));
          try {
            const fetched = await gh.getRunner!(src, shownRunner);
            if (!ghDisposed.current && ghGen.current === gen) {
              setGitHub((cur) => (cur ? { ...cur, fetched } : cur));
            }
          } catch (e) {
            if (!ghDisposed.current && ghGen.current === gen) {
              error(failure(e), "github");
              const fetched = await gh.tools().catch(() => null);
              if (!ghDisposed.current && ghGen.current === gen && fetched) {
                setGitHub((cur) => (cur ? { ...cur, fetched } : cur));
              }
            }
          } finally {
            if (!ghDisposed.current) setGhBusy((b) => ({ ...b, runner: null }));
          }
        }
      : undefined;
    return {
      signInWithGh,
      startSignIn,
      openVerification,
      signOut,
      check,
      refreshStatus,
      update,
      ...(getRunner ? { getRunner } : {}),
      deviceCode,
      signInError,
      busy: ghBusy,
    };
  }, [
    host.github,
    deviceCode,
    signInError,
    ghBusy,
    stopGitHubPolling,
    cancelGitHubWork,
    runGitHubCheck,
    applyGitHubStatus,
    invalidateCopySessions,
    error,
  ]);

  const askSignInFromSidebar = useCallback(() => {
    if (!github) return;
    if (github.ghLogin && !github.appSignIn) {
      const login = github.ghLogin;
      void ask(
        "Sign in to GitHub",
        `You are signed in to GitHub on this computer as ${login}. Use that?`,
        [
          { label: "Not now", value: "no" },
          { label: `Yes, use ${login}`, value: "yes", first: true },
        ],
      ).then((answer) => {
        if (answer === "yes") void githubActions.signInWithGh(login);
      });
      return;
    }
    openSettings(false);
  }, [github, ask, githubActions, openSettings]);

  const canReadFlows =
    chosenAny || (!!host.github && !ownFolders && github?.copy.state === "ready");

  const refresh = useCallback(async () => {
    const at = epoch.current;
    const seq = ++refreshSeq.current;
    const live = () => at === epoch.current && seq === refreshSeq.current;
    if (!canReadFlows) {
      setListing(null);
      setListError(null);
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
      setListError(null);
      const t: Record<string, Heading> = {};
      await Promise.all(
        list.flows.map(async (e) => {
          const latest = e.versions[e.versions.length - 1];
          if (!latest) return;
          const { version } = latest;
          try {
            const doc = parsed(await host.readFlow(sourceId, e.id, version));
            const { title = "" } = source.head(doc);
            t[e.id] = { title, parts: source.parts?.(doc) ?? [], version, doc };
          } catch {
            t[e.id] = { title: "", parts: [], version, doc: undefined };
          }
        }),
      );
      if (live()) setHeadings(t);
    } catch (e) {
      await adopt();
      if (live()) setListError(`Could not list flows: ${failure(e)}`);
    } finally {
      if (live()) setLoading(false);
    }
  }, [host, source, sourceId, canReadFlows]);

  useEffect(() => {
    host.loadSettings().then(setSettings, (e) => {
      setUnread(true);
      error(`Could not load settings: ${failure(e)}`, "settings");
    });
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

  const seenSeq = useRef(0);
  const showSource = (id: SourceId) => {
    if (id === sourceId || locked.current) return;
    leaveField();
    // A run of the source left that is still being set up stops here, whatever panel shows.
    runs.leave(sourceId);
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
    // What was said of the source left behind no longer holds; of saving and settings, it does.
    setNotes((all) => dropNotes(all, (n) => !isSave(n) && n.about !== "settings"));
    // Its own listing is read next, and says whether that fails.
    setListError(null);
  };

  /** Opens a session: of the drafts of its flow, it is now the one seen last. */
  const show = useCallback((s: Session) => {
    leaveField();
    s.seen = ++seenSeq.current;
    setBrowsing(false);
    setOpenPath(s.path);
  }, []);

  /** Shows another flow of the open file. */
  const showPart = useCallback((s: Session, part: number) => {
    const { contract } = context.current;
    if (part < 0 || part === s.part || !contract) return;
    leaveField();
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
      file: layoutPath(c.sourceId, path),
    });
  }, []);

  /** Why no new file is made of a text here, whichever way it comes. */
  const refusalOf = useCallback((text: string, part = 0) => {
    const adapter = context.current.contract?.adapter(part);
    if (!adapter?.versions?.refuses) return undefined;
    const { doc, issues } = adapter.parse(text);
    // What the source cannot read at all, it refuses for that.
    if (doc === null) return issues.find((i) => i.severity === "error")?.message;
    return adapter.versions.refuses(doc);
  }, []);

  /**
   * Opens a version in the checkout, at the flow of it that `part` names. With `shipped`, the text
   * of it on origin/main, it opens just that: the checkout's file when it has the same text, and
   * otherwise the published text itself. Answers with what is shown, or null.
   */
  const openVersion = useCallback(
    async (
      flowId: string,
      file: VersionFile,
      part?: PartAt,
      shipped?: string,
    ): Promise<Session | null> => {
      const from = context.current.checkout;
      if (locked.current || !from) return null;
      const { version } = file;
      const own = publishedPath(flowId, version);
      let { path } = file;
      const seq = ++openSeq.current;
      const at = epoch.current;
      const def = sourceOf(sourceId);
      /** The place of the flow asked for; the first one, saying so, when the version has none such. */
      const placed = (parts: readonly FilePart[]) => {
        const found = part ? placeOf(parts, part) : 0;
        if (found >= 0) return found;
        const text = `${flowId} ${version} has no ${def.words.part ?? "flow"} ${part?.id}`;
        say("open", "warn", text);
        return 0;
      };
      if (shipped !== undefined && sessions.current.get(path)?.store.hasSaved(shipped) === false) {
        path = own;
      }
      const there = sessions.current.get(path);
      if (there) {
        if (part) showPart(there, placed(partsOf(there)));
        show(there);
        return there;
      }
      let text = shipped ?? "";
      try {
        if (path !== own) text = await host.readFlow(sourceId, flowId, version, file.file);
      } catch (e) {
        if (seq !== openSeq.current || at !== epoch.current) return null;
        if (shipped !== undefined) path = own;
        else {
          if (e instanceof HostError && (e.kind === "missing" || e.kind === "checkout-changed")) {
            error(`${flowId} ${version} is no longer in the folder`, "open");
            setListTick((n) => n + 1);
          } else {
            error(`Could not read ${flowId} ${version}: ${failure(e)}`, "open");
          }
          return null;
        }
      }
      if (seq !== openSeq.current || at !== epoch.current) return null;
      if (shipped !== undefined && !sameText(text, shipped)) {
        path = own;
        text = shipped;
      }
      let s = sessions.current.get(path);
      if (!s) {
        const index = placed(def.parts?.(parsed(text)) ?? []);
        const st = newStore(path, index);
        if (!st) return null;
        st.open({ path, text });
        s = {
          source: sourceId,
          flowId,
          version,
          path,
          file: file.file,
          part: index,
          checkout: from,
          store: st,
          saving: Promise.resolve(),
          seen: 0,
          ...(path === own ? { shipped: true } : {}),
        };
        sessions.current.set(path, s);
        const shownPart = index ? partsOf(s)[index] : undefined;
        if (shownPart) st.revealPointer(shownPart.pointer);
        void place(s);
      }
      show(s);
      return s;
    },
    [host, sourceId, newStore, show, showPart, place, error, say],
  );

  /** The session a flow of the list stands for: the one shown, or else its unsaved one seen last. */
  const sessionOf = (flowId: string): Session | undefined => {
    const own = mine().filter((s) => s.flowId === flowId);
    return (
      own.find((s) => s.path === openPath) ??
      own.filter((s) => s.store.getState().dirty).sort((a, b) => b.seen - a.seen)[0]
    );
  };

  const openFlow = (flowId: string, part?: PartAt) => {
    const s = sessionOf(flowId);
    if (s) {
      openSeq.current++;
      if (part) showPart(s, placeOf(partsOf(s), part));
      show(s);
      return;
    }
    const latest = entries.find((x) => x.id === flowId)?.versions.at(-1);
    if (latest) void openVersion(flowId, latest, part);
  };

  const openUse = (use: UsedIn) => {
    const { flowId, version, path, part, step, text } = use;
    const files = entries.find((e) => e.id === flowId)?.versions;
    const file =
      sessions.current.get(path) ??
      files?.find((v) => (text === undefined ? v.path === path : v.version === version)) ??
      (text === undefined ? undefined : { version, path, file: "" });
    if (!file) return;
    if (tab === "versions") setTab("graph");
    void openVersion(flowId, file, part, text).then((s) => s?.store.select(step));
  };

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

  /**
   * How a session's document becomes the next version of its flow, above every version there is or
   * that is open. The host is asked first: the document is taken when the answer is used, with
   * whatever was typed meanwhile.
   */
  const nextVersionOf = useCallback(
    async (s: Session): Promise<(doc: unknown) => Stamped<unknown>> => {
      const { versions, files, catalog } = await amongFor(s, s.flowId);
      return (doc) => {
        const taken = [...sessions.current.values()]
          .filter((x) => x.source === s.source)
          .flatMap((x) => [{ id: x.flowId, version: x.version }, saveTarget(x), x.writing])
          // What its own text says is no version of its own yet.
          .flatMap((v) => (v?.id === s.flowId ? [v.version] : []));
        return asNewVersion(versions, doc, { files, catalog, taken });
      };
    },
    [amongFor],
  );

  /**
   * Whether the version a session is to be saved as is enough for what changed. When it is not,
   * the person is asked, and the right one is given. A place in the history that a file says is
   * the one it has among the files there are now. Answers with what could not be compared, and
   * with the folder it was compared with.
   */
  const checkVersion = useCallback(
    async (
      s: Session,
      to: { id: string; version: string },
    ): Promise<"refused" | "raised" | "settled" | { unread: string[]; seen?: FolderSeen }> => {
      const at = epoch.current;
      const { doc } = s.store.getState();
      let raised: Stamped<unknown> | null;
      let unread: string[];
      let settle: ((now: unknown) => unknown) | null = null;
      let seen: FolderSeen;
      let among: Awaited<ReturnType<typeof amongFor>>;
      try {
        among = await amongFor(s, to.id);
      } catch (e) {
        return { unread: [failure(e)] };
      }
      // What was read says no version is right for this: that is no reason to save it anyway.
      try {
        seen = among.seen;
        // A version that is there already is refused when it is written, for that reason.
        const there = among.files.some(
          (f) =>
            !("unsaved" in f && f.unsaved) &&
            ("path" in f ? f.path : undefined) !== s.path &&
            f.version === to.version,
        );
        raised = there ? null : raiseOf(among.versions, doc, s, among);
        const { versions, files } = among;
        const placed = (now: unknown) => versions.settle?.(now, files) ?? now;
        if (!there && doc !== null && placed(doc) !== doc) settle = placed;
        unread = files.flatMap((f) =>
          f.doc === null && f.version !== to.version ? [`${f.version} could not be read`] : [],
        );
      } catch (e) {
        error(`Not saved, ${s.flowId} ${s.version}: ${failure(e)}`, saveAbout(s));
        return "refused";
      }
      if (at !== epoch.current) return { unread };
      if (!raised)
        return settle && s.store.edit(settle, { always: true }) ? "settled" : { unread, seen };
      const { version, reasons } = raised;
      const why = reasons.length
        ? `${listed(reasons.slice(0, 3))}${reasons.length > 3 ? `, and ${reasons.length - 3} more` : ""}`
        : "there is one like it, or a newer one, already";
      const answer = await ask(
        `${to.id} ${to.version} is not enough for this change`,
        `It has to be ${listed(raised.raised)}: ${why}.`,
        [
          { label: "Cancel", value: "cancel" },
          {
            label: `Raise ${raised.raised.length > 1 ? "them" : `it to ${version}`} and save`,
            value: "raise",
            first: true,
          },
        ],
      );
      if (at !== epoch.current || answer !== "raise") return "refused";
      const again = await amongFor(s, to.id);
      const { versions } = again;
      // With whatever was typed meanwhile.
      const done = s.store.edit((now) => raiseOf(versions, now, s, again)?.doc ?? now, {
        always: true,
      });
      if (!done)
        error(`Not saved, ${s.flowId} ${s.version}: ${s.store.getState().error}`, saveAbout(s));
      return done ? "raised" : "refused";
    },
    [amongFor, ask, error],
  );

  /**
   * Writes what the session holds now. A changed id or version goes to a new file. A file is
   * replaced only when it is known not to be published, or when the person, told why that is
   * unknown, says so: each time. When the flow's folder changed since the version was compared
   * with it, all of that is done again, some `times`.
   */
  const saveNow = useCallback(
    async (s: Session, times = 5): Promise<void> => {
      const at = epoch.current;
      const state = s.store.getState();
      if (!state.dirty || sessions.current.get(s.path) !== s) return;
      const def = sourceOf(s.source);
      let point: ReturnType<typeof s.store.savePoint>;
      try {
        point = s.store.savePoint();
      } catch (e) {
        error(`Not saved, ${s.flowId} ${s.version}: ${failure(e)}`, saveAbout(s));
        return;
      }
      const { id, version } = headOf(def, point.text);
      const to = { id: id ?? s.flowId, version: version ?? s.version };
      const moved = to.id !== s.flowId || to.version !== s.version;
      const isOpen = [...sessions.current.values()].some(
        (x) => x !== s && x.source === s.source && isFor(x, to.id, to.version),
      );
      if (moved && isOpen) {
        error(
          `Not saved, ${s.flowId} ${s.version}: ${to.id} ${to.version} is open too. Give this one another version`,
          saveAbout(s),
        );
        return;
      }
      // A new file is refused for what any other way of making one is; the one there is kept.
      const refused = moved || state.isNew ? refusalOf(point.text, s.part) : undefined;
      if (refused !== undefined) {
        error(`Not saved, ${s.flowId} ${s.version}: ${refused}`, saveAbout(s));
        return;
      }
      const checked = await checkVersion(s, to);
      if (at !== epoch.current || checked === "refused") return;
      if (checked === "raised" || checked === "settled") return saveNow(s, times);
      // What is replaced is what this editor saved or opened last: nobody else's. It is read again
      // now, and the host writes over nothing but that very text.
      let seen = checked.seen;
      let base: string | undefined;
      if (!(moved || state.isNew)) {
        let read: string;
        try {
          read = await host.readFlow(s.source, s.flowId, s.version, s.file);
        } catch (e) {
          if (at !== epoch.current) return;
          error(
            `Not saved: ${to.id} ${to.version} could not be read again, so it is not known whether another program changed it. Your changes are still here: try again (${failure(e)})`,
            saveAbout(s),
          );
          return;
        }
        if (at !== epoch.current) return;
        base = read;
        if (!s.store.hasSaved(read)) {
          error(
            `Not saved: ${to.id} ${to.version} was saved by another program since it was opened here. Your changes are still here: export them, and open the flow again to see the other ones`,
            saveAbout(s),
          );
          return;
        }
        seen = seen && {
          ...seen,
          files: seen.files.map((f) => (f.file === s.file ? { ...f, text: read } : f)),
        };
      }
      const again = async () => {
        if (times > 0) return saveNow(s, times - 1);
        error(
          `Not saved, ${s.flowId} ${s.version}: its folder keeps changing. Try again when it is still`,
          saveAbout(s),
        );
      };
      const opened = { checkout: s.checkout, id: s.flowId, version: s.version, file: s.file };
      const write = async (mode: WriteMode) => {
        s.writing = to;
        try {
          return await host.writeFlow(
            s.source,
            opened,
            to.id,
            to.version,
            point.bytes,
            mode,
            s.folder,
            seen,
            base,
          );
        } finally {
          delete s.writing;
        }
      };
      let written: FlowVersionFile;
      try {
        written = await write(moved || state.isNew ? "create" : "replace");
      } catch (e) {
        if (at !== epoch.current) return;
        const kind = e instanceof HostError ? e.kind : "io";
        if (kind === "folder-changed") return again();
        // The list is from before this: before it was published, or git stopped answering.
        if (kind !== "io") setListTick((n) => n + 1);
        if (!(e instanceof HostError) || kind !== "published-unknown") {
          const keep =
            kind === "checkout-changed"
              ? ". Your changes are still here: export them, and open the flow again"
              : "";
          error(`Not saved, ${s.flowId} ${s.version}: ${failure(e)}${keep}`, saveAbout(s));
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
            const raised = await nextVersionOf(s);
            if (at !== epoch.current) return;
            if (!s.store.edit((doc) => raised(doc).doc)) {
              error(
                `Not saved, ${s.flowId} ${s.version}: ${s.store.getState().error}`,
                saveAbout(s),
              );
              return;
            }
          } catch (why) {
            error(`Not saved, ${s.flowId} ${s.version}: ${failure(why)}`, saveAbout(s));
            return;
          }
          return saveNow(s);
        }
        if (answer !== "replace") return;
        try {
          written = await write("replace-unchecked");
        } catch (why) {
          if (at !== epoch.current) return;
          if (why instanceof HostError && why.kind === "folder-changed") return again();
          error(`Not saved, ${s.flowId} ${s.version}: ${failure(why)}`, saveAbout(s));
          return;
        }
      }
      if (at !== epoch.current) return;
      const before = { id: s.flowId, version: s.version, path: s.path };
      // What was just written is there, before the list says so.
      const adapter = knownOf(s.source)?.contract.adapter(s.part);
      if (adapter) {
        const { version, published, path } = written;
        const file = { version, published, path, ...contentOf(adapter, point.bytes) };
        for (const x of sessions.current.values()) {
          if (x.source !== s.source || x.flowId !== to.id || !x.versions) continue;
          const others = x.versions.files.filter((f) => f.path !== path);
          x.versions = { ...x.versions, files: [...others, file] };
        }
      }
      if (to.id !== s.flowId) delete s.versions;
      s.store.markSaved(point, written.path);
      if (moved || written.path !== s.path) {
        sessions.current.delete(s.path);
        s.flowId = to.id;
        s.version = to.version;
        s.path = written.path;
        s.file = written.file;
        sessions.current.set(written.path, s);
        s.store.setFile(layoutPath(s.source, written.path));
        setOpenPath((p) => (p === before.path ? written.path : p));
        const kept = shown.current.get(s.source);
        if (kept?.openPath === before.path) kept.openPath = written.path;
      }
      const what =
        moved && !state.isNew
          ? `Saved ${to.id} ${to.version} as a new file; ${before.id} ${before.version} is unchanged`
          : `Saved ${to.id} ${to.version}`;
      const doubt =
        context.current.sourceId === s.source && context.current.contract?.errors.length
          ? "not checked: the rules in the folder cannot be read"
          : checked.unread.length
            ? `but whether that version is enough is not certain: ${listed(checked.unread)}`
            : null;
      const left = leftToFix(s.source, s.store.getState(), point.text);
      const text = `${doubt ? `${what}, ${doubt}` : what}${left ? `. ${left}` : ""}`;
      say(saveAbout(s), doubt || left ? "warn" : "ok", text);
      setListTick((n) => n + 1);
    },
    [host, ask, error, say, nextVersionOf, checkVersion, knownOf, refusalOf],
  );

  /** The last save of each flow, of any of its versions. */
  const savesOf = useRef(new Map<string, Promise<void>>());
  const trackSave = useCallback(
    <T,>(name: string, run: () => Promise<T>): Promise<T> => {
      const tell = () => {
        for (const l of writing.listeners) l();
      };
      writing.saves.set(name, (writing.saves.get(name) ?? 0) + 1);
      tell();
      return Promise.resolve()
        .then(run)
        .finally(() => {
          const left = (writing.saves.get(name) ?? 1) - 1;
          if (left > 0) writing.saves.set(name, left);
          else writing.saves.delete(name);
          tell();
        });
    },
    [writing],
  );

  const save = useCallback(() => {
    const s = open;
    if (!s || locked.current) return Promise.resolve();
    // One at a time for each flow: a version's place is counted from the files there are.
    const key = `${s.source} ${saveTarget(s)?.id ?? s.flowId}`;
    const before = [s.saving, savesOf.current.get(key)];
    const name = `${s.flowId} ${s.version}`;
    s.saving = trackSave(name, () => Promise.all(before).then(() => saveNow(s)));
    savesOf.current.set(key, s.saving);
    return s.saving;
  }, [open, saveNow, trackSave]);

  /**
   * Writes the open flow's changelog from the publish dialog: one edit of the field, as the
   * Inspector's. It is saved with the rest of the flow, by Save or when the check starts.
   */
  const writeNote = useCallback(
    (text: string) => void open?.store.setField(["changelog"], text, "flow:changelog"),
    [open],
  );

  /** Tells, later on, what is no longer as it is now: the checkout, or what is shown of it. */
  const sinceNow = useCallback(() => {
    const was = { at: epoch.current, seq: openSeq.current, ...context.current };
    return (): Moved => {
      const { checkout, sourceId } = context.current;
      if (locked.current || was.at !== epoch.current) return "checkout";
      if (was.sourceId !== sourceId) return "source";
      if (was.checkout !== checkout) return "checkout";
      return was.seq !== openSeq.current ? "flow" : null;
    };
  }, []);

  /**
   * Opens a new flow file (imported, duplicated or made here), unsaved; a reason when it cannot.
   * It is not shown when the person went on to something else since it was asked for.
   */
  const addNew = useCallback(
    async (
      text: string,
      label: string,
      opts: {
        folder?: string;
        part?: number;
        /** Leaves what is open in view. */
        stay?: boolean;
        /** Asked just before it opens: whether `text` is still what is meant. */
        still?: () => boolean;
        /** What moved since it was asked for; since now when left out. */
        since?: () => Moved;
      } = {},
    ): Promise<string | null> => {
      const { part = 0, since = sinceNow() } = opts;
      const { checkout, listing } = context.current;
      const gone = () => {
        const moved = since();
        if (moved !== "checkout" && moved !== "source") return null;
        const why =
          moved === "source"
            ? "another source is shown now"
            : `the folder ${locked.current ? "is being" : "was"} changed`;
        return `${label} ${why}, so nothing was opened`;
      };
      const over = gone();
      if (over) return over;
      const entries = listing?.flows ?? NO_FLOWS;
      const { id, version } = headOf(source, text);
      if (!id || !version || !checkout) return `${label}: the file has no id and version`;
      const refused = refusalOf(text, part);
      if (refused !== undefined) return `${id} ${version} is not opened: ${refused}`;
      const isOpen = [...sessions.current.values()].some(
        (s) => s.source === sourceId && isFor(s, id, version),
      );
      if (isOpen) {
        return `${id} ${version} is already open, not yet saved: save it first, or give this one another id or version`;
      }
      const there = entries.find((e) => e.id === id);
      // One whose versions are all on origin/main only still has its folder.
      const folder =
        opts.folder ?? (there?.versions.length ? undefined : (there?.folder ?? undefined));
      if (there?.versions.some((v) => v.version === version)) {
        return `${id} ${version} is already in the folder: give it another id or version first`;
      }
      let file: FlowVersionFile;
      try {
        file = await host.flowPath(sourceId, id, version, folder);
      } catch (e) {
        return `${label}: ${failure(e)}`;
      }
      const late = gone();
      if (late) return late;
      if (opts.still?.() === false) return CHANGED;
      if (file.published) return `${id} ${version} is already published: give it another version`;
      const { path } = file;
      if (sessions.current.has(path)) return `${id} ${version} is already open`;
      const st = newStore(path, part);
      if (!st) return `${label}: the rules in the folder have not been read yet`;
      st.open({ path, text, isNew: true });
      const s: Session = {
        source: sourceId,
        flowId: id,
        version,
        path,
        file: file.file,
        part,
        ...(folder !== undefined ? { folder } : {}),
        checkout,
        store: st,
        saving: Promise.resolve(),
        seen: 0,
      };
      sessions.current.set(path, s);
      void place(s);
      if (opts.stay) return null;
      if (since()) {
        say("add", "ok", `${label} ${id} ${version} is open and not saved: it is in the list`);
        return null;
      }
      openSeq.current++;
      show(s);
      say("add", "ok", `${label} ${id} ${version}: save to write it to the folder`);
      return null;
    },
    [host, newStore, place, show, sinceNow, source, sourceId, say, refusalOf],
  );

  /**
   * Opens the next version of the open flow, with the text it has when it opens: an edit made
   * while the host was asked goes along.
   */
  const newVersion = useCallback(async () => {
    const s = open;
    if (!s) return;
    const there = () => sessions.current.get(s.path) === s;
    const since = sinceNow();
    try {
      while (there()) {
        await s.saving;
        const raised = await nextVersionOf(s);
        leaveField();
        const { doc, stale, text } = s.store.getState();
        if (doc === null || stale) {
          error("No new version: the JSON does not parse", "add");
          return;
        }
        const why = await addNew(s.store.serialize(raised(doc).doc), "New version:", {
          part: s.part,
          since,
          still: () => {
            leaveField();
            return there() && !s.writing && s.store.getState().text === text;
          },
        });
        if (why === CHANGED) continue;
        if (why) error(why, "add");
        // Its changes go on in the new version; the file keeps what it has.
        else if (s.store.getState().dirty) {
          sessions.current.delete(s.path);
          setNotes((all) => dropNotes(all, [baseAbout(s)]));
        }
        return;
      }
    } catch (e) {
      error(`No new version: ${failure(e)}`, "add");
    }
  }, [open, addNew, nextVersionOf, sinceNow, error]);

  const doImport = useCallback(async () => {
    let file: Awaited<ReturnType<Host["importFile"]>>;
    try {
      file = await host.importFile();
    } catch (e) {
      error(`Not imported: ${failure(e)}`, "add");
      return;
    }
    if (!file) return;
    const refused = refusalOf(file.text);
    if (refused !== undefined) {
      error(`Not imported: ${refused}`, "add");
      return;
    }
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
    if (why) error(why, "add");
  }, [host, addNew, error, ask, source, listing, entries, refusalOf]);

  const doExport = useCallback(async () => {
    if (!open) return;
    try {
      const where = await host.exportFile(
        `${open.flowId}-${open.version}.json`,
        open.store.fileText(),
      );
      if (where) say("export", "ok", `Exported to ${where}`);
    } catch (e) {
      error(`Not exported: ${failure(e)}`, "export");
    }
  }, [open, host, error, say]);

  /** Switches to the folder at `root` while nothing can change; whether it did. */
  const switchTo = useCallback(
    async (what: CheckoutOf, folder: string, root: string) => {
      // A save under way belongs to this checkout: it ends first, and may leave nothing unsaved.
      // Another product checkout concerns its own source; the flows checkout — or transitioning
      // between GitHub-copy mode and developer own-folders mode — concerns every source.
      await Promise.all([...sessions.current.values()].map((s) => s.saving));
      leaveField();
      const hasDevFolders = (s: Settings | null) =>
        !!(s?.flows || Object.values(s?.checkouts ?? {}).some(Boolean));
      const hadOwn = ownFoldersRef.current;
      const cur = settingsRef.current;
      const willHaveOwn = (() => {
        if (folder) return true;
        if (!cur) return false;
        const nextFlows = what === "flows" ? undefined : cur.flows;
        const nextCheckouts = { ...cur.checkouts };
        if (what !== "flows") delete nextCheckouts[what];
        return !!(nextFlows || Object.values(nextCheckouts).some(Boolean));
      })();
      const affectsAll = what === "flows" || (!!host.github && hadOwn !== willHaveOwn);
      const concerned = [...sessions.current.values()].filter(
        (s) => affectsAll || s.source === what,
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
      // A run's program is its source's product checkout's; its flow closes with the flows
      // checkout or a mode transition, and one about to start may still be read from there.
      // Another source's product checkout within developer mode has no part in it.
      try {
        await runs.stop(affectsAll ? undefined : what);
      } catch (e) {
        error(`Not switched: the run that is going did not stop: ${failure(e)}`, "folder");
        return;
      }
      setSwitching({ to: root });
      let next: Settings;
      try {
        next = await host.setCheckout(what, folder);
      } catch (e) {
        error(`Not switched: ${failure(e)}`, "folder");
        return;
      }
      epoch.current++;
      openSeq.current++;
      // Switching to a developer folder cancels any in-flight GitHub clone/fetch/poll and stops
      // any Rust device-code authorization so it never persists credentials silently.
      cancelGitHubWork({ cancelHostSignIn: true });
      const clearAll = affectsAll || (!!host.github && hadOwn !== hasDevFolders(next));
      const closing = clearAll ? [...sessions.current.values()] : concerned;
      // Only the closed flows' saves and base-read notes are no longer said.
      const gone = new Set(closing.flatMap((s) => [saveAbout(s), baseAbout(s)]));
      for (const s of closing) sessions.current.delete(s.path);
      publishedTexts.current.clear();
      if (clearAll) shown.current.clear();
      else shown.current.delete(what);
      setOpenPath(null);
      setListing(null);
      setHeadings({});
      setContract(null);
      setChosen(null);
      setSettings(next);
      setListTick((n) => n + 1);
      const name = SOURCES.find((x) => x.id === what)?.displayName ?? "Flows";
      // What was said of the folder before no longer holds.
      setNotes((all) =>
        addNote(
          dropNotes(
            all,
            (n) => gone.has(n.about) || ["folder", "list", "open", "add"].includes(n.about),
          ),
          {
            about: "folder",
            level: "ok",
            text: `${name} folder: ${root}`,
          },
        ),
      );
    },
    [host, runs, ask, error, cancelGitHubWork],
  );

  const changeCheckout = useCallback(
    async (what: CheckoutOf) => {
      if (locked.current) return;
      let folder: string | null;
      try {
        folder = await host.pickFolder();
      } catch (e) {
        error(`Could not choose a folder: ${failure(e)}`, "folder");
        return;
      }
      if (!folder) return;
      // Nothing changes unless the folder is a checkout.
      let root: string;
      try {
        root = await host.checkCheckout(what, folder);
      } catch (e) {
        error(`Not switched: ${failure(e)}`, "folder");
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
      host
        .savePanels(next)
        .catch((e) => error(`The panels are not remembered: ${failure(e)}`, "settings"));
    },
    [host, panels, error],
  );

  const pickMode = useCallback(
    (next: Mode) => {
      setChosenMode(next);
      host
        .saveMode(next)
        .catch((e) => error(`The colours are not remembered: ${failure(e)}`, "settings"));
    },
    [host, error],
  );

  // Keyboard: the side panels, with or without a flow open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isShortcut(e) && e.key === ",") {
        e.preventDefault();
        if (!asking) openSettings();
        return;
      }
      if (!isShortcut(e) || e.key.toLowerCase() !== "b") return;
      // Also from the JSON editor, which must not act on the key itself.
      e.preventDefault();
      if ((e.shiftKey && unseen) || asking || within(e.target, POPUP)) return;
      // Held down, it would flicker.
      if (!e.repeat) togglePanel(e.shiftKey ? "inspector" : "sidebar");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePanel, unseen, asking, openSettings]);

  // Keyboard: undo, redo, save, delete the selected step. From the moment a flow is drawn: a later
  // effect would let a key pressed at once act on the flow that was here before.
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!store || locked.current || e.defaultPrevented || e.isComposing) return;
      const mod = isShortcut(e);
      const key = e.key.toLowerCase();
      // A dialog, a menu or a list is answered before anything behind it changes.
      if (asking || within(e.target, POPUP)) {
        if (mod && key === "s") e.preventDefault();
        return;
      }
      if (mod && (key === "z" || key === "y") && ownText(e.target)) return;
      if (unseen && !(mod && key === "s")) return;
      if (mod && key === "z") {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
      } else if (mod && key === "y") {
        e.preventDefault();
        store.redo();
      } else if (mod && key === "s") {
        e.preventDefault();
        writeField();
        void save();
      } else if ((e.key === "Delete" || e.key === "Backspace") && !isEditable(e.target)) {
        // Nor from the button that says what the step runs: the focus comes back to it from the list.
        const elsewhere = within(e.target, ".cm-editor, .action-pick");
        const sel = store.getState().selected;
        if (sel && !elsewhere && !store.getState().stale) {
          e.preventDefault();
          store.removeStep(sel);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store, save, asking, unseen]);

  // Recomputed on every render: an open flow's unsaved state bumps a render.
  const flowItems: FlowListItem[] = (() => {
    const names = listing?.place.names ?? [];
    // One that is only on origin/main has nothing here to open.
    const here = entries.filter((e) => e.versions.length);
    const list: FlowListItem[] = here.map((e) => {
      const own = mine().filter((s) => s.flowId === e.id);
      const now = sessionOf(e.id);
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
      if (s.store.getState().dirty && !list.some((x) => x.id === s.flowId)) {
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
  // Every version in the checkout, and every one that is open and has no file there.
  const unsaved = open
    ? mine().filter((s) => s.flowId === open.flowId && (s === open || s.store.getState().dirty))
    : [];
  const files = [...(entry?.versions ?? []), ...unsaved].filter(
    (f, i, all) => all.findIndex((x) => x.path === f.path) === i,
  );
  files.sort((a, b) => compareSemver(a.version, b.version));
  const choices = files.map(({ version, path }) => {
    const twice = files.filter((x) => x.version === version).length > 1;
    const choice: VersionChoice = {
      value: twice ? path : version,
      version,
      unsaved: unsaved.some((s) => s.path === path && s.store.getState().dirty),
      ...(twice && unsaved.some((s) => s.path === path && s.shipped) ? { shipped: true } : {}),
    };
    return { ...choice, path };
  });
  const openChoice = (value: string | undefined) => {
    const path = choices.find((c) => c.value === value || c.version === value)?.path;
    if (!open || path === undefined) return;
    const part = partsOf(open)[open.part];
    const at = part && { id: part.id, at: open.part };
    const file =
      entry?.versions.find((v) => v.path === path) ?? unsaved.find((s) => s.path === path);
    if (file) void openVersion(open.flowId, file, at);
  };
  const isNew = now?.isNew ?? false;
  const taken = !isNew
    ? null
    : state?.published
      ? "published"
      : entry?.versions.some((v) => v.version === version)
        ? "here"
        : null;
  const adapter = useMemo(() => contract?.adapter(0), [contract]);
  const read = open?.versions?.files ?? null;
  // The texts of every source that are open and not saved.
  const changed = useSame([...sessions.current.values()].filter((s) => s.store.getState().dirty));
  const texts = useSame(changed.map((s) => s.store.getState()));
  // biome-ignore lint/correctness/useExhaustiveDependencies: a draft is made of its store's state
  const drafts = useMemo(() => changed.map(draftOf), [changed, texts]);
  const { title } = source.head(now?.doc ?? null);
  // The open flow's changelog, where its format has one.
  const flowDoc = now?.doc == null ? null : (store?.editor?.flow?.(now.doc) ?? now.doc);
  const takesNote = !!now?.doc && (adapter?.versions?.takesNote?.(now.doc) ?? true);
  const noteOf = (flow: unknown) => {
    const note =
      flow && typeof flow === "object" ? (flow as Record<string, unknown>).changelog : "";
    return typeof note === "string" ? note : "";
  };
  const changelog =
    open && takesNote && flowDoc && typeof flowDoc === "object"
      ? {
          value: noteOf(flowDoc),
          part: partsOf(open)[open.part]?.id ?? null,
          set: writeNote,
        }
      : null;
  /** The open flow, saved as Save does before it is checked. */
  const own = open
    ? {
        unsaved: !!now?.dirty,
        save: async () => {
          await save();
          // The save may have made another version of it, or put it in another file.
          if (sessions.current.get(open.path) !== open || open.store.getState().dirty) return null;
          return { id: open.flowId, version: open.version, file: open.file };
        },
        isSaved: (text: string) => !open.store.getState().dirty && open.store.hasSaved(text),
      }
    : null;
  // Only a file of the flows checkout goes to the flows repository.
  const toPublish =
    open && entry?.folder && !isNew && contract && listing && state
      ? {
          from: {
            source,
            contract,
            listing,
            reader,
            drafts,
            onSaved: () => setListTick((n) => n + 1),
            trackSave,
            unsaved: (path: string) => sessions.current.get(path)?.store.getState().dirty ?? false,
          },
          open: {
            folder: entry.folder,
            id: open.flowId,
            version: open.version,
            ...(title ? { title } : {}),
            file: entry.versions.find((v) => v.version === open.version)?.file ?? "",
            published: state.published === true,
          },
          ...(changelog ? { changelog } : {}),
          ...(own ? { own } : {}),
        }
      : null;
  // What a review found is shown beside the steps it is about.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another flow that is open is another store
  useEffect(() => {
    if (!contract) return;
    for (const s of sessions.current.values()) {
      const own = s.source === sourceId ? found.get(s.file) : undefined;
      if (s.source === sourceId) s.store.setReview(own ? notesOf(source, contract, own) : []);
    }
  }, [found, contract, source, sourceId, open?.path]);
  /** Opens the flow a finding is in, at its step. */
  /**
   * The open flow of a file that a publish sends, whichever source shows it: by the checkout it was
   * started from, and the file's place in it.
   */
  const publishedFrom = (from: { checkout: string } | null, file: string) =>
    [...sessions.current.values()].find(
      (s) => s.file === file && (from === null || s.checkout === from.checkout),
    );
  /** A thing to fix that is shown once its source is. */
  const pendingFinding = useRef<ReviewFinding | null>(null);
  const showFinding = async (f: ReviewFinding) => {
    // The flow is shown in the source the publish was started from.
    const from = publishJob?.from ?? null;
    const own = publishedFrom(from, f.file)?.source ?? from?.source ?? sourceId;
    if (own !== sourceId && SOURCES.some((d) => d.id === own)) {
      pendingFinding.current = f;
      showSource(own as SourceId);
      return;
    }
    const at = entries.flatMap((e) =>
      e.versions.filter((v) => v.file === f.file).map((v) => ({ id: e.id, file: v })),
    )[0];
    if (!at || !contract) return;
    await openVersion(at.id, at.file);
    const s = sessions.current.get(at.file.path);
    if (!s) return;
    const { text } = s.store.getState();
    const place = placeIn(source, contract, text, f.pointer);
    showPart(s, place.part);
    if (tab === "versions") setTab("graph");
    const pointer = f.pointer ?? "";
    const { line, column } = locate(text, pointer);
    const issue = { code: "review", severity: "error", message: sentences(f), pointer } as const;
    s.store.revealIssue({ ...issue, line, column });
  };
  // Once the source of a thing to fix is shown, with its flows and contract.
  // biome-ignore lint/correctness/useExhaustiveDependencies: shown when the list of the source is
  useEffect(() => {
    const f = pendingFinding.current;
    if (!f || !listing || !contract) return;
    pendingFinding.current = null;
    void showFinding(f);
  }, [listing, contract]);
  const openId = open?.flowId;
  const openAt = open?.path;
  const raise = useMemo(() => {
    const versions = adapter?.versions;
    if (!versions || !read || !now?.dirty || now.doc === null || now.stale) return null;
    if (now.readOnly !== null || taken || openAt === undefined || version === undefined)
      return null;
    const mine = drafts.filter((d) => d.source === sourceId && d.id === openId);
    const among = { files: amongDrafts(read, mine, openAt), catalog };
    try {
      return raiseOf(versions, now.doc, { path: openAt, version }, among);
    } catch {
      // There is no version after it: Save says so.
      return null;
    }
  }, [adapter, read, now, taken, drafts, sourceId, openId, openAt, version, catalog]);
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

  const storeError = useStoreError(store);
  /** The editor's own copies that what is open is checked by, only when own folders is on. */
  const ownCopies = (() => {
    const doc = now?.doc;
    if (!ownFolders || !contract || !open || doc === null || doc === undefined) return [];
    const by = [...source.judgedBy.schemas(doc), source.judgedBy.catalog];
    return contract.ownCopies.filter((c) => by.includes(c.file));
  })();
  /** The flows of the folder could not be listed. */
  const listFailed = listError !== null;
  /** A folder that is missing or cannot be read, in a word for the sidebar. */
  const folderWord = !ownFolders
    ? null
    : !chosenAny
      ? { word: "No flows folder", first: true }
      : contract?.lost
        ? { word: `${source.displayName} folder cannot be opened`, first: false }
        : listFailed
          ? { word: "Flows folder unreadable", first: false }
          : contract?.errors.length
            ? { word: `${source.displayName} folder unreadable`, first: false }
            : null;
  /** Whether the flows come from the app's own GitHub copy (strictly no developer folders set). */
  const usingGitHubCopy = !!host.github && !ownFolders && github !== null;
  const ghCopyMessage =
    usingGitHubCopy && github.copy.state === "ready"
      ? copyMessage(github, () => setDetailsOpen(true), askSignInFromSidebar)
      : null;

  /** All the window has to say now: the most serious shows above the work. */
  const messages: Message[] = [
    ...(ghCopyMessage ? [ghCopyMessage] : []),
    ...(ownFolders && contract?.lost
      ? [
          {
            key: "contract",
            level: "error" as const,
            testId: "folder-lost",
            brief: `The ${source.displayName} folder cannot be opened`,
            text: `${contract.lost.replace(/\.$/, "")}. Until it can, flows are checked against the editor's own copies of its files, and ${source.displayName} may refuse what passes here.`,
            action: { label: "Open settings", run: () => openSettings(true) },
          },
        ]
      : []),
    ...(ownFolders && contract?.errors.length
      ? [
          {
            key: "contract",
            level: "error" as const,
            testId: "contract-error",
            covers: (i: Issue) =>
              i.code === "contract" &&
              i.severity === "error" &&
              !i.rule &&
              contract.errors.some((e) => i.message.includes(e.file)),
            brief:
              contract.errors.length > 1
                ? `${contract.errors.length} files of the ${source.displayName} folder cannot be used`
                : `${notJsonWhere(contract.errors[0]?.message ?? "") ? "Can't read" : "Can't use"} ${contract.errors[0]?.file}`,
            text: (
              <>
                {contract.errors.map((e) => (
                  <span key={e.file} className="contract-file">
                    {notJsonWhere(e.message) ? (
                      <>
                        Can't read <code>{e.file}</code>: {notJsonWhere(e.message)}.
                      </>
                    ) : (
                      <>
                        <code>{e.file}</code> in the {source.displayName} folder cannot be used:{" "}
                        {e.message}
                      </>
                    )}
                  </span>
                ))}
                <span className="contract-file">
                  {contract.ownCopies.length ? (
                    <>
                      Until it is fixed, flows are checked against the editor's own{" "}
                      {contract.ownCopies.length === 1 ? "copy" : "copies"} of{" "}
                      {contract.ownCopies.map((c, i) => (
                        <Fragment key={c.file}>
                          {i ? (i === contract.ownCopies.length - 1 ? " and " : ", ") : null}
                          <code>{c.file}</code>
                        </Fragment>
                      ))}
                      .
                    </>
                  ) : (
                    "Until it is fixed, what it holds is left out of the checks."
                  )}{" "}
                  {source.displayName} may refuse what passes here.
                </span>
              </>
            ),
            action: {
              label: "Read again",
              run: () => setListTick((n) => n + 1),
              disabled: loading,
            },
          },
        ]
      : []),
    ...(listError !== null
      ? [
          {
            key: "list",
            level: "error" as const,
            testId: "list-error",
            text: listError,
            action: {
              label: "Read again",
              run: () => setListTick((n) => n + 1),
              disabled: loading,
            },
          },
        ]
      : []),
    ...(listing?.problems ?? []).map(
      (text, i): Message => ({ key: `place ${i}`, level: "warn", testId: "place-problem", text }),
    ),
    ...(storeError && store
      ? [
          {
            key: "store",
            level: "error" as const,
            testId: "store-error",
            text: storeError,
            onClose: () => store.clearError(),
          },
        ]
      : []),
    ...notes.map(
      (n, i): Message => ({
        key: `note ${n.about}`,
        level: n.level,
        testId: i === notes.length - 1 ? "note" : "earlier-note",
        text: n.text,
        onClose: () => setNotes((all) => all.filter((x) => x !== n)),
      }),
    ),
    ...(open && state
      ? versionMessages({
          id: open.flowId,
          version: open.version,
          state: isNew ? { ...state, published: false } : state,
          dirty: now?.dirty ?? false,
          differs: open.differs ?? false,
          taken,
          why: listing?.published.why ?? null,
          ahead: entry?.ahead ?? [],
          raise,
          onNewVersion: () => void newVersion(),
          onOpen: openChoice,
          onRaise: () => {
            if (raise) open.store.edit(() => raise.doc, { always: true });
          },
        })
      : []),
    ...(target?.moved
      ? [
          {
            key: "moved",
            level: "info" as const,
            testId: "new-version-note",
            text:
              target.id === open?.flowId
                ? `The version is now ${target.version}: saving writes a new file, ${target.version}.json, and leaves ${open?.version}.json as it is.`
                : `The id is now ${target.id}: saving writes a new file for ${target.id} ${target.version} and leaves ${open?.flowId} as it is.`,
          },
        ]
      : []),
  ];
  /** What is said above the work and below it: the actions are not about a folder's rules. */
  const said = browsing ? messages.filter((m) => m.key !== "contract") : messages;
  /** To the messages that are not above the work: the actions are left, as the list is not there. */
  const toMore = () => {
    if (!browsing) return toProblems();
    // Once the work is back, and the focus with it.
    goToProblems.current = true;
    setBrowsing(false);
  };

  const settingsDialog = settingsOpen ? (
    <SettingsDialog
      source={source}
      folders={atFolders}
      settings={settings}
      listing={listing}
      ownCopies={ownCopies}
      noFolder={contract?.noFolder ?? false}
      lost={contract?.lost}
      engines={engines}
      engine={engine}
      onEngine={setChosen}
      mode={mode ?? "system"}
      onMode={pickMode}
      onChange={(what) => {
        // The folder is picked in the system's own dialog; what comes of it shows in the window.
        setSettingsOpen(false);
        void changeCheckout(what);
      }}
      busy={!!switching}
      updates={release.updates}
      onWarning={() => {
        setSettingsOpen(false);
        release.showWarning();
      }}
      {...(host.github && github
        ? {
            github: {
              status: github,
              actions: githubActions,
              onDetails: () => {
                setSettingsOpen(false);
                setDetailsOpen(true);
              },
            },
          }
        : {})}
      inert={question !== null}
      onClose={() => setSettingsOpen(false)}
    />
  ) : null;

  const detailsDialog =
    detailsOpen && host.github && github ? (
      <DetailsDialog
        status={github}
        actions={githubActions}
        onClose={() => setDetailsOpen(false)}
      />
    ) : null;

  /** Whether there is something to show of publishes, also without a draft. */
  const hasPublishes =
    !!publishJob || goesOn || left.length > 0 || openPoints.all.length > 0 || openPoints.unread;
  /** The same window on either screen, which keeps what it says when the other one comes. */
  const publishDialog = (target: typeof toPublish) =>
    publishing ? (
      <PublishDialog
        key="publish"
        host={host}
        session={publisher}
        target={target}
        textOf={(file) => publishedFrom(publishJob?.from ?? null, file)?.store.getState().text}
        onShow={(f) => void showFinding(f)}
        onClose={() => setPublishing(false)}
      />
    ) : null;

  // Before the app's own copy is ready (and no developer folder is chosen), show the gate screen.
  if (host.github && github && !ownFolders && github.copy.state !== "ready") {
    return (
      <div className="app gate-app" data-host={host.kind}>
        <GateScreen
          status={github}
          actions={githubActions}
          inert={asking}
          onSettings={() => openSettings(false)}
          publishes={
            hasPublishes
              ? {
                  label: publishLabel(publishJob, false, left, goesOn),
                  onOpen: () => setPublishing(true),
                }
              : null
          }
        />
        {settingsDialog}
        {detailsDialog}
        {publishDialog(null)}
        {question ? <QuestionDialog key={question.id} question={question} /> : null}
        {release.warning && host.release ? (
          <FirstRunNote
            system={host.release.system}
            onClose={release.closeWarning}
            onAbout={() => {
              release.closeWarning();
              openSettings(false);
            }}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className={panels.sidebar ? "app" : "app no-sidebar"} data-host={host.kind}>
      <Sidebar
        inert={!!switching || asking}
        sources={SOURCES}
        active={sourceId}
        folder={folderWord}
        chosen={canReadFlows}
        flows={flowItems}
        openId={open?.flowId ?? null}
        openPart={open?.part ?? null}
        words={source.words}
        onSource={showSource}
        loading={loading}
        onSettings={() => openSettings()}
        onFolders={() => openSettings(true)}
        onOpen={openFlow}
        store={store}
        hidden={!panels.sidebar}
        copy={
          usingGitHubCopy && github.copy.state === "ready" ? (
            <CopyStatus
              status={github}
              actions={githubActions}
              onDetails={() => setDetailsOpen(true)}
              onSignIn={askSignInFromSidebar}
            />
          ) : undefined
        }
        actions={
          <ActionsRow
            source={sourceId}
            catalog={contract?.errors.some((e) => e.file.includes("catalog")) ? null : catalog}
            open={browsing}
            onOpen={() => {
              leaveField();
              setBrowsing(true);
            }}
          />
        }
      />
      <div className="main" id="main" tabIndex={-1} inert={!!switching || asking}>
        <TopBar
          store={store}
          versions={choices}
          version={choices.find((c) => c.path === open?.path)?.value ?? null}
          file={source.parts && open ? { word: source.words.file, id: open.flowId } : undefined}
          published={open && !store?.getState().isNew ? state?.published : undefined}
          duplicates={source.words.part ?? source.words.file}
          onVersion={openChoice}
          onSave={() => void save()}
          saveLabel={saveLabel}
          onImport={() => void doImport()}
          onExport={() => void doExport()}
          onDuplicate={() => {
            // The copy is of this flow, so one still being opened does not take its place.
            openSeq.current++;
            setDupOpen(true);
          }}
          {...(toPublish || hasPublishes ? { onPublish: () => setPublishing(true) } : {})}
          publishLabel={publishLabel(publishJob, toPublish?.open.published ?? false, left, goesOn)}
          canImport={!!checkout && !switching}
          panels={panels}
          onPanel={togglePanel}
          noInspector={unseen}
        />
        {release.updates ? <UpdateNote updates={release.updates} /> : null}
        <MessageBar messages={said} onMore={toMore} panel={browsing ? undefined : problemsSeen} />
        <div
          className={
            !inspecting ? "workspace no-inspector" : running ? "workspace run" : "workspace"
          }
        >
          <div className="center" inert={browsing}>
            {store ? (
              <RunMarksContext value={marks}>
                <Center
                  store={store}
                  part={open?.part ?? 0}
                  parts={parts}
                  onPart={(at) => open && showPart(open, at)}
                  tab={tab}
                  setTab={setTab}
                  kinds={kinds}
                  catalog={catalog}
                  going={
                    <RunGoing
                      session={runs}
                      onShow={() => {
                        setTab("graph");
                        setSide("run");
                        if (!panels.inspector) togglePanel("inspector");
                      }}
                    />
                  }
                  messages={said}
                  onProblemsSeen={setProblemsSeen}
                  checkedFor={
                    engine === catalog.engine?.current
                      ? undefined
                      : engines.find((e) => e.version === engine)
                  }
                  versions={
                    open && contract && listing ? (
                      <VersionsView
                        reader={reader}
                        source={source}
                        contract={contract}
                        listing={listing}
                        open={open}
                        read={read}
                        folder={entry?.folder ?? open.folder ?? null}
                        part={part?.id}
                        drafts={drafts}
                        onDialog={setDialog}
                        onOpen={openChoice}
                        sinceNow={sinceNow}
                        onNew={addNew}
                        onNote={(kind, text) => say("versions", kind, text)}
                      />
                    ) : null
                  }
                />
              </RunMarksContext>
            ) : switching?.to ? (
              <div className="center-empty" role="status" data-testid="switching">
                <p className="muted">Switching to {switching.to}…</p>
              </div>
            ) : (
              <div className="center-empty">
                {listFailed ? (
                  <div className="empty-card" data-testid="unlisted">
                    <h2>No flows to show</h2>
                    <p className="muted">
                      The flows folder cannot be read now. Choose another in the settings, or fix it
                      and choose it again.
                    </p>
                    <button type="button" onClick={() => openSettings(true)}>
                      Open settings
                    </button>
                  </div>
                ) : checkout ? (
                  <div className="empty-card">
                    <h2>{`Pick a ${source.words.file}`}</h2>
                    <p className="muted">
                      {`Choose a ${source.words.file} on the left to see its graph and JSON. They are read from ${listing?.place.folders.join(" and ")}.`}
                    </p>
                  </div>
                ) : !canReadFlows && settings && !host.github ? (
                  <div className="empty-card" data-testid="flows-from-github">
                    <h2>Flows from GitHub</h2>
                    {/* Sign-in and the editor's own copy of the flows go here. */}
                    <p className="muted">
                      Sign in with GitHub to get the flows. The editor keeps its own copy of them.
                    </p>
                    <button
                      type="button"
                      className="link"
                      onClick={() => openSettings(true)}
                      data-testid="own-folders-open"
                    >
                      Use your own folders…
                    </button>
                  </div>
                ) : (
                  <div />
                )}
                <MessageList messages={said} />
              </div>
            )}
          </div>
          <div
            className="inspector-slot"
            id="inspector"
            data-testid="inspector-panel"
            hidden={!inspecting}
            inert={browsing}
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
                        product,
                        ...asRun(open),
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
              <Inspector
                // Another flow's boxes are others, so none keeps what was typed here.
                key={`${store.uid}:${open?.part}`}
                store={store}
                catalog={catalog}
                flowIds={source.callsFlows ? entries.map((e) => e.id) : []}
                readParams={readParams}
              />
            ) : (
              <aside className="inspector">
                <div className="empty">Nothing selected.</div>
              </aside>
            )}
          </div>
          {browsing && !switching?.to ? (
            <ActionsView
              key={sourceId}
              reader={reader}
              source={source}
              catalog={catalog}
              contract={contract}
              listing={listing}
              headings={headings}
              loading={loading}
              product={product}
              drafts={drafts}
              store={store}
              flow={now?.graph?.title || part?.title || open?.flowId || ""}
              kinds={kinds}
              place={places[sourceId] ?? START}
              onPlace={(place) => setPlaces((p) => ({ ...p, [sourceId]: place }))}
              onAdded={() => {
                setBrowsing(false);
                if (tab === "versions") setTab("graph");
              }}
              onOpen={openUse}
              onReadAgain={() => setListTick((n) => n + 1)}
              onClose={() => setBrowsing(false)}
            />
          ) : null}
        </div>
      </div>
      {dupOpen && store ? (
        <DuplicateDialog
          inert={question !== null}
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
      {settingsDialog}
      {detailsDialog}
      {publishDialog(toPublish)}
      {dialog}
      {release.warning && host.release ? (
        <FirstRunNote
          system={host.release.system}
          onClose={release.closeWarning}
          onAbout={() => {
            release.closeWarning();
            openSettings(false);
          }}
        />
      ) : null}
      {question ? <QuestionDialog key={question.id} question={question} /> : null}
    </div>
  );
}

function Center(props: {
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>;
  /** The flow of the file that is shown. */
  part: number;
  /** The flows the file holds, when it holds several. */
  parts: FilePart[];
  onPart: (part: number) => void;
  tab: Tab;
  setTab: (t: Tab) => void;
  kinds: NodeKind[];
  catalog: ActionCatalog;
  versions: ReactNode;
  /** What the window has to say: the first is above the work, the others in the problems list. */
  messages: readonly Message[];
  /** The engine flows are checked for, when it is not the one in use today. */
  checkedFor?: EngineChoice;
  /** The run that is going, for where the Run panel is not there. */
  going: ReactNode;
  /** Whether the head of the problems list is in view, or there at all. */
  onProblemsSeen: (seen: "seen" | "away" | undefined) => void;
}) {
  const { store, tab, setTab } = props;
  const state = useEditorState(store);
  /** The view the person panned or zoomed to, until another flow opens or they ask for a fit. */
  const held = useRef<View | null>(null);
  const [fit, setFit] = useState(0);
  /** A step is being added: the panel for it lies over the graph. */
  const [adding, setAdding] = useState(false);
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
        {tab === "graph" || tab === "split" ? <SimulatedBadge /> : null}
        <span className="spacer" />
        {tab === "versions" ? props.going : null}
        {tab === "graph" || tab === "split" ? (
          <ZoomControls held={held} onFit={() => setFit((n) => n + 1)} />
        ) : null}
        {tab === "versions" ? null : (
          <AddStep
            kinds={props.kinds}
            source={store.source}
            catalog={props.catalog}
            onAction={(entry) => addAction(store, props.catalog, entry)}
            onAdd={(k) => store.addStep(k)}
            onOpen={setAdding}
            disabled={
              !store.editor ||
              state.doc === null ||
              state.stale ||
              state.readOnly !== null ||
              state.locked !== null
            }
          />
        )}
      </div>
      {tab === "versions" ? (
        <>
          {props.versions}
          <MessageList messages={props.messages} />
        </>
      ) : (
        <>
          <div className={`views ${tab}`} inert={adding}>
            {tab !== "json" ? (
              <GraphView
                store={store}
                catalog={props.catalog}
                held={held}
                fit={fit}
                flow={shown.current}
              />
            ) : null}
            {tab !== "graph" ? <JsonView store={store} /> : null}
          </div>
          <IssuesPanel
            inert={adding}
            issues={state.issues}
            graph={state.graph}
            stale={state.stale}
            parts={props.parts}
            messages={props.messages}
            checkedFor={props.checkedFor}
            onSeen={props.onProblemsSeen}
            onPick={(issue) => {
              const at = partOf(props.parts, issue);
              if (at >= 0) props.onPart(at);
              store.revealIssue(issue);
              if (tab === "graph") setTab("split");
            }}
          />
        </>
      )}
    </ReactFlowProvider>
  );
}
