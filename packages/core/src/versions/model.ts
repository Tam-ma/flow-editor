/**
 * What a source says about the versions of its files, for the history, the comparison of two
 * versions, rollbacks, callers and the release matrix. The work itself is shared; this is what only
 * the source knows. It is about whole files: the flows inside one (a pack's playbooks) are its
 * parts, named by id.
 */
import type { ActionCatalog, FlowGraph } from "../model.ts";
import type { Bump } from "../semver.ts";

/** Something a version needs of the product it runs on: an engine, or a gateway. */
export interface Need {
  name: string;
  /** The lowest that will do, without `>=`; null when nobody can say. */
  least: string | null;
  /** Whether the file says so; otherwise the source worked it out. */
  declared: boolean;
  /** Why what the file says is not to be relied on, as a sentence without its full stop. */
  doubt?: string;
}

/** What a file says of one of its versions. */
export interface VersionHead {
  version: string;
  /** Its changelog note. */
  note?: string;
  needs: Need[];
  /** The earlier version it says it goes back to. */
  rollbackOf?: string;
}

/** One reason a change needs a bump of at least this size. */
export interface BumpFinding {
  bump: Exclude<Bump, "none">;
  reason: string;
  /** The key of the change it is about (see {@link Part}); left out when no one change shows it. */
  at?: string;
}

/**
 * A piece of a file that is compared on its own: its settings, or a step. The change of a field
 * has the key `<part>/<path>`.
 */
export interface Part {
  key: string;
  /** What it is called in a sentence, such as `Step scan`; empty for the flow itself. */
  label: string;
  value: object;
  /** Fields that are compared elsewhere: a step's routes, or the version. */
  omit?: readonly string[];
  step?: string;
  /** What a step does, for when it comes or goes. */
  detail?: string;
  /** A field's path as a person knows it. */
  short?(path: readonly string[]): readonly string[];
  /**
   * Words for a value that reads better as a whole than field by field, such as `changed from a
   * variable to 3`; null for one that does not.
   */
  whole?(before: unknown, after: unknown, path: readonly string[]): string | null;
  /** Fields that only say how it is drawn, and what to say when they change. */
  look?: { is(path: readonly string[]): boolean; text: string };
  /** Compared only when both versions have it: something else tells that it came or went. */
  paired?: boolean;
}

/** A call of another flow, as a file pins it. */
export interface FlowCall {
  /** The flow of the file that calls, when the file holds several. */
  part?: string;
  flow: string;
  range?: string;
  step?: string;
  /** The flow it calls is in the same file. */
  within?: true;
  /** Where the range is, for the source itself. */
  place?: readonly (string | number)[];
}

/** One version of a file in a checkout, or the text that is open. */
export interface VersionFile<Doc = unknown> {
  version: string;
  /** On the checkout's origin/main; null when nobody can say. */
  published: boolean | null;
  /** Null when it cannot be read. Of a published version, what is published. */
  doc: Doc | null;
  /** It is only on origin/main: the checkout has no file of it. */
  away?: boolean;
  /** The checkout's file has another content than the published one. */
  differs?: boolean;
  /** The open text, which has no file of its own yet. */
  unsaved?: boolean;
}

/** What a version has to fit in with. */
export interface AmongVersions<Doc> {
  /** Every version there is, and the open texts of the flow that are not saved. */
  files: readonly VersionFile<Doc>[];
  catalog: ActionCatalog;
  /** Versions that are taken though none of `files` has them. */
  taken?: readonly string[];
}

export interface RaiseOptions<Doc> extends AmongVersions<Doc> {
  /** It becomes a version of its own, after every one there is, whatever version it has now. */
  next?: boolean;
  /** It has no file yet, so it comes after every one there is, as far as it has to be from that. */
  last?: boolean;
}

export interface StampOptions<Doc> extends AmongVersions<Doc> {
  note: string;
  /** Set for a rollback: the version whose content this is. */
  rollbackOf?: string;
}

/** A document made ready to be the next version. */
export interface Stamped<Doc> {
  doc: Doc;
  version: string;
  /** What got a new version, as `<id> <version>`. */
  raised: string[];
  bump: Bump;
  reasons: string[];
  /** What the source's version rules still refuse, for which a person has to choose. */
  problems?: string[];
}

/** One release of the product that runs a source's flows. */
export interface ProductRelease {
  version: string;
  /** What it has, by the names in {@link Need}. */
  has: Readonly<Record<string, string>>;
  /** The one the checkout builds, which is not out yet. */
  building?: boolean;
}

export interface ProductReleases {
  /** Such as `Lite gateway`. */
  product: string;
  /** Oldest first. */
  releases: readonly ProductRelease[];
  compare(a: string, b: string): number;
}

export interface SourceVersions<Doc = unknown> {
  /** Whether two ways to write a number are two values (0.70 and 0.7), for a source that says so. */
  numbers: "value" | "written";
  /** Whether such a file has a place for a changelog note; each has one when this is left out. */
  takesNote?(doc: Doc): boolean;
  /** Whether a text is a version of this source. */
  reads(version: string): boolean;
  /** Below 0 when `a` is older. Both must be versions it reads. */
  compare(a: string, b: string): number;
  /** Whether a version is in a range, as this source's runtime resolves the calls it makes. */
  satisfies(version: string, range: string): boolean;
  /** The flows in a file, by id, when it can hold several. */
  parts?(doc: Doc): string[];
  /** Where a flow of the file is in it. */
  pointer?(doc: Doc, part: string): string | undefined;
  /** The version the file, or a flow in it, says it is. */
  versionOf(doc: Doc, part?: string): string | undefined;
  /**
   * What the file, or a flow in it, says of its version; null when the flow is not there. With
   * `before`, a file whose note is made of its flows' leaves out those that did not change.
   */
  head(doc: Doc, catalog: ActionCatalog, part?: string, before?: Doc): VersionHead | null;
  /** Equal for two versions with the same content, whatever their version, note and formatting. */
  content(doc: Doc, part?: string): string;
  graph(doc: Doc, catalog: ActionCatalog, part?: string): FlowGraph;
  /** Why a change needs the bump it needs; `earlier` are the versions before `before`. */
  findings(
    before: Doc,
    after: Doc,
    catalog: ActionCatalog,
    part?: string,
    earlier?: readonly Doc[],
  ): BumpFinding[];
  /** The file, or a flow in it, piece by piece. */
  outline(doc: Doc, catalog: ActionCatalog, part?: string): Part[];
  calls(doc: Doc): FlowCall[];
  /** The document with another range on one of its calls; throws when the call is not there. */
  withRange(doc: Doc, call: FlowCall, range: string): Doc;
  /** The next version after `from` for a bump, above every one in `taken`; null when there is none. */
  nextVersion(from: string, bump: Bump, taken: readonly string[]): string | null;
  /** Why no new file is made of a document here (an import, a copy, a new version). */
  refuses?(doc: Doc): string | undefined;
  /**
   * `content` as the next version, above every version there is, with the note where this source
   * keeps it. Null when the newest version has that content already.
   */
  stamp(content: Doc, options: StampOptions<Doc>): Stamped<Doc> | null;
  /**
   * `doc`, a version that may still change, with the smallest versions that are enough; null when
   * it has them. Its own file is not among `files`.
   */
  raise(doc: Doc, options: RaiseOptions<Doc>): Stamped<Doc> | null;
  /**
   * For a source whose files say their place in the history: `doc` with the one it has among the
   * files that are there when it is written; `doc` itself when it says that. Such a source has no
   * new version below one that is there, which would take its place.
   */
  settle?(doc: Doc, files: readonly VersionFile<Doc>[]): Doc;
  /**
   * For a file whose flows call each other: `doc`, a version that may still change, after an edit
   * of one of its calls, with the versions and notes that its flows have to have for it.
   */
  amend?(doc: Doc, options: StampOptions<Doc>): Stamped<Doc>;
  /** `doc` with one of its flows as `from` has it. */
  withPart?(doc: Doc, from: Doc, part: string): Doc;
  /** The releases of the product, when it gives any data. */
  releases?(catalog: ActionCatalog): ProductReleases | null;
}

const RANK: Record<Bump, number> = { none: 0, patch: 1, minor: 2, major: 3 };

export const largerBump = (a: Bump, b: Bump): Bump => (RANK[a] >= RANK[b] ? a : b);

export const bumpCovers = (took: Bump, needed: Bump): boolean => RANK[took] >= RANK[needed];

/** The bump findings call for, with the reasons of that size. */
export function verdictOf(findings: readonly BumpFinding[]): { bump: Bump; reasons: string[] } {
  const bump = findings.reduce<Bump>((m, f) => largerBump(m, f.bump), "none");
  return { bump, reasons: findings.filter((f) => f.bump === bump).map((f) => f.reason) };
}

/** The newest of some files that holds for `keep`; those whose version cannot be read never do. */
export function newestFile<Doc>(
  versions: Pick<SourceVersions<Doc>, "reads" | "compare">,
  files: readonly VersionFile<Doc>[],
  keep: (file: VersionFile<Doc>) => boolean = () => true,
): VersionFile<Doc> | undefined {
  return files
    .filter((f) => versions.reads(f.version) && keep(f))
    .reduce<VersionFile<Doc> | undefined>(
      (m, f) => (m === undefined || versions.compare(f.version, m.version) > 0 ? f : m),
      undefined,
    );
}
