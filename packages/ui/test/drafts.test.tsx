// @vitest-environment jsdom
/** What can lose someone's work: drafts, versions and files that change under an open flow. */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  click,
  fillJsdom,
  flow,
  json,
  LAYOUT,
  LOCAL,
  lite,
  note,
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
import { clickSetting, settingText } from "./in-settings.ts";
import { typeText } from "./versions-app.tsx";

beforeAll(fillJsdom);
afterEach(cleanup);

const version = () => screen.getByTestId("flow-version").textContent;
const title = () => (screen.getByLabelText("Title") as HTMLInputElement).value;
const select = () => screen.getByTestId("version-select") as HTMLSelectElement;
const offered = () => [...select().options].map((o) => o.textContent ?? "");
/** Opens what the version list offers as `name`. */
const pick = (name: RegExp) => {
  const o = [...select().options].find((x) => name.test(x.textContent ?? ""));
  expect(o, `${name} in ${offered()}`).toBeTruthy();
  fireEvent.change(select(), { target: { value: o!.value } });
};
const newVersion = async (becomes: string) => {
  fireEvent.click(await screen.findByTestId("new-version"));
  await waitFor(() => expect(version()).toBe(`v${becomes}`));
};
/** The same for a pack, whose version is another thing than its playbook's. */
const newPack = async (becomes: string) => {
  fireEvent.click(await screen.findByTestId("new-version"));
  await waitFor(() => expect(select().selectedOptions[0]?.textContent).toContain(becomes));
};
const dialogs = () => screen.queryAllByRole("dialog");
const answer = (name: string) =>
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name }));

describe("a source's folder that flows.json changes while a flow is open", () => {
  const moved = LAYOUT.replace('"lite":{"path":"lite"}', '"lite":{"path":"next"}');
  const THEIRS = `${ROOT}/next/sample-pack`;

  it("is not written to: its file of the same id and version stays", async () => {
    const host = await lite();
    await openPart("quick-card");
    setTitle("Mine");
    click("raise");
    host.files.set(`${THEIRS}/1.1.1.json`, "theirs");
    host.files.set(`${ROOT}/flows.json`, moved);
    fireEvent.click(saveButton());
    await waitFor(() => expect(note()).toMatch(/Not saved/));
    expect(host.files.get(`${THEIRS}/1.1.1.json`)).toBe("theirs");
    expect(host.files.get(`${PACK}/1.1.1.json`)).toBe(packText("pack-1.1.1.json"));
    expect(title()).toBe("Mine");
    expect(saveButton().disabled).toBe(false);
  });

  it("takes no draft from before either", async () => {
    const host = await lite();
    await openPart("quick-card");
    pick(/1\.1\.0/);
    await newPack("1.1.2");
    host.files.set(`${ROOT}/flows.json`, moved);
    fireEvent.click(saveButton());
    await waitFor(() => expect(note()).toMatch(/Not saved/));
    expect([...host.files.keys()].filter((p) => p.startsWith(THEIRS))).toEqual([]);
  });
});

describe("two drafts of one flow", () => {
  async function two() {
    const host = await start();
    await open("sample.one");
    await newVersion("1.0.1");
    setTitle("First draft");
    pick(/1\.0\.0/);
    await waitFor(() => expect(version()).toBe("v1.0.0"));
    await newVersion("1.0.2");
    setTitle("Second draft");
    return host;
  }

  it("are both listed, and both open again", async () => {
    await two();
    expect(offered().join()).toMatch(/1\.0\.0.*1\.0\.1.*1\.0\.2/);
    pick(/1\.0\.1/);
    await waitFor(() => expect(title()).toBe("First draft"));
    pick(/1\.0\.2/);
    await waitFor(() => expect(title()).toBe("Second draft"));
    // The list on the left goes back to the one seen last.
    click("flow-sample.common");
    await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toBe("sample.common"));
    await open("sample.one");
    expect(title()).toBe("Second draft");
  });

  it("cannot take each other's version", async () => {
    const host = await two();
    fireEvent.change(screen.getByLabelText("Version"), { target: { value: "1.0.1" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(note()).toMatch(/1\.0\.1 is open/));
    expect(host.files.has(`${LOCAL}/1.0.1.json`)).toBe(false);
    expect(title()).toBe("Second draft");
    pick(/1\.0\.1/);
    await waitFor(() => expect(title()).toBe("First draft"));
    fireEvent.click(saveButton());
    await waitFor(() => expect(json(host, `${LOCAL}/1.0.1.json`)?.title).toBe("First draft"));
  });
});

describe("edits made while the host is asked", () => {
  it("go along into the new version", async () => {
    const host = await start(seeded({ published: null }));
    await open("sample.one");
    await screen.findByTestId("published-unknown");
    setTitle("Before");
    const release = host.hold("flowPath");
    click("new-version");
    await waitFor(() => expect(host.calls).toContain("flowPath"));
    setTitle("Meanwhile");
    await act(async () => release());
    await waitFor(() => expect(version()).toBe("v1.0.1"));
    expect(title()).toBe("Meanwhile");
  });

  it("go along when a save becomes a new version", async () => {
    const host = await start(seeded({ published: null }));
    await open("sample.one");
    setTitle("Before");
    fireEvent.click(saveButton());
    await screen.findByRole("dialog");
    answer("Save as a new version");
    setTitle("Meanwhile");
    await waitFor(() => expect(json(host, `${LOCAL}/1.0.1.json`)?.title).toBe("Meanwhile"));
    expect(title()).toBe("Meanwhile");
  });
});

describe("questions that come together", () => {
  it("are asked one after another, and each is answered", async () => {
    const host = await start(seeded({ published: null }));
    const releases: (() => void)[] = [];
    for (const id of ["sample.one", "sample.common"]) {
      await open(id);
      setTitle(`Changed ${id}`);
      releases.push(host.hold("writeFlow"));
      fireEvent.click(saveButton());
    }
    await waitFor(() => expect(host.calls.filter((c) => c === "writeFlow")).toHaveLength(2));
    await act(async () => {
      for (const r of releases) r();
    });
    const asked = [];
    for (let i = 0; i < 2; i++) {
      await waitFor(() => expect(dialogs()).toHaveLength(1));
      const first = screen.getByRole("dialog");
      asked.push(first.textContent);
      expect(first.contains(document.activeElement)).toBe(true);
      answer("Replace this file");
      await waitFor(() => expect(dialogs()[0]).not.toBe(first));
    }
    expect(asked.join()).toMatch(/sample\.one 1\.0\.0.*sample\.common 1\.0\.0/);
    await waitFor(() => expect(json(host, `${LOCAL}/1.0.0.json`).title).toBe("Changed sample.one"));
    // Nothing is left waiting: the checkout can be changed.
    await waitFor(() => expect(saveButton().disabled).toBe(true));
    host.files.set("/other/flows.json", LAYOUT);
    host.next.folder = "/other";
    clickSetting("change-flows");
    await waitFor(() => expect(settingText("flows-path")).toBe("/other"));
  });
});

describe("what a change is measured from", () => {
  it("is the published text, not what the checkout has in its place", async () => {
    const host = seeded();
    const changed = JSON.parse(flow("sample.one"));
    changed.stages = changed.stages.filter((s: { stage_id: string }) => s.stage_id !== "share");
    const draft = { ...changed, version: "1.0.1" };
    // Both without the step: measured from the file, nothing is taken away.
    host.files.set(`${LOCAL}/1.0.0.json`, `${JSON.stringify(changed, null, 2)}\n`);
    host.files.set(`${LOCAL}/1.0.1.json`, `${JSON.stringify(draft, null, 2)}\n`);
    await start(host);
    await open("sample.one");
    await waitFor(() => expect(version()).toBe("v1.0.1"));
    setTitle("Changed");
    expect((await screen.findByTestId("raise-note")).textContent).toMatch(/sample\.one 2\.0\.0/);
    // And the published version that is another one here says so.
    pick(/1\.0\.0/);
    await waitFor(() => expect(version()).toBe("v1.0.0"));
    expect((await screen.findByTestId("differs-note")).textContent).toMatch(/published one/);
  });

  it("is the newest published one, also when the checkout does not have it", async () => {
    const path = `${LOCAL}/1.2.0.json`;
    const host = seeded({
      published: [`${LOCAL}/1.0.0.json`, path],
      publishedTexts: { [path]: flow("sample.one", "1.2.0") },
    });
    await start(host);
    await open("sample.one");
    await newVersion("1.2.1");
    click("step-item-share");
    fireEvent.click(screen.getByRole("button", { name: "Remove step" }));
    expect((await screen.findByTestId("raise-note")).textContent).toMatch(/sample\.one 2\.0\.0/);
  });
});

describe("what is published, changing while a flow is open", () => {
  it("is asked again when git stops answering", async () => {
    const host = await start(seeded({ published: [] }));
    await open("sample.one");
    expect(screen.queryByTestId("published-unknown")).toBeNull();
    setTitle("Changed");
    host.published = null;
    fireEvent.click(saveButton());
    await screen.findByRole("dialog");
    answer("Cancel");
    expect((await screen.findByTestId("published-unknown")).textContent).toMatch(/git cannot read/);
    expect(title()).toBe("Changed");
  });

  it("leaves a draft whose version was published a way out", async () => {
    const host = await start();
    await open("sample.one");
    await newVersion("1.0.1");
    setTitle("Mine");
    host.published!.add(`${LOCAL}/1.0.1.json`);
    host.publishedTexts.set(`${LOCAL}/1.0.1.json`, flow("sample.one", "1.0.1"));
    fireEvent.click(saveButton());
    await waitFor(() => expect(note()).toMatch(/published/));
    const taken = await screen.findByTestId("taken-note");
    expect(taken.textContent).toMatch(/1\.0\.1/);
    await newVersion("1.0.2");
    expect(title()).toBe("Mine");
    fireEvent.click(saveButton());
    await waitFor(() => expect(json(host, `${LOCAL}/1.0.2.json`)?.title).toBe("Mine"));
    expect(host.files.has(`${LOCAL}/1.0.1.json`)).toBe(false);
  });

  it("leaves one whose file another program made a way out too", async () => {
    const host = await start();
    await open("sample.one");
    await newVersion("1.0.1");
    setTitle("Mine");
    host.files.set(`${LOCAL}/1.0.1.json`, flow("sample.one", "1.0.1"));
    fireEvent.click(saveButton());
    await screen.findByTestId("taken-note");
    await newVersion("1.0.2");
    expect(title()).toBe("Mine");
    expect(host.files.get(`${LOCAL}/1.0.1.json`)).toBe(flow("sample.one", "1.0.1"));
  });
});

describe("the playbooks of a pack", () => {
  const edited = (name: string, change: (doc: ReturnType<typeof JSON.parse>) => void) => {
    const doc = JSON.parse(packText(name));
    change(doc);
    return `${JSON.stringify(doc, null, 2)}\n`;
  };

  it("change the stage kind of the stage, and nothing else of it", async () => {
    const host = await lite();
    await openPart("quick-card");
    click("step-item-draw");
    const kind = () => screen.getByLabelText<HTMLButtonElement>("Stage kind");
    expect(kind().value).toBe("work");
    fireEvent.click(kind());
    click("action-step:review");
    expect(kind().value).toBe("review");
    click("raise");
    fireEvent.click(saveButton());
    const was = JSON.parse(packText("pack-1.1.1.json"));
    was.workflows[1].stages[0].kind = "review";
    // Another kind of stage breaks what is under way: the pack and the playbook say so.
    was.workflows[1].version = "2.0.0";
    was.version = "2.0.0";
    await waitFor(() => expect(json(host, `${PACK}/2.0.0.json`)).toEqual(was));
  });

  it("get a version no other draft of the pack has given to other content", async () => {
    const host = seeded();
    // The draft on disk has a quick-card 1.1.1 of its own.
    host.files.set(
      `${PACK}/1.1.1.json`,
      edited("pack-1.1.1.json", (d) => {
        d.workflows[1].version = "1.1.1";
        d.workflows[1].title = "Theirs";
      }),
    );
    await lite(host);
    await openPart("quick-card");
    pick(/1\.1\.0/);
    await newPack("1.1.2");
    // It comes after the draft, whose quick-card is another.
    expect(version()).toBe("v1.1.2");
    await typeText(
      edited("pack-1.1.1.json", (d) => {
        d.version = "1.1.2";
        d.workflows[1].version = "1.1.1";
        d.workflows[1].title = "Mine";
      }),
    );
    expect((await screen.findByTestId("raise-note")).textContent).toMatch(/quick-card 1\.1\.2/);
  });

  it("show the issues of them all, each with its playbook's name", async () => {
    const host = seeded();
    host.files.set(
      `${PACK}/1.1.1.json`,
      edited("pack-1.1.1.json", (d) => {
        d.workflows[1].stages[0].on_pass = { goto: "nowhere" };
      }),
    );
    await lite(host);
    await openPart("paper-plane");
    const issue = await screen.findByRole("button", { name: /nowhere, which is not a step/ });
    expect(issue.textContent).toContain("quick-card");
    expect(screen.getByTestId("issue-counts").textContent).not.toMatch(/^0 errors/);
    // Its steps have the same ids here, and none of them is marked.
    fireEvent.click(issue);
    await waitFor(() => expect(screen.getByTestId("flow-id").textContent).toContain("quick-card"));
    expect(screen.getByTestId("inspector").querySelector("h2")?.textContent).toBe("draw");
  });

  it("undo one at a time, however quickly they are edited", async () => {
    await lite();
    await openPart("quick-card");
    setTitle("Card");
    await openPart("paper-plane");
    setTitle("Plane");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await openPart("quick-card");
    expect(title()).toBe("Card");
  });

  it("open in the version shown, by id and not by place", async () => {
    const host = seeded();
    host.files.set(
      `${PACK}/1.0.0.json`,
      edited("pack.json", (d) => d.workflows.reverse()),
    );
    await lite(host);
    await openPart("quick-card");
    pick(/1\.0\.0/);
    await waitFor(() => expect(version()).toBe("v1.0.0"));
    expect(screen.getByTestId("flow-id").textContent).toContain("quick-card");
    await openPart("paper-plane");
    expect(version()).toBe("v1.0.0");
    // A draft elsewhere does not draw it away.
    pick(/1\.1\.0/);
    await waitFor(() => expect(version()).toBe("v1.1.0"));
    await newPack("1.1.2");
    pick(/1\.0\.0/);
    await waitFor(() => expect(version()).toBe("v1.0.0"));
    await openPart("quick-card");
    expect(version()).toBe("v1.0.0");
  });
});

describe("a question", () => {
  const asked = async () => {
    await start(seeded({ published: null }));
    await open("sample.one");
    setTitle("Changed");
    saveButton().focus();
    fireEvent.click(saveButton());
    return screen.findByRole("dialog");
  };

  it("gives the focus back when it is cancelled", async () => {
    await asked();
    expect(document.activeElement?.textContent).toBe("Save as a new version");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(dialogs()).toEqual([]));
    await waitFor(() => expect(document.activeElement).toBe(saveButton()));
  });

  it("keeps the focus while it is open", async () => {
    const d = await asked();
    const buttons = within(d).getAllByRole("button");
    const last = buttons.at(-1)!;
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(buttons[0]!, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it("gives the focus back when a copy is not made", async () => {
    await start();
    await open("sample.one");
    const button = screen.getByRole("button", { name: "Duplicate…" });
    button.focus();
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});

describe("the version a flow is measured from", () => {
  const more = () => {
    const f = JSON.parse(flow("sample.one", "1.0.1"));
    f.stages.push({ ...f.stages[0], stage_id: "more" });
    return JSON.stringify(f, null, 2);
  };

  it("is the previous one, not a published one, when nothing says what is published", async () => {
    await start(seeded({ published: null, files: { [`${LOCAL}/1.0.1.json`]: more() } }));
    await open("sample.one");
    await waitFor(() => expect(document.body.textContent).toContain("(now 1.0.1, previous 1.0.0)"));
    expect(document.body.textContent).not.toMatch(/published 1\.0\.0/);
  });

  it("is the published one when that is known", async () => {
    await start(seeded({ files: { [`${LOCAL}/1.0.1.json`]: more() } }));
    await open("sample.one");
    await waitFor(() =>
      expect(document.body.textContent).toContain("(now 1.0.1, published 1.0.0)"),
    );
  });
});
