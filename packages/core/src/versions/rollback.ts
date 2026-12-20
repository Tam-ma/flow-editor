/** Making the next version of a file: a rollback, or any content that becomes one. */
import type { ActionCatalog } from "../model.ts";
import type { Bump } from "../semver.ts";
import { bumpTaken } from "./history.ts";
import {
  type AmongVersions,
  bumpCovers,
  largerBump,
  newestFile,
  type RaiseOptions,
  type SourceVersions,
  type Stamped,
  type VersionFile,
  verdictOf,
} from "./model.ts";

/** A version, and how far it had to go from the one it is counted from. */
export interface VersionStep {
  version: string;
  bump: Bump;
  reasons: string[];
}

type Rules<Doc> = Pick<SourceVersions<Doc>, "reads" | "compare" | "findings" | "nextVersion">;

/** The content of the readable files before a version. */
const docsBefore = <Doc>(versions: Rules<Doc>, files: readonly VersionFile<Doc>[], v: string) =>
  files
    .filter((f) => versions.reads(f.version) && versions.compare(f.version, v) < 0)
    .sort((a, b) => versions.compare(a.version, b.version))
    .flatMap((f) => (f.doc === null ? [] : [f.doc]));

/**
 * The version `content` takes: above every one there is, and as far as it has to be from the
 * newest version, from the newest published one, which a draft in between does not stand for, and
 * from what is open and not saved. Null when the newest version has that content already.
 */
export function versionFor<Doc>(
  versions: Rules<Doc>,
  content: Doc,
  options: AmongVersions<Doc>,
): VersionStep | null {
  const { files, catalog } = options;
  const saved = files.filter((f) => !f.unsaved);
  const taken = [...files.map((f) => f.version), ...(options.taken ?? [])];
  const newest = newestFile(versions, saved, (f) => f.doc !== null);
  const published = newestFile(versions, saved, (f) => f.doc !== null && f.published === true);
  const open = newestFile(versions, files, (f) => f.doc !== null && f.unsaved === true);
  if (!newest) throw new Error("there is no version here to count from");
  let best: VersionStep | null = null;
  for (const base of new Set([newest, published ?? newest, open ?? newest])) {
    const earlier = docsBefore(versions, saved, base.version);
    // For a draft over the base, the base itself is an earlier version too.
    const all = base === newest ? earlier : [...earlier, base.doc as Doc];
    const need = verdictOf(versions.findings(base.doc as Doc, content, catalog, undefined, all));
    if (need.bump === "none" && base === newest) return null;
    if (need.bump === "none" && base === open && !saved.some((f) => f.version === base.version)) {
      throw new Error(`${base.version}, which is open and not saved, has that already`);
    }
    const version = versions.nextVersion(base.version, need.bump, taken);
    if (version === null) throw new Error(`there is no version after ${base.version}`);
    if (!best || versions.compare(version, best.version) > 0) {
      const covered: boolean = best !== null && largerBump(best.bump, need.bump) === best.bump;
      best = { ...(covered && best ? best : need), version };
    }
  }
  return best;
}

/**
 * The smallest version `doc`, which may still change, can be saved as: above every published one,
 * and as far as it has to be from that and from the version before it. Where that makes the number
 * of the saved version after it too small, it goes past that one. Null when the one it has is
 * enough, or when there is none to count from. Open texts that are not
 * saved only take their versions.
 */
export function neededVersion<Doc>(
  versions: Rules<Doc> & Pick<SourceVersions<Doc>, "versionOf">,
  doc: Doc,
  options: RaiseOptions<Doc>,
): VersionStep | null {
  const { files, catalog, next = false, last: onTop = false } = options;
  const saved = files.filter((f) => !f.unsaved);
  const taken = new Set([...files.map((f) => f.version), ...(options.taken ?? [])]);
  const top = newestFile(versions, saved, (f) => onTop || f.published === true);
  const measured = new Map<VersionFile<Doc>, { bump: Bump; reasons: string[] }>();
  const needFrom = (base: VersionFile<Doc>) => {
    const known = measured.get(base);
    if (known) return known;
    const need =
      base.doc === null
        ? { bump: "none" as const, reasons: [] }
        : verdictOf(
            versions.findings(
              base.doc,
              doc,
              catalog,
              undefined,
              docsBefore(versions, saved, base.version),
            ),
          );
    measured.set(base, need);
    return need;
  };
  const before = (v: string) =>
    newestFile(versions, saved, (f) => versions.compare(f.version, v) < 0);
  /** The oldest saved version after `v`, when this content there makes its number too small. */
  const passed = (v: string) => {
    const after = saved
      .filter((f) => versions.reads(f.version) && versions.compare(f.version, v) > 0)
      .sort((a, b) => versions.compare(a.version, b.version))[0];
    if (!after?.doc) return undefined;
    const earlier = docsBefore(versions, saved, v);
    const need = verdictOf(versions.findings(doc, after.doc, catalog, undefined, earlier));
    if (bumpCovers(bumpTaken(v, after.version), need.bump)) return undefined;
    const least = versions.nextVersion(v, need.bump, []) ?? "a later one";
    const why = `${after.version}, the version after it, would have to be ${least}: ${need.reasons.join("; ")}`;
    return { base: after, need: { bump: needFrom(after).bump, reasons: [why] } };
  };
  /** The version that `v` is not far enough from, and how far it has to be. */
  const short = (v: string) => {
    const base = [top, before(v)].find(
      (f) =>
        f !== undefined &&
        (versions.compare(v, f.version) <= 0 ||
          !bumpCovers(bumpTaken(f.version, v), needFrom(f).bump)),
    );
    return base ? { base, need: needFrom(base) } : passed(v);
  };
  const now = versions.versionOf(doc);
  const reads = now !== undefined && versions.reads(now);
  if (!next && reads && !taken.has(now) && !short(now)) return null;

  let version = now;
  let why: { bump: Bump; reasons: string[] } = { bump: "none", reasons: [] };
  const last = newestFile(versions, saved);
  const start = next ? last : (top ?? last);
  const from = !next && reads ? short(now) : start && { base: start, need: needFrom(start) };
  if (from) {
    why = from.need;
    version =
      versions.nextVersion(from.base.version, why.bump, next ? [...taken] : []) ?? undefined;
  } else if (!reads) return null;
  else if (next) version = versions.nextVersion(now, "patch", [...taken]) ?? undefined;
  for (;;) {
    if (version === undefined)
      throw new Error(`there is no version after ${from?.base.version ?? now}`);
    const near = short(version);
    if (!near && !taken.has(version)) return { ...why, version };
    if (near) {
      const { base, need } = near;
      if (largerBump(why.bump, need.bump) !== why.bump) why = need;
      version = versions.nextVersion(base.version, need.bump, []) ?? undefined;
    } else version = versions.nextVersion(version, "patch", []) ?? undefined;
  }
}

export interface RollbackOptions {
  /** The version to go back to: the file's, or the flow's when `part` names one. */
  to: string;
  part?: string;
  /** The file to take the flow from, by its version, when two give `to` other content. */
  file?: string;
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
  const { to, part, file, catalog, taken } = options;
  const saved = files.filter((f) => !f.unsaved);
  const target =
    part === undefined
      ? saved.find((f) => f.version === to)
      : newestFile(
          versions,
          saved,
          (f) =>
            f.doc !== null &&
            (file === undefined || f.version === file) &&
            versions.head(f.doc, catalog, part)?.version === to,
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
        files,
        catalog,
        note: options.note ?? `Goes back to ${to}`,
        rollbackOf: to,
        ...(taken ? { taken } : {}),
      });
  if (!next) throw new Error(`${to} is what the newest version has already`);
  return next;
}
