import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Issue, type ValidationContext, validateText } from "@flow-editor/core";
import {
  type BrainActivity,
  type BrainConnection,
  type BrainFlow,
  brainCatalog,
  createBrainAdapter,
} from "../src/index.ts";
import { readBrainCheckout } from "../src/node.ts";

const at = (path: string) => fileURLToPath(new URL(`../fixtures/${path}`, import.meta.url));

/** A made-up product checkout: the schema, and a catalog of sample activities on engine 2. */
export const checkoutDir = at("checkout");
/** The made-up flows, which live apart from the checkout. */
export const flowsDir = at("flows");

/** What Tamma's runner lists for those flows (`manifest --flows`). */
export const manifestText = readFileSync(at("release-manifest.json"), "utf8");

export const contract = readBrainCheckout(checkoutDir);
export const catalog = brainCatalog(contract);
export const adapter = createBrainAdapter(catalog);

export const flowText = (id: string, version: string) =>
  readFileSync(at(`flows/${id}/${version}.json`), "utf8");
export const build = flowText("sample-build", "1.0.0");
export const build11 = flowText("sample-build", "1.1.0");
export const sampleCheck = flowText("sample-check", "1.0.0");

export const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

export const text = (doc: unknown) => `${JSON.stringify(doc, null, 2)}\n`;

/** A copy of a flow, changed. */
export function changed(source: string, change: (d: BrainFlow) => void): BrainFlow {
  const doc = JSON.parse(source) as BrainFlow;
  change(doc);
  return doc;
}

export function step(doc: BrainFlow, id: string): BrainActivity {
  const found = doc.root.activities.find((a) => a.id === id);
  if (!found) throw new Error(`no step ${id}`);
  return found;
}

export function route(doc: BrainFlow, from: string, port?: string): BrainConnection {
  const found = doc.root.connections.find(
    (c) => c.source.activity === from && (port === undefined || c.source.port === port),
  );
  if (!found) throw new Error(`no connection ${from}:${port ?? ""}`);
  return found;
}

export const known = new Map([
  ["sample-build", ["1.0.0", "1.1.0"]],
  ["sample-check", ["1.0.0", "1.0.1"]],
]);

/** Every issue of one flow, with its sub-flows known. */
export const issuesOf = (doc: unknown, ctx: Partial<ValidationContext> = {}): Issue[] =>
  validateText(adapter, typeof doc === "string" ? doc : text(doc), {
    catalog,
    knownFlows: known,
    ...ctx,
  }).issues;

export const brief = (issues: readonly Issue[]) =>
  issues.map((i) => [i.severity, i.code, i.pointer ?? ""].join(" "));
