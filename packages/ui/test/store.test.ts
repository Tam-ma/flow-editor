import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { END } from "@flow-editor/core";
import { type DesktopDoc, desktopAdapter, desktopCatalog } from "@flow-editor/source-desktop";
import { describe, expect, it } from "vitest";
import { EditorStore } from "../src/store.ts";

const fixture = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../source-desktop/fixtures/flows/${name}`, import.meta.url)),
    "utf8",
  );
const discover = fixture("project.repos.discover/1.0.0.json");
const sample = fixture("project.review.sample/1.2.0.json");

function make(text = discover, clock = { now: 0 }) {
  const store = new EditorStore({
    adapter: desktopAdapter,
    catalog: desktopCatalog,
    knownFlows: new Map([["project.repos.discover", ["1.0.0"]]]),
    // The format-2 sample needs the assumed engine 2.
    engine: 2,
    now: () => clock.now,
  });
  store.open({ path: "/c/flows/x.json", text });
  return { store, clock, s: () => store.getState() };
}
const ids = (doc: unknown) => (doc as DesktopDoc).stages.map((st) => st.stage_id);
const stage = (doc: unknown, id: string) =>
  (doc as DesktopDoc).stages.find((st) => st.stage_id === id) as Record<string, unknown>;

describe("opening a flow", () => {
  it("derives the document, graph and issues from the text", () => {
    const { s } = make();
    expect(s().text).toBe(discover);
    expect(s().graph?.nodes.map((n) => n.id)).toEqual(["find", "record", "report"]);
    expect(s().issues).toEqual([]);
    expect(s().stale).toBe(false);
    expect(s().dirty).toBe(false);
    expect(s().canUndo).toBe(false);
  });

  it("keeps a CRLF file's line endings and BOM for writing, and edits on LF text", () => {
    const crlf = `\ufeff${discover.replaceAll("\n", "\r\n")}`;
    const { store, s } = make(crlf);
    expect(s().text).toBe(discover);
    expect(s().dirty).toBe(false);
    expect(store.fileText()).toBe(crlf);
    store.setStepField("find", ["params", "max_depth"], 2);
    const out = store.fileText();
    expect(out.charCodeAt(0)).toBe(0xfeff);
    expect(out).toContain('"max_depth": 2,\r\n');
    expect(out.replaceAll("\r\n", "")).not.toContain("\n");
  });

  it("writes the original bytes back when the document is unchanged", () => {
    const odd = discover.replace('"version": "1.0.0"', '"version":   "1.0.0"');
    const { store } = make(odd);
    store.setStepField("find", ["params", "max_depth"], 2);
    store.setStepField("find", ["params", "max_depth"], 3);
    expect(store.fileText()).toBe(odd);
  });

  it("writes typed text as typed, in the file's line endings", () => {
    const { store, s } = make(discover.replaceAll("\n", "\r\n"));
    store.setText(s().text.replace('"title": "', '"title":  "X'));
    expect(store.fileText()).toContain('"title":  "X');
    expect(store.fileText()).toContain("\r\n");
  });

  it("refuses to give a file to save while the text does not parse", () => {
    const { store, s } = make();
    store.setText(`${s().text}}`);
    expect(() => store.fileText()).toThrow(/not valid JSON/);
  });

  it("marks a new file dirty until saved", () => {
    const { store, s } = make();
    store.open({ path: "/c/flows/y.json", text: discover, isNew: true });
    expect(s().dirty).toBe(true);
    store.markSaved(store.savePoint());
    expect(s().dirty).toBe(false);
    expect(s().isNew).toBe(false);
  });
});

describe("edits", () => {
  it("set a parameter and rewrite the JSON", () => {
    const { store, s } = make();
    store.setStepField("find", ["params", "max_depth"], 5);
    expect(s().text).toContain('"max_depth": 5');
    expect(s().dirty).toBe(true);
    expect(s().issues).toEqual([]);
  });

  it("show a loosened floor at once", () => {
    const { store, s } = make();
    store.setStepField("find", ["params", "max_depth"], 9);
    const issue = s().issues.find((i) => i.code === "loosened-floor");
    expect(issue).toMatchObject({ nodeId: "find", pointer: "/stages/0/params/max_depth" });
    expect(issue?.line).toBe(
      s()
        .text.split("\n")
        .findIndex((l) => l.includes("max_depth")) + 1,
    );
  });

  it("add a step of a kind after the selected one, and select it", () => {
    const { store, s } = make();
    store.select("find");
    store.addStep("action");
    expect(ids(s().doc)).toEqual(["find", "action_1", "record", "report"]);
    expect(s().selected).toBe("action_1");
    store.select(null);
    store.addStep("action");
    expect(ids(s().doc)).toEqual(["find", "action_1", "record", "report", "action_2"]);
  });

  it("remove, reorder and rename steps", () => {
    const { store, s } = make();
    store.select("record");
    store.removeStep("record");
    expect(ids(s().doc)).toEqual(["find", "report"]);
    expect(s().selected).toBe(null);
    store.moveStep("report", 0);
    expect(ids(s().doc)).toEqual(["report", "find"]);
    store.select("find");
    store.renameStep("find", "look");
    expect(ids(s().doc)).toEqual(["report", "look"]);
    expect(s().selected).toBe("look");
  });

  it("connect a route slot to a step", () => {
    const { store, s } = make(sample);
    store.connect("find", "on:found", "ask");
    expect(stage(s().doc, "find").on).toEqual({ failed: "rejected", found: "ask" });
    expect(s().graph?.edges).toContainEqual({
      from: "find",
      to: "ask",
      kind: "on",
      label: "found",
    });
    store.connect("ask", "rejected", END);
    expect(stage(s().doc, "ask").rejected).toBe("end");
  });

  it("set flow-level fields", () => {
    const { store, s } = make();
    store.setField(["title"], "Find them");
    expect(s().graph?.title).toBe("Find them");
  });

  it("report an edit that cannot be made, and change nothing", () => {
    const { store, s } = make();
    const before = s().text;
    expect(store.renameStep("find", "record")).toBe(false);
    expect(s().error).toMatch(/already used/);
    expect(s().text).toBe(before);
    expect(s().canUndo).toBe(false);
    store.clearError();
    expect(s().error).toBe(null);
  });

  it("make a duplicate under a new id", () => {
    const { store } = make(sample);
    const text = store.duplicateText("project.review.copy");
    const doc = JSON.parse(text) as DesktopDoc;
    expect(doc.id).toBe("project.review.copy");
    expect(doc.version).toBe("1.0.0");
  });
});

describe("undo and redo", () => {
  it("cover every kind of edit", () => {
    const { store, s } = make();
    const texts = [s().text];
    store.addStep("outcome");
    texts.push(s().text);
    store.moveStep("report", 0);
    texts.push(s().text);
    store.renameStep("record", "keep");
    texts.push(s().text);
    store.setField(["title"], "T");
    texts.push(s().text);
    store.removeStep("keep");
    texts.push(s().text);
    for (let i = texts.length - 2; i >= 0; i--) {
      store.undo();
      expect(s().text).toBe(texts[i]);
    }
    expect(s().canUndo).toBe(false);
    for (let i = 1; i < texts.length; i++) {
      store.redo();
      expect(s().text).toBe(texts[i]);
    }
    expect(s().canRedo).toBe(false);
  });

  it("drop the redo states after a new edit", () => {
    const { store, s } = make();
    store.setField(["title"], "A");
    store.undo();
    store.setField(["title"], "B");
    expect(s().canRedo).toBe(false);
  });

  it("merge quick edits of the same field into one step", () => {
    const { store, s, clock } = make();
    store.setStepField("find", ["params", "max_depth"], 4, "find.max_depth");
    clock.now = 300;
    store.setStepField("find", ["params", "max_depth"], 5, "find.max_depth");
    clock.now = 5000;
    store.setStepField("find", ["params", "max_depth"], 2, "find.max_depth");
    store.undo();
    expect(s().text).toContain('"max_depth": 5');
    store.undo();
    expect(s().text).toBe(discover);
  });

  it("restore the selection with the text", () => {
    const { store, s } = make();
    store.select("record");
    store.removeStep("record");
    store.undo();
    expect(s().selected).toBe("record");
  });
});

describe("the JSON text", () => {
  it("re-derives the graph from typed text", () => {
    const { store, s } = make();
    store.setText(s().text.replace('"stage_id": "record"', '"stage_id": "keep"'));
    expect(s().graph?.nodes.map((n) => n.id)).toEqual(["find", "keep", "report"]);
    expect(s().stale).toBe(false);
  });

  it("keeps the last good graph while the text does not parse, and shows the error", () => {
    const { store, s } = make();
    const good = s().graph;
    store.setText(s().text.replace('"stage_id": "record"', '"stage_id": "keep'));
    expect(s().stale).toBe(true);
    expect(s().graph).toBe(good);
    expect(s().issues).toHaveLength(1);
    expect(s().issues[0]).toMatchObject({ code: "parse", severity: "error" });
    expect(s().issues[0]?.line).toBeGreaterThan(1);
    store.setText(s().text.replace('"stage_id": "keep', '"stage_id": "keep"'));
    expect(s().stale).toBe(false);
    expect(s().graph?.nodes.map((n) => n.id)).toEqual(["find", "keep", "report"]);
  });

  it("refuses structured edits while the text does not parse, keeping the text", () => {
    const { store, s } = make();
    const broken = `${s().text}}`;
    store.setText(broken);
    expect(s().stale).toBe(true);
    expect(store.setField(["title"], "Fixed")).toBe(false);
    expect(store.setStepField("find", ["title"], "x")).toBe(false);
    expect(store.addStep("action")).toBe(false);
    expect(store.removeStep("find")).toBe(false);
    expect(s().text).toBe(broken);
    expect(s().stale).toBe(true);
    expect(s().error).toMatch(/does not parse/);
  });

  it("discards text that does not parse and goes back to the last good version", () => {
    const { store, s } = make();
    store.setField(["title"], "Good");
    const good = s().text;
    store.setText(`${good}}`);
    expect(s().stale).toBe(true);
    store.restoreLastGood();
    expect(s().text).toBe(good);
    expect(s().stale).toBe(false);
    expect(s().error).toBeNull();
    // The discard is one undo step: undo brings the unfinished text back.
    store.undo();
    expect(s().text).toBe(`${good}}`);
  });

  it("coalesces typing into one undo step", () => {
    const { store, s, clock } = make();
    store.setText(`${discover} `);
    clock.now = 200;
    store.setText(`${discover}  `);
    store.undo();
    expect(s().text).toBe(discover);
  });

  it("keeps the selection only while the step exists", () => {
    const { store, s } = make();
    store.select("record");
    store.setText(s().text.replace('"stage_id": "record"', '"stage_id": "keep"'));
    expect(s().selected).toBe(null);
  });
});

describe("issues", () => {
  it("pick an issue: select its step and reveal its line", () => {
    const { store, s } = make();
    store.setStepField("find", ["params", "max_depth"], 9);
    const issue = s().issues[0]!;
    store.revealIssue(issue);
    expect(s().selected).toBe("find");
    expect(s().reveal).toMatchObject({ line: issue.line, column: issue.column });
    const seq = s().reveal?.seq ?? 0;
    store.revealIssue(issue);
    expect(s().reveal?.seq).toBe(seq + 1);
  });

  it("select the step a place in the JSON is inside, and nothing while the text is broken", () => {
    const { store, s } = make();
    store.selectPointer("/stages/1/params/on_gone");
    expect(s().selected).toBe("record");
    store.selectPointer("/title");
    expect(s().selected).toBe("record");
    store.setText(`${s().text}}`);
    store.selectPointer("/stages/0");
    expect(s().selected).toBe("record");
  });

  it("check against the engine chosen, and the file's place in the checkout", () => {
    const store = new EditorStore({
      adapter: desktopAdapter,
      catalog: desktopCatalog,
      file: "crates/tamma-workflows/flows/project.review.sample/1.2.0.json",
    });
    store.open({ path: "/c/x.json", text: sample });
    expect(store.getState().issues.map((i) => i.code)).toEqual(["needs-newer-engine"]);
    store.setEngine(2);
    expect(store.getState().issues.map((i) => i.code)).not.toContain("needs-newer-engine");
    store.setField(["version"], "1.3.0");
    expect(store.getState().issues.map((i) => i.code)).toContain("path-mismatch");
  });

  it("re-check sub-flow calls when the known flows change", () => {
    const { store, s } = make(sample);
    expect(s().issues.map((i) => i.code)).not.toContain("unknown-flow");
    store.setKnownFlows(new Map());
    expect(s().issues.map((i) => i.code)).toContain("unknown-flow");
  });

  it("tell subscribers about each change", () => {
    const { store } = make();
    let calls = 0;
    const off = store.subscribe(() => calls++);
    store.select("find");
    store.setField(["title"], "x");
    off();
    store.select(null);
    expect(calls).toBe(2);
  });
});

describe("saving", () => {
  it("marks only the text that was written clean", () => {
    const { store, s } = make();
    store.setField(["title"], "First");
    const point = store.savePoint();
    expect(point.text).toBe(s().text);
    // An edit made while the write is still under way.
    store.setField(["title"], "Second");
    store.markSaved(point);
    expect(s().dirty).toBe(true);
    expect(JSON.parse(store.savePoint().bytes).title).toBe("Second");
    store.setField(["title"], "First");
    expect(s().dirty).toBe(false);
  });

  it("starts a new undo step after each save", () => {
    const { store, s, clock } = make();
    store.setText(`${discover} `);
    store.markSaved(store.savePoint());
    clock.now = 100;
    store.setText(`${discover}  `);
    store.undo();
    expect(s().text).toBe(`${discover} `);
  });

  it("refuses to save text that does not parse", () => {
    const { store, s } = make();
    store.setText(`${s().text}}`);
    expect(() => store.savePoint()).toThrow(/not valid JSON/);
  });

  it("does not reuse the file's bytes when they had duplicate keys", () => {
    const withDuplicate = discover.replace(
      '"title": "Find the project\'s repositories",',
      '"title": "Old title",\n  "title": "Find the project\'s repositories",',
    );
    expect(withDuplicate).not.toBe(discover);
    const { store } = make(withDuplicate);
    const bytes = store.savePoint().bytes;
    expect(bytes).not.toBe(withDuplicate);
    expect(bytes.match(/"title"/g)).toHaveLength(1);
    expect(JSON.parse(bytes).title).toBe("Find the project's repositories");
  });

  it("reuses the file's bytes when nothing changed and they parse cleanly", () => {
    const crlf = discover.replace(/\n/g, "\r\n");
    const { store } = make(crlf);
    expect(store.savePoint().bytes).toBe(crlf);
  });

  it("follows the file to where it was saved", () => {
    const { store, s } = make();
    store.setField(["version"], "1.1.0");
    expect(s().issues.some((i) => i.code === "path-mismatch")).toBe(false);
    store.setFile("crates/tamma-workflows/flows/project.repos.discover/1.0.0.json");
    expect(s().issues.some((i) => i.code === "path-mismatch")).toBe(true);
    store.markSaved(store.savePoint(), "/c/flows/project.repos.discover/1.1.0.json");
    store.setFile("crates/tamma-workflows/flows/project.repos.discover/1.1.0.json");
    expect(s().path).toBe("/c/flows/project.repos.discover/1.1.0.json");
    expect(s().issues.some((i) => i.code === "path-mismatch")).toBe(false);
  });
});
