/** A made-up catalog and flows for the tests of the actions. Import it from a jsdom test. */
import { fireEvent, render, screen } from "@testing-library/react";
import { App } from "../src/App.tsx";
import { MemoryHost, type MemoryHostSeed } from "../src/memoryHost.ts";
import { LAYOUT, PACK, packText, ROOT } from "./flows-app.tsx";

export const PRODUCT = "/m/desktop";
export const CATALOG = `${PRODUCT}/crates/tamma-workflows/flows/flow-catalog.v1.json`;

export const LEVELS = [
  { level: 0, title: "Never asks" },
  { level: 75, title: "Runs on its own when trusted", description: "Below that it asks first." },
  { level: 100, title: "Asks first, unless raised" },
  { level: 101, title: "Always asks" },
];

const text = { type: "string" };
const can = (id: string, title: string, inputs: Record<string, object>, more: object = {}) => ({
  id,
  title,
  description: `${title}, as a made-up action.`,
  level: 60,
  mutating: true,
  group: { id: "paper", title: "Paper shop" },
  callable: true,
  inputs: {
    type: "object",
    additionalProperties: false,
    required: Object.keys(inputs).slice(0, 1),
    properties: inputs,
  },
  outcomes: ["done"],
  floors: [],
  ...more,
});

export const ACTIONS: object[] = [
  can("sample.paper.count", "Count the sheets", { shelf: text, most: { type: "integer" } }),
  can("sample.paper.fold", "Fold a sheet", { sheet: text, shelf: text }, { level: 101 }),
  can(
    "sample.beds.water",
    "Water the beds",
    { bed: text },
    {
      description: "Uses the long hose.",
      level: 0,
      mutating: false,
      group: { id: "beds", title: "Garden" },
    },
  ),
  {
    id: "sample.paper.order",
    title: "Order more paper",
    level: 101,
    mutating: true,
    group: { id: "paper", title: "Paper shop" },
    callable: false,
    not_callable_reason: "Only a person can spend money",
  },
  { id: "sample.beds.dig", title: "Dig", group: { id: "beds", title: "Garden" }, callable: false },
];

export const catalogText = (actions: object[] = ACTIONS, levels: object[] = LEVELS) =>
  JSON.stringify({
    source: "desktop",
    version: "made-up",
    // Its flows are of format 2, which a checkout offers only when its catalog says so.
    definitionFormat: 2,
    levels,
    flowFloors: [],
    engine: { baseline: 1, current: 2, features: { "kind:action": 1, "kind:branch": 2 } },
    actions,
  });

export const stage = (id: string, action: string, params: object = {}) => ({
  kind: "action",
  stage_id: id,
  action,
  params,
});

export const flowOf = (id: string, version: string, stages: object[], title = `Flow ${id}`) =>
  `${JSON.stringify(
    {
      format: 2,
      id,
      version,
      title,
      description: "Made up.",
      requires: { engine: ">=2" },
      triggers: { "person-request": {} },
      stages,
    },
    null,
    2,
  )}\n`;

export const KITE = `${ROOT}/local/sample.kite/1.0.0.json`;
export const SHOP = `${ROOT}/local/sample.shop`;
const count = (id = "look") => stage(id, "sample.paper.count", { shelf: "left", most: 5 });

/**
 * `sample.kite` can be changed. Of `sample.shop` 1.0.0 is published, and counts sheets; 1.1.0 is
 * not, and waters beds.
 */
export function workshop(seed: MemoryHostSeed = {}): MemoryHost {
  return new MemoryHost({
    settings: { flows: ROOT, checkouts: { desktop: PRODUCT } },
    published: [`${SHOP}/1.0.0.json`],
    ...seed,
    files: {
      [`${PRODUCT}/crates/tamma-workflows/Cargo.toml`]: "",
      [CATALOG]: catalogText(),
      [`${ROOT}/flows.json`]: LAYOUT,
      [KITE]: flowOf("sample.kite", "1.0.0", [
        count(),
        stage("fold", "sample.paper.fold", { sheet: "a", shelf: "b" }),
      ]),
      [`${SHOP}/1.0.0.json`]: flowOf("sample.shop", "1.0.0", [count()]),
      [`${SHOP}/1.1.0.json`]: flowOf("sample.shop", "1.1.0", [
        stage("wet", "sample.beds.water", { bed: "x" }),
      ]),
      [`${PACK}/1.1.1.json`]: packText("pack-1.1.1.json"),
      ...seed.files,
    },
  });
}

export async function begin(host = workshop()) {
  render(<App host={host} initialTab="json" />);
  await screen.findByTestId("flow-sample.kite");
  return host;
}

export const search = () => screen.getByTestId("action-search") as HTMLInputElement;
export const key = (name: string, at: Element | null = document.activeElement) =>
  fireEvent.keyDown(at ?? document.body, { key: name });
/** The id of the action that is marked in the list. */
export const marked = () =>
  document.getElementById(search().getAttribute("aria-activedescendant") ?? "")?.dataset.testid;
