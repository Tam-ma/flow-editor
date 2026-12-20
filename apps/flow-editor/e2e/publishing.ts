import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { openTidy } from "./versions.ts";

const PACK = "/memory/flows/lite/sample-pack/1.1.1.json";

/** Changes what the page's in-memory publisher goes through, or what GitHub answers it. */
export const act = (page: Page, change: object) =>
  page.evaluate((c) => {
    const { __memoryHost: host } = window as unknown as { __memoryHost: { publisher: object } };
    Object.assign(host.publisher, c);
  }, change);

/** Opens the sample pack's draft, which says what it needs, as a new version must. */
export async function openDraftPack(page: Page) {
  await page.goto("/");
  await page.evaluate((path) => {
    const { __memoryHost: host } = window as unknown as {
      __memoryHost: { files: Map<string, string> };
    };
    const pack = JSON.parse(host.files.get(path) ?? "");
    pack.workflows[0].requires = { engine: ">=3", gateway: ">=0.2.0" };
    host.files.set(path, `${JSON.stringify(pack, null, 2)}\n`);
  }, PACK);
  await page.getByTestId("source-lite").click();
  await page.getByTestId("part-paper-plane").click();
  await expect(page.getByTestId("flow-id")).toContainText("paper-plane");
}

/** The deploy that brought each version. */
const RUNS: Record<string, { commit: string; id: number }> = {
  "1.1.0": { commit: "b".repeat(40), id: 1 },
  "1.1.1": { commit: "c".repeat(40), id: 2 },
};

const deploys = (channel: string, version: string, state = "SUCCESS") => ({
  pageInfo: { hasNextPage: false },
  nodes: [
    {
      createdAt: "2026-12-20T10:00:00Z",
      commitOid: RUNS[version]?.commit,
      payload: {
        schema: "tamma.flow-deployment.v1",
        run_id: RUNS[version]?.id,
        run_attempt: 1,
        target: "lite",
        channel,
        active: { "sample-pack": version },
      },
      latestStatus: { state },
    },
  ],
});

/** Pull request 7 with the sample pack's draft. */
const pull = (more: object) => ({
  nodes: [
    {
      number: 7,
      url: "https://example.invalid/pull/7",
      commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
      files: { nodes: [{ path: "lite/sample-pack/1.1.1.json" }] },
      ...more,
    },
  ],
});
const merged = pull({ state: "MERGED", mergeCommit: { oid: "c".repeat(40) } });
const ran = { id: 2, run_attempt: 1, status: "completed" };

/** It waits for a review. */
export const waiting = {
  answer: {
    pullRequests: pull({ state: "OPEN", mergeStateStatus: "BLOCKED" }),
    lite_staging: deploys("staging", "1.1.0"),
    lite_production: deploys("production", "1.1.0"),
  },
};

/** A pull request that is merged, in use in staging, and on its way to production. */
export const deploying = {
  answer: {
    pullRequests: merged,
    lite_staging: deploys("staging", "1.1.1"),
    lite_production: deploys("production", "1.1.0"),
  },
  deployAnswer: {
    run: { id: 2, run_attempt: 1, status: "in_progress", conclusion: null },
    report: null,
  },
};

export const deployed = {
  answer: { ...deploying.answer, lite_production: deploys("production", "1.1.1") },
  deployAnswer: { run: { ...ran, conclusion: "success" }, report: null },
};

/** Staging took it, and production did not. */
export const deployFailed = {
  answer: deploying.answer,
  deployAnswer: {
    run: { ...ran, conclusion: "failure" },
    report: JSON.stringify({
      schema: "tamma.flow-deploy-report.v1",
      targets: [
        {
          target: "lite",
          channel: "staging",
          status: "deployed",
          active: { "sample-pack": "1.1.1" },
        },
        {
          target: "lite",
          channel: "production",
          status: "failed",
          reason: "the gateway did not read the new version in time",
        },
      ],
    }),
  },
};

/** The made-up flows with a history, for a Desktop that runs their engine. */
export async function openTidyWithEngine(page: Page) {
  const path = "../../../packages/source-desktop/contract/action-catalog.stub.json";
  const stub = JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
  stub.engine.current = 2;
  await page.addInitScript((catalog) => {
    type Made = {
      files: Map<string, string>;
      settings: { checkouts: object };
    };
    let host: Made;
    Object.defineProperty(window, "__memoryHost", {
      get: () => host,
      set(made: Made) {
        host = made;
        const folder = "/memory/desktop/crates/tamma-workflows/flows";
        host.files.set(`${folder}/flow-catalog.v1.json`, catalog);
        host.settings = { ...host.settings, checkouts: { desktop: "/memory/desktop" } };
      },
    });
  }, JSON.stringify(stub));
  await openTidy(page);
}

export const refused = {
  before: [
    {
      state: "failed",
      step: "check",
      message: "the check found 1 problem",
      missing: [],
      report: {
        problems: ["lite/sample-pack/1.1.1.json: a made-up problem, to show where it goes"],
        checks: ["released", "main"].map((product) => ({
          source: "lite",
          repository: "Tam-ma/tamma-brain",
          product,
          commit: (product === "main" ? "f" : "e").repeat(40),
          status: "not_run",
        })),
      },
      log: ["+ tools/check.py --json"],
    },
  ],
};

/** A `flows.json` of `main` that says whether a product reads what is deployed to it. */
export const readBy = (product: string, reads: boolean, note: string | null = null) => ({
  index: {
    text: JSON.stringify({
      layout_version: 1,
      targets: {
        [product]: { sources: [product], bucket: "made-up", read_by_product: reads, note },
      },
    }),
  },
});

/** Made up, as every word of these flows is. */
export const NOT_READ = "No release of it reads the store yet.";

/** The made-up pack, published and deployed: the run that waits for the gateway ended well. */
export const live = {
  answer: { ...deployed.answer, ...readBy("lite", true) },
  deployAnswer: deployed.deployAnswer,
};

/** The same, when `flows.json` of `main` could not be read. */
export const liveUnknown = deployed;

/** The made-up Desktop flow of `?seed=versions` that calls the shared one, published and deployed. */
export const desktopDeployed = {
  answer: {
    main: {
      history: {
        nodes: [
          {
            oid: "c".repeat(40),
            associatedPullRequests: {
              nodes: [
                {
                  number: 9,
                  url: "https://example.invalid/pull/9",
                  state: "MERGED",
                  mergeCommit: { oid: "c".repeat(40) },
                  files: { nodes: [{ path: "local/sample.digest/1.1.0.json" }] },
                },
              ],
            },
          },
        ],
      },
    },
    ...Object.fromEntries(
      ["staging", "production"].map((channel) => [
        `desktop_${channel}`,
        {
          pageInfo: { hasNextPage: false },
          nodes: [
            {
              createdAt: "2026-12-20T10:00:00Z",
              commitOid: "c".repeat(40),
              payload: {
                schema: "tamma.flow-deployment.v1",
                run_id: 3,
                run_attempt: 1,
                target: "desktop",
                channel,
                active: { "sample.digest": "1.1.0" },
              },
              latestStatus: { state: "SUCCESS" },
            },
          ],
        },
      ]),
    ),
    ...readBy("desktop", false, NOT_READ),
  },
  deployAnswer: {
    run: { id: 3, run_attempt: 1, status: "completed", conclusion: "success" },
    report: null,
  },
};

const FINDING = {
  file: "lite/sample-pack/1.1.1.json",
  severity: "must_fix",
  earlier: false,
};

/** What a made-up review found: one thing to fix at a step, and a note. */
export const findings = {
  found: {
    agent: "codex",
    name: "Codex 1.2.3",
    model: "made-up-1",
    personal: true,
    why: null,
    details: [],
    files: [],
    findings: [
      {
        ...FINDING,
        pointer: "/workflows/0/stages/1/template",
        message: "The prompt does not say how many folds to mark.",
        change: "Say how many folds, or where to read it.",
      },
      {
        ...FINDING,
        severity: "note",
        pointer: "/workflows/0/stages/0/acceptance_checks",
        message: "The check could name the unit of the size.",
        change: "Write the size in centimetres.",
      },
    ],
    fixed: [],
  },
};

/** No agent could review it. */
export const unreviewed = {
  found: {
    agent: null,
    name: null,
    model: null,
    personal: false,
    why: "Claude Code: it ended with an error",
    details: ["error: a made-up complaint of the agent"],
    files: [],
    findings: [],
    fixed: [],
  },
};

/** Neither agent is ready. */
export const nobody = {
  reviewers: [
    {
      id: "claude",
      name: "Claude Code",
      why: "It is not installed.",
      chosen: false,
      personal: false,
    },
    { id: "codex", name: "Codex", why: "It is not signed in.", chosen: false, personal: false },
  ],
};
