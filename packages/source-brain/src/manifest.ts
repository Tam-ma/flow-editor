import { checkSchema, listed, readJson } from "@flow-editor/core";
import { parseBrainVersion } from "./semver.ts";
import { FLOW_ID, INT32_MAX } from "./types.ts";

/** One flow version a cell has. */
export interface ManifestFlow {
  flow_id: string;
  /** `major.minor.patch`. */
  version: string;
  requires_engine: number;
  pools: string[];
  /** SHA-256 of the file's text with LF line endings, in lower-case hex. */
  sha256: string;
  /** The sub-flows it starts, each with its range, and the versions here that start it. */
  calls?: Record<string, string>;
  called_by?: string[];
}

/**
 * What a cell has, as it answers about itself (`GET /internal/brain/v1/manifest`): its version, its
 * engine, the protocol versions it speaks, and every flow version. Tamma's runner lists a flows folder
 * in the same form (`manifest --flows`). Fields a later release adds are kept.
 */
export interface ReleaseManifest {
  manifest_version: 1;
  cell_version: string;
  engine_version: number;
  protocol_versions: string[];
  flows: ManifestFlow[];
  [key: string]: unknown;
}

const ENGINE = { type: "integer", minimum: 1, maximum: INT32_MAX };
const NAME = { type: "string", minLength: 1 };
const NAMES = { type: "array", items: NAME };

const MANIFEST_SCHEMA = {
  type: "object",
  required: ["manifest_version", "cell_version", "engine_version", "protocol_versions", "flows"],
  properties: {
    manifest_version: { const: 1 },
    cell_version: NAME,
    engine_version: ENGINE,
    protocol_versions: NAMES,
    flows: {
      type: "array",
      items: {
        type: "object",
        required: ["flow_id", "version", "requires_engine", "pools", "sha256"],
        properties: {
          flow_id: { type: "string", pattern: FLOW_ID.source },
          version: NAME,
          requires_engine: ENGINE,
          pools: NAMES,
          sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
          calls: { type: "object", additionalProperties: NAME },
          called_by: NAMES,
        },
      },
    },
  },
};

/** A release manifest, or why it cannot be used. */
export function readReleaseManifest(
  text: string,
): { manifest: ReleaseManifest } | { error: string } {
  const read = readJson(text);
  if ("error" in read) return read;
  const wrong = checkSchema(MANIFEST_SCHEMA, read.value).map(
    (i) => `${i.pointer ? `${i.pointer}: ` : ""}${i.message}`,
  );
  if (wrong.length) return { error: listed(wrong) };
  const manifest = read.value as ReleaseManifest;
  const seen = new Set<string>();
  for (const f of manifest.flows) {
    const key = `${f.flow_id}@${f.version}`;
    if (!parseBrainVersion(f.version))
      wrong.push(`${f.flow_id}: ${f.version} is not major.minor.patch`);
    if (seen.has(key)) wrong.push(`${key} is listed twice`);
    seen.add(key);
    if (f.requires_engine > manifest.engine_version) {
      wrong.push(
        `${key} needs engine ${f.requires_engine}, and the release has ${manifest.engine_version}`,
      );
    }
  }
  return wrong.length ? { error: listed(wrong) } : { manifest };
}
