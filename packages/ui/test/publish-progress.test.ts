import { describe, expect, it } from "vitest";
import type { DeployAnswer } from "../src/publish/host.ts";
import { type Deploys, readProgress, runToAsk } from "../src/publish/progress.ts";

const COMMIT = "c".repeat(40);
const LATER = "d".repeat(40);
const FILE = "lite/sample-pack/1.1.1.json";
const files = (...paths: string[]) => ({
  nodes: paths.map((path) => ({ path })),
  pageInfo: { hasNextPage: false },
});
const pull = (more: object = {}) => ({
  number: 7,
  url: "https://github.com/Tam-ma/flows/pull/7",
  title: "lite/sample-pack@1.1.1: folds",
  state: "OPEN",
  isDraft: false,
  mergeStateStatus: "BLOCKED",
  reviewDecision: null,
  mergeCommit: null,
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING" } } }] },
  files: files(FILE),
  ...more,
});
const merged = pull({
  state: "MERGED",
  mergedAt: "2026-12-20T09:00:00Z",
  mergeCommit: { oid: COMMIT },
});

const deployment = (
  target: string,
  channel: string,
  active: object | null,
  state = "SUCCESS",
  more: object = {},
  commitOid = COMMIT,
) => ({
  createdAt: "2026-12-20T10:00:00Z",
  commitOid,
  payload: JSON.stringify(
    JSON.stringify({
      schema: "tamma.flow-deployment.v1",
      run_id: commitOid === COMMIT ? 1 : 2,
      run_attempt: 1,
      target,
      channel,
      active,
      ...more,
    }),
  ),
  latestStatus: state === "" ? null : { state },
});
const page = (nodes: object[], hasNextPage = false) => ({ pageInfo: { hasNextPage }, nodes });
const answer = (p: object | null, lite: object[], more = false) => ({
  pullRequests: { nodes: p ? [p] : [] },
  lite_staging: page(lite, more),
  lite_production: page([]),
});
const VERSION = { folder: "lite", id: "sample-pack", version: "1.1.1", file: FILE };
const run = (status: string, conclusion: string | null, report?: object, id = 1): DeployAnswer => ({
  run: { id, run_attempt: 1, status, conclusion, html_url: "https://github.com/x" },
  report: report ? JSON.stringify(report) : null,
});
/** Ten minutes after the merge. */
const NOW = Date.parse("2026-12-20T09:10:00Z");
const done = run("completed", "success");
const report = (status: string, reason: string | null, active: object = {}) => ({
  schema: "tamma.flow-deploy-report.v1",
  targets: [
    { target: "lite", channel: "staging", status, reason, active },
    { target: "brain", channel: "staging", status: "failed", reason: "not ours" },
  ],
});
const none: Deploys = new Map();
const of = (d: DeployAnswer | null, later?: DeployAnswer): Deploys =>
  new Map([...(d ? ([[COMMIT, d]] as const) : []), ...(later ? ([[LATER, later]] as const) : [])]);
const staging = (a: unknown, d: DeployAnswer | null = null, later?: DeployAnswer, now = NOW) => {
  const p = readProgress([VERSION], a, of(d, later), now);
  return { ...p.versions[0]!.channels[0]!, settled: p.settled };
};

describe("the pull request", () => {
  it("says how far it is", () => {
    const read = (more: object) => readProgress([VERSION], answer(pull(more), []), none).pull;
    expect(read({})).toMatchObject({ number: 7, state: "open", checks: "running", review: null });
    expect(read({ isDraft: true })?.state).toBe("draft");
    expect(read({ state: "CLOSED" })?.state).toBe("closed");
    const rollup = (state: string) => ({
      commits: { nodes: [{ commit: { statusCheckRollup: { state } } }] },
    });
    expect(read(rollup("SUCCESS"))?.checks).toBe("passed");
    expect(read(rollup("FAILURE"))?.checks).toBe("failed");
    expect(read({ commits: { nodes: [{ commit: { statusCheckRollup: null } }] } })?.checks).toBe(
      null,
    );
    expect(read({ reviewDecision: "APPROVED" })?.review).toBe("approved");
    expect(read({ reviewDecision: "CHANGES_REQUESTED" })?.review).toBe("changes");
    expect(read({ mergeStateStatus: "DIRTY" })?.blocked).toContain("conflicts");
    expect(read({ mergeStateStatus: "BEHIND" })?.blocked).toContain("main has moved");
    expect(readProgress([VERSION], answer(null, []), none).pull).toBe(null);
  });

  it("is the one with the file, whatever its branch is called", () => {
    const read = (a: object) => readProgress([VERSION], a, none);
    const open = (...all: object[]) => ({ open: { nodes: all } });
    // It went along with another flow.
    const other = pull({ number: 8, files: files("lite/other-pack/1.0.0.json", FILE) });
    expect(
      read({ ...answer(null, []), ...open(pull({ files: files("x") }), other) }),
    ).toMatchObject({ pull: { number: 8 }, others: [{ number: 7 }, { number: 8 }] });
    // Its branch may hold something else.
    expect(read(answer(pull({ files: files("lite/other-pack/1.0.0.json") }), [])).pull).toBe(null);
    // What put the file on main counts for more than a branch of the name.
    const history = (nodes: object[]) => ({
      main: { history: { nodes: [{ oid: LATER, associatedPullRequests: { nodes } }] } },
    });
    const was = pull({ number: 3, state: "MERGED", mergeCommit: { oid: COMMIT } });
    expect(read({ ...answer(pull(), []), ...history([was]) }).pull).toMatchObject({
      number: 3,
      commit: COMMIT,
    });
    // It came without one.
    expect(runToAsk([VERSION], { ...answer(null, []), ...history([]) }, none)).toBe(LATER);
  });

  it("says nothing of a version it does not have", () => {
    const other = { ...VERSION, id: "other-pack", file: "lite/other-pack/1.0.0.json" };
    const p = readProgress([VERSION, other], answer(merged, []), of(run("queued", null)), NOW);
    expect(p.versions.map((v) => v.channels[0]!.where.at)).toEqual(["deploying", "unknown"]);
  });
});

describe("where a version is", () => {
  it("is in use when the newest deploy that worked says so, whatever came after it", () => {
    const ours = deployment("lite", "staging", { "sample-pack": "1.1.1" });
    const failed = deployment("lite", "staging", { "sample-pack": "1.2.0" }, "FAILURE");
    const s = staging(answer(merged, [failed, ours]), done);
    expect(s).toMatchObject({ active: "1.1.1", where: { at: "active" } });
    expect(s.last?.state).toBe("failed");
  });

  it("is not there before the merge, and the one in use is still named", () => {
    const old = deployment("lite", "staging", { "sample-pack": "1.1.0" });
    expect(staging(answer(pull(), [old]))).toMatchObject({
      active: "1.1.0",
      where: { at: "not-there", why: "it is not merged yet" },
      settled: false,
    });
    expect(staging(answer(pull({ state: "CLOSED" }), [old])).settled).toBe(true);
    // Without its pull request nobody can say.
    expect(staging(answer(null, [old])).where.at).toBe("unknown");
    // A record that names what main does not have is no proof either.
    const ours = deployment("lite", "staging", { "sample-pack": "1.1.1" });
    expect(staging(answer(pull(), [ours])).where.at).toBe("unknown");
  });

  it("is in use in Lite only once the run has ended, with its wait for the gateway", () => {
    const ours = deployment("lite", "staging", { "sample-pack": "1.1.1" });
    const a = answer(merged, [ours]);
    expect(staging(a, run("in_progress", null))).toMatchObject({
      active: "1.1.1",
      where: { at: "deploying", run: 1 },
      settled: false,
    });
    expect(staging(a, done)).toMatchObject({ where: { at: "active" }, settled: true });
    // It ended badly after the store had the version: the wait may be what failed.
    expect(staging(a, run("completed", "failure")).where).toMatchObject({ at: "unknown", run: 1 });
    expect(staging(a, null).where.at).not.toBe("active");
    // A later deploy has it too, and ended well.
    const later = deployment("lite", "staging", { "sample-pack": "1.1.1" }, "SUCCESS", {}, LATER);
    const b = answer(merged, [later, ours]);
    const bad = run("completed", "failure");
    expect(runToAsk([VERSION], b, of(bad))).toBe(LATER);
    expect(staging(b, bad, run("completed", "success", undefined, 2)).where.at).toBe("active");
    // Another run of that commit says nothing about the record.
    expect(staging(b, bad, run("completed", "success", undefined, 9)).where.at).toBe("unknown");
    // The run of the merge ended well, and a later deploy is the one that puts it there: only that
    // deploy's run says whether the gateway has read it.
    expect(runToAsk([VERSION], b, of(done))).toBe(LATER);
    expect(staging(b, done).where.at).not.toBe("active");
    expect(staging(b, done, run("completed", "failure", undefined, 2)).where.at).toBe("unknown");
    expect(staging(b, done, run("completed", "success", undefined, 2)).where.at).toBe("active");
  });

  it("is being deployed until the run has ended, also while it waits for the gateway", () => {
    const old = deployment("lite", "staging", { "sample-pack": "1.1.0" });
    const a = answer(merged, [old]);
    for (const d of [null, { run: null, report: null }, run("queued", null)]) {
      expect(staging(a, d)).toMatchObject({ where: { at: "deploying" }, settled: false });
    }
    const s = staging(a, run("in_progress", null));
    expect(s.where).toEqual({
      at: "deploying",
      why: "the deploy is running, which ends once the gateway has read the new versions",
      run: 1,
    });
    // A run starts within minutes, or not at all.
    const none = { run: null, report: null };
    expect(staging(a, none, undefined, NOW + 3600_000)).toMatchObject({
      where: { at: "unknown" },
      settled: true,
    });
  });

  it("says what the report says", () => {
    const old = deployment("lite", "staging", { "sample-pack": "1.1.0" });
    const a = answer(merged, [old]);
    const where = (status: string, reason: string | null) =>
      staging(a, run("completed", "failure", report(status, reason))).where;
    expect(where("failed", "the store did not answer")).toEqual({
      at: "failed",
      why: "the store did not answer",
      run: 1,
    });
    expect(where("skipped", "staging failed")).toMatchObject({
      at: "not-there",
      why: "staging failed",
    });
    const newer = deployment("lite", "staging", { "sample-pack": "1.2.0" }, "SUCCESS", {}, LATER);
    expect(
      staging(
        answer(merged, [newer]),
        run("completed", "success", report("deployed", null, { "sample-pack": "1.1.1" })),
      ),
    ).toMatchObject({
      active: "1.2.0",
      where: { at: "not-there", why: "1.2.0 took its place" },
      settled: true,
    });
  });

  it("is not known when the report and the record of deploys say different things", () => {
    const old = deployment("lite", "staging", { "sample-pack": "1.1.0" });
    const at = (record: object, active: object) =>
      staging(
        answer(merged, [record]),
        run("completed", "success", report("deployed", null, active)),
      ).where;
    // An older version does not take the place of a newer one.
    expect(at(old, { "sample-pack": "1.1.1" })).toMatchObject({ at: "unknown", run: 1 });
    // The same deploy cannot have left both.
    const same = deployment("lite", "staging", { "sample-pack": "1.2.0" });
    expect(at(same, { "sample-pack": "1.1.1" })).toMatchObject({ at: "unknown", run: 1 });
    expect(at(old, { "sample-pack": "1.1.0" }).at).toBe("unknown");
  });

  it("is not known when nothing says so", () => {
    const at = (lite: object[], d: DeployAnswer, more = false) =>
      staging(answer(merged, lite, more), d);
    expect(at([], done).where.at).toBe("unknown");
    // It failed, and nothing says for whom.
    expect(at([], run("completed", "failure")).where).toMatchObject({ at: "unknown", run: 1 });
    // Another kind of report is no report.
    const other = { ...report("failed", null), schema: "tamma.flow-deploy-report.v2" };
    expect(at([], run("completed", "success", other)).where.at).toBe("unknown");
    // A record that cannot be read, or is another channel's.
    for (const bad of [
      deployment("lite", "staging", null),
      deployment("lite", "production", { "sample-pack": "1.1.1" }),
      deployment("lite", "staging", { "sample-pack": "1.1.1" }, "SUCCESS", { schema: "v2" }),
      deployment("lite", "staging", { "sample-pack": 2 }),
      { ...deployment("lite", "staging", {}), payload: "{" },
    ]) {
      expect(at([bad], done)).toMatchObject({ active: undefined, where: { at: "unknown" } });
    }
    // The one that worked may be older than those read.
    const failed = deployment("lite", "staging", {}, "FAILURE");
    expect(at([failed], done, true).active).toBe(undefined);
    expect(at([failed], done).active).toBe(null);
    expect(readProgress([VERSION], {}, none).versions[0]!.channels[0]!.active).toBe(undefined);
  });

  it("is told for each product by its own deploys", () => {
    const file = "shared/sample.one/1.0.0.json";
    const p = readProgress(
      [VERSION, { folder: "shared", id: "sample.one", version: "1.0.0", file }],
      {
        ...answer(pull({ ...merged, files: files(FILE, file) }), [
          deployment("lite", "staging", { "sample-pack": "1.1.1" }),
        ]),
        desktop_staging: page([deployment("desktop", "staging", { "sample.one": "1.0.0" })]),
        desktop_production: page([deployment("desktop", "production", {}, "")]),
      },
      of(run("in_progress", null)),
      NOW,
    );
    expect(p.versions.map((v) => [v.product, v.channels[0]!.where.at])).toEqual([
      ["lite", "deploying"],
      ["desktop", "active"],
    ]);
    expect(p.versions[1]!.channels[1]).toMatchObject({
      last: { state: "running" },
      where: { at: "deploying" },
    });
  });
});

describe("the run of a deploy", () => {
  it("is the one of that very attempt: another attempt at the same commit says nothing of it", () => {
    const again = deployment("lite", "staging", { "sample-pack": "1.1.1" }, "SUCCESS", {
      run_attempt: 2,
    });
    const a = answer(merged, [again]);
    // The first attempt of that run ended well; the second, which put it there, is not known.
    expect(staging(a, done).where.at).not.toBe("active");
    const second = run("completed", "success");
    second.run = { ...second.run!, run_attempt: 2 };
    expect(staging(a, second).where.at).toBe("active");
  });
});
