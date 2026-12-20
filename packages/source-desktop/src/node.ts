// Reading Desktop's contract from a checkout needs the file system: this module is for Node (the
// CLI, tests). The app's Rust host reads the same files and passes them in.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ContractFile } from "@flow-editor/core";
import { DESKTOP_CONTRACT_FILES, type DesktopContract, desktopContract } from "./index.ts";

/** Where a tamma-desktop checkout has its flows and the contract they are checked against. */
export const DESKTOP_FLOWS_PATH = "crates/tamma-workflows/flows";

/** The contract of a tamma-desktop checkout. Throws when the folder is none. */
export function readDesktopContract(checkout: string): DesktopContract {
  // The folder of flows itself may not be there yet, as in the app.
  const crate = join(checkout, "crates", "tamma-workflows");
  if (!statSync(crate, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(
      `${checkout} is not a tamma-desktop checkout: it has no crates/tamma-workflows`,
    );
  }
  const folder = join(checkout, ...DESKTOP_FLOWS_PATH.split("/"));
  const files = Object.values(DESKTOP_CONTRACT_FILES).map((name): ContractFile => {
    try {
      return { name, state: "present", text: readFileSync(join(folder, name), "utf8") };
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException;
      return code === "ENOENT"
        ? { name, state: "missing" }
        : { name, state: "unreadable", message };
    }
  });
  return desktopContract(files);
}
