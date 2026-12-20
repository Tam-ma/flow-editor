// @vitest-environment jsdom
/** The fields that stand in the place of JSON boxes: for a flow of each source. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ActionCatalog, SourceAdapter, ValueControl } from "@flow-editor/core";
import { brainCheckoutContract, createBrainAdapter } from "@flow-editor/source-brain";
import { desktopAdapter, desktopCatalog } from "@flow-editor/source-desktop";
import { liteAdapter, pinnedCatalog } from "@flow-editor/source-lite";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Inspector } from "../src/components/Inspector.tsx";
import { ValueField } from "../src/components/ValueField.tsx";
import { sourceOf } from "../src/sources.ts";
import { EditorStore } from "../src/store.ts";

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(cleanup);

const packages = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(packages, path), "utf8");
const brain = brainCheckoutContract(
  sourceOf("brain").contractFiles.map((name) => ({
    name,
    state: "present",
    text: read(`source-brain/fixtures/checkout/${name}`),
  })),
);

// biome-ignore lint/suspicious/noExplicitAny: the JSON of any source
type Json = any;
interface Made {
  adapter: SourceAdapter<Json>;
  catalog: ActionCatalog;
  text: string;
}
const desktop: Made = {
  adapter: desktopAdapter,
  catalog: desktopCatalog,
  text: read("source-desktop/fixtures/flows/sample.review/1.2.0.json"),
};
const lite: Made = {
  adapter: liteAdapter(1, pinnedCatalog),
  catalog: pinnedCatalog,
  text: read("source-lite/fixtures/packs/sample-pack/pack-1.1.1.json"),
};
const brainFlow: Made = {
  adapter: createBrainAdapter(brain.catalog, brain.errors),
  catalog: brain.catalog,
  text: read("source-brain/fixtures/flows/sample-build/1.1.0.json"),
};

type Read = (flow: string, range: string) => Promise<Record<string, unknown> | null>;
/** Opens a flow after `change` to its text, with a step of it, or the flow itself, in view. */
function show(of: Made, step: string | null, change = (t: string) => t, readParams?: Read) {
  const store = new EditorStore({ adapter: of.adapter, catalog: of.catalog });
  const was = change(of.text);
  store.open({ path: "/c/x.json", text: was });
  if (step) store.select(step);
  render(
    <Inspector
      store={store}
      catalog={of.catalog}
      flowIds={["sample-check"]}
      {...(readParams ? { readParams } : {})}
    />,
  );
  const text = () => store.getState().text;
  return { store, was, text, now: (): Json => JSON.parse(text()) };
}
/** The same for its JSON. */
const edited = (change: (d: Json) => void) => (t: string) => {
  const d = JSON.parse(t);
  change(d);
  return `${JSON.stringify(d, null, 2)}\n`;
};
const card = (d: Json, id = "draw") => d.workflows[1].stages.find((s: Json) => s.stage_id === id);
const plane = (d: Json, id: string) => d.workflows[0].stages.find((s: Json) => s.stage_id === id);
const activity = (d: Json, id: string) => d.root.activities.find((a: Json) => a.id === id);

const group = (name: string, at: HTMLElement = document.body) =>
  within(at).getByRole("group", { name });
const field = (name: string, at: HTMLElement = document.body) =>
  within(at).getByLabelText<HTMLInputElement & HTMLSelectElement>(name);
const set = (name: string, value: string, at?: HTMLElement) =>
  fireEvent.change(field(name, at), { target: { value } });
/** For a box that is written when the person leaves it. */
const write = (name: string, value: string, at?: HTMLElement) => {
  set(name, value, at);
  fireEvent.blur(field(name, at));
};
const press = (name: string | RegExp, at: HTMLElement = document.body) =>
  fireEvent.click(within(at).getByRole("button", { name }));
const pick = (name: string, label: string, at?: HTMLElement) => {
  const option = [...field(name, at).options].find((o) => o.textContent === label);
  if (!option) throw new Error(`${name} has no ${label}`);
  set(name, option.value, at);
};
const picked = (name: string, at?: HTMLElement) => field(name, at).selectedOptions[0]?.textContent;

describe("a list", () => {
  it("gets a row, loses one and changes the order", () => {
    const { now } = show(
      lite,
      "draw",
      edited((d) => (card(d).acceptance_checks = ["a", "b"])),
    );
    const at = group("Acceptance checks");
    set("Check 2", "b, with more", at);
    expect(card(now()).acceptance_checks).toEqual(["a", "b, with more"]);
    press("+ Add check", at);
    set("Check 3", "c", at);
    press("move check 3 up", at);
    expect(card(now()).acceptance_checks).toEqual(["a", "c", "b, with more"]);
    // The next press moves the same row.
    expect(document.activeElement?.getAttribute("aria-label")).toBe("move check 2 up");
    fireEvent.click(document.activeElement!);
    expect(card(now()).acceptance_checks).toEqual(["c", "a", "b, with more"]);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("move check 1 down");
    press("remove check 2", at);
    expect(card(now()).acceptance_checks).toEqual(["c", "b, with more"]);
  });

  it("is changed in one place of the file only", () => {
    const { was, text } = show(lite, "fold");
    void was;
    cleanup();
    const one = show({ ...lite, adapter: liteAdapter(0, pinnedCatalog) }, "fold");
    set("Max turns", "30", group("Call 1"));
    const before = one.was.split("\n");
    const after = one.text().split("\n");
    expect(after.filter((l, i) => l !== before[i]).map((l) => l.trim())).toEqual([
      '"max_turns": 30',
    ]);
    expect(text()).toBe(lite.text);
  });

  it("keeps an item that no field can show, as text", () => {
    const { now } = show(
      lite,
      "draw",
      edited((d) => (card(d).acceptance_checks = ["a", { odd: 1 }])),
    );
    const at = group("Acceptance checks");
    expect(JSON.parse(field("Check 2", at).value)).toEqual({ odd: 1 });
    expect(at.textContent).toContain("No field can show this value");
    set("Check 1", "z", at);
    expect(card(now()).acceptance_checks).toEqual(["z", { odd: 1 }]);
    write("Check 2", '{"odd": 2}', at);
    expect(card(now()).acceptance_checks).toEqual(["z", { odd: 2 }]);
    // Half of it is not written.
    write("Check 2", '{"odd": ', at);
    expect(card(now()).acceptance_checks).toEqual(["z", { odd: 2 }]);
    expect(at.textContent).toContain("This is not JSON yet");
  });

  it("is not longer or shorter than it may be", () => {
    const { now } = show(
      lite,
      "draw",
      edited((d) => {
        Object.assign(card(d), {
          kind: "fanout",
          spawn: [{ label: "One", workflow_id: "quick-card", role: "tester" }],
        });
      }),
    );
    const at = group("Spawn");
    expect(at.textContent).toContain("1 to 8");
    const remove = () =>
      within(at).getByRole<HTMLButtonElement>("button", { name: "remove child 1" });
    const add = () => within(at).getByRole<HTMLButtonElement>("button", { name: "+ Add child" });
    expect(remove().disabled).toBe(true);
    for (let i = 0; i < 7; i++) fireEvent.click(add());
    expect(card(now()).spawn).toHaveLength(8);
    expect(add().disabled).toBe(true);
    expect(add().title).toContain("8");
    expect(remove().disabled).toBe(false);
  });

  it("that is not there differs from an empty one", () => {
    const { now } = show(lite, "draw");
    const at = () => group("Exact calls");
    expect(at().textContent).toContain("Not set");
    press("+ Add call", at());
    press("remove call 1", at());
    expect(card(now()).exact_calls).toEqual([]);
    expect(at().textContent).not.toContain("Not set");
    press("Take the list away", at());
    expect(card(now())).not.toHaveProperty("exact_calls");
  });
});

describe("the fields of a Lite stage", () => {
  it("lead each outcome on with one choice, and say what the file has", () => {
    const { now } = show(lite, "draw");
    expect(picked("On pass")).toBe("cut");
    expect(field("On pass").closest(".field")!.textContent).toContain('{"goto": "cut"}');
    pick("On pass", "press");
    expect(card(now()).on_pass).toEqual({ goto: "press" });
    expect(picked("On fail")).toBe("Try again");
    pick("On fail", "Ask a person");
    expect(card(now()).on_fail).toBe("escalate");
    // One it must have cannot be taken away.
    expect([...field("On fail").options].map((o) => o.value)).not.toContain("");
    pick("On exhausted", "(not set)");
    expect(card(now())).not.toHaveProperty("on_exhausted");
  });

  it("show a route nobody offers, and leave it", () => {
    const odd = show(
      lite,
      "draw",
      edited((d) => (card(d).on_fail = { goto: "nowhere" })),
    );
    expect(picked("On fail")).toBe("nowhere (not one of these)");
    odd.store.setStepField("draw", ["title"], "Other");
    expect(card(odd.now()).on_fail).toEqual({ goto: "nowhere" });
    cleanup();
    const more = { goto: "cut", after: 3 };
    show(
      lite,
      "draw",
      edited((d) => (card(d).on_fail = more)),
    );
    expect(JSON.parse(field("On fail").value)).toEqual(more);
  });

  it("tick what the stage has to hand in, also for documents that count for another", () => {
    const { now } = show(lite, "draw");
    const at = group("Receipts required");
    const documents = group("Documents", at);
    expect(field("Test report", documents).checked).toBe(true);
    fireEvent.click(field("Patch", documents));
    expect(card(now()).requires.documents).toEqual(["test_report", "patch"]);
    fireEvent.click(field("Test report", documents));
    expect(card(now()).requires.documents).toEqual(["patch"]);
    fireEvent.click(field("The tests pass", at));
    expect(card(now()).requires.tests_pass).toBe(true);
    const aliases = group("Documents that count for another", at);
    pick("add document", "Plan", aliases);
    fireEvent.click(field("Summary", group("plan", aliases)));
    expect(card(now()).requires.document_aliases).toEqual({ plan: ["summary"] });
    press("remove plan", aliases);
    expect(card(now()).requires.document_aliases).toEqual({});
  });

  it("give each kind of call its own fields, and keep those two kinds share", () => {
    const { now } = show({ ...lite, adapter: liteAdapter(0, pinnedCatalog) }, "fold");
    const call = () => group("Call 1");
    expect(field("Max turns", call()).value).toBe("25");
    set("Kind of call", "git_action", call());
    expect(within(call()).queryByLabelText("Max turns")).toBeNull();
    expect(plane(now(), "fold").exact_calls[0].type).toBe("git_action");
    expect(plane(now(), "fold").exact_calls[1]).toEqual({
      type: "git_action",
      action_key: "status",
    });
  });

  it("say at once when a number is out of its range", () => {
    const { now } = show({ ...lite, adapter: liteAdapter(0, pinnedCatalog) }, "fold");
    set("Max turns", "501", group("Call 1"));
    expect(group("Call 1").textContent).toContain("This must be 1 to 500.");
    expect(plane(now(), "fold").exact_calls[0].max_turns).toBe(501);
  });

  it("show the marks of a playbook, and that the lower one is not above the other", () => {
    const { now, was, text } = show(lite, null);
    const plan = group("Plan");
    expect(field("Pass at", plan).value).toBe("0.75");
    set("Revise at", "0.8", plan);
    expect(now().workflows[1].gates.plan).toEqual({ pass_at: 0.75, revise_at: 0.8 });
    expect(plan.textContent).toContain('This may not be above "Pass at" (0.75).');
    set("Revise at", "0.5", plan);
    expect(plan.textContent).not.toContain("may not");
    expect(text()).toBe(was);
  });

  it("show a mark as the file writes it", () => {
    const { text } = show(lite, null, (t) => t.replaceAll('"pass_at": 0.75', '"pass_at": 0.750'));
    const plan = group("Plan");
    expect(field("Pass at", plan).value).toBe("0.750");
    set("Revise at", "0.6", plan);
    expect(text()).toContain('"pass_at": 0.750');
  });
});

describe("the fields of a Desktop flow", () => {
  const call = (d: Json) => d.stages.find((s: Json) => s.stage_id === "listing");
  const takes = {
    depth: { type: "integer", description: "How deep to look." },
    quiet: { type: "boolean", title: "Say nothing" },
    names: { type: "array" },
  };

  it("give a called flow what it declares, each with the field for its type", async () => {
    const asked = vi.fn(async () => takes);
    const { now } = show(desktop, "listing", undefined, asked);
    const at = group("Parameters");
    const depth = await within(at).findByLabelText("depth");
    expect(asked).toHaveBeenCalledWith("sample.repos.list", "^1");
    expect(at.textContent).toContain("How deep to look.");
    fireEvent.change(depth, { target: { value: "4" } });
    fireEvent.click(field("Say nothing", at));
    press("+ Add item", group("names", at));
    expect(call(now()).params).toEqual({ depth: 4, quiet: true, names: [""] });
  });

  it("show a parameter the called flow does not take, and let it go", async () => {
    const change = edited((d) => (call(d).params = { old: [1] }));
    const { now } = show(desktop, "listing", change, async () => takes);
    const at = group("Parameters");
    await within(at).findByLabelText("depth");
    expect(at.textContent).toContain("not an input of sample.repos.list");
    press("remove old", at);
    expect(call(now()).params).toEqual({});
  });

  it.each<[string, Read | undefined]>([
    ["cannot be read", async () => Promise.reject(new Error("gone"))],
    ["is not there", async () => null],
    ["nobody can ask for", undefined],
  ])("take any name, and any value, for a flow that %s", async (_, readParams) => {
    const { now } = show(desktop, "listing", undefined, readParams);
    const at = group("Parameters");
    await waitFor(() => expect(at.textContent).toContain("any name can be given"));
    set("new parameter", "since", at);
    press("Add", at);
    expect(call(now()).params).toEqual({ since: "" });
    const since = group("since", at);
    set("what since is", "number", since);
    set("since", "7", since);
    expect(call(now()).params).toEqual({ since: 7 });
    press("remove since", at);
    expect(call(now()).params).toEqual({});
  });

  it("take a default by the type of the parameter", () => {
    const change = edited((d) => {
      d.params = {
        on: { type: "boolean" },
        names: { type: "array", default: ["a", 2] },
        by: { type: "object", default: { a: 1 } },
        any: {},
      };
    });
    const { now } = show(desktop, null, change);
    const defaults = () =>
      Object.fromEntries(Object.entries<Json>(now().params).map(([k, p]) => [k, p.default]));
    pick("on default", "no");
    expect(defaults().on).toBe(false);
    pick("on default", "(not set)");
    expect(now().params.on).toEqual({ type: "boolean" });
    const items = group("names default");
    fireEvent.change(within(group("Item 1", items)).getByRole("textbox"), {
      target: { value: "b" },
    });
    expect(defaults().names).toEqual(["b", 2]);
    fireEvent.change(within(group("by default")).getByRole("spinbutton"), {
      target: { value: "5" },
    });
    expect(defaults().by).toEqual({ a: 5 });
    set("what any default is", "flag", group("any default"));
    expect(defaults().any).toBe(false);
  });

  it("keep a default that is not of the type", () => {
    const change = edited((d) => {
      d.params = { on: { type: "boolean", default: [1, { a: 2 }] } };
    });
    const { text, was } = show(desktop, null, change);
    expect(JSON.parse(field("on default").value)).toEqual([1, { a: 2 }]);
    fireEvent.focus(field("on default"));
    fireEvent.blur(field("on default"));
    expect(text()).toBe(was);
  });
});

describe("the fields of a Brain flow", () => {
  it("name the flows it starts, each with a range", () => {
    const { now } = show(brainFlow, null);
    const at = group("Sub-flows");
    set("sample-check", "~1.0.0", at);
    expect(now().requires.flows).toEqual({ "sample-check": "~1.0.0" });
    set("new flow", "sample-check", at);
    press("Add", at);
    expect(at.textContent).toContain('"sample-check" is there already.');
    set("new flow", "sample-more", at);
    press("Add", at);
    expect(now().requires.flows).toEqual({ "sample-check": "~1.0.0", "sample-more": "^1.0.0" });
    write("flow sample-check", "sample-other", at);
    // The new name is in the place of the old one.
    expect(Object.keys(now().requires.flows)).toEqual(["sample-other", "sample-more"]);
    press("remove sample-more", at);
    expect(now().requires.flows).toEqual({ "sample-other": "~1.0.0" });
  });

  it("tick the pools, of which one has to stay", () => {
    const { now } = show(brainFlow, null);
    const at = screen.getByRole("group", { name: "Pools" });
    const pools = () => now().customProperties["tamma:pools"];
    expect(field("desktop", at).disabled).toBe(true);
    fireEvent.click(field("saas", at));
    expect(pools()).toEqual(["desktop", "saas"]);
    fireEvent.click(field("desktop", at));
    expect(pools()).toEqual(["saas"]);
    expect(field("saas", at).disabled).toBe(true);
  });

  it("rename a variable in the steps too, once its id is whole", () => {
    const { now, text } = show(brainFlow, null);
    const row = () => group("Variable 5");
    expect(row().textContent).toContain("used by AskPerson, Summarise");
    set("Variable id", "reply", row());
    expect(text()).toContain("answerVariable");
    fireEvent.blur(field("Variable id", row()));
    expect(text()).not.toContain("answerVariable");
    expect(activity(now(), "AskPerson").answer.memoryReference.id).toBe("reply");
    expect(row().textContent).toContain("used by AskPerson, Summarise");
  });

  it("show where a variable is kept only when that is another place", () => {
    const change = edited((d) => (d.variables[1].storageDriverTypeName = "Other.Driver"));
    show(brainFlow, null, change);
    expect(within(group("Variable 1")).queryByLabelText("Kept by")).toBeNull();
    expect(field("Kept by", group("Variable 2")).value).toBe("Other.Driver");
  });

  it("start a variable of yes and no as the text the cell reads", () => {
    const { now } = show(brainFlow, null);
    const row = () => group("Variable 1");
    pick("Type", "Yes or no", row());
    pick("First value", "yes", row());
    expect(now().variables[0]).toMatchObject({ typeName: "Boolean", value: "true" });
  });

  it("put an output in one of the flow's variables, or in none", () => {
    const { now } = show(brainFlow, "AskPerson");
    const at = group("Outputs");
    expect(picked("Answer", at)).toBe("Answer");
    pick("Answer", "State", at);
    expect(activity(now(), "AskPerson").answer.memoryReference.id).toBe("stateVariable");
    pick("Answer", "(not set)", at);
    expect(activity(now(), "AskPerson").answer?.memoryReference).toBeUndefined();
  });

  it("show the bounded numbers in a text as rows, and keep how it was written", () => {
    const { now, text, was, store } = show(brainFlow, "Begin");
    const at = () => group("Retries");
    const held = () => activity(now(), "Begin").retriesJson.expression.value;
    expect(field("compile", at()).value).toBe("2");
    set("compile", "4", at());
    expect(held()).toBe('{"compile":4,"test":1}');
    set("compile", "9", at());
    expect(at().textContent).toContain("This must be 0 to 5.");
    expect(store.getState().issues.map((i) => i.code)).toEqual(["loosened-floor"]);
    set("compile", "2", at());
    expect(text()).toBe(was);
    set("new value", "lint", at());
    press("Add", at());
    expect(held()).toBe('{"compile":2,"test":1,"lint":0}');
  });

  it("keep a text whose JSON rows cannot show, and say what is wrong with it", () => {
    const change = (t: string) => t.replace('"{\\"compile\\":2,\\"test\\":1}"', '"[1, 2"');
    const { text, was } = show(brainFlow, "Begin", change);
    expect(was).not.toBe(brainFlow.text);
    expect(field("Retries").value).toBe("[1, 2");
    fireEvent.blur(field("Retries"));
    expect(text()).toBe(was);
    write("Retries", '{"compile": 1}');
    expect(field("compile", group("Retries")).value).toBe("1");
  });

  it("check a text with JSON of which nobody says what it holds, and say why it is a text", () => {
    const { now } = show(brainFlow, "WriteDocs");
    const at = () => field("Task").closest<HTMLElement>(".field")!;
    expect(at().textContent).toContain("The text is not JSON.");
    expect(at().textContent).toContain("The catalog does not say what this JSON holds");
    set("Task", '{"a": 1}');
    expect(at().textContent).not.toContain("The text is not JSON.");
    expect(activity(now(), "WriteDocs").taskJson.expression.value).toBe('{"a": 1}');
  });

  it("offer what a join can wait for", () => {
    const { now } = show(brainFlow, "Meet");
    expect(field("Mode").value).toBe("WaitAllActive");
    set("Mode", "WaitAny");
    expect(activity(now(), "Meet").mode.expression.value).toBe("WaitAny");
  });
});

describe("leaving a field", () => {
  it.each<[string, Made, string | null]>([
    ["a Desktop flow", desktop, null],
    ["a Desktop call", desktop, "listing"],
    ["a Lite playbook", lite, null],
    ["a Lite stage", lite, "wrap"],
    ["a Brain flow", brainFlow, null],
    ["a Brain step", brainFlow, "Begin"],
    ["a Brain step with outputs", brainFlow, "AskPerson"],
  ])("changes nothing in %s", (_, of, step) => {
    const { text, was } = show(of, step);
    const boxes = document.querySelectorAll("input, textarea, select");
    expect(boxes.length).toBeGreaterThan(3);
    for (const box of boxes) {
      fireEvent.focus(box);
      fireEvent.blur(box);
    }
    expect(text()).toBe(was);
  });
});

/** A field with nothing around it. */
function Held(props: { control: ValueControl; value: unknown; seen: (v: unknown) => void }) {
  const [value, setValue] = useState(props.value);
  return (
    <ValueField
      id="v"
      label="It"
      control={props.control}
      value={value}
      onChange={(v) => {
        setValue(v);
        props.seen(v);
      }}
    />
  );
}
describe("a value alone", () => {
  const held = (control: ValueControl, value: unknown) => {
    const seen = vi.fn();
    render(<Held control={control} value={value} seen={seen} />);
    return () => seen.mock.lastCall?.[0];
  };

  it("that may be anything is first of a kind, then a value of it", () => {
    const last = held({ type: "any" }, undefined);
    const kind = (to: string) => set("what It is", to);
    kind("list");
    expect(last()).toEqual([]);
    press("+ Add item");
    expect(last()).toEqual([""]);
    set("what Item 1 is", "group");
    expect(last()).toEqual([{}]);
    kind("null");
    expect(last()).toBeNull();
    kind("");
    expect(last()).toBeUndefined();
  });

  it("keeps what another kind of group does not know", () => {
    const text: ValueControl = { type: "text" };
    const last = held(
      {
        type: "variant",
        tag: "type",
        label: "Kind",
        variants: [
          {
            id: "a",
            label: "A",
            fields: [
              { name: "both", label: "Both", control: text },
              { name: "only", label: "Only", control: text },
            ],
            start: { type: "a" },
          },
          {
            id: "b",
            label: "B",
            fields: [
              { name: "both", label: "Both", control: text },
              { name: "new", label: "New", control: text, required: true },
            ],
            start: { type: "b", new: "" },
          },
        ],
      },
      { type: "a", both: "1", only: "2", odd: [3] },
    );
    expect(JSON.parse(field("odd").value)).toEqual([3]);
    set("Kind", "b");
    expect(last()).toEqual({ type: "b", new: "", both: "1", odd: [3] });
  });

  it("keeps a tick nobody offers, until it is taken out", () => {
    const last = held({ type: "checks", options: [{ value: "a", label: "A" }] }, ["a", "old"]);
    fireEvent.click(field("A"));
    expect(last()).toEqual(["old"]);
    fireEvent.click(field("old (not one of these)"));
    expect(last()).toEqual([]);
  });

  it("with a name like one of JavaScript's own is a name like another", () => {
    const last = held(
      {
        type: "entries",
        key: { label: "name" },
        value: { type: "text" },
        noun: "value",
        start: "",
      },
      JSON.parse('{"__proto__": "a", "b": "c"}'),
    );
    set("b", "d");
    expect(JSON.stringify(last())).toBe('{"__proto__":"a","b":"d"}');
  });
});

it("undoes each part of a group by itself", () => {
  const { store, now } = show(lite, null);
  set("Pass at", "0.9", group("Plan"));
  set("Pass at", "0.95", group("Plan"));
  set("Pass at", "0.85", group("Gate"));
  act(() => store.undo());
  expect(now().workflows[1].gates).toMatchObject({
    plan: { pass_at: 0.95 },
    gate: { pass_at: 0.8 },
  });
  act(() => store.undo());
  expect(now().workflows[1].gates.plan.pass_at).toBe(0.75);
});
