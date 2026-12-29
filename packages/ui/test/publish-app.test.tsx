// @vitest-environment jsdom

import { EditorView } from "@codemirror/view";
import { DESKTOP_CONTRACT_FILES } from "@flow-editor/source-desktop";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import stub from "../../source-desktop/contract/action-catalog.stub.json" with { type: "json" };
import v2Schema from "../../source-desktop/contract/flow-definition.v2.stub.schema.json" with {
  type: "json",
};
import sharedSchema from "../../source-desktop/contract/shared-flow.schema.v1.json" with {
  type: "json",
};
import { HostError } from "../src/host.ts";
import type { MemoryHost } from "../src/memoryHost.ts";
import type { PublishNote, PublishState } from "../src/publish/host.ts";
import { cleanReview, FAILED, noteOf } from "../src/publish/memoryPublisher.ts";
import { lines } from "../src/publish/points.ts";
import { EVERY_MS } from "../src/publish/session.ts";
import { typing } from "../src/typing.ts";
import {
  click,
  fillJsdom,
  flow,
  LAYOUT,
  LOCAL,
  lite,
  open,
  openPart,
  PACK,
  packText,
  ROOT,
  saveButton,
  seeded,
  setTitle,
  start,
} from "./flows-app.tsx";
import { clickSetting } from "./in-settings.ts";
import { ROOT as HISTORY, seeded as madeUp, tidy } from "./versions-app.tsx";

beforeAll(fillJsdom);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const note = "Folds it twice.";
const BRANCH = "flow/local-sample.one-1.0.1";
const draft = () => flow("sample.one", "1.0.1").replace("List the sample", "Find the sample");

/** The made-up flows, with a draft of the first. */
const withDraft = (files: Record<string, string> = {}) =>
  seeded({ files: { [`${LOCAL}/1.0.1.json`]: draft(), ...files } });

const state = () => screen.getByTestId("publish").getAttribute("data-state");
const until = (s: string) => waitFor(() => expect(state()).toBe(s), { timeout: 8000 });
const button = (name: string | RegExp) =>
  within(screen.getByTestId("publish")).getByRole("button", { name }) as HTMLButtonElement;
const names = (el: HTMLElement) =>
  within(el)
    .getAllByRole("button")
    .map((b) => b.textContent);
const label = () => screen.getByTestId("publish-open").textContent;
/** What is said before Details, which hold the exact words of the host. */
const plain = (el: HTMLElement) => {
  const copy = el.cloneNode(true) as HTMLElement;
  for (const d of copy.querySelectorAll("details")) d.remove();
  return copy.textContent ?? "";
};

async function dialog(host: MemoryHost, id = "sample.one") {
  await start(host);
  await open(id);
  await waitFor(() => expect(screen.getByTestId("publish-open")).toHaveProperty("disabled", false));
  click("publish-open");
  await screen.findByTestId("publish");
  return host;
}
/** Writes the changelog note: these flows have no place for one. */
const write = async (text = note, id = "sample.one") =>
  fireEvent.change(await screen.findByTestId(`publish-note-${id}`), { target: { value: text } });

async function checked(host = withDraft()) {
  await dialog(host);
  await write();
  await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
  click("publish-check");
  await until("confirm");
  return host;
}

describe("publishing a draft", () => {
  it("checks it, shows all that is sent, and sends it after a yes", async () => {
    const host = withDraft();
    await dialog(host);
    await write();
    const line = screen.getByTestId("publish-summary") as HTMLInputElement;
    expect(line.value).toBe("Folds it twice");
    fireEvent.change(line, { target: { value: "folds twice" } });
    click("publish-check");
    await until("confirm");
    expect(host.publisher.request).toEqual({
      summary: "folds twice",
      agent: "claude",
      flows: [
        {
          file: "local/sample.one/1.0.1.json",
          id: "sample.one",
          version: "1.0.1",
          text: draft(),
          note,
          changes: [
            'title changed from "List the sample repositories" to "Find the sample repositories"',
          ],
        },
      ],
      // These flows have no Desktop checkout: the editor's own copies, as the checks used.
      reference: [
        [`bundled/${DESKTOP_CONTRACT_FILES.schemaV1}`, expect.any(String)],
        [`bundled/${DESKTOP_CONTRACT_FILES.catalog}`, expect.any(String)],
      ],
    });
    const plan = screen.getByTestId("plan").textContent;
    for (const s of [
      "Tam-ma/flows",
      "flow/local-sample.one-1.0.1",
      "local/sample.one@1.0.1: folds twice",
      note,
      // The commit that was reviewed.
      "a".repeat(40),
    ]) {
      expect(plan).toContain(s);
    }
    // Plain words first: which account it goes as, and that it goes on by itself.
    const sends = screen.getByTestId("sends").textContent;
    expect(sends).toContain("as sample-publisher");
    expect(sends).toContain("doesn't merge it, because one review here is not enough");
    expect(screen.getByTestId("plan").closest("details")?.open).toBe(false);
    expect(host.publisher.calls.some((c) => c.startsWith("confirm"))).toBe(false);
    click("publish-yes");
    await until("opened");
    expect(host.publisher.calls).toContain("confirm 1");
    fireEvent.click(button("See pull request #7"));
    expect(host.publisher.calls).toContain("open pull 7");
    fireEvent.click(button("Close"));
    expect(screen.queryByTestId("publish")).toBe(null);
    expect(label()).toBe("Publish…");
  });

  it("asks again when main has moved", async () => {
    const host = withDraft();
    host.publisher.moves = true;
    await checked(host);
    click("publish-yes");
    await screen.findByTestId("moved", {}, { timeout: 5000 });
    // The new plan is about another commit, and shows that one.
    const plan = screen.getByTestId("plan").textContent;
    expect(plan).toContain("b".repeat(40));
    expect(plan).not.toContain("a".repeat(40));
    click("publish-yes");
    await until("opened");
    expect(host.publisher.calls.filter((c) => c.startsWith("confirm"))).toEqual([
      "confirm 1",
      "confirm 2",
    ]);
  });

  it("goes on while the dialog is closed, and can be found again from any flow", async () => {
    const host = withDraft();
    host.publisher.before = [{ state: "working", step: "check", said: "+ cargo run" }];
    await checked(host);
    fireEvent.keyDown(screen.getByTestId("publish"), { key: "Escape" });
    expect(screen.queryByTestId("publish")).toBe(null);
    expect(label()).toBe("Confirm…");
    await open("sample.common");
    click("publish-open");
    expect(screen.getByTestId("publish").textContent).toContain("local/sample.one@1.0.1");
    fireEvent.click(button("Cancel"));
    await until("cancelled");
    expect(host.publisher.calls.at(-1)).toBe("cancel");
  });

  it("is not started with something wrong, which it names next to the flow", async () => {
    // A step was renamed, which is a major change.
    const doc = JSON.parse(draft());
    doc.stages[0].stage_id = "renamed";
    await dialog(seeded({ files: { [`${LOCAL}/1.0.1.json`]: JSON.stringify(doc) } }));
    const said = await screen.findByTestId("publish-problems-sample.one");
    expect(said.textContent).toContain("this change needs version 2.0.0 or higher");
    expect(button("Check and review it").disabled).toBe(true);
  });

  it("needs a note, and saves the flow that is open before it is checked", async () => {
    const host = withDraft();
    await start(host);
    await open("sample.one");
    await waitFor(() => expect(screen.getByLabelText("Title")).toHaveProperty("disabled", false));
    setTitle("Another");
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    click("publish-open");
    await write();
    // What is checked is what is saved: the one button saves it first, and says so.
    expect(screen.queryByTestId("publish-problems-sample.one")).toBe(null);
    await waitFor(() => expect(button("Save and check it").disabled).toBe(false));
    click("publish-check");
    await until("confirm");
    const saved = host.files.get(`${LOCAL}/1.0.1.json`)!;
    expect(JSON.parse(saved).title).toBe("Another");
    expect(host.publisher.request?.flows[0]?.text).toBe(saved);
    cleanup();
    await dialog(withDraft());
    await write(" ");
    expect(button("Check and review it").disabled).toBe(true);
    await write();
    expect(button("Check and review it").disabled).toBe(false);
  });

  it("takes other drafts along, each with its note", async () => {
    const more = `${ROOT}/local/sample.two/1.0.0.json`;
    const host = withDraft({ [more]: flow("sample.two") });
    await dialog(host);
    await write();
    fireEvent.click(screen.getByTestId("publish-also-sample.two"));
    // It has no note of its own.
    expect(button("Check and review it").disabled).toBe(true);
    await write("It is new.", "sample.two");
    click("publish-check");
    await until("confirm");
    expect(host.publisher.request?.flows.map((f) => [f.id, f.note])).toEqual([
      ["sample.one", note],
      ["sample.two", "It is new."],
    ]);
  });

  it("is refused for a folder on hold, with the reason", async () => {
    const host = withDraft();
    host.publisher.holds = [{ folder: "local", why: "Not before the fair." }];
    await dialog(host);
    await write();
    expect((await screen.findByTestId("held")).textContent).toContain("Not before the fair.");
    expect(button("Check and review it").disabled).toBe(true);
    cleanup();
    // One on hold cannot go along either.
    const other = withDraft();
    other.publisher.holds = [{ folder: "shared", why: "Not yet." }];
    await dialog(other);
    const also = await screen.findByTestId("publish-also-sample.common");
    expect(also).toHaveProperty("disabled", true);
  });

  it("does not start when the save fails, and says why in plain words", async () => {
    const host = withDraft();
    await start(host);
    await open("sample.one");
    await waitFor(() => expect(screen.getByLabelText("Title")).toHaveProperty("disabled", false));
    setTitle("Another");
    click("publish-open");
    await write();
    host.failNext.writeFlow = new Error("the disk is full");
    await waitFor(() => expect(button("Save and check it").disabled).toBe(false));
    click("publish-check");
    const said = await screen.findByTestId("publish-unsaved");
    expect(said.textContent).toContain("It was not saved, so nothing was checked");
    expect(state()).toBe("draft");
    expect(host.publisher.calls.some((c) => c.startsWith("start"))).toBe(false);
    expect(button("Save and check it").disabled).toBe(false);
  });

  it("says each kind of failure in plain words, and the host's own under Details", async () => {
    const host = withDraft();
    const raw = "git push origin flow/local-sample.one-1.0.1: ! [rejected] (fetch first)";
    host.publisher.before = [
      { state: "failed", step: "push", message: raw, missing: [], report: null, log: [] },
    ];
    await dialog(host);
    await write();
    click("publish-check");
    await until("failed");
    const dialogEl = screen.getByTestId("publish");
    expect(plain(dialogEl)).toContain("No pull request was opened.");
    expect(plain(dialogEl)).toContain("Sending its branch to GitHub did not end well.");
    expect(plain(dialogEl)).not.toContain("git push");
    expect(dialogEl.textContent).toContain(raw);
  });

  it("says nothing of the review when what comes after it failed: there may be none", async () => {
    const host = withDraft();
    const message = "GitHub does not say what else is open";
    host.publisher.before = [{ ...FAILED, step: "prepare", message }];
    await dialog(host);
    await write();
    click("publish-check");
    await until("failed");
    const said = plain(screen.getByTestId("publish-failed"));
    expect(said).toBe("No pull request was opened. The pull request could not be prepared.");
    const dialogEl = screen.getByTestId("publish");
    expect(dialogEl.textContent).toContain(`Prepare the pull request: ${message}`);
    const stages = [...screen.getByTestId("stages").children].map((li) => [
      li.textContent,
      li.getAttribute("data-is"),
    ]);
    expect(stages).toEqual([
      ["Checking", "done"],
      ["Reviewing", "later"],
      ["Publishing", "wrong"],
    ]);
  });

  it("names a merged pull request without telling to fetch before Details", async () => {
    const host = withDraft();
    host.publisher.answer = {
      pullRequests: {
        nodes: [
          {
            number: 5,
            url: "u",
            state: "MERGED",
            mergeCommit: { oid: "a" },
            files: { nodes: [{ path: "local/sample.one/1.0.1.json" }] },
          },
        ],
      },
    };
    await dialog(host);
    const has = await screen.findByTestId("has-pull");
    expect(plain(has)).toContain("This version is published on GitHub already");
    expect(plain(has).toLowerCase()).not.toContain("fetch");
    expect(has.textContent?.toLowerCase()).toContain("fetch");
  });

  it("shows why it failed: what is missing, and each problem under its file", async () => {
    const host = withDraft();
    host.publisher.before = [
      {
        state: "failed",
        step: "check",
        message: "the check found 2 problems",
        missing: [{ name: "Node.js", why: "It is needed." }],
        report: {
          problems: ["local/sample.one/1.0.1.json: is too bright", "something else"],
          checks: [
            {
              source: "lite",
              repository: "Tam-ma/x",
              product: "main",
              commit: "e".repeat(40),
              status: "not_run",
            },
          ],
        },
        log: ["last line"],
      },
    ];
    await dialog(host);
    await write();
    click("publish-check");
    await until("failed");
    expect(screen.getByTestId("publish-failed").textContent).toContain("2 problems");
    expect(screen.getByTestId("publish-missing").textContent).toContain("Node.js");
    const files = screen.getAllByTestId("publish-file").map((e) => e.textContent);
    expect(files).toEqual(["sample.one 1.0.1is too bright", "something else"]);
    expect(screen.getByText("Tam-ma/x (main): not run")).toBeTruthy();
    // What a check writes may quote a flow.
    expect(screen.getByTestId("publish-log").textContent).toContain(
      "may contain text of your flows",
    );
    fireEvent.click(button("Back to the flow"));
    expect(screen.queryByTestId("publish")).toBe(null);
  });

  it("is cancelled while it still starts", async () => {
    const host = withDraft();
    let go = () => {};
    const start = host.publisher.start.bind(host.publisher);
    host.publisher.start = async (job, checkout, request) => {
      await new Promise<void>((r) => {
        go = r;
      });
      return start(job, checkout, request);
    };
    await dialog(host);
    await write();
    click("publish-check");
    await until("working");
    fireEvent.click(button("Cancel"));
    expect(button("Cancel").disabled).toBe(true);
    go();
    await until("cancelled");
    expect(host.publisher.calls).toContain("cancel");
    expect(host.publisher.calls).not.toContain("confirm 1");
  });

  it("holds a restart into a new version from the yes until the host has the publish", async () => {
    const host = withDraft();
    host.release.reseed({ latest: { version: "0.2.0", notes: null } });
    let go = () => {};
    const start = host.publisher.start.bind(host.publisher);
    host.publisher.start = async (job, checkout, request) => {
      await new Promise<void>((r) => {
        go = r;
      });
      return start(job, checkout, request);
    };
    await dialog(host);
    await write();
    click("publish-check");
    await until("working");
    // The draft and its note are gone; the host has no publish yet.
    fireEvent.keyDown(screen.getByTestId("publish"), { key: "Escape" });
    expect(screen.queryByTestId("publish")).toBe(null);
    fireEvent.click(await screen.findByRole("button", { name: "Restart to update" }));
    await screen.findByText(/A publish is being prepared\./);
    expect(host.release.restarted).toEqual([]);
    go();
    await waitFor(() => expect(host.publisher.calls).toContain("start"));
  });

  it("shows what else has the files", async () => {
    const host = withDraft();
    host.publisher.others = [
      { number: 12, title: "Somebody's", sure: true },
      { number: 13, title: "A big one", sure: false },
    ];
    await checked(host);
    const others = screen.getByTestId("others").textContent;
    expect(others).toContain("#12");
    expect(others).toContain("#13");
    // And the commits of the product that it was checked with, each with what it is.
    const plan = screen.getByTestId("plan").textContent;
    expect(plan).toContain("Tam-ma/sample released (eeeeeeeeee)");
    expect(plan).toContain("Tam-ma/sample main (ffffffffff)");
    click("publish-yes");
    await until("opened");
  });

  it("names one in the draft too when GitHub does not give all its files", async () => {
    const host = withDraft();
    const pageInfo = { hasNextPage: false };
    const open = (number: number, nodes: unknown[] | null) => ({
      number,
      title: `number ${number}`,
      state: "OPEN",
      files: { nodes, pageInfo },
    });
    host.publisher.answer = {
      pullRequests: { nodes: [] },
      open: { nodes: [open(12, [{ path: "x" }]), open(13, [{ path: "x" }, null]), open(14, null)] },
    };
    await dialog(host);
    const others = (await screen.findByTestId("others")).textContent;
    expect(others).not.toContain("#12");
    const unsure = "(GitHub doesn't give all its files, so it may not have them)";
    expect(others).toContain(`#13 number 13 ${unsure}#14 number 14 ${unsure}`);
    await write();
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
  });

  it("says that there is a pull request already, and shows it", async () => {
    const host = withDraft();
    host.publisher.answer = {
      pullRequests: {
        nodes: [
          {
            number: 5,
            url: "u",
            state: "MERGED",
            mergeCommit: { oid: "a" },
            files: { nodes: [{ path: "local/sample.one/1.0.1.json" }] },
          },
        ],
      },
    };
    await dialog(host);
    await write();
    expect((await screen.findByTestId("has-pull")).textContent).toContain(
      "published on GitHub already",
    );
    expect(button("Check and review it").disabled).toBe(true);
    fireEvent.click(button("See where it is"));
    // The pull request is under Details.
    fireEvent.click(
      await within(screen.getByTestId("publish")).findByRole("button", { name: "#5" }),
    );
    expect(host.publisher.calls).toContain("open pull 5");
    // Nobody knows here how it was published, so nothing says that it was checked or reviewed.
    const stages = [...screen.getByTestId("stages").children].map((li) => li.textContent);
    expect(stages).toEqual(["Publishing", "Live"]);
  });
});

describe("the review", () => {
  const FILE = "local/sample.one/1.0.1.json";
  const must = {
    file: FILE,
    pointer: "/title",
    severity: "must_fix" as const,
    message: "The title says nothing of what it finds.",
    change: "Name what it looks for.",
    earlier: false,
  };
  const aside = { ...must, severity: "note" as const, message: "A step could be shorter." };

  it("names what must be fixed, leads to it, and lets it out only with a reason", async () => {
    const host = withDraft();
    host.publisher.found = { ...cleanReview(), findings: [must, aside] };
    await checked(host);
    const review = screen.getByTestId("review").textContent;
    expect(review).toContain("Claude Code 1.2.3 found one thing that must be fixed");
    expect(screen.getAllByTestId("finding").map((f) => f.textContent)).toEqual([
      expect.stringContaining("Must be fixed"),
      expect.stringContaining("Note"),
    ]);
    // The one button that fixes it, and nothing is sent by it.
    expect(button("Fix it").className).toContain("primary");
    expect(screen.queryByTestId("publish-yes")).toBe(null);
    click("publish-anyway");
    const reason = await screen.findByTestId("finding-reason");
    expect(button("Open it anyway").disabled).toBe(true);
    expect(reason.closest("label")?.textContent).toContain("will stand in the pull request");
    fireEvent.change(reason, { target: { value: "The owner wants it so." } });
    expect(screen.getByTestId("plan").textContent).toContain('"reason": "The owner wants it so."');
    expect(button("Open it anyway").disabled).toBe(false);
    click("publish-anyway");
    await until("opened");
    expect(host.publisher.answers).toEqual({
      kept: [{ finding: 0, reason: "The owner wants it so." }],
    });
  });

  it("counts what it found apart from what is left of earlier ones", async () => {
    const old = { ...must, earlier: true };
    const name = "Claude Code 1.2.3 found";
    for (const [findings, says] of [
      [[must, must], `${name} 2 things that must be fixed.`],
      [
        [old],
        `${name} nothing new that must be fixed, but one thing from an earlier review is left.`,
      ],
      [
        [must, old, old, aside],
        `${name} one thing that must be fixed, and 2 things from earlier reviews are left.`,
      ],
    ] as const) {
      const host = withDraft();
      host.publisher.found = { ...cleanReview(), findings: [...findings] };
      await checked(host);
      expect(screen.getByTestId("review").querySelector("strong")?.textContent).toBe(says);
      cleanup();
    }
    // When this one came to nothing, all that is listed is from before, and that is said.
    const host = withDraft();
    const why = "Claude Code: it ended with an error";
    host.publisher.found = { ...cleanReview(), why, findings: [old] };
    await checked(host);
    const said = screen.getByTestId("review").textContent;
    expect(said).toContain("This time nobody reviewed it, so it cannot be sent.");
    expect(said).toContain("What is listed here was found by an earlier review.");
    expect(said).not.toContain("Nobody has reviewed it");
  });

  it("says that nobody reviewed it, keeps what the agent wrote under Details, and asks again", async () => {
    const host = withDraft();
    host.publisher.found = {
      ...cleanReview(),
      agent: null,
      name: null,
      model: null,
      why: "Claude Code: it ended with an error",
      details: ["error: a made-up complaint"],
    };
    await checked(host);
    expect(screen.getByTestId("review").textContent).toContain(
      "Nobody has reviewed it, so it cannot be sent.",
    );
    // No way round it: only a review sends it.
    expect(screen.queryByTestId("publish-anyway")).toBe(null);
    expect(screen.queryByTestId("publish-yes")).toBe(null);
    const details = screen.getByTestId("review-details");
    expect(details.textContent).toBe("error: a made-up complaint");
    expect(details.closest("details")?.open).toBe(false);
    host.publisher.found = cleanReview();
    click("publish-review");
    await waitFor(() =>
      expect(screen.getByTestId("review").textContent).toContain(
        "found nothing that must be fixed",
      ),
    );
    expect(host.publisher.calls).toContain("review 1 claude");
  });

  it("sees a change made after the review, also from another source, and leads to it there", async () => {
    const host = withDraft();
    host.publisher.found = { ...cleanReview(), findings: [must] };
    await checked(host);
    fireEvent.keyDown(screen.getByTestId("publish"), { key: "Escape" });
    setTitle("Changed after the review");
    // In another source, the publish is the same one.
    click("source-lite");
    await screen.findByTestId("part-quick-card");
    click("publish-open");
    expect((await screen.findByTestId("changed")).textContent).toContain("changed it after");
    fireEvent.keyDown(screen.getByTestId("publish"), { key: "Escape" });
    click("source-desktop");
    await screen.findByTestId("flow-sample.one");
    cleanup();
    // The thing to fix is shown where it is, from any source.
    const again = withDraft();
    again.publisher.found = { ...cleanReview(), findings: [must] };
    await checked(again);
    fireEvent.keyDown(screen.getByTestId("publish"), { key: "Escape" });
    click("source-lite");
    await screen.findByTestId("part-quick-card");
    click("publish-open");
    click("publish-fix");
    await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe("sample.one"));
    expect(screen.getByTestId("flow-version").textContent).toBe("v1.0.1");
  });

  it("says when the agent follows instructions of the person's own", async () => {
    const host = withDraft();
    host.publisher.found = { ...cleanReview("codex"), personal: true };
    await checked(host);
    expect(screen.getByTestId("personal").textContent).toBe(
      "Codex also uses your own settings on this computer, which may change what it finds.",
    );
  });

  it("says the GitHub account it goes out as, and only that it is the person's when nobody knows", async () => {
    const host = withDraft();
    host.publisher.account = "";
    await checked(host);
    const sends = screen.getByTestId("sends").textContent;
    expect(sends).toContain("opens a pull request on GitHub as your GitHub account.");
  });

  it("says there is nobody to review it, and why each one cannot", async () => {
    const host = withDraft();
    host.publisher.reviewers = host.publisher.reviewers.map((a) => ({
      ...a,
      why: `${a.name} is not installed`,
    }));
    await dialog(host);
    const none = await screen.findByTestId("no-agent");
    expect(none.textContent).toContain("Codex is not installed");
    expect(none.textContent).toContain("nothing is sent without a review");
    cleanup();
    // That they could not be looked for does not say that none is ready.
    const unknown = withDraft();
    unknown.publisher.agents = () => Promise.reject(new Error("no answer"));
    await dialog(unknown);
    const said = (await screen.findByTestId("no-agent")).textContent;
    expect(said).toContain("can't be found out now");
    expect(said).not.toContain("nobody to review it");
    // Nor is one asked at the question that nobody was shown.
    unknown.publisher.found = { ...cleanReview(), agent: null, why: "no agent was chosen" };
    await write();
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    click("publish-check");
    await until("confirm");
    expect(unknown.publisher.request?.agent).toBe(undefined);
    expect(screen.getByTestId("publish-review")).toHaveProperty("disabled", true);
  });

  it("sends the agent that is shown along, also when it is the one remembered", async () => {
    const host = withDraft();
    host.publisher.reviewers = host.publisher.reviewers.map((a) => ({
      ...a,
      chosen: a.id === "claude",
    }));
    let show = () => {};
    const agents = host.publisher.agents.bind(host.publisher);
    host.publisher.agents = async () => {
      const all = await agents();
      await new Promise<void>((done) => {
        show = done;
      });
      return all;
    };
    await dialog(host);
    await write();
    // Not before it is seen who gets the files.
    await waitFor(() => expect(button("Check and review it").disabled).toBe(true));
    show();
    expect(await screen.findByTestId("publish-agent")).toHaveProperty("value", "claude");
    // Another window chooses another one now.
    host.publisher.reviewers = host.publisher.reviewers.map((a) => ({
      ...a,
      chosen: a.id === "codex",
    }));
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    click("publish-check");
    await until("confirm");
    expect(host.publisher.request?.agent).toBe("claude");
  });
});

describe("what a window can't know", () => {
  it("names flows that were not read, also when no caller is seen to be left behind", async () => {
    const two = `${ROOT}/local/sample.two/1.0.0.json`;
    await dialog(withDraft({ [two]: "{ not JSON" }));
    const said = (await screen.findByTestId("publish-behind")).textContent;
    expect(said).toContain("Not read, so a call in them would not show here: sample.two 1.0.0");
  });

  it("offers what ends it again when a cancel was lost at the question", async () => {
    const at = { file: "local/sample.one/1.0.1.json", pointer: "/title", change: "" };
    const must = { ...at, severity: "must_fix" as const, message: "It is short.", earlier: false };
    for (const how of ["changed", "fix"]) {
      const host = withDraft();
      host.publisher.found = { ...cleanReview(), findings: how === "fix" ? [must] : [] };
      await checked(host);
      if (how === "changed") {
        fireEvent.keyDown(screen.getByTestId("publish"), { key: "Escape" });
        setTitle("Changed after the review");
        click("publish-open");
        await screen.findByTestId("changed");
      }
      const ends = () => button(how === "changed" ? "Check it again" : "Fix it");
      const cancel = host.publisher.cancel.bind(host.publisher);
      host.publisher.cancel = () => new Promise(() => {});
      fireEvent.click(ends());
      expect(ends().disabled).toBe(true);
      await waitFor(() => expect(ends().disabled).toBe(false));
      // There is no yes while it may be ending.
      const yes = screen.queryByTestId("publish-anyway") as HTMLButtonElement | null;
      expect(yes?.disabled ?? true).toBe(true);
      host.publisher.cancel = cancel;
      fireEvent.click(ends());
      if (how === "changed") await until("draft");
      else await waitFor(() => expect(screen.queryByTestId("publish")).toBe(null));
      cleanup();
    }
  });

  it("offers to cancel again when it goes on after a cancel", async () => {
    const host = withDraft();
    host.publisher.before = [{ state: "working", step: "check", said: null }];
    host.publisher.read = async () => ({ state: "working", step: "check", said: null });
    const cancel = vi.fn(() => new Promise<void>(() => {}));
    host.publisher.cancel = cancel;
    await dialog(host);
    await write();
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    click("publish-check");
    await until("working");
    await waitFor(() => expect(button("Cancel").disabled).toBe(false));
    fireEvent.click(button("Cancel"));
    expect(button("Cancel").disabled).toBe(true);
    await waitFor(() => expect(button("Cancel").disabled).toBe(false));
    fireEvent.click(button("Cancel"));
    expect(cancel).toHaveBeenCalledTimes(2);
  });
});

describe("callers that a version leaves behind", () => {
  /** The made-up flows with a history, for a Desktop that runs their engine. */
  const history = () => {
    // It offers format 2, with its own schema of it: the changelog that the made-up flows have.
    const catalog = { ...stub, definitionFormat: 2, engine: { ...stub.engine, current: 2 } };
    const at = "/m/desktop/crates/tamma-workflows/flows";
    const files = {
      [`${at}/${DESKTOP_CONTRACT_FILES.catalog}`]: JSON.stringify(catalog),
      [`${at}/${DESKTOP_CONTRACT_FILES.schemaV1}`]: JSON.stringify(sharedSchema),
      [`${at}/${DESKTOP_CONTRACT_FILES.schemaV2}`]: JSON.stringify(v2Schema),
    };
    return madeUp({ files, settings: { flows: HISTORY, checkouts: { desktop: "/m/desktop" } } });
  };
  const behind = () => within(screen.getByTestId("publish-behind"));
  const caller = (id: string) => behind().getByTestId(`publish-caller-${id}`);

  /** The shared flow of the made-up history, whose next version breaks three callers. */
  async function publishTidy(host = history()) {
    await tidy(host);
    await waitFor(() =>
      expect(screen.getByTestId("publish-open")).toHaveProperty("disabled", false),
    );
    click("publish-open");
    await screen.findByTestId("publish-behind");
    return host;
  }

  it("go along in the new versions that the Callers page makes for them", async () => {
    const host = await publishTidy();
    expect(caller("sample.digest").textContent).toContain("^1.1");
    // One that takes any version from 1.1.0 is not left behind.
    expect(behind().queryByTestId("publish-caller-sample.nightly")).toBe(null);
    // Another source's flow is named, and cannot be changed here.
    expect(within(caller("sample-build")).queryByRole("button")).toBe(null);
    expect(caller("sample-build").textContent).toContain("not changed from here");
    const path = `${HISTORY}/local/sample.digest/1.1.1.json`;
    expect(host.files.has(path)).toBe(false);
    fireEvent.click(within(caller("sample.digest")).getByRole("button"));
    const also = await screen.findByTestId("publish-also-sample.digest");
    expect(also).toHaveProperty("checked", true);
    expect(JSON.parse(host.files.get(path)!).stages[0].range).toBe("^2.0");
    await waitFor(() => expect(behind().queryByTestId("publish-caller-sample.digest")).toBe(null));
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    click("publish-check");
    await until("confirm");
    expect(host.publisher.request?.flows.map((f) => [f.file, f.note])).toEqual([
      ["shared/sample.tidy/2.0.0.json", "Stops recording: callers read the report."],
      ["local/sample.digest/1.1.1.json", "Calls sample.tidy 2.0.0"],
    ]);
  });

  it("stay as they are when nobody asks, and do not stop the publish", async () => {
    const host = history();
    const before = new Map(host.files);
    await publishTidy(host);
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    click("publish-check");
    await until("confirm");
    expect(host.publisher.request?.flows.map((f) => f.id)).toEqual(["sample.tidy"]);
    expect(host.files).toEqual(before);
  });

  it("are left alone while they are open with changes", async () => {
    const host = history();
    await tidy(host);
    click("flow-sample.monday");
    await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe("sample.monday"));
    click("new-version");
    await waitFor(() => expect(screen.getByLabelText("Title")).toHaveProperty("disabled", false));
    click("flow-sample.tidy");
    await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe("sample.tidy"));
    click("publish-open");
    await screen.findByTestId("publish-behind");
    // Both the file and the open text have the old range.
    const said = behind().getAllByTestId(/^publish-caller-sample\.monday/);
    for (const row of said) expect(within(row).queryByRole("button")).toBe(null);
    expect(said.map((r) => r.textContent).join()).toContain("not saved");
  });

  it("say why when the new version cannot be saved", async () => {
    const host = await publishTidy();
    host.failNext.writeFlow = new Error("the disk is full");
    fireEvent.click(within(caller("sample.digest")).getByRole("button"));
    expect((await behind().findByRole("alert")).textContent).toContain("the disk is full");
    expect(screen.queryByTestId("publish-also-sample.digest")).toBe(null);
  });

  it("holds a restart while a caller's new version is still being saved after the publish dialog closes", async () => {
    const host = history();
    host.release.latest = { version: "0.2.0", notes: null };
    await publishTidy(host);
    const writesBefore = host.calls.filter((c) => c === "writeFlow").length;
    const releaseWrite = host.hold("writeFlow");
    fireEvent.click(within(caller("sample.digest")).getByRole("button"));
    await waitFor(() =>
      expect(host.calls.filter((c) => c === "writeFlow").length).toBe(writesBefore + 1),
    );
    // Close the publish dialog while LeftBehind's writeFlow is still in flight.
    fireEvent.click(button("Cancel"));
    await waitFor(() => expect(screen.queryByTestId("publish")).toBe(null));

    fireEvent.click(await screen.findByRole("button", { name: "Restart to update" }));
    await screen.findByText(/sample\.digest.*is still being saved\./);
    expect(host.release.restarted).toEqual([]);

    await act(async () => releaseWrite());
    await waitFor(() => expect(host.release.restarted).toEqual(["0.2.0"]));
  });

  it("releases the restart hold when a caller's in-flight save fails after the publish dialog closes", async () => {
    const host = history();
    host.release.latest = { version: "0.2.0", notes: null };
    await publishTidy(host);
    const writesBefore = host.calls.filter((c) => c === "writeFlow").length;
    const releaseWrite = host.hold("writeFlow");
    host.failNext.writeFlow = new Error("the disk is full");
    fireEvent.click(within(caller("sample.digest")).getByRole("button"));
    await waitFor(() =>
      expect(host.calls.filter((c) => c === "writeFlow").length).toBe(writesBefore + 1),
    );
    fireEvent.click(button("Cancel"));
    await waitFor(() => expect(screen.queryByTestId("publish")).toBe(null));

    fireEvent.click(await screen.findByRole("button", { name: "Restart to update" }));
    await screen.findByText(/sample\.digest.*is still being saved\./);
    expect(host.release.restarted).toEqual([]);

    await act(async () => releaseWrite());
    await waitFor(() => expect(host.release.restarted).toEqual(["0.2.0"]));
  });
});

describe("the note of what changed", () => {
  const changelog = () => screen.getByLabelText("Changelog") as HTMLTextAreaElement;
  const box = () => screen.getByTestId("publish-note-sample-pack") as HTMLTextAreaElement;
  const opened = async () => {
    const host = await lite();
    await openPart("paper-plane");
    await waitFor(() =>
      expect(screen.getByTestId("publish-open")).toHaveProperty("disabled", false),
    );
    click("publish-open");
    await screen.findByTestId("publish-note-sample-pack");
    return host;
  };

  const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

  it("is the playbook's own changelog, and a change to either is a change to both, undone at once", async () => {
    const host = await opened();
    const was = host.files.get(`${PACK}/1.1.1.json`);
    expect(box().value).toBe("Fold slowly");
    fireEvent.change(box(), { target: { value: "Fold slowly, then" } });
    // Longer than a save would wait for, and still one edit.
    await wait(600);
    fireEvent.change(box(), { target: { value: "Fold slowly, then fly" } });
    await wait(600);
    expect(box().value).toBe("Fold slowly, then fly");
    // Nothing is written by itself: a change made to the file meanwhile by another editor stays.
    expect(host.files.get(`${PACK}/1.1.1.json`)).toBe(was);
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(button("Cancel"));
    expect(changelog().value).toBe("Fold slowly, then fly");
    // One undo takes back the whole edit of the note.
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(changelog().value).toBe("Fold slowly");
    // And the box follows the flow.
    click("publish-open");
    await waitFor(() => expect(box().value).toBe("Fold slowly"));
  });

  it("is saved with the flow when the check starts, and what is checked is what was saved", async () => {
    // A version that may be published: it says what it needs.
    const pack = JSON.parse(packText("pack-1.1.1.json"));
    pack.workflows[0].requires = { engine: ">=3", gateway: ">=0.2.0" };
    const host = seeded({ files: { [`${PACK}/1.1.1.json`]: JSON.stringify(pack, null, 2) } });
    await lite(host);
    await openPart("paper-plane");
    await waitFor(() =>
      expect(screen.getByTestId("publish-open")).toHaveProperty("disabled", false),
    );
    click("publish-open");
    await screen.findByTestId("publish-note-sample-pack");
    fireEvent.change(box(), { target: { value: "Fold slowly, then fly" } });
    const check = screen.getByTestId("publish-check") as HTMLButtonElement;
    await waitFor(() =>
      expect([check.textContent, check.disabled]).toEqual(["Save and check it", false]),
    );
    click("publish-check");
    await until("confirm");
    const saved = host.files.get(`${PACK}/1.1.1.json`)!;
    expect(JSON.parse(saved).workflows[0].changelog).toBe("Fold slowly, then fly");
    const [sent] = host.publisher.request?.flows ?? [];
    expect(sent?.note).toBe("Fold slowly, then fly");
    expect(sent?.text).toBe(saved);
    // It saves, checks and reviews in the whole app: more than the usual five seconds on a busy
    // computer.
  }, 20_000);

  it("is the changelog of the playbook it was read from, by which one, not by its words", async () => {
    // quick-card 1.1.1 is published already, with a changelog of the same words as the one of
    // paper-plane, which is what changed in this version.
    const pack = JSON.parse(packText("pack-1.1.1.json"));
    pack.workflows[1].version = "1.1.1";
    pack.workflows[1].changelog = "Fold slowly";
    const before = JSON.parse(packText("pack-1.1.0.json"));
    before.workflows[1] = pack.workflows[1];
    const files = {
      [`${PACK}/1.1.1.json`]: JSON.stringify(pack, null, 2),
      [`${PACK}/1.1.0.json`]: JSON.stringify(before, null, 2),
    };
    const host = seeded({ files });
    await lite(host);
    await openPart("quick-card");
    await waitFor(() =>
      expect(screen.getByTestId("publish-open")).toHaveProperty("disabled", false),
    );
    click("publish-open");
    await screen.findByTestId("publish-note-sample-pack");
    fireEvent.change(box(), { target: { value: "Fold slowly, and fast" } });
    // A box of its own: what is typed stays there.
    expect(box().value).toBe("Fold slowly, and fast");
    fireEvent.click(button("Cancel"));
    // The note is paper-plane's, so quick-card's changelog stays as it was.
    expect(changelog().value).toBe("Fold slowly");
    expect(saveButton().disabled).toBe(true);
  });

  it("is a box of its own when several playbooks changed", async () => {
    const pack = JSON.parse(packText("pack-1.1.1.json"));
    pack.workflows[1].version = "1.1.1";
    pack.workflows[1].changelog = "Lay it flat";
    const host = seeded({ files: { [`${PACK}/1.1.1.json`]: JSON.stringify(pack, null, 2) } });
    await lite(host);
    await openPart("paper-plane");
    await waitFor(() =>
      expect(screen.getByTestId("publish-open")).toHaveProperty("disabled", false),
    );
    click("publish-open");
    await screen.findByTestId("publish-note-sample-pack");
    expect(box().value).toContain("paper-plane: Fold slowly");
    expect(box().value).toContain("quick-card: Lay it flat");
    fireEvent.change(box(), { target: { value: "Both fold" } });
    fireEvent.click(button("Cancel"));
    expect(changelog().value).toBe("Fold slowly");
  });

  it("stays a box of its own where the flow has no changelog", async () => {
    const host = withDraft();
    await dialog(host);
    await write("Only here.");
    expect((screen.getByTestId("publish-note-sample.one") as HTMLTextAreaElement).value).toBe(
      "Only here.",
    );
    expect(host.files.get(`${LOCAL}/1.0.1.json`)).toBe(draft());
  });
});

it("catches in a Lite pack what the flows repository would refuse", async () => {
  await lite();
  click("part-quick-card");
  await waitFor(() => expect(screen.getByTestId("publish-open")).toHaveProperty("disabled", false));
  click("publish-open");
  // The sample's newest version does not say what it needs.
  const said = await screen.findByTestId("publish-problems-sample-pack");
  expect(said.textContent).toContain("must say which engine and gateway it needs");
  cleanup();

  const pack = JSON.parse(packText("pack-1.1.1.json"));
  pack.workflows[0].requires = { engine: ">=3", gateway: ">=0.2.0" };
  await lite(seeded({ files: { [`${PACK}/1.1.1.json`]: JSON.stringify(pack) } }));
  click("part-quick-card");
  await waitFor(() => expect(screen.getByTestId("publish-open")).toHaveProperty("disabled", false));
  click("publish-open");
  await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
});

describe("a published version", () => {
  const record = (channel: string, version: string) => ({
    pageInfo: { hasNextPage: false },
    nodes: [
      {
        createdAt: "2026-12-20T10:00:00Z",
        payload: {
          schema: "tamma.flow-deployment.v1",
          target: "desktop",
          channel,
          active: { "sample.one": version },
        },
        latestStatus: { state: "SUCCESS" },
      },
    ],
  });
  const merged = (production: string) => ({
    pullRequests: {
      nodes: [
        {
          number: 5,
          url: "u",
          state: "MERGED",
          mergedAt: new Date().toISOString(),
          mergeCommit: { oid: "a".repeat(40) },
          files: { nodes: [{ path: "local/sample.one/1.0.0.json" }] },
        },
      ],
    },
    desktop_staging: record("staging", "1.0.0"),
    desktop_production: record("production", production),
  });

  it("shows where it is, and asks again only while something can change", async () => {
    const host = seeded();
    host.publisher.answer = merged("0.9.0");
    host.publisher.deployAnswer = { run: { status: "in_progress" }, report: null };
    await start(host);
    await open("sample.one");
    await waitFor(() => expect(label()).toBe("Deploys…"));
    vi.useFakeTimers();
    click("publish-open");
    const asked = () => host.publisher.calls.filter((c) => c.startsWith("progress")).length;
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    await pass(0);
    expect(screen.getByTestId("where-sample.one-staging").dataset.at).toBe("active");
    const production = screen.getByTestId("where-sample.one-production");
    expect(production.dataset.at).toBe("deploying");
    expect(production.textContent).toContain("Deployed: 0.9.0");
    expect(asked()).toBe(1);
    await pass(EVERY_MS - 100);
    expect(asked()).toBe(1);
    host.publisher.answer = merged("1.0.0");
    host.publisher.deployAnswer = {
      run: { status: "completed", conclusion: "success" },
      report: null,
    };
    await pass(200);
    expect(asked()).toBe(2);
    expect(screen.getByTestId("where-sample.one-production").dataset.at).toBe("active");
    await pass(30 * EVERY_MS);
    expect(asked()).toBe(2);
  });

  it("asks for the report of a deploy once, and again when it is run again", async () => {
    const host = seeded();
    host.publisher.answer = merged("0.9.0");
    const report = (status: string, reason: string | null) =>
      JSON.stringify({
        schema: "tamma.flow-deploy-report.v1",
        targets: ["staging", "production"].map((channel) => ({
          target: "desktop",
          channel,
          status,
          reason,
          active: { "sample.one": "1.0.0" },
        })),
      });
    const ran = (run_attempt: number) => ({ id: 4, run_attempt, status: "completed" });
    host.publisher.deployAnswer = { run: ran(1), report: report("failed", "no room") };
    await start(host);
    await open("sample.one");
    await waitFor(() => expect(label()).toBe("Deploys…"));
    click("publish-open");
    const production = () => screen.getByTestId("where-sample.one-production");
    await waitFor(() => expect(production().dataset.at).toBe("failed"));
    fireEvent.click(within(production()).getByRole("button", { name: "See the run" }));
    expect(host.publisher.calls).toContain("open run 4");
    fireEvent.click(button("Look again"));
    await waitFor(() => expect(host.publisher.calls.at(-1)).toBe("deploy have 4/1"));
    await waitFor(() => expect(button("Look again").disabled).toBe(false));
    expect(production().textContent).toContain("no room");
    // The same commit, run again: the old failure says nothing now.
    host.publisher.deployAnswer = { run: { ...ran(2), status: "in_progress" }, report: null };
    fireEvent.click(button("Look again"));
    await waitFor(() => expect(production().dataset.at).toBe("deploying"));
  });

  it("asks no more once it is closed", async () => {
    const host = seeded();
    host.publisher.deployAnswer = { run: { status: "in_progress" }, report: null };
    host.publisher.answer = merged("0.9.0");
    await start(host);
    await open("sample.one");
    await waitFor(() => expect(label()).toBe("Deploys…"));
    vi.useFakeTimers();
    click("publish-open");
    await act(() => vi.advanceTimersByTimeAsync(0));
    const asked = host.publisher.calls.length;
    fireEvent.click(button("Close"));
    await act(() => vi.advanceTimersByTimeAsync(30 * EVERY_MS));
    expect(host.publisher.calls.length).toBe(asked);
  });
});

describe("what the check starts from", () => {
  /** The draft opened, with a change of its own, and the dialog open on it. */
  async function changed(host: MemoryHost) {
    await start(host);
    await open("sample.one");
    setTitle("Find the sample repositories, twice");
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    click("publish-open");
    await write();
    await waitFor(() => expect(button("Save and check it").disabled).toBe(false));
  }

  it("does not save over what another editor saved meanwhile", async () => {
    const host = withDraft();
    await changed(host);
    // Another editor saves the same file first.
    const theirs = draft().replace("Find the sample", "Their sample");
    host.files.set(`${LOCAL}/1.0.1.json`, theirs);
    click("publish-check");
    await screen.findByTestId("publish-unsaved");
    expect(host.files.get(`${LOCAL}/1.0.1.json`)).toBe(theirs);
    expect(host.publisher.request).toBe(null);
  });

  it("does not save over a file it cannot read again", async () => {
    const host = withDraft();
    await changed(host);
    // Another program saves the same file, and it cannot be read for a moment.
    const theirs = draft().replace("Find the sample", "Their sample");
    host.files.set(`${LOCAL}/1.0.1.json`, theirs);
    const read = host.readFlow.bind(host);
    host.readFlow = async (...args: Parameters<typeof read>) => {
      if (args[1] === "sample.one" && args[2] === "1.0.1") throw new Error("the file is busy");
      return read(...args);
    };
    click("publish-check");
    await screen.findByTestId("publish-unsaved");
    expect(host.files.get(`${LOCAL}/1.0.1.json`)).toBe(theirs);
    expect(host.publisher.request).toBe(null);
  });

  it("does not save over what another program saved right before, also when the folder could not be listed", async () => {
    const host = withDraft();
    await changed(host);
    const path = `${LOCAL}/1.0.1.json`;
    const theirs = draft().replace("Find the sample", "Their sample");
    // The folder cannot be listed this once, and another program saves just before the write.
    const list = host.listFlows.bind(host);
    let fails = true;
    host.listFlows = async (...args: Parameters<typeof list>) => {
      if (fails) {
        fails = false;
        throw new Error("the folder is busy");
      }
      return list(...args);
    };
    const write = host.writeFlow.bind(host);
    host.writeFlow = async (...args: Parameters<typeof write>) => {
      host.files.set(path, theirs);
      return write(...args);
    };
    click("publish-check");
    await screen.findByTestId("publish-unsaved");
    expect(host.files.get(path)).toBe(theirs);
    expect(host.publisher.request).toBe(null);
  });

  it("goes on with the check when the save gives the flow another id", async () => {
    const host = withDraft();
    await start(host);
    await open("sample.one");
    act(() => {
      const view = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
      const now = view.state.doc.toString();
      const next = now.replace('"id": "sample.one"', '"id": "sample.two"');
      expect(next).not.toBe(now);
      view.dispatch({ changes: { from: 0, to: now.length, insert: next } });
    });
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    click("publish-open");
    await write();
    await waitFor(() => expect(button("Save and check it").disabled).toBe(false));
    click("publish-check");
    await until("confirm");
    const [sent] = host.publisher.request?.flows ?? [];
    expect([sent?.id, sent?.file]).toEqual(["sample.two", "local/sample.two/1.0.1.json"]);
  });

  it("says so when the flows cannot be read again after the save, and can be asked again", async () => {
    const host = withDraft();
    await changed(host);
    let saved = false;
    let fails = true;
    const write = host.writeFlow.bind(host);
    host.writeFlow = async (...args: Parameters<typeof write>) => {
      const done = await write(...args);
      saved = true;
      return done;
    };
    const list = host.listFlows.bind(host);
    host.listFlows = async (...args: Parameters<typeof list>) => {
      if (saved && fails) throw new Error("the folder is busy");
      return list(...args);
    };
    click("publish-check");
    const said = await screen.findByTestId("publish-unsaved");
    expect(plain(said)).toContain("could not be read again");
    expect(host.publisher.request).toBe(null);
    fails = false;
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    click("publish-check");
    await until("confirm");
  });

  it("starts nothing when the dialog is closed while it saves", async () => {
    const host = withDraft();
    await changed(host);
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const write = host.writeFlow.bind(host);
    host.writeFlow = async (...args: Parameters<typeof write>) => {
      await gate;
      return write(...args);
    };
    click("publish-check");
    fireEvent.click(button("Cancel"));
    release();
    await waitFor(() => expect(saveButton().disabled).toBe(true));
    await act(() => new Promise((r) => setTimeout(r, 200)));
    expect(host.publisher.request).toBe(null);
    expect(screen.queryByTestId("publish")).toBe(null);
  });

  it("checks the version that the save made, from the list as it is after it", async () => {
    const host = withDraft();
    await start(host);
    await open("sample.one");
    const version = screen.getByLabelText("Version") as HTMLInputElement;
    fireEvent.change(version, { target: { value: "1.0.2" } });
    fireEvent.blur(version);
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    click("publish-open");
    await write();
    await waitFor(() => expect(button("Save and check it").disabled).toBe(false));
    click("publish-check");
    await until("confirm");
    const [sent] = host.publisher.request?.flows ?? [];
    expect([sent?.version, sent?.file]).toEqual(["1.0.2", "local/sample.one/1.0.2.json"]);
    expect(sent?.text).toBe(host.files.get(`${LOCAL}/1.0.2.json`));
  });

  it("says in plain words that a step was not taken, with the host's words under Details", async () => {
    const host = await checked();
    host.publisher.confirm = async () => {
      const why = "gh: exit status 1: refs/heads/flow/local-sample.one-1.0.1 was rejected";
      throw new HostError("invalid", why);
    };
    click("publish-yes");
    const dialog = screen.getByTestId("publish");
    await waitFor(() => expect(dialog.textContent).toContain("refs/heads"));
    expect(plain(dialog)).not.toContain("refs/heads");
    expect(plain(dialog)).toContain("That was not done.");
  });
});

describe("a publish without a review", () => {
  it("asks the agent that was to make it, and names another one when that is not ready", async () => {
    const failed = { ...cleanReview("codex"), name: null, model: null, why: "Codex: it ended" };
    const ready = (host: MemoryHost, is: boolean) => {
      host.publisher.reviewers = [
        // The one that was chosen before.
        { id: "claude", name: "Claude Code", why: null, chosen: true, personal: false },
        {
          id: "codex",
          name: "Codex",
          why: is ? null : "not signed in",
          chosen: false,
          personal: false,
        },
      ];
    };
    for (const [found, is, says, asks] of [
      [failed, true, "Review it with Codex", "codex"],
      [failed, false, "Review it with Claude Code", "claude"],
    ] as const) {
      const host = withDraft();
      ready(host, is);
      host.publisher.found = found;
      await checked(host);
      expect(screen.getByTestId("publish-review").textContent).toBe(says);
      click("publish-review");
      await waitFor(() => expect(host.publisher.calls).toContain(`review 1 ${asks}`));
      await until("confirm");
      // The next draft here is reviewed by the same one, as it says.
      host.publisher.found = cleanReview();
      cleanup();
    }
    // What was chosen for this publish counts, and stays chosen for the next one from here.
    const host = withDraft();
    ready(host, true);
    host.publisher.found = { ...failed, agent: "claude" };
    await checked(host);
    fireEvent.click(button("Cancel"));
    await until("cancelled");
    fireEvent.click(button("Back"));
    await until("draft");
    fireEvent.change(await screen.findByTestId("publish-agent"), { target: { value: "codex" } });
    host.publisher.found = failed;
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    click("publish-check");
    await until("confirm");
    fireEvent.click(button("Cancel"));
    await until("cancelled");
    fireEvent.click(button("Back"));
    await until("draft");
    // Back to the one that was chosen at first: the host is told so.
    fireEvent.change(await screen.findByTestId("publish-agent"), { target: { value: "claude" } });
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    click("publish-check");
    await until("confirm");
    expect(host.publisher.request?.agent).toBe("claude");
  });

  it("says nothing of the flow, or of its pull request, that nobody knows here", async () => {
    const host = withDraft();
    const at = { file: "local/sample.one/1.0.1.json", pointer: "/title", earlier: true };
    const said = { ...at, severity: "must_fix" as const, message: "It is short.", change: "" };
    host.publisher.found = { ...cleanReview(), findings: [said], why: "Claude Code: it ended" };
    await checked(host);
    const all = plain(screen.getByTestId("publish"));
    // The file may have changed since, when its review failed.
    expect(all).toContain("An earlier review found this.");
    expect(all).not.toContain("not changed since");
    expect(all).toContain("This time nobody reviewed it, so it cannot be sent.");
    expect(screen.getByTestId("publish").textContent).toContain(
      "There is no review yet that it can be published with.",
    );
    expect(screen.queryByTestId("publish-yes")).toBe(null);
    expect(screen.queryByTestId("publish-anyway")).toBe(null);
    expect(plain(screen.getByTestId("sends"))).toContain(
      "Nothing has been sent yet. Publishing it opens a pull request on GitHub",
    );
  });
});

describe("something that must still be fixed", () => {
  const FILE = "local/sample.one/1.0.1.json";
  const NEXT = "/memory/other-flows";
  const saysIt = "These points must still be fixed, and they will not be remembered once";
  const question = () => screen.findByRole("dialog", { name: "Close the editor to update?" });
  const answer = (dialog: HTMLElement, name: string) =>
    fireEvent.click(within(dialog).getByRole("button", { name }));
  const restart = async () =>
    fireEvent.click(await screen.findByRole("button", { name: "Restart to update" }));

  /** A draft with findings, and its publish given up, while a new version is ready. */
  async function found(...places: string[]) {
    const host = withDraft();
    host.release.latest = { version: "0.2.0", notes: null };
    const at = { file: FILE, change: "", earlier: false, message: "It is short." };
    host.publisher.found = {
      ...cleanReview(),
      findings: places.map((pointer) => ({ ...at, pointer, severity: "must_fix" })),
    };
    await checked(host);
    fireEvent.click(button("Cancel"));
    await until("cancelled");
    fireEvent.click(button("Close"));
    await waitFor(() => expect(screen.queryByTestId("publish")).toBe(null));
    return host;
  }

  it("is not asked about when the folder is switched, and stays", async () => {
    const host = await found("/title");
    host.files.set(`${NEXT}/flows.json`, LAYOUT);
    host.next.folder = NEXT;
    clickSetting("change-flows");
    await waitFor(() => expect(host.calls).toContain("setCheckout"));
    expect(screen.queryByText(saysIt, { exact: false })).toBe(null);
    // It is said before the editor is closed, whatever folder is open by then.
    await restart();
    const first = await question();
    expect(within(first).getByRole("listitem").textContent).toBe(`${FILE} /title: It is short.`);
  });

  it("is told before a restart into a new version, each place of it", async () => {
    const host = await found("/title", "/steps/0");
    await restart();
    const first = await question();
    expect(first.textContent).toContain(`${saysIt} the editor is closed`);
    expect(within(first).getAllByRole("listitem")).toHaveLength(2);
    expect(names(first)).toEqual(["Close anyway", "Go back"]);
    answer(first, "Go back");
    await waitFor(() => expect(screen.queryByText(saysIt, { exact: false })).toBe(null));
    expect(host.release.restarted).toEqual([]);
    await restart();
    answer(await question(), "Close anyway");
    await waitFor(() => expect(host.release.restarted).toEqual(["0.2.0"]));
  });

  it("may be lost when it can't be read, which is told with the same buttons", async () => {
    const host = await found("/title");
    host.publisher.openPoints = () => Promise.reject(new HostError("io", "no answer"));
    await restart();
    const said = await question();
    expect(said.textContent).toContain("Whether anything must still be fixed can't be read.");
    expect(within(said).queryByRole("listitem")).toBe(null);
    expect(names(said)).toEqual(["Close anyway", "Go back"]);
    answer(said, "Close anyway");
    await waitFor(() => expect(host.release.restarted).toEqual(["0.2.0"]));
  });

  it("is not there, and nothing is asked", async () => {
    const host = await found();
    await restart();
    await waitFor(() => expect(host.release.restarted).toEqual(["0.2.0"]));
  });

  it("is a line each, as far as there is room", () => {
    const point = (place: string | null, message: string) => ({ file: FILE, place, message });
    const same = [point("/title", "It is short."), point("/steps/0", "It is short.")];
    expect(lines([...same, point(null, "It is odd.")])).toEqual([
      `${FILE} /title: It is short.`,
      `${FILE} /steps/0: It is short.`,
      `${FILE}: It is odd.`,
    ]);
    const shown = lines(Array.from({ length: 12 }, () => point(null, "x".repeat(600))));
    const rest = "The whole list is in the publish window.";
    expect([shown.length, shown.at(-1)]).toEqual([9, `and 4 more, not shown here. ${rest}`]);
    expect(Math.max(...shown.map((l) => l.length))).toBe(160);
    // One that is cut off is not shown whole either, and nothing else is said of the rest.
    expect(lines([point(null, "x".repeat(600))]).slice(1)).toEqual([rest]);
    // A sign of two parts counts as one, and is not cut in two.
    expect([...(lines([point(null, "😀".repeat(600))])[0] ?? "")].at(-2)).toBe("😀");
  });

  /** The list in the publish window, once it has this many. */
  const listed = async (many: number) => {
    const list = await screen.findByTestId("open-points");
    await waitFor(() => expect(list.querySelectorAll("li")).toHaveLength(many));
    return list;
  };

  it("is all in the publish window, however much it is, also when the question can't show it", async () => {
    const host = await found("/title");
    const point = (n: number) => ({
      file: `lite/other-${n}/1.0.0.json`,
      place: n ? "/title" : null,
      message: `${n} ${"x".repeat(500)}`,
    });
    host.publisher.points = Array.from({ length: 12 }, (_, n) => point(n));
    await restart();
    const first = await question();
    expect(first.textContent).toContain("and 4 more, not shown here. The whole list is in");
    answer(first, "Go back");
    click("publish-open");
    const list = await listed(12);
    expect(list.querySelector("summary")?.textContent).toBe("12 points must still be fixed");
    for (const { file, message } of host.publisher.points) {
      expect(list.textContent).toContain(file);
      expect(list.textContent).toContain(message);
    }
  });

  it("is in the publish window also in another folder, where no flow is open", async () => {
    const host = await found("/title");
    host.files.set(`${NEXT}/flows.json`, LAYOUT);
    host.next.folder = NEXT;
    clickSetting("change-flows");
    await waitFor(() => expect(host.calls).toContain("setCheckout"));
    fireEvent.click(await screen.findByTestId("publish-open"));
    const list = await listed(1);
    expect(list.querySelector("summary")?.textContent).toBe("One point must still be fixed");
    expect(list.textContent).toContain(`${FILE} /title: It is short.`);
  });

  it("is said not to be known in the publish window when it can't be read, and is not there when there is none", async () => {
    const host = await found();
    click("publish-open");
    await until("draft");
    expect(screen.queryByTestId("open-points")).toBe(null);
    host.publisher.openPoints = () => Promise.reject(new HostError("io", "no answer"));
    fireEvent.focus(window);
    expect((await screen.findByTestId("points-unread")).textContent).toBe(
      "Whether anything must still be fixed can't be read. Look again",
    );
  });

  it("stays in reach when it can't be read again and no flow is open, with a way to look again", async () => {
    const host = await found("/title");
    host.files.set(`${NEXT}/flows.json`, LAYOUT);
    host.next.folder = NEXT;
    clickSetting("change-flows");
    await waitFor(() => expect(host.calls).toContain("setCheckout"));
    fireEvent.click(await screen.findByTestId("publish-open"));
    await listed(1);
    const read = host.publisher.openPoints;
    host.publisher.openPoints = () => Promise.reject(new HostError("io", "no answer"));
    fireEvent.focus(window);
    const said = await screen.findByTestId("points-unread");
    expect(said.textContent).toContain("can't be read right now. This is the last one");
    expect((await listed(1)).textContent).toContain(`${FILE} /title: It is short.`);
    // Closed and opened again, it is all still there.
    fireEvent.click(button("Close"));
    fireEvent.click(await screen.findByTestId("publish-open"));
    await listed(1);
    host.publisher.openPoints = read;
    fireEvent.click(button("Look again"));
    await waitFor(() => expect(screen.queryByTestId("points-unread")).toBe(null));
    await listed(1);
    // Once it is known that nothing is left, there is nothing to show.
    host.publisher.points = [];
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByTestId("publish")).toBe(null));
    expect(screen.getByTestId("publish-open")).toHaveProperty("disabled", true);
  });

  it("can be asked for again also when it was never read", async () => {
    const host = withDraft();
    const read = host.publisher.openPoints;
    host.publisher.openPoints = () => Promise.reject(new HostError("io", "no answer"));
    await start(host);
    fireEvent.click(await screen.findByTestId("publish-open"));
    await screen.findByTestId("points-unread");
    host.publisher.openPoints = read;
    fireEvent.click(button("Look again"));
    await waitFor(() => expect(screen.queryByTestId("publish")).toBe(null));
  });
});

describe("the note of a publish", () => {
  const FILE = "local/sample.one/1.0.1.json";
  const STARTED =
    "This editor doesn't know how this publish ended. Look on GitHub whether its pull request was opened.";
  const own = noteOf({ branch: BRANCH, commit: "a".repeat(40), files: [FILE] });
  const other = noteOf({
    branch: "flow/lite-sample-pack-1.1.1",
    commit: "b".repeat(40),
    files: ["lite/sample-pack/1.1.1.json"],
  });
  /** Opens the dialog with these notes on the computer. */
  async function noted(...left: PublishNote[]) {
    const host = withDraft();
    host.publisher.left = left;
    await start(host);
    await open("sample.one");
    await waitFor(() =>
      expect(screen.getByTestId("publish-open")).toHaveProperty("disabled", false),
    );
    click("publish-open");
    await screen.findByTestId("publish");
    return host;
  }
  it("says that a publish goes on when the window was loaded again, and then what it left", async () => {
    const host = await checked();
    host.publisher.leaves = true;
    const job = host.publisher.job ?? "";
    // The page goes away while its publish is on the way to GitHub.
    cleanup();
    await host.publisher.confirm(job, 1, { kept: [] });
    await start(host);
    // Also while no flow is open.
    await waitFor(() => expect(label()).toBe("Publishing…"));
    click("publish-open");
    await until("going-on");
    expect(screen.getByTestId("going-on").textContent).toContain("still going on");
    fireEvent.click(button("See the pull requests on GitHub"));
    expect(host.publisher.calls.at(-1)).toBe("open branch null");
    expect(screen.queryByTestId("note")).toBe(null);
    fireEvent.click(button("Close"));
    await open("sample.one");
    click("publish-open");
    await until("going-on");
    expect(screen.queryByTestId("publish-check")).toBe(null);
    // GitHub's answer was lost.
    const points = vi.spyOn(host.publisher, "openPoints");
    await host.publisher.read(job);
    await until("noted");
    expect(screen.queryByTestId("going-on")).toBe(null);
    // This window didn't know that publish, but what must still be fixed may be another list now.
    expect(points).toHaveBeenCalled();
    expect(screen.getByTestId("note").textContent).toContain("doesn't know how this publish ended");
    expect(label()).toBe("Look on GitHub…");
  });

  const requests = (host: MemoryHost) =>
    host.publisher.calls.filter((c) => /^(progress|deploy|start|confirm)/.test(c));

  it("comes first, with a way to GitHub, and forgets itself here only", async () => {
    const host = withDraft();
    host.publisher.leaves = true;
    await checked(host);
    click("publish-yes");
    await until("noted");
    expect(label()).toBe("Look on GitHub…");
    const said = screen.getByTestId("note");
    expect(plain(said)).toContain(STARTED);
    expect(plain(said)).toContain(
      "If it has no pull request, its branch may still be there. Before you remove it on GitHub, look at what is in it and whose it is.",
    );
    // What was chosen, and nothing of what the branch has now.
    expect(within(said).getByText(/^Chosen for it/).textContent).toBe(
      `Chosen for it: local/sample.one@1.0.1. Reviewed commit ${own.name}.`,
    );
    expect(plain(said)).not.toContain(BRANCH);
    expect(plain(said)).toContain("removes only the note on this computer. GitHub is not changed.");
    expect(said.textContent).toContain("GitHub did not open the pull request");
    // The link, and forgetting it: nothing else can be done with it.
    const all = ["See its pull requests on GitHub", "Forget this note"];
    expect(names(said)).toEqual(all);
    expect(names(screen.getByTestId("publish"))).toEqual([...all, "Close"]);
    fireEvent.click(button("See its pull requests on GitHub"));
    expect(host.publisher.calls.at(-1)).toBe(`open branch ${BRANCH}`);
    const asked = requests(host);
    fireEvent.click(button("Forget this note"));
    await until("forgotten");
    const GONE = "The note is gone. Forgetting it did not change GitHub.";
    expect(screen.getByTestId("forgotten").textContent).toBe(GONE);
    expect(names(screen.getByTestId("publish"))).toEqual(["Go on"]);
    await act(() => new Promise((r) => setTimeout(r, 100)));
    expect(requests(host)).toEqual(asked);
    expect(host.publisher.calls).toContain(`forget unfinished ${own.name} ${own.mark}`);
    expect(label()).toBe("Publish…");
    // The person goes on, and only then GitHub is asked.
    fireEvent.click(button("Go on"));
    await until("draft");
    await waitFor(() => expect(requests(host).length).toBeGreaterThan(asked.length));
  });

  it("asks GitHub nothing from the look at it until the person goes on", async () => {
    const host = await noted(own);
    await until("noted");
    fireEvent.click(button("Forget this note"));
    await until("forgotten");
    await act(() => new Promise((r) => setTimeout(r, 100)));
    expect(requests(host)).toEqual([]);
  });

  it("names every version, holds each of them, and keeps them from going along", async () => {
    const versions = [...other.versions, ...own.versions];
    await noted({ ...other, versions });
    await until("noted");
    expect(plain(screen.getByTestId("note"))).toContain(
      "Chosen for it: lite/sample-pack@1.1.1, local/sample.one@1.0.1. Reviewed commit",
    );
    cleanup();
    // It is one of the other drafts now.
    const host = withDraft({
      [`${ROOT}/local/sample.two/1.0.0.json`]: flow("sample.two", "1.0.0"),
    });
    await dialog(host);
    const also = (await screen.findByTestId("publish-also-sample.two")) as HTMLInputElement;
    fireEvent.click(also);
    expect(also.checked).toBe(true);
    host.publisher.left = [
      { ...other, versions: [{ folder: "local", id: "sample.two", version: "1.0.0" }] },
    ];
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(also.disabled).toBe(true));
    expect(also.checked).toBe(false);
    expect(also.closest(".publish-other")?.textContent).toContain("was started before");
    await write();
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    click("publish-check");
    await until("confirm");
    expect(host.publisher.request?.flows.map((f) => f.id)).toEqual(["sample.one"]);
  });

  it("of this version comes before a new publish of it, also when it is found late", async () => {
    await noted(own);
    await until("noted");
    expect(screen.queryByTestId("publish-check")).toBe(null);
    cleanup();
    // Another editor wrote it while this one had the draft open.
    const host = withDraft();
    await dialog(host);
    await write();
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    host.publisher.left = [own];
    click("publish-check");
    await until("noted");
    expect(plain(screen.getByTestId("note"))).toContain(STARTED);
  });

  it("that held the version is told apart from a publish that opened nothing", async () => {
    const HELD = "This window sent nothing: a publish with this version was started before.";
    const opened = { ...own, pull: 7, contents: "other" as const };
    // At the start, and at the yes.
    for (const at of ["start", "yes"]) {
      const host = withDraft();
      await dialog(host);
      await write();
      await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
      if (at === "start") host.publisher.left = [opened];
      click("publish-check");
      if (at === "yes") {
        await until("confirm");
        host.publisher.left = [opened];
        host.publisher.after = [{ ...FAILED, step: "push", fate: "held", message: "why" }];
        click("publish-yes");
      }
      await until("noted");
      const said = plain(screen.getByTestId("publish"));
      expect(plain(screen.getByTestId("publish-failed"))).toBe(HELD);
      expect(said.indexOf(HELD)).toBeLessThan(said.indexOf("It was opened, but not with"));
      expect(said).not.toContain("No pull request was opened");
      cleanup();
    }
    // One that ended for another reason says only what this window did.
    const host = withDraft();
    host.publisher.before = [{ ...FAILED, step: "check" }];
    await dialog(host);
    await write();
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    const start = host.publisher.start.bind(host.publisher);
    host.publisher.start = async (...a) => {
      const id = await start(...a);
      host.publisher.left = [opened];
      return id;
    };
    click("publish-check");
    await until("noted");
    expect(plain(screen.getByTestId("publish-failed"))).toBe("This window opened no pull request.");
    // The host takes it back before the notes are read: there is only what it did.
    cleanup();
    const gone = withDraft();
    gone.publisher.before = [{ ...FAILED, step: "push", fate: "held", message: "why" }];
    await dialog(gone);
    await write();
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    click("publish-check");
    await until("failed");
    expect(plain(screen.getByTestId("publish-failed"))).toBe(`${HELD} `);
  });

  it("that nobody can say of whether another window is at it says why, and is only looked at", async () => {
    const path = "/made-up/unfinished/sending.lock";
    await noted({ ...own, busy: "unknown", path });
    await until("noted");
    const said = screen.getByTestId("note");
    expect(plain(said)).toBe(
      "Nobody can say whether another editor window is publishing this right now. See its pull requests on GitHubChosen for it: local/sample.one@1.0.1. Reviewed commit " +
        `${own.name}.The file by which editor windows know of each other can't be used. Until it can, nothing can be published, and this note can't be forgotten.Look again`,
    );
    expect(said.querySelector("details")?.textContent).toContain(path);
    expect(names(said)).toEqual(["See its pull requests on GitHub", "Look again"]);
    cleanup();
    // Next to another draft it is not said to be another window's either.
    const two = withDraft({ [`${ROOT}/local/sample.two/1.0.0.json`]: flow("sample.two", "1.0.0") });
    const versions = [{ folder: "local", id: "sample.two", version: "1.0.0" }];
    two.publisher.left = [{ ...other, versions, busy: "unknown", path }];
    await dialog(two);
    const also = await screen.findByTestId("publish-also-sample.two");
    await waitFor(() => expect(also).toHaveProperty("disabled", true));
    expect(also.closest(".publish-other")?.textContent).not.toContain("in use");
  });

  it("says how it ended also while nobody can say who publishes, and is not forgotten then", async () => {
    const path = "/made-up/unfinished/sending.lock";
    const none = { publish: null, branch: null, versions: [] };
    for (const [more, says] of [
      [{ never: "refused" }, "GitHub refused to open its pull request."],
      [{ never: "unasked" }, "ended before GitHub was asked to open its pull request."],
      [{ pull: 7, contents: "other" }, "It was opened, but not with what was reviewed."],
      [{ ...none, broken: "damaged" }, "The note of a publish is damaged"],
    ] as const) {
      const host = await noted({ ...own, ...more, busy: "unknown", path });
      const said = await screen.findByTestId("note");
      expect(plain(said)).toContain(says);
      expect(plain(said)).not.toContain("publishing this right now");
      expect(plain(said).includes("branch may still be there")).toBe(!("pull" in more));
      expect(plain(said)).toContain(
        "The file by which editor windows know of each other can't be used. Until it can, nothing can be published, and this note can't be forgotten.",
      );
      expect(said.querySelector("details")?.textContent).toContain(path);
      expect(names(said).slice(1)).toEqual(["Look again"]);
      // It is over, so there is something to look at.
      expect(label()).toBe("Look on GitHub…");
      // The lock is as it should be again.
      host.publisher.left = [{ ...own, ...more }];
      fireEvent.click(button("Look again"));
      await screen.findByRole("button", { name: "Forget this note" });
      expect(plain(screen.getByTestId("note"))).toContain(says);
      cleanup();
    }
  });

  it("of a publish that another window may be at is only looked at", async () => {
    const BUSY = "The notes are in use right now, so this publish may still be going on.";
    const host = await noted({ ...own, busy: "in-use" }, { ...other, busy: "in-use" });
    await until("noted");
    for (const said of screen.getAllByTestId("note")) {
      expect(plain(said)).toContain(`${BUSY} See its pull requests on GitHub`);
      expect(plain(said)).not.toMatch(/finish|removed|forg/i);
      expect(names(said)).toEqual(["See its pull requests on GitHub", "Look again"]);
    }
    // It ended, and its note stays: that is seen when the person comes back.
    host.publisher.left = [own, { ...other, busy: "in-use" }];
    act(() => void window.dispatchEvent(new Event("focus")));
    await screen.findByRole("button", { name: "Forget this note" });
    const [mine, others] = screen.getAllByTestId("note").map(plain);
    expect(mine).toContain(STARTED);
    expect(mine).toContain("its branch may still be there");
    expect(others).toContain(BUSY);
    // Or it is looked at with a click, and went well.
    host.publisher.left = [];
    fireEvent.click(button("Look again"));
    await until("forgotten");
    cleanup();
    // It is not said to have ended on the button either, or next to another draft.
    const two = withDraft({ [`${ROOT}/local/sample.two/1.0.0.json`]: flow("sample.two", "1.0.0") });
    const versions = [{ folder: "local", id: "sample.two", version: "1.0.0" }];
    two.publisher.left = [{ ...other, versions, busy: "in-use" }];
    await dialog(two);
    expect(label()).toBe("Publish…");
    const also = await screen.findByTestId("publish-also-sample.two");
    await waitFor(() => expect(also).toHaveProperty("disabled", true));
    const why = also.closest(".publish-other")?.textContent;
    expect(why).toContain("The notes are in use right now. Try again.");
    expect(why).not.toContain("forget");
  });

  describe("after a publish", () => {
    const third = { ...other, id: "c", name: "c".repeat(40), versions: [] };
    const old = { ...own, place: "merges" as const, id: "5", name: "5", pull: 5 };
    /** The parts of the window, from top to bottom. */
    const order = () => {
      const ids = "opened publish-failed exists cancelled note earlier forgotten".split(" ");
      const all = screen.getByTestId("publish").querySelectorAll<HTMLElement>("[data-testid]");
      return [...all].map((e) => e.dataset.testid ?? "").filter((id) => ids.includes(id));
    };
    const sent = async () => {
      await write();
      await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
      click("publish-check");
      await until("confirm");
      click("publish-yes");
    };
    const pull = { number: 7, url: "u" };
    it.each<[string, PublishState, string]>([
      ["opened", { state: "opened", pull, contents: "reviewed" }, "opened"],
      ["opened", { state: "opened", pull, contents: "other" }, "opened"],
      ["exists", { state: "exists", branch: BRANCH, pull }, "exists"],
      ["failed", { ...FAILED, step: "push" }, "publish-failed"],
      ["cancelled", { state: "cancelled" }, "cancelled"],
    ])(
      "that %s, notes come after what it came to, and an earlier click is not told",
      async (is, end, first) => {
        const host = await noted(third, other, old);
        await until("draft");
        // Before there is a publish, the notes come first.
        expect(order()).toEqual(["note", "note", "earlier"]);
        fireEvent.click(screen.getAllByRole("button", { name: "Forget this note" })[0]!);
        await screen.findByTestId("forgotten");
        host.publisher.after = [end];
        await sent();
        await until(is);
        await waitFor(() => expect(order()).toEqual([first, "note", "earlier"]));
      },
    );

    it("hides only its own note once it was opened, not one that shares a version", async () => {
      const host = await checked();
      const versions = [...other.versions, ...own.versions];
      host.publisher.left = [{ ...other, versions }];
      host.publisher.after = [{ state: "opened", pull, contents: "other" }];
      click("publish-yes");
      await until("opened");
      await waitFor(() => expect(order()).toEqual(["opened", "note"]));
      expect(host.publisher.left).toHaveLength(2);
      expect(plain(screen.getByTestId("note"))).toContain(`Reviewed commit ${other.name}`);
    });

    it("whose own note is gone keeps the way to its branch beside another one's note", async () => {
      const theirs = { ...other, versions: [...own.versions] };
      for (const fate of ["unknown", "no-pull"] as const) {
        const host = await checked();
        const mine = { ...own, publish: host.publisher.job };
        host.publisher.left = [mine];
        const branch = "flow/local-sample.one-1.0.1";
        host.publisher.after = [{ ...FAILED, step: "open", message: "x", fate, branch }];
        click("publish-yes");
        await until("noted");
        expect(order()).toEqual(["publish-failed", "note"]);
        // Its note goes, and another window starts one with a version of it.
        host.publisher.left = [theirs];
        act(() => void window.dispatchEvent(new Event("focus")));
        await until("failed");
        expect(order()).toEqual(["publish-failed", "note"]);
        const result = screen.getByTestId("publish-failed");
        const lead = "See its pull requests on GitHub";
        fireEvent.click(within(result).getByRole("button", { name: lead }));
        expect(host.publisher.calls.at(-1)).toBe(`open branch ${branch}`);
        fireEvent.click(within(screen.getByTestId("note")).getByRole("button", { name: lead }));
        expect(host.publisher.calls.at(-1)).toBe(`open branch ${theirs.branch}`);
        // What is said of the one is not said of the other.
        expect(screen.getByTestId("note").textContent).not.toContain("Open the pull request: x");
        // Nor does it go with the other one's note.
        const asked = requests(host);
        fireEvent.click(button("Forget this note"));
        await waitFor(() => expect(screen.queryByTestId("note")).toBe(null));
        await act(() => new Promise((r) => setTimeout(r, 100)));
        expect(
          within(screen.getByTestId("publish")).getByRole("button", { name: lead }),
        ).toBeTruthy();
        expect(requests(host)).toEqual(asked);
        cleanup();
      }
    });

    it.each<[string, PublishState]>([
      ["cancelled", { state: "cancelled" }],
      ["exists", { state: "exists", branch: BRANCH, pull: null }],
      ["exists", { state: "exists", branch: BRANCH, pull }],
      ["failed", { ...FAILED, step: "push", fate: "busy" }],
    ])("that %s, forgetting a note of its version asks GitHub nothing", async (is, end) => {
      const host = await checked();
      // Another window's, with the same version.
      host.publisher.left = [own];
      host.publisher.after = [end];
      click("publish-yes");
      await until(is);
      await screen.findByTestId("note");
      const asked = requests(host);
      fireEvent.click(button("Forget this note"));
      await screen.findByTestId("forgotten");
      await act(() => new Promise((r) => setTimeout(r, 100)));
      expect(requests(host)).toEqual(asked);
      // What it came to stays until the person goes on.
      expect(state()).toBe(is);
      fireEvent.click(button(is === "failed" ? "Try again" : "Back"));
      await until("draft");
      await waitFor(() => expect(requests(host).length).toBeGreaterThan(asked.length));
    });

    it("its own note comes before the others, which stay", async () => {
      const host = await noted(other, old);
      host.publisher.leaves = true;
      await sent();
      await until("noted");
      expect(order()).toEqual(["publish-failed", "note", "note", "earlier"]);
      const [mine, before] = screen.getAllByTestId("note").map(plain);
      expect(mine).toContain("local/sample.one@1.0.1");
      expect(before).toContain("lite/sample-pack@1.1.1");
    });
  });

  it("is gone only when none with its name is there any more, whatever can be read of it", async () => {
    const host = await noted(own);
    await until("noted");
    const none = { ...own, publish: null, branch: null, versions: [] };
    const now = async (left: PublishNote[], says: string, is = "noted") => {
      host.publisher.left = left;
      act(() => void window.dispatchEvent(new Event("focus")));
      await waitFor(() => expect(plain(screen.getByTestId("publish"))).toContain(says));
      expect(state()).toBe(is);
      if (is === "noted") {
        expect(screen.queryByTestId("forgotten")).toBe(null);
        expect(screen.getAllByTestId("note")).toHaveLength(1);
      }
    };
    await now([{ ...none, broken: "damaged" }], "is damaged");
    await now([{ ...none, broken: "unread", mark: null }], "can't be read right now");
    await now([own], STARTED);
    // Another editor holds it for a moment, in a file of another name, and gives it back.
    await now([{ ...none, id: "held", broken: "unread", mark: null }], "can't be read right now");
    await now([own], STARTED);
    // Nothing of the folder can be read.
    const folder = { ...none, id: "", name: "", mark: null };
    await now([{ ...folder, broken: "unread" }], "can't be read right now");
    await now([{ ...folder, broken: "no-note", path: "/x" }], "is where a folder of notes belongs");
    await now([own], STARTED);
    // Another one that cannot be read says nothing of this one.
    const unread = { ...other, versions: [], broken: "unread" as const, mark: null };
    await now([unread], "The note is gone. Another editor window", "forgotten");
    expect(requests(host)).toEqual([]);
    fireEvent.click(button("Go on"));
    await now([own], STARTED);
    // What has a name of nothing but the end is another one, and not the whole folder.
    const odd = { ...folder, id: "2e6a736f6e", broken: "no-note" as const, path: "/x/.json" };
    await now([odd], "The note is gone. Another editor window", "forgotten");
    fireEvent.click(button("Go on"));
    await now([own], STARTED);
    // Nor is another publish that has the same commit, once it does not hold this version.
    const same = { ...own, publish: "a-third", versions: other.versions };
    await now([same], "The note is gone. Another editor window", "forgotten");
  });

  it("in the way of a draft leaves what was typed there, until that is sent or closed", async () => {
    const two = `${ROOT}/local/sample.two/1.0.0.json`;
    const host = withDraft({ [two]: flow("sample.two", "1.0.0") });
    await dialog(host);
    const line = () => screen.getByTestId("publish-summary") as HTMLInputElement;
    const box = (id: string) => screen.getByTestId(`publish-note-${id}`) as HTMLTextAreaElement;
    const also = () => screen.getByTestId("publish-also-sample.two") as HTMLInputElement;
    await write();
    fireEvent.change(line(), { target: { value: "my own line" } });
    fireEvent.click(also());
    await write("It is new.", "sample.two");
    fireEvent.change(await screen.findByTestId("publish-agent"), { target: { value: "codex" } });
    const there = () => {
      expect(box("sample.one").value).toBe(note);
      expect(line().value).toBe("my own line");
      expect(also().checked).toBe(true);
      expect(box("sample.two").value).toBe("It is new.");
      expect(screen.getByTestId("publish-agent")).toHaveProperty("value", "codex");
    };
    there();
    // Another editor's note comes, seen on the way back to the window, and goes again.
    host.publisher.left = [own];
    act(() => void window.dispatchEvent(new Event("focus")));
    await until("noted");
    expect(screen.queryByTestId("publish-summary")).toBe(null);
    // A restart would lose it.
    expect(typing()).toContain("The publish's notes");
    host.publisher.left = [];
    act(() => void window.dispatchEvent(new Event("focus")));
    await until("forgotten");
    fireEvent.click(button("Go on"));
    await until("draft");
    await screen.findByTestId("publish-also-sample.two");
    there();
    // Or it is found when the check is asked for.
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    host.publisher.left = [own];
    click("publish-check");
    await until("noted");
    fireEvent.click(button("Forget this note"));
    await until("forgotten");
    fireEvent.click(button("Go on"));
    await until("draft");
    await screen.findByTestId("publish-also-sample.two");
    there();
    // It is sent.
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    click("publish-check");
    await until("confirm");
    expect(host.publisher.request).toMatchObject({ summary: "my own line", agent: "codex" });
    click("publish-yes");
    await until("opened");
    expect(typing()).toEqual([]);
    // Closing the window drops it, as before.
    fireEvent.click(button("Close"));
    click("publish-open");
    await write("Something else.");
    fireEvent.click(button("Cancel"));
    expect(typing()).toEqual([]);
    click("publish-open");
    expect(await screen.findByTestId("publish-note-sample.one")).toHaveProperty("value", "");
  });

  it("of another version blocks nothing, and a damaged one everything until it is forgotten", async () => {
    const damaged = {
      ...own,
      id: "x",
      name: "x",
      branch: null,
      versions: [],
      broken: "damaged" as const,
    };
    await noted(other, damaged);
    await until("draft");
    const said = screen.getAllByTestId("note").map(plain);
    expect(said[0]).toContain("lite/sample-pack@1.1.1");
    expect(said[1]).toContain("is damaged");
    expect(said[1]).toContain("Nothing can be published until it is forgotten.");
    await write();
    await waitFor(() =>
      expect(screen.getByTestId("publish-summary")).toHaveProperty("value", note.slice(0, -1)),
    );
    expect(button("Check and review it").disabled).toBe(true);
    fireEvent.click(screen.getAllByRole("button", { name: "Forget this note" })[1]!);
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    click("publish-check");
    await until("confirm");
  });

  it("that is damaged is told apart from another one by its file, under Details", async () => {
    const damaged = (letter: string) => ({
      ...own,
      id: letter,
      name: letter.repeat(40),
      branch: null,
      versions: [],
      broken: "damaged" as const,
    });
    await noted(damaged("c"), damaged("d"));
    const said = await screen.findAllByTestId("note");
    expect(said.map((s) => within(s).getByTestId("publish-details").textContent)).toEqual(
      ["c", "d"].map(
        (letter) =>
          `DetailsIts file is ${letter.repeat(40)}.json. The name alone doesn't prove which commit was reviewed.`,
      ),
    );
    // Before that it is not said to be of a commit.
    expect(said.map(plain).join()).not.toMatch(/c{40}|d{40}|commit/);
  });

  it("that can never be read is shown where it is, and only the person moves it", async () => {
    const none = { branch: null, versions: [], mark: null, broken: "no-note" as const };
    const holds = async (more: Partial<PublishNote>, path: string, says: string) => {
      const host = await noted({ ...other, ...none, ...more, path });
      const said = await screen.findByTestId("note");
      expect(plain(said)).toContain(says);
      expect(plain(said)).toContain(
        `It is ${path}. Nothing can be published while it is there, and the editor doesn't move or change it. Move it to another folder yourself, and then look again.`,
      );
      expect(plain(said).includes("starts with a dot")).toBe(path.includes("/."));
      expect(screen.queryByTestId("earlier")).toBe(null);
      // Nothing here touches it: something else may have its name by then.
      expect(names(said)).toEqual(["See the pull requests on GitHub", "Look again"]);
      await write();
      await waitFor(() =>
        expect(screen.getByTestId("publish-summary")).toHaveProperty("value", note.slice(0, -1)),
      );
      expect(button("Check and review it").disabled).toBe(true);
      return host;
    };
    // A note was written in its place meanwhile: that is what is shown then.
    const unknown = "Nobody knows which publish it was of: look on GitHub first.";
    let host = await holds({ id: "622e6a736f6e" }, "/made/up/unfinished/b.json", unknown);
    host.publisher.left = [other];
    fireEvent.click(button("Look again"));
    await screen.findByRole("button", { name: "Forget this note" });
    expect(host.publisher.left).toEqual([other]);
    cleanup();
    host = await holds({ id: "2e622e68656c64" }, "/made/up/unfinished/.b.held", unknown);
    host.publisher.left = [];
    // Also while another editor has the notes in use: it is no note that may be written over.
    host.publisher.sure = false;
    fireEvent.click(button("Look again"));
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    expect(screen.queryByTestId("note")).toBe(null);
    cleanup();
    for (const place of ["unfinished", "publishes", "merges"] as const) {
      const whole = { place, id: "", name: "", publish: null };
      const says = "is where a folder of notes belongs, and is no folder, or only a link to one.";
      host = await holds(whole, `/made/up/${place}`, says);
      host.publisher.left = [];
      fireEvent.click(button("Look again"));
      await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
      cleanup();
    }
  });

  it("that cannot be read now is not called damaged, is not forgotten, and holds every publish", async () => {
    const path = "/made/up/unfinished/b.json";
    const unread = { ...other, broken: "unread", mark: null, branch: null, path } as const;
    const host = await noted({ ...unread, versions: [] });
    const said = await screen.findByTestId("note");
    expect(plain(said)).toContain("A note can't be read right now. Try again.");
    expect(plain(said)).not.toContain(path);
    expect(said.textContent).toContain(path);
    await write();
    await waitFor(() =>
      expect(screen.getByTestId("publish-summary")).toHaveProperty("value", note.slice(0, -1)),
    );
    expect(button("Check and review it").disabled).toBe(true);
    expect(plain(said)).not.toContain("damaged");
    expect(within(said).queryByRole("button", { name: /Forget/ })).toBe(null);
    host.publisher.left = [other];
    fireEvent.click(within(said).getByRole("button", { name: "Try again" }));
    await within(said).findByRole("button", { name: "Forget this note" });
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
  });

  it("that is missing while the notes are in use is not said to be gone before it is known", async () => {
    const host = await noted(own);
    await until("noted");
    // It has another name for a moment, and only one that shares the lock can tell.
    host.publisher.left = [];
    host.publisher.sure = false;
    const looks = vi.spyOn(host.publisher, "unfinished");
    act(() => void window.dispatchEvent(new Event("focus")));
    // It is looked for again by itself.
    await waitFor(() => expect(looks.mock.calls.length).toBeGreaterThan(2));
    expect(state()).toBe("noted");
    expect(screen.queryByTestId("forgotten")).toBe(null);
    host.publisher.sure = true;
    await until("forgotten");
    // Then nothing is asked any more.
    looks.mockClear();
    await new Promise((f) => setTimeout(f, 20));
    expect(looks).not.toHaveBeenCalled();
  });

  it("that is gone without a click here is not said to be forgotten", async () => {
    const GONE =
      "The note is gone. Another editor window may have published this version, or forgotten the note. Look on GitHub. See its pull requests on GitHub";
    const said = async (host: MemoryHost) => {
      await until("forgotten");
      const dialog = plain(screen.getByTestId("publish"));
      expect(plain(screen.getByTestId("forgotten"))).toBe(GONE);
      expect(dialog).not.toContain("did not change GitHub");
      expect(dialog).not.toMatch(/remove/);
      fireEvent.click(button("See its pull requests on GitHub"));
      expect(host.publisher.calls.at(-1)).toBe(`open branch ${BRANCH}`);
      expect(requests(host)).toEqual([]);
      cleanup();
    };
    // It is seen when the person comes back.
    let host = await noted(own);
    await until("noted");
    host.publisher.left = [];
    act(() => void window.dispatchEvent(new Event("focus")));
    await said(host);
    // It went just before the click.
    host = await noted(own);
    await until("noted");
    host.publisher.left = [];
    fireEvent.click(button("Forget this note"));
    await said(host);
    // Another note was forgotten here, and this one went by itself: also one with its very name.
    for (const old of [
      { place: "merges" as const, id: "5", name: "5", pull: 5 },
      { place: "publishes" as const, name: own.name },
    ]) {
      host = await noted(own, { ...own, ...old });
      await until("noted");
      fireEvent.click(button("Forget"));
      await screen.findByTestId("forgotten");
      host.publisher.left = [];
      act(() => void window.dispatchEvent(new Event("focus")));
      await said(host);
    }
  });

  it("that is forgotten late takes nothing of a later publish away", async () => {
    const host = withDraft();
    host.publisher.leaves = true;
    await checked(host);
    click("publish-yes");
    await until("noted");
    const forget = host.publisher.forget.bind(host.publisher);
    let answer = () => {};
    host.publisher.forget = async (...which) => {
      await forget(...which);
      await new Promise<void>((f) => {
        answer = f;
      });
    };
    fireEvent.click(button("Forget this note"));
    fireEvent.click(button("Close"));
    // The list has it no more, and the same draft is published again meanwhile.
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(label()).toBe("Publish…"));
    host.publisher.leaves = false;
    click("publish-open");
    await write();
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    click("publish-check");
    await until("confirm");
    click("publish-yes");
    await until("opened");
    await act(async () => answer());
    expect(state()).toBe("opened");
    expect(button("See pull request #7")).toBeTruthy();
  });

  it("that was forgotten here stays so when another one is forgotten after it", async () => {
    const host = await noted(own, { ...own, place: "merges", id: "5", name: "5", pull: 5 });
    await until("noted");
    fireEvent.click(button("Forget this note"));
    await until("forgotten");
    fireEvent.click(button("Forget"));
    await waitFor(() => expect(screen.queryByTestId("earlier")).toBe(null));
    expect(plain(screen.getByTestId("forgotten"))).toBe(
      "The note is gone. Forgetting it did not change GitHub.",
    );
    expect(requests(host)).toEqual([]);
  });

  it("says at once why it was not forgotten", async () => {
    const host = await noted(own);
    host.publisher.keeps = "this has changed since it was shown: look again";
    await until("noted");
    fireEvent.click(button("Forget this note"));
    expect(plain(await screen.findByTestId("not-forgotten"))).toBe(
      "It was not forgotten. This has changed since it was shown: look again.",
    );
    expect(screen.queryByTestId("forgotten")).toBe(null);
    expect(state()).toBe("noted");
  });

  it("of an earlier version is one line with a way to GitHub, and blocks nothing", async () => {
    const host = await noted(
      { ...own, place: "merges", id: "5", name: "5", pull: 5 },
      { ...own, place: "publishes", id: "p", name: "p" },
      { ...own, place: "publishes", id: "q", name: "q", branch: null },
    );
    await until("draft");
    expect(label()).toBe("Publish…");
    // Whether one is open cannot always be seen, so the person is asked to see to it.
    expect(plain(screen.getByTestId("earlier"))).toContain(
      "Close earlier versions of the editor before you publish: one that is open may still be publishing, and that can't always be seen from here.",
    );
    const lines = screen.getAllByTestId("earlier-note");
    const started = `${BRANCH} Started with an earlier version.`;
    const says = [started, started, "Note of an earlier version."];
    for (const [i, line] of lines.entries()) {
      expect(plain(line)).toBe(`${says[i]} Look on GitHub Forget`);
      expect(names(line)).toEqual(["Look on GitHub", "Forget"]);
      fireEvent.click(within(line).getByRole("button", { name: "Look on GitHub" }));
    }
    expect(host.publisher.calls.slice(-3)).toEqual([
      "open pull 5",
      `open branch ${BRANCH}`,
      "open branch null",
    ]);
    const asked = requests(host);
    fireEvent.click(within(lines[0]!).getByRole("button", { name: "Forget" }));
    await waitFor(() => expect(screen.getAllByTestId("earlier-note")).toHaveLength(2));
    expect(screen.getByTestId("forgotten").textContent).toContain("The note is gone.");
    expect(requests(host)).toEqual(asked);
    expect(host.publisher.calls).toContain("forget merges 5 a-made-up-mark");
  });

  it("of an earlier version without a branch is told apart by its file, which Forget removes", async () => {
    const nameless = { ...own, branch: null, versions: [] };
    const host = await noted(
      { ...nameless, place: "publishes", id: "c", name: "c".repeat(40) },
      { ...nameless, place: "publishes", id: "d", name: "d".repeat(40) },
      { ...nameless, place: "merges", id: "5", name: "5", pull: 5 },
      { ...own, place: "publishes", id: "e", name: "e".repeat(40) },
    );
    const lines = await screen.findAllByTestId("earlier-note");
    const files = lines.map((l) => within(l).queryByTestId("publish-details")?.textContent ?? null);
    expect(files).toEqual([
      `DetailsIts file is publishes/${"c".repeat(40)}.json.`,
      `DetailsIts file is publishes/${"d".repeat(40)}.json.`,
      "DetailsIts file is merges/5.json. Pull request #5.",
      // Its branch may be named like another one.
      `DetailsIts file is publishes/${"e".repeat(40)}.json.`,
    ]);
    fireEvent.click(within(lines[1]!).getByRole("button", { name: "Forget" }));
    await waitFor(() => expect(screen.getAllByTestId("earlier-note")).toHaveLength(3));
    expect(host.publisher.calls).toContain(`forget publishes ${"d".repeat(40)} a-made-up-mark`);
    expect(screen.getByTestId("earlier").textContent).not.toContain("d".repeat(40));
  });

  it("is looked for again when the person comes back, and when the dialog opens", async () => {
    const host = await noted(own);
    await until("noted");
    fireEvent.click(button("Close"));
    expect(label()).toBe("Look on GitHub…");
    // Another editor window forgot it.
    host.publisher.left = [];
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(label()).toBe("Publish…"));
    host.publisher.left = [own];
    click("publish-open");
    await screen.findByTestId("note");
  });
});

describe("what came of the pull request", () => {
  /** Sends it, and ends as told. */
  async function ends(end: PublishState) {
    const host = withDraft();
    host.publisher.after = [end];
    await checked(host);
    click("publish-yes");
    await until(end.state);
    return host;
  }
  const pull = { number: 7, url: "u" };
  const opened = { state: "opened", pull, contents: "reviewed" } as const;
  const alerts = () => screen.queryAllByRole("alert").map((a) => plain(a));

  it("says that it was opened, with what was reviewed", async () => {
    await ends(opened);
    const said = screen.getByTestId("opened");
    expect(said.textContent).toContain("was opened, with what was reviewed");
    expect(alerts()).toEqual([]);
  });

  it("warns first when it has other contents, or when nobody knows, at once and later", async () => {
    const other = "opened, but not with what was reviewed.";
    const unknown = "opened, and GitHub didn't say whether with what was reviewed.";
    const account = "GitHub didn't name the account you said yes to.";
    for (const [contents, stranger, says] of [
      ["other", false, other],
      ["unknown", false, unknown],
      ["reviewed", true, `opened with what was reviewed, but ${account}`],
      // Both are said, each on its own.
      ["other", true, `${other} ${account}`],
      ["unknown", true, `${unknown} ${account}`],
    ] as const) {
      const host = await ends({ ...opened, contents, stranger });
      const warned = async (id: string) => {
        const said = plain(await screen.findByTestId(id));
        expect(alerts()).toEqual([said]);
        expect(said).toContain(`${says} Look at it before anybody merges it.`);
        if (!stranger) expect(said).not.toContain("account");
        expect(plain(screen.getByTestId("publish"))).not.toContain("opened, with what");
        fireEvent.click(button("See pull request #7"));
        expect(host.publisher.calls.at(-1)).toBe("open pull 7");
      };
      await warned("opened");
      expect(label()).toBe("Look on GitHub…");
      // The app starts again, and has only the note.
      cleanup();
      await start(host);
      await waitFor(() => expect(label()).toBe("Look on GitHub…"));
      click("publish-open");
      await warned("note");
      cleanup();
    }
  });

  it("keeps what was found when it was not opened with what was reviewed", async () => {
    for (const [is, stranger] of [
      ["other", false],
      ["unknown", false],
      ["reviewed", true],
      ["reviewed", false],
    ] as const) {
      const host = withDraft();
      const at = { file: "local/sample.one/1.0.1.json", pointer: "/title", earlier: false };
      const found = {
        ...at,
        severity: "note" as const,
        message: "It is short.",
        change: "Say more.",
      };
      host.publisher.found = { ...cleanReview(), findings: [found] };
      host.publisher.after = [{ ...opened, contents: is, stranger }];
      await checked(host);
      click("publish-yes");
      await until("opened");
      fireEvent.click(button("Close"));
      if (is === "reviewed" && !stranger) expect(screen.queryByText(/It is short/)).toBe(null);
      else expect((await screen.findAllByText(/It is short/)).length).toBeGreaterThan(0);
      cleanup();
    }
  });

  it("says that there is one already, and nothing of a review", async () => {
    const host = await ends({ state: "exists", branch: BRANCH, pull });
    const said = screen.getByTestId("exists").textContent;
    expect(said).toContain("There is one already.");
    expect(said).toContain("nothing was sent");
    expect(said).not.toMatch(/review/i);
    expect(screen.queryByTestId("opened")).toBe(null);
    fireEvent.click(button("See pull request #7"));
    expect(host.publisher.calls).toContain("open pull 7");
    fireEvent.click(button("Back"));
    await until("draft");
  });

  it("says that the branch is there already, with its pull requests one click away", async () => {
    const host = await ends({ state: "exists", branch: BRANCH, pull: null });
    const said = screen.getByTestId("exists").textContent;
    expect(said).toContain("Its branch is on GitHub already, so nothing was sent.");
    // Nobody here knows whose it is.
    expect(said).toContain("or somebody may be publishing it right now");
    expect(said).toContain(
      "Before you remove it on GitHub, look at what is in it and whose it is.",
    );
    fireEvent.click(button("See its pull requests on GitHub"));
    expect(host.publisher.calls.at(-1)).toBe(`open branch ${BRANCH}`);
  });

  it("goes on with the same publish when how far it is cannot be read", async () => {
    const host = withDraft();
    await checked(host);
    const read = host.publisher.read.bind(host.publisher);
    host.publisher.read = () => Promise.reject(new Error("no answer"));
    click("publish-yes");
    const said = await screen.findByTestId("unread");
    expect(plain(said)).toContain("looks again by itself");
    expect(said.textContent).toContain("No answer.");
    expect(state()).toBe("working");
    expect(screen.getByTestId("publish").textContent).not.toContain("No pull request was opened");
    host.publisher.read = read;
    await until("opened");
    expect(screen.queryByTestId("unread")).toBe(null);
  });

  it("says when its note could not be removed or written", async () => {
    for (const [contents, says] of [
      ["reviewed", "could not be removed from this computer"],
      ["other", "could not be noted on this computer"],
    ] as const) {
      await ends({
        ...opened,
        contents,
        unnoted: { why: "the disk is full", unsure: false, unread: false },
      });
      const said = screen.getByTestId("unnoted");
      expect(plain(said)).toContain(says);
      expect(plain(said)).not.toContain("disk");
      expect(said.textContent).toContain("The disk is full.");
      cleanup();
    }
  });

  it("leads to GitHub when nobody knows how it ended, or its branch may be there, also without a note", async () => {
    const unnoted = { why: "the disk is full", unsure: false, unread: false };
    for (const fate of ["unknown", "no-pull"] as const) {
      const host = await ends({
        ...FAILED,
        step: "open",
        message: "x",
        fate,
        unnoted,
        branch: BRANCH,
      });
      expect(state()).toBe("failed");
      expect(screen.queryByTestId("note")).toBe(null);
      fireEvent.click(button("See its pull requests on GitHub"));
      expect(host.publisher.calls.at(-1)).toBe(`open branch ${BRANCH}`);
      cleanup();
    }
    // Nothing was sent.
    await ends({ ...FAILED, step: "check", message: "x" });
    expect(screen.queryByRole("button", { name: /on GitHub/ })).toBe(null);
    cleanup();
    // One that the host doesn't know any more is known by the question before it.
    const host = await checked();
    host.publisher.after = [{ state: "working", step: "open", said: null }];
    click("publish-yes");
    await waitFor(() => expect(screen.getByText(/Open the pull request/)).toBeTruthy());
    host.publisher.read = () => Promise.reject(new HostError("missing", "that publish is over"));
    await until("failed");
    fireEvent.click(button("See its pull requests on GitHub"));
    expect(host.publisher.calls.at(-1)).toBe("open branch flow/local-sample.one-1.0.1");
  });

  it("tells a note that could not be read from one that is gone or was changed", async () => {
    const unnoted = { why: "no permission", unsure: false, unread: true };
    await ends({ ...FAILED, step: "open", message: "x", fate: "unknown", unnoted });
    const said = plain(screen.getByTestId("unnoted"));
    expect(said).toContain(
      "Its note on this computer could not be read, so nobody can say whether it is as it should be. Look on GitHub before you publish it again.",
    );
    expect(said).not.toMatch(/missing|changed/);
  });

  it("does not call a note unwritten that is there and may only not last", async () => {
    const unnoted = { why: "the folder could not be synced", unsure: true, unread: false };
    const says = () => {
      const said = screen.getByTestId("unnoted");
      expect(plain(said)).not.toContain("could not be noted");
      expect(said.textContent).toContain("The folder could not be synced.");
      return plain(said);
    };
    await ends({ ...opened, contents: "other", unnoted });
    expect(says()).toContain(
      "What was opened was noted, but the app couldn't confirm that the note was saved on this computer.",
    );
    cleanup();
    await ends({ ...FAILED, step: "open", message: "x", unnoted, fate: "no-pull" });
    expect(says()).toContain(
      "That was noted, but the app couldn't confirm that the note was saved on this computer, so later it may not say it.",
    );
  });

  it("does not call a note unwritten when only its older copy could not be removed", async () => {
    const why = "the file is in use";
    const unnoted = { why, unsure: false, unread: false, copied: true };
    const says = (noted: string) => {
      const said = screen.getByTestId("unnoted");
      expect(plain(said)).toBe(
        `${noted} An older copy of the note could not be removed, and nothing can be published while it is there. Below you see where it is. Move it to another folder yourself, and then look again.`,
      );
      expect(said.textContent).toContain("The file is in use.");
    };
    await ends({ ...opened, contents: "other", unnoted });
    says("What was opened was noted.");
    cleanup();
    await ends({ ...FAILED, step: "open", message: "x", unnoted, fate: "no-pull" });
    says("That was noted.");
    cleanup();
    await ends({ ...FAILED, step: "open", message: "x", unnoted, fate: "unknown" });
    says("This publish was noted.");
  });

  it("says what it knows when that could not be noted, of its own note only", async () => {
    const files = ["local/sample.one/1.0.1.json"];
    const own = noteOf({ branch: BRANCH, commit: "a".repeat(40), files });
    const theirs = noteOf({ branch: BRANCH, commit: "b".repeat(40), files });
    const why = {
      message: "x",
      unnoted: { why: "the disk is full", unsure: false, unread: false },
    };
    /** The note of the publish that the window just made. */
    const ofIt = (host: MemoryHost) => ({ ...own, publish: host.publisher.job });
    for (const fate of ["no-pull", "not-opened"] as const) {
      const host = withDraft();
      host.publisher.after = [{ ...FAILED, step: "open", ...why, fate }];
      await checked(host);
      // It would be taken for one that nobody knows of.
      host.publisher.left = [theirs, ofIt(host)];
      click("publish-yes");
      await until("noted");
      const said = screen.getByTestId("unnoted");
      expect(plain(said)).toContain("could not be noted on this computer");
      expect(said.textContent).toContain("The disk is full.");
      const [mine, other] = screen.getAllByTestId("note").map(plain);
      expect(mine).toContain("started, and no pull request was opened for it.");
      expect(mine).not.toMatch(/whether|going on/);
      expect(names(screen.getAllByTestId("note")[0]!)).toContain("Forget this note");
      expect(other).toContain("Look on GitHub whether its pull request was opened.");
      cleanup();
    }
    const none = "no pull request was opened for it.";
    const CHANGED =
      "When this publish stopped, the branch pointed to a different commit. Check what it contains now and whose it is before removing it.";
    // Of another one that holds the same version, it knows nothing: also when both made the very
    // same commit, and have the same name for their note.
    for (const left of [theirs, own]) {
      const host = withDraft();
      host.publisher.after = [{ ...FAILED, step: "push", message: "x", fate: "not-opened" }];
      await checked(host);
      host.publisher.left = [left];
      click("publish-yes");
      await until("noted");
      expect(plain(screen.getByTestId("note"))).toContain("Look on GitHub whether");
      expect(plain(screen.getByTestId("note"))).not.toContain(none);
      cleanup();
    }
    // What its own note says, or that somebody may be at it, counts more than what is known here.
    for (const [more, says] of [
      [{ pull: 7, contents: "other" }, "See pull request #7"],
      [{ never: "refused" }, "GitHub refused to open its pull request."],
      [{ never: "unasked", changed: true }, CHANGED],
      [{ busy: "in-use" }, "may still be going on."],
      [{ busy: "unknown", path: "/x" }, "Nobody can say whether another editor window"],
    ] as const) {
      const host = withDraft();
      host.publisher.after = [{ ...FAILED, step: "open", ...why, fate: "no-pull" }];
      await checked(host);
      host.publisher.left = [{ ...ofIt(host), ...more }];
      click("publish-yes");
      await until("noted");
      expect(plain(screen.getByTestId("note"))).toContain(says);
      expect(plain(screen.getByTestId("note"))).not.toContain(none);
      cleanup();
    }
    // That the branch pointed to a different commit is said too when only this window knows it.
    const known = withDraft();
    known.publisher.after = [{ ...FAILED, step: "open", ...why, fate: "no-pull", changed: true }];
    await checked(known);
    known.publisher.left = [ofIt(known)];
    click("publish-yes");
    await until("noted");
    expect(plain(screen.getByTestId("note"))).toContain(CHANGED);
    expect(plain(screen.getByTestId("note"))).not.toContain("Before you remove it");
    cleanup();
    // When nobody knows whether it was opened, a note that is gone is told of too.
    await ends({ ...FAILED, step: "open", ...why, fate: "unknown" });
    expect(plain(screen.getByTestId("unnoted"))).toContain(
      "Its note on this computer is missing or was changed, so later nothing here may say that this publish was started. Look on GitHub before you publish it again.",
    );
    cleanup();
    // Also when no note can be shown.
    await ends({ ...FAILED, step: "open", ...why, fate: "no-pull" });
    expect(screen.getByTestId("unnoted").textContent).toContain("The disk is full.");
  });

  it("keeps not opened, not known and busy apart, before Details", async () => {
    const all = {
      "not-opened": "No pull request was opened.",
      "no-pull": "No pull request was opened. The branch may be on GitHub.",
      unknown: "It is not known whether its pull request was opened.",
      busy: "The notes on this computer are in use right now, so nothing was sent.",
    } as const;
    for (const [fate, says] of Object.entries(all)) {
      const message = "a made-up reason";
      await ends({ ...FAILED, step: "open", message, fate: fate as keyof typeof all });
      const [said] = alerts();
      expect(said).toContain(says);
      for (const other of Object.values(all))
        if (!says.startsWith(other)) expect(said).not.toContain(other);
      const none = fate === "not-opened";
      if (none) expect(said).not.toContain("may be on GitHub");
      expect(label()).toBe(none || fate === "busy" ? "Not published…" : "Look on GitHub…");
      cleanup();
    }
  });

  it("says how it ended before its note, which says the same", async () => {
    const none = "No pull request was opened. The branch may be on GitHub.";
    const start = "This publish was started";
    for (const [fate, never, says, noted] of [
      ["no-pull", "refused", none, `${start}, and GitHub refused to open its pull request.`],
      [
        "no-pull",
        "unasked",
        none,
        `${start}, and ended before GitHub was asked to open its pull request.`,
      ],
      [
        "unknown",
        null,
        "It is not known whether its pull request was opened.",
        "This editor doesn't know how this publish ended. Look on GitHub whether its pull request was opened.",
      ],
    ] as const) {
      const host = withDraft();
      host.publisher.after = [{ ...FAILED, step: "open", message: "x", fate }];
      await checked(host);
      const files = ["local/sample.one/1.0.1.json"];
      const left = noteOf({ branch: BRANCH, commit: "a".repeat(40), files });
      host.publisher.left = [{ ...left, publish: host.publisher.job, never }];
      click("publish-yes");
      await until("noted");
      const [result, itsNote] = alerts();
      expect(result).toBe(says);
      expect(itsNote?.startsWith(noted)).toBe(true);
      // What is known is not asked for.
      expect(itsNote?.includes("whether")).toBe(never === null);
      expect(itsNote?.includes("doesn't know")).toBe(never === null);
      expect(itsNote?.includes("If it has no pull request")).toBe(never === null);
      cleanup();
    }
  });

  it("says of one that the host does not know any more only that, with its last step", async () => {
    const LOST = "The app doesn't know this publish any more, so it can't say how it went on.";
    const gone = () => Promise.reject(new HostError("missing", "that publish is over"));
    const lost = async (host: MemoryHost, left: PublishNote[], id: string) => {
      await screen.findByTestId("working");
      host.publisher.left = left;
      host.publisher.read = gone;
      await until(id);
      return screen.getByTestId("publish");
    };
    // While it was checked: nothing was sent.
    let host = withDraft();
    host.publisher.before = [{ state: "working", step: "check", said: null }];
    host.publisher.read = async () => ({ state: "working", step: "check", said: null });
    await dialog(host);
    await write();
    await waitFor(() => expect(button("Check and review it").disabled).toBe(false));
    click("publish-check");
    let shown = await lost(host, [], "failed");
    expect(plain(shown)).toBe(
      `Publish Find the sample repositories 1.0.1CheckingReviewingPublishingNo pull request was opened. ${LOST}CloseTry again`,
    );
    expect(shown.textContent).toContain("Run the flows repository's checks: that publish is over");
    expect(screen.getByText("Checking").getAttribute("data-is")).toBe("wrong");
    cleanup();
    // After the yes, with its note there.
    host = await checked();
    host.publisher.after = [{ state: "working", step: "open", said: null }];
    click("publish-yes");
    await waitFor(() => expect(screen.getByText(/Open the pull request/)).toBeTruthy());
    const commit = "a".repeat(40);
    const files = ["local/sample.one/1.0.1.json"];
    const left = { ...noteOf({ branch: BRANCH, commit, files }), publish: host.publisher.job };
    shown = await lost(host, [left], "noted");
    expect(plain(shown)).toBe(
      `Publish Find the sample repositories 1.0.1It is not known whether its pull request was opened. ${LOST}This editor doesn't know how this publish ended. Look on GitHub whether its pull request was opened. If it has no pull request, its branch may still be there. Before you remove it on GitHub, look at what is in it and whose it is. See its pull requests on GitHubChosen for it: local/sample.one@1.0.1. Reviewed commit ${commit}.This version is not published from here again before its note is forgotten.Forgetting it removes only the note on this computer. GitHub is not changed.Forget this noteClose`,
    );
    expect(shown.textContent).toContain("Open the pull request: that publish is over");
  });

  it("says why it was not even started, and no reason that is not so", async () => {
    const host = withDraft();
    const why = "the app's folder on this computer can't be found or made";
    host.publisher.start = () => Promise.reject(new HostError("io", why));
    await dialog(host);
    await write();
    click("publish-check");
    await until("failed");
    expect(alerts()).toEqual([`No pull request was opened. T${why.slice(1)}.`]);
  });

  it("does not say that a yes was not done when only its answer was lost", async () => {
    const host = await checked();
    const read = host.publisher.read.bind(host.publisher);
    host.publisher.read = () => Promise.reject(new HostError("io", "no answer"));
    host.publisher.confirm = () => Promise.reject(new HostError("io", "no answer"));
    click("publish-yes");
    const said = await screen.findByTestId("unread");
    expect(plain(said)).toContain("How far it is cannot be read now.");
    expect(plain(screen.getByTestId("publish"))).not.toContain("That was not done.");
    expect(screen.queryByTestId("publish-yes")).toBe(null);
    host.publisher.read = async () => opened;
    await until("opened");
    expect(alerts()).toEqual([]);
    expect(screen.queryByTestId("unread")).toBe(null);
    host.publisher.read = read;
  });

  it("can be cancelled when the host never takes the yes", async () => {
    const host = await checked();
    const question = await host.publisher.read(host.publisher.job ?? "");
    host.publisher.read = async () => question;
    host.publisher.confirm = () => new Promise(() => {});
    click("publish-yes");
    await screen.findByTestId("sent");
    await waitFor(() =>
      expect(names(screen.getByTestId("publish"))).toEqual(["Cancel", "Go on in the background"]),
    );
    // The host says itself that it is too late, and what was sent off stays so.
    host.publisher.cancel = () => Promise.reject(new HostError("busy", "it is being opened"));
    fireEvent.click(button("Cancel"));
    await waitFor(() =>
      expect(plain(screen.getByTestId("publish"))).toContain("That was not done."),
    );
    expect(screen.getByTestId("sent")).toBeTruthy();
    host.publisher.cancel = async () => {
      host.publisher.read = async () => ({ state: "cancelled" });
    };
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await until("cancelled");
  });

  it("asks nothing any more once a yes was sent, also when it is opened again", async () => {
    const host = withDraft();
    const at = { file: "local/sample.one/1.0.1.json", pointer: "/title", earlier: false };
    const must = { ...at, severity: "must_fix" as const, message: "It is short.", change: "" };
    host.publisher.found = { ...cleanReview(), findings: [must] };
    await checked(host);
    click("publish-anyway");
    const reason = await screen.findByTestId("finding-reason");
    // What is taken out of it, and what is not.
    expect(reason.closest("label")?.textContent).toContain(
      "takes out only the paths of your home and temporary folders",
    );
    fireEvent.change(reason, { target: { value: "It is meant so." } });
    const read = host.publisher.read.bind(host.publisher);
    let lose = (_: Error) => {};
    host.publisher.confirm = () =>
      new Promise((_, no) => {
        lose = no;
      });
    const nothingAsked = (says: string) => {
      const all = plain(screen.getByTestId("publish"));
      expect(all).toContain(says);
      expect(all).not.toContain("Nothing has been sent yet");
      expect(names(screen.getByTestId("publish"))).toEqual(["Go on in the background"]);
    };
    const again = () => {
      fireEvent.click(button("Go on in the background"));
      expect(label()).toBe("Publishing…");
      click("publish-open");
    };
    click("publish-anyway");
    await screen.findByTestId("sent");
    nothingAsked("Sending it to GitHub.");
    again();
    nothingAsked("Sending it to GitHub.");
    // Its answer is lost.
    host.publisher.read = () => Promise.reject(new HostError("io", "no answer"));
    lose(new HostError("io", "no answer"));
    await screen.findByTestId("unread");
    nothingAsked("It is not known whether its pull request was opened.");
    again();
    nothingAsked("It is not known whether its pull request was opened.");
    // The host asks still. The yes may be on its way there all the same, so it is no new question:
    // it can only be cancelled.
    host.publisher.read = read;
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await screen.findByTestId("cancelled");
    expect(screen.queryByTestId("publish-anyway")).toBe(null);
  });

  it("says when the browser could not be opened, with the address under Details", async () => {
    const host = await ends(opened);
    host.publisher.noBrowser = "open the address yourself, https://example.invalid/pull/7";
    fireEvent.click(button("See pull request #7"));
    const said = await screen.findByTestId("browser-failed");
    expect(plain(said)).toContain("could not be opened in the browser");
    expect(said.textContent).toContain("https://example.invalid/pull/7");
  });
});
