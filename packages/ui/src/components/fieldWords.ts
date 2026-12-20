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
  notSet: "not set",
  needed: "This is needed, so emptying it writes nothing.",
  notANumber: "This is not a number, so it is not written.",
  notWhole: (of?: string) =>
    of
      ? `This is not a whole number of ${of}, so it is not written.`
      : "This is not a whole number, so it is not written.",
  tooLarge: "This is too large, so it is not written.",
  longerThan: (limit: string, time: string) =>
    `This may not be longer than the ${limit} (${time}), which holds for every part of a run.`,
  notExact: "This is too large to be written exactly, so it is not written.",
  stillIs: (time: string) =>
    `It is still ${time}, which this unit cannot show exactly: type a time to change it.`,
  noLimit: "0 means no limit",
  removeAll: "Remove all",
  /** A called flow's setting that the step does not give. */
  notGiven: (fallback?: string) =>
    fallback === undefined ? "not set" : `not set (uses default: ${fallback})`,
  lookingUp: (flow: string) => `Looking up what ${flow} takes…`,
};
