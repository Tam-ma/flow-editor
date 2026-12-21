/**
 * The Lite contract from a checkout's files as the app's host read them: the schema, the catalog,
 * the release manifests and the gateway it builds. The Node side reads the same in `node.ts`.
 */
import { type ContractFile, jsonOf, type OwnCopy, readSchema } from "@flow-editor/core";
import { GATEWAY_CRATE, readBuild, WORKSPACE_MANIFEST } from "./build.ts";
import {
  LITE_CATALOG_PATH,
  LITE_SCHEMA_PATH,
  type LiteActionCatalog,
  type LiteCatalogFile,
  type LiteContract,
  liteCatalog,
  pinnedContract,
} from "./contract.ts";
import {
  LITE_RELEASES_PATH,
  type LiteRelease,
  parseLiteRelease,
  sortReleases,
} from "./releases.ts";
import { obj } from "./types.ts";

/** The contract files with fixed names; the host adds each release manifest there is. */
export const LITE_CONTRACT_FILES = [
  LITE_SCHEMA_PATH,
  LITE_CATALOG_PATH,
  GATEWAY_CRATE,
  WORKSPACE_MANIFEST,
] as const;

export interface LiteCheckoutContract {
  catalog: LiteActionCatalog;
  /** The editor's own copies in use, as the folder does not have one of them or cannot use it. */
  ownCopies: OwnCopy[];
  /**
   * The files it has that cannot be used. Of a release or the build the editor has no copy: they
   * are left out, and say so with `noCopy`.
   */
  errors: { file: string; message: string; noCopy?: true }[];
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What a Lite catalog needs for the editor to read it. */
function readLiteCatalog(text: string): LiteCatalogFile {
  const c = obj(jsonOf(text)) as Partial<LiteCatalogFile> | undefined;
  const engine = obj(c?.engine);
  const whole = (v: unknown) => Number.isInteger(v) && (v as number) >= 1;
  if (!c || !engine || !whole(engine.baseline) || !whole(engine.current) || !obj(engine.features)) {
    throw new Error("it has no engine with a baseline, a current version and features");
  }
  for (const key of ["stage_kinds", "actions", "floors", "roles", "tiers"] as const) {
    if (!Array.isArray(c[key])) throw new Error(`it has no list of ${key}`);
  }
  const kinds = c.stage_kinds ?? [];
  if (
    !kinds.length ||
    !kinds.every((k) => typeof obj(k)?.id === "string" && Array.isArray(k.outcomes))
  ) {
    throw new Error("a stage kind has no id or no outcomes");
  }
  return c as LiteCatalogFile;
}

/** What the schema and the catalog hold, in plain words. */
const HOLDS: Record<string, string> = {
  [LITE_SCHEMA_PATH]: "the rules for packs and their playbooks",
  [LITE_CATALOG_PATH]: "the list of the kinds of stages a playbook can use",
};

/**
 * The contract of a checkout, from {@link LITE_CONTRACT_FILES} and its release manifests. The
 * schema and the catalog are a pair: without one of them both bundled copies are used, with their
 * own releases. A file that is there but cannot be used is an error, and the bundled copies only
 * keep the views working.
 */
export function liteCheckoutContract(files: readonly ContractFile[]): LiteCheckoutContract {
  const errors: LiteCheckoutContract["errors"] = [];
  const at = new Map(files.map((f) => [f.name, f]));
  const textOf = (name: string): string | undefined => {
    const f = at.get(name);
    return f?.state === "present" ? f.text : undefined;
  };
  const missing: string[] = [];
  const use = <T>(name: string, read: (text: string) => T): T | undefined => {
    const f = at.get(name);
    if (!f || f.state === "missing") missing.push(name);
    else {
      try {
        if (f.state === "present") return read(f.text);
        errors.push({ file: name, message: f.message });
      } catch (e) {
        errors.push({ file: name, message: message(e) });
      }
    }
    return undefined;
  };
  const schema = use(LITE_SCHEMA_PATH, (text) => {
    const r = readSchema(text);
    if ("error" in r) throw new Error(r.error);
    return r.schema;
  });
  const catalog = use(LITE_CATALOG_PATH, readLiteCatalog);
  if (!schema || !catalog) {
    return {
      catalog: liteCatalog(pinnedContract),
      errors,
      // Both are in use, whichever of them is missing or cannot be used.
      ownCopies: [LITE_SCHEMA_PATH, LITE_CATALOG_PATH].map((file) => ({
        file,
        what: HOLDS[file] ?? file,
        ...(missing.includes(file) ? { missing: true as const } : {}),
        ...(errors.some((e) => e.file === file) ? { unusable: true as const } : {}),
      })),
    };
  }

  const releases: LiteRelease[] = [];
  const problems: NonNullable<LiteContract["releaseProblems"]> = [];
  for (const f of files) {
    if (!f.name.startsWith(`${LITE_RELEASES_PATH}/`) || f.state === "missing") continue;
    try {
      if (f.state === "unreadable") throw new Error(f.message);
      releases.push(parseLiteRelease(f.name, f.text));
    } catch (e) {
      problems.push({ file: f.name, message: message(e) });
    }
  }
  const build = readBuild(textOf, catalog.engine.current);
  if (!build) {
    problems.push({
      file: GATEWAY_CRATE,
      message:
        "the version of the gateway this Lite folder builds cannot be read, so the gateway a playbook needs cannot be checked",
    });
  }
  const contract: LiteContract = {
    schema,
    catalog,
    releases: sortReleases(releases),
    ...(build ? { build } : {}),
    ...(problems.length ? { releaseProblems: problems } : {}),
    origin: "exported",
  };
  const left = problems.map((p) => ({ ...p, noCopy: true as const }));
  return { catalog: liteCatalog(contract), errors: [...errors, ...left], ownCopies: [] };
}
