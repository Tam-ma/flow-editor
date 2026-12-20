// @vitest-environment jsdom
/**
 * The inspector takes nothing out of a file that the person did not change: for a flow of each
 * source.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ActionCatalog, MAX_DEPTH, type SourceAdapter } from "@flow-editor/core";
import { brainCheckoutContract, createBrainAdapter } from "@flow-editor/source-brain";
import { desktopAdapter, desktopCatalog } from "@flow-editor/source-desktop";
import { liteAdapter, pinnedCatalog } from "@flow-editor/source-lite";
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { Inspector } from "../src/components/Inspector.tsx";
import { sourceOf } from "../src/sources.ts";
import { EditorStore } from "../src/store.ts";

const packages = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(packages, path), "utf8");
const brain = brainCheckoutContract(
  sourceOf("brain").contractFiles.map((name) => ({
    state: "present" as const,
    name,
    text: read(`source-brain/fixtures/checkout/${name}`),
  })),
);

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

interface Made {
  // biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
  adapter: SourceAdapter<any>;
  catalog: ActionCatalog;
  text: string;
}
// biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
const made = (adapter: SourceAdapter<any>, catalog: ActionCatalog, text: string): Made => ({
  adapter,
  catalog,
  text,
});
const desktop = made(
  desktopAdapter,
  desktopCatalog,
  read("source-desktop/fixtures/flows/sample.review/1.2.0.json"),
);
const lite = made(
  liteAdapter(1, pinnedCatalog),
  pinnedCatalog,
  read("source-lite/fixtures/packs/sample-pack/pack-1.1.1.json"),
);
const brainFlow = made(
  createBrainAdapter(brain.catalog, brain.errors),
  brain.catalog,
  read("source-brain/fixtures/flows/sample-build/1.1.0.json"),
);

/** Where {@link nested} lists go in the text of a flow: some stacks are too small to write them. */
const NESTED = "@nested";
const nested = (n: number) => `${"[".repeat(n)}${"]".repeat(n)}`;

/**
 * Opens a flow after `change` to its JSON, with a step of it, or the flow itself, in view. `levels`
 * is how many lists are in each other where the change put {@link NESTED}.
 */
// biome-ignore lint/suspicious/noExplicitAny: the JSON of any source
function show(of: Made, step: string | null, change: (doc: any) => void, levels = 0) {
  const doc = JSON.parse(of.text);
  change(doc);
  const store = new EditorStore({ adapter: of.adapter, catalog: of.catalog });
  const text = `${JSON.stringify(doc, null, 2)}\n`.replace(`"${NESTED}"`, nested(levels));
  store.open({ path: "/c/x.json", text });
  if (step) store.select(step);
  render(<Inspector store={store} catalog={of.catalog} flowIds={[]} />);
  // biome-ignore lint/suspicious/noExplicitAny: the JSON of any source
  const now = (): any => JSON.parse(store.getState().text);
  return { store, now, was: store.getState().text };
}
// biome-ignore lint/suspicious/noExplicitAny: the JSON of any source
const stage = (doc: any, id: string) => doc.stages.find((s: any) => s.stage_id === id);
// biome-ignore lint/suspicious/noExplicitAny: the JSON of any source
const activity = (doc: any, id: string) => doc.root.activities.find((a: any) => a.id === id);
// biome-ignore lint/suspicious/noExplicitAny: the JSON of any source
const liteStage = (doc: any) => doc.workflows[1].stages[0];

const LINES = "one\ntwo  three\n\nfour";
// biome-ignore lint/suspicious/noExplicitAny: the JSON of any source
type At = (doc: any) => any;
const TEXTS: [string, Made, string | null, string, (doc: never) => void, At][] = [
  [
    "Desktop's title",
    desktop,
    null,
    "Title",
    (d: { title: string }) => {
      d.title = LINES;
    },
    (d) => d.title,
  ],
  [
    "Desktop's condition",
    desktop,
    "any",
    "case 1 when",
    (d) => {
      stage(d, "any").cases[0].when = LINES;
    },
    (d) => stage(d, "any").cases[0].when,
  ],
  [
    "a Desktop parameter's default",
    desktop,
    null,
    "note default",
    (d: { params: object }) =>
      void Object.assign(d.params, { note: { type: "string", default: LINES } }),
    (d) => d.params.note.default,
  ],
  [
    "a Desktop step's role",
    desktop,
    "scan",
    "Role",
    (d) => {
      stage(d, "scan").role = LINES;
    },
    (d) => stage(d, "scan").role,
  ],
  [
    "a Lite stage's title",
    lite,
    "draw",
    "Title",
    (d) => {
      liteStage(d).title = LINES;
    },
    (d) => liteStage(d).title,
  ],
  [
    "a Brain step's name",
    brainFlow,
    "Begin",
    "Name",
    (d) => {
      activity(d, "Begin").name = LINES;
    },
    (d) => activity(d, "Begin").name,
  ],
  [
    "a Brain input",
    brainFlow,
    "WriteDocs",
    "taskJson",
    (d) => {
      activity(d, "WriteDocs").taskJson.expression.value = LINES;
    },
    (d) => activity(d, "WriteDocs").taskJson.expression.value,
  ],
];

describe("a text with line breaks, in a field that usually has one line", () => {
  it.each(TEXTS)("keeps them in %s", async (_, of, step, label, change, at) => {
    const { now } = show(of, step, change as (d: unknown) => void);
    const field = screen.getAllByLabelText(label)[0] as HTMLTextAreaElement;
    expect(field.value).toBe(LINES);
    await userEvent.type(field, "!");
    expect(at(now())).toBe(`${LINES}!`);
  });

  it("stays the field it is while the last line break is taken out", async () => {
    const { now } = show(desktop, null, (d) => {
      d.title = "a\n";
    });
    const field = screen.getByLabelText("Title");
    await userEvent.type(field, "{Backspace}b");
    expect(now().title).toBe("ab");
    expect(document.activeElement).toBe(field);
  });

  it("keeps the items of a list that lines cannot show", async () => {
    const roots = ["one\ntwo", "", "three"];
    const { store, was } = show(desktop, "scan", (d) => {
      stage(d, "scan").params.roots = roots;
    });
    const field = screen.getByLabelText("roots") as HTMLTextAreaElement;
    expect(JSON.parse(field.value)).toEqual(roots);
    await userEvent.click(field);
    await userEvent.tab();
    expect(store.getState().text).toBe(was);
  });

  it("keeps a trigger outcome that has a comma in it", async () => {
    const { store, was, now } = show(desktop, null, (d) => {
      d.triggers["project-opened"] = { outcomes: ["a, b", " c"] };
    });
    const field = screen.getAllByLabelText("Expects outcomes")[1] as HTMLInputElement;
    await userEvent.click(field);
    await userEvent.tab();
    expect(store.getState().text).toBe(was);
    expect(JSON.parse(field.value)).toEqual(["a, b", " c"]);
    expect(now().triggers["project-opened"].outcomes).toEqual(["a, b", " c"]);
  });
});

const EMPTY: [string, Made, string | null, string, (doc: never) => void, At][] = [
  [
    "a Desktop step's title",
    desktop,
    "scan",
    "Title",
    (d) => {
      stage(d, "scan").title = "";
    },
    (d) => stage(d, "scan"),
  ],
  [
    "a Desktop step's role",
    desktop,
    "scan",
    "Role",
    (d) => {
      stage(d, "scan").role = "";
    },
    (d) => stage(d, "scan"),
  ],
  [
    "a Desktop condition",
    desktop,
    "again",
    "Until",
    (d) => {
      stage(d, "again").until = "";
    },
    (d) => stage(d, "again"),
  ],
  [
    "a Lite stage's template",
    lite,
    "draw",
    "Template",
    (d) => {
      liteStage(d).template = "";
    },
    liteStage,
  ],
  [
    "a Brain step's name",
    brainFlow,
    "Begin",
    "Name",
    (d) => {
      activity(d, "Begin").name = "";
    },
    (d) => activity(d, "Begin"),
  ],
  [
    "a Brain input",
    brainFlow,
    "WriteDocs",
    "taskJson",
    (d) => {
      activity(d, "WriteDocs").taskJson.expression.value = "";
    },
    (d) => activity(d, "WriteDocs"),
  ],
];

describe("a field that holds an empty text", () => {
  it.each(EMPTY)(
    "changes nothing when it is only passed: %s",
    async (_, of, step, label, change) => {
      const { store, was } = show(of, step, change as (d: unknown) => void);
      const field = screen.getAllByLabelText(label)[0] as HTMLInputElement;
      expect(field.value).toBe("");
      await userEvent.click(field);
      await userEvent.tab();
      expect(store.getState().text).toBe(was);
      expect(store.getState().canUndo).toBe(false);
    },
  );

  it("goes away when the person empties it", async () => {
    const { now } = show(desktop, "scan", (d) => {
      stage(d, "scan").title = "x";
    });
    await userEvent.type(screen.getByLabelText("Title"), "{Backspace}");
    await userEvent.tab();
    expect(stage(now(), "scan")).not.toHaveProperty("title");
  });
});

describe("a route from a step to itself", () => {
  const shown = (label: string) =>
    (screen.getByLabelText(label) as HTMLSelectElement).selectedOptions[0]?.textContent;

  it("is shown as that in a Desktop flow", () => {
    show(desktop, "scan", (d) => {
      const s = stage(d, "scan");
      s.next = "scan";
      s.on = { ...s.on, failed: "scan" };
    });
    expect(shown("Next")).toBe("scan (this step)");
    expect(shown("on failed")).toBe("scan (this step)");
  });

  it("is shown as that in a Desktop case", () => {
    show(desktop, "any", (d) => {
      stage(d, "any").cases[0].goto = "any";
    });
    expect(shown("case 1 goto")).toBe("any (this step)");
  });

  it("is shown as the file has it in a Lite stage", () => {
    show(lite, "draw", (d) => {
      liteStage(d).on_fail = { goto: "draw" };
    });
    const field = screen.getByLabelText("On fail") as HTMLTextAreaElement;
    expect(JSON.parse(field.value)).toEqual({ goto: "draw" });
    expect(screen.getByTestId("inspector").textContent).not.toContain("(missing)");
  });

  it("is shown as that in a Brain flow", () => {
    show(brainFlow, "Pick", (d) => {
      for (const c of d.root.connections) {
        if (c.source.activity === "Pick" && c.source.port === "Run") c.target.activity = "Pick";
      }
    });
    expect(shown("on Run")).toBe("Pick (this step)");
  });
});

describe("an outcome that leads to several steps", () => {
  it("can be cleared, and led to one step", async () => {
    const { store } = show(brainFlow, "Pick", () => {});
    const several = () =>
      act(() => void store.setStepField("Pick", ["on", "Run"], ["RunTask", "AskPerson"]));
    const leads = () =>
      JSON.parse(store.getState().text)
        .root.connections.filter(
          // biome-ignore lint/suspicious/noExplicitAny: the JSON of any source
          (c: any) => c.source.activity === "Pick" && c.source.port === "Run",
        )
        // biome-ignore lint/suspicious/noExplicitAny: the JSON of any source
        .map((c: any) => c.target.activity);
    const field = () => screen.getByLabelText("on Run") as HTMLSelectElement;
    several();
    expect(field().selectedOptions[0]!.textContent).toBe("RunTask and AskPerson, side by side");
    await userEvent.selectOptions(field(), "(nowhere)");
    expect(leads()).toEqual([]);
    several();
    await userEvent.selectOptions(field(), "Split");
    expect(leads()).toEqual(["Split"]);
  });
});

describe("a value nested deeper than anyone can read", () => {
  const flows: [string, Made, (doc: never) => void][] = [
    [
      "Desktop",
      desktop,
      (d: { params: object }) => void Object.assign(d.params, { x: { default: NESTED } }),
    ],
    ["Lite", lite, (d: object) => void Object.assign(liteStage(d), { x: NESTED })],
    [
      "Brain",
      brainFlow,
      (d: { variables: object[] }) => void Object.assign(d.variables[0]!, { value: NESTED }),
    ],
  ];

  it.each(flows)("is said to be that in a %s flow, and crashes nothing", (_, of, change) => {
    const { store } = show(of, null, change as (d: unknown) => void, 3000);
    expect(store.getState().issues).toMatchObject([
      { code: "parse", message: expect.stringContaining("nested") },
    ]);
    expect(screen.getByTestId("inspector")).toBeTruthy();
  });

  // Desktop's reader stops at 127 levels, before the editor's limit, and so does the editor for it.
  const limit = (source: string) => (source === "Desktop" ? 120 : MAX_DEPTH - 10);

  it.each(flows)(
    "is read, shown and written in a %s flow up to the limit",
    (source, of, change) => {
      const { store, was } = show(of, null, change as (d: unknown) => void, limit(source));
      expect(store.getState().issues.map((i) => i.code)).not.toContain("parse");
      expect(store.getState().doc).not.toBeNull();
      store.setField(["title"], "Another");
      expect(store.getState().text).not.toBe(was);
      expect(store.getState().text).toContain(nested(limit(source)));
    },
  );

  it("is said to be too deep for Desktop past its reader's limit", () => {
    const [, of, change] = flows[0]!;
    const { store } = show(of, null, change as (d: unknown) => void, 150);
    expect(store.getState().issues).toMatchObject([
      { code: "parse", message: expect.stringContaining("nested more than 127 deep") },
    ]);
  });
});
