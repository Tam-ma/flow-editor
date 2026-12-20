import { getLocation, type Node, parseTree } from "jsonc-parser";

export interface Position {
  /** 1-based. */
  line: number;
  /** 1-based. */
  column: number;
}

export function pointerSegments(pointer: string): string[] {
  if (pointer === "") return [];
  return pointer
    .split("/")
    .slice(1)
    .map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"));
}

export function joinPointer(base: string, ...segments: (string | number)[]): string {
  return (
    base + segments.map((s) => `/${String(s).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("")
  );
}

export function positionAt(text: string, offset: number): Position {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

/** The child a key names; for a repeated key, the last one (the one JSON.parse keeps). */
function child(node: Node, seg: string): Node | undefined {
  if (node.type === "array") {
    if (!/^(0|[1-9]\d*)$/.test(seg)) return undefined;
    return node.children?.[Number(seg)];
  }
  if (node.type !== "object") return undefined;
  let found: Node | undefined;
  for (const prop of node.children ?? []) {
    if (prop.children?.[0]?.value === seg && prop.children[1]) found = prop.children[1];
  }
  return found;
}

/** The value a pointer names, or its nearest existing parent; nothing for text that is no JSON. */
function nodeOf(text: string, pointer: string): Node | undefined {
  let node: Node | undefined;
  try {
    // A byte order mark counts in the offsets, and the parser does not know it.
    node = parseTree(text.replace(/^\ufeff/, " "));
  } catch {
    // too deeply nested to read
    return undefined;
  }
  for (const seg of node ? pointerSegments(pointer) : []) {
    const next = child(node as Node, seg);
    if (!next) break;
    node = next;
  }
  return node;
}

/**
 * The offset of the value a pointer names, or of its nearest existing parent. Text too deeply
 * nested to read gives offset 0.
 */
export function offsetOf(text: string, pointer: string): number {
  return nodeOf(text, pointer)?.offset ?? 0;
}

/**
 * The text of the value a pointer names, moved to the left edge as if it stood alone; the whole
 * text when it cannot be read.
 */
export function valueText(text: string, pointer: string): string {
  const node = pointer === "" ? undefined : nodeOf(text, pointer);
  if (!node) return text;
  const lineStart = text.lastIndexOf("\n", node.offset - 1) + 1;
  const indent = /^[ \t]*/.exec(text.slice(lineStart, node.offset))?.[0] ?? "";
  return text
    .slice(node.offset, node.offset + node.length)
    .split("\n")
    .map((line, i) => (i > 0 && line.startsWith(indent) ? line.slice(indent.length) : line))
    .join("\n");
}

export function locate(text: string, pointer: string): Position {
  return positionAt(text, offsetOf(text, pointer));
}

/** The JSON pointer of the value at `offset` in the text (the root outside any value). */
export function pointerAt(text: string, offset: number): string {
  try {
    return joinPointer("", ...getLocation(text, offset).path);
  } catch {
    return "";
  }
}
