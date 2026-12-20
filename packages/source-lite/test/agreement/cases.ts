// Inputs on which the editor's checks must agree with tamma-brain's own
// (`tamma-brain-flows validate`): each is a sample pack with one change. `editor` is the error
// codes the editor reports (empty: the pack is valid). What tamma-brain says about the same files
// is pinned in ../../fixtures/agreement/tamma-validate.json (see generate.ts).
import type { IssueCode } from "@flow-editor/core";
import type { LitePack, LiteStage, LiteWorkflow } from "../../src/index.ts";
import { changed, type packText } from "../helpers.ts";

export interface AgreementCase {
  name: string;
  base: keyof typeof packText;
  change: (p: LitePack) => void;
  /** The error codes the editor reports, sorted; empty when the pack is valid. */
  editor: IssueCode[];
}

const wf = (p: LitePack, id: string): LiteWorkflow =>
  p.workflows.find((w) => w.workflow_id === id) as LiteWorkflow;
const st = (p: LitePack, w: string, id: string): LiteStage =>
  wf(p, w).stages.find((s) => s.stage_id === id) as LiteStage;
const any = (v: unknown) => v as never;

/** paper-plane@1.1.1: measure → mark → fold → fly ⇄ smooth, judge → show, or shelve → stack. */
const plane = (p: LitePack, id: string) => st(p, "paper-plane", id);
/** many-planes and nested-boxes (sample-pack@1.0.0) hold the fan-outs. */
const unpack = (p: LitePack) => st(p, "nested-boxes", "unpack");
const share = (p: LitePack) => st(p, "many-planes", "share");

const requires = (r: unknown) => (p: LitePack) => {
  p.workflows[0]!.requires = any(r);
};

export const cases: AgreementCase[] = [
  // Valid as shipped.
  { name: "sample-pack 1.0.0", base: "1.0.0", change: () => {}, editor: [] },
  { name: "sample-pack 1.1.0", base: "1.1.0", change: () => {}, editor: [] },
  { name: "sample-pack 1.1.1", base: "1.1.1", change: () => {}, editor: [] },

  // Reachability and routes.
  {
    name: "goto a missing stage",
    base: "1.1.1",
    change: (p) => {
      plane(p, "mark").on_pass = { goto: "nowhere" };
    },
    // The stages after mark are now out of reach, and so is completing the run.
    editor: ["missing-outcome", "unknown-target", "unreachable"],
  },
  {
    name: "unreachable stage",
    base: "1.1.1",
    change: (p) => {
      plane(p, "smooth").stage_id = "smooth_unused";
      plane(p, "fly").on_fail = "retry";
    },
    editor: ["unreachable"],
  },
  {
    name: "entry names a missing stage",
    base: "1.1.1",
    change: (p) => {
      wf(p, "paper-plane").entry = "start";
    },
    editor: ["no-entry", "unknown-target"],
  },
  {
    name: "no reachable completion",
    base: "1.0.0",
    change: (p) => {
      st(p, "quick-card", "press").on_pass = "escalate";
    },
    editor: ["missing-outcome"],
  },
  {
    name: "deliver stage completes by default when denied",
    base: "1.1.1",
    change: (p) => {
      for (const id of ["show", "stack"]) plane(p, id).on_pass = "escalate";
      delete plane(p, "stack").on_denied;
    },
    editor: [],
  },
  {
    name: "a cycle through gotos (fly and smooth) is allowed",
    base: "1.1.1",
    change: (p) => {
      plane(p, "smooth").on_fail = { goto: "fly" };
    },
    editor: [],
  },
  {
    name: "on_pass retry",
    base: "1.1.1",
    change: (p) => {
      plane(p, "mark").on_pass = "retry";
    },
    editor: ["missing-outcome", "unknown-target", "unreachable"],
  },
  {
    name: "on_exhausted retry",
    base: "1.1.1",
    change: (p) => {
      plane(p, "mark").on_exhausted = "retry";
    },
    editor: ["unknown-target"],
  },
  {
    name: "on_denied retry",
    base: "1.1.1",
    change: (p) => {
      plane(p, "shelve").on_denied = "retry";
    },
    editor: ["unknown-target"],
  },
  {
    name: "on_depth_limit retry",
    base: "1.0.0",
    change: (p) => {
      unpack(p).on_depth_limit = "retry";
    },
    editor: ["unknown-target", "unreachable"],
  },

  // Outcomes per stage kind.
  {
    name: "on_denied on a work stage",
    base: "1.1.1",
    change: (p) => {
      plane(p, "mark").on_denied = "complete";
    },
    editor: ["unknown-outcome"],
  },
  {
    name: "on_depth_limit on a work stage",
    base: "1.1.1",
    change: (p) => {
      plane(p, "mark").on_depth_limit = "escalate";
    },
    editor: ["unknown-outcome"],
  },
  {
    name: "on_revise on a deliver stage is never taken, but allowed",
    base: "1.1.1",
    change: (p) => {
      plane(p, "shelve").on_revise = { goto: "fold" };
    },
    editor: [],
  },
  {
    name: "on_exhausted on a fan-out is never taken, but allowed",
    base: "1.0.0",
    change: (p) => {
      share(p).on_exhausted = "escalate";
    },
    editor: [],
  },
  {
    name: "on_exhausted on a verify stage",
    base: "1.1.1",
    change: (p) => {
      plane(p, "fly").on_exhausted = "escalate";
    },
    editor: [],
  },
  {
    name: "unknown stage kind",
    base: "1.1.1",
    change: (p) => {
      plane(p, "mark").kind = any("loop");
    },
    editor: ["schema", "unknown-action"],
  },

  // Fan-outs, children and unbounded loops.
  {
    name: "recursive spawn without on_depth_limit",
    base: "1.0.0",
    change: (p) => {
      delete unpack(p).on_depth_limit;
      st(p, "nested-boxes", "open").on_fail = { goto: "lift" }; // keep lift reachable
    },
    editor: ["unbounded-loop"],
  },
  {
    name: "spawn of a workflow the pack does not have",
    base: "1.0.0",
    change: (p) => {
      share(p).spawn![0]!.workflow_id = "ghost";
    },
    editor: ["unknown-flow"],
  },
  {
    name: "spawn chain deeper than the floor",
    base: "1.0.0",
    change: (p) => {
      // many-planes → a → b → c → one-fold: four links.
      const chain = ["a", "b", "c"];
      const base = wf(p, "many-planes");
      chain.forEach((id, i) => {
        const copy = structuredClone(base);
        copy.workflow_id = id;
        (copy.stages[1] as LiteStage).spawn = [
          { workflow_id: chain[i + 1] ?? "one-fold", role: "implementer", label: "next" },
        ];
        p.workflows.push(copy);
      });
      share(p).spawn = [{ workflow_id: "a", role: "implementer", label: "next" }];
    },
    editor: ["loosened-floor"],
  },
  {
    name: "fan-out as the entry stage",
    base: "1.0.0",
    change: (p) => {
      wf(p, "many-planes").entry = "share";
    },
    editor: ["no-entry", "unreachable"],
  },
  {
    name: "fan-out that retries",
    base: "1.0.0",
    change: (p) => {
      share(p).on_fail = "retry";
    },
    editor: ["unknown-target"],
  },
  {
    name: "fan-out with max_retries",
    base: "1.0.0",
    change: (p) => {
      share(p).max_retries = 1;
    },
    editor: ["loosened-floor"],
  },
  {
    name: "spawn on a work stage",
    base: "1.0.0",
    change: (p) => {
      st(p, "many-planes", "count").spawn = [
        { workflow_id: "one-fold", role: "implementer", label: "x" },
      ];
    },
    editor: ["bad-params"],
  },
  {
    name: "fan-out spawning nine children",
    base: "1.0.0",
    change: (p) => {
      const one = share(p).spawn![0]!;
      share(p).spawn = Array.from({ length: 9 }, () => ({ ...one }));
    },
    editor: ["loosened-floor"],
  },
  {
    name: "fan-out spawning none",
    base: "1.0.0",
    change: (p) => {
      share(p).spawn = [];
    },
    editor: ["loosened-floor"],
  },
  {
    name: "spawn label empty",
    base: "1.0.0",
    change: (p) => {
      share(p).spawn![0]!.label = "";
    },
    editor: ["loosened-floor"],
  },
  {
    name: "spawn label of 65 bytes",
    base: "1.0.0",
    change: (p) => {
      share(p).spawn![0]!.label = `${"x".repeat(63)}·`;
    },
    editor: ["loosened-floor"],
  },
  {
    name: "spawn range the child satisfies",
    base: "1.0.0",
    change: (p) => {
      share(p).spawn![0]!.version = "^1.0";
    },
    editor: [],
  },
  {
    name: "spawn range the child does not satisfy",
    base: "1.0.0",
    change: (p) => {
      share(p).spawn![0]!.version = "^2";
    },
    editor: ["unsatisfied-range"],
  },
  {
    name: "spawn range Lite cannot read",
    base: "1.0.0",
    change: (p) => {
      share(p).spawn![0]!.version = ">=1.0.0";
    },
    editor: ["unsatisfied-range"],
  },

  // Bounds.
  {
    name: "max_retries above 10",
    base: "1.1.1",
    change: (p) => {
      plane(p, "mark").max_retries = 11;
    },
    editor: ["loosened-floor"],
  },
  {
    name: "max_retries of 10",
    base: "1.1.1",
    change: (p) => {
      plane(p, "mark").max_retries = 10;
    },
    editor: [],
  },
  {
    name: "65 stages",
    base: "1.1.1",
    change: (p) => {
      const w = wf(p, "quick-card");
      const last = w.stages.at(-1) as LiteStage;
      for (let i = 0; i < 60; i++) {
        const s = structuredClone(st(p, "quick-card", "draw"));
        s.stage_id = `extra${i}`;
        s.on_pass = { goto: i === 59 ? "cut" : `extra${i + 1}` };
        w.stages.push(s);
      }
      last.on_denied = { goto: "extra0" };
    },
    editor: ["loosened-floor"],
  },
  {
    name: "run_ttl_ms of 0 (unbounded)",
    base: "1.1.1",
    change: (p) => {
      wf(p, "paper-plane").limits.run_ttl_ms = 0;
    },
    editor: [],
  },
  {
    name: "run_ttl_ms below its floor",
    base: "1.1.1",
    change: (p) => {
      wf(p, "paper-plane").limits.run_ttl_ms = 59999;
    },
    editor: ["loosened-floor"],
  },
  {
    name: "step_ttl_ms above run_ttl_ms",
    base: "1.1.1",
    change: (p) => {
      wf(p, "paper-plane").limits.step_ttl_ms = 90000000;
    },
    editor: ["loosened-floor"],
  },
  {
    name: "step_ttl_ms below its floor",
    base: "1.1.1",
    change: (p) => {
      wf(p, "paper-plane").limits.step_ttl_ms = 9999;
    },
    editor: ["loosened-floor"],
  },
  {
    name: "wait_ttl_ms of 0 (unbounded)",
    base: "1.1.1",
    change: (p) => {
      wf(p, "paper-plane").limits.wait_ttl_ms = 0;
    },
    editor: [],
  },
  {
    name: "wait_ttl_ms below its floor",
    base: "1.1.1",
    change: (p) => {
      wf(p, "paper-plane").limits.wait_ttl_ms = 999;
    },
    editor: ["loosened-floor"],
  },
  {
    name: "max_loops above 255",
    base: "1.1.1",
    change: (p) => {
      wf(p, "paper-plane").limits.max_loops = 256;
    },
    // The bound, and the u8 the schema names as its format.
    editor: ["loosened-floor", "schema"],
  },
  {
    name: "gate band above 1",
    base: "1.1.1",
    change: (p) => {
      wf(p, "paper-plane").gates.plan.pass_at = 1.5;
    },
    editor: ["loosened-floor"],
  },
  {
    name: "revise_at above pass_at",
    base: "1.1.1",
    change: (p) => {
      wf(p, "paper-plane").gates.plan.revise_at = 0.9;
    },
    editor: ["loosened-floor"],
  },
  {
    name: "autonomy above 1",
    base: "1.1.1",
    change: (p) => {
      wf(p, "paper-plane").gates.autonomy.guided = 1.1;
    },
    editor: ["loosened-floor"],
  },
  {
    name: "min_protocol 3",
    base: "1.1.1",
    change: (p) => {
      wf(p, "paper-plane").min_protocol = 3;
    },
    editor: ["loosened-floor"],
  },
  {
    name: "deliver stages on protocol 1",
    base: "1.1.1",
    change: (p) => {
      wf(p, "paper-plane").min_protocol = 1;
    },
    editor: ["format"],
  },
  {
    name: "provider_turn max_turns of 0",
    base: "1.1.0",
    change: (p) => {
      plane(p, "fold").exact_calls![0]!.max_turns = 0;
    },
    editor: ["loosened-floor"],
  },
  {
    name: "provider_turn max_turns of 501",
    base: "1.1.0",
    change: (p) => {
      plane(p, "fold").exact_calls![0]!.max_turns = 501;
    },
    editor: ["loosened-floor"],
  },
  {
    name: "provider_turn max_turns of 500",
    base: "1.1.0",
    change: (p) => {
      plane(p, "fold").exact_calls![0]!.max_turns = 500;
    },
    editor: [],
  },
  {
    name: "65 allowed tools",
    base: "1.1.1",
    change: (p) => {
      plane(p, "fold").exact_calls![0]!.allowed_tools = Array.from(
        { length: 65 },
        (_, i) => `tool${i}`,
      );
    },
    editor: ["loosened-floor"],
  },
  {
    name: "tool name with a space",
    base: "1.1.1",
    change: (p) => {
      plane(p, "fold").exact_calls![0]!.allowed_tools![0] = "read file";
    },
    editor: ["loosened-floor"],
  },
  {
    name: "seventeen exact calls",
    base: "1.1.1",
    change: (p) => {
      const calls = plane(p, "fold").exact_calls!;
      while (calls.length < 17) calls.push({ type: "git_action", action_key: "status" });
    },
    editor: ["loosened-floor"],
  },
  {
    name: "33 required checks",
    base: "1.1.1",
    change: (p) => {
      plane(p, "fly").exact_calls![1]!.required_checks = Array.from(
        { length: 33 },
        (_, i) => `c${i}`,
      );
    },
    editor: ["loosened-floor"],
  },
  {
    name: "stage id with a space",
    base: "1.1.1",
    change: (p) => {
      plane(p, "mark").stage_id = "the marks";
      plane(p, "measure").on_pass = { goto: "the marks" };
    },
    editor: ["loosened-floor"],
  },
  {
    name: "stage id of 129 characters",
    base: "1.1.1",
    change: (p) => {
      const id = "p".repeat(129);
      plane(p, "mark").stage_id = id;
      plane(p, "measure").on_pass = { goto: id };
    },
    editor: ["loosened-floor"],
  },

  // Templates.
  {
    name: "empty template",
    base: "1.1.1",
    change: (p) => {
      plane(p, "mark").template = "";
    },
    editor: ["loosened-floor"],
  },
  {
    name: "template with an unknown variable",
    base: "1.1.1",
    change: (p) => {
      plane(p, "mark").template = "Mark {{ issue.body }}";
    },
    editor: ["bad-params"],
  },
  {
    name: "template with an unclosed placeholder",
    base: "1.1.1",
    change: (p) => {
      plane(p, "mark").template = "Mark {{ issue.title";
    },
    editor: ["bad-params"],
  },
  {
    name: "a template file, which a source pack has none of",
    base: "1.1.1",
    change: (p) => {
      const s = plane(p, "mark");
      delete s.template;
      s.template_file = "mark.md";
    },
    editor: ["bad-params"],
  },
  {
    name: "goto the editor's own name for the end",
    base: "1.1.1",
    change: (p) => {
      plane(p, "mark").on_exhausted = { goto: "$end" };
    },
    editor: ["unknown-target"],
  },
  {
    name: "a workflow that is null",
    base: "1.1.1",
    change: (p) => {
      (p.workflows as unknown[]).push(null);
    },
    editor: ["schema"],
  },
  {
    name: "a workflow version with a number above u32",
    base: "1.1.1",
    change: (p) => {
      p.workflows[0]!.version = "1.4294967296.0";
    },
    editor: [],
  },
  {
    name: "template and template_file both",
    base: "1.1.1",
    change: (p) => {
      plane(p, "mark").template_file = "mark.md";
    },
    editor: ["bad-params"],
  },
  {
    name: "stage with no template",
    base: "1.1.1",
    change: (p) => void delete plane(p, "mark").template,
    editor: ["bad-params"],
  },

  // Deliver stages.
  {
    name: "deliver stage with two delivery actions",
    base: "1.1.1",
    change: (p) => {
      plane(p, "shelve").exact_calls!.push({ type: "git_action", action_key: "merge" });
    },
    editor: ["bad-params"],
  },
  {
    name: "push stage that completes the run",
    base: "1.1.1",
    change: (p) => {
      plane(p, "shelve").on_pass = "complete";
    },
    editor: ["unknown-target", "unreachable"],
  },

  // Ids and shape.
  {
    name: "duplicate stage id",
    base: "1.1.1",
    change: (p) => {
      plane(p, "smooth").stage_id = "fly";
    },
    editor: ["duplicate-step", "unknown-target"],
  },
  {
    name: "duplicate workflow id",
    base: "1.1.1",
    change: (p) => {
      wf(p, "quick-card").workflow_id = "paper-plane";
    },
    editor: ["duplicate-step"],
  },
  {
    name: "no workflows",
    base: "1.1.1",
    change: (p) => {
      p.workflows = [];
    },
    editor: ["loosened-floor"],
  },
  {
    name: "unknown field",
    base: "1.1.1",
    change: (p) => {
      (plane(p, "mark") as unknown as Record<string, unknown>).owner = "me";
    },
    editor: ["schema"],
  },
  {
    name: "pack version that is not SemVer",
    base: "1.1.1",
    change: (p) => {
      p.version = "1.1";
    },
    editor: ["version-bump"],
  },
  {
    name: "workflow version that is not SemVer",
    base: "1.1.1",
    change: (p) => {
      wf(p, "quick-card").version = "v1.1.0";
    },
    editor: ["version-bump"],
  },
  {
    name: "pre-release versions",
    base: "1.1.1",
    change: (p) => {
      p.version = "1.2.0-rc.1";
      wf(p, "quick-card").version = "1.2.0-rc.1";
    },
    editor: [],
  },
  {
    name: "pack id with a slash",
    base: "1.1.1",
    change: (p) => {
      p.pack_id = "ref/erence";
    },
    editor: ["loosened-floor"],
  },

  // What a workflow says it needs to run.
  {
    name: "requires the current engine and gateway",
    base: "1.1.1",
    change: requires({ engine: ">=3", gateway: ">=0.2.0" }),
    editor: [],
  },
  {
    name: "requires null",
    base: "1.1.1",
    change: requires(null),
    editor: [],
  },
  {
    name: "requires without a gateway",
    base: "1.1.1",
    change: requires({ engine: ">=3" }),
    editor: ["schema"],
  },
  {
    name: "requires with a key of its own",
    base: "1.1.1",
    change: requires({ engine: ">=3", gateway: ">=0.2.0", protocol: ">=1" }),
    editor: ["schema"],
  },
  ...(
    [
      ["an engine without >=", "3", ">=0.2.0"],
      ["an engine with another operator", "^3", ">=0.2.0"],
      ["engine 0", ">=0", ">=0.2.0"],
      ["an engine beyond u32", ">=4294967296", ">=0.2.0"],
      ["a gateway without >=", ">=3", "0.2.0"],
      ["a gateway with two numbers", ">=3", ">=0.2"],
      ["a gateway range with two ends", ">=3", ">=0.2.0 <1.0.0"],
    ] as const
  ).map(
    ([what, engine, gateway]): AgreementCase => ({
      name: `requires ${what}`,
      base: "1.1.1",
      change: requires({ engine, gateway }),
      editor: ["engine-too-low"],
    }),
  ),
  {
    name: "requires a newer engine",
    base: "1.1.1",
    change: requires({ engine: ">=4", gateway: ">=0.2.0" }),
    editor: ["needs-newer-engine"],
  },
  {
    name: "requires a newer gateway",
    base: "1.1.1",
    change: requires({ engine: ">=3", gateway: ">=0.3.0" }),
    editor: ["needs-newer-engine"],
  },
  {
    name: "requires a pre-release of the gateway after this one",
    base: "1.1.1",
    change: requires({ engine: ">=3", gateway: ">=0.2.1-rc.1" }),
    editor: ["needs-newer-engine"],
  },
];

export const build = (c: AgreementCase): LitePack => changed(c.base, c.change);
