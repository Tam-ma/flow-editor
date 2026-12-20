/**
 * What must be right in a version before anything is run to publish it, and what its changelog
 * note says. The dialog knows only {@link PublishRules}.
 */
import { type ActionCatalog, validateText } from "@flow-editor/core";
import { checkRequires, type LitePack } from "@flow-editor/source-lite";
import { compareSemver } from "../host.ts";
import { parsed, type SourceContract, type SourceDef } from "../sources.ts";

/** A version, with what it is measured against. */
export interface Candidate {
  id: string;
  version: string;
  text: string;
  /** Its place in a layout, for the checks of a path. */
  file?: string;
  /** Every published version of the flow. */
  published: string[];
  /** The text of the newest of them. */
  base?: string;
  /** The published versions as documents, for a source whose files hold several flows. */
  earlier: unknown[];
  knownFlows?: ReadonlyMap<string, readonly string[]>;
}

export interface PublishRules {
  /** What is wrong with the version, in words; nothing when it may be published. */
  problems(c: Candidate): string[];
  /** The changelog note the file has, or an empty text. */
  note(c: Candidate): string;
}

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The playbooks of a pack. */
const playbooks = (doc: unknown) => {
  const all = obj(doc)?.workflows;
  return (Array.isArray(all) ? all : []).map((w) => ({
    id: str(obj(w)?.workflow_id),
    version: str(obj(w)?.version),
    note: str(obj(w)?.changelog).trim(),
  }));
};

const key = (w: { id: string; version: string }) => `${w.id}@${w.version}`;

/** The playbooks whose version no published pack has. */
function changed(c: Candidate) {
  const before = new Set(c.earlier.flatMap(playbooks).map(key));
  return { before, now: playbooks(parsed(c.text)).filter((w) => !before.has(key(w))) };
}

/** What the flows repository asks of each new playbook version, whatever the pack is compared to. */
function liteProblems(c: Candidate, catalog: ActionCatalog): string[] {
  const { before, now } = changed(c);
  const requires = checkRequires(parsed(c.text) as LitePack, before, catalog);
  return [
    ...now.filter((w) => w.note === "").map((w) => `${w.id} ${w.version} has no changelog note`),
    ...requires.map((f) => `${f.workflow}: ${f.message}`),
  ];
}

export function rulesOf(source: SourceDef, contract: SourceContract): PublishRules {
  const { catalog } = contract;
  return {
    problems(c) {
      if (c.published.includes(c.version)) {
        return ["it is published already, and never changes: make a new version"];
      }
      const out: string[] = [];
      const newer = c.published.filter((v) => compareSemver(v, c.version) > 0);
      if (newer.length) out.push(`${newer.join(", ")} is published, and newer`);
      for (const e of contract.errors) {
        out.push(`${e.file} of the ${source.displayName} checkout cannot be used: ${e.message}`);
      }
      const adapter = contract.adapter(0);
      const ctx = {
        catalog,
        ...(c.base === undefined ? {} : { shipped: c.base }),
        ...(c.file === undefined ? {} : { file: c.file }),
        ...(c.knownFlows ? { knownFlows: c.knownFlows } : {}),
      };
      try {
        const issues = adapter.validateWhole
          ? adapter.validateWhole(c.text, ctx)
          : validateText(adapter, c.text, ctx).issues;
        for (const i of issues) {
          if (i.severity !== "error") continue;
          out.push(i.line === undefined ? i.message : `line ${i.line}: ${i.message}`);
        }
      } catch (e) {
        out.push(`it cannot be checked: ${e instanceof Error ? e.message : e}`);
      }
      // Said by the version rules too, unless there is no version to compare with.
      if (source.id === "lite" && !out.length) out.push(...liteProblems(c, catalog));
      return out;
    },
    note(c) {
      if (!source.parts) return str(obj(parsed(c.text))?.changelog).trim();
      const notes = changed(c).now.filter((w) => w.note !== "");
      const [only] = notes;
      if (only && notes.length === 1) return only.note;
      return notes.map((w) => `- ${w.id}: ${w.note}`).join("\n");
    },
  };
}

/** What changes, in a line for the title: how the note begins. */
export function summaryOf(note: string): string {
  const line = (note.split("\n").find((l) => l.trim() !== "") ?? "")
    .replace(/^\s*- /, "")
    .trim()
    .replace(/\.$/, "");
  if (line.length <= 100) return line;
  const cut = line.slice(0, 100);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 60))}…`;
}
