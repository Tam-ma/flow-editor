/**
 * What became of published versions, read from GitHub's answers. What cannot be told is
 * `unknown`, with the reason: nothing here is a guess.
 */
import type { DeployAnswer } from "./host.ts";

/** The product that each folder of `flows.json` is deployed to, as the environments name it. */
const PRODUCT: Record<string, string> = {
  shared: "desktop",
  local: "desktop",
  lite: "lite",
  brain: "brain",
};
export const PRODUCT_NAME: Record<string, string> = {
  desktop: "Desktop",
  lite: "Lite",
  brain: "Full",
};
export const CHANNELS = ["staging", "production"] as const;
export type Channel = (typeof CHANNELS)[number];

const DEPLOYMENT = "tamma.flow-deployment.v1";
const REPORT = "tamma.flow-deploy-report.v1";

/** A version that was published. */
export interface PublishedVersion {
  folder: string;
  id: string;
  version: string;
}

export interface PullStatus {
  number: number;
  url: string;
  title: string;
  state: "open" | "draft" | "merged" | "closed";
  /** `null` when there are none yet. */
  checks: "running" | "passed" | "failed" | null;
  review: "approved" | "changes" | "needed" | null;
  /** What else keeps it from being merged. */
  blocked: string | null;
  /** The commit of `main` it became. */
  commit: string | null;
}

/** Where a version is in one channel of its product. */
export type Where =
  /** It is the one in use. */
  | { at: "active" }
  /** The product has it not yet, and a deploy is on its way. */
  | { at: "deploying"; why: string }
  | { at: "failed"; why: string }
  /** Not merged, left out, or nothing deployed. */
  | { at: "not-there"; why: string }
  | { at: "unknown"; why: string };

export interface ChannelStatus {
  channel: Channel;
  where: Where;
  /** The version of the flow in use; null when there is none, undefined when that is not known. */
  active: string | null | undefined;
  /** When the last deploy to the channel began, and how it went. */
  last: { at: string; state: "done" | "running" | "failed" } | null;
}

export interface VersionProgress extends PublishedVersion {
  product: string;
  channels: ChannelStatus[];
}

export interface PublishProgress {
  /** Null when the repository has no pull request of that branch. */
  pull: PullStatus | null;
  versions: VersionProgress[];
  /** The deploy run's page. */
  run: string | null;
  /** Nothing more will change by itself. */
  settled: boolean;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined;
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A value that GitHub may give as JSON in a text, or as JSON in a text in a text. */
function unpack(v: unknown): Json | undefined {
  let value = v;
  for (let i = 0; i < 2 && typeof value === "string"; i++) {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return obj(value);
}

export function readPull(answer: unknown): PullStatus | null {
  const p = obj(list(obj(obj(answer)?.pullRequests)?.nodes)[0]);
  const number = p?.number;
  if (!p || typeof number !== "number") return null;
  const state = str(p.state);
  const commit = obj(list(obj(p.commits)?.nodes)[0])?.commit;
  const checks = str(obj(obj(commit)?.statusCheckRollup)?.state);
  const review = str(p.reviewDecision);
  const merge = str(p.mergeStateStatus);
  return {
    number,
    url: str(p.url) ?? "",
    title: str(p.title) ?? "",
    state:
      state === "MERGED" ? "merged" : state === "CLOSED" ? "closed" : p.isDraft ? "draft" : "open",
    checks:
      checks === undefined
        ? null
        : checks === "SUCCESS"
          ? "passed"
          : checks === "FAILURE" || checks === "ERROR"
            ? "failed"
            : "running",
    review:
      review === "APPROVED"
        ? "approved"
        : review === "CHANGES_REQUESTED"
          ? "changes"
          : review === "REVIEW_REQUIRED"
            ? "needed"
            : null,
    blocked:
      merge === "DIRTY"
        ? "it conflicts with main"
        : merge === "BEHIND"
          ? "main has moved: update the branch"
          : null,
    commit: str(obj(p.mergeCommit)?.oid) ?? null,
  };
}

/** One deploy to a channel. */
interface Attempt {
  at: string;
  state: "done" | "running" | "failed";
  /** The versions in use after it, by flow id; undefined when its record cannot be read. */
  active: Json | undefined;
}

/** The deploys to a channel, the newest first, and whether that is all of them. */
function readAttempts(answer: unknown, product: string, channel: Channel) {
  const all = obj(obj(answer)?.[`${product}_${channel}`]);
  if (!all || !Array.isArray(all.nodes)) return null;
  const attempts = all.nodes.map((n): Attempt => {
    const node = obj(n);
    const state = str(obj(node?.latestStatus)?.state);
    const payload = unpack(node?.payload);
    const ours =
      payload?.schema === DEPLOYMENT && payload.target === product && payload.channel === channel;
    return {
      at: str(node?.createdAt) ?? "",
      state:
        state === "SUCCESS"
          ? "done"
          : state === "FAILURE" || state === "ERROR" || state === "INACTIVE"
            ? "failed"
            : "running",
      active: ours ? obj(payload.active) : undefined,
    };
  });
  return { attempts, whole: obj(all.pageInfo)?.hasNextPage === false };
}

/** What the report of a deploy says of a channel. */
function readReport(text: string | null, product: string, channel: Channel): Json | undefined {
  const report = text === null ? undefined : unpack(text);
  if (report?.schema !== REPORT) return undefined;
  return list(report.targets)
    .map(obj)
    .find((t) => t?.target === product && t.channel === channel);
}

/** The version of a flow in use in a channel: that of its newest deploy that worked. */
function activeOf(
  read: ReturnType<typeof readAttempts>,
  id: string,
): { version: string | null } | { why: string } {
  if (!read) return { why: "GitHub's answer has no deploys for it" };
  const done = read.attempts.find((a) => a.state === "done");
  if (!done) {
    return read.whole
      ? { version: null }
      : { why: "no recent deploy worked, and the older ones were not read" };
  }
  if (!done.active) return { why: "the record of the last deploy cannot be read" };
  const version = done.active[id];
  if (version === undefined) return { version: null };
  return typeof version === "string"
    ? { version }
    : { why: "the record of the last deploy cannot be read" };
}

/** What the gateway does after a deploy, which is why a run of Lite takes longer. */
const waits = (product: string) =>
  product === "lite" ? ", which ends once the gateway has read the new versions" : "";

function whereOf(
  v: PublishedVersion,
  product: string,
  channel: Channel,
  active: ReturnType<typeof activeOf>,
  attempts: ReturnType<typeof readAttempts>,
  pull: PullStatus | null,
  deploy: DeployAnswer | null,
): Where {
  if ("version" in active && active.version === v.version) return { at: "active" };
  if (!pull) return { at: "unknown", why: "its pull request was not found" };
  if (pull.state === "closed") return { at: "not-there", why: "its pull request was closed" };
  if (pull.state !== "merged") return { at: "not-there", why: "it is not merged yet" };
  const run = deploy?.run;
  if (!run) return { at: "deploying", why: "its deploy has not started yet" };
  if (run.status !== "completed") {
    return { at: "deploying", why: `the deploy is running${waits(product)}` };
  }
  const said = readReport(deploy.report, product, channel);
  const reason = str(said?.reason);
  switch (said?.status) {
    case "failed":
      return { at: "failed", why: reason ?? "the deploy failed" };
    case "skipped":
      return { at: "not-there", why: reason ?? "the deploy left it out" };
    case "deployed":
    case "unchanged": {
      const then = obj(said.active)?.[v.id];
      if ("version" in active && active.version !== null && then === v.version) {
        return { at: "not-there", why: `${active.version} took its place` };
      }
      return { at: "unknown", why: "its deploy worked, and the record names another version" };
    }
  }
  if (attempts?.attempts[0]?.state === "running") {
    return { at: "deploying", why: "another deploy is running" };
  }
  return run.conclusion === "success"
    ? { at: "unknown", why: "the report of its deploy is not there" }
    : { at: "failed", why: `its deploy ended as ${run.conclusion ?? "unknown"}, with no report` };
}

/** Puts GitHub's answers together. `deploy` is null when it was not asked for. */
export function readProgress(
  versions: readonly PublishedVersion[],
  answer: unknown,
  deploy: DeployAnswer | null,
): PublishProgress {
  const pull = readPull(answer);
  const out = versions.map((v): VersionProgress => {
    const product = PRODUCT[v.folder] ?? v.folder;
    const channels = CHANNELS.map((channel): ChannelStatus => {
      const attempts = readAttempts(answer, product, channel);
      const active = activeOf(attempts, v.id);
      const last = attempts?.attempts[0];
      return {
        channel,
        where: whereOf(v, product, channel, active, attempts, pull, deploy),
        active: "version" in active ? active.version : undefined,
        last: last ? { at: last.at, state: last.state } : null,
      };
    });
    return { ...v, product, channels };
  });
  const waiting = out.some((v) => v.channels.some((c) => c.where.at === "deploying"));
  return {
    pull,
    versions: out,
    run: deploy?.run?.html_url ?? null,
    settled: pull === null || pull.state === "closed" || (pull.state === "merged" && !waiting),
  };
}
