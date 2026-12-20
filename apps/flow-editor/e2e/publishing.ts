import { expect, type Page } from "@playwright/test";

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

const deploys = (channel: string, version: string, state = "SUCCESS") => ({
  pageInfo: { hasNextPage: false },
  nodes: [
    {
      createdAt: "2026-12-20T10:00:00Z",
      payload: {
        schema: "tamma.flow-deployment.v1",
        target: "lite",
        channel,
        active: { "sample-pack": version },
      },
      latestStatus: { state },
    },
  ],
});

/** A pull request that is merged, in use in staging, and on its way to production. */
export const deploying = {
  answer: {
    pullRequests: {
      nodes: [
        {
          number: 7,
          url: "https://example.invalid/pull/7",
          state: "MERGED",
          mergeCommit: { oid: "c".repeat(40) },
        },
      ],
    },
    lite_staging: deploys("staging", "1.1.1"),
    lite_production: deploys("production", "1.1.0"),
  },
  deployAnswer: { run: { status: "in_progress", conclusion: null }, report: null },
};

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
          status: "not_run",
        })),
      },
      log: ["+ tools/check.py --json"],
    },
  ],
};
