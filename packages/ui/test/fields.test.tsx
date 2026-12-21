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
import { subtitleOf } from "../src/components/GraphView.tsx";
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
    // Not having the list is not the same as having an empty one, in the file.
    press("Remove all", at());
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
    const depth = await within(at).findByLabelText("Depth");
    expect(asked).toHaveBeenCalledWith("sample.repos.list", "^1");
    expect(at.textContent).toContain("How deep to look.");
    fireEvent.change(depth, { target: { value: "4" } });
    pick("Say nothing", "yes", at);
    press("+ Add item", group("Names", at));
    expect(call(now()).params).toEqual({ depth: 4, quiet: true, names: [""] });
  });

  it("show a parameter the called flow does not take, and let it go", async () => {
    const change = edited((d) => (call(d).params = { old: [1] }));
    const { now } = show(desktop, "listing", change, async () => takes);
    const at = group("Parameters");
    await within(at).findByLabelText("Depth");
    expect(at.textContent).toContain("not an input of sample.repos.list");
    press("remove Old", at);
    expect(call(now()).params).toEqual({});
  });

  it.each<[string, Read | undefined]>([
    ["cannot be read", vi.fn(async () => Promise.reject(new Error("gone")))],
    ["is not there", vi.fn(async () => null)],
    ["nobody can ask for", undefined],
  ])("take any name, and any value, for a flow that %s", async (_, readParams) => {
    const { now } = show(desktop, "listing", undefined, readParams);
    const at = group("Parameters");
    if (readParams) {
      expect(readParams).toHaveBeenCalledWith("sample.repos.list", "^1");
      // While it is asked, the form says so; only the answer makes it open to any name.
      expect(at.textContent).toContain("Looking up what sample.repos.list takes");
    }
    await waitFor(() => expect(at.textContent).toContain("any name can be given"));
    expect(at.textContent).not.toContain("Looking up");
    set("new parameter", "since", at);
    press("Add", at);
    expect(call(now()).params).toEqual({ since: "" });
    const since = group("Since", at);
    set("what Since is", "number", since);
    set("Since", "7", since);
    expect(call(now()).params).toEqual({ since: 7 });
    press("remove Since", at);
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
    set("a", "5", group("by default"));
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
    expect(at().textContent).toContain("Nothing says what this JSON holds");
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
    expect(JSON.parse(field("Odd").value)).toEqual([3]);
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

/** The words under a field that say what is wrong with it, as a screen reader finds them. */
const said = (box: HTMLElement) =>
  (box.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" | ");
/** Whether `b` comes after `a` on the page. */
const after = (a: Element, b: Element) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("a time", () => {
  const limits = () => group("Limits");
  const unit = (name: string, at?: HTMLElement) => picked(`${name} unit`, at);
  const limit = (d: Json) => d.workflows[1].limits;

  it("has a plain name, its unit, and its limits in words", () => {
    show(lite, null);
    const at = limits();
    expect([field("Run time limit", at).value, unit("Run time limit", at)]).toEqual(["2", "hours"]);
    expect([field("Step time limit", at).value, unit("Step time limit", at)]).toEqual([
      "10",
      "minutes",
    ]);
    const run = field("Run time limit", at).closest(".field")!;
    expect(run.textContent).toContain("1 minute to 2 days");
    expect(run.textContent).not.toContain("run_ttl_ms");
    expect(run.querySelector("label")?.getAttribute("title")).toBe("run_ttl_ms");
    expect(run.textContent).toContain("0 means no limit");
    expect(field("Step time limit", at).closest(".field")!.textContent).toContain(
      "10 seconds to 2 days",
    );
    // The units a time kept in milliseconds can be in.
    expect([...field("Run time limit unit", at).options].map((o) => o.textContent)).toEqual([
      "ms",
      "seconds",
      "minutes",
      "hours",
      "days",
    ]);
  });

  it("is not changed by opening it, going through it or changing its unit only", () => {
    const { text, was } = show(lite, null);
    const at = limits();
    for (const box of at.querySelectorAll("input, select")) {
      fireEvent.focus(box);
      fireEvent.blur(box);
    }
    pick("Run time limit unit", "minutes", at);
    expect(field("Run time limit", at).value).toBe("120");
    pick("Run time limit unit", "ms", at);
    expect(field("Run time limit", at).value).toBe("7200000");
    pick("Run time limit unit", "days", at);
    expect(text()).toBe(was);
  });

  it("is written in milliseconds, whatever unit it is typed in", () => {
    const { now } = show(lite, null);
    const at = limits();
    set("Run time limit", "1.5", at);
    expect(limit(now()).run_ttl_ms).toBe(5_400_000);
    pick("Step time limit unit", "seconds", at);
    set("Step time limit", "90.5", at);
    expect(limit(now()).step_ttl_ms).toBe(90_500);
    // It stays in the unit it was typed in.
    expect([field("Step time limit", at).value, unit("Step time limit", at)]).toEqual([
      "90.5",
      "seconds",
    ]);
  });

  it("is shown exactly in a smaller unit when it is not whole in a bigger one", () => {
    const { text, was } = show(
      lite,
      null,
      edited((d) => (limit(d).step_ttl_ms = 90_500)),
    );
    const at = limits();
    expect([field("Step time limit", at).value, unit("Step time limit", at)]).toEqual([
      "90500",
      "ms",
    ]);
    pick("Step time limit unit", "seconds", at);
    expect(field("Step time limit", at).value).toBe("90.5");
    // Minutes cannot show it: the box says what it is, and nothing is rounded or written.
    pick("Step time limit unit", "minutes", at);
    expect(field("Step time limit", at).value).toBe("");
    expect(field("Step time limit", at).closest(".field")!.textContent).toContain(
      "It is still 90,500 ms",
    );
    expect(text()).toBe(was);
  });

  it("that is not whole milliseconds says so, and writes nothing", () => {
    const { text, was } = show(lite, null);
    const at = limits();
    pick("Run time limit unit", "seconds", at);
    set("Run time limit", "7200.0005", at);
    const box = field("Run time limit", at);
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(said(box)).toContain("whole number of milliseconds");
    set("Run time limit", "soon", at);
    expect(said(box)).toContain("not a number");
    expect(text()).toBe(was);
  });

  it("is checked against its limits in milliseconds, and 0 means no limit", () => {
    const { now } = show(lite, null);
    const at = limits();
    pick("Run time limit unit", "days", at);
    set("Run time limit", "3", at);
    expect(limit(now()).run_ttl_ms).toBe(259_200_000);
    const box = field("Run time limit", at);
    expect(screen.getByTestId("loosened-run_ttl_ms").textContent).toBe(
      "The most the app allows is 2 days.",
    );
    expect(said(box)).toContain("The most the app allows is 2 days.");
    set("Run time limit", "0", at);
    expect(limit(now()).run_ttl_ms).toBe(0);
    expect(screen.queryByTestId("loosened-run_ttl_ms")).toBeNull();
  });

  it("that is missing stays missing, and one that is not a number stays as text", () => {
    const { text, was, now } = show(
      lite,
      null,
      edited((d) => {
        delete limit(d).wait_ttl_ms;
        limit(d).suspension_ttl_ms = "2h";
      }),
    );
    const at = limits();
    expect(field("Wait time limit", at).value).toBe("");
    fireEvent.focus(field("Wait time limit", at));
    fireEvent.blur(field("Wait time limit", at));
    expect(field("Suspension time limit", at).value).toBe('"2h"');
    expect(field("Suspension time limit", at).closest(".field")!.textContent).toContain(
      "No field can show this value",
    );
    expect(text()).toBe(was);
    // Without a value it starts in the unit of its lower bound: 1 second.
    expect(picked("Wait time limit unit", at)).toBe("seconds");
    set("Wait time limit", "5", at);
    expect(limit(now()).wait_ttl_ms).toBe(5_000);
  });

  it("of a Desktop step and its retry has its unit too", () => {
    const { now } = show(desktop, "settle");
    const stage = (id: string) => now().stages.find((s: Json) => s.stage_id === id);
    expect([field("Duration").value, unit("Duration")]).toEqual(["500", "ms"]);
    expect([field("Timeout").value, unit("Timeout")]).toEqual(["1", "seconds"]);
    set("Timeout", "0");
    expect(said(field("Timeout"))).toContain("This must be at least 1 ms.");
    set("Timeout", "2");
    expect(stage("settle").timeout_ms).toBe(2000);
    cleanup();
    const scan = show(desktop, "scan");
    set("Backoff", "3");
    expect(scan.now().stages[0].retry).toEqual({ max: 2, backoff_ms: 3000 });
  });

  it("of a Desktop trigger is kept in seconds", () => {
    const { now } = show(desktop, null);
    const at = screen.getByTestId("trigger-project-opened");
    expect([field("Skip if done within", at).value, unit("Skip if done within", at)]).toEqual([
      "",
      "seconds",
    ]);
    pick("Skip if done within unit", "hours", at);
    set("Skip if done within", "1", at);
    expect(now().triggers["project-opened"].skip_if_completed_within_secs).toBe(3600);
    expect([...field("Skip if done within unit", at).options].map((o) => o.value)).not.toContain(
      "ms",
    );
  });

  it("of a Brain step is kept in seconds, and as the file writes it", () => {
    const { now, text, was } = show(brainFlow, "AskPerson");
    expect([field("Timeout").value, unit("Timeout")]).toEqual(["1", "hours"]);
    pick("Timeout unit", "minutes");
    expect(field("Timeout").value).toBe("60");
    expect(text()).toBe(was);
    // In minutes now: a thousandth of one is not a whole number of seconds.
    set("Timeout", "0.001");
    expect(said(field("Timeout"))).toContain("whole number of seconds");
    set("Timeout", "90");
    expect(activity(now(), "AskPerson").timeoutSeconds.expression.value).toBe(5400);
  });

  it("is said in words on the step in the graph", () => {
    const node = { id: "settle", kind: "wait" } as Parameters<typeof subtitleOf>[0];
    expect(subtitleOf(node, { timeout_ms: 1000 })).toBe("times out after 1 second");
    expect(subtitleOf(node, { timeout_ms: 90_500 })).toBe("times out after 90,500 ms");
  });
});

describe("what is wrong with a field", () => {
  it("is said under it, and tied to it", () => {
    show(lite, null);
    const plan = group("Plan");
    set("Revise at", "0.8", plan);
    const box = field("Revise at", plan);
    const wrong = box.closest(".field")!.querySelector(".loosened")!;
    expect(wrong.textContent).toBe('This may not be above "Pass at" (0.75).');
    expect(after(box, wrong)).toBe(true);
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(said(box)).toContain("may not be above");
    expect(field("Pass at", plan).getAttribute("aria-invalid")).not.toBe("true");
  });

  it("of an input of a step is said under it too", () => {
    // Given in the step, not taken from a parameter of the flow.
    show(
      desktop,
      "scan",
      edited((d) => (d.stages[0].params.max_depth = 2)),
    );
    set("Max depth", "9");
    const box = field("Max depth");
    const wrong = screen.getByTestId("loosened-max_depth");
    expect(after(box, wrong)).toBe(true);
    expect(said(box)).toContain("The most the app allows is 6.");
  });
});

describe("a type", () => {
  it("of a Desktop parameter is said in words, and written in the file's", () => {
    const change = edited((d) => (d.params.odd = { type: "date" }));
    const { now, text, was } = show(desktop, null, change);
    const options = [...field("depth type").options].map((o) => o.textContent);
    expect(options).toEqual([
      "(any type)",
      "Text",
      "Whole number",
      "Number",
      "Yes or no",
      "List",
      "Group",
    ]);
    expect(picked("depth type")).toBe("Whole number");
    // A type the editor does not know is shown as it is, and stays.
    expect(picked("odd type")).toBe("date (not one of these)");
    fireEvent.focus(field("odd type"));
    fireEvent.blur(field("odd type"));
    expect(text()).toBe(was);
    pick("depth type", "Number");
    expect(now().params.depth.type).toBe("number");
  });

  it("of a Brain variable is said in the same words", () => {
    show(brainFlow, null);
    const types = [...field("Type", group("Variable 1")).options].map((o) => o.textContent);
    expect(types).toEqual(
      expect.arrayContaining(["Text", "Yes or no", "Whole number", "Number", "Any type"]),
    );
  });

  it("of a value that may be anything is said in the same words", () => {
    show(
      desktop,
      null,
      edited((d) => (d.params = { any: {} })),
    );
    const kinds = [...field("what any default is").options].map((o) => o.textContent);
    expect(kinds).toEqual([
      "(not set)",
      "Text",
      "Number",
      "Yes or no",
      "List",
      "Group",
      "Empty (null)",
    ]);
  });
});

describe("a number being typed", () => {
  const paper = { ...lite, adapter: liteAdapter(0, pinnedCatalog) };
  const turns = (d: Json) => plane(d, "fold").exact_calls[0];
  const box = () => field("Max turns", group("Call 1"));

  it.each([
    ["1e", /not a number/],
    ["-", /not a number/],
    ["1.", /not a number/],
    ["2.5", /whole number/],
  ])("that is %s stays as typed, says what is wrong, and keeps the old value", (typed, why) => {
    const { now, text, was, store } = show(paper, "fold");
    set("Max turns", typed, group("Call 1"));
    fireEvent.blur(box());
    expect(turns(now()).max_turns).toBe(25);
    expect(text()).toBe(was);
    expect(box().value).toBe(typed);
    expect(box().getAttribute("aria-invalid")).toBe("true");
    expect(said(box())).toMatch(why);
    expect(store.getState().issues).toEqual([]);
  });

  it("that reads as a number is written, -0 as 0 and 1e3 as 1000", () => {
    const { now, text } = show(paper, "fold");
    set("Max turns", "-0", group("Call 1"));
    expect(Object.is(turns(now()).max_turns, 0)).toBe(true);
    expect(text()).toMatch(/"max_turns": 0\n/);
    set("Max turns", "1e3", group("Call 1"));
    expect(turns(now()).max_turns).toBe(1000);
    expect(said(box())).toContain("This must be 1 to 500.");
  });

  it("that is cleared on purpose is taken away, and the box says it is not set", () => {
    const { now } = show(paper, "fold");
    set("Max turns", "", group("Call 1"));
    expect(turns(now())).not.toHaveProperty("max_turns");
    expect(box().placeholder).toBe("not set");
  });

  it("that must be there is not taken away by clearing it", () => {
    const { now, text, was } = show(desktop, "again");
    set("Max iterations", "");
    fireEvent.blur(field("Max iterations"));
    expect(text()).toBe(was);
    expect(now().stages.find((s: Json) => s.stage_id === "again").max_iterations).toBeDefined();
  });
});

describe("a draft", () => {
  it("is dropped when undo changes the list under it", () => {
    const odd = [{ a: 1 }, { b: 1 }, { b: 1 }];
    const { store, now } = show(
      lite,
      "draw",
      edited((d) => (card(d).acceptance_checks = odd)),
    );
    const at = () => group("Acceptance checks");
    press("remove check 1", at());
    // Written when the box is left.
    set("Check 2", '{"b": 2}', at());
    act(() => store.undo());
    fireEvent.blur(field("Check 2", at()));
    expect(card(now()).acceptance_checks).toEqual(odd);
  });

  it("stays with its step when another one is picked before it is left", () => {
    const both = edited((d) => {
      card(d).acceptance_checks = [{ a: 1 }];
      card(d, "cut").acceptance_checks = [{ a: 1 }];
    });
    const { store, now } = show(lite, "draw", both);
    set("Check 1", '{"a": 2}', group("Acceptance checks"));
    act(() => store.select("cut"));
    fireEvent.blur(field("Check 1", group("Acceptance checks")));
    expect(card(now(), "cut").acceptance_checks).toEqual([{ a: 1 }]);
  });
});

describe("a list of numbers written in their own way", () => {
  const big = (items: string) => (t: string) =>
    edited((d) => (d.params.big = { type: "array", default: "ITEMS" }))(t).replace(
      '"ITEMS"',
      `[${items}]`,
    );
  /** The items of the list as the file has them. */
  const written = (text: string) =>
    /"default": \[([^\]]*)\]/.exec(text.slice(text.indexOf('"big"')))?.[1]?.replace(/\s+/g, "");

  it("keeps the text of the item that stays when another one is removed", () => {
    const { text } = show(desktop, null, big("9007199254740993, 9007199254740992"));
    expect(written(text())).toBe("9007199254740993,9007199254740992");
    press("remove item 1", group("big default"));
    expect(written(text())).toBe("9007199254740992");
  });

  it("keeps each spelling with its own item, removed or moved", () => {
    const { text } = show(desktop, null, big("1.0, 1"));
    press("move item 2 up", group("big default"));
    expect(written(text())).toBe("1,1.0");
    press("remove item 1", group("big default"));
    expect(written(text())).toBe("1.0");
  });
});

describe("the focus in a list", () => {
  it("goes to a new row, and after a removal to the next row, the one before, or Add", () => {
    show(
      lite,
      "draw",
      edited((d) => (card(d).acceptance_checks = ["a", "b"])),
    );
    const at = () => group("Acceptance checks");
    press("+ Add check", at());
    expect(document.activeElement).toBe(field("Check 3", at()));
    press("remove check 1", at());
    expect(document.activeElement).toBe(field("Check 1", at()));
    expect(field("Check 1", at()).value).toBe("b");
    press("remove check 2", at());
    expect(document.activeElement).toBe(field("Check 1", at()));
    press("remove check 1", at());
    expect(document.activeElement).toBe(within(at()).getByRole("button", { name: "+ Add check" }));
  });
});

describe("the outputs of a Brain step", () => {
  it.each([
    ["an id of null and more", '"id": null,\n            "custom": 22'],
    ["no id", '"custom": 22'],
    ["an empty id", '"id": ""'],
  ])("leave one with %s as it is when another changes", (_, inside) => {
    const change = (t: string) =>
      t.replace(
        '"memoryReference": {\n            "id": "questionVariable"\n          }',
        `"memoryReference": {\n            ${inside}\n          }`,
      );
    const { now, was } = show(brainFlow, "Pick", change);
    expect(was).not.toBe(brainFlow.text);
    const question = activity(JSON.parse(was), "Pick").question;
    pick("Task", "Result", group("Outputs"));
    expect(activity(now(), "Pick").taskJson.memoryReference.id).toBe("resultVariable");
    expect(activity(now(), "Pick").question).toEqual(question);
  });
});

describe("what a step gives the flow it calls", () => {
  const takes = {
    dry_run: { type: "boolean", default: true },
    folder: { type: "string" },
  };
  const call = (d: Json) => d.stages.find((s: Json) => s.stage_id === "listing");

  it("says what is not given, and the default it then has", async () => {
    show(desktop, "listing", undefined, async () => takes);
    const at = group("Parameters");
    await within(at).findByLabelText("Dry run");
    expect(picked("Dry run", at)).toBe("not set (uses default: yes)");
    expect(field("Folder", at).placeholder).toBe("not set");
  });

  it("says it once: in the control when it can, else under it", async () => {
    show(desktop, "listing", undefined, async () => ({
      ...takes,
      tags: { type: "array", items: { type: "string" }, default: ["a"] },
    }));
    const at = group("Parameters");
    await within(at).findByLabelText("Dry run");
    const said = (name: string) => field(name, at).closest(".field")!.textContent ?? "";
    expect(said("Dry run").split("uses default").length).toBe(2);
    expect(said("Folder")).not.toContain("not set");
    expect(said("Tags")).toContain('not set (uses default: ["a"])');
  });

  it("gives a yes or a no, and takes it away again on its own", async () => {
    const { now } = show(desktop, "listing", undefined, async () => takes);
    const at = group("Parameters");
    await within(at).findByLabelText("Dry run");
    pick("Dry run", "no", at);
    expect(call(now()).params).toEqual({ dry_run: false });
    pick("Dry run", "yes", at);
    expect(call(now()).params).toEqual({ dry_run: true });
    press("remove Dry run", at);
    expect(call(now()).params ?? {}).toEqual({});
  });

  it("gives an empty text, which only Remove takes away", async () => {
    const { now } = show(desktop, "listing", undefined, async () => takes);
    const at = group("Parameters");
    await within(at).findByLabelText("Folder");
    set("Folder", "x", at);
    set("Folder", "", at);
    fireEvent.blur(field("Folder", at));
    expect(call(now()).params).toEqual({ folder: "" });
    press("remove Folder", at);
    expect(call(now()).params ?? {}).toEqual({});
  });
});

describe("numbers in a text of JSON", () => {
  const spelled = (t: string) =>
    t.replace('"{\\"compile\\":2,\\"test\\":1}"', '"{\\"compile\\":2.0,\\"test\\":1}"');

  it("write a number typed anew as it was typed, and the others as they were", () => {
    const { now, store } = show(brainFlow, "Begin", spelled);
    const held = () => activity(now(), "Begin").retriesJson.expression.value;
    expect(held()).toBe('{"compile":2.0,"test":1}');
    expect(field("compile", group("Retries")).value).toBe("2.0");
    expect(store.getState().issues.map((i) => i.code)).toContain("bad-params");
    set("compile", "2", group("Retries"));
    expect(held()).toBe('{"compile":2,"test":1}');
    expect(store.getState().issues).toEqual([]);
  });

  it("say why one too large to write exactly is not written", () => {
    const { text, was } = show(brainFlow, "Begin");
    expect(() => set("compile", "9007199254740993", group("Retries"))).not.toThrow();
    expect(text()).toBe(was);
    expect(said(field("compile", group("Retries")))).toMatch(/too large/);
  });
});

describe("a join of a Brain flow", () => {
  it("keeps a mode it does not know, and shows it", () => {
    const change = (t: string) => t.replace('"value": "WaitAllActive"', '"value": "WaitSome"');
    const { text, was } = show(brainFlow, "Meet", change);
    expect(was).not.toBe(brainFlow.text);
    expect(picked("Mode")).toBe("WaitSome (not one of these)");
    fireEvent.focus(field("Mode"));
    fireEvent.blur(field("Mode"));
    expect(text()).toBe(was);
  });
});

describe("what the review found again", () => {
  const retries = (json: string) => (t: string) =>
    t.replace('"{\\"compile\\":2,\\"test\\":1}"', JSON.stringify(json));
  const held = (d: Json) => activity(d, "Begin").retriesJson.expression.value;

  it.each([
    ['{"order":9007199254740993,"test":1}', '{"order":9007199254740993}'],
    ['{"order":2.0,"test":1}', '{"order":2.0}'],
  ])("takes an entry out of %s and leaves the others as they were", (was, left) => {
    const { now, text } = show(brainFlow, "Begin", retries(was));
    expect(held(JSON.parse(text()))).toBe(was);
    press("remove test", group("Retries"));
    expect(held(now())).toBe(left);
  });

  it("refuses a whole number typed anew that cannot be written exactly, even if it reads the same", () => {
    const { text, was } = show(brainFlow, "Begin", retries('{"compile":9007199254740995}'));
    set("compile", "9007199254740997", group("Retries"));
    expect(text()).toBe(was);
    expect(said(field("compile", group("Retries")))).toMatch(/too large/);
  });

  it("takes out the output it is asked to, whatever its name has in it", () => {
    const dotted = (t: string) =>
      t.replace(
        '"resultJson": {',
        '"question.extra": {\n          "typeName": "Object",\n          "memoryReference": {\n            "id": "stateVariable"\n          }\n        },\n        "resultJson": {',
      );
    const { now, was } = show(brainFlow, "RunTask", dotted);
    expect(was).not.toBe(brainFlow.text);
    const before = activity(JSON.parse(was), "RunTask");
    press("remove Question extra", group("Outputs"));
    const after = activity(now(), "RunTask");
    expect(after).not.toHaveProperty(["question.extra"]);
    expect(after.resultJson).toEqual(before.resultJson);
    expect(Object.keys(after)).toEqual(Object.keys(before).filter((k) => k !== "question.extra"));
  });

  it("keeps a draft in one row when undo changes another", () => {
    const { store } = show(brainFlow, null);
    set("Variable name", "First", group("Variable 1"));
    field("Variable id", group("Variable 5")).focus();
    set("Variable id", "reply", group("Variable 5"));
    act(() => store.undo());
    expect(field("Variable id", group("Variable 5")).value).toBe("reply");
    expect(document.activeElement).toBe(field("Variable id", group("Variable 5")));
  });

  it("drops a draft whose row cannot be told after the list is changed elsewhere", () => {
    const odd = [{ b: 0 }, { a: 1 }, { a: 1 }];
    const { store, now } = show(
      lite,
      "draw",
      edited((d) => (card(d).acceptance_checks = odd)),
    );
    set("Check 2", '{"a": 2}', group("Acceptance checks"));
    act(() => store.setText(store.getState().text.replace(/\{\s*"b": 0\s*\},\s*/, "")));
    expect(card(now()).acceptance_checks).toEqual([{ a: 1 }, { a: 1 }]);
    fireEvent.blur(field("Check 2", group("Acceptance checks")));
    expect(card(now()).acceptance_checks).toEqual([{ a: 1 }, { a: 1 }]);
  });

  it("shows the default only when the setting is not there", async () => {
    const takes = {
      folder: { type: "string", default: "backup" },
      wait_ms: { type: "integer", default: 60000 },
    };
    const given = edited((d) => {
      d.stages.find((s: Json) => s.stage_id === "listing").params = { folder: "" };
    });
    show(desktop, "listing", given, async () => takes);
    const at = group("Parameters");
    await within(at).findByLabelText("Folder");
    expect(field("Folder", at).placeholder).not.toContain("backup");
    expect(field("Folder", at).closest(".field")!.textContent).not.toContain("backup");
    expect(field("Wait", at).placeholder).toBe("not set (uses default: 1 minute)");
  });

  it("shows a time too large to be exact as the file writes it, in ms", () => {
    const huge = (t: string) => t.replace('"timeout_ms": 1000', '"timeout_ms": 9007199254740993');
    const { text, was } = show(desktop, "settle", huge);
    expect(was).not.toBe(desktop.text);
    expect([field("Timeout").value, picked("Timeout unit")]).toEqual(["9007199254740993", "ms"]);
    expect(field("Timeout").closest(".field")!.textContent).not.toContain("992");
    fireEvent.focus(field("Timeout"));
    fireEvent.blur(field("Timeout"));
    expect(text()).toBe(was);
  });

  it("says at a limit that it is longer than the run's, in words", () => {
    show(lite, null);
    const at = group("Limits");
    pick("Step time limit unit", "hours", at);
    set("Step time limit", "3", at);
    const step = field("Step time limit", at);
    expect(step.getAttribute("aria-invalid")).toBe("true");
    expect(said(step)).toContain("The most it can be is the run time limit, 2 hours");
  });

  it("sends the focus to Add after Remove all, which is a step of its own to undo", () => {
    const { store, now } = show(lite, "draw");
    const at = () => group("Exact calls");
    press("+ Add call", at());
    press("remove call 1", at());
    within(at()).getByRole("button", { name: "Remove all" }).focus();
    press("Remove all", at());
    expect(document.activeElement).toBe(within(at()).getByRole("button", { name: "+ Add call" }));
    act(() => store.undo());
    expect(card(now()).exact_calls).toEqual([]);
  });
});

describe("the names a flow's file gives its fields", () => {
  /** The words on the page that are not the JSON, nor said only when pointed at. */
  const shown = () => {
    const copy = document.body.cloneNode(true) as HTMLElement;
    for (const e of copy.querySelectorAll("pre, textarea, .cm-editor")) e.remove();
    return copy.textContent ?? "";
  };
  /** The file's name of each titled field, from the tooltip on its title. */
  const tooltips = () =>
    [...document.querySelectorAll("label[title], legend[title]")].map((e) => [
      e.textContent,
      e.getAttribute("title"),
    ]);
  const cases: [string, Made, string, string[]][] = [
    ["Desktop", desktop, "scan", ["max_depth", "max_entries", "skip_case", "deadline_ms"]],
    ["Lite", { ...lite, adapter: liteAdapter(0, pinnedCatalog) }, "fold", ["max_turns"]],
    ["Brain", brainFlow, "Begin", ["maxProbes", "retriesJson"]],
    ["Brain outputs", brainFlow, "Record", ["resultJson", "stateJson", "nextStateJson"]],
  ];
  it.each(cases)("are under the titles, in a tooltip only: %s", (_, made, step, names) => {
    show(made, step);
    const tips = tooltips();
    for (const name of names) {
      expect(shown()).not.toContain(name);
      expect(tips.map(([, t]) => t)).toContain(name);
    }
    // A title is in words, never the name it stands for.
    for (const [words, name] of tips) expect(words).not.toBe(name);
    expect(document.querySelector(".raw-name")).toBeNull();
  });

  it("and a flow's limits the same", () => {
    show(desktop, null);
    expect(shown()).not.toContain("max_steps");
    expect(tooltips()).toContainEqual(["Max steps", "max_steps"]);
  });
});
