/** Making the next version of a file: a rollback, or any content that becomes one. */
import type { ActionCatalog } from "../model.ts";
import type { Bump } from "../semver.ts";
import {
  largerBump,
  newestFile,
  type SourceVersions,
  type Stamped,
  type StampOptions,
  type VersionFile,
  verdictOf,
} from "./model.ts";

interface Step {
  version: string;
  bump: Bump;
  reasons: string[];
}

/**
 * The version `content` takes: above every one there is, and as far as it has to be both from the
 * newest version and from the newest published one, which a draft in between does not stand for.
 * Null when the newest version has that content already.
 */
export function versionFor<Doc>(
  versions: Pick<SourceVersions<Doc>, "reads" | "compare" | "findings" | "nextVersion">,
  content: Doc,
  options: Omit<StampOptions<Doc>, "note">,
): Step | null {
  const { files, catalog } = options;
  const saved = files.filter((f) => !f.unsaved);
  const taken = [...saved.map((f) => f.version), ...(options.taken ?? [])];
  const newest = newestFile(versions, saved, (f) => f.doc !== null);
  const published = newestFile(versions, saved, (f) => f.doc !== null && f.published === true);
  if (!newest) throw new Error("there is no version here to count from");
  let best: Step | null = null;
  for (const base of new Set([newest, published ?? newest])) {
    const earlier = saved
      .filter(
        (f) =>
          f.doc !== null &&
          versions.reads(f.version) &&
          versions.compare(f.version, base.version) < 0,
      )
      .map((f) => f.doc as Doc);
    // For a draft over the base, the base itself is an earlier version too.
    const all = base === newest ? earlier : [...earlier, base.doc as Doc];
    const need = verdictOf(versions.findings(base.doc as Doc, content, catalog, undefined, all));
    if (base === newest && need.bump === "none") return null;
    const version = versions.nextVersion(base.version, need.bump, taken);
    if (version === null) throw new Error(`there is no version after ${base.version}`);
    if (!best || versions.compare(version, best.version) > 0) {
      const covered: boolean = best !== null && largerBump(best.bump, need.bump) === best.bump;
      best = { ...(covered && best ? best : need), version };
    }
  }
  return best;
}

export interface RollbackOptions {
  /** The version to go back to: the file's, or the flow's when `part` names one. */
  to: string;
  part?: string;
  catalog: ActionCatalog;
  /** The changelog note; says where it goes back to when left out. */
  note?: string;
  /** Versions that are taken though they have no file here. */
  taken?: readonly string[];
}

/**
 * The content of an earlier version as a new version. Nothing that is there changes. Throws, with a
 * reason for the person, when there is nothing to go back to.
 */
export function rollback<Doc>(
  versions: SourceVersions<Doc>,
  files: readonly VersionFile<Doc>[],
  options: RollbackOptions,
): Stamped<Doc> {
  const { to, part, catalog, taken } = options;
  const saved = files.filter((f) => !f.unsaved);
  const target =
    part === undefined
      ? saved.find((f) => f.version === to)
      : newestFile(
          versions,
          saved,
          (f) => f.doc !== null && versions.head(f.doc, catalog, part)?.version === to,
        );
  if (!target) throw new Error(`there is no version ${to} here`);
  if (target.doc === null) throw new Error(`${to} cannot be read`);
  const newest = newestFile(versions, saved);
  if (!newest?.doc) throw new Error(`${newest?.version ?? to}, the newest version, cannot be read`);
  const same = versions.content(newest.doc, part) === versions.content(target.doc, part);
  const content =
    part === undefined
      ? target.doc
      : (versions.withPart?.(newest.doc, target.doc, part) ?? target.doc);
  const next = same
    ? null
    : versions.stamp(content, {
        files: saved,
        catalog,
        note: options.note ?? `Goes back to ${to}`,
        rollbackOf: to,
        ...(taken ? { taken } : {}),
      });
  if (!next) throw new Error(`${to} is what the newest version has already`);
  return next;
}
