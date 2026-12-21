import {
  type ActionCatalog,
  type ContractFile,
  floorOf,
  type OwnCopy,
  readCatalog,
  readSchema,
} from "@flow-editor/core";
import catalogJson from "../contract/action-catalog.stub.json" with { type: "json" };
import schemaV2 from "../contract/flow-definition.v2.stub.schema.json" with { type: "json" };
import schemaV1 from "../contract/shared-flow.schema.v1.json" with { type: "json" };
import { type Offers, offersOf } from "./offers.ts";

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

export interface DesktopContractFiles {
  schemas: DesktopSchemas;
  /** What of a flow may be used here. */
  offers: Offers;
  catalog: ActionCatalog;
  /** The editor's own copies in use, as the folder does not have the file or cannot use it. */
  ownCopies: OwnCopy[];
  errors: ContractError[];
}

/** What each file holds, and the format of flow it matters to. */
const HOLDS: Record<keyof typeof DESKTOP_CONTRACT_FILES, Omit<OwnCopy, "file">> = {
  schemaV1: { what: "the rules for flows of format 1", format: 1 },
  schemaV2: { what: "the rules for flows of format 2", format: 2 },
  catalog: { what: "the list of actions a flow can use" },
};

/**
 * The contract of a checkout, from its files as the host read them. A file it does not have is
 * replaced by the bundled copy and named among its own copies. A file it has but that cannot be used is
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
  // The catalog decides, whatever schemas there are. Only with no catalog at all do the bundled
  // copies stand in, all of them.
  const standIn = missing.includes("catalog");
  const format2 = standIn || (usable("catalog") && (catalog.definitionFormat ?? 1) >= 2);
  const offers = offersOf(catalog, format2, standIn || usable("schemaV2") ? v2 : undefined);
  // Nothing stands in for the schema of a format that is not there.
  if (!format2 && missing.includes("schemaV2")) missing.splice(missing.indexOf("schemaV2"), 1);
  return {
    schemas: { v1, v2 },
    offers,
    catalog,
    errors,
    ownCopies: (Object.keys(DESKTOP_CONTRACT_FILES) as (keyof typeof DESKTOP_CONTRACT_FILES)[])
      .filter((part) => missing.includes(part) || !usable(part))
      .map((part) => ({
        file: DESKTOP_CONTRACT_FILES[part],
        ...HOLDS[part],
        ...(missing.includes(part) ? { missing: true as const } : { unusable: true as const }),
      })),
  };
}
