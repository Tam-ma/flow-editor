/** The publish under way: it goes on while its dialog is closed. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { failure } from "../host.ts";
import type {
  DeployAnswer,
  PublishFailure,
  PublishHost,
  PublishPlan,
  PublishRequest,
  PublishState,
} from "./host.ts";
import {
  type PublishedVersion,
  type PublishProgress,
  readProgress,
  runKey,
  runToAsk,
} from "./progress.ts";

export interface PublishJob {
  /** What is published, the one that names the pull request first. */
  versions: PublishedVersion[];
  state: PublishState;
  /** A yes or a cancel is on its way to the host. */
  telling: boolean;
  /** Why the host did not take it. */
  refused: string | null;
}

/** How long to wait between two looks at what the host is doing. */
const PAUSE_MS = 500;

const failed = (message: string): PublishFailure => ({
  state: "failed",
  step: "tools",
  message,
  missing: [],
  report: null,
  log: [],
});

const isOver = (s: PublishState) => s.state !== "working" && s.state !== "confirm";

/** The version a file of the flows repository is. */
function versionOf(file: string): PublishedVersion {
  const parts = file.split("/");
  const version = (parts.pop() ?? "").replace(/\.json$/, "");
  const id = parts.pop() ?? "";
  return { folder: parts.join("/"), id, version, file };
}

export class PublishSession {
  private job: (PublishJob & { id: number | null }) | null = null;
  /** What earlier publishes left in the repository. */
  private left: PublishPlan[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(readonly host: PublishHost) {}

  readonly subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => {
      this.listeners.delete(f);
    };
  };
  readonly getState = (): PublishJob | null => this.job;
  readonly getLeft = (): PublishPlan[] => this.left;

  private tellAll() {
    for (const f of this.listeners) f();
  }

  /** Looks for what was left, at the start and after each publish. */
  async lookForLeft() {
    try {
      this.left = await this.host.unfinished();
    } catch {
      // The next look may tell.
      return;
    }
    this.tellAll();
  }

  private set(change: Partial<PublishJob & { id: number | null }>) {
    if (!this.job) return;
    this.job = { ...this.job, ...change };
    this.tellAll();
  }

  start(checkout: string, request: PublishRequest, versions: PublishedVersion[]) {
    return this.begin(versions, () => this.host.start(checkout, request));
  }

  /** Opens the pull request of what was left, after another yes, or removes its branch. */
  finish(left: PublishPlan, how: "open" | "remove") {
    this.clear();
    return this.begin(left.files.map(versionOf), () => this.host.finish(left.commit, how));
  }

  private async begin(versions: PublishedVersion[], start: () => Promise<number>) {
    if (this.job && !isOver(this.job.state)) return;
    this.job = {
      id: null,
      versions,
      state: { state: "working", step: "tools", said: null },
      telling: false,
      refused: null,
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
      this.set({ state: failed(failure(e)), telling: false });
    }
  }
  private stopping = false;

  /** Looks again and again until it is over, or waits for the person. */
  private async follow(id: number) {
    while (this.job?.id === id) {
      let state: PublishState;
      try {
        state = await this.host.read(id);
      } catch (e) {
        state = failed(failure(e));
      }
      if (this.job?.id !== id) return;
      this.set({ state });
      if (isOver(state)) await this.lookForLeft();
      if (state.state !== "working") return;
      await new Promise((r) => setTimeout(r, this.host.pauseMs ?? PAUSE_MS));
    }
  }

  private async tell(what: (id: number) => Promise<void>) {
    const id = this.job?.id;
    if (id == null || this.job?.telling) return;
    this.set({ telling: true, refused: null });
    try {
      await what(id);
    } catch (e) {
      this.set({ refused: failure(e) });
    }
    this.set({ telling: false });
    await this.follow(id);
  }

  /** The person's yes to the plan shown. */
  confirm(): Promise<void> {
    const state = this.job?.state;
    if (state?.state !== "confirm") return Promise.resolve();
    return this.tell((id) => this.host.confirm(id, state.plan.ask));
  }

  cancel(): Promise<void> {
    if (this.job && this.job.id === null && !isOver(this.job.state)) {
      this.stopping = true;
      this.set({ telling: true });
      return Promise.resolve();
    }
    return this.tell((id) => this.host.cancel(id));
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
  const key = JSON.stringify(versions);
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
