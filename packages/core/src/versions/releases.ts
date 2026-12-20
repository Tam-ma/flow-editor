/** Which release of a product can run which version of a flow. */
import type { Need, ProductRelease, ProductReleases } from "./model.ts";

/** `ships`: it has the version in it. `runs`: it has what the version needs. */
export type ReleaseCell = "ships" | "runs" | "no" | "unknown";

export interface MatrixRow {
  version: string;
  /** The oldest release that can run it; null when none can, undefined when that is not known. */
  lowest: string | null | undefined;
  /** One for each release, in their order. */
  cells: ReleaseCell[];
}

export type ReleaseMatrix =
  | { known: false }
  | { known: true; product: string; releases: readonly ProductRelease[]; rows: MatrixRow[] };

const meets = (has: string, { name, least }: Need, compare: ProductReleases["compare"]) =>
  name === "engine" ? Number(has) >= Number(least) : compare(has, least) >= 0;

/** `flow` is its id in the manifests. `known: false` when the product gives no data. */
export function releaseMatrix(
  flow: string,
  versions: readonly { version: string; needs?: readonly Need[] }[],
  product: ProductReleases | null,
): ReleaseMatrix {
  if (!product?.releases.length) return { known: false };
  const { releases, compare } = product;
  const rows = versions.map(({ version, needs: own }): MatrixRow => {
    const shipped = releases.map((r) =>
      r.carries.find((c) => c.flow === flow && c.version === version),
    );
    // The newest manifest that has it says what it needs, also for a version from before the field.
    const needs = shipped.findLast((c) => c?.needs)?.needs ?? own;
    const cells = releases.map((r, i): ReleaseCell => {
      if (shipped[i]) return "ships";
      if (!needs) return "unknown";
      const known = needs.filter((n) => r.has[n.name] !== undefined);
      if (known.some((n) => !meets(r.has[n.name] as string, n, compare))) return "no";
      return known.length === needs.length ? "runs" : "unknown";
    });
    const first = cells.findIndex((c) => c !== "no");
    const lowest =
      first < 0 ? null : cells[first] === "unknown" ? undefined : releases[first]?.version;
    return { version, lowest, cells };
  });
  return { known: true, product: product.product, releases, rows };
}
