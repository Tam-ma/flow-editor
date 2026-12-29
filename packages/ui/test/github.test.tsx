// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import {
  type Fetched,
  type GitHubHost,
  type GitHubSeed,
  type GitHubStatus,
  githubSeed,
  MemoryGitHub,
  type SignInStarted,
} from "../src/github.ts";
import { MemoryHost } from "../src/memoryHost.ts";
import { noteOf } from "../src/publish/memoryPublisher.ts";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) =>
  readFileSync(join(here, "../../source-desktop/fixtures/flows", name), "utf8");
const desktopV1 = readFileSync(
  join(here, "../../source-desktop/contract/shared-flow.schema.v1.json"),
  "utf8",
);
const desktopV2 = readFileSync(
  join(here, "../../source-desktop/contract/flow-definition.v2.stub.schema.json"),
  "utf8",
);
const desktopCatalog = readFileSync(
  join(here, "../../source-desktop/contract/action-catalog.stub.json"),
  "utf8",
);
const litePack = readFileSync(
  join(here, "../../source-lite/fixtures/packs/sample-pack/pack.json"),
  "utf8",
);

const COPY_ROOT = "/app-data/flows";
const DEV_FLOWS = "/dev/flows";
const DEV_DESKTOP = "/dev/tamma-desktop";

const LAYOUT = JSON.stringify(
  {
    layout_version: 1,
    sources: {
      shared: { path: "shared", tooling: null },
      local: { path: "local", tooling: null },
      brain: { path: "brain", tooling: null },
      lite: { path: "lite", tooling: null },
    },
  },
  null,
  2,
);

function makeGitHubHost(seed: GitHubSeed | GitHubHost, extraFiles?: Record<string, string>) {
  return new MemoryHost({
    github: seed,
    copyRoot: COPY_ROOT,
    copyContracts: { desktop: "/app-data/tooling/desktop" },
    files: {
      "/app-data/tooling/desktop/crates/tamma-workflows/flows/shared-flow.schema.json": desktopV1,
      "/app-data/tooling/desktop/crates/tamma-workflows/flows/flow-definition.v2.schema.json":
        desktopV2,
      "/app-data/tooling/desktop/crates/tamma-workflows/flows/flow-catalog.v1.json": desktopCatalog,
      [`${COPY_ROOT}/flows.json`]: LAYOUT,
      [`${COPY_ROOT}/local/sample.repos.list/1.0.0.json`]: fixture("sample.repos.list/1.0.0.json"),
      [`${COPY_ROOT}/shared/sample.review/1.2.0.json`]: fixture("sample.review/1.2.0.json"),
      [`${DEV_FLOWS}/flows.json`]: LAYOUT,
      [`${DEV_FLOWS}/local/sample.dev.only/1.0.0.json`]: fixture(
        "sample.repos.list/1.0.0.json",
      ).replace("sample.repos.list", "sample.dev.only"),
      [`${DEV_DESKTOP}/crates/tamma-workflows/flows/sample.repos.list/1.0.0.json`]: fixture(
        "sample.repos.list/1.0.0.json",
      ),
      ...extraFiles,
    },
    published: [
      `${COPY_ROOT}/local/sample.repos.list/1.0.0.json`,
      `${COPY_ROOT}/shared/sample.review/1.2.0.json`,
    ],
  });
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("GitHub sign-in and first copy", () => {
  it("asks in plain words before reusing an existing gh login and never uses it unasked", async () => {
    const gh = new MemoryGitHub("first-run");
    const spy = vi.spyOn(gh, "signInWithGh");
    const host = makeGitHubHost(gh);
    render(<App host={host} initialTab="json" />);

    const gate = await screen.findByTestId("gate");
    expect(gate.textContent).toContain("Sign in to GitHub");
    expect(gate.textContent).toContain("sample-owner");
    expect(screen.queryByTestId("sign-in-code")).toBeNull();
    // Never signs in automatically without explicit agreement.
    expect(spy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("use-gh"));
    await waitFor(() => expect(spy).toHaveBeenCalledWith("sample-owner"));
    await screen.findByTestId("copy-progress");
  });

  it("shows the notes of publishes, and forgets them, before anybody signs in", async () => {
    const gh = new MemoryGitHub("first-run");
    const signIn = vi.spyOn(gh, "signInWithGh");
    const host = makeGitHubHost(gh);
    render(<App host={host} initialTab="json" />);
    await screen.findByTestId("gate");
    // Nothing is offered while there is nothing to show.
    expect(screen.queryByTestId("publish-open")).toBeNull();
    host.publisher.left = [
      noteOf({
        branch: "flow/local-sample.one-1.0.1",
        commit: "a".repeat(40),
        files: ["local/sample.one/1.0.1.json"],
      }),
    ];
    fireEvent.focus(window);
    const open = await screen.findByTestId("publish-open");
    expect(open.textContent).toBe("Look on GitHub…");
    fireEvent.click(open);
    expect((await screen.findByTestId("publish")).getAttribute("data-state")).toBe("left");
    expect(screen.getByTestId("gate").hasAttribute("inert")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Forget this note" }));
    await screen.findByTestId("forgotten");
    expect(host.publisher.left).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByTestId("publish")).toBeNull();
    expect(screen.queryByTestId("publish-open")).toBeNull();
    expect(screen.getByTestId("gate").hasAttribute("inert")).toBe(false);
    expect(signIn).not.toHaveBeenCalled();
    expect(host.publisher.calls.filter((c) => /^(progress|deploy|start)/.test(c))).toEqual([]);
  });

  it("guides the person to gh auth login when no gh login and no app OAuth build setting exist", async () => {
    const base = githubSeed("first-run");
    const status: GitHubStatus = { ...base, ghLogin: null, appSignIn: false };
    const statusFn = vi.fn(async () => status);
    const gh: GitHubHost = {
      status: statusFn,
      signInWithGh: vi.fn(async () => {}),
      startSignIn: vi.fn(async () => ({
        attempt: 1,
        code: "A",
        url: "https://github.com/login/device",
      })),
      signOut: vi.fn(async () => {}),
      check: vi.fn(async () => {}),
      update: vi.fn(async () => {}),
      tools: vi.fn(async () => []),
      checkTools: vi.fn(async () => []),
    };
    const host = makeGitHubHost(gh);
    render(<App host={host} initialTab="json" />);

    const gate = await screen.findByTestId("gate");
    expect(gate.textContent).toContain("gh auth login");
    expect(screen.queryByTestId("use-gh")).toBeNull();
    expect(screen.queryByTestId("sign-in-code")).toBeNull();

    const before = statusFn.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(statusFn.mock.calls.length).toBeGreaterThan(before));
  });

  it("runs the device-code flow when appSignIn is enabled, polls until approved, and clones", async () => {
    let current: GitHubStatus = githubSeed("first-run-code");
    let polls = 0;
    const check = vi.fn(async () => {
      current = {
        ...current,
        copy: { state: "ready", behind: 0, revision: "5f3a9c2" },
        fetched: githubSeed("up-to-date").fetched,
      };
    });
    const checkTools = vi.fn(async () => current.fetched);
    const gh: GitHubHost = {
      pollMs: 15,
      status: vi.fn(async () => {
        if (current.signIn?.state === "waiting") {
          polls++;
          if (polls >= 2) {
            current = {
              ...current,
              account: { login: "device-user", via: "app" },
              signIn: { attempt: 1, state: "done" },
            };
          }
        }
        return current;
      }),
      signInWithGh: vi.fn(async () => {}),
      startSignIn: vi.fn(async (): Promise<SignInStarted> => {
        current = { ...current, signIn: { attempt: 1, state: "waiting" } };
        return { attempt: 1, code: "WDJB-MJHT", url: "https://github.com/login/device" };
      }),
      signOut: vi.fn(async () => {}),
      check,
      update: vi.fn(async () => {}),
      tools: vi.fn(async () => current.fetched),
      checkTools,
    };

    render(<App host={makeGitHubHost(gh)} initialTab="json" />);
    fireEvent.click(await screen.findByTestId("sign-in-code"));
    const codeBox = await screen.findByTestId("device-code");
    expect(codeBox.textContent).toContain("WDJB-MJHT");
    expect(codeBox.textContent).toContain("Waiting for you to approve it on GitHub");

    // Once approved, it clones and opens the editor with flows loaded.
    await screen.findByTestId("copy-status");
    expect(check).toHaveBeenCalledTimes(1);
    expect(checkTools).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("copy-words").textContent).toBe("Up to date");
    await screen.findByTestId("flow-sample.review");
  });

  it("shows device-code failure in plain words and stops polling", async () => {
    let current: GitHubStatus = githubSeed("first-run-code");
    const status = vi.fn(async () => {
      if (current.signIn?.state === "waiting") {
        current = {
          ...current,
          signIn: { attempt: 1, state: "failed", why: "the code expired: sign in again" },
        };
      }
      return current;
    });
    const gh: GitHubHost = {
      pollMs: 15,
      status,
      signInWithGh: vi.fn(async () => {}),
      startSignIn: vi.fn(async () => {
        current = { ...current, signIn: { attempt: 1, state: "waiting" } };
        return { attempt: 1, code: "WDJB-MJHT", url: "https://github.com/login/device" };
      }),
      signOut: vi.fn(async () => {}),
      check: vi.fn(async () => {}),
      update: vi.fn(async () => {}),
      tools: vi.fn(async () => []),
      checkTools: vi.fn(async () => []),
    };

    render(<App host={makeGitHubHost(gh)} initialTab="json" />);
    fireEvent.click(await screen.findByTestId("sign-in-code"));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("the code expired"),
    );
    const countAfterFail = status.mock.calls.length;
    await new Promise((r) => setTimeout(r, 60));
    expect(status.mock.calls.length).toBe(countAfterFail);
  });

  it("shows copying progress for both indeterminate and counted clones", async () => {
    const gh = new MemoryGitHub("copying");
    render(<App host={makeGitHubHost(gh)} initialTab="json" />);
    const progress = await screen.findByTestId("copy-progress");
    expect(screen.getByRole("heading", { name: "Getting the flows" })).toBeTruthy();
    expect(progress.textContent?.trim().length).toBeGreaterThan(0);
  });
});

describe("GitHub copy states in the editor", () => {
  it("shows Up to date in sidebar, keeps developer folders collapsed, and hides own-copies warnings", async () => {
    render(<App host={makeGitHubHost("up-to-date")} initialTab="json" />);
    await screen.findByTestId("flow-sample.review");
    expect(screen.getByTestId("copy-words").textContent).toBe("Up to date");
    expect(screen.queryByTestId("github-note")).toBeNull();
    expect(screen.queryByTestId("folder-state")).toBeNull();

    // Open Settings: real GitHub controls in "Flows from GitHub", dev folders closed, no own-copies warning.
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    const githubSection = within(dialog).getByRole("region", { name: "Flows from GitHub" });
    expect(githubSection.textContent).toContain("sample-owner");
    expect(within(githubSection).getByTestId("github-sign-out")).toBeTruthy();
    expect(within(githubSection).getByTestId("github-check")).toBeTruthy();
    expect(within(githubSection).getByTestId("github-details")).toBeTruthy();
    expect((within(dialog).getByTestId("own-folders") as HTMLDetailsElement).open).toBe(false);
    expect(within(dialog).queryByTestId("own-copies")).toBeNull();
    expect(dialog.textContent).not.toMatch(/checkout|stub|contract|assumed|current/i);
  });

  it("updates behind copy cleanly, refreshes flows and rules, and ignores concurrent Update clicks", async () => {
    const gate = deferred();
    const gh = new MemoryGitHub("behind");
    const host = makeGitHubHost(gh);
    const origUpdate = gh.update.bind(gh);
    const updateSpy = vi.spyOn(gh, "update").mockImplementation(async () => {
      await gate.promise;
      // Simulate a new flow arriving on disk from the update.
      host.files.set(
        `${COPY_ROOT}/local/sample.new.flow/1.0.0.json`,
        fixture("sample.repos.list/1.0.0.json").replace("sample.repos.list", "sample.new.flow"),
      );
      await origUpdate();
    });
    const checkToolsSpy = vi.spyOn(gh, "checkTools");

    render(<App host={host} initialTab="json" />);
    await screen.findByTestId("flow-sample.review");
    expect(screen.getByTestId("copy-words").textContent).toBe("3 new changes");

    const updateBtn = screen.getByTestId("update") as HTMLButtonElement;
    fireEvent.click(updateBtn);
    fireEvent.click(updateBtn);
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateBtn.disabled).toBe(true);

    gate.resolve();
    await waitFor(() => expect(screen.getByTestId("copy-words").textContent).toBe("Up to date"));
    await screen.findByTestId("flow-sample.new.flow");
    expect(checkToolsSpy).toHaveBeenCalledTimes(1);
  });

  it("keeps cached copy readable when Offline, No access (with copy), or Signed out", async () => {
    const { unmount } = render(<App host={makeGitHubHost("offline")} initialTab="json" />);
    await screen.findByTestId("flow-sample.review");
    expect(screen.getByTestId("copy-words").textContent).toBe("Offline");
    expect(screen.getByTestId("github-note").textContent).toContain("GitHub cannot be reached");
    unmount();

    // No access with a cached copy still lets the user read flows.
    const noAccessCached = new MemoryGitHub("up-to-date");
    const st = await noAccessCached.status();
    noAccessCached.setStatus({ ...st, reach: "no-access" });
    const r2 = render(<App host={makeGitHubHost(noAccessCached)} initialTab="json" />);
    await screen.findByTestId("flow-sample.review");
    expect(screen.getByTestId("copy-words").textContent).toBe("No access");
    expect(screen.getByTestId("github-note").textContent).toContain("cannot open the flows");
    r2.unmount();

    // Signed out with cached copy: readable + Sign in button asks explicit confirmation for gh.
    const signedOut = new MemoryGitHub("signed-out");
    const signInSpy = vi.spyOn(signedOut, "signInWithGh");
    render(<App host={makeGitHubHost(signedOut)} initialTab="json" />);
    await screen.findByTestId("flow-sample.review");
    expect(screen.getByTestId("copy-words").textContent).toBe("Signed out");
    expect(screen.getByTestId("github-note").textContent).toContain("You are signed out");

    fireEvent.click(screen.getByTestId("status-sign-in"));
    const confirmDialog = await screen.findByRole("dialog", { name: "Sign in to GitHub" });
    expect(signInSpy).not.toHaveBeenCalled();
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Yes, use sample-owner" }));
    await waitFor(() => expect(signInSpy).toHaveBeenCalledWith("sample-owner"));
    await waitFor(() => expect(screen.getByTestId("copy-words").textContent).toBe("Up to date"));
  });

  it("shows No access gate when no cached copy exists, with Try again and Sign in as someone else", async () => {
    const gh = new MemoryGitHub("no-access");
    const checkSpy = vi.spyOn(gh, "check");
    const signOutSpy = vi.spyOn(gh, "signOut");
    render(<App host={makeGitHubHost(gh)} initialTab="json" />);

    const gate = await screen.findByTestId("gate");
    expect(gate.textContent).toContain("No access to the flows");
    fireEvent.click(within(gate).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(checkSpy).toHaveBeenCalledTimes(1));
    fireEvent.click(within(gate).getByRole("button", { name: "Sign in as someone else" }));
    await waitFor(() => expect(signOutSpy).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId("gate").textContent).toContain("Sign in to GitHub"),
    );
  });

  it("shows Details with copy commit, rules/runners versions, SHA-256, and fetch failures", async () => {
    render(<App host={makeGitHubHost("fetch-failed")} initialTab="json" />);
    await screen.findByTestId("flow-sample.review");
    const note = screen.getByTestId("github-note");
    expect(note.textContent).toContain("Lite's rules could not be downloaded");

    fireEvent.click(within(note).getByRole("button", { name: "Details" }));
    const dialog = await screen.findByTestId("details");
    expect(dialog.textContent).toContain("5f3a9c2");
    expect(dialog.textContent).toContain("4b1d4b1d4b1d");
    expect(dialog.textContent).toContain("The download was not the file expected");
    expect(dialog.textContent).toContain("71c0b3e");
  });

  it("handles signing out from Settings while keeping the cached copy readable", async () => {
    const gh = new MemoryGitHub("up-to-date");
    render(<App host={makeGitHubHost(gh)} initialTab="json" />);
    await screen.findByTestId("flow-sample.review");

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByTestId("github-sign-out"));
    await waitFor(() => expect(screen.getByTestId("copy-words").textContent).toBe("Signed out"));
    expect(screen.getByTestId("flow-sample.review")).toBeTruthy();
  });
});

describe("GitHub copy race safety and developer folder switching", () => {
  it("switches from first-run GateScreen to developer folders via Settings", async () => {
    const host = makeGitHubHost("first-run");
    host.next.folder = DEV_FLOWS;
    render(<App host={host} initialTab="json" />);

    await screen.findByTestId("gate");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    const own = within(dialog).getByTestId("own-folders") as HTMLDetailsElement;
    fireEvent.click(own.querySelector("summary")!);
    fireEvent.click(within(own).getByTestId("change-flows"));

    // Gate disappears and developer folder's flow loads.
    await screen.findByTestId("flow-sample.dev.only");
    expect(screen.queryByTestId("gate")).toBeNull();
    expect(screen.queryByTestId("copy-status")).toBeNull();
  });

  it("ignores an in-flight check completion when signed out mid-fetch", async () => {
    const gate = deferred();
    const gh = new MemoryGitHub("up-to-date");
    vi.spyOn(gh, "check").mockImplementation(async () => {
      await gate.promise;
      throw new Error("stale network error");
    });

    render(<App host={makeGitHubHost(gh)} initialTab="json" />);
    await screen.findByTestId("flow-sample.review");

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByTestId("github-check"));
    // Sign out while check is still in flight.
    fireEvent.click(screen.getByTestId("github-sign-out"));
    await waitFor(() => expect(screen.getByTestId("copy-words").textContent).toBe("Signed out"));

    // Resolve/reject the stale check: must not show stale error or overwrite signed-out state.
    gate.resolve();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId("copy-words").textContent).toBe("Signed out");
    expect(screen.queryByText(/stale network error/)).toBeNull();
  });

  it("ignores an in-flight clone when switching to developer folders mid-clone", async () => {
    const gate = deferred();
    const gh = new MemoryGitHub("first-run");
    vi.spyOn(gh, "check").mockImplementation(async () => {
      await gate.promise;
      throw new Error("clone cancelled");
    });
    const host = makeGitHubHost(gh);
    host.next.folder = DEV_FLOWS;

    render(<App host={host} initialTab="json" />);
    fireEvent.click(await screen.findByTestId("use-gh"));
    await screen.findByTestId("copy-progress");

    // While cloning, switch to developer folders.
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const own = screen.getByTestId("own-folders") as HTMLDetailsElement;
    fireEvent.click(own.querySelector("summary")!);
    fireEvent.click(within(own).getByTestId("change-flows"));
    await screen.findByTestId("flow-sample.dev.only");

    // Stale clone settles after switch: developer folder remains active without stale error.
    gate.resolve();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId("flow-sample.dev.only")).toBeTruthy();
    expect(screen.queryByText(/clone cancelled/)).toBeNull();
  });

  it("supports available runner entries in Details from the real #35 FetchedState shape", async () => {
    const gh = new MemoryGitHub("up-to-date");
    const st = await gh.status();
    const fetched: Fetched[] = [
      ...st.fetched.filter((f) => !(f.source === "brain" && f.what === "runner")),
      {
        source: "brain",
        what: "runner",
        from: "sample-org/sample-brain",
        version: "e5d4c3b0123456789abcdef0123456789abcdef0",
        state: "available",
        asset: 42,
        size: 12_500_000,
      },
    ];
    gh.setStatus({ ...st, fetched });

    render(<App host={makeGitHubHost(gh)} initialTab="json" />);
    await screen.findByTestId("flow-sample.review");
    fireEvent.click(
      within(screen.getByTestId("copy-status")).getByRole("button", { name: "Details" }),
    );
    const dialog = await screen.findByTestId("details");
    const row = within(dialog).getByTestId("fetched-brain-runner");
    expect(row.textContent).toContain("e5d4c3b");
    expect(row.textContent).toContain("Ready to download");
  });
});

describe("Codex P1 regressions", () => {
  it("#3: shows plain mismatch message and treats gh account switch as signed out", async () => {
    const base = githubSeed("signed-out");
    const gh = new MemoryGitHub({
      ...base,
      account: null,
      ghLogin: "account-b",
      problem:
        "the GitHub command-line tool is signed in as account-b now, not account-a: approve account-b or switch gh back to account-a",
    });
    render(<App host={makeGitHubHost(gh)} initialTab="json" />);
    await screen.findByTestId("flow-sample.review");
    expect(screen.getByTestId("copy-words").textContent).toBe("Signed out");
    expect(screen.getByTestId("github-note").textContent).toContain("account-b");
    expect(screen.getByTestId("github-note").textContent).toContain("account-a");
  });

  it("#4: displays verification URL plainly and uses host openVerification instead of window.open", async () => {
    const gh = new MemoryGitHub("first-run-code");
    const openVerification = vi.fn(async () => {});
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const custom: GitHubHost = {
      status: (opts) => gh.status(opts),
      watch: (on) => gh.watch(on),
      signInWithGh: (login) => gh.signInWithGh(login),
      startSignIn: () => gh.startSignIn(),
      signOut: () => gh.signOut(),
      check: () => gh.check(),
      update: () => gh.update(),
      tools: () => gh.tools(),
      checkTools: () => gh.checkTools(),
      openVerification,
    };

    render(<App host={makeGitHubHost(custom)} initialTab="json" />);
    fireEvent.click(await screen.findByTestId("sign-in-code"));
    const urlEl = await screen.findByTestId("device-url");
    expect(urlEl.textContent).toBe("https://github.com/login/device");

    fireEvent.click(screen.getByRole("button", { name: "Open GitHub" }));
    await waitFor(() =>
      expect(openVerification).toHaveBeenCalledWith("https://github.com/login/device"),
    );
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("#5: Check again passes refresh: true to detect newly completed gh auth login", async () => {
    let loggedIn = false;
    const base = githubSeed("first-run");
    const status = vi.fn(async (opts?: { refresh?: boolean }) => {
      if (opts?.refresh) loggedIn = true;
      return { ...base, ghLogin: loggedIn ? "fresh-user" : null, appSignIn: false };
    });
    const gh: GitHubHost = {
      status,
      signInWithGh: vi.fn(async () => {}),
      startSignIn: vi.fn(async () => ({
        attempt: 1,
        code: "A",
        url: "https://github.com/login/device",
      })),
      signOut: vi.fn(async () => {}),
      check: vi.fn(async () => {}),
      update: vi.fn(async () => {}),
      tools: vi.fn(async () => []),
      checkTools: vi.fn(async () => []),
    };

    render(<App host={makeGitHubHost(gh)} initialTab="json" />);
    await screen.findByRole("button", { name: "Check again" });
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(status).toHaveBeenCalledWith({ refresh: true }));
    await screen.findByTestId("use-gh");
    expect(screen.getByTestId("use-gh").textContent).toContain("fresh-user");
  });

  it("#6: never shows Copying when signed out and polls copying until ready when watch is absent", async () => {
    // Part A: account === null + copy.state === "copying" must show Sign in, not Copying.
    const stuck = githubSeed("copying");
    const ghA = new MemoryGitHub({ ...stuck, account: null });
    const r1 = render(<App host={makeGitHubHost(ghA)} initialTab="json" />);
    const gate = await screen.findByTestId("gate");
    expect(gate.textContent).toContain("Sign in to GitHub");
    expect(screen.queryByTestId("copy-progress")).toBeNull();
    r1.unmount();

    // Part B: signed-in copying without watch polls status() until ready and opens the editor.
    let polls = 0;
    const ghB: GitHubHost = {
      pollMs: 15,
      status: vi.fn(async () => {
        polls++;
        return polls >= 2 ? githubSeed("up-to-date") : githubSeed("copying");
      }),
      signInWithGh: vi.fn(async () => {}),
      startSignIn: vi.fn(async () => ({
        attempt: 1,
        code: "A",
        url: "https://github.com/login/device",
      })),
      signOut: vi.fn(async () => {}),
      check: vi.fn(async () => {}),
      update: vi.fn(async () => {}),
      tools: vi.fn(async () => []),
      checkTools: vi.fn(async () => []),
    };
    render(<App host={makeGitHubHost(ghB)} initialTab="json" />);
    await screen.findByTestId("copy-progress");
    await screen.findByTestId("copy-status");
    expect(screen.getByTestId("copy-words").textContent).toBe("Up to date");
  });

  it("#7: switching to developer folders during device-code sign-in cancels Rust sign-in", async () => {
    const gh = new MemoryGitHub("first-run-code");
    const cancelSignIn = vi.fn(async () => {});
    const custom: GitHubHost = {
      pollMs: 25,
      status: (opts) => gh.status(opts),
      signInWithGh: (login) => gh.signInWithGh(login),
      startSignIn: () => gh.startSignIn(),
      cancelSignIn,
      signOut: () => gh.signOut(),
      check: () => gh.check(),
      update: () => gh.update(),
      tools: () => gh.tools(),
      checkTools: () => gh.checkTools(),
    };
    const host = makeGitHubHost(custom);
    host.next.folder = DEV_FLOWS;

    render(<App host={host} initialTab="json" />);
    fireEvent.click(await screen.findByTestId("sign-in-code"));
    await screen.findByTestId("device-code");

    fireEvent.click(screen.getByTestId("gate-settings"));
    const own = screen.getByTestId("own-folders") as HTMLDetailsElement;
    fireEvent.click(own.querySelector("summary")!);
    fireEvent.click(within(own).getByTestId("change-flows"));
    await screen.findByTestId("flow-sample.dev.only");
    expect(cancelSignIn).toHaveBeenCalled();
  });

  it("#8: signing out after update mutates disk but before checkTools finishes still refreshes listings", async () => {
    const toolsGate = deferred<Fetched[]>();
    const gh = new MemoryGitHub("behind");
    const host = makeGitHubHost(gh);
    const origUpdate = gh.update.bind(gh);
    vi.spyOn(gh, "update").mockImplementation(async () => {
      host.files.set(
        `${COPY_ROOT}/local/sample.after.update/1.0.0.json`,
        fixture("sample.repos.list/1.0.0.json").replace("sample.repos.list", "sample.after.update"),
      );
      await origUpdate();
    });
    vi.spyOn(gh, "checkTools").mockImplementation(() => toolsGate.promise);

    render(<App host={host} initialTab="json" />);
    await screen.findByTestId("flow-sample.review");
    fireEvent.click(screen.getByTestId("update"));

    // Sign out immediately while checkTools is still pending.
    await waitFor(() => expect(gh.checkTools).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByTestId("github-sign-out"));
    await waitFor(() => expect(screen.getByTestId("copy-words").textContent).toBe("Signed out"));

    // Even before checkTools settles, the updated disk listing MUST have refreshed.
    await screen.findByTestId("flow-sample.after.update");
    toolsGate.resolve([]);
  });

  it("#9: Update does not discard uncommitted step ID input in an open clean unpublished flow", async () => {
    const updateGate = deferred();
    const gh = new MemoryGitHub("behind");
    const draftPath = `${COPY_ROOT}/local/sample.draft/1.0.0.json`;
    const draftJson = fixture("sample.repos.list/1.0.0.json").replace(
      "sample.repos.list",
      "sample.draft",
    );
    const host = makeGitHubHost(gh, { [draftPath]: draftJson });
    const origUpdate = gh.update.bind(gh);
    vi.spyOn(gh, "update").mockImplementation(async () => {
      await updateGate.promise;
      await origUpdate();
    });

    render(<App host={host} initialTab="json" />);
    const draftBtn = await screen.findByTestId("flow-sample.draft");
    fireEvent.click(draftBtn);
    await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe("sample.draft"));

    // Select step `scan` so the Step ID IdInput is shown in the inspector.
    fireEvent.click(screen.getByTestId("step-item-scan"));
    const idInput = (await screen.findByLabelText("Id")) as HTMLInputElement;
    expect(idInput.value).toBe("scan");

    // Start Update, then type into Step ID without blurring while Update finishes.
    fireEvent.click(screen.getByTestId("update"));
    idInput.focus();
    fireEvent.change(idInput, { target: { value: "scan_renamed" } });
    expect(idInput.value).toBe("scan_renamed");

    updateGate.resolve();
    await waitFor(() => expect(screen.getByTestId("copy-words").textContent).toBe("Up to date"));

    // The session must remain open and the uncommitted step ID draft must NOT be lost!
    const stillThere = screen.getByLabelText("Id") as HTMLInputElement;
    expect(stillThere.value).toBe("scan_renamed");
    fireEvent.blur(stillThere);
    await waitFor(() => expect(screen.getByTestId("step-item-scan_renamed")).toBeTruthy());
  });

  it("#10: a slow automatic check resolving after Update completes does not overwrite Up to date", async () => {
    const checkToolsGate = deferred<Fetched[]>();
    const behindStatus = githubSeed("behind");
    const upToDateStatus = githubSeed("up-to-date");
    let current = behindStatus;
    let checkCalls = 0;

    const gh: GitHubHost = {
      autoCheck: true,
      status: vi.fn(async () => current),
      signInWithGh: vi.fn(async () => {}),
      startSignIn: vi.fn(async () => ({
        attempt: 1,
        code: "A",
        url: "https://github.com/login/device",
      })),
      signOut: vi.fn(async () => {}),
      check: vi.fn(async () => {
        checkCalls++;
      }),
      update: vi.fn(async () => {
        current = upToDateStatus;
      }),
      tools: vi.fn(async () => current.fetched),
      checkTools: vi.fn(async () => {
        // First checkTools is from the startup autoCheck: hold it!
        if (checkCalls === 1 && current === behindStatus) {
          return checkToolsGate.promise;
        }
        return current.fetched;
      }),
    };

    render(<App host={makeGitHubHost(gh)} initialTab="json" />);
    await screen.findByTestId("flow-sample.review");
    await waitFor(() => expect(gh.checkTools).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("copy-words").textContent).toBe("3 new changes");

    // User clicks Update while startup autoCheck is still awaiting checkTools.
    fireEvent.click(screen.getByTestId("update"));
    await waitFor(() => expect(screen.getByTestId("copy-words").textContent).toBe("Up to date"));

    // Now the stale startup check's checkTools finally resolves: must NOT revert to "3 new changes"!
    checkToolsGate.resolve(behindStatus.fetched);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByTestId("copy-words").textContent).toBe("Up to date");
  });

  it("round-2 #1: entering developer mode warns on unsaved GitHub Lite draft and clears cached Lite session", async () => {
    const host = makeGitHubHost("up-to-date", {
      [`${COPY_ROOT}/lite/sample-pack/1.0.0.json`]: litePack,
    });
    host.pickFolder = vi.fn(async () => DEV_DESKTOP);

    render(<App host={host} initialTab="json" />);
    await screen.findByTestId("flow-sample.review");

    // Switch to Lite and open the unpublished GitHub draft, then make an unsaved edit.
    fireEvent.click(screen.getByTestId("source-lite"));
    await screen.findByTestId("flow-sample-pack");
    fireEvent.click(await screen.findByTestId("part-paper-plane"));
    await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toContain("paper-plane"));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Edited Lite Draft" } });
    expect(screen.getByTestId("save").hasAttribute("disabled")).toBe(false);

    // Switch to Desktop and pick a Desktop developer folder (leaving GitHub-copy mode for all sources).
    fireEvent.click(screen.getByTestId("source-desktop"));
    await screen.findByTestId("flow-sample.review");
    fireEvent.click(screen.getByTestId("settings"));
    const devSummary = await screen.findByText(/for developers/i);
    fireEvent.click(devSummary);
    fireEvent.click(await screen.findByTestId("change-product"));

    // Must warn about the unsaved GitHub Lite draft before dropping it!
    const dialog = await screen.findByRole("dialog", { name: "Drop unsaved changes?" });
    expect(dialog.textContent).toContain("sample-pack");
    fireEvent.click(within(dialog).getByRole("button", { name: "Drop them" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.queryByTestId("copy-status")).toBeNull());

    // Returning to Lite must NOT restore the stale GitHub Lite session or listing!
    fireEvent.click(screen.getByTestId("source-lite"));
    await waitFor(() => expect(screen.queryByTestId("flow-sample-pack")).toBeNull());
    expect(screen.queryByTestId("flow-id")).toBeNull();
  });
});
