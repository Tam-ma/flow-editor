/**
 * tamma-brain's release manifests, `deploy/lite/releases/<gateway version>.json`: the engine each
 * gateway version has, and every pack and playbook version in it. One on tamma-brain's main
 * branch never changes. They say which gateway an engine came with, and so the gateway a playbook
 * needs, and they are the columns of the release matrix.
 */
import { canonicalSource, cantRead, readJson, trackSource, U32_MAX } from "@flow-editor/core";
import { compareLiteVersions, parseLiteVersion } from "./semver.ts";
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

/**
 * One manifest. `packs` is what the build has in it: none since packs live in the flows
 * repository, so it never says what a gateway can run. Its engine does.
 */
export interface LiteRelease {
  schema: typeof LITE_RELEASE_SCHEMA;
  /** The gateway version, SemVer. */
  gateway: string;
  engine: number;
  packs: LiteReleasedPack[];
  note?: string;
}

/** The gateway a checkout builds, and its engine: the release it would make. */
export interface LiteBuild {
  gateway: string;
  engine: number;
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
 * as tamma-brain does; anything else that is off throws, naming the file. The engine is read as it
 * is written: Rust takes 3 for a u32, and neither 3.0 nor 3e0.
 */
export function parseLiteRelease(path: string, text: string): LiteRelease {
  const bad = (why: string): never => {
    throw new Error(`${path} is not a ${LITE_RELEASE_SCHEMA} manifest: ${why}`);
  };
  // A repeated key is an issue too: Rust refuses it. Where a file is not JSON is said alone.
  const read = readJson(text);
  if ("error" in read) {
    const said = cantRead(path, read.error);
    if (said) throw new Error(said);
    bad(read.error);
  }
  const { value } = read as { value: unknown };
  if (text.startsWith("\uFEFF")) bad("it starts with a byte order mark");
  const text_ = (v: unknown, what: string): string => str(v) ?? bad(`${what} is not text`);
  const items = (v: unknown, what: string): Record<string, unknown>[] => {
    if (!Array.isArray(v)) return bad(`${what} is not a list`);
    return v.map((x, i) => obj(x) ?? bad(`${what}[${i}] is not an object`));
  };
  const r = obj(trackSource(text, value)) ?? bad("it is not an object");
  if (r.schema !== LITE_RELEASE_SCHEMA) bad(`its schema is ${JSON.stringify(r.schema)}`);
  const gateway = text_(r.gateway, "gateway");
  if (!parseLiteVersion(gateway)) bad(`gateway ${gateway} is not major.minor.patch`);
  if (path !== `${LITE_RELEASES_PATH}/${gateway}.json`) bad(`it is for gateway ${gateway}`);
  const others = Object.keys(r).filter((k) => k !== "engine");
  const written = /^\{"engine":([1-9]\d*)\}$/.exec(canonicalSource(r, others))?.[1];
  const engine = Number(written ?? 0);
  if (engine < 1 || engine > U32_MAX) {
    return bad(`engine is not a whole number from 1 to ${U32_MAX}, written as one`);
  }
  if (r.note !== undefined && r.note !== null && typeof r.note !== "string") {
    bad("note is not text");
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

/**
 * The releases `requires` is checked against, as tamma-brain has them: those on the base branch,
 * which cannot change, and the build itself, whatever its own manifest says. A manifest added by
 * hand counts for nothing: one that gave an old gateway a newer engine would lower what a
 * playbook needs.
 */
export function trustedReleases(base: readonly LiteRelease[], build: LiteBuild): LiteRelease[] {
  const { gateway, engine } = build;
  return sortReleases([
    ...base.filter((r) => r.gateway !== gateway),
    { schema: LITE_RELEASE_SCHEMA, gateway, engine, packs: [] },
  ]);
}

/**
 * The oldest gateway with engine `engine` or newer, or the one being built when none has it.
 * Undefined when the build is not known: an answer from the manifests alone could be too low.
 */
export function gatewayFor(
  engine: number,
  releases: readonly LiteRelease[],
  build: LiteBuild | undefined,
): string | undefined {
  if (!build) return undefined;
  const has = trustedReleases(releases, build).find((r) => r.engine >= engine);
  return (has ?? build).gateway;
}
