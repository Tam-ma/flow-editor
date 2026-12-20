/** The schema each declared flow parameter type checks its default against. */
export const TYPE_SCHEMAS: Record<string, object> = {
  string: { type: "string" },
  integer: { type: "integer" },
  number: { type: "number" },
  boolean: { type: "boolean" },
  array: { type: "array" },
  object: { type: "object" },
};
