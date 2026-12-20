// Reading the Brain contract from a product checkout needs the file system: this module is for Node
// (the CLI, tests). The app's Rust host reads the same files and passes their text in.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BRAIN_CATALOG_PATH,
  BRAIN_MANIFEST_PATH,
  BRAIN_SCHEMA_PATH,
  type BrainContract,
  readBrainContract,
} from "./contract.ts";
import { type ReleaseManifest, readReleaseManifest } from "./manifest.ts";

function read(checkout: string, rel: string): string {
  try {
    return readFileSync(join(checkout, ...rel.split("/")), "utf8");
  } catch (e) {
    const missing = (e as NodeJS.ErrnoException).code === "ENOENT";
    const why = missing ? "is not in" : `cannot be read (${e instanceof Error ? e.message : e}) in`;
    throw new Error(`${rel} ${why} the Tamma checkout at ${checkout}`);
  }
}

/** The Brain schema and activity catalog of a product checkout (Tam-ma/tamma). */
export function readBrainCheckout(checkout: string): BrainContract {
  const r = readBrainContract(
    read(checkout, BRAIN_SCHEMA_PATH),
    read(checkout, BRAIN_CATALOG_PATH),
  );
  if ("error" in r) throw new Error(`the Brain contract in ${checkout} cannot be used: ${r.error}`);
  const manifest = join(checkout, ...BRAIN_MANIFEST_PATH.split("/"));
  return existsSync(manifest) ? { ...r, releases: [readBrainManifest(checkout)] } : r;
}

/** The release manifest of a product checkout: what its cell release ships. */
export function readBrainManifest(checkout: string): ReleaseManifest {
  const r = readReleaseManifest(read(checkout, BRAIN_MANIFEST_PATH));
  if ("error" in r) throw new Error(`${BRAIN_MANIFEST_PATH} in ${checkout}: ${r.error}`);
  return r.manifest;
}
