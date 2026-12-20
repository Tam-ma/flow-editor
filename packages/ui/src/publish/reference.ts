/** What a reviewer needs to judge flows, and nothing else of a product's checkout. */
import type { ContractFile } from "@flow-editor/core";
import { parsed, type SourceDef } from "../sources.ts";
import type { PublishRequest } from "./host.ts";

/** The long lists of the catalogs, and what each entry is named by. */
const LISTS: Readonly<Record<string, string>> = { actions: "id", activities: "type" };

/** Every word in a document that could name something: its keys and its texts. */
function wordsOf(value: unknown, into: Set<string>) {
  if (typeof value === "string") into.add(value);
  else if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      if (!Array.isArray(value)) into.add(key);
      wordsOf(v, into);
    }
  }
}

/** A catalog with only those of its actions that the flows name. */
function namedIn(words: ReadonlySet<string>, catalog: unknown): unknown {
  if (!catalog || typeof catalog !== "object" || Array.isArray(catalog)) return catalog;
  return Object.fromEntries(
    Object.entries(catalog).map(([key, value]) => {
      const name = LISTS[key];
      const named = (entry: unknown) =>
        words.has(String((entry as Record<string, unknown> | null)?.[name ?? ""]));
      return [key, name && Array.isArray(value) ? value.filter(named) : value];
    }),
  );
}

/** What a name of the reference starts with when it is the editor's own copy. */
export const BUNDLED = "bundled/";

/**
 * The schemas of the flows' own formats, and what they name of the catalog: each as the checkout
 * has it, or else as the editor's bundled copy, which the checks used too. Null when a source has
 * neither.
 */
export function referenceOf(
  source: SourceDef,
  files: readonly ContractFile[],
  texts: readonly string[],
): PublishRequest["reference"] | null {
  const docs = texts.map(parsed);
  const words = new Set<string>();
  for (const doc of docs) wordsOf(doc, words);
  const { schemas, catalog } = source.judgedBy;
  const valueIn = (all: readonly ContractFile[], name: string) => {
    const f = all.find((x) => x.name === name);
    return f?.state === "present" ? parsed(f.text) : undefined;
  };
  const out: PublishRequest["reference"] = [];
  const names = new Set([...docs.flatMap(schemas), catalog]);
  // As the checks choose: some sources take the bundled pair when the checkout lacks either.
  const whole = !source.bundledTogether || [...names].every((n) => valueIn(files, n) !== undefined);
  for (const name of names) {
    const own = whole ? valueIn(files, name) : undefined;
    const copy = own === undefined ? valueIn(source.bundled, name) : undefined;
    const value = own ?? copy;
    if (value === undefined) return null;
    const shown = name === catalog ? namedIn(words, value) : value;
    out.push([own === undefined ? `${BUNDLED}${name}` : name, JSON.stringify(shown)]);
  }
  return out;
}
