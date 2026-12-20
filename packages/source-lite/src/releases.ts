/**
 * tamma-brain's release manifests, `deploy/lite/releases/<gateway version>.json`: the engine each
 * gateway version has, and every pack and playbook version in it. One on tamma-brain's main
 * branch never changes. They say which gateway an engine came with, and so the gateway a playbook
 * needs, and they are the rows of the release matrix.
 */
import { compareLiteVersions, formatLiteVersion, parseLiteVersion } from "./semver.ts";
import { type LiteRequires, obj, parseRequires, str } from "./types.ts";

/** Where the manifests live, relative to a tamma-brain checkout. */
export const LITE_RELEASES_PATH = "deploy/lite/releases";
export const LITE_RELEASE_SCHEMA = "tamma.lite-release.v1";

export interface LiteReleasedPlaybook {
  /** The workflow id. */
  flow_id: string;
  flow_version: string;
  /** As declared, or as tamma-brain worked it out for versions from before the field. */
  requires: LiteRequires;
}

export interface LiteReleasedPack {
  pack_id: string;
  version: string;
  playbooks: LiteReleasedPlaybook[];
}

/** One manifest. `packs` is what the build has; what Lite serves of them is its signed channel. */
export interface LiteRelease {
  schema: typeof LITE_RELEASE_SCHEMA;
  /** The gateway version, SemVer. */
  gateway: string;
  engine: number;
  packs: LiteReleasedPack[];
  note?: string;
}

const byGateway = (a: string, b: string): number => {
  const va = parseLiteVersion(a);
  const vb = parseLiteVersion(b);
  return va && vb ? compareLiteVersions(va, vb) : 0;
};

/** The releases, oldest gateway first. */
export const sortReleases = (releases: readonly LiteRelease[]): LiteRelease[] =>
  [...releases].sort((a, b) => byGateway(a.gateway, b.gateway));

/**
 * Reads the manifest at `path` (relative to the checkout). Fields it does not know are left out,
 * as tamma-brain does; anything else that is off throws, naming the file.
 */
export function parseLiteRelease(path: string, text: string): LiteRelease {
  const bad = (why: string): never => {
    throw new Error(`${path} is not a ${LITE_RELEASE_SCHEMA} manifest: ${why}`);
  };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    bad(`it is not JSON (${e instanceof Error ? e.message : e})`);
  }
  const text_ = (v: unknown, what: string): string => str(v) ?? bad(`${what} is not text`);
  const items = (v: unknown, what: string): Record<string, unknown>[] => {
    if (!Array.isArray(v)) return bad(`${what} is not a list`);
    return v.map((x, i) => obj(x) ?? bad(`${what}[${i}] is not an object`));
  };
  const r = obj(value) ?? bad("it is not an object");
  if (r.schema !== LITE_RELEASE_SCHEMA) bad(`its schema is ${JSON.stringify(r.schema)}`);
  const gateway = text_(r.gateway, "gateway");
  if (!parseLiteVersion(gateway)) bad(`gateway ${gateway} is not major.minor.patch`);
  if (path !== `${LITE_RELEASES_PATH}/${gateway}.json`) bad(`it is for gateway ${gateway}`);
  const engine = r.engine;
  if (typeof engine !== "number" || !Number.isInteger(engine) || engine < 1) {
    return bad("engine is not a whole number of 1 or more");
  }
  return {
    schema: LITE_RELEASE_SCHEMA,
    gateway,
    engine,
    packs: items(r.packs, "packs").map((p, i) => ({
      pack_id: text_(p.pack_id, `packs[${i}].pack_id`),
      version: text_(p.version, `packs[${i}].version`),
      playbooks: items(p.playbooks, `packs[${i}].playbooks`).map((w, j) => {
        const at = `packs[${i}].playbooks[${j}]`;
        if (!parseRequires(w.requires))
          bad(`${at}.requires is not {"engine": ">=N", "gateway": ">=X.Y.Z"}`);
        const { engine, gateway } = w.requires as LiteRequires;
        return {
          flow_id: text_(w.flow_id, `${at}.flow_id`),
          flow_version: text_(w.flow_version, `${at}.flow_version`),
          requires: { engine, gateway },
        };
      }),
    })),
    ...(str(r.note) !== undefined ? { note: str(r.note) as string } : {}),
  };
}

/** The newest released gateway. */
export const newestGateway = (releases: readonly LiteRelease[]): string | undefined =>
  sortReleases(releases).at(-1)?.gateway;

/**
 * The oldest gateway with engine `engine` or newer; the newest there is when none has it (as
 * tamma-brain does), and undefined when no release is known.
 */
export function gatewayFor(engine: number, releases: readonly LiteRelease[]): string | undefined {
  return sortReleases(releases).find((r) => r.engine >= engine)?.gateway ?? newestGateway(releases);
}

/**
 * The releases `requires` is checked against: those on the base branch, which cannot change, and
 * the newest of the working tree when it is newer than them all, which is the release this change
 * makes. Any other manifest in the tree counts for nothing: one that gave an old gateway a newer
 * engine would lower what a playbook needs.
 */
export function trustedReleases(
  base: readonly LiteRelease[],
  head: readonly LiteRelease[],
): LiteRelease[] {
  const released = sortReleases(base);
  const newest = sortReleases(head).at(-1);
  const last = released.at(-1);
  return newest && (!last || byGateway(newest.gateway, last.gateway) > 0)
    ? [...released, newest]
    : released;
}

/** One playbook version over every release: a row of the release matrix. */
export interface ReleasedPlaybookVersion {
  /** `<pack_id>/<workflow_id>`, the flow id in the editor. */
  flow: string;
  version: string;
  /** The oldest engine and gateway that can run it. */
  engine: number;
  minGateway: string;
  /** The versions of its pack that hold it, oldest first. */
  packs: string[];
  /** The gateway versions it ships in, oldest first. */
  gateways: string[];
}

/**
 * Every playbook version in the releases, by flow and then version. The newest manifest that
 * lists one says what it needs.
 */
export function releasedPlaybooks(releases: readonly LiteRelease[]): ReleasedPlaybookVersion[] {
  const rows = new Map<string, ReleasedPlaybookVersion>();
  const add = (list: string[], v: string) => {
    if (!list.includes(v)) list.push(v);
  };
  for (const r of sortReleases(releases)) {
    for (const p of r.packs) {
      for (const w of p.playbooks) {
        const flow = `${p.pack_id}/${w.flow_id}`;
        const key = `${flow}@${w.flow_version}`;
        const needs = parseRequires(w.requires);
        if (!needs) continue;
        const row = rows.get(key) ?? {
          flow,
          version: w.flow_version,
          engine: 0,
          minGateway: "",
          packs: [],
          gateways: [],
        };
        row.engine = needs.engine;
        row.minGateway = formatLiteVersion(needs.gateway);
        add(row.packs, p.version);
        add(row.gateways, r.gateway);
        rows.set(key, row);
      }
    }
  }
  const out = [...rows.values()];
  for (const row of out) row.packs.sort(byGateway);
  return out.sort((a, b) =>
    a.flow === b.flow ? byGateway(a.version, b.version) : a.flow < b.flow ? -1 : 1,
  );
}
