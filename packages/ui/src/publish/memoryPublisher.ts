import type {
  DeployAnswer,
  MergeOrder,
  MergeStage,
  OtherPull,
  PublishFailure,
  PublishHost,
  PublishInfo,
  PublishMerge,
  PublishPage,
  PublishPlan,
  PublishRequest,
  PublishReview,
  PublishState,
  PublishStep,
  PullContents,
  ReviewAgent,
  ReviewAnswers,
} from "./host.ts";
import { answersOf } from "./review.ts";

const working = (step: PublishStep, said: string | null = null): PublishState => ({
  state: "working",
  step,
  said,
});

/** Before the first look at GitHub, and after it. */
export const UNSEEN: MergeStage = { stage: "waiting", why: null, blocked: false, checks: [] };
export const SEEN: MergeStage = { ...UNSEEN, why: "GitHub names no checks for it yet" };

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
  before: PublishState[] = (["tools", "sign-in", "fetch", "check", "review"] as const).map((s) =>
    working(s),
  );
  /** And after a yes. */
  after: PublishState[] | null = null;
  /** Asks again after the first yes, as when `main` has moved. */
  moves = false;
  /** Asks again after the first yes, as when this account is signed in by then. */
  switches: string | null = null;
  /** Who is signed in to GitHub: made up. Empty when that is not known. */
  account = "sample-publisher";
  /** Leaves its branch behind, and nobody knows whether with a pull request. */
  leaves = false;
  /** That one's pull request was never asked for. */
  unasked = false;
  left: PublishPlan[] = [];
  /** What finishing it comes to; else its branch is taken back, if no pull request was asked for. */
  finishes: PublishState[] | null = null;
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
  /** What the last yes said of the review. */
  answers: ReviewAnswers | null = null;
  /** What each merge goes through, a step with each look; the last one stays. */
  stages: MergeStage[] = [UNSEEN, SEEN];
  /** How many times the merges were looked at. */
  looks = 0;
  private merge: PublishMerge | null = null;
  answer: unknown = { pullRequests: { nodes: [] } };
  deployAnswer: DeployAnswer = { run: null, report: null };
  /** Every call, in order. */
  readonly calls: string[] = [];
  request: PublishRequest | null = null;
  private next: PublishState[] = [];
  private shown: PublishPlan | null = null;
  private now: PublishState = working("tools");
  private job = 0;

  /** What the next question is about. */
  private question(plan: PublishPlan): PublishState {
    this.shown = { ...plan, ask: (this.shown?.ask ?? 0) + 1 };
    return { state: "confirm", plan: this.shown };
  }

  private reviewed(request: PublishRequest): PublishReview {
    const files = request.flows.map((f) => ({ path: f.file, sha256: "0".repeat(64) }));
    return { ...this.found, files: this.found.why === null ? files : [] };
  }

  private choose(agent: string) {
    this.reviewers = this.reviewers.map((a) => ({ ...a, chosen: a.id === agent }));
  }

  private plan(request: PublishRequest, moved: boolean): PublishPlan {
    const [first, ...rest] = request.flows;
    const folder = first?.file.split("/")[0] ?? "";
    return {
      ask: 0,
      account: this.account,
      was: null,
      repository: "Tam-ma/flows",
      author: "Some One <some.one@example.invalid>",
      commit: (moved ? "b" : "a").repeat(40),
      branch: `flow/${folder}-${first?.id}-${first?.version}`,
      title: `${folder}/${first?.id}@${first?.version}: ${request.summary}`,
      body: rest.length
        ? `${first?.note}\n\n## Files\n\n${request.flows.map((f) => `- \`${f.file}\`\n`).join("")}${rest.map((f) => `\n### \`${f.file}\`\n\n${f.note}\n`).join("")}`
        : `${first?.note}\n\nFile: \`${first?.file}\`\n`,
      files: request.flows.map((f) => f.file),
      folders: request.flows.map(() => folder),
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
      pushed: false,
      broken: null,
    };
  }

  async info(): Promise<PublishInfo> {
    return { repository: "Tam-ma/flows", holds: this.holds };
  }

  async start(_checkout: string, request: PublishRequest): Promise<number> {
    this.calls.push("start");
    this.request = request;
    if (request.agent) this.choose(request.agent);
    const ends = this.before.some((s) => s.state !== "working");
    this.shown = null;
    this.next = [...this.before, ...(ends ? [] : [this.question(this.plan(request, false))])];
    return ++this.job;
  }

  async unfinished(): Promise<PublishPlan[]> {
    return this.left;
  }

  async finish(commit: string): Promise<number> {
    this.calls.push("finish");
    const plan = this.left.find((p) => p.commit === commit);
    this.leaves = false;
    this.next = [working("open"), ...(this.finishes ?? [])];
    if (!this.finishes && plan && plan.attempted !== false) {
      const message = "GitHub names no pull request of this publish now";
      this.next.push({ ...FAILED, step: "open", message, fate: "unknown" });
    } else if (!this.finishes) {
      this.left = this.left.filter((p) => p !== plan);
      this.next.push({ state: "settled", how: plan ? "taken-back" : "already" });
    }
    return ++this.job;
  }

  async forget(commit: string, mark: string): Promise<void> {
    this.calls.push(`forget ${commit} ${mark}`);
    if (this.keeps) throw new Error(this.keeps);
    this.left = this.left.filter((p) => p.commit !== commit);
  }

  async read(): Promise<PublishState> {
    this.now = this.next.shift() ?? this.now;
    return this.now;
  }

  async agents(): Promise<ReviewAgent[]> {
    return this.reviewers;
  }

  async review(_job: number, ask: number, agent: string): Promise<void> {
    this.calls.push(`review ${ask} ${agent}`);
    if (!this.request || this.shown?.ask !== ask) throw new Error("that is not what was asked");
    this.choose(agent);
    const review = this.reviewed(this.request);
    this.next = [working("review"), this.question({ ...this.shown, review })];
  }

  async merges(): Promise<PublishMerge[]> {
    this.looks++;
    const [now, ...next] = this.stages;
    if (!this.merge || !now) return [];
    if (next.length) this.stages = next;
    const { pull, url, account, branch, commit, opened, head, files, updates } = this.merge;
    this.merge = { pull, url, account, branch, commit, opened, head, files, updates, ...now };
    return [this.merge];
  }

  async tellMerge(pull: number, how: MergeOrder): Promise<void> {
    this.calls.push(`${how} ${pull}`);
    if (this.merge?.pull !== pull) throw new Error("that is not known");
    if (how === "forget") {
      if (this.keeps) throw new Error(this.keeps);
      this.merge = null;
    } else if (how === "resume") {
      this.stages = [UNSEEN, SEEN];
    } else this.stages = [{ stage: "stopped", why: "You stopped watching it.", again: true }];
  }

  async confirm(_job: number, ask: number, answers: ReviewAnswers): Promise<void> {
    this.calls.push(`confirm ${ask}`);
    if (!this.shown || this.shown.ask !== ask) throw new Error("that is not what was asked");
    const reasons = new Map(answers.kept.map((k) => [k.finding, k.reason]));
    if (!this.shown.pushed && !answersOf(this.shown.review, reasons)) {
      throw new Error("say in a short line why it is published as it is");
    }
    this.answers = answers;
    if (this.moves && this.request) {
      this.moves = false;
      this.next = [working("fetch"), this.question(this.plan(this.request, true))];
      return;
    }
    if (this.switches) {
      const { account: was } = this.shown;
      this.next = [this.question({ ...this.shown, account: this.switches, was })];
      this.switches = null;
      return;
    }
    if (this.leaves) {
      this.left = [{ ...this.shown, attempted: !this.unasked, mark: "a-made-up-mark" }];
      const message = `the branch ${this.shown.branch} is still there`;
      const fate = this.unasked ? "not-opened" : "unknown";
      this.next = [{ ...FAILED, step: "open", message, fate }];
      return;
    }
    if (this.after?.some((s) => s.state === "failed" || s.state === "exists")) {
      this.next = [...this.after];
      return;
    }
    this.left = [];
    const pull = { number: 7, url: "https://example.invalid/pull/7" };
    const { account, branch, commit, review } = this.shown;
    const end = this.after?.find((s) => s.state === "opened");
    const at = (is: PullContents = "reviewed") =>
      is === "reviewed" ? commit : is === "other" ? "d".repeat(40) : null;
    this.merge = {
      ...{ pull: pull.number, url: pull.url, account, branch, commit, files: review.files },
      ...{ opened: at(end?.opened), head: at(end?.now), updates: 0, ...UNSEEN },
    };
    if (end?.unnoted) this.merge = null;
    this.next = [
      ...(this.after ?? [
        working("push"),
        working("open"),
        { state: "opened", pull, standing: "open", opened: "reviewed", now: "reviewed" },
      ]),
    ];
    if (!this.after) {
      this.answer = {
        pullRequests: {
          nodes: [
            {
              ...pull,
              title: "",
              state: "OPEN",
              mergeStateStatus: "BLOCKED",
              files: { nodes: this.shown.files.map((path) => ({ path })) },
            },
          ],
        },
      };
    }
  }

  async cancel(): Promise<void> {
    this.calls.push("cancel");
    this.next = [{ state: "cancelled" }];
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

  async open(what: PublishPage, number: number): Promise<void> {
    this.calls.push(`open ${what} ${number}`);
    if (this.noBrowser) throw new Error(this.noBrowser);
  }
}
