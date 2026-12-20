import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { LitePack } from "../src/index.ts";

export const fixturePath = (name: string) =>
  fileURLToPath(new URL(`../fixtures/packs/reference/${name}`, import.meta.url));

/** The reference packs, as tamma-brain ships them (copies pinned in fixtures/). */
export const packText = {
  "1.0.0": readFileSync(fixturePath("pack.json"), "utf8"),
  "1.1.0": readFileSync(fixturePath("pack-1.1.0.json"), "utf8"),
  "1.1.1": readFileSync(fixturePath("pack-1.1.1.json"), "utf8"),
} as const;

export const pack = (v: keyof typeof packText): LitePack => JSON.parse(packText[v]) as LitePack;

/** A copy of a reference pack, changed. */
export function changed(v: keyof typeof packText, change: (p: LitePack) => void): LitePack {
  const p = pack(v);
  change(p);
  return p;
}

export const text = (p: LitePack) => `${JSON.stringify(p, null, 2)}\n`;

export const workflow = (p: LitePack, id: string) => {
  const w = p.workflows.find((x) => x.workflow_id === id);
  if (!w) throw new Error(`no workflow ${id}`);
  return w;
};

export const stage = (p: LitePack, wf: string, id: string) => {
  const s = workflow(p, wf).stages.find((x) => x.stage_id === id);
  if (!s) throw new Error(`no stage ${wf}/${id}`);
  return s;
};
