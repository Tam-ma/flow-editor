import {
  type ActionCatalog,
  bumpFindings,
  bumpsEnough,
  type ContractFile,
  canonicalSource,
  checkSchema,
  checkVersion,
  compareVersions,
  END,
  type FlowEdge,
  type FlowGraph,
  type FlowNode,
  type FlowParam,
  fieldTitle,
  type Issue,
  inFieldWords,
  joinPointer,
  type NodeKind,
  nextVersion,
  type OwnCopy,
  parseJson,
  parseVersion,
  type SourceAdapter,
  trackSource,
  type ValidationContext,
  type VersionedGraph,
  validateText,
  verdictOf,
  writeLike,
  writeTracked,
} from "@flow-editor/core";
import {
  engineIssues,
  idIssues,
  jsonIssues,
  moreBumpFindings,
  numberIssues,
  requiredFlowIssues,
  triggerIssues,
} from "./checks.ts";
import {
  type ContractError,
  type DesktopSchemas,
  desktopSchemas,
  readContractFiles,
} from "./contract.ts";
import { checkExpressionRefs } from "./expressions.ts";
import { ALL_OFFERED, fieldIssues, NO_FORMAT_2, type Offers } from "./offers.ts";

export {
  type ContractError,
  DESKTOP_CONTRACT_FILES,
  type DesktopSchemas,
  desktopCatalog,
  desktopSchemas,
} from "./contract.ts";
export { desktopEditor } from "./editor.ts";
export * from "./edits.ts";
export * from "./expressions.ts";
export { NO_FORMAT_2 } from "./offers.ts";
export { desktopVersions } from "./versions.ts";

import { desktopEditor, editorFor } from "./editor.ts";
import { versionsFor } from "./versions.ts";

export interface TriggerRule {
  skip_if_completed_within_secs?: number;
  outcomes?: string[];
}

export interface Stage {
  kind: NodeKind;
  stage_id: string;
  [field: string]: unknown;
}

/**
 * A Desktop flow definition, kept at `crates/tamma-workflows/flows/<id>/<version>.json`.
 * Format 1 is the shared local flow format of #947 (action steps in order). Format 2 is the stub
 * of #962's format (every step kind the engine table lists), marked by `"format": 2`. Versions
 * are semver strings in both; `requires.engine` is `">=N"`.
 */
export interface DesktopDoc {
  format?: 2;
  id: string;
  version: string;
  title: string;
  description: string;
  changelog?: string;
  /** `flows`: every flow a step starts, with the range of its versions. */
  requires?: { engine?: string; flows?: Record<string, string> };
  triggers: Record<string, TriggerRule>;
  params?: Record<string, { type?: string; default?: unknown; description?: string }>;
  limits?: Record<string, number>;
  stages: Stage[];
}

/** The route target that ends the flow; no step may use it as its id. */
export const END_TARGET = "end";

/** Fields a stage may use only in format 2. */
export const V2_FIELDS = ["title", "role", "retry", "on", "next"] as const;

const KINDS = new Set<NodeKind>([
  "action",
  "branch",
  "parallel",
  "join",
  "call",
  "loop",
  "wait",
  "gate",
  "outcome",
]);

export function needsFormat2(stage: Stage): boolean {
  return stage.kind !== "action" || V2_FIELDS.some((f) => f in stage);
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const target = (v: unknown): string | undefined =>
  typeof v === "string" ? (v === END_TARGET ? END : v) : undefined;
/** A step's id for the graph: its own when it is a string, else a stand-in that names its place. */
const stageId = (s: Record<string, unknown>, index: number): string =>
  typeof s.stage_id === "string" ? s.stage_id : `#${index + 1}`;

export function desktopGraph(doc: DesktopDoc): FlowGraph {
  const list: unknown[] = Array.isArray(doc.stages) ? doc.stages : [];
  const stages = list
    .map((s, index) => ({ s: obj(s), index }))
    .filter((x): x is { s: Record<string, unknown>; index: number } => x.s !== undefined);
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const calls: FlowGraph["calls"] = [];
  const features = new Set<string>();
  if (doc.format === 2) features.add("format:2");
  if ("changelog" in doc) features.add("field:changelog");
  stages.forEach(({ s, index }, i) => {
    const id = stageId(s, index);
    const pointer = `/stages/${index}`;
    const after = stages[i + 1];
    const following = after ? stageId(after.s, after.index) : END;
    const next = target(s.next) ?? following;
    const kind = KINDS.has(s.kind as NodeKind) ? (s.kind as NodeKind) : "action";
    const n: FlowNode = { id, kind, pointer };
    if (str(s.title)) n.title = str(s.title);
    if (str(s.role)) n.role = str(s.role);
    if ("on" in s) features.add("field:on");
    if ("next" in s) features.add("field:next");
    if ("title" in s) features.add("field:title");
    const add = (to: string | undefined, edge: FlowEdge["kind"], label?: string) => {
      if (to === undefined) return;
      edges.push(
        label === undefined ? { from: id, to, kind: edge } : { from: id, to, kind: edge, label },
      );
    };
    const routes = (field: unknown) => {
      const on = obj(field) ?? {};
      for (const [outcome, to] of Object.entries(on)) add(target(to), "on", outcome);
      return Object.keys(on);
    };
    const retry = obj(s.retry);
    if (retry && typeof retry.max === "number") {
      n.retry = {
        max: retry.max,
        ...(typeof retry.backoff_ms === "number" ? { backoffMs: retry.backoff_ms } : {}),
      };
    }
    switch (kind) {
      case "action": {
        n.action = str(s.action);
        n.params = obj(s.params) ?? {};
        const routed = routes(s.on);
        if (routed.length) n.routedOutcomes = routed;
        add(next, "next");
        break;
      }
      case "call": {
        n.callee = str(s.flow);
        if (str(s.range)) n.calleeRange = str(s.range);
        n.params = obj(s.params) ?? {};
        const routed = routes(s.on);
        if (routed.length) n.routedOutcomes = routed;
        if (n.callee) {
          calls.push({
            flow: n.callee,
            ...(n.calleeRange ? { range: n.calleeRange } : {}),
            nodeId: id,
          });
        }
        add(next, "next");
        break;
      }
      case "branch":
        for (const c of Array.isArray(s.cases) ? s.cases : []) {
          const cc = obj(c);
          if (cc) add(target(cc.goto), "case", str(cc.when) ?? "");
        }
        add(target(s.else), "else");
        break;
      case "parallel":
        for (const b of Array.isArray(s.branches) ? s.branches : []) add(target(b), "fork");
        if (str(s.join)) n.join = str(s.join);
        break;
      case "loop":
        if (typeof s.max_iterations === "number") n.maxIterations = s.max_iterations;
        add(target(s.body), "body");
        add(next, "next");
        break;
      case "wait":
        add(target(s.on_timeout), "timeout");
        add(next, "next");
        break;
      case "gate":
        add(target(s.approved), "approved");
        add(target(s.rejected), "rejected");
        break;
      case "outcome":
        n.outcome = str(s.outcome);
        break;
      default:
        add(next, "next");
    }
    nodes.push(n);
  });

  const triggers = obj(doc.triggers) ?? {};
  const expectedOutcomes: FlowGraph["expectedOutcomes"] = [];
  // From entries, so that a name such as `__proto__` is a field like any other.
  const triggerRules = Object.fromEntries(
    Object.entries(triggers).map(([name, rule]) => [name, canonicalSource(rule ?? null)]),
  );
  for (const [name, rule] of Object.entries(triggers)) {
    const outcomes = obj(rule)?.outcomes;
    if (!Array.isArray(outcomes)) continue;
    outcomes.forEach((o, i) => {
      if (typeof o === "string") {
        expectedOutcomes.push({
          outcome: o,
          pointer: joinPointer("/triggers", name, "outcomes", i),
        });
      }
    });
  }
  const params: FlowGraph["params"] = Object.fromEntries(
    Object.entries(obj(doc.params) ?? {}).map(([k, v]) => {
      const p = obj(v) ?? {};
      const param: FlowParam = {
        ...(str(p.type) ? { type: str(p.type) as string } : {}),
        ...(Object.hasOwn(p, "default") ? { default: p.default } : {}),
        ...(str(p.description) ? { description: str(p.description) as string } : {}),
        pointer: joinPointer("/params", k),
      };
      return [k, param];
    }),
  );
  const limits = Object.fromEntries(
    Object.entries(obj(doc.limits) ?? {}).filter((e): e is [string, number] => {
      return typeof e[1] === "number";
    }),
  );
  const requires = obj(doc.requires);
  return {
    source: "desktop",
    id: str(doc.id) ?? "",
    version: str(doc.version) ?? "",
    title: str(doc.title) ?? "",
    ...(str(doc.description) ? { description: str(doc.description) } : {}),
    entry: nodes[0]?.id ?? null,
    nodes,
    edges,
    limits,
    params,
    triggers: Object.keys(triggers).sort(),
    triggerRules,
    expectedOutcomes,
    calls,
    stepsPointer: "/stages",
    features: [...features].sort(),
    ...(requires
      ? {
          requires: {
            ...(str(requires.engine) ? { engine: str(requires.engine) } : {}),
            pointer: "/requires/engine",
          },
        }
      : {}),
  };
}

/**
 * Where a file sits in Desktop's layout, `…/flows/<id>/<name>`: the folder's id and the file
 * name. Null for a file outside the layout (an import, a drive root, a share), which is not held
 * to its path.
 */
export function pathParts(file: string): { id: string; name: string } | null {
  const parts = file.split(/[\\/]/).filter(Boolean);
  const name = parts.at(-1);
  const id = parts.at(-2);
  if (parts.at(-3) !== "flows" || !name || !id) return null;
  return { id, name };
}

/** A value from the file as text for a message, never calling its own methods. */
const shown = (v: unknown): string =>
  typeof v === "string"
    ? v
    : v === undefined
      ? "missing"
      : `a ${Array.isArray(v) ? "list" : typeof v}`;

function checkPath(doc: DesktopDoc, file: string | undefined): Issue[] {
  const at = file === undefined ? null : pathParts(file);
  if (!at) return [];
  const issues: Issue[] = [];
  if (str(doc.id) !== at.id) {
    issues.push({
      code: "path-mismatch",
      severity: "error",
      message: `the file is in folder ${at.id}, but the flow's id is ${shown(doc.id)}: Desktop refuses it`,
      pointer: "/id",
    });
  }
  if (`${str(doc.version) ?? ""}.json` !== at.name) {
    issues.push({
      code: "path-mismatch",
      severity: "error",
      message: `the file is named ${at.name}, but the flow's version is ${shown(doc.version)}: the file must have the name of its version, or Desktop refuses it`,
      pointer: "/version",
    });
  }
  return issues;
}

function validateSource(
  doc: DesktopDoc,
  { schemas, offers }: { schemas: DesktopSchemas; offers: Offers },
  ctx: ValidationContext,
): Issue[] {
  const { format2 } = offers;
  const wrongId = idIssues(doc, ctx.catalog.built_in ?? []);
  const issues: Issue[] = [...checkPath(doc, ctx.file), ...wrongId];
  const v2 = doc.format === 2;
  const schema = v2 ? schemas.v2 : schemas.v1;
  if (v2 && !format2) {
    issues.push({
      code: "format",
      severity: "error",
      message: `Desktop refuses this flow: ${NO_FORMAT_2}`,
      pointer: "/format",
    });
  } else {
    // What is wrong with the id is said in plain words already.
    const found = checkSchema(schema, doc)
      .filter((i) => !wrongId.length || i.pointer !== "/id")
      .map(inFieldWords);
    issues.push(...found, ...numberIssues(doc, schema, ctx.catalog));
  }
  issues.push(...fieldIssues(doc, offers), ...engineIssues(doc, ctx.catalog));
  issues.push(...triggerIssues(doc, ctx.catalog), ...requiredFlowIssues(doc, ctx.knownFlows));
  const list: unknown[] = Array.isArray(doc.stages) ? doc.stages : [];
  if (!v2) {
    list.forEach((raw, i) => {
      const s = obj(raw) as Stage | undefined;
      if (!s || !needsFormat2(s)) return;
      const what =
        s.kind === "action"
          ? `the fields ${V2_FIELDS.filter((f) => f in s)
              .map(fieldTitle)
              .join(", ")}`
          : `a ${str(s.kind) ?? "non-action"} step`;
      issues.push({
        code: "format",
        severity: "error",
        message: `step ${stageId(s, i)} uses ${what}, which only a flow in format 2 can: ${format2 ? "set Format to 2, which needs Desktop #962" : NO_FORMAT_2}`,
        pointer: `/stages/${i}`,
        nodeId: stageId(s, i),
      });
    });
  }
  const seen = new Map<string, number>();
  const ids = new Set<string>();
  list.forEach((raw, i) => {
    const id = obj(raw)?.stage_id;
    if (typeof id !== "string") return;
    ids.add(id);
    const first = seen.get(id);
    if (first !== undefined) {
      issues.push({
        code: "duplicate-step",
        severity: "error",
        message: `step id ${id} is used twice (steps ${first + 1} and ${i + 1})`,
        pointer: `/stages/${i}/stage_id`,
        nodeId: id,
      });
    } else seen.set(id, i);
  });
  issues.push(...checkExpressionRefs(list, ids));
  return issues;
}

/**
 * Errors that are not about what a version has: its number, its place, the checkout itself, and the
 * engine that is chosen to check against.
 */
const NOT_CONTENT = new Set<Issue["code"]>([
  "version-bump",
  "path-mismatch",
  "contract",
  "needs-newer-engine",
]);

/**
 * The adapter checking against a checkout's own schemas. While the checkout has a contract file
 * that cannot be used, every definition carries an error for it: it was not checked against what
 * Desktop would check it against. `offers` is what of a flow the checkout has.
 */
export function desktopAdapterFor(
  schemas: DesktopSchemas,
  errors: readonly ContractError[] = [],
  offers: Offers = ALL_OFFERED,
): SourceAdapter<DesktopDoc> {
  const broken = errors.map(
    (e): Issue => ({
      code: "contract",
      severity: "error",
      message: `${e.file} in the Desktop folder cannot be used, so the editor's own copy is used: ${e.message}`,
      pointer: "",
    }),
  );
  const adapter: SourceAdapter<DesktopDoc> = {
    source: "desktop",
    displayName: "Desktop",
    noByteOrderMark: true,
    parse(text) {
      const { value, issues } = parseJson(text);
      if (value === undefined) return { doc: null, issues };
      if (!obj(value)) {
        return {
          doc: null,
          issues: [
            ...issues,
            {
              code: "parse",
              severity: "error",
              message: "a flow is a JSON object: it starts with { and ends with }",
              pointer: "",
            },
          ],
        };
      }
      const more = jsonIssues(text, value);
      const all = [...issues, ...more.issues];
      if (more.deep) return { doc: null, issues: all };
      return { doc: trackSource(text, value) as unknown as DesktopDoc, issues: all };
    },
    // The text the document was read from, changed only where the document was.
    serialize: writeTracked,
    toGraph: (doc) => desktopGraph(doc),
    validateSource: (doc, ctx) => [...broken, ...validateSource(doc, { schemas, offers }, ctx)],
    checkVersion(doc, shipped, ctx) {
      const [now, was] = [asVersioned(doc), asVersioned(shipped)];
      return checkVersion(now, was, ctx.catalog, moreBumpFindings(was, now));
    },
    checkDrafts: (doc, shipped, ctx) => draftIssues(doc, shipped, ctx),
    canonical,
    editor: offers === ALL_OFFERED ? desktopEditor : editorFor(offers),
    versions: versionsFor(offers, (doc, catalog) => {
      // What it has is checked whatever engine it needs, which is no reason to keep it out.
      const { issues } = validateText(adapter, adapter.serialize(doc), {
        catalog,
        pastEngine: true,
      });
      return issues.find((i) => i.severity === "error" && !NOT_CONTENT.has(i.code))?.message;
    }),
  };
  return adapter;
}

const asVersioned = (doc: DesktopDoc): VersionedDoc => ({
  doc,
  graph: desktopGraph(doc),
  canonical: canonicalSource(canonical(doc)),
});

/** The least version after `was` for what changed since, when `now` is below it, with why. */
function tooSmall(was: DesktopDoc, now: DesktopDoc, catalog: ActionCatalog) {
  const [a, b] = [asVersioned(was), asVersioned(now)];
  const { bump, reasons } = verdictOf([
    ...bumpFindings(a.graph, a.canonical, b.graph, b.canonical, catalog),
    ...moreBumpFindings(a, b),
  ]);
  if (bumpsEnough(was.version, now.version, bump)) return undefined;
  const least = nextVersion(was.version, bump, []);
  return { least: least ?? "a later one", why: reasons.join("; ") };
}

/** A version against the unpublished ones beside it: the one before it, and the one after. */
function draftIssues(
  doc: DesktopDoc,
  shipped: DesktopDoc | undefined,
  ctx: ValidationContext,
): Issue[] {
  const reads = (d: DesktopDoc | undefined): d is DesktopDoc =>
    obj(d) !== undefined && parseVersion(d!.version) !== null;
  if (!reads(doc)) return [];
  const floor = reads(shipped) ? shipped.version : undefined;
  const drafts = ((ctx.unpublished ?? []) as DesktopDoc[])
    .filter((d) => reads(d) && (floor === undefined || compareVersions(d.version, floor) > 0))
    .sort((a, b) => compareVersions(a.version, b.version));
  const before = drafts.findLast((d) => compareVersions(d.version, doc.version) < 0);
  const after = drafts.find((d) => compareVersions(d.version, doc.version) > 0);
  const messages: string[] = [];
  const own = before && tooSmall(before, doc, ctx.catalog);
  if (own) {
    messages.push(
      `the version before it is ${before.version}, which is not published, and the change from that needs ${own.least} or later (now ${doc.version}): ${own.why}`,
    );
  }
  const next = after && tooSmall(doc, after, ctx.catalog);
  if (next) {
    messages.push(
      `with this, ${after.version}, the version after it, would have to be ${next.least} or later: ${next.why}`,
    );
  }
  return messages.map((message) => ({
    code: "version-bump",
    severity: "error",
    message,
    pointer: "/version",
  }));
}

type VersionedDoc = VersionedGraph & { doc: DesktopDoc };

function canonical(doc: DesktopDoc): unknown {
  const { version: _v, changelog: _c, ...rest } = doc;
  return rest;
}

/** The adapter on the bundled schemas: for tests and the command line. */
export const desktopAdapter = desktopAdapterFor(desktopSchemas);

/** A source's contract as a checkout has it: what its definitions are checked against. */
export interface DesktopContract {
  adapter: SourceAdapter<DesktopDoc>;
  catalog: ActionCatalog;
  /** The files the folder does not have, for which the editor's own copies are used. */
  ownCopies: OwnCopy[];
  /** The files it has that cannot be used. */
  errors: ContractError[];
}

/** The contract of a checkout, from the files the host read ({@link DESKTOP_CONTRACT_FILES}). */
export function desktopContract(files: readonly ContractFile[]): DesktopContract {
  const { schemas, offers, ...rest } = readContractFiles(files);
  return { adapter: desktopAdapterFor(schemas, rest.errors, offers), ...rest };
}

/** The text to save for `doc`, read from `original`: unchanged bytes when nothing changed. */
export function writeDoc(original: string, doc: DesktopDoc): string {
  return writeLike(original, doc, desktopAdapter);
}
