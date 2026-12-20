// What may be in a folder of packs, `<folder>/<pack id>/<version>.json`, and what
// `tamma-brain-flows validate --packs` says about it. Everything here is made from the sample packs.
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { changed, packText, text } from "../helpers.ts";

export interface FolderCase {
  name: string;
  /** Besides `sample-pack/1.0.0.json`, which every case has. */
  files: Record<string, string>;
  folders?: string[];
  /** Links, each to something else of the folder. */
  links?: Record<string, string>;
  /** A file that Finder or Explorer made: the editor says nothing of it. */
  fileManager?: true;
}

const renamed = text(
  changed("1.0.0", (p) => {
    p.pack_id = "other-pack";
  }),
);

export const folderCases: FolderCase[] = [
  { name: "packs where they belong", files: { "sample-pack/1.1.0.json": packText["1.1.0"] } },
  { name: "another version's file name", files: { "sample-pack/1.2.0.json": packText["1.1.0"] } },
  { name: "another pack's folder", files: { "wrong/1.1.0.json": packText["1.1.0"] } },
  { name: "both", files: { "sample-pack/9.9.9.json": renamed } },
  { name: "a file name that is no version", files: { "sample-pack/next.json": packText["1.1.0"] } },
  {
    name: "tamma-brain's own file name",
    files: { "sample-pack/pack-1.1.0.json": packText["1.1.0"] },
  },
  { name: "a pack that is not JSON", files: { "sample-pack/1.1.0.json": "{" } },
  { name: "a file that is no pack", files: { "sample-pack/notes.txt": "x" } },
  {
    name: "a hidden file in a pack's folder",
    files: { "sample-pack/.DS_Store": "x" },
    fileManager: true,
  },
  { name: "a temporary file", files: { "sample-pack/.1.1.0.json.123.tmp": packText["1.1.0"] } },
  { name: "an ending in capitals", files: { "sample-pack/1.1.0.JSON": packText["1.1.0"] } },
  { name: "a folder in a pack's folder", files: {}, folders: ["sample-pack/more"] },
  { name: "a pack beside the folders", files: { "1.1.0.json": packText["1.1.0"] } },
  { name: "a pack beside them, in capitals", files: { "1.1.0.JSON": packText["1.1.0"] } },
  {
    name: "other things beside the folders",
    files: { "README.md": "x", ".DS_Store": "x", ".cache/any.txt": "x" },
    folders: ["empty"],
  },
  {
    name: "a link to a pack",
    files: {},
    links: { "sample-pack/1.1.0.json": "sample-pack/1.0.0.json" },
  },
  { name: "a link to a folder", files: {}, links: { linked: "sample-pack" } },
  { name: "a link beside the folders", files: { "README.md": "x" }, links: { notes: "README.md" } },
];

/** Makes the case in `dir`. */
export function makeFolder(dir: string, c: FolderCase): void {
  const at = (path: string) => join(dir, ...path.split("/"));
  for (const f of c.folders ?? []) mkdirSync(at(f), { recursive: true });
  for (const [path, body] of Object.entries({
    "sample-pack/1.0.0.json": packText["1.0.0"],
    ...c.files,
  })) {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), body);
  }
  for (const [path, to] of Object.entries(c.links ?? {})) symlinkSync(at(to), at(path));
}
