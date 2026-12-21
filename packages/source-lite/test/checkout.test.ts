import { readFileSync } from "node:fs";
import type { ContractFile } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  LITE_CATALOG_PATH,
  LITE_CONTRACT_FILES,
  LITE_SCHEMA_PATH,
  liteAdapter,
  liteCheckoutContract,
  liteInfo,
} from "../src/index.ts";
import { packText } from "./helpers.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const present = (name: string, text: string): ContractFile => ({ state: "present", name, text });
const checkout = (over: Record<string, ContractFile> = {}): ContractFile[] =>
  Object.values({
    schema: present(LITE_SCHEMA_PATH, read("../contract/lite-pack.schema.json")),
    catalog: present(LITE_CATALOG_PATH, read("../contract/lite-catalog.json")),
    crate: present(
      "crates/tamma-brain-core/Cargo.toml",
      '[package]\nname = "x"\nversion.workspace = true\n',
    ),
    root: present("Cargo.toml", '[workspace.package]\nversion = "0.2.0"\n'),
    first: present("deploy/lite/releases/0.1.0.json", read("../fixtures/releases/0.1.0.json")),
    ...over,
  });

describe("Lite's contract, from the files the app's host read", () => {
  it("is the checkout's schema, catalog, releases and build", () => {
    const c = liteCheckoutContract(checkout());
    expect(c.errors).toEqual([]);
    expect(c.ownCopies).toEqual([]);
    const { contract } = liteInfo(c.catalog);
    expect(contract.origin).toBe("exported");
    expect(contract.build).toEqual({ gateway: "0.2.0", engine: c.catalog.engine?.current });
    expect(contract.releases?.map((r) => r.gateway)).toEqual(["0.1.0"]);
  });

  it("takes a release manifest that lists no packs", () => {
    const manifest = { schema: "tamma.lite-release.v1", gateway: "0.2.0", engine: 3, packs: [] };
    const second = present("deploy/lite/releases/0.2.0.json", JSON.stringify(manifest));
    const c = liteCheckoutContract(checkout({ second }));
    expect(c.errors).toEqual([]);
    const { contract } = liteInfo(c.catalog);
    expect(contract.releases?.map((r) => r.gateway)).toEqual(["0.1.0", "0.2.0"]);
  });

  it("uses the bundled pair when one is missing, and says so", () => {
    const none = liteCheckoutContract([]);
    expect(none.catalog.origin).toBe("stub");
    expect(none.ownCopies?.map((o) => o.file)).toEqual([LITE_SCHEMA_PATH, LITE_CATALOG_PATH]);
    const one = liteCheckoutContract(
      checkout({ catalog: { state: "missing", name: LITE_CATALOG_PATH } }),
    );
    expect(one.catalog.origin).toBe("stub");
    // Which file is missing, and apart from that, which copies are in use: both of the pair.
    expect(one.ownCopies).toEqual([
      { file: LITE_SCHEMA_PATH, what: "the rules for packs and their playbooks" },
      {
        file: LITE_CATALOG_PATH,
        what: "the list of the kinds of stages a playbook can use",
        missing: true,
      },
    ]);
    expect(one.errors).toEqual([]);
  });

  it("names a file that cannot be used, on every playbook too", () => {
    for (const bad of [
      present(LITE_CATALOG_PATH, "{"),
      present(LITE_CATALOG_PATH, "{}"),
      present(LITE_CATALOG_PATH, "null"),
      { state: "unreadable", name: LITE_CATALOG_PATH, message: "no" } as ContractFile,
    ]) {
      const c = liteCheckoutContract(checkout({ catalog: bad }));
      expect(c.errors.map((e) => e.file)).toEqual([LITE_CATALOG_PATH]);
      // Both copies stand in: the one it cannot use, and its partner.
      expect(c.ownCopies).toEqual([
        { file: LITE_SCHEMA_PATH, what: "the rules for packs and their playbooks" },
        {
          file: LITE_CATALOG_PATH,
          what: "the list of the kinds of stages a playbook can use",
          unusable: true,
        },
      ]);
      const adapter = liteAdapter(0, c.catalog, c.errors);
      const { doc } = adapter.parse(packText["1.1.1"]);
      const issues = adapter.validateSource(doc!, { catalog: c.catalog });
      expect(issues.filter((i) => i.code === "contract")).toHaveLength(1);
      if (bad.state === "present" && bad.text === "{") {
        expect(issues.find((i) => i.code === "contract")?.message).toBe(
          `Can't read ${LITE_CATALOG_PATH}: line 1, column 2 isn't valid JSON. The editor's own copy is used.`,
        );
      }
    }
  });

  it("names a release and a gateway version that cannot be read", () => {
    const c = liteCheckoutContract(
      checkout({
        first: present("deploy/lite/releases/0.1.0.json", "{}"),
        root: { state: "missing", name: "Cargo.toml" },
      }),
    );
    expect(c.errors.map((e) => e.file)).toEqual([
      "deploy/lite/releases/0.1.0.json",
      "crates/tamma-brain-core/Cargo.toml",
    ]);
    expect(liteInfo(c.catalog).contract.build).toBeUndefined();
    // The editor has no copy of either: none is claimed.
    expect(c.ownCopies).toEqual([]);
    const adapter = liteAdapter(0, c.catalog, c.errors);
    const issues = adapter.validateSource(adapter.parse(packText["1.1.1"]).doc!, {
      catalog: c.catalog,
    });
    const said = issues.filter((i) => i.code === "contract").map((i) => i.message);
    expect(said).toHaveLength(2);
    for (const m of said) expect(m).not.toMatch(/own copy/);
  });

  it("asks for the files with fixed names only", () => {
    expect(LITE_CONTRACT_FILES).toHaveLength(4);
  });
});
