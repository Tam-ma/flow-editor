import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isPrecompiled } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { renderCore, renderDesktop } from "../../core/scripts/gen-validators.ts";
import { desktopCatalog, desktopSchemas } from "../src/index.ts";

const file = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../../../${rel}`, import.meta.url)), "utf8");

// The app's CSP forbids compiling code at run time, so every schema the app checks is
// compiled ahead of time by scripts/gen-validators.ts (`pnpm gen:validators`).
describe("precompiled Desktop validators", () => {
  it("has both definition schemas and every action's inputs precompiled", () => {
    expect(isPrecompiled(desktopSchemas.v1)).toBe(true);
    expect(isPrecompiled(desktopSchemas.v2)).toBe(true);
    for (const a of desktopCatalog.actions) expect(isPrecompiled(a.inputs), a.id).toBe(true);
  });

  it("keeps the generated files up to date with the schemas", () => {
    expect(file("packages/source-desktop/src/generated/validators.ts")).toBe(renderDesktop());
    expect(file("packages/core/src/generated/validators.ts")).toBe(renderCore());
  });
});
