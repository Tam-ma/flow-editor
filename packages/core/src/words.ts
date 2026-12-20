/**
 * The words of a name, read by a scanner that never goes back, so that no name, however long or
 * odd, takes long to read.
 */

/** Longer than this a text is no name, and is shown as it is. */
export const NAME_MAX = 256;

const upper = (c: string) => c >= "A" && c <= "Z";
const lower = (c: string) => c >= "a" && c <= "z";
const digit = (c: string) => c >= "0" && c <= "9";

/**
 * The words of `maxSteps`, `max_steps` or `HTTPServer2`: runs of digits, small letters with the
 * capital before them, and capitals that a small letter does not follow (`HTTP`, `Server`, `2`).
 */
export function wordsOf(name: string): string[] {
  const words: string[] = [];
  const n = name.length;
  const run = (from: number, is: (c: string) => boolean) => {
    let i = from;
    while (i < n && is(name[i] as string)) i++;
    return i;
  };
  let i = 0;
  while (i < n) {
    const c = name[i] as string;
    if (digit(c) || lower(c)) {
      const end = run(i, digit(c) ? digit : lower);
      words.push(name.slice(i, end));
      i = end;
    } else if (upper(c)) {
      const end = run(i, upper);
      if (end < n && lower(name[end] as string)) {
        // The last capital starts the word of the small letters after it.
        if (end - 1 > i) words.push(name.slice(i, end - 1));
        const last = run(end, lower);
        words.push(name.slice(end - 1, last));
        i = last;
      } else {
        words.push(name.slice(i, end));
        i = end;
      }
    } else i++;
  }
  return words;
}

/** The words of a name as a sentence: `maxSteps` is "Max steps"; `HTTP` stays as it is. */
export function sentenceOf(words: readonly string[]): string {
  const text = words
    .map((w) => (w.length > 1 && /^[A-Z]+$/.test(w) ? w : w.toLowerCase()))
    .join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
