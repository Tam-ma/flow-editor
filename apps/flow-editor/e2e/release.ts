import type { MemoryReleaseSeed } from "@flow-editor/ui";
import { expect, type Page } from "@playwright/test";
import { openFlow } from "./flows.ts";
import type { Scene } from "./scenes.ts";

/** The made-up release a check finds: never a real one. */
export const NEXT = {
  version: "0.2.0",
  notes: "Made-up notes for the pictures: the Run tab remembers the project last picked.",
};

interface Release {
  failNext: Record<string, Error>;
  busy: string | null;
  restarts: number;
}

/** What the made-up updater says from when the page opens. */
export const releaseSays = (page: Page, seed: MemoryReleaseSeed) =>
  page.addInitScript((s) => {
    (window as unknown as { __release: MemoryReleaseSeed }).__release = s;
  }, seed);

/** The next call of `op` of the made-up updater fails with `message`. */
export const releaseFails = (page: Page, op: "check" | "download" | "restart", message: string) =>
  page.evaluate(
    ([name, why]) => {
      const { __memoryHost: host } = window as unknown as { __memoryHost: { release: Release } };
      host.release.failNext[name as string] = new Error(why);
    },
    [op, message],
  );

/** Work of the host's own, such as a publish, that a restart would lose. */
export const releaseBusy = (page: Page, message: string | null) =>
  page.evaluate((m) => {
    const { __memoryHost: host } = window as unknown as { __memoryHost: { release: Release } };
    host.release.busy = m;
  }, message);

export const restarts = (page: Page) =>
  page.evaluate(() => {
    const { __memoryHost: host } = window as unknown as { __memoryHost: { release: Release } };
    return host.release.restarts;
  });

/** A flow open, as the window is most of the time. */
async function working(page: Page) {
  await page.goto("/");
  await openFlow(page, "sample.review");
}

/** The note over the window says a version is ready. */
async function ready(page: Page) {
  await releaseSays(page, { latest: NEXT });
  await working(page);
  await expect(page.getByTestId("update-note")).toContainText("Version 0.2.0 is ready");
}

export async function openSettings(page: Page) {
  await page.getByTestId("settings-button").click();
  await expect(page.getByTestId("settings")).toBeVisible();
}

const DETAILS =
  "error sending request for url (https://github.com/Tam-ma/flow-editor/releases/latest/download/latest.json): client error (Connect): dns error: failed to lookup address information: nodename nor servname provided, or not known";

/** A check that failed: GitHub could not be reached. */
async function failed(page: Page) {
  await working(page);
  await releaseFails(page, "check", DETAILS);
  await openSettings(page);
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.getByTestId("about-status")).toContainText("GitHub could not be reached");
}

/** Every screen of the editor's own updates, and the note on the system's warning. */
export const RELEASE_SCENES: Scene[] = [
  {
    name: "release-update-ready",
    says: "Updates: a new version is downloaded and ready; it installs on a restart.",
    go: ready,
  },
  {
    name: "release-update-waiting-unsaved",
    says: "Updates: the restart waits for unsaved changes, and says so.",
    go: async (page) => {
      await ready(page);
      await page.getByLabel("Title").fill("Changed");
      await page.getByRole("button", { name: "Restart to update" }).click();
      await expect(page.getByTestId("update-note")).toContainText("has unsaved changes");
    },
  },
  {
    name: "release-update-waiting-publish",
    says: "Updates: the restart waits for a publish under way, and says so.",
    go: async (page) => {
      await ready(page);
      await releaseBusy(page, "a publish of sample.review 1.2.0 is under way");
      await page.getByRole("button", { name: "Restart to update" }).click();
      await expect(page.getByTestId("update-note")).toContainText("A publish of");
    },
  },
  {
    name: "release-update-failed",
    says: "Updates: a check that failed, in plain words, with the details behind a button.",
    go: async (page) => {
      await failed(page);
      await page.getByRole("button", { name: "Close settings" }).click();
      await page.getByTestId("update-note").getByRole("button", { name: "Details" }).click();
      await expect(page.getByTestId("update-details")).toBeVisible();
    },
  },
  {
    name: "release-update-download-failed",
    says: "Updates: a download that did not match the editor's key, and was not installed.",
    go: async (page) => {
      await releaseSays(page, {
        latest: NEXT,
        fails: {
          download:
            "the signature of TammaFlowEditor-macos.app.tar.gz could not be verified with the public key",
        },
      });
      await working(page);
      await expect(page.getByTestId("update-note")).toContainText(
        "not signed with the editor's key",
      );
    },
  },
  {
    name: "release-settings-about",
    says: "Settings › About: the version, and a check that found it is the newest.",
    go: async (page) => {
      await working(page);
      await openSettings(page);
      await expect(page.getByTestId("about-status")).toContainText("This is the newest version");
      await expect(page.getByTestId("about-version")).toHaveText("Version 0.1.0");
    },
  },
  {
    name: "release-settings-ready",
    says: "Settings › About: a new version is ready, with what is new in it.",
    go: async (page) => {
      await ready(page);
      await openSettings(page);
      await expect(page.getByTestId("about")).toContainText("What's new in 0.2.0");
    },
  },
  {
    name: "release-settings-failed",
    says: "Settings › About: a check that failed, with its details open.",
    go: async (page) => {
      await failed(page);
      await page.getByTestId("about").getByRole("button", { name: "Details" }).click();
      await expect(page.getByTestId("about").getByTestId("update-details")).toBeVisible();
    },
  },
  {
    name: "release-first-run-macos",
    says: "The first time the installed editor opens on a Mac: what the warning was, and why.",
    go: async (page) => {
      await releaseSays(page, { firstRun: true, system: "macos" });
      await page.goto("/");
      await expect(page.getByTestId("first-run")).toContainText("macOS warned you");
    },
  },
  {
    name: "release-first-run-windows",
    says: "The first time the installed editor opens on Windows: what the warning was, and why.",
    go: async (page) => {
      await releaseSays(page, { firstRun: true, system: "windows" });
      await page.goto("/");
      await expect(page.getByTestId("first-run")).toContainText("Windows warned you");
    },
  },
];
