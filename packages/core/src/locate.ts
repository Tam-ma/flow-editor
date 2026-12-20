import { findNodeAtLocation, type Node, parseTree } from "jsonc-parser";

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

/** The offset of the value a pointer names, or of its nearest existing parent. */
export function offsetOf(text: string, pointer: string): number {
  const root = parseTree(text);
  if (!root) return 0;
  let node: Node = root;
  for (const seg of pointerSegments(pointer)) {
    const key = node.type === "array" ? Number(seg) : seg;
    if (node.type === "array" && !Number.isInteger(key)) break;
    const child = findNodeAtLocation(node, [key]);
    if (!child) break;
    node = child;
  }
  return node.offset;
}

export function locate(text: string, pointer: string): Position {
  return positionAt(text, offsetOf(text, pointer));
}
