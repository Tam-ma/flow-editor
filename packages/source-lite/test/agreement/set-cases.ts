// Whole sets of pack files on which the editor's version rules must agree with
// `tamma-brain-flows versions`: `base` is what the base revision holds, `head` the files added or
// changed on top of it. Paths are relative to `crates/tamma-brain-core/packs`.
import type { LitePack } from "../../src/index.ts";
import { changed, packText, text } from "../helpers.ts";

/** The path of a pack file in a flows folder, `<pack id>/<version>.json`. */
export const inFolder = (path: string): string =>
  path.replace(/pack\.json$/, "1.0.0.json").replace(/pack-([^/]*)$/, "$1");

export interface SetCase {
  name: string;
  base: Record<string, string>;
  head: Record<string, string>;
}

const published = {
  "sample-pack/pack.json": packText["1.0.0"],
  "sample-pack/pack-1.1.0.json": packText["1.1.0"],
  "sample-pack/pack-1.1.1.json": packText["1.1.1"],
};
const from = (v: keyof typeof packText, change: (p: LitePack) => void) => text(changed(v, change));
const retitled = (p: LitePack) => {
  p.workflows[0]!.title = "Changed without a new version";
};
const next = (version: string, note: string) =>
  from("1.1.1", (p) => {
    p.version = version;
    p.workflows[0]!.version = version;
    p.workflows[0]!.title = `Title of ${version}`;
    p.workflows[0]!.changelog = note;
  });

export const setCases: SetCase[] = [
  { name: "nothing new", base: published, head: {} },
  {
    name: "a published pack changed in place",
    base: published,
    head: { "sample-pack/pack-1.1.1.json": from("1.1.1", retitled) },
  },
  {
    name: "a published pack laid out another way",
    base: published,
    head: {
      "sample-pack/pack-1.1.1.json": JSON.stringify(JSON.parse(packText["1.1.1"])),
    },
  },
  {
    name: "a published number written another way",
    base: published,
    head: {
      "sample-pack/pack-1.1.1.json": packText["1.1.1"].replace('"pass_at": 0.7', '"pass_at": 0.70'),
    },
  },
  {
    name: "a published whole number made a decimal",
    base: published,
    head: {
      "sample-pack/pack-1.1.1.json": packText["1.1.1"].replace(
        '"max_retries": 1',
        '"max_retries": 1.0',
      ),
    },
  },
  {
    name: "a published number changed beyond 2^53",
    base: {
      "sample-pack/pack-1.1.1.json": packText["1.1.1"].replace(
        '"max_retries": 1',
        '"max_retries": 9007199254740992',
      ),
    },
    head: {
      "sample-pack/pack-1.1.1.json": packText["1.1.1"].replace(
        '"max_retries": 1',
        '"max_retries": 9007199254740993',
      ),
    },
  },
  {
    name: "two files with one version",
    base: published,
    head: { "sample-pack/pack-copy.json": packText["1.1.1"] },
  },
  {
    name: "two packs, one workflow version, two contents",
    base: published,
    head: {
      "other/pack-1.0.0.json": from("1.1.1", (p) => {
        p.pack_id = "other";
        p.version = "1.0.0";
        retitled(p);
        for (const w of p.workflows) w.changelog = "New";
      }),
    },
  },
  {
    name: "two packs, one workflow version, one content",
    base: published,
    head: {
      "other/pack-1.0.0.json": from("1.1.1", (p) => {
        p.pack_id = "other";
        p.version = "1.0.0";
        for (const w of p.workflows) w.changelog = "New";
      }),
    },
  },
  {
    name: "a new pack without ranges or changelogs",
    base: published,
    head: {
      "other/pack-1.0.0.json": from("1.0.0", (p) => {
        p.pack_id = "other";
      }),
    },
  },
  {
    name: "a new pack, each playbook with what it requires",
    base: published,
    head: {
      "other/pack-2.0.0.json": from("1.1.1", (p) => {
        p.pack_id = "other";
        p.version = "2.0.0";
        for (const w of p.workflows) {
          w.version = "2.0.0";
          w.changelog = "New";
          w.requires = { engine: ">=3", gateway: ">=0.2.0" };
        }
        p.workflows[1]!.requires!.gateway = ">=0.1.0";
      }),
    },
  },
  {
    name: "a published pack changed in place to add requires",
    base: published,
    head: {
      "sample-pack/pack-1.1.1.json": from("1.1.1", (p) => {
        p.workflows[0]!.requires = { engine: ">=3", gateway: ">=0.2.0" };
      }),
    },
  },
  {
    name: "a new version below the published one",
    base: published,
    head: {
      "sample-pack/pack-1.0.5.json": from("1.0.0", (p) => {
        p.version = "1.0.5";
      }),
    },
  },
  {
    name: "two new versions in one change",
    base: published,
    head: {
      "sample-pack/pack-1.1.2.json": next("1.1.2", "Second"),
      "sample-pack/pack-1.1.3.json": next("1.1.3", "Third"),
    },
  },
  {
    name: "the second of two new versions reuses the first's changelog",
    base: published,
    head: {
      "sample-pack/pack-1.1.2.json": next("1.1.2", "Same"),
      "sample-pack/pack-1.1.3.json": next("1.1.3", "Same"),
    },
  },
];
