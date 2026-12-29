import { expect, it, vi } from "vitest";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import { TauriHost } from "../src/tauriHost.ts";

it("starts a publish with the turn that its page got before", async () => {
  let turn = 3;
  invokeMock.mockImplementation(async (cmd: string) => (cmd === "publish_turn" ? turn++ : null));
  const { publisher } = new TauriHost();
  const request = { summary: "x", flows: [], reference: [] };
  await publisher.start("one", "/flows", request);
  await publisher.start("two", "/flows", request);
  expect(invokeMock.mock.calls).toEqual([
    ["publish_turn", undefined],
    ["publish_start", { job: "one", turn: 3, checkout: "/flows", request }],
    ["publish_turn", undefined],
    ["publish_start", { job: "two", turn: 4, checkout: "/flows", request }],
  ]);
});
