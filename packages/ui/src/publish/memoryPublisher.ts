import type {
  DeployAnswer,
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
  answer: unknown = { pullRequests: { nodes: [] } };
  deployAnswer: DeployAnswer = { run: null, report: null };
  /** Every call, in order. */
  readonly calls: string[] = [];
  request: PublishRequest | null = null;
  private left: PublishState[] = [];
  private now: PublishState = working("tools");
  private job = 0;

  private plan(request: PublishRequest, moved: boolean): PublishPlan {
    const [first, ...rest] = request.flows;
    const folder = first?.file.split("/")[0] ?? "";
    return {
      account: "someone",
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
        status: "passed",
      })),
      moved,
    };
  }

  async info(): Promise<PublishInfo> {
    return { repository: "Tam-ma/flows", holds: this.holds };
  }

  async start(_checkout: string, request: PublishRequest): Promise<number> {
    this.calls.push("start");
    this.request = request;
    const ends = this.before.some((s) => s.state !== "working");
    this.left = [
      ...this.before,
      ...(ends ? [] : [{ state: "confirm", plan: this.plan(request, false) } as const]),
    ];
    return ++this.job;
  }

  async read(): Promise<PublishState> {
    this.now = this.left.shift() ?? this.now;
    return this.now;
  }

  async confirm(_job: number, commit: string): Promise<void> {
    this.calls.push(`confirm ${commit.slice(0, 1)}`);
    if (this.moves && this.request) {
      this.moves = false;
      this.left = [working("fetch"), { state: "confirm", plan: this.plan(this.request, true) }];
      return;
    }
    const pull = { number: 7, url: "https://example.invalid/pull/7" };
    this.left = [
      ...(this.after ?? [
        working("push"),
        working("open"),
        { state: "opened", pull, already: false },
      ]),
    ];
    if (!this.after) {
      this.answer = {
        pullRequests: {
          nodes: [{ ...pull, title: "", state: "OPEN", mergeStateStatus: "BLOCKED" }],
        },
      };
    }
  }

  async cancel(): Promise<void> {
    this.calls.push("cancel");
    this.left = [{ state: "cancelled" }];
  }

  async progress(folder: string, id: string, version: string): Promise<unknown> {
    this.calls.push(`progress ${folder} ${id} ${version}`);
    return this.answer;
  }

  async deploy(): Promise<DeployAnswer> {
    this.calls.push("deploy");
    return this.deployAnswer;
  }

  async openPull(number: number): Promise<void> {
    this.calls.push(`open ${number}`);
  }
}
