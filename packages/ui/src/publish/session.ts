/** The publish under way: it goes on while its dialog is closed. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { failure } from "../host.ts";
import type {
  DeployAnswer,
  PublishFailure,
  PublishHost,
  PublishRequest,
  PublishState,
} from "./host.ts";
import { type PublishedVersion, type PublishProgress, readProgress, readPull } from "./progress.ts";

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

export class PublishSession {
  private job: (PublishJob & { id: number | null }) | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(readonly host: PublishHost) {}

  readonly subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => {
      this.listeners.delete(f);
    };
  };
  readonly getState = (): PublishJob | null => this.job;

  private set(change: Partial<PublishJob & { id: number | null }>) {
    if (!this.job) return;
    this.job = { ...this.job, ...change };
    for (const f of this.listeners) f();
  }

  async start(checkout: string, request: PublishRequest, versions: PublishedVersion[]) {
    if (this.job && !isOver(this.job.state)) return;
    this.job = {
      id: null,
      versions,
      state: { state: "working", step: "tools", said: null },
      telling: false,
      refused: null,
    };
    this.set({});
    try {
      const id = await this.host.start(checkout, request);
      this.set({ id });
      await this.follow(id);
    } catch (e) {
      this.set({ state: failed(failure(e)) });
    }
  }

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
    return this.tell((id) => this.host.confirm(id, state.plan.commit));
  }

  cancel(): Promise<void> {
    return this.tell((id) => this.host.cancel(id));
  }

  /** Forgets one that is over. */
  clear() {
    if (!this.job || !isOver(this.job.state)) return;
    this.job = null;
    for (const f of this.listeners) f();
  }
}

export const usePublishJob = (session: PublishSession) =>
  useSyncExternalStore(session.subscribe, session.getState, session.getState);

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
    /** The deploy of a commit that has ended: it is not asked for again. */
    let ended: { commit: string; deploy: DeployAnswer } | null = null;
    setState({ progress: null, error: null, looking: true, at: null });
    const now = async () => {
      if (busy || !first) return;
      clearTimeout(timer);
      busy = true;
      setState((s) => ({ ...s, looking: true }));
      let next: number | null = EVERY_MS.open;
      try {
        const answer = await host.progress(first.folder, first.id, first.version);
        const commit = readPull(answer)?.commit;
        let deploy: DeployAnswer | null = null;
        if (commit && live) {
          deploy = ended?.commit === commit ? ended.deploy : await host.deploy(commit);
          if (deploy.run?.status === "completed") ended = { commit, deploy };
        }
        const progress = readProgress(versions, answer, deploy);
        next = progress.settled ? null : commit ? EVERY_MS.deploying : EVERY_MS.open;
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
