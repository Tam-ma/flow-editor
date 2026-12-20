import { type ActionCatalog, type ContractFile, readCatalog, readSchema } from "@flow-editor/core";
import catalogJson from "../contract/action-catalog.stub.json" with { type: "json" };
import schemaV2 from "../contract/flow-definition.v2.stub.schema.json" with { type: "json" };
import schemaV1 from "../contract/shared-flow.schema.v1.json" with { type: "json" };

/** The definition schema of each format. */
export interface DesktopSchemas {
  v1: object;
  v2: object;
}

/** The bundled copies: for tests, the command line, and a checkout that has no such file. */
export const desktopCatalog = catalogJson as unknown as ActionCatalog;
export const desktopSchemas: DesktopSchemas = { v1: schemaV1, v2: schemaV2 };

/**
 * The contract files a checkout publishes, in `crates/tamma-workflows/flows/`. The hosts read
 * these names and no others.
 */
export const DESKTOP_CONTRACT_FILES = {
  schemaV1: "shared-flow.schema.json",
  /** Not published yet: the name follows #962's catalog file until W0 settles it. */
  schemaV2: "flow-definition.v2.schema.json",
  catalog: "flow-catalog.v1.json",
} as const;

/** A contract file that is in the checkout but cannot be used. */
export interface ContractError {
  file: string;
  message: string;
}

export interface DesktopContractFiles {
  schemas: DesktopSchemas;
  catalog: ActionCatalog;
  /** Which bundled copies stand in for files the checkout does not have. */
  stubNote?: string;
  errors: ContractError[];
}

/** Where each bundled copy comes from, for the note that names it. */
const BUNDLED: Record<keyof typeof DESKTOP_CONTRACT_FILES, string> = {
  schemaV1: "using a copy of #947's",
  schemaV2: "using a stub until #962",
  catalog: "using a stub until #962",
};

/** Names the files a checkout does not have, each with what the editor uses in its place. */
function noteFor(missing: (keyof typeof DESKTOP_CONTRACT_FILES)[]): string {
  const byUse = new Map<string, string[]>();
  for (const part of missing) {
    const use = BUNDLED[part];
    byUse.set(use, [...(byUse.get(use) ?? []), DESKTOP_CONTRACT_FILES[part]]);
  }
  const parts = [...byUse].map(([use, names]) => `${names.join(" and ")} (${use})`);
  return `Not in this checkout: ${parts.join(", ")}.`;
}

/**
 * The contract of a checkout, from its files as the host read them. A file it does not have is
 * replaced by the bundled copy and named in the note. A file it has but that cannot be used is
 * an error, with the bundled copy only keeping the views working.
 */
export function readContractFiles(files: readonly ContractFile[]): DesktopContractFiles {
  const errors: ContractError[] = [];
  const missing: (keyof typeof DESKTOP_CONTRACT_FILES)[] = [];
  const use = <T>(
    part: keyof typeof DESKTOP_CONTRACT_FILES,
    bundled: T,
    read: (text: string) => T | { error: string },
  ): T => {
    const name = DESKTOP_CONTRACT_FILES[part];
    const file = files.find((f) => f.name === name);
    if (!file || file.state === "missing") {
      missing.push(part);
      return bundled;
    }
    const got = file.state === "present" ? read(file.text) : { error: file.message };
    if (got && typeof got === "object" && "error" in got) {
      errors.push({ file: name, message: String(got.error) });
      return bundled;
    }
    return got as T;
  };
  const schema = (text: string) => {
    const r = readSchema(text);
    return "error" in r ? r : { value: r.schema };
  };
  const v1 = use("schemaV1", { value: schemaV1 as object }, schema).value;
  const v2 = use("schemaV2", { value: schemaV2 as object }, schema).value;
  const catalog = use("catalog", { value: desktopCatalog }, (text) => {
    const r = readCatalog(text, "desktop");
    return "error" in r ? r : { value: r.catalog };
  }).value;
  return {
    schemas: { v1, v2 },
    catalog,
    errors,
    ...(missing.length ? { stubNote: noteFor(missing) } : {}),
  };
}
