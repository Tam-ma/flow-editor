/**
 * What must be right in a version before anything is run to publish it, and what its changelog
 * note says. The dialog knows only {@link PublishRules}. The rules themselves are the editor's
 * and the Versions view's: this asks them with what is published, and nothing else.
 */
import { newestFile, type VersionFile, validateText } from "@flow-editor/core";
import type { SourceContract, SourceDef } from "../sources.ts";

/** A published version, with the text it has on origin/main. */
// biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
export interface Shipped extends VersionFile<any> {
  text: string | null;
  why?: string;
}

/** A version, with what it is measured against. */
export interface Candidate {
  version: string;
  text: string;
  /** Its place in a layout, for the checks of a path. */
  file?: string;
  /**
   * Every published version of the flow. Other drafts do not count: they are not there when this
   * one is.
   */
  published: readonly Shipped[];
  knownFlows?: ReadonlyMap<string, readonly string[]>;
}

export interface PublishRules {
  /** What is wrong with the version, in words; nothing when it may be published. */
  problems(c: Candidate): string[];
  /** The changelog note the file has, or an empty text. */
  note(c: Candidate): string;
  /**
   * The one changelog field the note is the text of: the flow's own (null), or that of the
   * playbook with this id. Undefined when it is no one field's, as when several playbooks changed.
   */
  noteFrom(c: Candidate): string | null | undefined;
}

export function rulesOf(source: SourceDef, contract: SourceContract): PublishRules {
  const { catalog } = contract;
  const adapter = contract.adapter(0);
  const { versions } = adapter;
  if (!versions) throw new Error(`the versions of ${source.displayName} are not known`);
  /** The note, and the one field it is the text of. */
  const noted = (c: Candidate): { text: string; from?: string | null } => {
    const { doc } = adapter.parse(c.text);
    if (doc === null) return { text: "" };
    const before = c.published.flatMap((f) => (f.doc === null ? [] : [f.doc]));
    const noteIn = (d: unknown, part?: string) =>
      (versions.head(d, catalog, part)?.note ?? "").trim();
    if (!versions.parts) {
      const base = newestFile(versions, c.published);
      const note = noteIn(doc);
      // One that was not changed tells of the version before this one.
      return base?.doc && noteIn(base.doc) === note ? { text: "" } : { text: note, from: null };
    }
    const notes = versions.parts(doc).flatMap((part) => {
      const version = versions.versionOf(doc, part);
      const known = before.some((d) => versions.versionOf(d, part) === version);
      const text = known ? "" : noteIn(doc, part);
      return text ? [{ part, text }] : [];
    });
    const [only] = notes;
    if (only && notes.length === 1) return { text: only.text, from: only.part };
    return { text: notes.map((n) => `- ${n.part}: ${n.text}`).join("\n") };
  };
  const rules: PublishRules = {
    problems(c) {
      const { published } = c;
      if (published.some((f) => f.version === c.version)) {
        return ["it is published already, and never changes: make a new version"];
      }
      const out: string[] = [];
      const newer = published
        .map((f) => f.version)
        .filter((v) => versions.reads(v) && versions.reads(c.version))
        .filter((v) => versions.compare(v, c.version) > 0);
      if (newer.length) out.push(`${newer.join(", ")} is published, and newer`);
      for (const f of published) {
        if (f.doc === null) out.push(`${f.version} is published, and cannot be read: ${f.why}`);
      }
      for (const e of contract.errors) {
        out.push(`${e.file} of the ${source.displayName} checkout cannot be used: ${e.message}`);
      }
      const base = newestFile(versions, published) as Shipped | undefined;
      const ctx = {
        catalog,
        ...(typeof base?.text === "string" ? { shipped: base.text } : {}),
        published: published.flatMap((f) => (f.doc === null ? [] : [f.doc])),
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
      const { doc } = adapter.parse(c.text);
      // A pack's version rules ask this of each playbook.
      const takes = doc !== null && !versions.parts && (versions.takesNote?.(doc) ?? true);
      if (takes && !rules.note(c)) out.push("it has no changelog note of its own");
      return out;
    },
    note: (c) => noted(c).text,
    noteFrom: (c) => noted(c).from,
  };
  return rules;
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
