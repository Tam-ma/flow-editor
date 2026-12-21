/**
 * The Brain contract from a checkout's files as the app's host read them: the schema and the
 * catalog. The Node side reads the same in `node.ts`.
 */
import type { ContractFile, OwnCopy } from "@flow-editor/core";
import {
  BRAIN_CATALOG_PATH,
  BRAIN_SCHEMA_PATH,
  type BrainActionCatalog,
  brainCatalog,
  pinnedContract,
  readBrainCatalog,
  readBrainSchema,
} from "./contract.ts";

export const BRAIN_CONTRACT_FILES = [BRAIN_SCHEMA_PATH, BRAIN_CATALOG_PATH] as const;

export interface BrainCheckoutContract {
  catalog: BrainActionCatalog;
  /** The editor's own copies in use, as the folder does not have one of them or cannot use it. */
  ownCopies: OwnCopy[];
  /** The files it has that cannot be used. */
  errors: { file: string; message: string }[];
}

/** What the schema and the catalog hold, in plain words. */
const HOLDS: Record<string, string> = {
  [BRAIN_SCHEMA_PATH]: "the rules for Brain flows",
  [BRAIN_CATALOG_PATH]:
    "the list of activities a flow can use; the editor's own copy has only the shared ones",
};

/**
 * The contract of a checkout, from {@link BRAIN_CONTRACT_FILES}. The two are a pair: without one of
 * them both bundled copies are used. A file that is there but cannot be used is an error, and the
 * bundled copies only keep the views working.
 */
export function brainCheckoutContract(files: readonly ContractFile[]): BrainCheckoutContract {
  const errors: BrainCheckoutContract["errors"] = [];
  const missing: string[] = [];
  const use = <T extends object>(
    name: string,
    read: (text: string) => T | { error: string },
  ): T | undefined => {
    const f = files.find((x) => x.name === name);
    if (!f || f.state === "missing") missing.push(name);
    else {
      const got = f.state === "present" ? read(f.text) : { error: f.message };
      if (!("error" in got)) return got;
      errors.push({ file: name, message: got.error });
    }
    return undefined;
  };
  const schema = use(BRAIN_SCHEMA_PATH, readBrainSchema);
  const catalog = use(BRAIN_CATALOG_PATH, readBrainCatalog);
  if (schema && catalog) {
    const contract = {
      schema: schema.schema,
      catalog: catalog.catalog,
      origin: "exported",
    } as const;
    return { catalog: brainCatalog(contract), errors, ownCopies: [] };
  }
  return {
    catalog: brainCatalog(pinnedContract),
    errors,
    // Both are in use, whichever of them is missing or cannot be used.
    ownCopies: BRAIN_CONTRACT_FILES.map((file) => ({
      file,
      what: HOLDS[file] ?? file,
      ...(missing.includes(file) ? { missing: true as const } : {}),
      ...(errors.some((e) => e.file === file) ? { unusable: true as const } : {}),
    })),
  };
}
