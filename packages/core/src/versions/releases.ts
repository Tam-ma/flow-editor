/** Which release of a product can run which version of a flow. */
import type { Need, ProductRelease, ProductReleases } from "./model.ts";

/** `runs`: it has what the version needs. */
export type ReleaseCell = "runs" | "no" | "unknown";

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

/**
 * Worked out from what each version needs and what each release has, as the products decide it. The
 * flows that a manifest lists say nothing here: they live in a repository of their own, so a
 * release that lists none runs as much as before. `known: false` when the product gives no data.
 */
export function releaseMatrix(
  versions: readonly { version: string; needs?: readonly Need[] }[],
  product: ProductReleases | null,
): ReleaseMatrix {
  if (!product?.releases.length) return { known: false };
  const { releases, compare } = product;
  const rows = versions.map(({ version, needs }): MatrixRow => {
    const cells = releases.map(({ has }): ReleaseCell => {
      if (!needs?.length) return "unknown";
      const known = needs.filter((n) => has[n.name] !== undefined);
      if (known.some((n) => !meets(has[n.name] as string, n, compare))) return "no";
      return known.length === needs.length ? "runs" : "unknown";
    });
    const first = cells.findIndex((c) => c !== "no");
    const lowest =
      first < 0 ? null : cells[first] === "unknown" ? undefined : releases[first]?.version;
    return { version, lowest, cells };
  });
  return { known: true, product: product.product, releases, rows };
}
