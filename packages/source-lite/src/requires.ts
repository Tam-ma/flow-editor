/**
 * The oldest engine and gateway a playbook can run on, worked out from the features it uses, and
 * the check that its `requires` says so (tamma-brain `crates/tamma-brain-flows/src/requires.rs`).
 */
import { type ActionCatalog, type Issue, joinPointer, type Requirement } from "@flow-editor/core";
import { liteFeatureWords, liteInfo } from "./contract.ts";
import { workflowFeatures } from "./graph.ts";
import { gatewayFor } from "./releases.ts";
import { compareLiteVersions, parseLiteVersion } from "./semver.ts";
import { obj, parseRequires, str, workflowsOf } from "./types.ts";
import type { VersionFinding } from "./versions.ts";

export interface MinimumRequires {
  engine: number;
  /** The oldest released gateway with that engine; undefined when that cannot be worked out. */
  gateway: string | undefined;
  /** The features that need that engine. */
  because: string[];
}

/**
 * The lowest `requires` workflow `w` may declare. Declaring it is a feature itself (engine 3), so
 * it counts whether or not the workflow has it yet. `engine`, when higher than the features need,
 * is the engine the workflow declares: its gateway must have that one, or a refusal would name a
 * gateway that is too old.
 */
export function minimumRequires(w: unknown, catalog: ActionCatalog, engine = 0): MinimumRequires {
  return featuresNeed({ ...obj(w), requires: { engine: "", gateway: "" } }, catalog, engine);
}

/** What the features workflow `w` uses need, as it stands: one from before `requires` too. */
export function featuresNeed(w: unknown, catalog: ActionCatalog, engine = 0): MinimumRequires {
  const { contract } = liteInfo(catalog);
  const table = contract.catalog.engine;
  const used = workflowFeatures(w, catalog);
  let need = table.baseline;
  let because: string[] = [];
  for (const f of [...used.keys()].sort()) {
    const v = Object.hasOwn(table.features, f) ? (table.features[f] as number) : 0;
    if (v > need) {
      need = v;
      because = [f];
    } else if (v === need) because.push(f);
  }
  return {
    engine: need,
    gateway: gatewayFor(Math.max(need, engine), contract.releases ?? [], contract.build),
    because,
  };
}

/** Whether gateway `a` (undefined: not known) is older than `b`. */
export const olderGateway = (
  a: ReturnType<typeof parseLiteVersion>,
  b: string | undefined,
): boolean => {
  const vb = parseLiteVersion(b);
  return a !== null && vb !== null && compareLiteVersions(a, vb) < 0;
};

/**
 * Every playbook version that is new declares a `requires` no lower than it needs. `published` is
 * the playbook versions (`id@version`) that were published before: they stay as they are. Without
 * it nothing says which are new, so only a `requires` that is there is checked.
 */
export function checkRequires(
  doc: unknown,
  published: ReadonlySet<string> | undefined,
  catalog: ActionCatalog,
): VersionFinding[] {
  if (!liteInfo(catalog).declaresEngine) return [];
  const out: VersionFinding[] = [];
  const pack = `${str(obj(doc)?.pack_id) ?? ""}@${str(obj(doc)?.version) ?? ""}`;
  for (const { w, index } of workflowsOf(doc)) {
    const id = str(w.workflow_id) ?? "";
    if (published?.has(`${id}@${str(w.version) ?? ""}`)) continue;
    const declared = parseRequires(w.requires);
    if (!declared && !published) continue;
    const least = minimumRequires(w, catalog, declared?.engine);
    const engine = Math.max(least.engine, declared?.engine ?? 0);
    const gateway = least.gateway ?? "<the one with that engine>";
    const write = `{"engine": ">=${engine}", "gateway": ">=${gateway}"} or higher`;
    const at = (...more: string[]) => joinPointer("/workflows", index, "requires", ...more);
    const finding = (code: VersionFinding["code"], message: string, pointer: string) =>
      out.push({ code, pack, workflow: id, message: `${message}: ${write}`, pointer });
    if (!declared) {
      finding("requires-missing", "a new version declares requires", at());
    } else if (declared.engine < least.engine || olderGateway(declared.gateway, least.gateway)) {
      finding(
        "requires-too-low",
        "requires is lower than the features it uses need",
        at(declared.engine < least.engine ? "engine" : "gateway"),
      );
    } else if (least.gateway === undefined) {
      out.push({
        code: "requires-unverified",
        pack,
        workflow: id,
        message: `the gateway this Lite folder builds is not known, so the lowest one with engine ${engine} cannot be worked out`,
        pointer: at("gateway"),
      });
    }
  }
  return out;
}

/**
 * What the compiler itself refuses in a workflow's `requires`: a value that is not a minimum, and
 * a gateway newer than the one it is built into. (A newer engine is the shared check's, which stops at it.)
 */
export function checkDeclared(
  w: Record<string, unknown>,
  at: string,
  catalog: ActionCatalog,
): Issue[] {
  const r = obj(w.requires);
  const info = liteInfo(catalog);
  if (!r || !info.declaresEngine) return [];
  const name = str(w.workflow_id) ?? "";
  const issues: Issue[] = [];
  const wrong = (key: "engine" | "gateway", shape: string) =>
    issues.push({
      code: "engine-too-low",
      severity: "error",
      message: `playbook ${name} says it needs ${key} "${r[key]}": write it as "${shape}"`,
      pointer: joinPointer(at, "requires", key),
    });
  // Each value is read next to one that is right; what is not text is for the schema.
  if (typeof r.engine === "string" && !parseRequires({ engine: r.engine, gateway: ">=0.0.0" })) {
    wrong("engine", ">=3");
  }
  if (typeof r.gateway !== "string") return issues;
  const gateway = parseRequires({ engine: ">=1", gateway: r.gateway })?.gateway;
  if (!gateway) {
    wrong("gateway", ">=0.3.0");
    return issues;
  }
  const built = info.contract.build?.gateway;
  const known = parseLiteVersion(built);
  if (known && compareLiteVersions(gateway, known) > 0) {
    issues.push({
      code: "needs-newer-engine",
      severity: "error",
      message: `playbook ${name} needs gateway ${r.gateway}, and the Lite folder has ${built}`,
      pointer: joinPointer(at, "requires", "gateway"),
    });
  }
  return issues;
}

/** What a workflow declares, next to the lowest values it may, for the inspector. */
export function requirementsOf(w: unknown, catalog: ActionCatalog): Requirement[] {
  if (!liteInfo(catalog).declaresEngine) return [];
  const written = obj(obj(w)?.requires);
  const read = (key: "engine" | "gateway") =>
    parseRequires({ engine: ">=1", gateway: ">=0.0.0", [key]: written?.[key] });
  const engine = read("engine")?.engine ?? 0;
  const least = minimumRequires(w, catalog, engine);
  const declared = (key: "engine" | "gateway") => {
    const v = str(written?.[key]);
    return v === undefined ? {} : { declared: v };
  };
  const gateway = read("gateway")?.gateway ?? null;
  const has = Math.max(least.engine, engine);
  return [
    {
      path: ["requires", "engine"],
      label: "Engine",
      ...declared("engine"),
      minimum: `>=${least.engine}`,
      met: engine >= least.engine,
      why: `it uses ${least.because.map((f) => liteFeatureWords(f, catalog)).join(", ")}`,
    },
    {
      path: ["requires", "gateway"],
      label: "Gateway",
      ...declared("gateway"),
      ...(least.gateway !== undefined ? { minimum: `>=${least.gateway}` } : {}),
      met: gateway !== null && least.gateway !== undefined && !olderGateway(gateway, least.gateway),
      why:
        least.gateway === undefined
          ? "the gateway of the Lite folder is not known, so this cannot be checked"
          : `the oldest released gateway with engine ${has}`,
    },
  ];
}
