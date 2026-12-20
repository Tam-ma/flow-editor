import type { SourceAdapter } from "./model.ts";
import { canonicalSource } from "./source-text.ts";

/** How a file is written: a byte-order mark and its line endings. */
export interface TextStyle {
  bom: boolean;
  eol: "\n" | "\r\n";
}

export function styleOf(text: string): TextStyle {
  return { bom: text.charCodeAt(0) === 0xfeff, eol: /\r\n/.test(text) ? "\r\n" : "\n" };
}

/** Puts LF text (as adapters write it) into a file's own style. */
export function applyStyle(text: string, style: TextStyle): string {
  const body = style.eol === "\r\n" ? text.replace(/\r?\n/g, "\r\n") : text;
  return style.bom ? `﻿${body}` : body;
}

/**
 * The text to save for `doc`, which was read from `original`: the original bytes when nothing
 * changed, otherwise the adapter's writing in the original's line endings and BOM.
 */
export function writeLike<Doc>(original: string, doc: Doc, adapter: SourceAdapter<Doc>): string {
  const before = adapter.parse(original);
  if (before.doc !== null && canonicalSource(before.doc) === canonicalSource(doc)) {
    return original;
  }
  return applyStyle(adapter.serialize(doc), styleOf(original));
}
