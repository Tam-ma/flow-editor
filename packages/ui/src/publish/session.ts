/** The publish under way: it goes on while its dialog is closed. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { failure, HostError } from "../host.ts";
import type {
  DeployAnswer,
  MergeOrder,
  PublishFailure,
  PublishFate,
  PublishHost,
  PublishMerge,
  PublishPlan,
  PublishRequest,
  PublishState,
  ReviewAnswers,
  ReviewFinding,
} from "./host.ts";
import {
  type PublishedVersion,
  type PublishProgress,
  readProgress,
  runKey,
  runToAsk,
} from "./progress.ts";

/** A version on its way, as it is told to the person. */
export interface JobVersion extends PublishedVersion {
  title?: string;
  note?: string;
  /** What changed since the version before it. */
  changes?: string[];
  /** The text that was sent off. */
  text?: string;
}

/** What the last review found in a file, and the text that it read. */
export interface FoundIn {
  text: string;
  findings: ReviewFinding[];
}

export interface PublishJob {
  /** What is published, the one that names the pull request first. */
  versions: JobVersion[];
  state: PublishState;
  /** A yes or a cancel is on its way to the host. */
  telling: boolean;
  /** Why the host did not take it. */
  refused: string | null;
  /** Why the host does not say now how it stands. It is asked again. */
  unread: string | null;
  /** The person's yes went to the host, so there may be a pull request until the host says more. */
  sent: boolean;
  /** The flows checkout and the source it was started from, when it was started here. */
  from: { checkout: string; source: string | null } | null;
  /** It clears up what an earlier publish left. */
  finishes: boolean;
}

/** How long to wait between two looks at what the host is doing. */
const PAUSE_MS = 500;
/** And at what it knows of the merges: it asks GitHub in its own time. */
const MERGES_MS = 2000;

const failed = (message: string, fate: PublishFate): PublishFailure => ({
  state: "failed",
  step: "tools",
  message,
  fate,
  missing: [],
  report: null,
  log: [],
});

/** What is known of the pull request when the host knows nothing of the publish any more. */
const fateOf = ({ finishes, sent, state }: PublishJob): PublishFate =>
  finishes ||
  sent ||
  (state.state === "working" && (state.step === "push" || state.step === "open"))
    ? "unknown"
    : "not-opened";

const isOver = (s: PublishState) => s.state !== "working" && s.state !== "confirm";

/** The version a file of the flows repository is. */
export function versionOf(file: string): PublishedVersion {
  const parts = file.split("/");
  const version = (parts.pop() ?? "").replace(/\.json$/, "");
  const id = parts.pop() ?? "";
  return { folder: parts.join("/"), id, version, file };
}

export class PublishSession {
  private job: (PublishJob & { id: number | null }) | null = null;
  /** What earlier publishes left in the repository. */
  private left: PublishPlan[] = [];
  /** What was published, and how far each has come. */
  private merges: PublishMerge[] = [];
  /** What is still to be fixed, or to be known, by file. */
  private found: ReadonlyMap<string, FoundIn> = new Map();
  private readonly listeners = new Set<() => void>();
  /** Publishes asked for and not yet made into a request: the draft saves and checks first. */
  private preparations = 0;

  constructor(readonly host: PublishHost) {}

  /**
   * A publish is asked for: held as being prepared until what is given back is called, once.
   * The draft holds it from the yes until it has asked {@link start}.
   */
  prepare(): () => void {
    let held = true;
    this.preparations++;
    this.tellAll();
    return () => {
      if (!held) return;
      held = false;
      this.preparations--;
      this.tellAll();
    };
  }

  /**
   * Whether a publish is asked for that the host does not have yet: one being prepared, or
   * started and without its number. A restart then would lose it, and what was written for it.
   */
  readonly preparing = (): boolean =>
    this.preparations > 0 || (this.job !== null && this.job.id === null && !isOver(this.job.state));

  readonly subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => {
      this.listeners.delete(f);
    };
  };
  readonly getState = (): PublishJob | null => this.job;
  readonly getLeft = (): PublishPlan[] => this.left;
  readonly getMerges = (): PublishMerge[] => this.merges;

  readonly getFound = (): ReadonlyMap<string, FoundIn> => this.found;

  private tellAll() {
    for (const f of this.listeners) f();
  }

  /** Reads both again: another editor may have changed them. */
  async refresh() {
    await Promise.all([this.lookForLeft(), this.lookAtMerges()]);
  }

  /** Looks for what earlier publishes left. */
  async lookForLeft() {
    try {
      this.left = await this.host.unfinished();
    } catch {
      // The next look may tell.
      return;
    }
    this.tellAll();
  }

  /** Asks the host how far the merges have come; it goes on with them by itself. */
  async lookAtMerges() {
    try {
      this.merges = await this.host.merges();
    } catch {
      return;
    }
    this.tellAll();
  }

  /** Why the host did not take it, or null. */
  tellMerge(pull: number, how: MergeOrder): Promise<string | null> {
    return this.order(() => this.host.tellMerge(pull, how));
  }

  /** Forgets on this computer what was left, as it was shown. Why that was not done, or null. */
  forget({ commit, mark }: PublishPlan): Promise<string | null> {
    return this.order(() => this.host.forget(commit, mark ?? ""));
  }

  private async order(what: () => Promise<void>): Promise<string | null> {
    let refused: string | null = null;
    try {
      await what();
    } catch (e) {
      refused = failure(e);
    }
    await this.refresh();
    return refused;
  }

  private set(change: Partial<PublishJob & { id: number | null }>) {
    if (!this.job) return;
    this.job = { ...this.job, ...change };
    this.tellAll();
  }

  start(
    checkout: string,
    request: PublishRequest | Promise<PublishRequest>,
    versions: JobVersion[],
    source: string | null = null,
  ) {
    const from = { checkout, source };
    return this.begin(versions, async () => this.host.start(checkout, await request), from);
  }

  /** Follows the pull request of what was left, or takes its branch back when none was asked for. */
  finish(left: PublishPlan) {
    this.clear();
    return this.begin(left.files.map(versionOf), () => this.host.finish(left.commit), null, true);
  }

  private async begin(
    versions: JobVersion[],
    start: () => Promise<number>,
    from: PublishJob["from"] = null,
    finishes = false,
  ) {
    if (this.job && !isOver(this.job.state)) return;
    this.job = {
      id: null,
      from,
      finishes,
      versions,
      state: { state: "working", step: "tools", said: null },
      telling: false,
      refused: null,
      unread: null,
      sent: false,
    };
    this.stopping = false;
    this.set({});
    try {
      const id = await start();
      this.set({ id, telling: false });
      // It was cancelled before it had a number to be cancelled by.
      if (this.stopping) await this.cancel();
      else await this.follow(id);
    } catch (e) {
      const fate = finishes ? "unknown" : "not-opened";
      this.set({ state: failed(failure(e), fate), telling: false });
      await this.refresh();
    }
  }
  private stopping = false;

  /**
   * Looks again and again until it is over, or waits for the person. A look that fails says nothing
   * of the publish, which goes on in the host: the same one is asked for again.
   */
  private async follow(id: number) {
    while (this.job?.id === id) {
      let state: PublishState | null = null;
      let unread: string | null = null;
      try {
        state = await this.host.read(id);
      } catch (e) {
        // The host is there, and knows nothing of it any more.
        const gone = e instanceof HostError && e.kind === "missing";
        if (gone) state = failed(failure(e), fateOf(this.job));
        else unread = failure(e);
      }
      if (this.job?.id !== id) return;
      if (state) {
        this.keepFound(state);
        // It asks again, so nothing was sent with the last yes.
        const sent = this.job.sent && state.state !== "confirm";
        this.set({ state, unread, sent });
        if (isOver(state)) await this.refresh();
        if (state.state !== "working") return;
      } else this.set({ unread });
      await new Promise((r) => setTimeout(r, this.host.pauseMs ?? PAUSE_MS));
    }
  }

  /**
   * What a review found is told beside the steps, until the next one, or until a pull request is
   * known to have been opened with what was reviewed.
   */
  private keepFound(state: PublishState) {
    const review = state.state === "confirm" && !state.plan.pushed ? state.plan.review : null;
    const done = state.state === "opened" && state.opened === "reviewed";
    if (!done && (!review || review.why !== null)) return;
    const found = new Map(this.found);
    for (const { file, text } of this.job?.versions ?? []) {
      const findings = review?.findings.filter((f) => f.file === file) ?? [];
      if (text !== undefined && findings.length) found.set(file, { text, findings });
      else found.delete(file);
    }
    this.found = found;
  }

  private async tell(what: (id: number) => Promise<void>) {
    const id = this.job?.id;
    if (id == null || this.job?.telling) return;
    this.set({ telling: true, refused: null });
    try {
      await what(id);
    } catch (e) {
      this.set({ refused: failure(e) });
      await this.refresh();
    }
    this.set({ telling: false });
    await this.follow(id);
  }

  /** The person's yes to the plan shown, with what they say of its review. */
  confirm(answers: ReviewAnswers): Promise<void> {
    return this.reply(async (id, ask) => {
      // Before it goes: its answer may be what is lost.
      this.set({ sent: true });
      await this.host.confirm(id, ask, answers);
      this.set({ state: { state: "working", step: "push", said: null } });
    });
  }

  /** Has the plan shown reviewed again, by this agent. */
  review(agent: string): Promise<void> {
    return this.reply((id, ask) => this.host.review(id, ask, agent));
  }

  private reply(what: (id: number, ask: number) => Promise<void>): Promise<void> {
    const state = this.job?.state;
    if (state?.state !== "confirm") return Promise.resolve();
    return this.tell((id) => what(id, state.plan.ask));
  }

  cancel(): Promise<void> {
    if (this.job && this.job.id === null && !isOver(this.job.state)) {
      this.stopping = true;
      this.set({ telling: true });
      return Promise.resolve();
    }
    return this.tell((id) => this.host.cancel(id));
  }

  /** Ends it at the question, to change something first. */
  async giveUp() {
    await this.cancel();
    this.clear();
  }

  /** Forgets one that is over. */
  clear() {
    if (!this.job || !isOver(this.job.state)) return;
    this.job = null;
    this.tellAll();
  }
}

export const usePublishJob = (session: PublishSession) =>
  useSyncExternalStore(session.subscribe, session.getState, session.getState);

export const useLeft = (session: PublishSession) =>
  useSyncExternalStore(session.subscribe, session.getLeft, session.getLeft);

const goesOn = (m: PublishMerge) => m.stage === "waiting";

/**
 * The merges, looked at again and again while one goes on and this is shown. Whenever the person
 * comes back to this window, what was left is read again too: another editor may have changed it.
 */
export function useMerges(session: PublishSession): PublishMerge[] {
  const merges = useSyncExternalStore(session.subscribe, session.getMerges, session.getMerges);
  useEffect(() => {
    const look = () => void session.refresh();
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [session]);
  const going = merges.some(goesOn);
  useEffect(() => {
    if (!going) return;
    const every = session.host.pauseMs ?? MERGES_MS;
    const timer = setInterval(() => void session.lookAtMerges(), every);
    return () => clearInterval(timer);
  }, [session, going]);
  return merges;
}

export const useFound = (session: PublishSession) =>
  useSyncExternalStore(session.subscribe, session.getFound, session.getFound);

/** How often GitHub is asked, while something can still change. */
export const EVERY_MS = { open: 60_000, deploying: 20_000 };

export interface Looked {
  progress: PublishProgress | null;
  error: string | null;
  looking: boolean;
  /** When GitHub last answered. */
  at: Date | null;
  again(): void;
}

/**
 * What became of some versions, the first of which names the pull request. GitHub is asked now
 * and, with `follow`, again while something can change and this is shown.
 */
export function useProgress(
  host: PublishHost,
  versions: readonly PublishedVersion[],
  follow: boolean,
): Looked {
  const [state, setState] = useState<Omit<Looked, "again">>({
    progress: null,
    error: null,
    looking: true,
    at: null,
  });
  const places = versions.map(({ folder, id, version, file }) => ({ folder, id, version, file }));
  const key = JSON.stringify(places);
  const look = useRef<() => void>(() => {});
  useEffect(() => {
    const versions = JSON.parse(key) as PublishedVersion[];
    const [first] = versions;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    /** The reports of the runs that have ended, by run and attempt. */
    const reports = new Map<string, string>();
    const keys = new Map<string, string>();
    const deployOf = async (commit: string): Promise<DeployAnswer> => {
      const deploy = await host.deploy(commit, keys.get(commit) ?? null);
      const key = runKey(deploy.run);
      if (deploy.report === null) return { ...deploy, report: reports.get(key) ?? null };
      reports.set(key, deploy.report);
      keys.set(commit, key);
      return deploy;
    };
    setState({ progress: null, error: null, looking: true, at: null });
    const now = async () => {
      if (busy || !first) return;
      clearTimeout(timer);
      busy = true;
      setState((s) => ({ ...s, looking: true }));
      let next: number | null = EVERY_MS.open;
      try {
        const answer = await host.progress(first.folder, first.id, first.version, first.file);
        const deploys = new Map<string, DeployAnswer>();
        for (let commit = runToAsk(versions, answer, deploys); commit && live; ) {
          deploys.set(commit, await deployOf(commit));
          commit = runToAsk(versions, answer, deploys);
        }
        const progress = readProgress(versions, answer, deploys);
        next = progress.settled ? null : deploys.size ? EVERY_MS.deploying : EVERY_MS.open;
        if (live) setState({ progress, error: null, looking: false, at: new Date() });
      } catch (e) {
        if (live) setState((s) => ({ ...s, error: failure(e), looking: false }));
      }
      busy = false;
      if (live && follow && next !== null) timer = setTimeout(wait, next);
    };
    // Nobody looks at a window that is hidden.
    const wait = () => {
      if (document.hidden) timer = setTimeout(wait, EVERY_MS.deploying);
      else void now();
    };
    look.current = () => void now();
    void now();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [host, key, follow]);
  const again = useCallback(() => look.current(), []);
  return { ...state, again };
}
