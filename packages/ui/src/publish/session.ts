/** The publish under way: it goes on while its dialog is closed. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { failure, HostError } from "../host.ts";
import type {
  DeployAnswer,
  PublishFailure,
  PublishFate,
  PublishHost,
  PublishNote,
  PublishRequest,
  PublishState,
  PublishStep,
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
}

/** How long to wait between two looks at what the host is doing. */
const PAUSE_MS = 500;
const failed = (
  message: string,
  fate: PublishFate,
  step: PublishStep = "tools",
): PublishFailure => ({
  state: "failed",
  step,
  message,
  fate,
  missing: [],
  report: null,
  log: [],
});

/** What is known of the pull request when the host knows nothing of the publish any more. */
const fateOf = ({ sent, state }: PublishJob): PublishFate =>
  sent || (state.state === "working" && (state.step === "push" || state.step === "open"))
    ? "unknown"
    : "not-opened";

/** The last step that is known of one: the question comes after the review. */
const stepOf = ({ state }: PublishJob): PublishStep =>
  state.state === "working" ? state.step : "review";

const isOver = (s: PublishState) => s.state !== "working" && s.state !== "confirm";

/** The version a file of the flows repository is. */
export function versionOf(file: string): PublishedVersion {
  const parts = file.split("/");
  const version = (parts.pop() ?? "").replace(/\.json$/, "");
  const id = parts.pop() ?? "";
  return { folder: parts.join("/"), id, version, file };
}

/** Whether a note has this version in it. */
export const isIn = (note: PublishNote, v: Omit<PublishedVersion, "file">) =>
  note.versions.some((n) => n.folder === v.folder && n.id === v.id && n.version === v.version);

/** A number that no other publish has, also none from before the window was loaded again. */
function newId(): number {
  const [high = 0, low = 0] = crypto.getRandomValues(new Uint32Array(2));
  // As many bits as a number holds exactly.
  return (high % 2 ** 21) * 2 ** 32 + low;
}

export class PublishSession {
  private job: (PublishJob & { id: number | null }) | null = null;
  /** The notes of earlier publishes. */
  private left: PublishNote[] = [];
  /** How many times they were asked for: only the answer to the last one counts. */
  private looks = 0;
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
   * started and not answered. A restart then would lose it, and what was written for it.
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
  readonly getLeft = (): PublishNote[] => this.left;

  readonly getFound = (): ReadonlyMap<string, FoundIn> => this.found;

  private tellAll() {
    for (const f of this.listeners) f();
  }

  /** Reads the notes again: another editor may have changed them. */
  async refresh() {
    const my = ++this.looks;
    try {
      const left = await this.host.unfinished();
      if (my !== this.looks) return;
      this.left = left;
    } catch {
      // The next look may tell.
      return;
    }
    this.tellAll();
  }

  /**
   * Forgets a note on this computer, as it was shown, and calls `done` before it is seen to be
   * gone. What can never be read as a note is set aside instead. Why that was not done, or null.
   */
  async forget(
    { place, name, mark, broken }: PublishNote,
    done: () => void,
  ): Promise<string | null> {
    let refused: string | null = null;
    try {
      if (broken === "no-note") await this.host.setAside(name);
      else await this.host.forget(place, name, mark ?? "");
      done();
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

  async start(
    checkout: string,
    request: PublishRequest | Promise<PublishRequest>,
    versions: JobVersion[],
    source: string | null = null,
  ) {
    if (this.job && !isOver(this.job.state)) return;
    this.job = {
      id: null,
      from: { checkout, source },
      versions,
      state: { state: "working", step: "tools", said: null },
      telling: false,
      refused: null,
      unread: null,
      sent: false,
    };
    this.stopping = false;
    this.set({});
    const id = newId();
    let asked = false;
    try {
      const all = await request;
      asked = true;
      await this.host.start(id, checkout, all);
    } catch (e) {
      const kind = asked && e instanceof HostError ? e.kind : "io";
      // Its answer may be all that was lost: then the host knows this very one.
      if (!asked || kind !== "io" || (await this.isUnknown(id))) {
        const fate = kind === "held" ? "held" : "not-opened";
        this.set({ state: { ...failed(failure(e), fate), refused: true }, telling: false });
        await this.refresh();
        return;
      }
    }
    this.set({ id, telling: false });
    // It was cancelled before the host had it.
    if (this.stopping) await this.cancel();
    else await this.follow(id);
  }
  private stopping = false;

  /** Whether the host says that it knows nothing of this publish. */
  private isUnknown(id: number): Promise<boolean> {
    return this.host.read(id).then(
      () => false,
      (e) => e instanceof HostError && e.kind === "missing",
    );
  }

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
        if (gone) {
          state = { ...failed(failure(e), fateOf(this.job), stepOf(this.job)), lost: true };
        } else unread = failure(e);
      }
      if (this.job?.id !== id) return;
      if (state) {
        this.keepFound(state);
        // It asks again, so nothing was sent with the last yes.
        const sent = this.job.sent && state.state !== "confirm";
        // An answer that was lost holds what else is told until now.
        const telling = this.job.telling && this.job.unread === null;
        this.set({ state, unread, sent, telling });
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
    const review = state.state === "confirm" ? state.plan.review : null;
    const done = state.state === "opened" && state.contents === "reviewed" && !state.stranger;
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
      if (this.job?.id !== id) return;
      this.set({ telling: false });
    } catch (e) {
      // It may be over and closed by now, and what is shown another one.
      if (this.job?.id !== id) return;
      // The host refuses in its own words. Else the answer was lost, and it may be done all the same:
      // what the host says next tells.
      const no = e instanceof HostError && e.kind !== "io";
      this.set(no ? { refused: failure(e), telling: false } : { unread: failure(e) });
      await this.refresh();
    }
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
    const id = this.job?.id;
    await this.cancel();
    if (this.job?.id === id) this.clear();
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

/** The notes, read again whenever the person comes back: another editor may have changed them. */
export function useLeft(session: PublishSession): PublishNote[] {
  useEffect(() => {
    const look = () => void session.refresh();
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [session]);
  return useSyncExternalStore(session.subscribe, session.getLeft, session.getLeft);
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
