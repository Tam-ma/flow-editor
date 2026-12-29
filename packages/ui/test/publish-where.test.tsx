// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { PublishHost } from "../src/publish/host.ts";
import { ProgressView } from "../src/publish/ProgressView.tsx";
import type { ChannelStatus, PublishProgress, Use, Where } from "../src/publish/progress.ts";

afterEach(cleanup);

const NOTE = "No release of it reads the store yet.";

const channel = (
  name: "staging" | "production",
  where: Where,
  deployed: boolean,
): ChannelStatus => ({
  channel: name,
  where,
  active: deployed ? "1.2.0" : null,
  last: deployed ? { at: "2026-12-20T10:00:00Z", state: "done" } : null,
});

function shown(
  use: Use,
  merged: boolean,
  staging: boolean,
  production: boolean,
  product = "desktop",
) {
  const none: Where = { at: "unknown", why: "there is no deploy run of it" };
  const where = (deployed: boolean): Where => (deployed ? { at: "active" } : none);
  const progress: PublishProgress = {
    pull: null,
    others: [],
    settled: true,
    versions: [
      {
        folder: "local",
        id: "sample.made",
        version: "1.2.0",
        file: "local/sample.made/1.2.0.json",
        product,
        use,
        merged,
        channels: [
          channel("staging", where(staging), staging),
          channel("production", where(production), production),
        ],
      },
    ],
  };
  const looked = { progress, error: null, looking: false, at: null, again() {} };
  render(<ProgressView looked={looked} host={{} as PublishHost} />);
}

describe("where a version is", () => {
  it("is one line for a product that does not read it and has no deploy", () => {
    shown({ reads: false, note: NOTE }, true, false, false);
    expect(screen.getByTestId("where-sample.made").textContent).toContain(
      "Published, not used yet",
    );
    expect(screen.queryByTestId("where-sample.made-staging")).toBe(null);
    expect(screen.queryByTestId("where-sample.made-production")).toBe(null);
    expect(screen.queryByText(/Last deploy/)).toBe(null);
  });

  it("shows only the channels where such a product really has a deploy", () => {
    shown({ reads: false, note: NOTE }, true, true, false);
    expect(screen.getByTestId("where-sample.made-staging").textContent).toContain("Last deploy");
    expect(screen.getByTestId("where-sample.made-production").textContent).toBe("No deploy here");
  });

  it("names the product as the window names its source", () => {
    shown({ reads: false, note: NOTE }, true, false, false, "brain");
    expect(screen.getByRole("rowheader").textContent).toContain("Brain");
    expect(screen.getByRole("rowheader").textContent).not.toContain("Full");
  });

  it("is both channels for a product that reads it", () => {
    shown({ reads: true, note: null }, true, true, true);
    expect(screen.getByTestId("where-sample.made-production").textContent).toContain("In use");
  });
});

/** What is said before Details, which hold the exact words of the host. */
const plain = (el: HTMLElement) => {
  const copy = el.cloneNode(true) as HTMLElement;
  for (const d of copy.querySelectorAll("details")) d.remove();
  return copy.textContent ?? "";
};

describe("what cannot be asked", () => {
  it("is said in plain words, with the host's words under Details", () => {
    const error = "gh: exit status 1: GraphQL: Could not resolve to a Repository (repository)";
    const looked = { progress: null, error, looking: false, at: null, again() {} };
    const { container } = render(<ProgressView looked={looked} host={{} as PublishHost} />);
    expect(plain(container)).not.toContain("GraphQL");
    expect(plain(container)).toContain("Where it is could not be asked of GitHub.");
    expect(container.textContent).toContain("GraphQL");
  });
});
