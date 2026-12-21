// The flows checkout's flows.json. The app's host reads it too (src-tauri/src/layout.rs): both
// must take and refuse the same, which fixtures/flows-layouts.json pins.
import { jsonOf } from "./validate.ts";

/** The `layout_version` this editor reads. */
const VERSION = 1;

/** The folders of `flows.json` this editor knows. */
const FOLDERS = ["shared", "local", "brain", "lite"] as const;

export type FlowsFolder = (typeof FOLDERS)[number];

const obj = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

/** A folder name every system takes, that is no option and is not hidden. */
const isFolderName = (s: string) =>
  /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(s) &&
  !s.endsWith(".") &&
  !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s.split(".")[0] as string);

/** The folder of each source, from the checkout's root with `/`, as a `flows.json` names them. */
export function flowsLayout(text: string): Map<FlowsFolder, string> {
  const refuse = (why: string) => new Error(`its flows.json ${why}`);
  let json: Record<string, unknown> | undefined;
  try {
    json = obj(jsonOf(text));
  } catch (e) {
    throw refuse(`is ${(e as Error).message}`);
  }
  const version = json?.layout_version;
  if (version !== VERSION) {
    const says = version === undefined ? "none" : JSON.stringify(version).slice(0, 20);
    throw refuse(
      `cannot be read: its layout_version is ${says}, and the editor knows ${VERSION}. If it is newer, update the editor`,
    );
  }
  const sources = obj(json?.sources);
  if (!sources) throw refuse("names no sources");
  const out = new Map<FlowsFolder, string>();
  for (const name of FOLDERS) {
    if (!Object.hasOwn(sources, name)) continue;
    const path = obj(sources[name])?.path;
    if (typeof path !== "string") throw refuse(`names no folder for ${name}`);
    if (!path.split("/").every(isFolderName)) {
      throw refuse(`puts ${name} in a folder that is not one inside the flows folder`);
    }
    out.set(name, path);
  }
  // One folder under another would list a flow twice, and give it two owners.
  const at = (path: string) => `${path.toLowerCase()}/`;
  for (const [a, pa] of out) {
    for (const [b, pb] of out) {
      if (a !== b && at(pa).startsWith(at(pb))) {
        throw refuse(`puts ${a} and ${b} in the same folder`);
      }
    }
  }
  return out;
}
