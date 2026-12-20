/** Which versions of a flow there are, what is published, and which one a change is held to. */
import {
  type AmongVersions,
  cloneTracked,
  newestFile,
  type SourceVersions,
  type Stamped,
  type VersionFile,
} from "@flow-editor/core";
import { parseLiteVersion } from "@flow-editor/source-lite";
import { compareSemver, type FlowEntry } from "./host.ts";

// biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
type Versions = SourceVersions<any>;
/** A version, and its file when the checkout has one. */
export type PlacedVersion = VersionFile & { path?: string };

/** A version, as Lite writes them too: with a pre-release or without. */
const isVersion = (v: string) => parseLiteVersion(v) !== null;
const real = (vs: readonly string[]) => vs.filter(isVersion);

export const newest = (vs: readonly string[]): string | undefined =>
  real(vs).reduce<string | undefined>(
    (m, v) => (m === undefined || compareSemver(v, m) > 0 ? v : m),
    undefined,
  );

export interface VersionState {
  /** The version is on origin/main; null when nobody can say. */
  published: boolean | null;
  /** The version its changes are measured from, when it may still change. */
  base?: string;
  /** A newer version that is not published, so it can still change. */
  draft?: string;
}

/**
 * What holds for `version` of a flow. It is measured from the newest published version, whether
 * the checkout has it or not, or, when nobody can say what is published, from the one before it.
 */
export function versionState(
  entry: FlowEntry | undefined,
  version: string,
  known: boolean,
): VersionState {
  const here = entry?.versions ?? [];
  const ahead = entry?.ahead ?? [];
  const shipped = [...here.filter((v) => v.published).map((v) => v.version), ...ahead];
  const published = known ? shipped.includes(version) : null;
  if (!known) {
    if (!isVersion(version)) return { published };
    const base = newest(
      real(here.map((v) => v.version)).filter((v) => compareSemver(v, version) < 0),
    );
    return { published, ...(base ? { base } : {}) };
  }
  if (published) {
    const last = newest(here.map((v) => v.version));
    const draft =
      last && isVersion(version) && compareSemver(last, version) > 0 && !shipped.includes(last)
        ? { draft: last }
        : {};
    return { published, ...draft };
  }
  const base = newest(shipped);
  return { published, ...(base ? { base } : {}) };
}

/** The document without a changelog that tells of the version before it. */
function withoutOldNote(doc: unknown, last: unknown): unknown {
  const note = (d: unknown) => (d as { changelog?: unknown } | null)?.changelog;
  if (note(doc) === undefined || note(doc) !== note(last)) return doc;
  const next = cloneTracked(doc) as { changelog?: unknown };
  delete next.changelog;
  return next;
}

/**
 * `doc` with the smallest versions that its changes allow; null when it has them. `own` is the file
 * it was opened from: that can be written over, but a version of its own comes after it.
 */
export function raiseOf(
  versions: Versions,
  doc: unknown,
  own: { path: string; version: string },
  among: Omit<AmongVersions<unknown>, "files"> & { files: readonly PlacedVersion[] },
): Stamped<unknown> | null {
  // Nor does another open text take the version that this one had first.
  const files = among.files.filter(
    (f) => f.path !== own.path && !(f.unsaved && f.version === own.version),
  );
  const now = versions.versionOf(doc);
  const last = !!versions.settle && !among.files.some((f) => !f.unsaved && f.version === now);
  const inPlace = versions.raise(doc, { ...among, files, last });
  // Its own file stays where it is when it becomes another version.
  const placed = (to: Stamped<unknown> | null) =>
    to && versions.settle ? { ...to, doc: versions.settle(to.doc, among.files) } : to;
  if (now === own.version) return placed(inPlace);
  const asNew = versions.raise(doc, { ...among, last });
  return placed(asNew && inPlace?.version === own.version ? inPlace : asNew);
}

/** A copy of `doc` as the next version of its flow. */
export function asNewVersion(
  versions: Versions,
  doc: unknown,
  among: AmongVersions<unknown>,
): Stamped<unknown> {
  const saved = among.files.filter((f) => !f.unsaved);
  const last =
    newestFile(versions, saved, (f) => f.published === true) ?? newestFile(versions, saved);
  const next = versions.raise(withoutOldNote(doc, last?.doc ?? doc), { ...among, next: true });
  if (!next) {
    throw new Error(
      "the next version cannot be worked out: the newest one is not major.minor.patch",
    );
  }
  return next;
}
