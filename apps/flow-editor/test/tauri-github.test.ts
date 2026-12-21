import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import { TauriHost } from "../src/tauriHost.ts";

describe("TauriHost GitHub wiring", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("maps github_status and github_tools into GitHubStatus without tokens", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "github_status") {
        return {
          account: { login: "sample-owner", via: "gh" },
          ghLogin: "sample-owner",
          appSignIn: false,
          repository: "sample-org/flows",
          copy: { state: "ready", behind: 2, revision: "5f3a9c2" },
          reach: "online",
          place: "/data/flows",
          problem: null,
          signIn: null,
        };
      }
      if (cmd === "github_tools") {
        return [
          {
            source: "desktop",
            what: "rules",
            from: "sample-org/desktop",
            version: "3c9e1f0",
            state: "kept",
            sha256: "a".repeat(64),
          },
        ];
      }
      throw new Error(`unexpected command ${cmd}`);
    });

    const host = new TauriHost();
    expect(host.github).toBeDefined();
    const status = await host.github.status();
    expect(status.account).toEqual({ login: "sample-owner", via: "gh" });
    expect(status.copy).toEqual({ state: "ready", behind: 2, revision: "5f3a9c2" });
    expect(status.fetched).toHaveLength(1);
    expect(status.fetched[0]?.state).toBe("kept");
    expect("token" in status).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith("github_status", undefined);
    expect(invokeMock).toHaveBeenCalledWith("github_tools", undefined);
  });

  it("invokes all real Rust GitHub commands with the expected parameter shapes", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "github_status") {
        return {
          account: null,
          ghLogin: "sample-owner",
          appSignIn: false,
          repository: "sample-org/flows",
          copy: { state: "none" },
          reach: "online",
          place: "/data/flows",
          problem: null,
          signIn: null,
        };
      }
      if (cmd === "github_start_sign_in") {
        return { attempt: 7, code: "WDJB-MJHT", url: "https://github.com/login/device" };
      }
      if (cmd === "github_check_tools" || cmd === "github_get_runner" || cmd === "github_tools") {
        return [];
      }
      return undefined;
    });

    const host = new TauriHost();
    await host.github.signInWithGh("sample-owner");
    expect(invokeMock).toHaveBeenCalledWith("github_sign_in_with_gh", { login: "sample-owner" });

    const started = await host.github.startSignIn();
    expect(started).toEqual({
      attempt: 7,
      code: "WDJB-MJHT",
      url: "https://github.com/login/device",
    });
    expect(invokeMock).toHaveBeenCalledWith("github_start_sign_in", undefined);

    await host.github.check();
    expect(invokeMock).toHaveBeenCalledWith("github_check", undefined);

    await host.github.update();
    expect(invokeMock).toHaveBeenCalledWith("github_update", undefined);

    await host.github.checkTools();
    expect(invokeMock).toHaveBeenCalledWith("github_check_tools", undefined);

    const shown = {
      repository: "sample-org/brain",
      commit: "0".repeat(40),
      asset: 12,
      size: 500,
    };
    await host.github.getRunner?.("brain", shown);
    expect(invokeMock).toHaveBeenCalledWith("github_get_runner", { source: "brain", shown });

    await host.github.signOut();
    expect(invokeMock).toHaveBeenCalledWith("github_sign_out", undefined);

    await host.github.cancelSignIn?.();
    expect(invokeMock).toHaveBeenCalledWith("github_cancel_sign_in", undefined);

    await host.github.openVerification?.("https://github.com/login/device");
    expect(invokeMock).toHaveBeenCalledWith("github_open_verification", {
      url: "https://github.com/login/device",
    });

    await host.github.status({ refresh: true });
    expect(invokeMock).toHaveBeenCalledWith("github_status", { refresh: true });
  });
});
