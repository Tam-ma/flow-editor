import {
  callersOf,
  diffVersions,
  earlierOf,
  historyOf,
  type KnownFlow,
  leftBehind,
  releaseMatrix,
  rollback,
  updateRanges,
  type VersionFile,
} from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  type BrainFlow,
  brainCatalog,
  checkFlowSet,
  ROLLBACK_OF,
  readReleaseManifest,
} from "../src/index.ts";
import { readBrainCheckout } from "../src/node.ts";
import {
  adapter,
  build,
  build11,
  catalog,
  changed,
  checkoutDir,
  flowText,
  manifestText,
  step,
  text,
} from "./helpers.ts";

const versions = adapter.versions!;
const read = (t: string) => adapter.parse(t).doc as BrainFlow;
const file = (t: string, published = true): VersionFile<BrainFlow> => {
  const doc = read(t);
  return { version: String(doc.customProperties["tamma:flowVersion"]), published, doc };
};
const files = [file(build), file(build11)];
const set = (docs: readonly BrainFlow[]) =>
  checkFlowSet(
    docs.map((doc) => ({ doc, text: adapter.serialize(doc) })),
    { complete: true },
  );

describe("the versions of a Brain flow", () => {
  it("have a history, and say that Brain keeps no note", () => {
    const h = historyOf(versions, files, { catalog });
    expect(h.map((r) => [r.version, r.took, r.needed, r.note])).toEqual([
      ["1.1.0", "minor", "minor", undefined],
      ["1.0.0", undefined, undefined, undefined],
    ]);
    expect(h[0]?.reasons).toEqual(["step 'Summarise' added"]);
    expect(h[0]?.needs).toEqual([{ name: "engine", least: "1", declared: true }]);
    expect(versions.takesNote?.(files[0]!.doc!)).toBe(false);
  });

  it("are compared in words", () => {
    const d = diffVersions(versions, files[0]!.doc!, files[1]!.doc!, { catalog });
    expect(d.changes.map((c) => [c.breaks, c.text])).toEqual([
      [false, "Step Summarise was added (Sample.RecordActivity)"],
      [false, "Step CheckIt goes on to Summarise (it went to Report)"],
    ]);
    expect(d.stamps).toEqual(["The version was 1.0.0 and is 1.1.0"]);
  });

  it("name an input by its name, and a number as it is written", () => {
    const other = build
      .replace('"value": 3600', '"value": 3600.0')
      .replace('"docs",\n              "package"', '"docs",\n              "packages"');
    const d = diffVersions(versions, read(build), read(other), { catalog });
    expect(d.changes.map((c) => c.text)).toEqual([
      "Step AskPerson: timeoutSeconds changed from 3600 to 3600.0",
      'Step Split: branches: added "packages", removed "package"',
    ]);
  });

  it("do not count which schema a file names, as Tamma does not", () => {
    const other = `{ "$schema": "../other.json",${text(changed(build, (d) => delete d.$schema)).slice(1)}`;
    const was = read(text(JSON.parse(build)));
    const d = diffVersions(versions, was, read(other), { catalog, texts: [build, other] });
    expect([d.changes, d.bump, d.formatting]).toEqual([[], "none", true]);
  });

  it("say which variable an input takes", () => {
    const other = changed(build, (d) => {
      const docs = step(d, "WriteDocs");
      docs.taskJson = step(d, "RunTask").taskJson;
    });
    // Both written by JavaScript, so that only the step differs.
    const was = read(text(JSON.parse(build)));
    const d = diffVersions(versions, was, read(text(other)), { catalog });
    expect(d.changes.map((c) => c.text)).toEqual([
      'Step WriteDocs: taskJson changed from "docs" to the variable Task',
    ]);
  });

  it("tell a move on the canvas from a change of what runs", () => {
    const other = changed(build, (d) => {
      step(d, "Pick").metadata = { designer: { position: { x: 900, y: 10 } } };
      d.root.connections[3]!.vertices = [];
    });
    const d = diffVersions(versions, read(build), read(text(other)), { catalog });
    expect(d.changes.map((c) => [c.kind, c.text])).toEqual([
      ["moved", "Step Pick moved on the canvas"],
      ["moved", "The route from Pick to Split is drawn another way"],
    ]);
  });

  it("mark what breaks callers, by Tamma's rules", () => {
    const other = changed(build, (d) => {
      d.inputs = [];
      d.outcomes = ["Late"];
      d.requires.flows = { "sample-check": "^1.0.1" };
      step(d, "Pick").type = "Sample.RunActivity";
    });
    const d = diffVersions(versions, read(build), read(text(other)), { catalog });
    expect(d.changes.filter((c) => c.breaks).map((c) => c.text)).toEqual([
      'Step Pick: type changed from "Sample.PickActivity" to "Sample.RunActivity"',
    ]);
    expect(d.changes.map((c) => c.text)).toContain(
      'requires.flows.sample-check changed from "^1.0.0" to "^1.0.1"',
    );
  });

  it("go back with a patch, naming the version they go back to", () => {
    const r = rollback(versions, files, { to: "1.0.0", catalog });
    expect(r).toMatchObject({ version: "1.1.1", bump: "patch", reasons: ["rollback to 1.0.0"] });
    expect(r.doc.customProperties[ROLLBACK_OF]).toBe("1.0.0");
    expect(r.doc.version).toBe(3);
    expect(set([...files.map((f) => f.doc!), r.doc])).toEqual([]);
    // Nothing but its stamps differs from the old text.
    const was = adapter.serialize(files[0]!.doc!).split("\n");
    const now = adapter.serialize(r.doc).split("\n");
    expect(now.filter((l) => !was.includes(l))).toHaveLength(3);
  });

  it("go back over a draft, and to a version that was a rollback itself", () => {
    const first = rollback(versions, files, { to: "1.0.0", catalog }).doc;
    const all = [...files, { version: "1.1.1", published: false, doc: first }];
    const again = rollback(versions, all, { to: "1.1.0", catalog });
    expect(again).toMatchObject({ version: "1.1.2", bump: "patch" });
    expect(again.doc.customProperties[ROLLBACK_OF]).toBe("1.1.0");
    const next = [...all, { version: "1.1.2", published: false, doc: again.doc }];
    const third = rollback(versions, next, { to: "1.1.1", catalog });
    expect(third.doc.customProperties[ROLLBACK_OF]).toBe("1.1.1");
    expect(set([...next.map((f) => f.doc!), third.doc])).toEqual([]);
  });

  it("count versions only origin/main has in Elsa's number, and no version that is only taken", () => {
    const later = text(
      changed(build11, (d) => {
        d.customProperties["tamma:flowVersion"] = "1.2.0";
        d.variables.pop();
      }),
    );
    const r = rollback(versions, [...files, file(later)], { to: "1.0.0", catalog });
    expect(r).toMatchObject({ version: "1.2.1", doc: { version: 4 } });
    // An open text has its version, and no file before this one is saved.
    const taken = rollback(versions, files, { to: "1.0.0", catalog, taken: ["1.1.1"] });
    expect(taken).toMatchObject({ version: "1.1.2", doc: { version: 3 } });
    const next = versions.raise(files[1]!.doc!, { files, catalog, next: true, taken: ["1.1.1"] });
    expect(next).toMatchObject({ version: "1.1.2", doc: { version: 3 } });
  });

  it("have their place among the files that are there, whatever those say themselves", () => {
    const doc = read(build11);
    const wrong = { ...files[0]!, doc: { ...files[0]!.doc!, version: 9 } };
    expect(versions.settle!(doc, files)).toBe(doc);
    expect(versions.settle!({ ...doc, version: 7 }, [wrong, files[1]!]).version).toBe(2);
    const open = { version: "1.0.5", published: false, doc, unsaved: true };
    expect(versions.settle!({ ...doc, version: 7 }, [...files, open]).version).toBe(2);
    expect(set([files[0]!.doc!, versions.settle!({ ...doc, version: 7 }, files)])).toEqual([]);
  });

  it("stop being a rollback once they are another version or hold something else", () => {
    const back = rollback(versions, files, { to: "1.0.0", catalog });
    const all = [...files, { version: "1.1.1", published: true, doc: back.doc }];
    const next = versions.raise(back.doc, { files: all, catalog, next: true })!;
    expect(next.version).toBe("1.1.2");
    expect(next.doc.customProperties).not.toHaveProperty(ROLLBACK_OF);
    const named = { ...next.doc, name: "Other" };
    expect(set([...all.map((f) => f.doc!), named])).toEqual([]);

    // A draft of one, edited until a patch is not enough.
    const edited = read(adapter.serialize(back.doc));
    step(edited, "Pick").type = "Sample.RunActivity";
    const raised = versions.raise(edited, { files, catalog })!;
    expect(raised.version).toBe("2.0.0");
    expect(raised.doc.customProperties).not.toHaveProperty(ROLLBACK_OF);
    expect(set([...files.map((f) => f.doc!), raised.doc])).toEqual([]);
    // One that still has that content keeps saying so.
    const same = versions.raise(back.doc, { files: all, catalog })!;
    expect(same.doc.customProperties[ROLLBACK_OF]).toBe("1.0.0");
  });

  it("have callers through their sub-flows, also of a shared flow", () => {
    const known = (folder: string, id: string, f: VersionFile<BrainFlow>[]): KnownFlow => ({
      source: folder === "brain" ? "brain" : "desktop",
      folder,
      id,
      versions,
      files: f,
    });
    const check = known("brain", "sample-check", [
      file(flowText("sample-check", "1.0.0")),
      file(flowText("sample-check", "1.0.1")),
    ]);
    const caller = known("brain", "sample-build", files);
    const callers = callersOf({ source: "brain", folder: "brain", id: "sample-check" }, [
      check,
      caller,
    ]);
    expect(callers.map((c) => [c.id, c.version, c.step, c.range, c.gets])).toEqual([
      ["sample-build", "1.1.0", "CheckIt", "^1.0.0", "1.0.1"],
    ]);
    expect(leftBehind(callers[0]!, "2.0.0")).toBe(true);
    const shared = { ...check, folder: "shared", source: "desktop" as const };
    expect(
      callersOf({ source: "desktop", folder: "shared", id: "sample-check" }, [shared, caller]),
    ).toHaveLength(1);
    expect(
      callersOf({ source: "desktop", folder: "shared", id: "sample-check" }, [
        shared,
        check,
        caller,
      ]),
    ).toEqual([]);

    const r = updateRanges(caller, callers, "2.0.0", { catalog });
    const doc = r.doc as BrainFlow;
    expect(doc.requires.flows).toEqual({ "sample-check": "^2.0.0" });
    expect(r).toMatchObject({ version: "1.2.0", bump: "minor" });
    expect(doc.version).toBe(3);
    expect(set([...files.map((f) => f.doc!), doc])).toEqual([]);
  });

  it("have the cells that can run them, from the release manifests", () => {
    const release = readReleaseManifest(manifestText);
    if ("error" in release) throw new Error(release.error);
    const contract = { ...readBrainCheckout(checkoutDir), releases: [release.manifest] };
    const cells = brainCatalog(contract);
    const needy = changed(build11, (d) => {
      d.customProperties["tamma:flowVersion"] = "2.0.0";
      d.requires.engine = ">=3";
    });
    const rows = historyOf(versions, [...files, file(text(needy), false)], { catalog: cells });
    const m = releaseMatrix(rows, versions.releases?.(cells) ?? null);
    if (!m.known) throw new Error("not known");
    expect(m.product).toBe("Brain cell");
    expect(m.rows.map((r) => [r.version, r.lowest, r.cells])).toEqual([
      ["2.0.0", null, ["no"]],
      ["1.1.0", "sample-cell@1.0.0", ["runs"]],
      ["1.0.0", "sample-cell@1.0.0", ["runs"]],
    ]);
    // Its engine decides, as in the cell: not the flows the manifest lists, which may be none.
    const bare = contract.releases!.map((r) => {
      const read = readReleaseManifest(JSON.stringify({ ...r, flows: [] }));
      if ("error" in read) throw new Error(read.error);
      return read.manifest;
    });
    const empty = brainCatalog({ ...contract, releases: bare });
    expect(releaseMatrix(rows, versions.releases?.(empty) ?? null)).toEqual(m);
    // A checkout has no manifest: nothing is known from it.
    const checkout = brainCatalog(readBrainCheckout(checkoutDir));
    expect(versions.releases?.(checkout) ?? null).toBeNull();
  });

  it("are a rollback in the comparison as they are in the history", () => {
    const back = rollback(versions, files, { to: "1.0.0", catalog });
    const all = [...files, { version: back.version, published: false, doc: back.doc }];
    const rows = historyOf(versions, all, { catalog });
    expect(rows[0]).toMatchObject({ needed: "patch", enough: true });
    const earlier = earlierOf<typeof back.doc>(rows, rows[1]!);
    const d = diffVersions(versions, files[1]!.doc!, back.doc, { catalog, earlier });
    expect(d).toMatchObject({ bump: "patch", reasons: ["rollback to 1.0.0"] });
    const published = files.map((f) => f.doc);
    const issues = adapter.checkVersion?.(back.doc, files[1]!.doc!, { catalog, published });
    expect(issues).toEqual([]);
  });

  it("can be raised to the version their changes need", () => {
    const other = changed(build11, (d) => {
      step(d, "Pick").type = "Sample.RunActivity";
    });
    const doc = read(text(other));
    doc.customProperties["tamma:flowVersion"] = "1.1.1";
    const r = versions.raise(doc, { files, catalog });
    const more = historyOf(versions, [...files, { version: "1.1.1", published: false, doc }], {
      catalog,
    })[0];
    expect(r?.bump).toBe(more?.needed);
    expect(r?.doc.customProperties["tamma:flowVersion"]).toBe(r?.version);
    expect(versions.raise(r!.doc, { files, catalog })).toBeNull();
  });

  it("get Elsa's own number with a raised version: the place after every lower one", () => {
    const next = versions.raise(files[1]!.doc!, { files, catalog, next: true });
    expect(next).toMatchObject({ version: "1.1.1", doc: { version: 3 } });
    expect(set([...files.map((f) => f.doc!), next!.doc]).map((f) => f.code)).toEqual([
      "needless-bump",
    ]);
    // A later version, or an open text, is not before it.
    const doc = read(text(changed(build, (d) => void Object.assign(d, { name: "Other" }))));
    const later = { version: "9.0.0", published: false, doc: files[1]!.doc! };
    const among = { files: [files[0]!, later, { ...files[0]!, unsaved: true }], catalog };
    expect(versions.raise(doc, among)?.doc.version).toBe(2);
  });

  it("change a range only where the call still is", () => {
    const [call] = versions.calls(files[0]!.doc!);
    const gone = read(
      text(
        changed(build, (d) => {
          d.requires.flows = { other: "^1.0.0" };
          d.root.activities = [];
        }),
      ),
    );
    expect(() => versions.withRange(gone, call!, "^2.0.0")).toThrow("does not call");
  });

  it("need an engine that is not sure when it cannot be read", () => {
    const of = (engine: string) =>
      versions.head({ ...files[0]!.doc!, requires: { engine } }, catalog)?.needs[0];
    expect(of("soon")?.doubt).toContain("cannot be read");
    expect(of(">=1")).toEqual({ name: "engine", least: "1", declared: true });
    expect(of(">=1.0")).toEqual({ name: "engine", least: "1", declared: true });
    expect(of(">=1.1")).toEqual({ name: "engine", least: "2", declared: true });
  });
});
