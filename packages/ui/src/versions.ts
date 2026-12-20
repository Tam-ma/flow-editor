/** Which versions of a flow there are, what is published, and which one a change is held to. */
import { type ActionCatalog, cloneTracked, compareVersions, parseVersion } from "@flow-editor/core";
import type { FlowEntry } from "./host.ts";
import type { Raised, SourceDef } from "./sources.ts";

const real = (vs: readonly string[]) => vs.filter((v) => parseVersion(v));

export const newest = (vs: readonly string[]): string | undefined =>
  real(vs).reduce<string | undefined>(
    (m, v) => (m === undefined || compareVersions(v, m) > 0 ? v : m),
    undefined,
  );

export interface VersionState {
  /** The version is on origin/main; null when nobody can say. */
  published: boolean | null;
  /** The version its changes are measured from, when it may still change. */
  base?: string;
  /** The versions it must be above. */
  above: string[];
  /** A newer version that is not published, so it can still change. */
  draft?: string;
}

/**
 * What holds for `version` of a flow. It is measured from the newest published version, or, when
 * nobody can say what is published, from the one before it.
 */
export function versionState(
  entry: FlowEntry | undefined,
  version: string,
  known: boolean,
): VersionState {
  const here = entry?.versions ?? [];
  const mine = here.find((v) => v.version === version);
  const published = known ? (mine?.published ?? false) : null;
  if (!known) {
    if (!parseVersion(version)) return { published, above: [] };
    const above = real(here.map((v) => v.version)).filter((v) => compareVersions(v, version) < 0);
    const base = newest(above);
    return { published, above, ...(base ? { base } : {}) };
  }
  const shipped = here.filter((v) => v.published).map((v) => v.version);
  if (published) {
    const last = newest(here.map((v) => v.version));
    const draft =
      last && parseVersion(version) && compareVersions(last, version) > 0 && !shipped.includes(last)
        ? { draft: last }
        : {};
    return { published, above: [], ...draft };
  }
  const base = newest(shipped);
  return { published, above: [...shipped, ...(entry?.ahead ?? [])], ...(base ? { base } : {}) };
}

/** The document without a changelog that tells of the version before it. */
function withoutOldNote(doc: unknown, last: unknown): unknown {
  const note = (d: unknown) => (d as { changelog?: unknown } | null)?.changelog;
  if (note(doc) === undefined || note(doc) !== note(last)) return doc;
  const next = cloneTracked(doc) as { changelog?: unknown };
  delete next.changelog;
  return next;
}

/** A copy of `doc` as the next version of its flow, whose newest version is `last`. */
export function asNewVersion(
  source: SourceDef,
  doc: unknown,
  last: unknown,
  catalog: ActionCatalog,
  taken: readonly string[],
): Raised {
  const next = source.raise?.(withoutOldNote(doc, last), last, catalog, taken);
  if (!next) {
    throw new Error(
      "the next version cannot be worked out: the newest one is not major.minor.patch",
    );
  }
  return next;
}
