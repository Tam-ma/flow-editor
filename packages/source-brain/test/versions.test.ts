import { validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  type BrainFlow,
  brainBump,
  brainSatisfies,
  checkFlowSet,
  parseBrainRange,
  parseBrainVersion,
  publishedHash,
  validateFlows,
} from "../src/index.ts";
import {
  adapter,
  brief,
  build,
  build11,
  catalog,
  changed,
  route,
  sampleCheck,
  sha256 as sha,
  step,
} from "./helpers.ts";

const doc = (source: string) => JSON.parse(source) as BrainFlow;
const at = (version: string, n: number, change: (d: BrainFlow) => void = () => {}, from = build) =>
  changed(from, (d) => {
    d.customProperties["tamma:flowVersion"] = version;
    d.version = n;
    change(d);
  });
const bump = (change: (d: BrainFlow) => void) => brainBump(doc(build), changed(build, change));

describe("versions and ranges", () => {
  it("reads major.minor.patch alone, with at most nine digits each", () => {
    for (const v of ["1.0.0", "10.20.30", "0.0.0", "999999999.0.0"])
      expect(parseBrainVersion(v)).not.toBeNull();
    for (const v of ["01.0.0", "1.0", "1.0.0-beta", "v1.0.0", "", "1.0.1234567890", 1])
      expect(parseBrainVersion(v)).toBeNull();
  });

  it.each([
    ["^1.2.0", "1.2.0", true],
    ["^1.2.0", "1.9.3", true],
    ["^1.2.0", "1.1.9", false],
    ["^1.2.0", "2.0.0", false],
    ["^0.1.0", "0.9.0", true],
    ["~1.2.0", "1.2.7", true],
    ["~1.2.0", "1.3.0", false],
    ["1.2.0", "1.2.0", true],
    ["1.2.0", "1.2.1", false],
  ])("%s takes %s: %s", (range, version, yes) => {
    expect(brainSatisfies(version, range)).toBe(yes);
  });

  it("refuses any other range", () => {
    for (const r of ["latest", ">=1.0.0", "1.x", "^1", "", "^ 1.0.0"])
      expect(parseBrainRange(r)).toBeNull();
  });
});

describe("the bump a change needs", () => {
  it("is none for the same content, whatever the key order and version", () => {
    const { root, ...rest } = at("7.0.0", 9);
    expect(brainBump(doc(build), { root, ...rest, $schema: "elsewhere" } as BrainFlow)).toEqual({
      bump: "none",
      reasons: [],
    });
  });

  it("is a patch for values, wiring, names and layout", () => {
    expect(
      bump((d) => {
        (step(d, "Begin").maxSteps as { expression: { value: unknown } }).expression.value = 9;
      }).bump,
    ).toBe("patch");
    expect(
      bump((d) => {
        route(d, "RunTask", "Failed").target.activity = "AskPerson";
      }).bump,
    ).toBe("patch");
    expect(
      bump((d) => {
        step(d, "End").metadata = { designer: { position: { x: 1, y: 2 } } };
      }).bump,
    ).toBe("patch");
  });

  it("is minor for a new step, input, output or outcome, other pools, pins or a higher engine", () => {
    expect(brainBump(doc(build), doc(build11)).bump).toBe("minor");
    for (const change of [
      (d: BrainFlow) => {
        d.inputs = [{ name: "a", type: "String" }];
      },
      (d: BrainFlow) => {
        d.outputs = [{ name: "a", type: "String" }];
      },
      (d: BrainFlow) => {
        d.outcomes = ["Shipped"];
      },
      (d: BrainFlow) => {
        d.customProperties["tamma:pools"] = ["desktop", "saas"];
      },
      (d: BrainFlow) => {
        d.requires.flows = { "sample-check": "^1.0.1" };
      },
      (d: BrainFlow) => {
        d.requires.engine = ">=2";
      },
    ]) {
      expect(bump(change).bump, String(change)).toBe("minor");
    }
  });

  it("is major for a removed or changed step, input, output or outcome", () => {
    expect(brainBump(doc(build11), doc(build))).toMatchObject({
      bump: "major",
      reasons: ["step 'Summarise' removed"],
    });
    expect(
      bump((d) => {
        step(d, "Report").type = "Sample.SummaryActivity";
      }).bump,
    ).toBe("major");
    const typed = changed(build, (d) => {
      d.inputs = [{ name: "a", type: "String" }];
    });
    const retyped = changed(build, (d) => {
      d.inputs = [{ name: "a", type: "Int32" }];
    });
    expect(brainBump(typed, retyped).bump).toBe("major");
  });

  it("is a patch for a lower engine", () => {
    const high = changed(build, (d) => {
      d.requires.engine = ">=2";
    });
    expect(brainBump(high, doc(build)).bump).toBe("patch");
  });

  it("is a patch for a rollback with that version's content, and not for a claimed one", () => {
    const back = at("1.1.1", 3, (d) => {
      d.customProperties["tamma:rollbackOf"] = "1.0.0";
    });
    expect(brainBump(doc(build11), back, [doc(build)])).toEqual({
      bump: "patch",
      reasons: ["rollback to 1.0.0"],
    });
    const fake = structuredClone(back);
    fake.name = "Other";
    expect(brainBump(doc(build11), fake, [doc(build)]).bump).toBe("major");
    expect(brainBump(doc(build11), back, []).bump).toBe("major");
  });
});

describe("numbers in a comparison", () => {
  const set = (n: string) =>
    adapter.parse(build.replace('"customProperties": {', `"customProperties": { "other": ${n},`))
      .doc as BrainFlow;

  it.each([
    ["0.7", "0.70"],
    ["100", "1e2"],
    ["1e2", "1E2"],
    ["0", "-0"],
  ])("are as written: %s is not %s", (one, other) => {
    expect(brainBump(set(one), set(other)).bump).toBe("patch");
    const back = set(other);
    back.customProperties["tamma:rollbackOf"] = "1.0.0";
    expect(brainBump(doc(build11), back, [set(one)]).bump).toBe("major");
    expect(brainBump(doc(build11), back, [set(other)]).bump).toBe("patch");
  });
});

describe("a set of flow files", () => {
  const entry = (source: string | BrainFlow) =>
    typeof source === "string"
      ? { doc: doc(source), text: source }
      : { doc: source, text: `${JSON.stringify(source, null, 2)}\n` };
  const codes = (r: ReturnType<typeof checkFlowSet>) =>
    r.map((f) => `${f.file ?? "-"} ${f.code}${f.severity === "warning" ? " (warning)" : ""}`);

  it("takes a history where each version rises by enough", () => {
    expect(checkFlowSet([entry(build11), entry(build), entry(sampleCheck)])).toEqual([]);
  });

  it("wants a larger bump, and says which and why", () => {
    const r = checkFlowSet([entry(build), entry(at("1.0.1", 2, () => {}, build11))]);
    expect(codes(r)).toEqual(["1 bump-too-small"]);
    expect(r[0]?.message).toMatch(/1\.0\.0 -> 1\.0\.1: needs version 1\.1\.0 or higher.*Summarise/);
  });

  it("refuses a new version with nothing new", () => {
    expect(codes(checkFlowSet([entry(build), entry(at("1.0.1", 2))]))).toEqual(["1 needless-bump"]);
  });

  it("wants Elsa's own version to be the place in the history", () => {
    const r = checkFlowSet([entry(build), entry(at("1.1.0", 5, () => {}, build11))], {
      complete: true,
    });
    expect(codes(r)).toEqual(["1 history-position"]);
    expect(r[0]).toMatchObject({ pointer: "/version" });
    expect(r[0]?.message).toMatch(/must be 2/);
  });

  it("only wants it to rise when versions may be missing", () => {
    const later = entry(at("1.1.0", 5, () => {}, build11));
    expect(checkFlowSet([entry(build), later])).toEqual([]);
    expect(codes(checkFlowSet([entry(build), entry(at("1.1.0", 1, () => {}, build11))]))).toEqual([
      "1 history-position",
    ]);
  });

  it("refuses one version in two files", () => {
    expect(codes(checkFlowSet([entry(build), entry(build)]))).toEqual(["1 duplicate"]);
  });

  it("holds a published version to its bytes, but for line endings and a byte-order mark", () => {
    const published = [entry(build)];
    const crlf = { doc: doc(build), text: `\uFEFF${build.replaceAll("\n", "\r\n")}` };
    expect(checkFlowSet([crlf], { published })).toEqual([]);
    const spaced = { doc: doc(build), text: build.replace("{\n", "{ \n") };
    expect(codes(checkFlowSet([spaced], { published }))).toEqual(["0 mutated"]);
  });

  it("does not hold a published version to the version rules again", () => {
    const odd = entry(at("1.0.1", 9));
    expect(checkFlowSet([entry(build), odd], { published: [entry(build), odd] })).toEqual([]);
  });

  it("wants a new version to be newer than every published one", () => {
    const fix = entry(
      at("1.0.1", 2, (d) => {
        d.name = "Fixed";
      }),
    );
    expect(codes(checkFlowSet([fix], { published: [entry(build), entry(build11)] }))).toContain(
      "0 older-than-published",
    );
  });

  it("compares with versions that are there but were not given", () => {
    const r = checkFlowSet([entry(at("1.0.1", 2, () => {}, build11))], { others: [entry(build)] });
    expect(codes(r)).toEqual(["0 bump-too-small"]);
  });

  describe("with Tamma's lock", () => {
    const lock = (entries: Record<string, string>) => ({ entries, hash: publishedHash(sha) });

    it("holds each locked version to its hash", () => {
      const entries = { "sample-build@1.0.0": sha(build) };
      expect(checkFlowSet([entry(build)], { lock: lock(entries) })).toEqual([]);
      const r = checkFlowSet(
        [
          entry(
            at("1.0.0", 1, (d) => {
              d.name = "New";
            }),
          ),
        ],
        {
          lock: lock(entries),
        },
      );
      expect(codes(r)).toEqual(["0 mutated"]);
    });

    it("says that a version is not in the lock yet", () => {
      const r = checkFlowSet([entry(build), entry(build11)], {
        lock: lock({ "sample-build@1.0.0": sha(build) }),
      });
      expect(codes(r)).toEqual(["1 not-locked"]);
      expect(r[0]?.message).toContain("TAMMA_UPDATE_BRAIN_FLOWS");
      // Without a lock (the flows repository has none) there is nothing to be missing from.
      expect(checkFlowSet([entry(build), entry(build11)], { published: [entry(build)] })).toEqual(
        [],
      );
    });

    it("holds the files to the revision and to the lock, each on its own", () => {
      const between = entry(at("1.0.1", 2, (d) => void Object.assign(d, { name: "Other" })));
      const top = entry(changed(build11, (d) => void Object.assign(d, { version: 3 })));
      const [first, hashes] = [entry(build), { "sample-build@1.0.0": sha(build) }];
      const all = {
        ...hashes,
        "sample-build@1.0.1": sha(between.text),
        "sample-build@1.1.0": sha(top.text),
      };
      const published = [first, top];
      const files = [first, between, top];
      // A version put between two published ones, which the lock already has.
      const inserted = checkFlowSet(files, { published, lock: lock(all), complete: true });
      expect(codes(inserted)).toEqual(["1 older-than-published"]);
      // The right text by the revision, and another hash in the lock.
      const wrong = { ...all, "sample-build@1.1.0": "0".repeat(64) };
      const hash = checkFlowSet([first, top], {
        published,
        lock: lock({ ...hashes, "sample-build@1.1.0": wrong["sample-build@1.1.0"] }),
      });
      expect(codes(hash)).toEqual(["1 mutated"]);
      expect(hash[0]?.message).toContain("published.lock.json");
      // At the revision, and no longer in the lock.
      expect(codes(checkFlowSet([first, top], { published, lock: lock(hashes) }))).toEqual([
        "1 not-locked",
      ]);
      // Another text than the revision's, with a lock that was changed along with it.
      const changedToo = checkFlowSet([between], {
        published: [entry(at("1.0.1", 2))],
        lock: lock({ "sample-build@1.0.1": sha(between.text) }),
      });
      expect(codes(changedToo)).toEqual(["0 mutated"]);
    });

    it("holds locked versions to the history rules, as Tamma's test does", () => {
      const second = entry(at("1.0.1", 5, (d) => void Object.assign(d, { name: "Other" })));
      const r = checkFlowSet([entry(build), second], {
        published: [entry(build), second],
        lock: lock({
          "sample-build@1.0.0": sha(build),
          "sample-build@1.0.1": sha(second.text),
        }),
        complete: true,
      });
      expect(codes(r)).toEqual(["1 history-position"]);
    });

    it("reports a locked version whose file is gone, when every file is known", () => {
      const entries = { "sample-build@1.0.0": sha(build), "sample-gone@1.0.0": "00" };
      expect(checkFlowSet([entry(build)], { lock: lock(entries) })).toEqual([]);
      const r = checkFlowSet([entry(build)], { lock: lock(entries), complete: true });
      expect(codes(r)).toEqual(["- removed"]);
      expect(r[0]?.message).toMatch(/sample-gone@1\.0\.0/);
    });
  });

  it("says when a rollback is none", () => {
    const back = at("2.0.0", 3, (d) => {
      d.customProperties["tamma:rollbackOf"] = "1.0.0";
      d.name = "Other";
    });
    const r = checkFlowSet([entry(build), entry(build11), entry(back)]);
    expect(codes(r)).toEqual(["2 not-a-rollback (warning)"]);
  });
});

describe("the version rules in the editor", () => {
  const shippedIssues = (d: BrainFlow) =>
    validateText(adapter, `${JSON.stringify(d, null, 2)}\n`, { catalog, shipped: build }).issues;

  it("reports the bump at the version", () => {
    expect(validateText(adapter, build, { catalog, shipped: build }).issues).toEqual([]);
    const found = shippedIssues(
      changed(build, (d) => {
        d.name = "Other";
      }),
    );
    expect(brief(found)).toEqual(["error version-bump /customProperties/tamma:flowVersion"]);
    expect(found[0]?.message).toMatch(/needs version 1\.0\.1 or higher/);
    expect(
      shippedIssues(
        at("1.0.1", 2, (d) => {
          d.name = "Other";
        }),
      ),
    ).toEqual([]);
    expect(adapter.requiredBump?.(doc(build), doc(build11), catalog).bump).toBe("minor");
  });
});

describe("validateFlows", () => {
  it("checks files together, and knows every version there for sub-flow ranges", () => {
    const r = validateFlows(
      [{ text: build }, { text: build11 }],
      { catalog },
      {
        others: [{ text: sampleCheck }],
      },
    );
    expect(r.files).toEqual([[], []]);
    expect(r.other).toEqual([]);
    const alone = validateFlows([{ text: build }], { catalog });
    expect(brief(alone.files[0] ?? [])).toEqual(["error unknown-flow /root/activities/9"]);
  });

  it("puts version findings on their file, with a line", () => {
    const small = `${JSON.stringify(
      at("1.0.1", 2, () => {}, build11),
      null,
      2,
    )}\n`;
    const r = validateFlows(
      [{ text: build }, { text: small }],
      { catalog },
      {
        others: [{ text: sampleCheck }],
      },
    );
    expect(r.files[0]).toEqual([]);
    expect(r.files[1]).toHaveLength(1);
    expect(r.files[1]?.[0]).toMatchObject({ code: "version-bump", line: 14 });
  });

  it("reports a file that is not JSON and goes on", () => {
    const r = validateFlows([{ text: "{" }, { text: sampleCheck }], { catalog });
    expect(r.files[0]?.[0]?.code).toBe("parse");
    expect(r.files[1]).toEqual([]);
  });
});
