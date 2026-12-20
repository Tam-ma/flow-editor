/** What the fields of the inspector say about a value, in one place. */
export const WORDS = {
  /** Nothing the editor has shows this value. */
  raw: "No field can show this value, so it is here as text. It stays as it is until you change it.",
  badJson: "This is not JSON yet, so it is not written.",
  badJsonText: "The text is not JSON.",
  jsonText: "The catalog does not say what this JSON holds, so it is edited as text.",
  sameName: (name: string) => `"${name}" is there already.`,
  tooFew: (n: number, noun: string) =>
    n === 1 ? `It needs at least one ${noun}.` : `It needs at least ${n} ${noun}s.`,
  full: (n: number, noun: string) => `It can have ${n} ${noun}s at most.`,
  notOffered: "not one of these",
  notAField: "The editor does not know this field.",
};
