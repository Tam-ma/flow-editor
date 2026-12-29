import { HostError } from "../host.ts";
import type {
  DeployAnswer,
  OpenPoint,
  OtherPull,
  PublishFailure,
  PublishHost,
  PublishInfo,
  PublishNote,
  PublishNotes,
  PublishPage,
  PublishPlan,
  PublishRequest,
  PublishReview,
  PublishState,
  PublishStep,
  ReviewAgent,
  ReviewAnswers,
} from "./host.ts";
import { answersOf } from "./review.ts";
import { blocks, isIn, versionOf } from "./session.ts";

const working = (step: PublishStep, said: string | null = null): PublishState => ({
  state: "working",
  step,
  said,
});

/** A review that found nothing. */
export const cleanReview = (agent: "claude" | "codex" = "claude"): PublishReview => ({
  agent,
  name: agent === "claude" ? "Claude Code 1.2.3" : "Codex 1.2.3",
  model: "made-up-1",
  personal: false,
  why: null,
  details: [],
  files: [],
  findings: [],
  fixed: [],
});

/** The note of a publish. */
export const noteOf = ({
  publish = "another-publish",
  branch,
  commit,
  files,
}: Pick<PublishPlan, "branch" | "commit" | "files"> & { publish?: string }): PublishNote => ({
  place: "unfinished",
  id: commit,
  publish,
  name: commit,
  branch,
  versions: files.map(versionOf).map(({ file: _, ...v }) => v),
  never: null,
  pull: null,
  contents: null,
  stranger: false,
  broken: null,
  path: null,
  busy: null,
  mark: "a-made-up-mark",
});

/** A failure with nothing in it but what a test adds. */
export const FAILED: PublishFailure = {
  state: "failed",
  step: "tools",
  message: "",
  missing: [],
  report: null,
  log: [],
};

/**
 * Acts out publishing, for tests, Playwright and `vite dev`: nothing is checked and nothing is
 * sent. Each reading takes it a step further. A test can set what it goes through and what GitHub
 * answers.
 */
export class MemoryPublisher implements PublishHost {
  pauseMs = 20;
  holds: PublishInfo["holds"] = [
    { folder: "brain", why: "Publishing Brain flows is on hold for now." },
  ];
  /** What each publish goes through up to the question; the last one stays. */
  before: PublishState[] = (
    ["tools", "sign-in", "fetch", "check", "review", "prepare"] as const
  ).map((s) => working(s));
  /** And after a yes. */
  after: PublishState[] | null = null;
  /** Asks again after the first yes, as when `main` has moved. */
  moves = false;
  /** Who is signed in to GitHub: made up. Empty when that is not known. */
  account = "sample-publisher";
  /** Who published last, when that was somebody else. */
  was: string | null = null;
  /** Breaks off after its branch was sent, so its note stays. */
  leaves = false;
  left: PublishNote[] = [];
  /** Why nothing is forgotten. */
  keeps: string | null = null;
  /** What the browser says when it shows no page. */
  noBrowser: string | null = null;
  others: OtherPull[] = [];
  /** What the next question says of the review. */
  found: PublishReview = cleanReview();
  reviewers: ReviewAgent[] = [
    { id: "claude", name: "Claude Code", why: null, chosen: false, personal: false },
    { id: "codex", name: "Codex", why: null, chosen: false, personal: false },
  ];
  /** Whether nobody else can change the notes while they are read. */
  sure = true;
  /** What must still be fixed, by file. */
  points: OpenPoint[] = [];
  /** What the last yes said of the review. */
  answers: ReviewAnswers | null = null;
  answer: unknown = { pullRequests: { nodes: [] } };
  deployAnswer: DeployAnswer = { run: null, report: null };
  /** Every call, in order. */
  readonly calls: string[] = [];
  request: PublishRequest | null = null;
  private next: PublishState[] = [];
  private shown: PublishPlan | null = null;
  private now: PublishState = working("tools");
  /** It was said yes to, and is being sent. */
  private sending = false;
  /** The publish it is at, or was at last. */
  job: string | null = null;
  /**
   * The number of each that was started, or cancelled before that, with whether a cancel of it was
   * taken: as in the host, which goes through the same `numbers.json`.
   */
  private readonly had = new Map<string, boolean>();

  /** What the next question is about. */
  private question(plan: PublishPlan): PublishState {
    this.shown = { ...plan, ask: (this.shown?.ask ?? 0) + 1 };
    return { state: "confirm", plan: this.shown };
  }

  private reviewed(request: PublishRequest): PublishReview {
    const files = request.flows.map((f) => ({ path: f.file, sha256: "0".repeat(64) }));
    if (this.found.why === null) {
      const musts = this.found.findings.filter((f) => f.severity === "must_fix");
      const read = new Set(files.map((f) => f.path));
      this.points = [
        ...this.points.filter((p) => !read.has(p.file)),
        ...musts
          .filter((f) => read.has(f.file))
          .map(({ file, pointer, message }) => ({ file, place: pointer, message })),
      ];
    }
    return { ...this.found, files: this.found.why === null ? files : [] };
  }

  private choose(agent: string) {
    this.reviewers = this.reviewers.map((a) => ({ ...a, chosen: a.id === agent }));
  }

  /** What the text ends with, as far as the person's own words go into it. */
  private block() {
    if (this.found.why !== null) return "\nThere is no review yet that it can be published with.\n";
    const musts = this.found.findings.filter((f) => f.severity === "must_fix");
    const findings = musts.map(({ message }) => ({ message, reason: "" }));
    return `\n<!-- tamma-flow-review -->\n\`\`\`json\n${JSON.stringify({ findings }, null, 2)}\n\`\`\`\n`;
  }

  private plan(request: PublishRequest, moved: boolean): PublishPlan {
    const [first, ...rest] = request.flows;
    const folder = first?.file.split("/")[0] ?? "";
    return {
      ask: 0,
      account: this.account,
      was: this.was,
      repository: "Tam-ma/flows",
      author: "Some One <some.one@example.invalid>",
      commit: (moved ? "b" : "a").repeat(40),
      branch: `flow/${folder}-${first?.id}-${first?.version}`,
      title: `${folder}/${first?.id}@${first?.version}: ${request.summary}`,
      body: `${
        rest.length
          ? `${first?.note}\n\n## Files\n\n${request.flows.map((f) => `- \`${f.file}\`\n`).join("")}${rest.map((f) => `\n### \`${f.file}\`\n\n${f.note}\n`).join("")}`
          : `${first?.note}\n\nFile: \`${first?.file}\`\n`
      }${this.block()}`,
      files: request.flows.map((f) => f.file),
      checks: ["released", "main"].map((product) => ({
        source: folder,
        repository: "Tam-ma/sample",
        product,
        commit: (product === "main" ? "f" : "e").repeat(40),
        status: "passed",
      })),
      review: this.reviewed(request),
      // A version with changes has one before it; the hash is made up.
      before: request.flows.map((f) =>
        f.changes?.length ? { path: f.file, sha256: "1".repeat(64) } : null,
      ),
      others: this.others,
      moved,
    };
  }

  async info(): Promise<PublishInfo> {
    return { repository: "Tam-ma/flows", holds: this.holds };
  }

  async start(job: string, _checkout: string, request: PublishRequest): Promise<void> {
    this.calls.push("start");
    const notes = this.left.filter((n) => n.place === "unfinished");
    if (this.left.some(blocks)) {
      throw new HostError("io", "Nobody can say what a note is of.");
    }
    if (request.flows.some((f) => notes.some((n) => isIn(n, versionOf(f.file))))) {
      throw new HostError("held", "a publish with this version was started before");
    }
    if (request.agent) this.choose(request.agent);
    if (this.job !== null && !this.isOver()) {
      throw new HostError("busy", "something is being published already");
    }
    if (!this.take(job)) {
      throw new HostError("invalid", "that publish was started or cancelled before");
    }
    this.request = request;
    const ends = this.before.some((s) => s.state !== "working");
    this.shown = null;
    this.next = [...this.before, ...(ends ? [] : [this.question(this.plan(request, false))])];
    this.now = working("tools");
    this.sending = false;
    this.job = job;
  }

  private is(job: string) {
    if (job !== this.job) throw new HostError("missing", "that publish is over");
  }

  private isOver() {
    return this.now.state !== "working" && this.now.state !== "confirm";
  }

  /** Whether a number was not taken before. It is from here on. */
  private take(job: string): boolean {
    if (!job || job.length > 64) throw new HostError("invalid", "a publish needs a number");
    if (this.had.has(job)) return false;
    this.had.set(job, false);
    return true;
  }

  /** The question with this number, when it is what waits for an answer now. */
  private asked(job: string, ask: number): PublishPlan {
    this.is(job);
    if (this.now.state !== "confirm" || this.now.plan.ask !== ask)
      throw new HostError("invalid", "that is not what was asked");
    return this.now.plan;
  }

  async openPoints(): Promise<OpenPoint[]> {
    return this.points;
  }

  async unfinished(): Promise<PublishNotes> {
    const notes = this.left.filter((n) => n.place === "unfinished" || blocks(n));
    return { busy: this.job !== null && !this.isOver(), sure: this.sure, notes };
  }

  async earlier(): Promise<PublishNote[]> {
    return this.left.filter((n) => n.place !== "unfinished" && !blocks(n));
  }

  async forget(place: PublishNote["place"], name: string, mark: string): Promise<void> {
    this.calls.push(`forget ${place} ${name} ${mark}`);
    if (this.keeps) throw new Error(this.keeps);
    const rest = this.left.filter((n) => n.place !== place || n.name !== name);
    if (rest.length === this.left.length)
      throw new HostError("missing", "the note was gone already");
    this.left = rest;
  }

  async setAside(place: PublishNote["place"], id: string): Promise<void> {
    this.calls.push(`set aside ${place} ${id}`);
    if (this.keeps) throw new Error(this.keeps);
    this.left = this.left.filter((n) => n.place !== place || n.id !== id);
  }

  async read(job: string): Promise<PublishState> {
    this.is(job);
    this.now = this.next.shift() ?? this.now;
    return this.now;
  }

  async agents(): Promise<ReviewAgent[]> {
    return this.reviewers;
  }

  async review(job: string, ask: number, agent: string): Promise<void> {
    this.calls.push(`review ${ask} ${agent}`);
    const plan = this.asked(job, ask);
    if (!this.request) return;
    this.choose(agent);
    const review = this.reviewed(this.request);
    this.now = working("review");
    this.next = [this.now, this.question({ ...plan, review })];
  }

  async confirm(job: string, ask: number, answers: ReviewAnswers): Promise<void> {
    this.calls.push(`confirm ${ask}`);
    const shown = this.asked(job, ask);
    const reasons = new Map(answers.kept.map((k) => [k.finding, k.reason]));
    if (!answersOf(shown.review, reasons)) {
      throw new HostError("invalid", "say in a short line why it is published as it is");
    }
    this.answers = answers;
    this.now = working("prepare");
    if (this.moves && this.request) {
      this.moves = false;
      this.next = [working("fetch"), this.question(this.plan(this.request, true))];
      return;
    }
    this.sending = true;
    const note = noteOf({ ...shown, publish: job });
    const others = this.left.filter((n) => n.name !== note.name);
    if (this.leaves) {
      this.left = [...others, note];
      const message = "GitHub did not open the pull request, or did not say so";
      this.next = [{ ...FAILED, step: "open", message, fate: "unknown" }];
      return;
    }
    const pull = { number: 7, url: "https://example.invalid/pull/7" };
    this.next = this.after
      ? [...this.after]
      : [working("push"), working("open"), { state: "opened", pull, contents: "reviewed" }];
    const end = this.next.at(-1);
    if (end?.state === "opened" && end.contents === "reviewed" && !end.stranger)
      this.points = this.points.filter((p) => !shown.files.includes(p.file));
    else if (end?.state === "opened") {
      const { pull, contents, stranger = false } = end;
      this.left = [...others, { ...note, pull: pull.number, contents, stranger }];
    }
    if (!this.after) {
      this.answer = {
        pullRequests: {
          nodes: [
            {
              ...pull,
              title: "",
              state: "OPEN",
              files: { nodes: shown.files.map((path) => ({ path })) },
            },
          ],
        },
      };
    }
  }

  async cancel(job: string): Promise<void> {
    this.calls.push("cancel");
    const isNew = job !== this.job && this.take(job);
    if (!isNew && !this.had.get(job)) {
      this.is(job);
      if (!this.isOver()) {
        if (this.sending) throw new HostError("busy", "it cannot be stopped any more");
        this.next = [{ state: "cancelled" }];
      }
    }
    this.had.set(job, true);
  }

  async progress(folder: string, id: string, version: string): Promise<unknown> {
    this.calls.push(`progress ${folder} ${id} ${version}`);
    return this.answer;
  }

  async deploy(_commit: string, have: string | null): Promise<DeployAnswer> {
    this.calls.push(have === null ? "deploy" : `deploy have ${have}`);
    const { run, report } = this.deployAnswer;
    return { run, report: `${run?.id}/${run?.run_attempt}` === have ? null : report };
  }

  async open(...[what, which]: PublishPage): Promise<void> {
    this.calls.push(`open ${what} ${which}`);
    if (this.noBrowser) throw new Error(this.noBrowser);
  }
}
