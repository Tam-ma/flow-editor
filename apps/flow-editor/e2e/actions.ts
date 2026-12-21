import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { openBuild } from "./brain.ts";
import { openFlow } from "./flows.ts";
import type { Scene } from "./scenes.ts";
import { changeFolder } from "./settings.ts";

/**
 * A made-up workshop's actions in the form of Desktop's catalog, and flows that use them, for the
 * pictures and tests of the Actions view. Nothing here is an action Tamma has.
 */
const ROOT = "/memory/tamma-desktop";
const FLOWS = `${ROOT}/crates/tamma-workflows/flows`;

/** As long as Desktop's own names are, so that what does not fit shows. */
const LEVELS = [
  { level: 0, title: "Never asks", description: "It runs without a question, whatever is chosen." },
  {
    level: 75,
    title: "Goes ahead at the level most people use",
    description: "It runs when the workshop is trusted that far. At a lower level it asks first.",
  },
  {
    level: 100,
    title: "Asks first, unless you raise the level",
    description: "It asks on the level most people use. Only the highest one lets it go ahead.",
  },
  {
    level: 101,
    title: "Always asks",
    description: "It asks a person each time, on every level.",
  },
];

const GROUPS = {
  paper: "Paper",
  kites: "Kites",
  garden: "Garden",
  kitchen: "Kitchen",
  post: "Post",
};

type Facts = [id: string, title: string, description: string, level: number, mutating: boolean];

const facts = ([id, title, description, level, mutating]: Facts) => {
  const group = id.split(".")[1] as keyof typeof GROUPS;
  return { id, title, description, level, mutating, group: { id: group, title: GROUPS[group] } };
};

const text = (description: string) => ({ type: "string", description });
const count = (description: string, minimum = 0) => ({ type: "integer", minimum, description });

/** One that a step can run. */
const can = (
  about: Facts,
  properties: Record<string, object>,
  outcomes: Record<string, string>,
  more: object = {},
) => ({
  ...facts(about),
  callable: true,
  matrix_action: `workshop.${about[0].slice("sample.".length)}`,
  inputs: {
    type: "object",
    additionalProperties: false,
    required: Object.keys(properties).slice(0, 1),
    properties,
  },
  outcomes: Object.keys(outcomes),
  outcome_descriptions: outcomes,
  floors: [],
  ...more,
});

const cannot = (about: Facts, why?: string) => ({
  ...facts(about),
  callable: false,
  ...(why ? { not_callable_reason: why } : {}),
});

const DONE = { done: "It is finished.", failed: "It could not be finished." };

const ACTIONS = [
  cannot([
    "sample.post.stamp",
    "Stamp a letter",
    "Puts a stamp on a letter that is ready.",
    25,
    true,
  ]),
  can(
    [
      "sample.paper.count",
      "Count the sheets",
      "Counts the sheets on the shelf, by colour.",
      0,
      false,
    ],
    {
      shelf: text("The shelf to look on."),
      colors: {
        type: "array",
        items: { type: "string" },
        description: "Only these colours. Every colour when it is left out.",
      },
      most: count("Stop counting after this many."),
    },
    {
      counted: "The sheets are counted.",
      empty: "The shelf has none.",
      failed: "The shelf cannot be reached.",
    },
    {
      floors: [
        { param: "most", min: 1, max: 5000, note: "made up for the pictures" },
        { param: "colors", maxItems: 12 },
      ],
    },
  ),
  can(
    ["sample.paper.fold", "Fold a sheet", "Folds one sheet along the lines drawn on it.", 60, true],
    {
      sheet: text("The sheet to fold."),
      folds: count("How many folds to make.", 1),
      style: { enum: ["sharp", "soft"], description: "How hard each fold is pressed." },
    },
    {
      folded: "The sheet is folded.",
      torn: "The sheet tore, and was put aside.",
      failed: "Nothing was folded.",
    },
    { floors: [{ param: "folds", max: 7 }], roles: ["folder", "reviewer"] },
  ),
  can(
    ["sample.paper.cut", "Cut a sheet", "Cuts a sheet to the size asked for.", 50, true],
    { sheet: text("The sheet to cut."), width_cm: count("The width it gets, in cm.", 1) },
    DONE,
  ),
  cannot(
    [
      "sample.paper.order",
      "Order more paper",
      "Orders paper from the shop, and pays for it.",
      101,
      true,
    ],
    "Only a person can spend money",
  ),
  cannot([
    "sample.paper.recycle",
    "Recycle the scraps",
    "Takes the scraps to the paper bin.",
    50,
    true,
  ]),
  can(
    [
      "sample.kites.check_wind",
      "Check the wind",
      "Reads how strong the wind is on the hill.",
      0,
      false,
    ],
    { hill: text("The hill to read it on.") },
    {
      calm: "There is too little wind.",
      good: "There is enough wind.",
      strong: "There is too much wind.",
    },
  ),
  can(
    [
      "sample.kites.build",
      "Build a kite",
      "Builds a kite from folded sheets and two sticks.",
      60,
      true,
    ],
    { sheets: { type: "array", items: { type: "string" }, description: "The sheets to use." } },
    DONE,
  ),
  can(
    [
      "sample.kites.fly",
      "Fly a kite",
      "Takes a kite up, and holds it there for a while.",
      101,
      true,
    ],
    { kite: text("The kite to fly."), minutes: count("How long to hold it up.", 1) },
    { landed: "It came down in one piece.", lost: "The string broke." },
    {
      floors: [
        { param: "minutes", max: 30 },
        { param: "tries", max: 3 },
      ],
    },
  ),
  cannot([
    "sample.kites.repair",
    "Repair a kite",
    "Mends a tear, or puts in a new stick.",
    50,
    true,
  ]),
  cannot([
    "sample.kites.lend",
    "Lend a kite",
    "Gives a kite to a visitor until the evening.",
    100,
    true,
  ]),
  cannot([
    "sample.kites.list",
    "List the kites",
    "Says which kites there are, and where.",
    0,
    false,
  ]),
  can(
    ["sample.garden.water", "Water the beds", "Waters every bed that is dry.", 25, true],
    { beds: { type: "array", items: { type: "string" }, description: "The beds to look at." } },
    { watered: "At least one bed was dry.", wet: "No bed needed water." },
  ),
  can(
    ["sample.garden.measure", "Measure the beans", "Says how tall each bean plant is.", 0, false],
    { bed: text("The bed the beans are in.") },
    { measured: "Every plant is measured.", none: "Nothing grows there." },
  ),
  cannot(["sample.garden.plant", "Plant seeds", "Plants one packet of seeds in a bed.", 50, true]),
  cannot(["sample.garden.pick", "Pick the beans", "Picks every bean that is ripe.", 50, true]),
  cannot(
    [
      "sample.garden.open_gate",
      "Open the gate",
      "Opens the garden gate for a delivery.",
      101,
      true,
    ],
    "The gate has a key that only a person has",
  ),
  cannot([
    "sample.garden.weather",
    "Read the weather",
    "Reads the forecast for the next day.",
    0,
    false,
  ]),
  cannot(["sample.kitchen.boil", "Boil water", "Heats a kettle of water.", 90, true]),
  cannot([
    "sample.kitchen.bake",
    "Bake bread",
    "Bakes one loaf, and tells when it is ready.",
    75,
    true,
  ]),
  cannot([
    "sample.kitchen.list_stock",
    "List what is in stock",
    "Says what the kitchen has left.",
    0,
    false,
  ]),
  cannot([
    "sample.kitchen.clean",
    "Clean the table",
    "Wipes the table, and puts the tools away.",
    25,
    true,
  ]),
  cannot(["sample.post.write", "Write a letter", "Writes a letter from a few notes.", 50, true]),
  cannot(
    [
      "sample.post.send",
      "Send a letter",
      "Takes a letter to the post box. It cannot be taken back.",
      101,
      true,
    ],
    "Sending mail waits for a step that can ask who gets it",
  ),
  cannot([
    "sample.post.sort",
    "Sort the mail",
    "Puts the mail that came in the right trays.",
    25,
    true,
  ]),
];

/** The same five groups and eleven more, with so many actions that most have to be searched for. */
const many = () => {
  const places = [
    "Attic",
    "Bakery",
    "Cellar",
    "Dock",
    "Forge",
    "Gallery",
    "Harbour",
    "Library",
    "Mill",
    "Orchard",
    "Stable",
  ];
  const things = ["boxes", "tools", "lamps", "ropes", "shelves", "maps"];
  const verbs: [string, string, number, boolean][] = [
    ["Count", "Counts", 0, false],
    ["List", "Lists", 0, false],
    ["Clean", "Cleans", 25, true],
    ["Move", "Moves", 50, true],
    ["Lend out", "Lends out", 100, true],
  ];
  const all = places.flatMap((place) =>
    things.flatMap((thing) =>
      verbs.map(([verb, does, level, mutating]) => {
        const id = place.toLowerCase();
        return {
          id: `sample.${id}.${verb.split(" ")[0]!.toLowerCase()}_${thing}`,
          title: `${verb} the ${thing}`,
          description: `${does} the ${thing} in the ${id}.`,
          level,
          mutating,
          group: { id, title: place },
          callable: false,
        };
      }),
    ),
  );
  return [...ACTIONS, ...all.slice(0, 350 - ACTIONS.length)];
};

/** The rules for flows of format 2, which the folder has as the catalog offers it. */
const SCHEMA_V2 = readFileSync(
  new URL(
    "../../../packages/source-desktop/contract/flow-definition.v2.stub.schema.json",
    import.meta.url,
  ),
  "utf8",
);

const catalog = (actions: object[]) => ({
  source: "desktop",
  version: "made-up",
  // Its flows are of format 2, which a checkout offers only when its catalog says so.
  definitionFormat: 2,
  levels: LEVELS,
  flowFloors: [],
  engine: {
    baseline: 1,
    current: 2,
    features: Object.fromEntries([
      ...["action", "branch", "call", "loop", "wait", "gate", "outcome"].map((k) => [
        `kind:${k}`,
        k === "action" ? 1 : 2,
      ]),
      // The fields of a step its flows use.
      ...["on", "next", "role", "retry"].map((f) => [`field:${f}`, 2]),
    ]),
  },
  actions,
});

const step = (id: string, title: string, action: string, params: object, on?: object) => ({
  kind: "action",
  stage_id: id,
  title,
  action,
  params,
  ...(on ? { on } : {}),
});

const flow = (id: string, version: string, title: string, stages: object[]) => ({
  format: 2,
  id,
  version,
  title,
  description: "Made up for the pictures.",
  requires: { engine: ">=2" },
  triggers: { "person-request": {} },
  stages,
});

const sheets = step("sheets", "See what there is", "sample.paper.count", { shelf: "left" });
const fold = step("fold", "Fold the first sheet", "sample.paper.fold", { sheet: "blue", folds: 3 });

const FLOW_FILES = [
  flow("sample.kite", "1.0.0", "Make a kite for a windy day", [
    step("wind", "Is there wind?", "sample.kites.check_wind", { hill: "north" }, { calm: "end" }),
    sheets,
    fold,
    step("build", "Put it together", "sample.kites.build", { sheets: ["blue"] }),
  ]),
  flow("sample.garden-round", "1.0.0", "Walk round the garden", [
    step("water", "Water what is dry", "sample.garden.water", { beds: ["beans"] }),
    step("beans", "How tall are they?", "sample.garden.measure", { bed: "beans" }),
  ]),
  flow("sample.stock", "1.0.0", "Count the paper twice", [
    sheets,
    step("again", "Count once more", "sample.paper.count", { shelf: "right" }),
  ]),
];

interface Files {
  files: Map<string, string>;
  published: Set<string>;
  next: { folder?: string };
}

/** The made-up catalog, or any other text in its place, and the flows that go with it. */
export async function workshop(page: Page, actions: object[] = ACTIONS, text?: string) {
  await page.goto("/");
  await page.evaluate(
    ({ root, flows, files, published }) => {
      const { __memoryHost: host } = window as unknown as { __memoryHost: Files };
      for (const path of [...host.files.keys()]) {
        if (path.startsWith(`${flows}/`)) host.files.delete(path);
      }
      for (const [path, content] of files) host.files.set(`${flows}/${path}`, content);
      for (const path of published) host.published.add(`${flows}/${path}`);
      host.next.folder = root;
    },
    {
      root: ROOT,
      flows: FLOWS,
      files: [
        ["flow-catalog.v1.json", text ?? JSON.stringify(catalog(actions), null, 2)],
        ["flow-definition.v2.schema.json", SCHEMA_V2],
        ...FLOW_FILES.map((f) => [`${f.id}/${f.version}.json`, `${JSON.stringify(f, null, 2)}\n`]),
      ] as [string, string][],
      published: ["sample.garden-round/1.0.0.json"],
    },
  );
  await changeFolder(page, "product");
  await expect(page.getByTestId("flow-sample.kite")).toBeVisible();
  // The note that the folder was read shows above the work only while nothing more serious does.
  const away = page.getByRole("button", { name: "Put this message away" });
  if (await away.count()) await away.click();
}

export const entry = (page: Page, id: string) => page.getByTestId(`action-step:${id}`);

/** The view of the made-up actions, with a flow open behind it. */
export async function browse(page: Page, flowId = "sample.kite", actions?: object[]) {
  await workshop(page, actions);
  await openFlow(page, flowId);
  const steps = page.getByTestId("step-list").locator("li");
  await steps.nth(1).click();
  await page.getByTestId("actions").click();
  await expect(page.getByTestId("action-search")).toBeFocused();
}

const search = (page: Page, words: string) => page.getByTestId("action-search").fill(words);

export const ACTION_SCENES: Scene[] = (
  [
    {
      name: "one-open",
      says: "Desktop's actions in place of the flow, with one picked: what it does, what it takes and what uses it.",
      go: async (page) => {
        await browse(page);
        await entry(page, "sample.paper.count").click();
        await expect(page.getByTestId("used-by-sample.stock")).toBeVisible();
      },
    },
    {
      name: "search-results",
      says: "A search, with what it found still in its groups.",
      go: async (page) => {
        await browse(page);
        await search(page, "sheet");
        await entry(page, "sample.paper.fold").click();
        await expect(page.getByTestId("used-by-sample.kite")).toBeVisible();
      },
    },
    {
      name: "no-results",
      says: "Empty: nothing has the words of the search.",
      go: async (page) => {
        await browse(page);
        await search(page, "submarine");
        await expect(page.getByTestId("no-match")).toBeVisible();
      },
    },
    {
      name: "not-callable",
      says: "An action no flow can use yet, with the reason its catalog gives.",
      go: async (page) => {
        await browse(page);
        await entry(page, "sample.paper.order").click();
      },
    },
    {
      name: "used-by-none",
      says: "Empty: no flow uses the action that is picked.",
      go: async (page) => {
        await browse(page);
        await entry(page, "sample.kites.fly").click();
        await expect(page.getByTestId("unused")).toBeVisible();
      },
    },
    {
      name: "details",
      says: "The ids, numbers and catalog entry behind an action.",
      go: async (page) => {
        await browse(page);
        await entry(page, "sample.paper.fold").click();
        await page.getByText("Details", { exact: true }).click();
        await page.getByText("As the list of actions has it").scrollIntoViewIfNeeded();
      },
    },
    {
      name: "many",
      says: "350 actions in 16 groups: folded, those with something a flow can use first.",
      go: async (page) => {
        await browse(page, "sample.kite", many());
        await page.getByTestId("action-group-paper").click();
        await entry(page, "sample.paper.cut").click();
      },
    },
    {
      name: "many-usable",
      says: "The same 350, with only those a flow can use.",
      go: async (page) => {
        await browse(page, "sample.kite", many());
        await page.getByTestId("show-usable").click();
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
      },
      still: true,
    },
    {
      name: "in-the-inspector",
      says: "The same list where a step's action is chosen.",
      go: async (page) => {
        await workshop(page);
        await openFlow(page, "sample.kite");
        await page.getByTestId("step-item-fold").click();
        await page.getByTestId("pick-action").click();
        await expect(entry(page, "sample.paper.fold")).toBeVisible();
      },
    },
    {
      name: "in-add-step",
      says: "The same list where a step is added, under the other kinds of step.",
      go: async (page) => {
        await workshop(page);
        await openFlow(page, "sample.kite");
        await page.getByTestId("step-item-sheets").click();
        await page.getByTestId("add-step").click();
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
      },
      still: true,
    },
    {
      name: "published-flow",
      says: "A published version is open: nothing can be added to it, and why.",
      go: async (page) => {
        await browse(page, "sample.garden-round");
        await entry(page, "sample.kites.check_wind").click();
        await expect(page.getByTestId("add-action")).toBeDisabled();
      },
    },
    {
      name: "no-flow",
      says: "No flow is open: the list can be read all the same.",
      go: async (page) => {
        await workshop(page);
        await page.getByTestId("actions").click();
        await entry(page, "sample.kites.check_wind").click();
        await expect(page.getByTestId("used-by-sample.kite")).toBeVisible();
      },
    },
    {
      name: "lite",
      says: "Lite: its kinds of step, and the actions a step can run.",
      go: async (page) => {
        await page.goto("/");
        await page.getByTestId("source-lite").click();
        await page.getByTestId("part-paper-plane").click();
        await expect(page.getByTestId("flow-id")).toContainText("paper-plane");
        await page.getByTestId("actions").click();
        await page.getByTestId("action-inside:provider_turn").click();
        await expect(page.getByTestId("used-by-paper-plane").first()).toBeVisible();
      },
    },
    {
      name: "brain",
      says: "Brain: its actions, by category.",
      go: async (page) => {
        await openBuild(page);
        await page.getByTestId("actions").click();
        await page.getByTestId("action-step:Sample.AskActivity").click();
        await expect(page.getByTestId("used-by-sample-build").first()).toBeVisible();
      },
    },
    {
      name: "list-missing",
      says: "The folder has no list: the one the editor came with, and a line that says so.",
      go: async (page) => {
        await page.goto("/");
        await expect(page.getByTestId("flow-sample.review")).toBeVisible();
        await page.getByTestId("actions").click();
        await page.getByTestId("action-step:repos.find").click();
      },
    },
    {
      name: "list-unreadable",
      says: "Empty: the folder has a list that cannot be read.",
      go: async (page) => {
        await workshop(page, [], "{ broken");
        await page.getByTestId("actions").click();
        await expect(page.getByTestId("actions-empty")).toContainText("cannot be read");
      },
    },
  ] as Scene[]
).map((s) => ({ ...s, folder: "actions-view" }));
