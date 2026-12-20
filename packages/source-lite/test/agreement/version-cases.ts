// Version changes on which the editor's rules must agree with `tamma-brain-flows versions`.
// History: sample-pack@1.0.0 and sample-pack@1.1.0 are published; each case adds one new pack
// version, made from sample-pack@1.1.1 (a correct patch of 1.1.0) with one change.
import type { LitePack, LiteStage, LiteWorkflow } from "../../src/index.ts";
import { changed, pack } from "../helpers.ts";

export interface VersionCase {
  name: string;
  /** The pack the case starts from; sample-pack@1.1.1 when not given. */
  base?: "1.1.0" | "1.1.1";
  change: (p: LitePack) => void;
}

const wf = (p: LitePack, id: string): LiteWorkflow =>
  p.workflows.find((w) => w.workflow_id === id) as LiteWorkflow;
const st = (p: LitePack, w: string, id: string): LiteStage =>
  wf(p, w).stages.find((s) => s.stage_id === id) as LiteStage;
const plane = (p: LitePack) => wf(p, "paper-plane");
const bump = (w: LiteWorkflow, version: string, note = `to ${version}`) => {
  w.version = version;
  w.changelog = note;
};

export const versionCases: VersionCase[] = [
  {
    name: "nothing changed but the pack version",
    base: "1.1.0",
    change: (p) => {
      p.version = "1.1.1";
    },
  },
  {
    name: "a stricter receipt rule",
    change: (p) => {
      st(p, "paper-plane", "mark").requires!.tests_pass = true;
    },
  },
  {
    name: "a new required document",
    change: (p) => void st(p, "paper-plane", "mark").requires!.documents!.push("summary"),
  },
  {
    name: "a looser receipt rule",
    change: (p) => {
      st(p, "paper-plane", "fly").requires!.lint_pass = false;
    },
  },
  {
    name: "an accepted document dropped",
    change: (p) => void delete st(p, "paper-plane", "measure").requires!.document_aliases,
  },
  {
    name: "an accepted document added",
    change: (p) => {
      st(p, "paper-plane", "mark").requires!.document_aliases = { plan: ["summary"] };
    },
  },
  {
    name: "on_exhausted is not a way to end",
    change: (p) => {
      st(p, "paper-plane", "mark").on_exhausted = "halt";
    },
  },
  {
    name: "a workflow brought back unchanged",
    change: (p) => {
      p.workflows.push(structuredClone(wf(pack("1.0.0"), "one-fold")));
      p.version = "1.2.0";
    },
  },
  {
    name: "a workflow brought back changed, keeping its version",
    change: (p) => {
      const w = structuredClone(wf(pack("1.0.0"), "one-fold"));
      w.title = "Changed";
      w.changelog = "Changed";
      p.workflows.push(w);
      p.version = "1.2.0";
    },
  },
  {
    name: "a pre-release",
    change: (p) => {
      const extra = structuredClone(st(p, "paper-plane", "mark"));
      extra.stage_id = "mark_again";
      extra.on_pass = { goto: "fold" };
      plane(p).stages.push(extra);
      st(p, "paper-plane", "mark").on_pass = { goto: "mark_again" };
      bump(plane(p), "1.2.0-rc.1");
      p.version = "1.2.0-rc.1";
    },
  },
  { name: "a correct patch", change: () => {} },
  {
    name: "changed workflow without a changelog",
    change: (p) => void delete plane(p).changelog,
  },
  {
    name: "changed workflow keeping its version",
    change: (p) => {
      plane(p).version = "1.1.0";
    },
  },
  {
    name: "stage removed with a patch bump",
    change: (p) => {
      st(p, "paper-plane", "fly").on_fail = "retry";
      plane(p).stages = plane(p).stages.filter((s) => s.stage_id !== "smooth");
    },
  },
  {
    name: "stage removed with a major bump",
    change: (p) => {
      st(p, "paper-plane", "fly").on_fail = "retry";
      plane(p).stages = plane(p).stages.filter((s) => s.stage_id !== "smooth");
      bump(plane(p), "2.0.0");
      p.version = "2.0.0";
    },
  },
  {
    name: "stage added with a patch bump",
    change: (p) => {
      const extra = structuredClone(st(p, "paper-plane", "mark"));
      extra.stage_id = "mark_again";
      extra.on_pass = { goto: "fold" };
      plane(p).stages.push(extra);
      st(p, "paper-plane", "mark").on_pass = { goto: "mark_again" };
    },
  },
  {
    name: "stage added with a minor bump",
    change: (p) => {
      const extra = structuredClone(st(p, "paper-plane", "mark"));
      extra.stage_id = "mark_again";
      extra.on_pass = { goto: "fold" };
      plane(p).stages.push(extra);
      st(p, "paper-plane", "mark").on_pass = { goto: "mark_again" };
      bump(plane(p), "1.2.0");
      p.version = "1.2.0";
    },
  },
  {
    name: "role changed",
    change: (p) => {
      st(p, "paper-plane", "mark").role = "orchestrator";
    },
  },
  {
    name: "kind changed",
    change: (p) => {
      st(p, "paper-plane", "smooth").kind = "review";
    },
  },
  {
    name: "entry changed",
    change: (p) => {
      plane(p).entry = "mark";
      st(p, "paper-plane", "mark").on_fail = { goto: "measure" };
    },
  },
  {
    name: "child_only set",
    change: (p) => {
      wf(p, "quick-card").child_only = true;
      bump(wf(p, "quick-card"), "1.1.1");
    },
  },
  {
    name: "a way to end removed",
    change: (p) => {
      st(p, "paper-plane", "stack").on_denied = "escalate";
    },
  },
  {
    name: "a way to end added",
    change: (p) => {
      st(p, "paper-plane", "mark").on_fail = "halt";
    },
  },
  {
    name: "a git action added",
    change: (p) => {
      st(p, "paper-plane", "fold").exact_calls!.push({
        type: "git_action",
        action_key: "commit",
      });
    },
  },
  {
    name: "a stage's default calls written out",
    change: (p) => {
      st(p, "paper-plane", "measure").exact_calls = [
        {
          type: "provider_turn",
          role: "planner",
          tier: "fast",
          allowed_tools: ["read_file", "search"],
        },
      ];
    },
  },
  {
    name: "a tool added to a stage's default calls",
    change: (p) => {
      st(p, "paper-plane", "measure").exact_calls = [
        {
          type: "provider_turn",
          role: "planner",
          tier: "fast",
          allowed_tools: ["read_file", "search", "web_search"],
        },
      ];
    },
  },
  {
    name: "unchanged workflow bumped",
    change: (p) => void bump(wf(p, "quick-card"), "1.1.1"),
  },
  {
    name: "pack version older than published",
    change: (p) => {
      p.version = "1.0.5";
    },
  },
  {
    name: "pack version not semver",
    change: (p) => {
      p.version = "1.2";
    },
  },
  {
    name: "workflow added without a changelog",
    change: (p) => {
      const extra = structuredClone(wf(p, "quick-card"));
      extra.workflow_id = "quick-card-two";
      delete extra.changelog;
      p.workflows.push(extra);
    },
  },
  {
    name: "workflow added with a minor bump",
    change: (p) => {
      const extra = structuredClone(wf(p, "quick-card"));
      extra.workflow_id = "quick-card-two";
      extra.changelog = "New";
      p.workflows.push(extra);
      p.version = "1.2.0";
    },
  },
  {
    name: "workflow removed",
    change: (p) => {
      p.workflows = p.workflows.filter((w) => w.workflow_id !== "quick-card");
      p.version = "1.2.0";
    },
  },
  {
    name: "fan-outs added, spawns without ranges",
    change: (p) => {
      const old = pack("1.0.0");
      for (const id of ["many-planes", "one-fold"]) {
        const w = structuredClone(wf(old, id));
        w.changelog = "New";
        p.workflows.push(w);
      }
      p.version = "1.2.0";
    },
  },
  {
    name: "fan-outs added, spawns with ranges",
    change: (p) => {
      const old = pack("1.0.0");
      for (const id of ["many-planes", "one-fold"]) {
        const w = structuredClone(wf(old, id));
        w.changelog = "New";
        for (const s of w.stages) for (const sp of s.spawn ?? []) sp.version = "^1.0";
        p.workflows.push(w);
      }
      p.version = "1.2.0";
    },
  },
  ...(
    [
      ["enough", ">=3", ">=0.2.0"],
      ["an engine too low", ">=2", ">=0.2.0"],
      ["a gateway too low", ">=3", ">=0.1.0"],
      ["a pre-release of the gateway", ">=3", ">=0.2.0-rc.1"],
      ["both too low", ">=1", ">=0.1.0"],
    ] as const
  ).map(
    ([what, engine, gateway]): VersionCase => ({
      name: `a new version requires ${what}`,
      change: (p) => {
        plane(p).requires = { engine, gateway };
      },
    }),
  ),
  {
    name: "a published workflow version given requires",
    change: (p) => {
      plane(p).requires = { engine: ">=3", gateway: ">=0.2.0" };
      wf(p, "quick-card").requires = { engine: ">=3", gateway: ">=0.2.0" };
    },
  },
  {
    name: "only requires changed, with the patch it needs",
    change: (p) => {
      for (const w of p.workflows) w.requires = { engine: ">=3", gateway: ">=0.2.0" };
      bump(wf(p, "quick-card"), "1.1.1");
    },
  },
  {
    name: "pack settings changed",
    change: (p) => {
      p.orc!.cross_provider_review = false;
    },
  },
];

export const buildVersion = (c: VersionCase): LitePack => changed(c.base ?? "1.1.1", c.change);
