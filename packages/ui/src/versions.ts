/** Which versions of a flow there are, what is published, and which one a change is held to. */
import { type ActionCatalog, cloneTracked } from "@flow-editor/core";
import { type PackHistory, parseLiteVersion } from "@flow-editor/source-lite";
import { compareSemver, type FlowEntry } from "./host.ts";
import type { Raised, SourceDef } from "./sources.ts";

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
  /** The versions it must be above. */
  above: string[];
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
    if (!isVersion(version)) return { published, above: [] };
    const above = real(here.map((v) => v.version)).filter((v) => compareSemver(v, version) < 0);
    const base = newest(above);
    return { published, above, ...(base ? { base } : {}) };
  }
  if (published) {
    const last = newest(here.map((v) => v.version));
    const draft =
      last && isVersion(version) && compareSemver(last, version) > 0 && !shipped.includes(last)
        ? { draft: last }
        : {};
    return { published, above: [], ...draft };
  }
  const base = newest(shipped);
  return { published, above: shipped, ...(base ? { base } : {}) };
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
  history: PackHistory,
): Raised {
  const next = source.raise?.(withoutOldNote(doc, last), last, catalog, taken, history);
  if (!next) {
    throw new Error(
      "the next version cannot be worked out: the newest one is not major.minor.patch",
    );
  }
  return next;
}
