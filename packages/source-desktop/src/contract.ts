import {
  type ActionCatalog,
  type ContractFile,
  floorOf,
  readCatalog,
  readSchema,
} from "@flow-editor/core";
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
 * The contract files a checkout publishes, in `crates/tamma-workflows/flows/` (names confirmed by
 * Desktop). The hosts read these names and no others.
 */
export const DESKTOP_CONTRACT_FILES = {
  schemaV1: "shared-flow.schema.json",
  schemaV2: "flow-definition.v2.schema.json",
  catalog: "flow-catalog.v1.json",
} as const;

/**
 * The ceilings Desktop's code keeps on `repos.find`, whatever a catalog says. A checkout's
 * catalog may tighten them; one that is looser, or leaves one out, cannot be used.
 */
const CEILINGS: Record<string, Record<string, number>> = {
  "repos.find": { max_depth: 6, max_entries: 50_000, deadline_ms: 10_000 },
};

function looserThanCode(catalog: ActionCatalog): string[] {
  return catalog.actions.flatMap((a) =>
    Object.entries(Object.hasOwn(CEILINGS, a.id) ? (CEILINGS[a.id] ?? {}) : {}).flatMap(
      ([param, ceiling]) => {
        const floor = floorOf(a, param);
        const max = floor?.max;
        const free = floor?.unset !== undefined || floor?.zero !== undefined;
        if (max !== undefined && max <= ceiling && !free) return [];
        const says =
          max === undefined
            ? "no ceiling"
            : free
              ? "values its ceiling does not hold for"
              : `a ceiling of ${max}`;
        return [
          `${param} of action ${a.id} has ${says}, looser than the ${ceiling} Desktop's code keeps`,
        ];
      },
    ),
  );
}

/** A contract file that is in the checkout but cannot be used. */
export interface ContractError {
  file: string;
  message: string;
}

/** Why nothing of format 2 can be used, when the open checkout does not offer it. */
export const NO_FORMAT_2 = "it needs flow format 2, and this Desktop checkout offers only format 1";

export interface DesktopContractFiles {
  schemas: DesktopSchemas;
  /** Whether a flow may be format 2 here. */
  format2: boolean;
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
    let got: T | { error: string };
    try {
      got = file.state === "present" ? read(file.text) : { error: file.message };
    } catch (e) {
      got = { error: e instanceof Error ? e.message : String(e) };
    }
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
  const usable = (part: keyof typeof DESKTOP_CONTRACT_FILES) =>
    !missing.includes(part) && !errors.some((e) => e.file === DESKTOP_CONTRACT_FILES[part]);
  const v1 = use("schemaV1", { value: schemaV1 as object }, schema).value;
  const v2 = use("schemaV2", { value: schemaV2 as object }, schema).value;
  const catalog = use("catalog", { value: desktopCatalog }, (text) => {
    const r = readCatalog(text, "desktop", ["desktop", "tamma-desktop"]);
    if ("error" in r) return r;
    const looser = looserThanCode(r.catalog);
    return looser.length ? { error: looser.join("; ") } : { value: r.catalog };
  }).value;
  // What the catalog says counts. Where it says nothing, the checkout's own schema does; only with
  // no catalog at all does the bundled copy stand in.
  const says = usable("catalog") ? catalog.definitionFormat : undefined;
  const format2 =
    missing.includes("catalog") || (says === undefined ? usable("schemaV2") : says >= 2);
  // Nothing stands in for the schema of a format that is not there.
  if (!format2 && missing.includes("schemaV2")) missing.splice(missing.indexOf("schemaV2"), 1);
  return {
    schemas: { v1, v2 },
    format2,
    catalog,
    errors,
    ...(missing.length ? { stubNote: noteFor(missing) } : {}),
  };
}
