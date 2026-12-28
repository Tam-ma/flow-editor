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
import type { MemoryHost } from "../src/memoryHost.ts";
import type { MergeStage, PublishState } from "../src/publish/host.ts";
import { cleanReview, FAILED, SEEN, UNSEEN } from "../src/publish/memoryPublisher.ts";
import { EVERY_MS } from "../src/publish/session.ts";
import {
  click,
  fillJsdom,
  flow,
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
import { ROOT as HISTORY, seeded as madeUp, tidy } from "./versions-app.tsx";

beforeAll(fillJsdom);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const note = "Folds it twice.";
const draft = () => flow("sample.one", "1.0.1").replace("List the sample", "Find the sample");

/** The made-up flows, with a draft of the first. */
const withDraft = (files: Record<string, string> = {}) =>
  seeded({ files: { [`${LOCAL}/1.0.1.json`]: draft(), ...files } });

const state = () => screen.getByTestId("publish").getAttribute("data-state");
const until = (s: string) => waitFor(() => expect(state()).toBe(s), { timeout: 8000 });
const button = (name: string | RegExp) =>
  within(screen.getByTestId("publish")).getByRole("button", { name }) as HTMLButtonElement;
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
    const merging = await screen.findByTestId("merging");
    expect(merging.textContent).toContain("The app doesn't merge it");
    // Where it is on GitHub is only for those who look.
    expect(screen.getByTestId("merge-details").closest("details")?.open).toBe(false);
    fireEvent.click(button("#7"));
    expect(host.publisher.calls).toContain("open pull 7");
    fireEvent.click(button("Close"));
    expect(screen.queryByTestId("publish")).toBe(null);
    expect(label()).toBe("Publishing…");
  });

  it("says when how it stands is not known", async () => {
    const host = withDraft();
    const why = "GitHub cannot be reached";
    host.publisher.stages = [{ stage: "waiting", why, blocked: false, unknown: true, checks: [] }];
    await checked(host);
    click("publish-yes");
    const said = (await screen.findByTestId("merge-unknown")).textContent;
    expect(said).toContain("is not known now");
    expect(said).toContain(why);
    expect(screen.queryByTestId("merging")).toBe(null);
  });

  it("asks GitHub nothing about one that is watched no more", async () => {
    const host = withDraft();
    await checked(host);
    click("publish-yes");
    await screen.findByTestId("merging");
    const asked = () => host.publisher.calls.filter((c) => c.startsWith("progress")).length;
    await waitFor(() => expect(asked()).toBeGreaterThan(1));
    const before = asked();
    fireEvent.click(button("Stop watching it"));
    const said = (await screen.findByTestId("stopped")).textContent;
    expect(said).toContain("It is not watched now.");
    expect(said).not.toContain("not live");
    expect(asked()).toBe(before);
  });

  it("asks again when main has moved", async () => {
    const host = withDraft();
    host.publisher.moves = true;
    await checked(host);
    click("publish-yes");
    await screen.findByTestId("moved", {}, { timeout: 5000 });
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
    expect(plain(dialogEl)).toContain("Its branch could not be sent to GitHub.");
    expect(plain(dialogEl)).not.toContain("git push");
    expect(dialogEl.textContent).toContain(raw);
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

  it("offers only to forget a record of an unfinished publish that is damaged", async () => {
    const host = withDraft();
    host.publisher.leaves = true;
    await checked(host);
    click("publish-yes");
    await until("failed");
    await screen.findByTestId("unfinished");
    cleanup();
    const next = withDraft();
    next.publisher.left = host.publisher.left.map((p) => ({
      ...p,
      broken:
        "what was noted of it on this computer is damaged, or from another version of the app",
    }));
    await start(next);
    await waitFor(() => expect(label()).toBe("Not finished…"));
    click("publish-open");
    const left = await screen.findByTestId("unfinished");
    expect(plain(left)).toContain("The record of a publish on this computer is damaged");
    expect(within(left).queryByText("Look for it on GitHub")).toBe(null);
    fireEvent.click(within(left).getByRole("button", { name: "See the branches on GitHub" }));
    expect(next.publisher.calls).toContain("open branches 0");
    // It may have changed since it was shown, or not be removed: that is said, with why.
    next.publisher.keeps = "this has changed since it was shown: look again";
    fireEvent.click(within(left).getByRole("button", { name: "Forget this record" }));
    const kept = await screen.findByTestId("not-forgotten");
    expect(plain(kept)).toBe("It was not forgotten.");
    expect(kept.textContent).toContain("look again");
    next.publisher.keeps = null;
    fireEvent.click(within(left).getByRole("button", { name: "Forget this record" }));
    await waitFor(() => expect(screen.queryByTestId("unfinished")).toBe(null));
    const { commit } = host.publisher.left[0]!;
    expect(next.publisher.calls).toContain(`forget ${commit} a-made-up-mark`);
    expect(next.publisher.calls).not.toContain("finish");
  });

  it("offers to forget nothing that only cannot be read now", async () => {
    const host = withDraft();
    host.publisher.leaves = true;
    await checked(host);
    click("publish-yes");
    await screen.findByTestId("unfinished");
    cleanup();
    const next = withDraft();
    const why = "what was noted of it on this computer cannot be read now";
    const { left } = host.publisher;
    next.publisher.left = left.map((p) => ({ ...p, broken: why, mark: null }));
    await start(next);
    await waitFor(() => expect(label()).toBe("Not finished…"));
    click("publish-open");
    const said = await screen.findByTestId("unfinished");
    expect(plain(said)).toContain("cannot be read now");
    expect(plain(said)).not.toContain("damaged");
    expect(within(said).queryByRole("button", { name: /Forget/ })).toBe(null);
    next.publisher.left = left;
    fireEvent.click(within(said).getByRole("button", { name: "Look again" }));
    await screen.findByRole("button", { name: "Look for it on GitHub" });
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
    host.publisher.start = async (checkout, request) => {
      await new Promise<void>((r) => {
        go = r;
      });
      return start(checkout, request);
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
    host.publisher.start = async (checkout, request) => {
      await new Promise<void>((r) => {
        go = r;
      });
      return start(checkout, request);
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

  it("asks anew for another account, and shows what else has the files", async () => {
    const host = withDraft();
    host.publisher.switches = "another";
    host.publisher.others = [
      { number: 12, title: "Somebody's", sure: true },
      { number: 13, title: "A big one", sure: false },
    ];
    await checked(host);
    const others = screen.getByTestId("others").textContent;
    expect(others).toContain("#12");
    expect(others).toContain("#13");
    expect(screen.getByTestId("plan").textContent).toContain("eeeeeeeeee");
    click("publish-yes");
    const said = await screen.findByTestId("switched", {}, { timeout: 5000 });
    expect(said.textContent).toContain("sample-publisher");
    expect(said.textContent).toContain("another");
    click("publish-yes");
    await until("opened");
  });

  it("offers to finish what a failure left, also the next time", async () => {
    const host = withDraft();
    host.publisher.leaves = true;
    await checked(host);
    click("publish-yes");
    await until("failed");
    const left = await screen.findByTestId("unfinished");
    expect(left.textContent).toContain("flow/local-sample.one-1.0.1");
    // One story: what happened in a sentence, one main button, and the failure under Details.
    const dialog = screen.getByTestId("publish");
    const said = plain(dialog);
    expect(said).toContain("was sent to GitHub but not finished.");
    // Whether there is a pull request is said before anything else, not under Details.
    const fate = "It is not known whether its pull request was opened.";
    expect(within(dialog).getByRole("alert").textContent).toContain(fate);
    expect(said).not.toContain("No pull request was opened");
    const buttons = within(dialog).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Close",
      "Forget it here",
      "Look for it on GitHub",
    ]);
    expect(dialog.querySelectorAll("button.primary")).toHaveLength(1);
    expect(button("Look for it on GitHub").classList.contains("primary")).toBe(true);
    expect(within(dialog).getByTestId("unfinished-why").textContent).toContain("is still there");
    expect(label()).toBe("Not finished…");
    cleanup();
    // Another editor, with the same notes.
    const next = withDraft();
    next.publisher.left = host.publisher.left;
    await start(next);
    await waitFor(() => expect(label()).toBe("Not finished…"));
    click("publish-open");
    expect(plain(await screen.findByTestId("unfinished"))).toContain("may be there or still come");
    // GitHub names none now: it is still not known, and the branch and the record stay.
    fireEvent.click(button("Look for it on GitHub"));
    await until("failed");
    expect((await screen.findByTestId("unfinished-fate")).textContent).toContain(
      `The app looked again. ${fate}`,
    );
    expect(next.publisher.left).toHaveLength(1);
    // GitHub has its pull request: nothing is asked, and nothing is opened anew. What it was opened
    // with nobody can say, whatever it has now.
    const pull = { number: 7, url: "u" };
    const now = { state: "opened", standing: "open", opened: "unknown", now: "reviewed" } as const;
    next.publisher.finishes = [{ ...now, pull }];
    fireEvent.click(button("Look for it on GitHub"));
    await until("opened");
    expect(next.publisher.calls.some((c) => c.startsWith("confirm"))).toBe(false);
    const opened = screen.getByTestId("opened").textContent;
    expect(opened).toContain("not known with which contents its pull request was opened");
    expect(opened).toContain("It now has what was reviewed.");
  });

  it("forgets what a failure left on this computer only, when the person says so", async () => {
    const host = withDraft();
    host.publisher.leaves = true;
    await checked(host);
    click("publish-yes");
    await screen.findByTestId("unfinished");
    fireEvent.click(button("Forget it here"));
    await waitFor(() => expect(screen.queryByTestId("unfinished")).toBe(null));
    expect(host.publisher.calls.some((c) => c.startsWith("forget "))).toBe(true);
    expect(host.publisher.calls).not.toContain("finish");
  });

  it("takes back a branch whose pull request was never asked for, and can publish again", async () => {
    const host = withDraft();
    host.publisher.leaves = true;
    host.publisher.unasked = true;
    await checked(host);
    click("publish-yes");
    await until("failed");
    const left = await screen.findByTestId("unfinished");
    expect(left.textContent).toContain("was never asked for");
    expect(within(left).queryByRole("button", { name: "Forget it here" })).toBe(null);
    fireEvent.click(button("Take it back"));
    await until("settled");
    await waitFor(() => expect(screen.queryByTestId("unfinished")).toBe(null));
    expect(screen.getByTestId("settled").textContent).toContain(
      "You can publish it again, with a new check and review",
    );
    fireEvent.click(button("Back"));
    await until("draft");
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
    fireEvent.change(reason, { target: { value: "The owner wants it so." } });
    expect(button("Open it anyway").disabled).toBe(false);
    click("publish-anyway");
    await until("opened");
    expect(host.publisher.answers).toEqual({
      kept: [{ finding: 0, reason: "The owner wants it so." }],
    });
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
    await pass(EVERY_MS.deploying - 100);
    expect(asked()).toBe(1);
    host.publisher.answer = merged("1.0.0");
    host.publisher.deployAnswer = {
      run: { status: "completed", conclusion: "success" },
      report: null,
    };
    await pass(200);
    expect(asked()).toBe(2);
    expect(screen.getByTestId("where-sample.one-production").dataset.at).toBe("active");
    await pass(10 * EVERY_MS.open);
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
    await act(() => vi.advanceTimersByTimeAsync(10 * EVERY_MS.open));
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
      throw new Error("gh: exit status 1: refs/heads/flow/local-sample.one-1.0.1 was rejected");
    };
    click("publish-yes");
    const dialog = screen.getByTestId("publish");
    await waitFor(() => expect(dialog.textContent).toContain("refs/heads"));
    expect(plain(dialog)).not.toContain("refs/heads");
    expect(plain(dialog)).toContain("That was not done.");
  });
});

describe("a review whose earlier findings could not be read", () => {
  it("offers only to review it again", async () => {
    const host = withDraft();
    host.publisher.found = {
      ...cleanReview(),
      history: "What earlier reviews found was damaged on this computer, so it needs a review",
    };
    await checked(host);
    const dialog = screen.getByTestId("publish");
    expect(plain(dialog)).toContain("cannot be published until it is reviewed again");
    expect(screen.queryByTestId("publish-yes")).toBe(null);
    expect(screen.queryByTestId("publish-anyway")).toBe(null);
    fireEvent.click(button(/Review it again/));
    await waitFor(() =>
      expect(host.publisher.calls.some((c) => c.startsWith("review"))).toBe(true),
    );
  });
});

describe("what came of the pull request", () => {
  /** Sends it, and ends as told. */
  async function ends(end: PublishState, stages?: MergeStage[]) {
    const host = withDraft();
    host.publisher.after = [end];
    if (stages) host.publisher.stages = stages;
    await checked(host);
    click("publish-yes");
    await until(end.state);
    return host;
  }
  const pull = { number: 7, url: "u" };
  const opened = {
    state: "opened",
    pull,
    standing: "open",
    opened: "reviewed",
    now: "reviewed",
  } as const;
  const alerts = () => screen.queryAllByRole("alert").map((a) => plain(a));

  it("says that it was opened, with what was reviewed", async () => {
    await ends(opened);
    const said = screen.getByTestId("opened");
    expect(said.textContent).toContain("was opened, with what was reviewed");
    expect(alerts()).toEqual([]);
  });

  it("says no more that it was opened once it is merged", async () => {
    const merged: MergeStage = { stage: "merged", merged: "c".repeat(40) };
    await ends({ ...opened, opened: "other" }, [merged]);
    await screen.findByText("Merged as");
    expect(screen.queryByTestId("opened")).toBe(null);
  });

  it("warns when it has other contents, or when nobody knows, at once and from its record later", async () => {
    for (const [is, now, says, has] of [
      ["other", "other", "was opened with other contents than were reviewed", "other contents"],
      ["other", "reviewed", "was opened with other contents", "It now has what was reviewed."],
      ["unknown", "reviewed", "not known with which contents", "It now has what was reviewed."],
      ["unknown", "unknown", "not known with which contents", "What it has now is not known."],
      ["reviewed", "other", "was changed after it was opened", "the review doesn't cover them"],
    ] as const) {
      const host = await ends({ ...opened, opened: is, now });
      const warned = async () => {
        const said = plain(await screen.findByTestId("opened"));
        expect(alerts()[0]).toBe(said);
        expect(said).toContain(says);
        expect(said).toContain(has);
        expect(said).toContain("before anybody merges it");
        expect(said).not.toContain("with what was reviewed");
      };
      await warned();
      expect(plain(screen.getByTestId("publish"))).not.toContain("could not be sent");
      fireEvent.click(button("See pull request #7"));
      expect(host.publisher.calls).toContain("open pull 7");
      // The app starts again, and has only the record.
      cleanup();
      await start(host);
      await waitFor(() => expect(label()).toBe("Publishing…"));
      click("publish-open");
      const other = screen.queryByRole("button", { name: "See where it is" });
      if (other) {
        expect(screen.getByTestId("on-its-way").textContent).toContain("may have other contents");
        fireEvent.click(other);
      }
      await warned();
      cleanup();
    }
  });

  it("keeps what was found when it was not opened with what was reviewed", async () => {
    for (const is of ["other", "unknown", "reviewed"] as const) {
      const host = withDraft();
      const at = { file: "local/sample.one/1.0.1.json", pointer: "/title", earlier: false };
      const found = {
        ...at,
        severity: "note" as const,
        message: "It is short.",
        change: "Say more.",
      };
      host.publisher.found = { ...cleanReview(), findings: [found] };
      host.publisher.after = [{ ...opened, opened: is }];
      await checked(host);
      click("publish-yes");
      await until("opened");
      fireEvent.click(button("Close"));
      if (is === "reviewed") expect(screen.queryByText(/It is short/)).toBe(null);
      else expect((await screen.findAllByText(/It is short/)).length).toBeGreaterThan(0);
      cleanup();
    }
  });

  it("says when it is merged or closed already", async () => {
    const lost = { ...opened, opened: "unknown", unnoted: "the disk is full" } as const;
    await ends({ ...lost, standing: "merged" });
    expect(screen.getByTestId("opened").textContent).toContain("It is merged on GitHub already.");
    cleanup();
    await ends({ ...lost, standing: "closed" });
    const said = screen.getByTestId("opened").textContent;
    expect(said).toContain("It was closed on GitHub without a merge. Its branch is left as it is.");
  });

  it("says that there is one already, and nothing of a review", async () => {
    const host = await ends({ state: "exists", pull });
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

  it("says when the record of what was published could not be removed, and closes the next time", async () => {
    const host = await ends(opened, [{ stage: "merged", merged: "c".repeat(40) }]);
    await screen.findByText("Merged as");
    host.publisher.keeps = "the folder is read-only";
    fireEvent.keyDown(screen.getByTestId("publish"), { key: "Escape" });
    const said = await screen.findByTestId("kept");
    expect(plain(said)).toContain("could not be removed from this computer");
    expect(said.textContent).toContain("The folder is read-only.");
    fireEvent.keyDown(screen.getByTestId("publish"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("publish")).toBe(null));
  });

  it("says nothing of the contents of one whose record is damaged", async () => {
    const host = await ends(opened, [{ stage: "stopped", why: "damaged", again: false }]);
    Object.assign(host.publisher, { merge: { pull: 7, url: "u", commit: "", files: [] } });
    act(() => void window.dispatchEvent(new Event("focus")));
    await screen.findByText(/is damaged/);
    expect(screen.queryByTestId("opened")).toBe(null);
  });

  it("does not publish again over a record that could not be removed", async () => {
    const host = await ends(opened, [{ stage: "stopped", why: "it conflicts", again: false }]);
    await screen.findByTestId("stopped");
    host.publisher.keeps = "the folder is read-only";
    fireEvent.click(button("Publish it again"));
    expect((await screen.findByTestId("merge-refused")).textContent).toContain("read-only");
    expect(state()).toBe("opened");
    host.publisher.keeps = null;
    fireEvent.click(button("Publish it again"));
    await until("draft");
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

  it("says when it is open and could not be noted here", async () => {
    await ends({ ...opened, unnoted: "the disk is full" });
    const said = screen.getByTestId("unnoted");
    expect(plain(said)).toContain("the app doesn't follow it");
    expect(plain(said)).not.toContain("disk");
    expect(said.textContent).toContain("The disk is full.");
  });

  it("keeps not opened, not known and busy apart, before Details, with the link when there is one", async () => {
    const all = {
      "not-opened": "No pull request was opened.",
      unknown: "It is not known whether its pull request was opened.",
      busy: "Another editor window is publishing now",
    } as const;
    for (const [fate, says] of Object.entries(all)) {
      const host = await ends({
        ...FAILED,
        step: "open",
        message: "a made-up reason",
        fate: fate as keyof typeof all,
        pull: fate === "unknown" ? { number: 9, url: "u" } : null,
      });
      const [said] = alerts();
      expect(said).toContain(says);
      for (const other of Object.values(all)) if (other !== says) expect(said).not.toContain(other);
      expect(label()).toBe(fate === "unknown" ? "Not finished…" : "Not published…");
      if (fate === "unknown") {
        fireEvent.click(button("See pull request #9"));
        expect(host.publisher.calls).toContain("open pull 9");
      } else {
        expect(screen.queryByRole("button", { name: /See pull request/ })).toBe(null);
      }
      cleanup();
    }
  });

  it("is said of one publish, and not of another that was left", async () => {
    const host = withDraft();
    host.publisher.leaves = true;
    await checked(host);
    click("publish-yes");
    await screen.findByTestId("unfinished");
    // What is left is of another flow, and this one is busy.
    host.publisher.left = host.publisher.left.map((p) => ({ ...p, files: ["lite/x/1.0.0.json"] }));
    host.publisher.finishes = [{ ...FAILED, message: "busy", fate: "busy" }];
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(screen.queryByTestId("unfinished")).toBe(null));
    expect(alerts()[0]).toContain("It is not known whether");
    fireEvent.click(button("Try again"));
    expect((await screen.findByTestId("unfinished")).textContent).toContain("x 1.0.0 was sent");
  });

  it("does not call it open before the first look, nor live or not while it is stopped", async () => {
    const host = await ends(opened, [UNSEEN]);
    host.publisher.stages = [UNSEEN];
    const unseen = await screen.findByTestId("merge-unseen");
    expect(unseen.textContent).toContain("was not looked at yet");
    expect(unseen.textContent).not.toContain("is open");
    expect(screen.queryByTestId("merging")).toBe(null);
    fireEvent.click(button("Close"));
    expect(label()).toBe("Sent to GitHub…");
    host.publisher.stages = [SEEN];
    await waitFor(() => expect(label()).toBe("Publishing…"));
    for (const again of [true, false]) {
      host.publisher.stages = [{ stage: "stopped", why: "a made-up reason", again }];
      act(() => void window.dispatchEvent(new Event("focus")));
      await waitFor(() => expect(label()).toBe("Not watched…"));
    }
    click("publish-open");
    const said = (await screen.findByTestId("stopped")).textContent;
    expect(said).toContain("The app doesn't watch it any more.");
    expect(said).not.toContain("not live");
  });

  it("looks again for what was left when the person comes back, and when the dialog opens", async () => {
    const host = withDraft();
    host.publisher.leaves = true;
    await checked(host);
    click("publish-yes");
    await screen.findByTestId("unfinished");
    const { left } = host.publisher;
    fireEvent.click(button("Close"));
    expect(label()).toBe("Not finished…");
    // Another editor window ended it.
    host.publisher.left = [];
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(label()).not.toBe("Not finished…"));
    // And left another, which this window finds when its dialog opens.
    host.publisher.left = left;
    click("publish-open");
    await screen.findByTestId("unfinished");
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
