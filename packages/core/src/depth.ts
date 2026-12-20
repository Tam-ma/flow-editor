/** Limits and indexes that keep a file from costing more than its size. */

/**
 * How deep the lists and objects of a JSON text may be in each other. Everything that walks a value
 * calls itself for what is inside, so a deeper one would end in a crash. No runner reads one
 * either: Brain's stops at 64 levels, and Desktop's at 128.
 */
export const MAX_DEPTH = 200;

/** The place in a JSON text of the bracket that is one too many, or undefined. */
export function tooDeepAt(text: string): number | undefined {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    switch (text.charCodeAt(i)) {
      case 0x22: // a text: to its closing quote
        for (i++; i < text.length && text.charCodeAt(i) !== 0x22; i++) {
          if (text.charCodeAt(i) === 0x5c) i++;
        }
        break;
      case 0x5b: // [
      case 0x7b: // {
        if (++depth > MAX_DEPTH) return i;
        break;
      case 0x5d: // ]
      case 0x7d: // }
        depth--;
        break;
    }
  }
  return undefined;
}

export const TOO_DEEP = `nested more than ${MAX_DEPTH} levels deep`;

/** The value of a JSON text, with or without a BOM; throws when it has none, or is too deep. */
export function readValue(text: string): unknown {
  if (tooDeepAt(text) !== undefined) throw new Error(`it is ${TOO_DEEP}`);
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

/**
 * Works something out once for each document, for what is asked of each step in turn. A document
 * is never changed once it has been read or edited, so what was found in it stays right.
 */
export function perDocument<Doc, T>(work: (doc: Doc) => T): (doc: Doc) => T {
  const known = new WeakMap<object, { of: T }>();
  return (doc) => {
    if (!doc || typeof doc !== "object") return work(doc);
    let found = known.get(doc);
    if (!found) {
      found = { of: work(doc) };
      known.set(doc, found);
    }
    return found.of;
  };
}
