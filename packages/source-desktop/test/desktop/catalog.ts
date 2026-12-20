import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ContractFile } from "@flow-editor/core";
import { DESKTOP_CONTRACT_FILES } from "../../src/index.ts";

/**
 * A contract shaped like the one Desktop publishes, with made-up actions, triggers and features:
 * nothing in the editor may know their names. The format schema is Desktop's own, as
 * tamma-desktop #985 has it at 420034295.
 */
export const schema = readFileSync(
  // A test with a window has another URL.
  join(dirname(fileURLToPath(import.meta.url)), "shared-flow.schema.json"),
  "utf8",
);

const whole = (maximum?: number) => ({
  type: "integer",
  minimum: 0,
  ...(maximum === undefined ? {} : { maximum }),
});
const step = (id: string, inputs: object, outcomes: string[], floors: object[] = []) => ({
  id,
  callable: true,
  title: `Do ${id}`,
  level: 0,
  mutating: false,
  matrix_action: "sample.matrix",
  inputs: { type: "object", additionalProperties: false, ...inputs },
  roles: [],
  outcomes,
  floors,
});

export const catalog = {
  source: "tamma-desktop",
  version: 1,
  definitionFormat: 1,
  actions: [
    step(
      "sample.look",
      {
        required: ["depth"],
        properties: {
          depth: whole(6),
          ratio: { type: "number" },
          sizes: { type: "array", items: { $ref: "#/$defs/size" } },
          seed: whole(),
        },
        $defs: { size: { type: ["integer", "null"] } },
      },
      ["found", "failed"],
      [{ param: "depth", max: 6 }],
    ),
    step(
      "sample.start",
      { required: ["flow"], properties: { flow: { type: "string", minLength: 1 } } },
      ["started", "failed"],
    ),
    step("sample.tell", {}, ["told", "quiet"]),
    { id: "sample.other", callable: false, title: "Other", level: 100, mutating: true },
  ],
  levels: [{ level: 0, title: "Runs on its own", description: "" }],
  triggers: [
    { id: "sample-asked", title: "Somebody asked" },
    { id: "sample-opened", title: "It was opened" },
    { id: "sample-late", title: "It is late" },
  ],
  flowFloors: [],
  engine: {
    baseline: 1,
    current: 3,
    features: {
      "kind:action": 1,
      "action:sample.look": 1,
      "action:sample.start": 2,
      "action:sample.tell": 1,
      "trigger:sample-asked": 1,
      "trigger:sample-opened": 1,
      "trigger:sample-late": 3,
    },
  },
};
export type Catalog = typeof catalog;

/** The files of a checkout as the host gives them; one that is not given is missing. */
export function checkout(
  given: { catalog?: object | null; schema?: string | null; v2?: string } = {},
): ContractFile[] {
  const { schemaV1, schemaV2, catalog: name } = DESKTOP_CONTRACT_FILES;
  const texts: Record<string, string | null | undefined> = {
    [schemaV1]: given.schema === undefined ? schema : given.schema,
    [schemaV2]: given.v2,
    [name]: given.catalog === null ? null : JSON.stringify(given.catalog ?? catalog),
  };
  return Object.values(DESKTOP_CONTRACT_FILES).map((name) => {
    const text = texts[name];
    return typeof text === "string" ? { state: "present", name, text } : { state: "missing", name };
  });
}

/** A made-up flow Desktop would take. */
export const flow = {
  id: "sample.agree",
  version: "1.0.0",
  requires: { engine: ">=2", flows: { "sample.child": "^1.0" } },
  title: "Agree",
  description: "A made-up flow.",
  triggers: {
    "sample-asked": {},
    "sample-opened": { skip_if_completed_within_secs: 60, outcomes: ["told"] },
  },
  stages: [
    { kind: "action", stage_id: "look", action: "sample.look", params: { depth: 2 } },
    { kind: "action", stage_id: "start", action: "sample.start", params: { flow: "sample.child" } },
    { kind: "action", stage_id: "tell", action: "sample.tell", params: {} },
  ],
};
