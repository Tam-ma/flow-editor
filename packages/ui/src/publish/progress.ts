/**
 * What became of published versions, read from GitHub's answers. What cannot be told is
 * `unknown`, with the reason: nothing here is a guess.
 */
import { compareSemver } from "../host.ts";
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
  brain: "Brain",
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
  /** Its path in the flows repository. */
  file: string;
}

/** The deploy runs that were asked for, each by the commit of `main` it deployed. */
export type Deploys = ReadonlyMap<string, DeployAnswer>;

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
  mergedAt: string | null;
  files: string[];
}

/** Where a version is in one channel of its product. */
export type Where =
  /** It is the one in use. */
  | { at: "active" }
  /**
   * `deploying`: the product has it not yet, and a deploy is on its way. `not-there`: not merged,
   * left out, or replaced. `run` is the deploy run that says so.
   */
  | { at: "deploying" | "failed" | "not-there" | "unknown"; why: string; run?: number };

export interface ChannelStatus {
  channel: Channel;
  where: Where;
  /** The version of the flow in use; null when there is none, undefined when that is not known. */
  active: string | null | undefined;
  /** When the last deploy to the channel began, and how it went. */
  last: { at: string; state: "done" | "running" | "failed" } | null;
}

/**
 * Whether the product reads what is deployed to it, in production, as `flows.json` on `main` of the
 * flows repository says now; `reads` is null when that is not known. `note` is that file's own
 * sentence of why it does not.
 */
export interface Use {
  reads: boolean | null;
  note: string | null;
}

/** What is so today, for a target of `flows.json` that does not say yet. Only here. */
const READ_BY_PRODUCT: Record<string, boolean> = { lite: true, desktop: false, brain: false };

/** What `flows.json`, as the answer has it from `main`, says of a product. */
function useOf(answer: unknown, product: string): Use {
  const unknown = { reads: null, note: null };
  const text = str(obj(obj(answer)?.index)?.text);
  let index: Json | undefined;
  try {
    index = text === undefined ? undefined : obj(JSON.parse(text));
  } catch {
    return unknown;
  }
  const target = obj(obj(index?.targets)?.[product]);
  if (!target) return unknown;
  if (!("read_by_product" in target)) {
    const reads = READ_BY_PRODUCT[product];
    return reads === undefined ? unknown : { reads, note: null };
  }
  const { read_by_product: reads, note } = target;
  if (reads === true && note === null) return { reads, note };
  if (reads === false && typeof note === "string" && note.trim()) return { reads, note };
  return unknown;
}

export interface VersionProgress extends PublishedVersion {
  product: string;
  channels: ChannelStatus[];
  use: Use;
  /** It is on `main`: published, whether or not anything deploys it. */
  merged: boolean;
}

export interface PublishProgress {
  /** Null when the repository has no pull request of that branch. */
  pull: PullStatus | null;
  versions: VersionProgress[];
  /** The open pull requests, with their files. */
  others: PullStatus[];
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

const nodes = (v: unknown): unknown[] => list(obj(v)?.nodes);

function readPull(node: unknown): PullStatus | null {
  const p = obj(node);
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
    mergedAt: str(p.mergedAt) ?? null,
    files: nodes(p.files).flatMap((f) => str(obj(f)?.path) ?? []),
  };
}

/** What a version's file came to `main` with, or is to come with. */
interface Origin {
  /** Null when there is none with the file. */
  pull: PullStatus | null;
  /** The commit of `main` with it. */
  commit: string | null;
}

/**
 * The commit that put the file on `main` counts most, then an open pull request with the file, and
 * last the one of the version's own branch, when it has the file.
 */
function originOf(answer: unknown, file: string): Origin {
  const a = obj(answer);
  const there = obj(nodes(obj(a?.main)?.history)[0]);
  const on = str(there?.oid);
  if (on !== undefined) {
    const pull = readPull(nodes(there?.associatedPullRequests)[0]);
    return pull?.state === "merged"
      ? { pull, commit: pull.commit ?? on }
      : { pull: null, commit: on };
  }
  const has = (p: PullStatus | null) => p?.files.includes(file) ?? false;
  const own = readPull(nodes(a?.pullRequests)[0]);
  const pull =
    [own, ...openOnes(a)].find((p) => has(p) && p?.state !== "closed") ?? (has(own) ? own : null);
  return { pull, commit: pull?.commit ?? null };
}

const openOnes = (answer: unknown): PullStatus[] =>
  nodes(obj(answer)?.open).flatMap((n) => readPull(n) ?? []);

/** One deploy to a channel. */
interface Attempt {
  at: string;
  /** The commit it deployed, and the run that did. */
  commit: string | undefined;
  run: string;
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
      commit: str(node?.commitOid),
      run: `${payload?.run_id}/${payload?.run_attempt}`,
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

/** What names a run, and each time it was run: one that is run again says something new. */
export const runKey = (run: DeployAnswer["run"]) => `${run?.id}/${run?.run_attempt}`;

type Run = NonNullable<DeployAnswer["run"]>;
const ended = (run: Run) => run.status === "completed";

/** What the gateway does after a deploy, which is why a run of Lite takes longer. */
const waits = (product: string) =>
  product === "lite" ? ", which ends once the gateway has read the new versions" : "";

/** The newest deploy that worked, when it left the version in use. */
function newestWith(attempts: ReturnType<typeof readAttempts>, v: PublishedVersion) {
  const done = attempts?.attempts.find((a) => a.state === "done");
  return done?.active?.[v.id] === v.version ? done : undefined;
}

/** The run that made a deploy, when it was asked for. */
function runOf(attempt: Attempt, deploys: Deploys): Run | undefined {
  const run = deploys.get(attempt.commit ?? "")?.run;
  return run && runKey(run) === attempt.run ? run : undefined;
}

/**
 * A deploy of Lite is in its store before the gateway has read it: the run that says so waits for
 * that, and the version is in use when such a run has ended well.
 */
function inGateway(own: Run | null | undefined, attempt: Attempt, deploys: Deploys): Where {
  const runs = [own, runOf(attempt, deploys)].filter((r) => !!r) as Run[];
  if (runs.some((r) => ended(r) && r.conclusion === "success")) return { at: "active" };
  const now = runs.find((r) => !ended(r));
  const link = (r: Run | undefined) => (r?.id === undefined ? {} : { run: r.id });
  if (now) return { at: "deploying", why: `the deploy is running${waits("lite")}`, ...link(now) };
  const why = runs.length
    ? "it is in the store, and its deploy run did not end well: the gateway may not have it"
    : "it is in the store, and nothing says whether the gateway has read it";
  return { at: "unknown", why, ...link(runs.at(-1)) };
}

/** How long after a merge its deploy run may take to show. */
const SOON_MS = 30 * 60_000;

function whereOf(
  v: PublishedVersion,
  product: string,
  channel: Channel,
  attempts: ReturnType<typeof readAttempts>,
  { pull, commit }: Origin,
  deploys: Deploys,
  now: number,
): Where {
  const active = activeOf(attempts, v.id);
  const using = newestWith(attempts, v);
  if (commit === null) {
    if (using) {
      return { at: "unknown", why: "the last deploy names it, and it is not found on main" };
    }
    if (!pull) return { at: "unknown", why: "its pull request was not found" };
    if (pull.state === "closed") return { at: "not-there", why: "its pull request was closed" };
    return { at: "not-there", why: "it is not merged yet" };
  }
  const deploy = deploys.get(commit);
  const run = deploy?.run;
  // Only the run of the deploy that put it there says whether the gateway has read it.
  if (using) {
    if (product !== "lite") return { at: "active" };
    return inGateway(using.commit === commit ? run : undefined, using, deploys);
  }
  if (!run) {
    const merged = Date.parse(pull?.mergedAt ?? "");
    return now - merged < SOON_MS
      ? { at: "deploying", why: "its deploy has not started yet" }
      : { at: "unknown", why: "there is no deploy run of it" };
  }
  const link = run.id === undefined ? {} : { run: run.id };
  if (!ended(run)) {
    return { at: "deploying", why: `the deploy is running${waits(product)}`, ...link };
  }
  const said = readReport(deploy?.report ?? null, product, channel);
  const reason = str(said?.reason);
  switch (said?.status) {
    case "failed":
      return { at: "failed", why: reason ?? "the deploy failed", ...link };
    case "skipped":
      return { at: "not-there", why: reason ?? "the deploy left it out", ...link };
    case "deployed":
    case "unchanged": {
      const then = obj(said.active)?.[v.id];
      const last = attempts?.attempts.find((a) => a.state === "done");
      const is = "version" in active ? active.version : null;
      // A later deploy may have put a newer version there, and never an older one.
      if (then === v.version && is && last?.commit !== commit && compareSemver(is, v.version) > 0) {
        return { at: "not-there", why: `${is} took its place` };
      }
      const why = "the report of its deploy and the record of deploys do not say the same";
      return { at: "unknown", why, ...link };
    }
  }
  const how = run.conclusion ?? "unknown";
  return { at: "unknown", why: `its deploy ended as ${how}, and has no report of this`, ...link };
}

/** The commit that each version came to `main` with; the first names the pull request. */
function originsOf(versions: readonly PublishedVersion[], answer: unknown): Origin[] {
  const [first] = versions;
  if (!first) return [];
  const own = originOf(answer, first.file);
  return versions.map((v) =>
    v === first || own.pull?.files.includes(v.file) ? own : { pull: null, commit: null },
  );
}

/** A commit whose deploy run has to be known to say where the versions are, and is not yet. */
export function runToAsk(
  versions: readonly PublishedVersion[],
  answer: unknown,
  deploys: Deploys,
): string | null {
  const origins = originsOf(versions, answer);
  for (const [i, v] of versions.entries()) {
    const commit = origins[i]?.commit;
    if (!commit) continue;
    if (!deploys.has(commit)) return commit;
    if (v.folder !== "lite") continue;
    for (const channel of CHANNELS) {
      const using = newestWith(readAttempts(answer, "lite", channel), v)?.commit;
      if (using !== undefined && !deploys.has(using)) return using;
    }
  }
  return null;
}

/** Puts GitHub's answers together. */
export function readProgress(
  versions: readonly PublishedVersion[],
  answer: unknown,
  deploys: Deploys,
  now = Date.now(),
): PublishProgress {
  const origins = originsOf(versions, answer);
  const out = versions.map((v, i): VersionProgress => {
    const product = PRODUCT[v.folder] ?? v.folder;
    const channels = CHANNELS.map((channel): ChannelStatus => {
      const attempts = readAttempts(answer, product, channel);
      const active = activeOf(attempts, v.id);
      const last = attempts?.attempts[0];
      const origin = origins[i] ?? { pull: null, commit: null };
      return {
        channel,
        where: whereOf(v, product, channel, attempts, origin, deploys, now),
        active: "version" in active ? active.version : undefined,
        last: last ? { at: last.at, state: last.state } : null,
      };
    });
    const merged = (origins[i]?.commit ?? null) !== null;
    return { ...v, product, channels, use: useOf(answer, product), merged };
  });
  const waiting = out.some((v) => v.channels.some((c) => c.where.at === "deploying"));
  const { pull = null, commit = null } = origins[0] ?? {};
  return {
    pull,
    versions: out,
    others: openOnes(answer),
    settled: commit === null ? !pull || pull.state === "closed" : !waiting,
  };
}
