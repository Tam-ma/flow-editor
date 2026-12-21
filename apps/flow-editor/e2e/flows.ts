import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { RunnerStatus, ToolsProgress } from "@flow-editor/runner";
import { simulateRun } from "@flow-editor/runner/simulated";
import { expect, type Page } from "@playwright/test";
import { liteOlder, liteReady } from "../../../packages/ui/src/run/memoryRunner.ts";

const CHECKOUT = "/memory/tamma-desktop";

const wait = (id: string, next?: string, title?: string) => ({
  kind: "wait",
  stage_id: id,
  ...(title ? { title } : {}),
  timeout_ms: 1000,
  ...(next ? { next } : {}),
});

const flow = (id: string, stages: object[]) => ({
  format: 2,
  id,
  version: "1.0.0",
  title: `Test flow ${id}`,
  description: "Made by the end-to-end tests.",
  requires: { engine: ">=2" },
  triggers: { "person-request": {} },
  stages,
});

/** A flow that others start, and what it takes. */
export const tidy = {
  ...flow("sample.tidy", [wait("settle", "end")]),
  params: {
    folder: { type: "string", default: "notes", description: "Where to tidy up." },
    days: { type: "integer", default: 7, description: "Leave what is newer than this." },
    dry_run: { type: "boolean", default: true },
    keep: { type: "array", default: ["todo.md", "ideas.md"] },
    words: { type: "object", default: { draft: "Draft", done: "Done" } },
    anything: { default: 12 },
  },
};

/** One that starts it, and one that nobody has. */
export const tidies = flow("sample.tidies", [
  {
    kind: "call",
    stage_id: "tidy",
    flow: "sample.tidy",
    range: "^1",
    params: { folder: "inbox", days: 3, keep: ["todo.md"] },
  },
  {
    kind: "call",
    stage_id: "other",
    flow: "sample.elsewhere",
    range: "^2",
    params: { since: 7, tags: ["a", "b"] },
  },
]);

/** Draws the window in a font with wide letters, such as Linux may have. */
export const wideLetters = (page: Page) =>
  page.addInitScript(() => {
    document.addEventListener("readystatechange", () =>
      document.documentElement.style.setProperty("--sans", "Verdana, 'DejaVu Sans', sans-serif"),
    );
  });

/** One branch with 14 cases, so that its ports crowd the step's edge. */
export const crowded = flow("sample.crowded", [
  {
    kind: "branch",
    stage_id: "pick",
    cases: Array.from({ length: 14 }, (_, i) => ({
      when: `steps.even.output.count == ${i}`,
      goto: i % 2 ? "odd" : "even",
    })),
    else: "end",
  },
  wait("even", "last"),
  wait("odd", "last"),
  wait("last", "end"),
]);

/** A flow of 28 steps, too many to read when the whole of it is in the window. */
export const long = flow("sample.long", [
  ...Array.from({ length: 27 }, (_, i) => {
    const id = `step_${String(i + 1).padStart(2, "0")}`;
    return i % 5 === 3
      ? {
          kind: "branch",
          stage_id: id,
          title: `Choose how to go on after ${i}`,
          cases: [{ when: `steps.step_01.output.count > ${i}`, goto: "finish" }],
          else: `step_${String(i + 2).padStart(2, "0")}`,
        }
      : wait(id, undefined, `Collect the results of part ${i + 1}`);
  }),
  { kind: "outcome", stage_id: "finish", outcome: "done" },
]);

const LONG_WHEN = Array.from({ length: 60 }, (_, i) => `steps.scan.output.count == ${i}`).join(
  " || ",
);

/** Wide letters, and a condition longer than the window is tall. */
export const wordy = flow("sample.wordy", [
  {
    kind: "branch",
    stage_id: "choose",
    title: "MMMMMMMMMM WWWWWWWWWW MMMMMMMMMM",
    cases: [
      { when: "MMMMMMMMMMMM", goto: "after" },
      { when: LONG_WHEN, goto: "end" },
    ],
    else: "after",
  },
  { kind: "loop", stage_id: "again", body: "after", max_iterations: 3, next: "end" },
  wait("after", "end"),
]);

/** Two versions of a branch: one of its conditions changed, and the long one beside it did not. */
export const keptRoute = [0, 9].map((least, i) => ({
  ...flow("sample.kept", [
    wait("scan", "pick"),
    {
      kind: "branch",
      stage_id: "pick",
      cases: [
        { when: "steps.scan.output.oldest_days > 30", goto: "archive" },
        { when: `steps.scan.output.count > ${least}`, goto: "tidy" },
      ],
      else: "end",
    },
    wait("archive", "end"),
    wait("tidy", "end"),
  ]),
  version: `1.${i}.0`,
}));

/** Adds the flows to the in-memory checkout and reads it again. */
export async function seed(page: Page, ...flows: { id: string; version: string }[]) {
  await page.goto("/");
  await page.evaluate(
    ({ root, files }) => {
      const { __memoryHost: host } = window as unknown as {
        __memoryHost: { files: Map<string, string>; next: { folder?: string } };
      };
      for (const [path, text] of files) host.files.set(`${root}/${path}`, text);
      host.next.folder = root;
    },
    {
      root: CHECKOUT,
      files: flows.map((f): [string, string] => [
        `crates/tamma-workflows/flows/${f.id}/${f.version}.json`,
        `${JSON.stringify(f, null, 2)}\n`,
      ]),
    },
  );
  await page.getByTestId("change-product").click();
  for (const f of flows) await expect(page.getByTestId(`flow-${f.id}`)).toBeVisible();
  await page.getByTestId("engine").selectOption("2");
}

/** Makes what is published unknown, as when git cannot read origin/main, and lists again. */
export async function nobodyKnows(page: Page) {
  await page.evaluate((root) => {
    const { __memoryHost: host } = window as unknown as {
      __memoryHost: { published: Set<string> | null; next: { folder?: string } };
    };
    host.published = null;
    host.next.folder = root;
  }, "/memory/flows");
  await page.getByTestId("change-flows").click();
  await page.getByRole("button", { name: "Dismiss" }).click();
}

export async function openFlow(page: Page, id: string) {
  await page.getByTestId(`flow-${id}`).click();
  await expect(page.getByTestId("flow-id")).toHaveText(id);
}

/** The document as the app holds it, from the JSON view, which must be open. */
export async function documentText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const view = document.querySelector(".cm-content") as unknown as {
      cmTile?: { view?: { state: { doc: unknown } } };
      cmView?: { view?: { state: { doc: unknown } } };
    };
    return String((view.cmTile ?? view.cmView)?.view?.state.doc ?? "");
  });
}

/** The stages of the document, from the JSON it would save. */
export async function stages(page: Page): Promise<Record<string, unknown>[]> {
  await page.getByTestId("tab-json").click();
  return JSON.parse(await documentText(page)).stages;
}

const review = readFileSync(
  fileURLToPath(
    new URL(
      "../../../packages/source-desktop/fixtures/flows/sample.review/1.2.0.json",
      import.meta.url,
    ),
  ),
  "utf8",
);

/** The sample flow's next version: it wants more repositories before it goes on. */
export const changedReview: { id: string; version: string } = JSON.parse(
  review.replace('"1.2.0"', '"1.3.0"').replace("count > 0", "count > 5"),
);

/** A simulated run of the sample flow, as a recording. Its lines say that it is simulated. */
export async function recordRun(): Promise<string> {
  const lines: string[] = [];
  await simulateRun({ mode: "sandbox", definition: review, emit: (l) => lines.push(l) }).done;
  return lines.join("\n");
}

/** What the next picker of the runner answers. */
export async function setNext(
  page: Page,
  next: { project?: string; recording?: { path: string; text: string } },
) {
  await page.evaluate((n) => {
    const { __memoryHost: host } = window as unknown as {
      __memoryHost: { runner: { next: object } };
    };
    Object.assign(host.runner.next, n);
  }, next);
}

export async function openRunPanel(page: Page) {
  await page.getByTestId("side-run").click();
  await expect(page.getByTestId("run")).toBeVisible();
}

/** What Lite's real runner wrote for the made-up pack. */
export const liteRun = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../packages/runner/fixtures/lite/${name}.jsonl`, import.meta.url)),
    "utf8",
  );

/** A release of the runner, the version the flows name, that has none for this computer, as
 * Lite's had none for Windows at first: only that, why under Details, and to try again. */
export const liteNotAvailable: RunnerStatus = {
  state: "missing",
  why: "This version's runner isn't available.",
  details: "Not available for this version on Windows.",
  from: "release",
  needs: [],
};

/** The version the flows name, not on this computer yet: how big it is, to download once. */
export const liteToGet: RunnerStatus = {
  state: "missing",
  why: "This version's runner is downloaded once, then kept on this computer.",
  from: "release",
  needs: [],
  get: {
    // flow-runner-db3f458, which brings its own wrangler: its archive for Apple silicon.
    repository: "Tam-ma/tamma-brain",
    commit: "db3f458cf528c262adcd00e78d3bef94f92423a8",
    asset: 8,
    size: 73_968_833,
  },
};

/** Nothing kept, and no internet to get it with. */
export const liteOffline: RunnerStatus = {
  state: "missing",
  why: "Lite test runs need the internet once to get this version's runner.",
  from: "release",
  needs: [],
};

/** An older release, flow-runner-8caf437, before its first run on this computer: npm has yet to
 * get the wrangler it runs, which the editor gets first. */
export const liteFirstRun = (): RunnerStatus => ({ ...liteOlder(), tools: { bytes: 80_000_000 } });

const MB = 1_000_000;
/** How far getting them has come. */
export const toolsGetting: ToolsProgress = { state: "getting", done: 164 * MB, total: 410 * MB };
/** What npm says when the registry cannot be reached, made up as it would say it. */
export const toolsFailed: ToolsProgress = {
  state: "failed",
  details: [
    "npm error code ENOTFOUND",
    "npm error syscall getaddrinfo",
    "npm error errno ENOTFOUND",
    "npm error network request to https://registry.npmjs.org/wrangler failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org",
  ].join("\n"),
};

/**
 * What Lite's runner lacks in a developer folder, a tamma-brain checkout where nothing of it is
 * built yet: only there are the commands that build it shown, and the Node of the computer used.
 */
export const liteNeeds: RunnerStatus = {
  state: "missing",
  why: "Lite's runner cannot start yet:",
  from: "checkout",
  needs: [
    {
      what: "The runner, tamma-brain-flows, is not built.",
      dir: "/Users/owner/code/tamma-brain",
      commands: ["cargo build -p tamma-brain-flows"],
    },
    {
      what: "The Lite Worker is not built: crates/tamma-brain-lite-worker/build is missing.",
      dir: "/Users/owner/code/tamma-brain",
      commands: [
        "cargo install worker-build --version 0.9.0 --locked",
        "rustup target add wasm32-unknown-unknown",
        "(cd crates/tamma-brain-lite-worker && worker-build --release)",
      ],
    },
    {
      what: "Node 22.12 or newer, with npx, was not found. The runner starts its gateway with it.",
      commands: ["brew install node"],
    },
  ],
};

/** The breakpoints that the recorded run `paused-aborted` was made with. */
export async function asPaused(page: Page) {
  for (const stage of ["fold", "judge"])
    await page.getByTestId("add-breakpoint").selectOption(stage);
}

/** The results and answers that the recorded run `sandbox` was made with. */
export async function asSandbox(page: Page) {
  const label = (text: string) => page.getByLabel(text, { exact: true });
  await page.getByTestId("mode-sandbox").click();
  await page.getByTestId("add-stand-in").selectOption("fly");
  await label("Outcome for fly, visit 1").selectOption("fail");
  await page.getByTestId("add-stand-in").selectOption("show");
  await label("Outcome for show, visit 1").selectOption("needs_approval");
  await page.getByTestId("add-answer-show").click();
  await label("Answer for show, visit 1").selectOption("deny");
  await label("Words with the answer for show, visit 1").fill("not yet");
  await page.getByTestId("add-stand-in").selectOption("judge");
  await page.getByTestId("add-answer-judge").click();
  await label("Remove the result of judge, visit 1").click();
  await label("Answer for judge, visit 1").selectOption("resume");
}

/** Opens the made-up playbook and its Run tab. A run plays what the real runner once wrote, and only
 * when it is asked for as that one was. */
export async function openLite(
  page: Page,
  {
    status = liteReady(),
    run = "",
    code = 0,
    tools,
    release = {},
  }: {
    status?: RunnerStatus;
    run?: string;
    code?: number;
    tools?: readonly ToolsProgress[];
    /** How downloading the release goes: the bytes at each read; held at the last; or why not. */
    release?: { downloads?: number[]; holdGet?: boolean; getFails?: string };
  },
) {
  await page.goto("/");
  const lite = {
    status,
    play: run ? { text: liteRun(run), code } : null,
    ...(tools ? { tools: [...tools] } : {}),
    ...release,
  };
  await page.evaluate((to) => {
    const { __memoryHost: host } = window as unknown as { __memoryHost: { runner: object } };
    Object.assign(host.runner, { lite: to });
  }, lite);
  await page.getByTestId("source-lite").click();
  await page.getByTestId("part-paper-plane").click();
  await expect(page.getByTestId("flow-id")).toContainText("paper-plane");
  await page.getByTestId("side-run").click();
}
