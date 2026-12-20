// Reading the Lite contract from a tamma-brain checkout needs the file system: this module is for
// Node (the CLI, tests). The app's Rust host reads the same two files and passes them in.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LITE_CATALOG_PATH,
  LITE_SCHEMA_PATH,
  type LiteCatalogFile,
  type LiteContract,
  type ReleaseProblem,
} from "./contract.ts";
import {
  LITE_RELEASES_PATH,
  type LiteBuild,
  type LiteRelease,
  parseLiteRelease,
  sortReleases,
} from "./releases.ts";
import { parseLiteVersion } from "./semver.ts";

function readJson(checkout: string, rel: string): unknown {
  const file = join(checkout, ...rel.split("/"));
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error(`${rel} is not in the tamma-brain checkout at ${checkout}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${rel} in ${checkout} is not JSON: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * The release manifests of a tamma-brain checkout, oldest gateway first, and those that could not
 * be read. A checkout from before there were any has none.
 */
export function readLiteReleases(checkout: string): {
  releases: LiteRelease[];
  problems: ReleaseProblem[];
} {
  const dir = join(checkout, ...LITE_RELEASES_PATH.split("/"));
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".json"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { releases: [], problems: [] };
    throw e;
  }
  const releases: LiteRelease[] = [];
  const problems: ReleaseProblem[] = [];
  for (const name of names.sort()) {
    const file = `${LITE_RELEASES_PATH}/${name}`;
    try {
      releases.push(parseLiteRelease(file, readFileSync(join(dir, name), "utf8")));
    } catch (e) {
      problems.push({ file, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return { releases: sortReleases(releases), problems };
}

/** The crate whose version is the gateway's (`GATEWAY_VERSION` is its `CARGO_PKG_VERSION`). */
const GATEWAY_CRATE = "crates/tamma-brain-core/Cargo.toml";

/** A crate's `version` in one table of a Cargo manifest: the text, or that it is the workspace's. */
function cargoVersion(toml: string, table: string): string | { workspace: true } | undefined {
  let at = "";
  for (const line of toml.split(/\r?\n/)) {
    const head = /^\s*\[([^[\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (head) at = (head[1] as string).trim();
    if (at !== table) continue;
    const own = /^\s*version\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(line);
    if (own) return own[1] ?? own[2];
    if (
      /^\s*version\s*(?:\.\s*workspace\s*=\s*true|=\s*\{\s*workspace\s*=\s*true\s*\})/.test(line)
    ) {
      return { workspace: true };
    }
  }
  return undefined;
}

/**
 * The gateway a checkout builds, from its Cargo manifests, with the engine of its catalog: what
 * tamma-brain-flows built from it knows as its own. Undefined when the version cannot be read.
 */
function readBuild(checkout: string, engine: number): LiteBuild | undefined {
  const read = (rel: string) => readFileSync(join(checkout, ...rel.split("/")), "utf8");
  try {
    let version = cargoVersion(read(GATEWAY_CRATE), "package");
    if (typeof version === "object")
      version = cargoVersion(read("Cargo.toml"), "workspace.package");
    return typeof version === "string" && parseLiteVersion(version)
      ? { gateway: version, engine }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The Lite contract a tamma-brain checkout exports (`tamma-brain-flows export`), with its release
 * manifests and the gateway it builds.
 */
export function readLiteContract(checkout: string): LiteContract {
  const schema = readJson(checkout, LITE_SCHEMA_PATH);
  const catalog = readJson(checkout, LITE_CATALOG_PATH) as Partial<LiteCatalogFile>;
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    throw new Error(`${LITE_SCHEMA_PATH} in ${checkout} is not a JSON Schema`);
  }
  if (
    !catalog ||
    typeof catalog !== "object" ||
    !Array.isArray(catalog.stage_kinds) ||
    !Array.isArray(catalog.floors) ||
    !catalog.engine
  ) {
    throw new Error(`${LITE_CATALOG_PATH} in ${checkout} is not a Lite catalog`);
  }
  const { releases, problems } = readLiteReleases(checkout);
  const build = readBuild(checkout, catalog.engine.current);
  if (!build) {
    problems.push({
      file: "Cargo.toml",
      message: `the gateway version of this checkout (the version of ${GATEWAY_CRATE}) cannot be read, so the gateway a playbook needs cannot be checked`,
    });
  }
  return {
    schema,
    catalog: catalog as LiteCatalogFile,
    releases,
    ...(build ? { build } : {}),
    ...(problems.length ? { releaseProblems: problems } : {}),
    origin: "exported",
  };
}
