import { describe, expect, it } from "vitest";
import type { DeployAnswer } from "../src/publish/host.ts";
import { readProgress } from "../src/publish/progress.ts";

const COMMIT = "c".repeat(40);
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
  ...more,
});
const merged = pull({ state: "MERGED", mergeCommit: { oid: COMMIT } });

const deployment = (
  target: string,
  channel: string,
  active: object | null,
  state = "SUCCESS",
  more: object = {},
) => ({
  createdAt: "2026-12-20T10:00:00Z",
  payload: JSON.stringify(
    JSON.stringify({ schema: "tamma.flow-deployment.v1", target, channel, active, ...more }),
  ),
  latestStatus: state === "" ? null : { state },
});
const page = (nodes: object[], hasNextPage = false) => ({ pageInfo: { hasNextPage }, nodes });
const answer = (p: object | null, lite: object[], more = false) => ({
  pullRequests: { nodes: p ? [p] : [] },
  lite_staging: page(lite, more),
  lite_production: page([]),
});
const VERSION = { folder: "lite", id: "sample-pack", version: "1.1.1" };
const run = (status: string, conclusion: string | null, report?: object): DeployAnswer => ({
  run: { status, conclusion, html_url: "https://github.com/x" },
  report: report ? JSON.stringify(report) : null,
});
const report = (status: string, reason: string | null, active: object = {}) => ({
  schema: "tamma.flow-deploy-report.v1",
  targets: [
    { target: "lite", channel: "staging", status, reason, active },
    { target: "brain", channel: "staging", status: "failed", reason: "not ours" },
  ],
});
const staging = (a: unknown, d: DeployAnswer | null = null) => {
  const p = readProgress([VERSION], a, d);
  return { ...p.versions[0]!.channels[0]!, settled: p.settled };
};

describe("the pull request", () => {
  it("says how far it is", () => {
    const read = (more: object) => readProgress([VERSION], answer(pull(more), []), null).pull;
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
    expect(readProgress([VERSION], answer(null, []), null).pull).toBe(null);
  });
});

describe("where a version is", () => {
  it("is in use when the newest deploy that worked says so, whatever came after it", () => {
    const ours = deployment("lite", "staging", { "sample-pack": "1.1.1" });
    const failed = deployment("lite", "staging", { "sample-pack": "1.2.0" }, "FAILURE");
    const s = staging(answer(merged, [failed, ours]));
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
    });
    expect(where("skipped", "staging failed")).toEqual({ at: "not-there", why: "staging failed" });
    const newer = deployment("lite", "staging", { "sample-pack": "1.2.0" });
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

  it("is not known when nothing says so", () => {
    const at = (lite: object[], d: DeployAnswer, more = false) =>
      staging(answer(merged, lite, more), d);
    const done = run("completed", "success");
    expect(at([], done).where.at).toBe("unknown");
    expect(at([], run("completed", "failure")).where.at).toBe("failed");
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
    expect(readProgress([VERSION], {}, null).versions[0]!.channels[0]!.active).toBe(undefined);
  });

  it("is told for each product by its own deploys", () => {
    const p = readProgress(
      [VERSION, { folder: "shared", id: "sample.one", version: "1.0.0" }],
      {
        ...answer(merged, [deployment("lite", "staging", { "sample-pack": "1.1.1" })]),
        desktop_staging: page([deployment("desktop", "staging", { "sample.one": "1.0.0" })]),
        desktop_production: page([deployment("desktop", "production", {}, "")]),
      },
      run("in_progress", null),
    );
    expect(p.versions.map((v) => [v.product, v.channels[0]!.where.at])).toEqual([
      ["lite", "active"],
      ["desktop", "active"],
    ]);
    expect(p.versions[1]!.channels[1]).toMatchObject({
      last: { state: "running" },
      where: { at: "deploying" },
    });
  });
});
