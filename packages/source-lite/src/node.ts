// Reading the Lite contract from a tamma-brain checkout needs the file system: this module is for
// Node (the CLI, tests). The app's Rust host reads the same two files and passes them in.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LITE_CATALOG_PATH,
  LITE_SCHEMA_PATH,
  type LiteCatalogFile,
  type LiteContract,
} from "./contract.ts";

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

/** The Lite contract a tamma-brain checkout exports (`tamma-brain-flows export`). */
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
  return { schema, catalog: catalog as LiteCatalogFile, origin: "exported" };
}
