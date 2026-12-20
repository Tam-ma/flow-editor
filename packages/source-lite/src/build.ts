/** The gateway a tamma-brain checkout builds, read from its Cargo manifests. */
import type { LiteBuild } from "./releases.ts";
import { parseLiteVersion } from "./semver.ts";

/** The crate whose version is the gateway's (`GATEWAY_VERSION` is its `CARGO_PKG_VERSION`). */
export const GATEWAY_CRATE = "crates/tamma-brain-core/Cargo.toml";
export const WORKSPACE_MANIFEST = "Cargo.toml";

/** A crate's `version` in one table of a Cargo manifest: the text, or that it is the workspace's. */
function cargoVersion(toml: string, table: string): string | { workspace: true } | undefined {
  let at = "";
  for (const line of toml.split(/\r?\n/)) {
    const head = /^\s*\[([^[\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (head) at = (head[1] as string).trim();
    if (at !== table) continue;
    const own = /^\s*version\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(line);
    if (own) return own[1] ?? own[2];
    if (
      /^\s*version\s*(?:\.\s*workspace\s*=\s*true|=\s*\{\s*workspace\s*=\s*true\s*\})/.test(line)
    ) {
      return { workspace: true };
    }
  }
  return undefined;
}

/**
 * The gateway a checkout builds, from its Cargo manifests (`read` gives a file's text, or
 * undefined), with the engine of its catalog: what tamma-brain-flows built from it knows as its
 * own. Undefined when the version cannot be read.
 */
export function readBuild(
  read: (path: string) => string | undefined,
  engine: number,
): LiteBuild | undefined {
  let version = cargoVersion(read(GATEWAY_CRATE) ?? "", "package");
  if (typeof version === "object") {
    version = cargoVersion(read(WORKSPACE_MANIFEST) ?? "", "workspace.package");
  }
  return typeof version === "string" && parseLiteVersion(version)
    ? { gateway: version, engine }
    : undefined;
}
