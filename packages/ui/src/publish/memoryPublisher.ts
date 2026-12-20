import type {
  DeployAnswer,
  OtherPull,
  PublishHost,
  PublishInfo,
  PublishPlan,
  PublishRequest,
  PublishState,
  PublishStep,
} from "./host.ts";

const working = (step: PublishStep, said: string | null = null): PublishState => ({
  state: "working",
  step,
  said,
});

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
  before: PublishState[] = (["tools", "sign-in", "fetch", "check"] as const).map((s) => working(s));
  /** And after a yes. */
  after: PublishState[] | null = null;
  /** Asks again after the first yes, as when `main` has moved. */
  moves = false;
  /** Asks again after the first yes, as when this account is signed in by then. */
  switches: string | null = null;
  /** Leaves its branch behind instead of a pull request. */
  leaves = false;
  left: PublishPlan[] = [];
  others: OtherPull[] = [];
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

  private plan(request: PublishRequest, moved: boolean): PublishPlan {
    const [first, ...rest] = request.flows;
    const folder = first?.file.split("/")[0] ?? "";
    return {
      ask: 0,
      account: "someone",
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
      checks: ["released", "main"].map((product) => ({
        source: folder,
        repository: "Tam-ma/sample",
        product,
        commit: (product === "main" ? "f" : "e").repeat(40),
        status: "passed",
      })),
      others: this.others,
      moved,
      pushed: false,
    };
  }

  async info(): Promise<PublishInfo> {
    return { repository: "Tam-ma/flows", holds: this.holds };
  }

  async start(_checkout: string, request: PublishRequest): Promise<number> {
    this.calls.push("start");
    this.request = request;
    const ends = this.before.some((s) => s.state !== "working");
    this.shown = null;
    this.next = [...this.before, ...(ends ? [] : [this.question(this.plan(request, false))])];
    return ++this.job;
  }

  async unfinished(): Promise<PublishPlan[]> {
    return this.left;
  }

  async finish(commit: string, how: "open" | "remove"): Promise<number> {
    this.calls.push(`finish ${how}`);
    const plan = this.left.find((p) => p.commit === commit);
    if (!plan) throw new Error("that is finished already");
    this.leaves = false;
    if (how === "remove") {
      this.left = [];
      this.next = [working("push"), { state: "cancelled" }];
    } else {
      this.next = [working("fetch"), this.question({ ...plan, pushed: true })];
    }
    return ++this.job;
  }

  async read(): Promise<PublishState> {
    this.now = this.next.shift() ?? this.now;
    return this.now;
  }

  async confirm(_job: number, ask: number): Promise<void> {
    this.calls.push(`confirm ${ask}`);
    if (!this.shown || this.shown.ask !== ask) throw new Error("that is not what was asked");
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
      this.left = [this.shown];
      const message = `the branch ${this.shown.branch} is still there`;
      this.next = [{ state: "failed", step: "open", message, missing: [], report: null, log: [] }];
      return;
    }
    this.left = [];
    const pull = { number: 7, url: "https://example.invalid/pull/7" };
    this.next = [
      ...(this.after ?? [
        working("push"),
        working("open"),
        { state: "opened", pull, already: false },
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

  async open(what: "pull" | "run", number: number): Promise<void> {
    this.calls.push(`open ${what} ${number}`);
  }
}
