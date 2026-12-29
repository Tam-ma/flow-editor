/** The publish under way: it goes on while its dialog is closed. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { failure, HostError } from "../host.ts";
import type {
  DeployAnswer,
  OpenPoint,
  PublishFailure,
  PublishFate,
  PublishHost,
  PublishNote,
  PublishNotes,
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

/** What must still be fixed, whatever it was published with, as it was last read. */
export interface Points {
  all: readonly OpenPoint[];
  /** The last look failed: there may be others by now. */
  unread: boolean;
}

/** What the last review found in a file, and the text that it read. */
export interface FoundIn {
  text: string;
  findings: ReviewFinding[];
}

export interface PublishJob {
  /** Its number, which its own note has too. */
  id: string;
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
  /** The host goes on as if it had not been told, so it may be told to end, once more too. */
  still: boolean;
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

/** The last step that is known of one: at the question it is prepared. */
const stepOf = ({ state }: PublishJob): PublishStep =>
  state.state === "working" ? state.step : "prepare";

/** What is asked for, or an error when that takes too long: to look again does no harm. */
const inTime = <T>(look: Promise<T>): Promise<T> =>
  new Promise((done, no) => {
    const late = setTimeout(() => no(new Error("It does not answer")), LOOK_MS);
    look.then(done, no).finally(() => clearTimeout(late));
  });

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

/** Whether nothing can be published because of what a note, or what is in place of one, may be. */
export const blocks = (note: PublishNote) =>
  note.broken === "no-note" ||
  note.id === "" ||
  (note.place === "unfinished" && note.broken !== null);

/**
 * Whether the publish of a note may still go on. How it ended is known of others, also while nobody
 * can say who publishes.
 */
export const mayGoOn = (n: PublishNote) =>
  n.busy !== null && n.broken === null && n.never === null && n.pull === null;

/** A look that takes longer than this says nothing, and the next one is made. */
export const LOOK_MS = 10_000;

/** What the host was told and has not answered, or whose answer was lost. */
interface Told {
  start?: boolean;
  cancel?: boolean;
  /** The question that it answers, or ends. */
  ask?: number;
  /** With a cancel, what the question was answered with before: that stands when it is refused. */
  before?: Told | null;
}

/** Something that is read from the host again and again, until an answer was taken. */
class Reading<T> {
  /** The one under way, and whether it was asked for since that began. */
  private reading: Promise<void> | null = null;
  private again = false;
  private next: ReturnType<typeof setTimeout> | undefined;
  /** How many times the host was asked, and the last time that its answer was taken. */
  private looks = 0;
  private taken = 0;
  /** The first time that belongs to the last request: an answer to one before is not one to it. */
  private wanted = 0;
  /** How many changes there were that an answer from before may not have. */
  private changes = 0;

  /**
   * `take` gets an answer, and whether it was asked for again since. `goesOn` says whether to look
   * once more, with an answer to the last request or without.
   */
  constructor(
    private readonly ask: () => Promise<T>,
    private readonly take: (answer: T, again: boolean) => void,
    private readonly goesOn: (known: boolean) => boolean,
    private readonly pauseMs: () => number,
  ) {}

  /** What was asked for before is not taken any more. */
  change() {
    this.changes++;
  }

  /** Reads it again. Whoever waits for that does not wait for good. */
  async refresh() {
    this.wanted = this.looks + 1;
    await this.start();
  }

  private async start() {
    clearTimeout(this.next);
    this.again = true;
    this.reading ??= this.read().finally(() => {
      this.reading = null;
      if (this.again) void this.start();
    });
    await inTime(this.reading).catch(() => {});
  }

  private async read() {
    while (this.again) {
      this.again = false;
      // One that is not answered in time may be lost. It still counts when it comes before the next.
      await inTime(this.look()).catch(() => {});
    }
    const known = this.taken >= this.wanted;
    if (this.goesOn(known)) this.next = setTimeout(() => void this.start(), this.pauseMs());
  }

  /** One look. Its answer goes when a later one was there before it. */
  private async look() {
    const my = ++this.looks;
    const { changes } = this;
    const answer = await this.ask();
    if (my < this.taken || changes !== this.changes) return;
    this.taken = my;
    this.take(answer, my < this.wanted);
  }
}

export class PublishSession {
  private job: PublishJob | null = null;
  private told: Told | null = null;
  /**
   * A start that nobody knows the end of: a cancel may be told meanwhile, and get lost. Until the
   * host answers it, or tells of the publish, or takes a cancel, the publish may still begin.
   */
  private starting: Told | null = null;
  /** The host was given the request, and has said that it knows this publish. */
  private given = false;
  private known = false;
  /** The branch that the last question named. */
  private branch: string | null = null;
  /** The host took a cancel: when it knows nothing of this one, it never starts it. */
  private stopped = false;
  /** Why the start may not have reached the host. */
  private lost: { why: string } | null = null;
  /** How many times it was followed: only the last one goes on. */
  private follows = 0;
  /** The notes of publishes: those of this version, with all that holds a publish, and the rest. */
  private current: PublishNote[] = [];
  private earlier: PublishNote[] = [];
  /** Whether one of the first is not there, or can't be read, only while somebody changes it. */
  private unsure = false;
  /** Both of them. */
  private left: PublishNote[] = [];
  /**
   * Whether the host is at a publish that this window does not follow, as after it was loaded
   * again. Null when that is not known.
   */
  private busy: boolean | null = null;
  /**
   * The host may have been at one since the points were read, and it isn't known to be over; how
   * many are over. At first nobody knows: one may end after the points were read and before the
   * host says for the first time what it is at.
   */
  private wasBusy = true;
  private ended = 0;
  private readonly currentReading: Reading<PublishNotes>;
  /** On its own, since it can take long. */
  private readonly earlierReading: Reading<PublishNote[]>;
  private points: Points = { all: [], unread: false };
  private pointLooks = 0;
  /** What is still to be fixed, or to be known, by file. */
  private found: ReadonlyMap<string, FoundIn> = new Map();
  private readonly listeners = new Set<() => void>();
  /** Publishes asked for and not yet made into a request: the draft saves and checks first. */
  private preparations = 0;

  constructor(readonly host: PublishHost) {
    const pauseMs = () => host.pauseMs ?? PAUSE_MS;
    this.currentReading = new Reading(
      () => host.unfinished(),
      ({ busy, sure, notes }, again) => {
        const at = (n: PublishNote) => `${n.place} ${n.name}`;
        // One that is missing or can't be read may be written over just now: it stays as it was.
        const read = new Set(notes.filter((n) => n.broken !== "unread").map(at));
        // What is no note is not: it is gone once the person has moved it.
        const may = this.current.filter((n) => n.broken !== "no-note");
        const kept = sure ? [] : may.filter((n) => !read.has(at(n)));
        const stay = new Set(kept.map(at));
        this.unsure = !sure && (kept.length > 0 || notes.some((n) => n.broken === "unread"));
        this.current = [...notes.filter((n) => !stay.has(at(n))), ...kept];
        // What went on when it began may be over when something was told since.
        this.busy = again || this.isUnderWay() ? null : busy;
        this.wasBusy ||= busy;
        if (this.wasBusy && this.busy === false) {
          this.wasBusy = false;
          this.ended++;
        }
        this.list();
      },
      (known) => {
        const settled = known && this.busy === false && !this.unsure;
        return !settled && !this.isUnderWay();
      },
      pauseMs,
    );
    this.earlierReading = new Reading(
      () => host.earlier(),
      (notes) => {
        this.earlier = notes;
        this.list();
      },
      (known) => !known,
      pauseMs,
    );
  }

  private list() {
    this.left = [...this.current, ...this.earlier];
    this.tellAll();
  }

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
   * Whether a publish is asked for that the host does not have yet, as far as is known: one being
   * prepared, or started. A restart then would lose it, and what was written for it.
   */
  readonly preparing = (): boolean =>
    this.preparations > 0 || (this.job !== null && !this.known && !isOver(this.job.state));

  readonly subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => {
      this.listeners.delete(f);
    };
  };
  readonly getState = (): PublishJob | null => this.job;
  readonly getLeft = (): PublishNote[] => this.left;
  /** Whether a publish goes on in the host that this window does not know. */
  readonly goesOn = (): boolean => this.busy === true && this.job === null;
  /** How many publishes that this window does not follow are over. */
  readonly getEnded = (): number => this.ended;

  readonly getPoints = (): Points => this.points;

  readonly getFound = (): ReadonlyMap<string, FoundIn> => this.found;

  private tellAll() {
    for (const f of this.listeners) f();
  }

  /** Whether a publish of this window is under way: it tells of its end by itself. */
  private isUnderWay() {
    return this.job !== null && !isOver(this.job.state);
  }

  /**
   * Reads the notes again: another editor may have changed them. Those of this version are read
   * until it is over when the host is at a publish that this window does not follow, or nobody knows
   * whether it is, and until it is known of each one whether it is gone. Nobody waits for the others.
   */
  async refresh() {
    void this.earlierReading.refresh();
    await this.currentReading.refresh();
  }

  /** Reads again what must still be fixed. What was read before stays when that fails. */
  async readPoints() {
    const my = ++this.pointLooks;
    const all = await inTime(this.host.openPoints()).catch(() => null);
    if (my !== this.pointLooks) return;
    this.points = { all: all ?? this.points.all, unread: all === null };
    this.tellAll();
  }

  /**
   * Forgets a note on this computer, as it was shown, and calls `done` before it is seen to be
   * gone. Why that was not done, or null.
   */
  async forget(note: PublishNote, done: () => void): Promise<string | null> {
    const { place, id, name, mark } = note;
    try {
      await this.host.forget(place, name, mark ?? "");
    } catch (e) {
      await this.refresh();
      return failure(e);
    }
    // It is gone, whether the list can be read again or not. A list that was asked for before may
    // still have it.
    this.currentReading.change();
    this.earlierReading.change();
    const stays = (n: PublishNote) => n.place !== place || n.id !== id || n.mark !== mark;
    this.current = this.current.filter(stays);
    this.earlier = this.earlier.filter(stays);
    done();
    this.list();
    void this.refresh();
    return null;
  }

  private set(change: Partial<PublishJob>) {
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
    const id = crypto.randomUUID();
    this.job = {
      id,
      from: { checkout, source },
      versions,
      state: { state: "working", step: "tools", said: null },
      telling: false,
      refused: null,
      unread: null,
      sent: false,
      still: false,
    };
    // What was read before says nothing of the end of this one.
    this.busy = null;
    this.told = null;
    this.starting = null;
    this.lost = null;
    this.given = false;
    this.known = false;
    this.branch = null;
    this.stopped = false;
    this.follows++;
    this.set({});
    /** It may have been cancelled meanwhile, and be another one now. */
    const goesOn = () => this.job?.id === id && !isOver(this.job.state);
    let all: PublishRequest;
    try {
      all = await request;
    } catch (e) {
      if (goesOn()) await this.refuse(failure(e));
      return;
    }
    if (!goesOn()) return;
    this.given = true;
    await this.tell({ start: true }, () => this.host.start(id, checkout, all));
  }

  /** It was not started. */
  private async refuse(why: string, fate: PublishFate = "not-opened") {
    this.follows++;
    this.told = null;
    this.set({ state: { ...failed(why, fate), refused: true }, telling: false, still: false });
    await this.refresh();
  }

  private pause() {
    return new Promise<void>((r) => setTimeout(r, this.host.pauseMs ?? PAUSE_MS));
  }

  /**
   * Looks again and again until it is over, or waits for the person. A look that fails says nothing
   * of the publish, which goes on in the host: the same one is asked for again. False when another
   * one that follows took its place.
   */
  private async follow(id: string): Promise<boolean> {
    const my = ++this.follows;
    for (let looks = 0; ; looks++) {
      let state: PublishState | null = null;
      let unread: string | null = null;
      const { told, starting } = this;
      try {
        state = await inTime(this.host.read(id));
      } catch (e) {
        // The host is there, and knows nothing of it: any more, or while it still starts it.
        if (!(e instanceof HostError && e.kind === "missing")) unread = failure(e);
        else if (this.job && my === this.follows && !starting) {
          if (this.stopped) state = { state: "cancelled" };
          else if (this.lost) {
            await this.refuse(this.lost.why);
            return true;
          } else {
            const last = failed(failure(e), fateOf(this.job), stepOf(this.job));
            state = { ...last, lost: true, branch: this.branch };
          }
        }
      }
      if (!this.job || my !== this.follows) return false;
      const stands =
        this.stopped || (state?.state === "confirm" && this.told?.ask === state.plan.ask);
      if (state?.state === "confirm" && stands) {
        // It has not done yet what it was told, so the question is not asked again.
        if (looks > 0) this.set({ unread: "It has not taken the answer yet", still: true });
      } else if (state) {
        this.known = true;
        this.lost = null;
        this.starting = null;
        // It went on, so what it was told has reached it, whether that is ever answered.
        if (this.told?.start || this.told?.ask !== undefined || isOver(state)) this.told = null;
        this.keepFound(state);
        if (state.state === "confirm") this.branch = state.plan.branch;
        // It asks again, so nothing was sent with the last yes.
        const sent = this.job.sent && state.state !== "confirm";
        // What is left is a cancel that came before any question. When a look that began after it
        // finds the publish going on, it may have been lost.
        const telling = this.told !== null;
        this.set({ state, unread, sent, still: telling && told === this.told, telling });
        if (isOver(state)) {
          void this.refresh();
          return true;
        }
        if (state.state === "confirm" && !this.told) return true;
      } else {
        // A cancel can be told again also while nobody knows how far it is, or whether it begins.
        const again = told === this.told && (told ? told.cancel : starting);
        this.set(again ? { unread, still: true } : { unread });
      }
      await this.pause();
      if (my !== this.follows) return false;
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

  /**
   * Tells the host something, once, and reads on beside that when it is not answered soon: its
   * answer may never come. `done` is for one that comes before the host is seen to go on.
   */
  private async tell(told: Told, what: () => Promise<void>, done: Partial<PublishJob> = {}) {
    const id = this.job?.id;
    if (!id) return;
    // A cancel may come while an answer is on its way, which still is when the cancel is refused.
    const last = this.told?.cancel ? this.told.before : this.told;
    const before = told.cancel && last?.ask !== undefined ? last : null;
    told.before = before;
    this.told = told;
    if (told.start) this.starting = told;
    this.set({ telling: !told.start, refused: null, still: false });
    const answered = async () => {
      let looked: Promise<void> | null = null;
      try {
        await what();
        if (this.starting === told) {
          this.starting = null;
          this.known = true;
        }
        if (this.told !== told) return;
        this.known = true;
        if (told.cancel) {
          this.stopped = true;
          this.starting = null;
        }
        this.set({ ...done, telling: this.stopped });
        this.told = null;
      } catch (e) {
        // The host refuses in its own words. Else the answer was lost, and it may be done all the
        // same: what the host says next tells. The question it was about is not asked again then.
        const no = e instanceof HostError && e.kind !== "io";
        if (this.starting === told) {
          this.starting = null;
          // A cancel that was told meanwhile has nothing left to end.
          if (no) return this.refuse(failure(e), e.kind === "held" ? "held" : "not-opened");
          this.lost = { why: failure(e) };
        }
        if (this.told !== told) return;
        this.told = before ?? (no || told.ask === undefined ? null : told);
        if (!told.start)
          this.set(
            no
              ? { refused: failure(e), telling: before !== null || this.stopped }
              : { unread: failure(e) },
          );
        looked = this.refresh();
      }
      await this.follow(id);
      await looked;
    };
    const answer = answered();
    await Promise.race([answer, this.pause()]);
    if (this.told !== told || !(await this.follow(id))) await answer;
  }

  /** The person's yes to the plan shown, with what they say of its review. */
  async confirm(answers: ReviewAnswers): Promise<void> {
    const [id, ask] = this.asked();
    if (ask === null) return;
    // Before it goes: its answer may be what is lost.
    this.set({ sent: true });
    await this.tell({ ask }, () => this.host.confirm(id, ask, answers), {
      state: { state: "working", step: "prepare", said: null },
    });
  }

  /** Has the plan shown reviewed again, by this agent. */
  async review(agent: string): Promise<void> {
    const [id, ask] = this.asked();
    if (ask !== null) await this.tell({ ask }, () => this.host.review(id, ask, agent));
  }

  /** The question that waits for the person, when nothing was answered to it yet. */
  private asked(): [id: string, ask: number] | ["", null] {
    const job = this.job;
    return job?.state.state === "confirm" && !job.telling
      ? [job.id, job.state.plan.ask]
      : ["", null];
  }

  async cancel(): Promise<void> {
    const job = this.job;
    if (!job || (job.telling && !job.still) || isOver(job.state)) return;
    if (!this.given) {
      // The host was not asked for anything, and will not be.
      this.follows++;
      this.set({ state: { state: "cancelled" } });
    } else {
      const ask = job.state.state === "confirm" ? { ask: job.state.plan.ask } : {};
      await this.tell({ cancel: true, ...ask }, () => this.host.cancel(job.id));
    }
  }

  /**
   * Ends it at the question, to change something first. False when it was gone before the answer
   * came: it was given up once more then, or is another one.
   */
  async giveUp(): Promise<boolean> {
    const id = this.job?.id;
    await this.cancel();
    if (this.job?.id !== id) return false;
    this.clear();
    return true;
  }

  /** Forgets one that is over: the one that is meant, when another one may have come since. */
  clear(id = this.job?.id) {
    if (!this.job || this.job.id !== id || !isOver(this.job.state)) return;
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

/**
 * What must still be fixed, read again whenever a publish gets on or is over, also one that this
 * window does not follow, or the person comes back.
 */
export function useOpenPoints(session: PublishSession): Points {
  const now = usePublishJob(session)?.state;
  const ask = now?.state === "confirm" ? now.plan.ask : 0;
  const ended = useSyncExternalStore(session.subscribe, session.getEnded, session.getEnded);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a review or its end may change them
  useEffect(() => {
    const look = () => void session.readPoints();
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [session, now?.state, ask, ended]);
  return useSyncExternalStore(session.subscribe, session.getPoints, session.getPoints);
}

export const useGoesOn = (session: PublishSession) =>
  useSyncExternalStore(session.subscribe, session.goesOn, session.goesOn);

export const useFound = (session: PublishSession) =>
  useSyncExternalStore(session.subscribe, session.getFound, session.getFound);

/** How often GitHub is asked by itself while a deploy goes on. */
export const EVERY_MS = 20_000;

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
 * and, with `follow`, again while what is on `main` is being deployed and this is shown.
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
    /** A deploy goes on, as far as GitHub said last. */
    let goesOn = false;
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
      try {
        const answer = await host.progress(first.folder, first.id, first.version, first.file);
        const deploys = new Map<string, DeployAnswer>();
        for (let commit = runToAsk(versions, answer, deploys); commit && live; ) {
          deploys.set(commit, await deployOf(commit));
          commit = runToAsk(versions, answer, deploys);
        }
        const progress = readProgress(versions, answer, deploys);
        goesOn = !progress.settled;
        if (live) setState({ progress, error: null, looking: false, at: new Date() });
      } catch (e) {
        if (live) setState((s) => ({ ...s, error: failure(e), looking: false }));
      }
      busy = false;
      if (live && follow && goesOn) timer = setTimeout(wait, EVERY_MS);
    };
    // Nobody looks at a window that is hidden.
    const wait = () => {
      if (document.hidden) timer = setTimeout(wait, EVERY_MS);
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
