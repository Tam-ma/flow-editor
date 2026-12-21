// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Host } from "../src/host.ts";
import type { PublishHost, PublishMerge } from "../src/publish/host.ts";
import { Merging } from "../src/publish/Merging.tsx";
import { MemoryPublisher } from "../src/publish/memoryPublisher.ts";
import { ProgressView } from "../src/publish/ProgressView.tsx";
import type { ChannelStatus, PublishProgress, Use, Where } from "../src/publish/progress.ts";
import type { PublishSession } from "../src/publish/session.ts";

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

describe("a merge whose record is damaged", () => {
  const damaged = (pull: number): PublishMerge => ({
    pull,
    url: `https://github.com/Tam-ma/flows/pull/${pull}`,
    account: "",
    branch: "",
    commit: "",
    files: [],
    updates: 0,
    stage: "stopped",
    why: "what was noted of it on this computer is damaged, or from another version of the app",
    again: false,
  });
  type Closed = { said: string | null; refused: string | null };
  function shown(pull: number, closed: Closed = { said: null, refused: null }) {
    const told: string[] = [];
    const opened: string[] = [];
    const session = {
      tellMerge: async (p: number, how: string) => {
        told.push(`${how} ${p}`);
        return null;
      },
      closeMerge: async (p: number) => {
        told.push(`close ${p}`);
        return closed;
      },
    } as unknown as PublishSession;
    const publisher = new MemoryPublisher();
    publisher.open = async (what, number) => {
      opened.push(`${what} ${number}`);
    };
    let again = 0;
    render(
      <Merging
        host={{ publisher } as unknown as Host}
        session={session}
        merge={damaged(pull)}
        versions={[]}
        onAgain={() => again++}
        onClose={() => {}}
      />,
    );
    return { told, opened, again: () => again };
  }
  const names = () => screen.getAllByRole("button").map((b) => b.textContent);
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  it("links to its pull request, and closes that when it is forgotten", async () => {
    const { told, opened, again } = shown(7);
    expect(names()).not.toContain("Publish it again");
    press("Open pull request #7");
    expect(opened).toEqual(["pull 7"]);
    const main = screen.getByRole("button", { name: "Forget and close the pull request" });
    expect(main.classList.contains("primary")).toBe(true);
    press("Forget and close the pull request");
    await waitFor(() => expect(told).toEqual(["close 7"]));
    expect(again()).toBe(0);
  });

  it("says plainly that it could not be closed, with GitHub's words under Details", async () => {
    shown(7, { said: null, refused: "gh: Validation Failed (HTTP 422)" });
    press("Forget and close the pull request");
    const said = await screen.findByTestId("close-refused");
    expect(plain(said)).toContain("could not be closed");
    expect(plain(said)).not.toContain("HTTP 422");
    expect(said.textContent).toContain("HTTP 422");
    expect(names()).toContain("Forget and close the pull request");
  });

  it("says what became of one that was merged, and then only forgets", async () => {
    const said = "It was merged into main on GitHub.";
    const { told } = shown(7, { said, refused: null });
    press("Forget and close the pull request");
    expect((await screen.findByTestId("close-said")).textContent).toContain(said);
    expect(names()).not.toContain("Forget and close the pull request");
    press("Forget this record");
    expect(told).toEqual(["close 7", "forget 7"]);
  });

  it("without its number, can be forgotten, and the open pull requests looked at", () => {
    const { told, opened } = shown(0);
    expect(names()).not.toContain("Forget and close the pull request");
    press("See the open pull requests");
    expect(opened).toEqual(["pulls 0"]);
    press("Forget this record");
    expect(told).toEqual(["forget 0"]);
  });
});
