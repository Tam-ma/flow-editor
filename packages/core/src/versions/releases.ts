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

/** Whether a release has what is needed; undefined when that cannot be told. */
function meets(
  has: string | undefined,
  { name, least }: Need,
  compare: ProductReleases["compare"],
): boolean | undefined {
  if (has === undefined || least === null) return undefined;
  if (name === "engine") {
    const [a, b] = [Number(has), Number(least)];
    return Number.isNaN(a) || Number.isNaN(b) ? undefined : a >= b;
  }
  try {
    return compare(has, least) >= 0;
  } catch {
    return undefined;
  }
}

/**
 * Worked out from what each version needs and what each release has, as the products decide it. The
 * flows that a manifest lists say nothing here: they live in a repository of their own, so a
 * release that lists none runs as much as before. A version runs only where each thing it needs is
 * known and there: one that declares too little, or what cannot be read, is never said to run.
 * `known: false` when the product gives no data.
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
      const met = needs.map((n) => {
        const there = Object.hasOwn(has, n.name) ? has[n.name] : undefined;
        const ok = meets(there, n, compare);
        return ok && n.doubt !== undefined ? undefined : ok;
      });
      return met.includes(false) ? "no" : met.includes(undefined) ? "unknown" : "runs";
    });
    const first = cells.findIndex((c) => c !== "no");
    const lowest =
      first < 0 ? null : cells[first] === "unknown" ? undefined : releases[first]?.version;
    return { version, lowest, cells };
  });
  return { known: true, product: product.product, releases, rows };
}
