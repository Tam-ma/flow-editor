/**
 * The Brain contract from a checkout's files as the app's host read them: the schema and the
 * catalog. The Node side reads the same in `node.ts`.
 */
import type { ContractFile } from "@flow-editor/core";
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
  /** Which bundled copies stand in for files the checkout does not have. */
  stubNote?: string;
  /** The files it has that cannot be used. */
  errors: { file: string; message: string }[];
}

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
    return { catalog: brainCatalog(contract), errors };
  }
  return {
    catalog: brainCatalog(pinnedContract),
    errors,
    ...(missing.length
      ? {
          stubNote: `Not in this checkout: ${missing.join(" and ")}. Using the editor's bundled copies of the Brain schema and catalog, which have only the shared activities.`,
        }
      : {}),
  };
}
