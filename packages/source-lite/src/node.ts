// Reading the Lite contract from a tamma-brain checkout needs the file system: this module is for
// Node (the CLI, tests). The app's Rust host reads the same two files and passes them in.
import { type Dirent, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { jsonOf } from "@flow-editor/core";
import { GATEWAY_CRATE, readBuild } from "./build.ts";
import {
  LITE_CATALOG_PATH,
  LITE_SCHEMA_PATH,
  type LiteCatalogFile,
  type LiteContract,
  type ReleaseProblem,
} from "./contract.ts";
import {
  LITE_RELEASES_PATH,
  type LiteRelease,
  parseLiteRelease,
  sortReleases,
} from "./releases.ts";

function readContractFile(checkout: string, rel: string): unknown {
  const file = join(checkout, ...rel.split("/"));
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error(`${rel} is not in the tamma-brain checkout at ${checkout}`);
  }
  try {
    return jsonOf(text);
  } catch (e) {
    throw new Error(`${rel} in ${checkout} is ${e instanceof Error ? e.message : e}`);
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

/**
 * The Lite contract a tamma-brain checkout exports (`tamma-brain-flows export`), with its release
 * manifests and the gateway it builds.
 */
export function readLiteContract(checkout: string): LiteContract {
  const schema = readContractFile(checkout, LITE_SCHEMA_PATH);
  const catalog = readContractFile(checkout, LITE_CATALOG_PATH) as Partial<LiteCatalogFile>;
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
  const build = readBuild((rel) => {
    try {
      return readFileSync(join(checkout, ...rel.split("/")), "utf8");
    } catch {
      return undefined;
    }
  }, catalog.engine.current);
  if (!build) {
    problems.push({
      file: "Cargo.toml",
      message: `the gateway version of this Lite folder (the version of ${GATEWAY_CRATE}) cannot be read, so the gateway a playbook needs cannot be checked`,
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

/** A pack in a flows folder: its path, and its place there, `<pack id>/<version>.json`. */
export interface PackPlace {
  path: string;
  file: string;
}

/** What Finder and Explorer leave in any folder that was opened. Nobody can keep it away. */
const isFileManagers = (name: string) =>
  name.startsWith("._") || /^(\.ds_store|thumbs\.db|desktop\.ini)$/i.test(name);

/**
 * The packs of a folder outside tamma-brain, `<folder>/<pack id>/<version>.json`, and what is out
 * of place there. As for `tamma-brain-flows --packs`, files and hidden folders beside the packs'
 * own are nothing to it; a link, and anything but a `.json` file in a pack's folder, is an error,
 * so that no pack is missed. Whether each pack is where it belongs is for `validatePacks` to say.
 */
export function readPackFolder(folder: string): {
  files: PackPlace[];
  problems: ReleaseProblem[];
} {
  if (lstatSync(folder).isSymbolicLink()) throw new Error(`${folder} is a link`);
  const entries = (dir: string): Dirent[] =>
    readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  const files: PackPlace[] = [];
  const problems: ReleaseProblem[] = [];
  for (const e of entries(folder)) {
    if (e.isSymbolicLink()) problems.push({ file: e.name, message: "is a link" });
    else if (!e.isDirectory()) {
      if (e.name.toLowerCase().endsWith(".json"))
        problems.push({ file: e.name, message: "a pack belongs in <pack id>/<version>.json" });
    } else if (!e.name.startsWith(".")) {
      for (const f of entries(join(folder, e.name))) {
        // A folder of such a name is one somebody made.
        if (f.isFile() && isFileManagers(f.name)) continue;
        const file = `${e.name}/${f.name}`;
        if (f.isFile() && f.name.endsWith(".json"))
          files.push({ path: join(folder, e.name, f.name), file });
        else problems.push({ file, message: "not a <version>.json file" });
      }
    }
  }
  return { files, problems };
}
