import { expect, type Page } from "@playwright/test";
import { ACTION_SCENES } from "./actions.ts";
import { openBuild } from "./brain.ts";
import {
  asPaused,
  asSandbox,
  changedReview,
  crowded,
  keptRoute,
  liteFirstRun,
  liteNoneNamed,
  liteNotAvailable,
  liteOffline,
  liteRun,
  liteToGet,
  long,
  nobodyKnows,
  openFlow,
  openLite,
  openRunPanel,
  recordRun,
  seed,
  setNext,
  tidies,
  tidy,
  toolsFailed,
  toolsGetting,
} from "./flows.ts";
import {
  act,
  brainPublished,
  deployFailed,
  deploying,
  desktopPublished,
  findings,
  live,
  liveUnknown,
  nobody,
  openDraftPack,
  openTidyWithEngine,
  refused,
  unreviewed,
} from "./publishing.ts";
import { RELEASE_SCENES } from "./release.ts";
import { changeFolder, openOwnFolders, openSettings, pickSetting } from "./settings.ts";
import { onlyThere, openSheet, openTidy, versionsPage } from "./versions.ts";

/**
 * Every screen, dialog and state there is, with made-up flows: pictures are taken of each
 * (modes.pictures.ts), and what is on each is measured for how well it can be seen (seen.spec.ts).
 */
export interface Scene {
  name: string;
  /** What the picture shows, in one line. */
  says: string;
  go: (page: Page) => Promise<void>;
  /** The pointer or the focus is part of it: it is left where it is. */
  still?: boolean;
  /** Its pictures are in a folder of their own. */
  folder?: string;
}

interface Host {
  files: Map<string, string>;
  unreadable: Map<string, string>;
  published: Set<string> | null;
  next: { folder?: string; importFile?: { name: string; text: string } };
  failNext: Record<string, Error>;
  runner: { status: unknown };
}

const PROJECT = "/Users/owner/projects/sample-project";

const dismiss = (page: Page) => page.getByRole("button", { name: "Put this message away" }).click();

/** The sample with every kind of step, on the engine it needs. */
async function review(page: Page, tab: "graph" | "split" | "json" = "graph") {
  await page.goto("/");
  await pickSetting(page, "engine", "2");
  await openFlow(page, "sample.review");
  await page.getByTestId(`tab-${tab}`).click();
}

/** The short sample, of two that are there. */
async function listing(page: Page) {
  await page.goto("/");
  await openFlow(page, "sample.repos.list");
}

/**
 * Clicks a file command (Import…, Export…, Duplicate…): in a window of 1560 px or less it is in the
 * File menu, which is opened first, as a person would.
 */
async function fileCommand(page: Page, name: string) {
  const menu = page.getByRole("button", { name: "File", exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("button", { name, exact: true }).click();
}

const title = (page: Page, text: string) => page.getByLabel("Title").fill(text);

async function dialog(page: Page, says?: string) {
  const d = page.getByRole("dialog");
  await expect(d).toBeVisible();
  if (says) await expect(d).toContainText(says);
}

const failNext = (page: Page, op: string, message: string) =>
  page.evaluate(
    ([name, why]) => {
      const { __memoryHost: host } = window as unknown as { __memoryHost: Host };
      host.failNext[name as string] = new Error(why);
    },
    [op, message],
  );

/** The Run panel beside a flow of two versions. */
async function runnable(page: Page) {
  await seed(page, changedReview);
  await openFlow(page, "sample.review");
  await page.getByTestId("version-select").selectOption("1.2.0");
  await expect(page.getByTestId("flow-version")).toHaveText("v1.2.0");
  await dismiss(page);
  await openRunPanel(page);
}

async function withProject(page: Page) {
  await runnable(page);
  await setNext(page, { project: PROJECT });
  await page.getByTestId("pick-project").click();
}

async function paused(page: Page) {
  await withProject(page);
  await page.getByTestId("breakpoint-note").click();
  await page.getByTestId("run").click();
  await expect(page.getByTestId("run-status")).toHaveText("Paused");
}

async function finished(page: Page) {
  await paused(page);
  await page.getByTestId("order-resume").click();
  await expect(page.getByTestId("run-status")).toHaveText("Finished");
}

async function replay(page: Page, text: string, against?: string) {
  await runnable(page);
  await setNext(page, { recording: { path: "/Users/owner/recordings/sample-review.jsonl", text } });
  await page.getByTestId("mode-replay").click();
  await page.getByTestId("pick-recording").click();
  if (against) await page.getByTestId("replay-against").selectOption(against);
}

async function playbook(page: Page) {
  await page.goto("/");
  await page.getByTestId("source-lite").click();
  await page.getByTestId("part-paper-plane").click();
  await expect(page.getByTestId("flow-id")).toContainText("paper-plane");
}

/** The Brain flow whose newest version is not published. */
async function build(page: Page, tab: "graph" | "split" | "json" = "graph") {
  await openBuild(page);
  await page.getByTestId(`tab-${tab}`).click();
}

/** Brings a group of fields to the top of the inspector. */
const toGroup = (page: Page, name: string) =>
  page
    .getByTestId("inspector")
    .getByRole("group", { name, exact: true })
    .evaluate((el) => el.scrollIntoView({ block: "start" }));

const group = (page: Page, name: string) =>
  page.getByTestId("inspector").getByRole("group", { name, exact: true });

/** A step of a Lite playbook, at one of its groups of fields. */
async function liteStep(page: Page, id: string, at?: string) {
  await playbook(page);
  await page.getByTestId(`step-item-${id}`).click();
  if (at) await toGroup(page, at);
}

/** What the sample has of each kind of step. */
const KINDS = [
  ["action", "scan"],
  ["branch", "any"],
  ["call", "listing"],
  ["loop", "again"],
  ["wait", "settle"],
  ["gate", "ask"],
  ["outcome", "approved"],
] as const;

async function compareTidy(page: Page) {
  await openTidy(page);
  await versionsPage(page, "history");
  await page.getByRole("button", { name: "What changed in 2.0.0" }).click();
  await expect(page.getByTestId("verdict")).toContainText("major");
}

/** The publish dialog of the made-up pack's draft, with the publisher changed as asked. */
async function publishing(page: Page, change: object = {}) {
  await openDraftPack(page);
  await act(page, change);
  await page.getByTestId("publish-open").click();
  await expect(page.getByTestId("publish")).toBeVisible();
}

const publishState = (page: Page, state: string) =>
  expect(page.getByTestId("publish")).toHaveAttribute("data-state", state);

/** Checked and reviewed, and asked yes or no. */
async function asked(page: Page, change: object = {}) {
  await publishing(page, change);
  await page.getByTestId("publish-check").click();
  await publishState(page, "confirm");
}

/** Asked for once more when it is on GitHub already: where it is. */
async function merged(page: Page, github: object) {
  await publishing(page, github);
  await page.getByRole("button", { name: "See where it is" }).click();
}

/** Said yes to, with what the host says after it. */
async function ends(page: Page, end: object) {
  await asked(page, { after: [end] });
  await page.getByTestId("publish-yes").click();
}

const PULL = { number: 7, url: "https://example.invalid/pull/7" };

/** One step of the publish, held there. */
async function atStep(page: Page, step: string, said: string) {
  await publishing(page, { pauseMs: 600_000, before: [{ state: "working", step, said }] });
  await page.getByTestId("publish-check").click();
  await expect(page.getByTestId("working")).toBeVisible();
}

/** What becomes of a version once it is published: in use, or not read by its product yet. */
const reach = (page: Page, is: string) =>
  expect(page.getByTestId("reach")).toHaveAttribute("data-is", is);

export const SCENES: Scene[] = [
  {
    name: "graph",
    says: "A flow in the Graph view, with its own fields in the inspector.",
    go: (page) => review(page),
  },
  {
    name: "split",
    says: "The Split view: the graph beside the JSON.",
    go: (page) => review(page, "split"),
  },
  {
    name: "json",
    says: "The JSON view alone.",
    go: (page) => review(page, "json"),
  },
  {
    name: "split-panels-collapsed",
    says: "The Split view with the sidebar and the inspector closed.",
    go: async (page) => {
      await review(page, "split");
      await page.getByRole("button", { name: "Hide the sidebar" }).click();
      await page.getByRole("button", { name: "Hide the inspector" }).click();
    },
  },
  {
    name: "start",
    says: "Empty: nothing is opened yet, and Undo, Save and the others are out of use.",
    go: async (page) => {
      await page.goto("/");
      await expect(page.getByTestId("flow-sample.review")).toBeVisible();
    },
  },
  ...KINDS.map(
    ([kind, id]): Scene => ({
      name: `step-${kind}`,
      says: `A step of the kind ${kind} is selected, with its form in the inspector.`,
      go: async (page) => {
        await review(page);
        await page.getByTestId(`step-item-${id}`).click();
        await expect(page.getByTestId("inspector").locator("h2")).toHaveText(id);
      },
    }),
  ),
  {
    name: "lite-playbook",
    says: "A Lite pack in the sidebar, and one of its playbooks in the Split view.",
    go: async (page) => {
      await playbook(page);
      await page.getByTestId("tab-split").click();
    },
  },
  {
    name: "lite-step",
    says: "A step of a Lite playbook is selected.",
    go: async (page) => {
      await playbook(page);
      await page.getByTestId("step-list").locator("li").first().click();
    },
  },
  {
    name: "published",
    says: "A published version: it can be read, and its fields are out of use.",
    go: async (page) => {
      await playbook(page);
      await page.getByTestId("version-select").selectOption("1.1.0");
      await expect(page.getByTestId("published-note")).toBeVisible();
      await page.getByTestId("step-list").locator("li").first().click();
    },
  },
  {
    name: "run-ready",
    says: "The Run panel before a run, with a project chosen and a breakpoint set.",
    go: async (page) => {
      await withProject(page);
      await page.getByTestId("breakpoint-note").click();
    },
  },
  {
    name: "run-paused",
    says: "A simulated run, paused at a breakpoint.",
    go: paused,
  },
  {
    name: "run-finished",
    says: "A simulated run that finished, with one of its steps open.",
    go: async (page) => {
      await finished(page);
      await page.getByTestId("ran-share-2").click();
    },
  },
  {
    name: "run-compared",
    says: "A replay compared with its recording: the steps that differ are marked.",
    go: async (page) => {
      await replay(page, await recordRun(), "1.3.0");
      await page.getByTestId("run").click();
      await expect(page.getByTestId("diff-summary")).toContainText("differences");
      await page.getByTestId("run-part-0").click();
      await expect(page.getByTestId("run-mark-any")).toContainText("≠");
    },
  },
  {
    name: "versions-history",
    says: "Versions: the history of a shared flow.",
    go: async (page) => {
      await openTidy(page);
      await versionsPage(page, "history");
    },
  },
  {
    name: "versions-compare-graph",
    says: "Versions: two versions in one graph, what came and went marked.",
    go: compareTidy,
  },
  {
    name: "versions-compare-side",
    says: "Versions: the texts of two versions side by side.",
    go: async (page) => {
      await compareTidy(page);
      await page.getByTestId("compare-side").click();
    },
  },
  {
    name: "versions-compare-inline",
    says: "Versions: the texts of two versions in one column.",
    go: async (page) => {
      await compareTidy(page);
      await page.getByTestId("compare-inline").click();
    },
  },
  {
    name: "versions-callers",
    says: "Versions: who calls a flow, and who a new version leaves behind.",
    go: async (page) => {
      await openTidy(page);
      await versionsPage(page, "callers");
      await expect(page.getByTestId("caller-brain-sample-build")).toBeVisible();
    },
  },
  {
    name: "versions-releases",
    says: "Versions: which gateways run each version of a playbook.",
    go: async (page) => {
      await openSheet(page);
      await versionsPage(page, "releases");
    },
  },
  {
    name: "duplicate",
    says: "The dialog for a copy of a flow.",
    go: async (page) => {
      await listing(page);
      await fileCommand(page, "Duplicate…");
      await dialog(page);
    },
    still: true,
  },
  {
    name: "save-unknown",
    says: "The question before a file is replaced that may be published.",
    go: async (page) => {
      await page.goto("/");
      await nobodyKnows(page);
      await openFlow(page, "sample.repos.list");
      await title(page, "List the sample repositories twice");
      await page.getByTestId("save").click();
      await dialog(page);
    },
    still: true,
  },
  {
    name: "rollback",
    says: "The dialog to go back to an older version.",
    go: async (page) => {
      await openTidy(page);
      await versionsPage(page, "history");
      await page.getByRole("button", { name: "Go back to 1.1.0" }).click();
      await dialog(page);
    },
    still: true,
  },
  {
    name: "brain-list",
    says: "Brain is chosen: its flows are in the sidebar, and none is open.",
    go: async (page) => {
      await page.goto("/");
      await page.getByTestId("source-brain").click();
      await expect(page.getByTestId("flow-sample-check")).toBeVisible();
    },
  },
  {
    name: "brain-graph",
    says: "A Brain flow in the Graph view.",
    go: async (page) => {
      await build(page);
      await expect(page.getByTestId("node-Begin")).toBeVisible();
    },
  },
  {
    name: "brain-json",
    says: "A Brain flow in the JSON view.",
    go: (page) => build(page, "json"),
  },
  {
    name: "brain-split",
    says: "A Brain flow in the Split view.",
    go: (page) => build(page, "split"),
  },
  {
    name: "brain-step",
    says: "A step of a Brain flow is selected.",
    go: async (page) => {
      await build(page);
      await page.getByTestId("step-item-Record").click();
    },
  },
  {
    name: "brain-issues",
    says: "Two numbers of a Brain step are out of their bounds.",
    go: async (page) => {
      await build(page);
      await page.getByTestId("step-item-Begin").click();
      await page.getByLabel("Steps before the run halts", { exact: true }).fill("500");
      await page.getByLabel("compile", { exact: true }).fill("9");
      await expect(page.getByTestId("issue-counts")).toHaveText("2 errors · 0 warnings");
    },
  },
  {
    name: "fields-desktop-call",
    says: "What a step gives the flow it starts: a field for each thing that flow takes.",
    go: async (page) => {
      await seed(page, tidy, tidies);
      await openFlow(page, tidies.id);
      await dismiss(page);
      await page.getByTestId("step-item-tidy").click();
      await expect(page.getByTestId("inspector").getByText("Where to tidy up.")).toBeVisible();
      await toGroup(page, "Parameters");
    },
  },
  {
    name: "fields-desktop-call-unknown",
    says: "The flow a step starts is not here: any name can be given, and any kind of value.",
    go: async (page) => {
      await seed(page, tidy, tidies);
      await openFlow(page, tidies.id);
      await dismiss(page);
      await page.getByTestId("step-item-other").click();
      await toGroup(page, "Parameters");
    },
  },
  {
    name: "fields-desktop-defaults",
    says: "The defaults of a flow's parameters, each by its type.",
    go: async (page) => {
      await seed(page, tidy);
      await openFlow(page, tidy.id);
      await dismiss(page);
      await toGroup(page, "Parameters");
    },
  },
  {
    name: "fields-lite-gates",
    says: "The gates of a Lite playbook, one of them with its marks the wrong way round.",
    go: async (page) => {
      await playbook(page);
      await group(page, "Plan").getByLabel("Revise at").fill("0.9");
      await toGroup(page, "Gates");
    },
  },
  {
    name: "fields-times",
    says: "The time limits of a Lite playbook, each in its unit, and one over its ceiling.",
    go: async (page) => {
      await playbook(page);
      const limits = group(page, "Limits");
      await limits.getByLabel("Wait time limit unit").selectOption("days");
      await limits.getByLabel("Wait time limit", { exact: true }).fill("3");
      await toGroup(page, "Limits");
    },
  },
  {
    name: "fields-lite-routes",
    says: "Where a Lite step goes after each outcome, with the file's own words below.",
    go: async (page) => {
      await liteStep(page, "judge");
      await page.getByLabel("On exhausted").scrollIntoViewIfNeeded();
    },
  },
  {
    name: "fields-lite-receipts",
    says: "The checks of a Lite step as rows, and what it has to hand in as ticks.",
    go: (page) => liteStep(page, "measure", "Acceptance checks"),
  },
  {
    name: "fields-lite-calls",
    says: "The calls of a Lite step: each kind has its own fields, and one is out of its range.",
    go: async (page) => {
      await liteStep(page, "fold");
      await group(page, "Call 1").getByLabel("Max turns").fill("501");
      await toGroup(page, "Exact calls");
    },
  },
  {
    name: "fields-lite-spawn",
    says: "The playbooks a fan-out step starts side by side.",
    go: async (page) => {
      await liteStep(page, "measure");
      await page.getByLabel("Stage kind").click();
      await page.getByTestId("action-step:fanout").click();
      await group(page, "Spawn").getByRole("button", { name: "+ Add child" }).click();
      const child = group(page, "Child 1");
      await child.getByLabel("Label").fill("Cards");
      await child.getByLabel("Playbook").fill("quick-card");
      await toGroup(page, "Spawn");
    },
  },
  {
    name: "fields-brain-flow",
    says: "The flows a Brain flow starts, and the pools it is for.",
    go: async (page) => {
      await build(page);
      await toGroup(page, "Sub-flows");
    },
  },
  {
    name: "fields-brain-variables",
    says: "The variables of a Brain flow, each with the steps that use it.",
    go: async (page) => {
      await build(page);
      await toGroup(page, "Variables");
    },
  },
  {
    name: "fields-brain-outputs",
    says: "The variable each output of a Brain step goes to, and where its outcomes lead.",
    go: async (page) => {
      await build(page);
      await page.getByTestId("step-item-Pick").click();
      await toGroup(page, "Outputs");
    },
  },
  {
    name: "fields-brain-json",
    says: "A text that has to be JSON, and is not: it stays a text box, with the reason.",
    go: async (page) => {
      await build(page);
      await page.getByTestId("step-item-WriteDocs").click();
      await page.getByRole("textbox", { name: "Task" }).scrollIntoViewIfNeeded();
    },
  },
  {
    name: "fields-odd-value",
    says: "A value that no field can show: it is there as text, and stays as it is.",
    go: async (page) => {
      const odd = { ...tidies, id: "sample.odd" };
      const [first] = odd.stages as Record<string, unknown>[];
      await seed(page, tidy, {
        ...odd,
        stages: [{ ...first, params: { folder: ["inbox", 3], dry_run: "perhaps", old: { a: 1 } } }],
      } as typeof odd);
      await openFlow(page, odd.id);
      await dismiss(page);
      await page.getByTestId("step-item-tidy").click();
      await expect(page.getByTestId("inspector").getByText("Where to tidy up.")).toBeVisible();
      await toGroup(page, "Parameters");
    },
  },
  {
    name: "brain-versions-history",
    says: "Versions: the history of a Brain flow.",
    go: async (page) => {
      await openBuild(page);
      await versionsPage(page, "history");
    },
  },
  {
    name: "brain-versions-compare",
    says: "Versions: what changed between two versions of a Brain flow.",
    go: async (page) => {
      await openBuild(page);
      await versionsPage(page, "history");
      await page.getByRole("button", { name: "What changed in 1.1.0" }).click();
      await expect(page.getByTestId("verdict")).toBeVisible();
    },
  },
  {
    name: "brain-versions-callers",
    says: "Versions: which flows start a Brain flow.",
    go: async (page) => {
      await openBuild(page);
      await openFlow(page, "sample-check");
      await versionsPage(page, "callers");
      await expect(page.getByTestId("caller-brain-sample-build")).toBeVisible();
    },
  },
  // ---------- the states of the above ----------
  {
    name: "duplicate-refused",
    says: "The dialog for a copy says that its id is used already.",
    go: async (page) => {
      await listing(page);
      await fileCommand(page, "Duplicate…");
      await page.getByLabel("New flow id").fill("sample.review");
      await page.getByRole("button", { name: "Duplicate", exact: true }).click();
      await expect(page.getByRole("alert")).toBeVisible();
    },
    still: true,
  },
  {
    name: "duplicate-folder",
    says: "The dialog for a copy where it can go in one of two folders.",
    go: async (page) => {
      await openTidy(page);
      await fileCommand(page, "Duplicate…");
      await dialog(page);
    },
    still: true,
  },
  {
    name: "import-folder",
    says: "After the system's own file window: which folder an imported flow goes in.",
    go: async (page) => {
      await page.goto("/?seed=versions");
      await page.evaluate(() => {
        const { __memoryHost: host } = window as unknown as { __memoryHost: Host };
        host.next.importFile = {
          name: "sample.new.json",
          text: JSON.stringify({ id: "sample.new", version: "1.0.0", stages: [] }),
        };
      });
      await fileCommand(page, "Import…");
      await dialog(page, "Where does sample.new go?");
    },
    still: true,
  },
  {
    name: "exported",
    says: "After the system's own file window: a flow is exported.",
    go: async (page) => {
      await listing(page);
      await fileCommand(page, "Export…");
      await expect(page.getByTestId("note")).toContainText("Exported to");
    },
  },
  {
    name: "add-step",
    says: "The list of steps that can be added.",
    go: async (page) => {
      await review(page);
      await page.getByTestId("add-step").click();
      await expect(page.getByTestId("add-branch")).toBeVisible();
    },
  },
  {
    name: "add-step-hover",
    says: "The pointer is on one of the steps that can be added.",
    go: async (page) => {
      await review(page);
      await page.getByTestId("add-step").click();
      await page.getByTestId("add-branch").hover();
    },
    still: true,
  },
  {
    name: "step-added",
    says: "A step was just added: not saved yet, with what is missing in the issues.",
    go: async (page) => {
      await review(page);
      await page.getByTestId("add-step").click();
      await page.getByTestId("action-step:repos.find").click();
      await expect(page.locator(".tag.dirty")).toBeVisible();
    },
  },
  {
    name: "undo-and-redo",
    says: "Undo and Redo can both be used.",
    go: async (page) => {
      await listing(page);
      await title(page, "List them once");
      await page.getByLabel("Description").fill("Changed twice.");
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(page.getByRole("button", { name: "Redo" })).toBeEnabled();
      await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();
    },
  },
  {
    name: "invalid-field",
    says: "A value that is not allowed: marked at its field, at its step and in the issues.",
    go: async (page) => {
      await listing(page);
      await page.getByTestId("node-scan").click();
      await page.getByLabel("Max depth").fill("9");
      await expect(page.getByTestId("loosened-max_depth")).toBeVisible();
    },
  },
  {
    name: "issue-in-the-json",
    says: "An issue that was picked: its place in the JSON is marked.",
    go: async (page) => {
      await listing(page);
      await page.getByTestId("node-scan").click();
      await page.getByLabel("Max depth").fill("9");
      await page.getByRole("button", { name: /Problem: Outside the allowed limit/ }).click();
      await expect(page.locator(".cm-lintRange-error").first()).toBeVisible();
    },
  },
  {
    name: "invalid-json",
    says: "JSON that cannot be read: the last good graph and its fields, out of use.",
    go: async (page) => {
      await listing(page);
      await page.getByTestId("tab-split").click();
      await page.getByTestId("node-scan").click();
      await page.locator(".cm-content").click();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.type("oops");
      await expect(page.getByTestId("stale-banner")).toBeVisible();
    },
  },
  {
    name: "json-selection",
    says: "Text selected in the JSON, over the line the cursor is in.",
    go: async (page) => {
      await review(page, "json");
      await page.locator(".cm-line").nth(3).click();
      await page.keyboard.press("Home");
      for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowDown");
    },
    still: true,
  },
  {
    name: "tip-hover",
    says: "The pointer is on a step: the tip says the whole name.",
    go: async (page) => {
      await seed(page, long);
      await openFlow(page, long.id);
      await dismiss(page);
      await page.getByTestId("node-step_04").hover();
      await expect(page.getByRole("tooltip")).toBeVisible();
    },
    still: true,
  },
  {
    name: "tip-focus",
    says: "The keyboard is on a route of a branch: the tip says the whole condition.",
    go: async (page) => {
      await review(page, "split");
      await page.getByRole("button", { name: "any: steps.scan.output.count > 0" }).focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(page.getByRole("tooltip")).toContainText("steps.scan.output.count > 0");
    },
    still: true,
  },
  {
    name: "crowded-branch",
    says: "A branch with 14 cases.",
    go: async (page) => {
      await seed(page, crowded);
      await openFlow(page, crowded.id);
      await dismiss(page);
    },
  },
  {
    name: "connecting",
    says: "A route is being drawn from one step to another.",
    go: async (page) => {
      await listing(page);
      const a = await page
        .locator('[data-testid="node-scan"] [data-handleid="on:failed"]')
        .boundingBox();
      const b = await page.getByTestId("node-share").boundingBox();
      if (!a || !b) throw new Error("no boxes");
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x - 60, b.y - 20, { steps: 12 });
    },
    still: true,
  },
  {
    name: "engine-too-old",
    says: "A flow that needs a newer engine than the one chosen.",
    go: async (page) => {
      await page.goto("/");
      await openFlow(page, "sample.review");
      await expect(
        page.getByRole("button", { name: /Problem: Needs a newer engine/ }),
      ).toBeVisible();
    },
  },
  {
    name: "filter-nothing",
    says: "Empty: no flow has the words of the filter, while one is open.",
    go: async (page) => {
      await review(page);
      await page.getByLabel("Filter flows").fill("nothing like it");
    },
    still: true,
  },
  {
    name: "unsaved-switch",
    says: "The question before unsaved changes are dropped for another folder.",
    go: async (page) => {
      await listing(page);
      await title(page, "Changed");
      await page.evaluate(() => {
        const { __memoryHost: host } = window as unknown as { __memoryHost: Host };
        host.next.folder = "/memory/tamma-desktop";
      });
      await changeFolder(page, "product");
      await dialog(page, "Drop unsaved changes?");
    },
    still: true,
  },
  {
    name: "checkout-unreadable",
    says: "The Desktop folder cannot be read.",
    go: async (page) => {
      await page.goto("/");
      await failNext(page, "listFlows", "the folder cannot be read: permission denied");
      await page.evaluate(() => {
        const { __memoryHost: host } = window as unknown as { __memoryHost: Host };
        host.next.folder = "/memory/tamma-desktop";
      });
      await changeFolder(page, "product");
      await expect(page.getByTestId("list-error")).toContainText("permission denied");
    },
  },
  {
    name: "not-a-checkout",
    says: "The folder picked is not the right one.",
    go: async (page) => {
      await page.goto("/");
      await page.evaluate(() => {
        const { __memoryHost: host } = window as unknown as { __memoryHost: Host };
        host.next.folder = "/memory/somewhere-else";
      });
      await changeFolder(page, "flows");
      await expect(page.getByTestId("note")).toBeVisible();
    },
  },
  {
    name: "no-checkout",
    says: "The first start: the flows come from GitHub; a developer's own folders are a link away.",
    go: async (page) => {
      await page.goto("/?seed=none");
      await expect(page.getByRole("heading", { name: "Flows from GitHub" })).toBeVisible();
      await expect(page.getByTestId("folder-state")).toHaveCount(0);
    },
  },
  {
    name: "settings",
    says: "The settings: the flows from GitHub, the engine, the colours; a developer's own folders closed.",
    go: async (page) => {
      await review(page);
      await openSettings(page);
    },
  },
  {
    name: "settings-own-folders",
    says: "The settings with a developer's own folders open: the flows folder, each source's, and any editor copy in use.",
    go: async (page) => {
      await review(page);
      await openOwnFolders(page);
    },
  },
  {
    name: "folder-unreadable",
    says: "The sidebar says in a word that the flows folder cannot be read.",
    go: async (page) => {
      await review(page);
      await failNext(page, "listFlows", "the folder cannot be read: permission denied");
      await page.evaluate(() => {
        const { __memoryHost: host } = window as unknown as { __memoryHost: Host };
        host.next.folder = "/memory/flows";
      });
      await changeFolder(page, "flows");
      await expect(page.getByTestId("folder-state")).toHaveText("Flows folder unreadable");
    },
  },
  {
    name: "messages",
    says: "Several messages: the most serious above the work, the others at the top of the problems.",
    go: async (page) => {
      await page.goto("/");
      await page.evaluate(() => {
        const { __memoryHost: host } = window as unknown as { __memoryHost: Host };
        host.files.set(
          "/memory/tamma-desktop/crates/tamma-workflows/flows/shared-flow.schema.json",
          "{ broken",
        );
        host.next.folder = "/memory/tamma-desktop";
      });
      await changeFolder(page, "product");
      await openFlow(page, "sample.repos.list");
      await title(page, "Changed");
      await failNext(page, "writeFlow", "the disk is full");
      await page.getByTestId("save").click();
      await expect(page.getByTestId("contract-error")).toBeVisible();
      await expect(page.getByTestId("note")).toContainText("the disk is full");
    },
  },
  {
    name: "schema-unreadable",
    says: "A rule file in the Desktop folder is broken: the editor says what it checks against.",
    go: async (page) => {
      await page.goto("/");
      await page.evaluate(() => {
        const { __memoryHost: host } = window as unknown as { __memoryHost: Host };
        host.files.set(
          "/memory/tamma-desktop/crates/tamma-workflows/flows/shared-flow.schema.json",
          "{ broken",
        );
        host.next.folder = "/memory/tamma-desktop";
      });
      await changeFolder(page, "product");
      await expect(page.getByTestId("flow-sample.review")).toBeVisible();
      await openFlow(page, "sample.review");
      await expect(page.getByTestId("contract-error")).toBeVisible();
    },
  },
  {
    name: "save-failed",
    says: "A save that failed.",
    go: async (page) => {
      await listing(page);
      await title(page, "Changed");
      await failNext(page, "writeFlow", "the disk is full");
      await page.getByTestId("save").click();
      await expect(page.getByTestId("note")).toContainText("the disk is full");
    },
  },
  {
    name: "saved",
    says: "A save that went well.",
    go: async (page) => {
      await listing(page);
      await title(page, "Changed");
      await page.getByTestId("save").click();
      await expect(page.getByTestId("note")).toContainText("Saved");
    },
  },
  {
    name: "save-refused",
    says: "A save that is refused: the version is not enough for the change.",
    go: async (page) => {
      await page.goto("/?seed=versions");
      await onlyThere(page);
      await page.getByTestId("flow-sample.tidy").click();
      await page.getByTestId("tab-graph").click();
      await page.getByLabel("Version", { exact: true }).fill("1.1.2");
      await page.getByTestId("save").click();
      await dialog(page, "1.1.2 is not enough");
    },
    still: true,
  },
  {
    name: "new-version",
    says: "A new version of a pack is being made: a playbook in it needs a version too.",
    go: async (page) => {
      await playbook(page);
      await page.getByTestId("version-select").selectOption("1.1.0");
      await page.getByTestId("new-version").click();
      await page.getByTestId("part-quick-card").click();
      await page.getByLabel("Title").fill("Sample: make a better card");
      await page.getByTestId("part-paper-plane").click();
      await expect(page.getByTestId("raise-note")).toBeVisible();
    },
  },
  {
    name: "published-unknown",
    says: "Nobody can say what is published.",
    go: async (page) => {
      await page.goto("/");
      await nobodyKnows(page);
      await openFlow(page, "sample.repos.list");
      await expect(page.getByTestId("published-unknown")).toBeVisible();
    },
  },
  {
    name: "buttons-focus",
    says: "The keyboard is on Save.",
    go: async (page) => {
      await listing(page);
      await title(page, "Changed");
      await page.getByTestId("save").focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
    },
    still: true,
  },
  {
    name: "sidebar-focus",
    says: "The keyboard is on the flow that is open, in the sidebar.",
    go: async (page) => {
      await review(page);
      await page.getByTestId("flow-sample.review").focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
    },
    still: true,
  },
  {
    name: "sidebar-hover",
    says: "The pointer is on a flow in the sidebar.",
    go: async (page) => {
      await review(page);
      await page.getByTestId("flow-sample.repos.list").hover();
    },
    still: true,
  },
  {
    name: "mode-focus",
    says: "The keyboard is on the choice of light, dark or as the system, in the settings.",
    go: async (page) => {
      await review(page);
      await (await openSettings(page)).getByTestId("mode").focus();
    },
    still: true,
  },
  {
    name: "run-empty",
    says: "The Run panel with no flow opened.",
    go: async (page) => {
      await page.goto("/");
      await expect(page.getByTestId("flow-sample.review")).toBeVisible();
      await page.getByTestId("side-run").click();
    },
  },
  {
    name: "run-stand-ins",
    says: "Stand-in results, one of which cannot be read.",
    go: async (page) => {
      await withProject(page);
      await page.getByTestId("add-stand-in").selectOption("ask");
      await page.getByLabel("Outcome for ask").selectOption("rejected");
      await page.getByLabel("Outputs for ask").fill('{"answer": "not yet"}');
      await page.getByTestId("add-stand-in").selectOption("scan");
      await page.getByLabel("Outcome for scan").selectOption("found");
      await page.getByLabel("Outputs for scan").fill('{"count": 9');
    },
  },
  {
    name: "run-graph",
    says: "A paused run in the graph, with the panel closed.",
    go: async (page) => {
      await paused(page);
      await page.locator("#inspector-toggle").click();
      await expect(page.getByTestId("graph-simulated")).toBeVisible();
    },
  },
  {
    name: "run-events",
    says: "The events of a run.",
    go: async (page) => {
      await finished(page);
      await page.getByTestId("run-tab-events").click();
    },
  },
  {
    name: "run-aborted",
    says: "A run that was aborted.",
    go: async (page) => {
      await paused(page);
      await page.getByTestId("order-abort").click();
      await expect(page.getByTestId("run-status")).not.toHaveText(/Paused|Running/);
    },
  },
  {
    name: "run-list",
    says: "The runs there were, under what a next one needs.",
    go: async (page) => {
      await finished(page);
      await page.getByTestId("run-back").click();
      await expect(page.getByTestId("run-item").first()).toBeVisible();
      await page.getByTestId("run-item").first().scrollIntoViewIfNeeded();
    },
  },
  {
    name: "run-replay-ready",
    says: "The Run panel before a replay, with a recording chosen.",
    go: async (page) => replay(page, await recordRun(), "1.3.0"),
  },
  {
    name: "run-replay-cut-off",
    says: "A replay of a recording that was cut off: nothing can be said of the rest.",
    go: async (page) => {
      const lines = (await recordRun()).split("\n");
      await replay(page, [...lines.slice(0, -5), '{"type":"stage.fin'].join("\n"));
      await page.getByTestId("run").click();
      await expect(page.getByTestId("diff-summary")).toContainText("incomplete");
    },
  },
  {
    name: "run-no-runner",
    says: "The Run panel where the Desktop folder has no runner.",
    go: async (page) => {
      await runnable(page);
      await page.evaluate(() => {
        const { __memoryHost: host } = window as unknown as { __memoryHost: Host };
        host.runner.status = {
          state: "missing",
          why: "This Desktop folder has no flow runner yet. Flows can be edited and checked, but not run.",
          issue: "Tam-ma/tamma-desktop#963",
        };
      });
      await page.getByTestId("side-inspector").click();
      await page.getByTestId("side-run").click();
      await expect(page.getByTestId("no-runner")).toBeVisible();
    },
  },
  {
    name: "run-going-elsewhere",
    says: "A run that is going, said beside the Versions view.",
    go: async (page) => {
      await paused(page);
      await versionsPage(page, "compare");
      await expect(page.getByTestId("run-going")).toBeVisible();
    },
  },
  {
    name: "versions-empty",
    says: "Versions: a flow with one version has nothing to compare.",
    go: async (page) => {
      await listing(page);
      await versionsPage(page, "compare");
    },
  },
  {
    name: "versions-history-origin",
    says: "Versions: a version that is on origin/main only.",
    go: async (page) => {
      await page.goto("/?seed=versions");
      await onlyThere(page);
      await page.getByTestId("flow-sample.tidy").click();
      await versionsPage(page, "history");
    },
  },
  {
    name: "versions-compare-branch",
    says: "Versions: one condition changed, and the routes beside it stayed as they were.",
    go: async (page) => {
      await seed(page, ...keptRoute);
      await openFlow(page, "sample.kept");
      await versionsPage(page, "compare");
      const graph = page.getByTestId("graph-diff");
      await expect(graph.getByRole("button", { name: /to archive: steps/ })).toBeVisible();
    },
  },
  {
    name: "versions-change-picked",
    says: "Versions: one change is picked, and its step is selected in the graph.",
    go: async (page) => {
      await compareTidy(page);
      await page.getByRole("button", { name: /Step note was removed/ }).click();
    },
  },
  {
    name: "versions-pack-compare",
    says: "Versions: two versions of a whole pack.",
    go: async (page) => {
      await openSheet(page);
      await versionsPage(page, "history");
      await page.getByTestId("scope-file").check();
      await page.getByRole("button", { name: "What changed in 1.1.1" }).click();
    },
  },
  {
    name: "versions-releases-unknown",
    says: "Versions: which releases run a flow is not known for this source.",
    go: async (page) => {
      await openTidy(page);
      await versionsPage(page, "releases");
    },
  },
  ...RELEASE_SCENES,
  {
    name: "publish-draft",
    says: "Publish: what changed in plain words, and the coding agent that reviews it.",
    go: async (page) => {
      await publishing(page);
      await expect(page.getByTestId("publish-check")).toBeEnabled();
    },
  },
  {
    name: "publish-on-hold",
    says: "Publish: the folder is on hold, and why.",
    go: async (page) => {
      const why = "Publishing Lite flows is on hold for now: this is a made-up reason.";
      await publishing(page, { holds: [{ folder: "lite", why }] });
      await expect(page.getByTestId("held")).toBeVisible();
    },
  },
  {
    name: "publish-callers",
    says: "Publish: the callers a new major version leaves behind, and a new version of one made to go along.",
    go: async (page) => {
      await openTidyWithEngine(page);
      await page.getByTestId("publish-open").click();
      await page.getByTestId("publish-caller-sample.digest").getByRole("button").click();
      await expect(page.getByTestId("publish-also-sample.digest")).toBeChecked();
      await page.getByTestId("publish-behind").scrollIntoViewIfNeeded();
    },
  },
  {
    name: "publish-unfinished",
    says: "Publish: started and not finished: a link to GitHub, and the way to forget its note here.",
    go: async (page) => {
      await asked(page, { leaves: true });
      await page.getByTestId("publish-yes").click();
      await expect(page.getByTestId("note")).toBeVisible();
    },
  },
  {
    name: "publish-elsewhere",
    says: "Publish: the notes are in use, so this publish may be going on: a link to GitHub, and nothing to forget.",
    go: async (page) => {
      const note = {
        place: "unfinished" as const,
        id: "a",
        publish: "another-publish",
        name: "a".repeat(40),
        branch: "flow/lite-sample-pack-1.1.1",
        versions: [{ folder: "lite", id: "sample-pack", version: "1.1.1" }],
        never: null,
        pull: null,
        contents: null,
        stranger: false,
        broken: null,
        path: null,
        busy: "in-use" as const,
        mark: "a-made-up-mark",
      };
      await publishing(page, { left: [note] });
      await expect(page.getByRole("button", { name: "Look again" })).toBeVisible();
    },
  },
  {
    name: "publish-no-note",
    says: "Publish: something has the name of a note and can never be read as one: a link to GitHub, and the way to set it aside.",
    go: async (page) => {
      const note = {
        place: "unfinished" as const,
        id: "a",
        publish: null,
        name: "a".repeat(40),
        branch: null,
        versions: [],
        never: null,
        pull: null,
        contents: null,
        stranger: false,
        broken: "no-note" as const,
        path: `/made-up/unfinished/${"a".repeat(40)}.json`,
        busy: null,
        mark: null,
      };
      await publishing(page, { left: [note] });
      await expect(page.getByRole("button", { name: "Set it aside" })).toBeVisible();
    },
  },
  {
    name: "publish-no-folder",
    says: "Publish: something is where the folder of the notes belongs: a link to GitHub, and the way to set it aside.",
    go: async (page) => {
      const note = {
        place: "unfinished" as const,
        id: "",
        publish: null,
        name: "",
        branch: null,
        versions: [],
        never: null,
        pull: null,
        contents: null,
        stranger: false,
        broken: "no-note" as const,
        path: "/made-up/unfinished",
        busy: null,
        mark: null,
      };
      await publishing(page, { left: [note] });
      await expect(page.getByRole("button", { name: "Set it aside" })).toBeVisible();
    },
  },
  {
    name: "publish-earlier-version",
    says: "Publish: what an earlier version of the app noted, a line for each, above a draft that can be published.",
    go: async (page) => {
      const note = {
        publish: null,
        versions: [],
        never: null,
        contents: null,
        stranger: false,
        broken: null,
        path: null,
        busy: null,
        mark: "a-made-up-mark",
      };
      const [one, two] = ["flow/lite-sample-pack-1.1.0", "flow/local-sample.one-1.0.0"];
      await publishing(page, {
        left: [
          { ...note, place: "merges", id: "5", name: "5", branch: one, pull: 5 },
          { ...note, place: "publishes", id: "p", name: "p", branch: two, pull: null },
        ],
      });
      await expect(page.getByTestId("earlier-note")).toHaveCount(2);
      await expect(page.getByTestId("publish-check")).toBeEnabled();
    },
  },
  {
    name: "publish-forgets",
    says: "Publish: the question before flows are closed whose points must still be fixed.",
    go: async (page) => {
      await asked(page, findings);
      const publish = page.getByTestId("publish");
      await publish.getByRole("button", { name: "Cancel" }).click();
      await publish.getByRole("button", { name: "Close" }).click();
      await page.evaluate(() => {
        const { __memoryHost: host } = window as unknown as {
          __memoryHost: Host & { files: Map<string, string> };
        };
        const [layout] = [...host.files].filter(([path]) => path.endsWith("/flows.json"));
        host.files.set("/memory/other-flows/flows.json", layout?.[1] ?? "");
        host.next.folder = "/memory/other-flows";
      });
      await changeFolder(page, "flows");
      await dialog(page, "will not be remembered");
    },
    still: true,
  },
  {
    name: "publish-no-agent",
    says: "Publish: no coding agent is ready to review, and why each one is not.",
    go: async (page) => {
      await publishing(page, nobody);
      await expect(page.getByTestId("no-agent")).toBeVisible();
    },
  },
  {
    name: "publish-checking",
    says: "Publish: the flows repository's checks at work.",
    go: (page) => atStep(page, "check", "+ tools/check.py --json"),
  },
  {
    name: "publish-reviewing",
    says: "Publish: the coding agent reads what changed.",
    go: (page) => atStep(page, "review", "+ claude --print"),
  },
  {
    name: "publish-refused",
    says: "Publish: the checks found a problem, shown under its file.",
    go: async (page) => {
      await publishing(page, refused);
      await page.getByTestId("publish-check").click();
      await expect(page.getByTestId("publish-failed")).toBeVisible();
    },
  },
  {
    name: "publish-clean",
    says: "Publish: the review found nothing to fix; one yes opens its pull request, which people merge.",
    go: (page) => asked(page),
  },
  {
    name: "publish-findings",
    says: "Publish: what the review found, at its step; the one button leads to it.",
    go: async (page) => {
      await asked(page, findings);
      await expect(page.getByTestId("publish-fix")).toBeVisible();
    },
  },
  {
    name: "publish-anyway",
    says: "Publish: its pull request is opened as it is, with a reason for what must be fixed.",
    go: async (page) => {
      await asked(page, findings);
      await page.getByTestId("publish-anyway").click();
      await page.getByTestId("finding-reason").fill("The owner asked for it as it is.");
    },
  },
  {
    name: "publish-unreviewed",
    says: "Publish: nobody could review it, so it cannot be sent; the agent's own words are under Details.",
    go: async (page) => {
      await asked(page, unreviewed);
      await page.getByText("Details").click();
      await expect(page.getByTestId("review-details")).toBeVisible();
    },
  },
  {
    name: "publish-opened",
    says: "Publish: its pull request was opened with what was reviewed; people merge it on GitHub.",
    go: async (page) => {
      await ends(page, { state: "opened", pull: PULL, contents: "reviewed" });
      await expect(page.getByTestId("opened")).toBeVisible();
    },
  },
  {
    name: "publish-other-contents",
    says: "Publish: its pull request was opened, but not with what was reviewed.",
    go: async (page) => {
      await ends(page, { state: "opened", pull: PULL, contents: "other" });
      await expect(page.getByTestId("opened")).toHaveAttribute("data-contents", "other");
    },
  },
  {
    name: "publish-branch-exists",
    says: "Publish: its branch is on GitHub already, so nothing was sent, with a link to its pull requests.",
    go: async (page) => {
      await ends(page, { state: "exists", branch: "flow/lite-sample-pack-1.1.1", pull: null });
      await expect(page.getByTestId("exists")).toBeVisible();
    },
  },
  {
    name: "publish-busy",
    says: "Publish: the notes on this computer are in use, so nothing was sent.",
    go: async (page) => {
      const message = "the notes of publishes are in use right now: try again";
      const failed = { state: "failed", step: "push", message, fate: "busy" };
      await ends(page, { ...failed, missing: [], report: null, log: [] });
      await expect(page.getByTestId("publish-failed")).toContainText("in use right now");
    },
  },
  {
    name: "publish-deploying",
    says: "Published, and being deployed now.",
    go: async (page) => {
      await merged(page, deploying);
      await reach(page, "going");
    },
  },
  {
    name: "publish-deploy-failed",
    says: "Published, and its deploy failed: why, and the one button to the run.",
    go: async (page) => {
      await merged(page, deployFailed);
      await reach(page, "failed");
    },
  },
  {
    name: "publish-live",
    says: "Published, and live: Lite reads it, and the deploy that waits for the gateway ended well.",
    go: async (page) => {
      await merged(page, live);
      await reach(page, "live");
    },
  },
  {
    name: "publish-not-used",
    says: "Published, and the Desktop app doesn't use it yet: neither an error nor a wait.",
    go: async (page) => {
      await page.goto("/?seed=versions");
      await act(page, desktopPublished);
      await page.getByTestId("flow-sample.digest").click();
      await expect(page.getByTestId("flow-id")).toHaveText("sample.digest");
      await page.getByTestId("publish-open").click();
      await reach(page, "published");
    },
  },
  {
    name: "publish-not-used-brain",
    says: "Published, and Brain's servers don't use it yet: it has no deploy of its own either.",
    go: async (page) => {
      await page.goto("/");
      await act(page, brainPublished);
      await page.getByTestId("source-brain").click();
      await page.getByTestId("flow-sample-build").click();
      await page.getByTestId("version-select").selectOption("1.0.0");
      await expect(page.getByTestId("flow-version")).toHaveText("v1.0.0");
      await page.getByTestId("publish-open").click();
      await reach(page, "published");
    },
  },
  {
    name: "publish-use-unknown",
    says: "Published, and nobody can tell yet whether the product uses it.",
    go: async (page) => {
      await merged(page, liveUnknown);
      await reach(page, "published-unknown");
    },
  },
  ...ACTION_SCENES,
  ...LITE_SCENES(),
  ...GITHUB_SCENES(),
];

/** Lite's runs, each played from what its real runner wrote for the made-up pack. */
function LITE_SCENES(): Scene[] {
  const status = (page: Page) => page.getByTestId("run-status");
  const paused = async (page: Page) => {
    await openLite(page, { run: "paused-aborted", code: 3 });
    await asPaused(page);
    await page.getByTestId("run").click();
    await expect(status(page)).toHaveText("Paused");
  };
  const sandbox = async (page: Page) => {
    await openLite(page, { run: "sandbox" });
    await asSandbox(page);
  };
  return (
    [
      {
        name: "lite-run-ready",
        says: "The Run tab of a Lite playbook, with the runner of the release the flows name.",
        go: async (page) => {
          await openLite(page, {});
          await expect(page.getByTestId("run-program")).toHaveText("From its release");
        },
      },
      {
        name: "lite-run-paused",
        says: "A dry run paused at a breakpoint, on the playbook's graph.",
        go: paused,
      },
      {
        name: "lite-run-aborted",
        says: "The same run, stepped, resumed and then aborted: each step says how it ended.",
        go: async (page) => {
          await paused(page);
          await page.getByTestId("order-step").click();
          await expect(page.getByTestId("ran-fly-1")).toBeVisible();
          await page.getByTestId("order-resume").click();
          await expect(page.getByTestId("ran-judge-1")).toBeVisible();
          await page.getByTestId("order-abort").click();
          await expect(status(page)).toHaveText("Aborted");
        },
      },
      {
        name: "lite-run-sandbox-ready",
        says: "A sandbox run before it starts, with a result for a step and a person's answer.",
        go: sandbox,
      },
      {
        name: "lite-run-sandbox-finished",
        says: "That sandbox run, finished: a step that failed, and one that needs attention.",
        go: async (page) => {
          await sandbox(page);
          await page.getByTestId("run").click();
          await expect(status(page)).toHaveText("Finished");
        },
      },
      {
        name: "lite-run-replay-differs",
        says: "A replay compared with its recording, with the differences at their visits.",
        go: async (page) => {
          await openLite(page, { run: "replay-differs", code: 1 });
          await setNext(page, {
            recording: {
              path: "/Users/owner/recordings/paper-plane.jsonl",
              text: liteRun("sandbox"),
            },
          });
          await page.getByTestId("mode-replay").click();
          await page.getByTestId("pick-recording").click();
          await page.getByTestId("run").click();
          await expect(page.getByTestId("diff-summary")).toContainText("difference");
        },
      },
      {
        name: "lite-run-get",
        says: "The version the flows name, not on this computer yet: downloaded as the Run tab opens, with its size and how far.",
        go: async (page) => {
          await openLite(page, {
            status: liteToGet,
            release: { downloads: [30_000_000], holdGet: true },
          });
          await expect(page.getByTestId("runner-getting").getByRole("progressbar")).toHaveAttribute(
            "value",
            "30000000",
          );
        },
      },
      {
        name: "lite-run-get-failed",
        says: "When it could not be downloaded: why, plainly, and to try again.",
        go: async (page) => {
          await openLite(page, {
            status: liteToGet,
            release: { getFails: "GitHub cannot be reached" },
          });
          await expect(page.getByTestId("get-again")).toBeVisible();
        },
      },
      {
        name: "lite-run-internet-once",
        says: "Nothing kept and no internet: the internet is needed once, and to try again.",
        go: async (page) => {
          await openLite(page, { status: liteOffline });
          await expect(page.getByTestId("look-again")).toHaveText("Try again");
        },
      },
      {
        name: "lite-run-tools",
        says: "An older release's first run on a computer: its tools are downloaded once, with how much and how far.",
        go: async (page) => {
          await openLite(page, { status: liteFirstRun(), run: "dry-run", tools: [toolsGetting] });
          await page.getByTestId("run").click();
          await expect(page.getByTestId("lite-tools")).toContainText("about 40%");
        },
      },
      {
        name: "lite-run-tools-failed",
        says: "When those tools could not be downloaded: a plain reason, npm's words under Details, and to try again.",
        go: async (page) => {
          await openLite(page, { status: liteFirstRun(), run: "dry-run", tools: [toolsFailed] });
          await page.getByTestId("run").click();
          await expect(page.getByTestId("tools-again")).toBeVisible();
        },
      },
      {
        name: "lite-run-not-available",
        says: "A release with no runner for this computer: a plain reason, why under Details, and to try again.",
        go: async (page) => {
          await openLite(page, { status: liteNotAvailable });
          await expect(page.getByTestId("look-again")).toHaveText("Try again");
        },
      },
      {
        name: "lite-run-none-named",
        says: "Flows that name no Lite runner yet: said plainly, nothing run, and no other offered.",
        go: async (page) => {
          await openLite(page, { status: liteNoneNamed });
          await expect(page.getByTestId("look-again")).toHaveText("Try again");
        },
      },
    ] satisfies Scene[]
  ).map((s) => ({ ...s, folder: "lite-runner" }));
}

/** The app's own copy of the flows from GitHub, in a made-up state (`?github=`). */
async function fromGitHub(page: Page, state: string) {
  await page.goto(`/?github=${state}`);
}

/** The window with the copy made, and the sidebar's flows listed. */
async function withCopy(page: Page, state: string) {
  await fromGitHub(page, state);
  await expect(page.getByTestId("copy-status")).toBeVisible();
  await expect(page.getByTestId("flow-sample.review")).toBeVisible();
}

function GITHUB_SCENES(): Scene[] {
  return [
    {
      name: "github-sign-in",
      says: "The first start: use the GitHub sign-in this computer already has?",
      go: async (page) => {
        await fromGitHub(page, "first-run");
        await expect(page.getByTestId("use-gh")).toBeVisible();
      },
    },
    {
      name: "github-sign-in-code",
      says: "The first start, in a build with its own GitHub sign-in: the code to enter on GitHub.",
      go: async (page) => {
        await fromGitHub(page, "first-run-code");
        await page.getByTestId("sign-in-code").click();
        await expect(page.getByTestId("device-code")).toBeVisible();
      },
    },
    {
      name: "github-copying",
      says: "The flows are being copied from GitHub for the first time.",
      go: async (page) => {
        await fromGitHub(page, "copying");
        await expect(page.getByTestId("copy-progress")).toBeVisible();
      },
    },
    {
      name: "github-up-to-date",
      says: "The window once the copy is made: no folders in the sidebar, and a small Up to date.",
      go: async (page) => {
        await withCopy(page, "up-to-date");
        await pickSetting(page, "engine", "2");
        await openFlow(page, "sample.review");
      },
    },
    {
      name: "github-behind",
      says: "GitHub has 3 changes the copy does not have yet: Update gets them.",
      go: (page) => withCopy(page, "behind"),
    },
    {
      name: "github-offline",
      says: "GitHub cannot be reached: the copy can still be read and edited.",
      go: (page) => withCopy(page, "offline"),
    },
    {
      name: "github-no-access",
      says: "The account signed in cannot open the flows on GitHub.",
      go: async (page) => {
        await fromGitHub(page, "no-access");
        await expect(page.getByTestId("gate")).toContainText("No access");
      },
    },
    {
      name: "github-signed-out",
      says: "Signed out: the copy can still be read, and Sign in is beside the state.",
      go: (page) => withCopy(page, "signed-out"),
    },
    {
      name: "github-settings",
      says: "Settings: the account, where the copy is, and folders for developers.",
      go: async (page) => {
        await withCopy(page, "up-to-date");
        await openSettings(page);
        await dialog(page, "For developers");
      },
      still: true,
    },
    {
      name: "github-details",
      says: "Details: the copy's commit, and the version of every source's rules and runner.",
      go: async (page) => {
        await withCopy(page, "up-to-date");
        await page.getByTestId("copy-status").getByRole("button", { name: "Details" }).click();
        await dialog(page, "Rules and runners");
      },
      still: true,
    },
    {
      name: "github-fetch-failed",
      says: "Lite's rules could not be downloaded: the copy from before is used, and the window says so.",
      go: async (page) => {
        await withCopy(page, "fetch-failed");
        await expect(page.getByTestId("github-note")).toBeVisible();
      },
    },
    {
      name: "github-fetch-failed-details",
      says: "Details of rules whose download was not the file expected, with their checksum.",
      go: async (page) => {
        await withCopy(page, "fetch-failed");
        await page.getByTestId("copy-status").getByRole("button", { name: "Details" }).click();
        await dialog(page, "was not the file expected");
      },
      still: true,
    },
  ];
}

/** The lists that a system draws itself when they open, and a page cannot be seen with open. */
export const NOT_PICTURED = [
  "The open lists of versions, engines and colours, and the windows to pick a folder or a file: the system draws them, in the mode the window has.",
];
