// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SettingsDialog } from "../src/components/SettingsDialog.tsx";
import { SOURCES } from "../src/sources.ts";

afterEach(cleanup);

const brain = SOURCES.find((s) => s.id === "brain")!;

describe("the editor's own copies, in the settings", () => {
  it("say which file the folder does not have, and apart from it, every copy in use", () => {
    render(
      <SettingsDialog
        source={brain}
        settings={{ checkouts: { brain: "/m/brain" } }}
        listing={null}
        ownCopies={[
          {
            file: "flows/schema/brain-flow.schema.json",
            what: "the rules for Brain flows",
            missing: true,
          },
          { file: "flows/catalog/activity-catalog.json", what: "the list of activities" },
        ]}
        noFolder={false}
        engines={[]}
        engine={1}
        onEngine={() => {}}
        mode="system"
        onMode={() => {}}
        onChange={() => {}}
        busy={false}
        onClose={() => {}}
      />,
    );
    const said =
      within(screen.getByTestId("own-folders")).getByTestId("own-copies").textContent ?? "";
    expect(said).toContain("The Brain folder does not have flows/schema/brain-flow.schema.json");
    expect(said).toContain("the rules for Brain flows");
    expect(said).toContain("the list of activities");
    expect(said).not.toMatch(/does not have[^.]*activity-catalog/);
  });

  it("shows nothing anywhere in Settings when own folders is off", () => {
    render(
      <SettingsDialog
        source={brain}
        settings={{ checkouts: {} }}
        listing={null}
        ownCopies={[
          {
            file: "flows/schema/brain-flow.schema.json",
            what: "the rules for Brain flows",
            missing: true,
          },
        ]}
        noFolder={true}
        engines={[]}
        engine={1}
        onEngine={() => {}}
        mode="system"
        onMode={() => {}}
        onChange={() => {}}
        busy={false}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByTestId("own-copies")).toBeNull();
  });

  it("say which file of the folder cannot be used, and apart from it, every copy in use", () => {
    render(
      <SettingsDialog
        source={brain}
        settings={{ checkouts: { brain: "/m/brain" } }}
        listing={null}
        ownCopies={[
          {
            file: "flows/schema/brain-flow.schema.json",
            what: "the rules for Brain flows",
            unusable: true,
          },
          { file: "flows/catalog/activity-catalog.json", what: "the list of activities" },
        ]}
        noFolder={false}
        engines={[]}
        engine={1}
        onEngine={() => {}}
        mode="system"
        onMode={() => {}}
        onChange={() => {}}
        busy={false}
        onClose={() => {}}
      />,
    );
    const said = screen.getByTestId("own-copies").textContent ?? "";
    expect(said).toContain(
      "The Brain folder's flows/schema/brain-flow.schema.json cannot be used, so the open flow is checked by the editor's own copy of:",
    );
    expect(said).toContain("the list of activities");
    expect(said).not.toContain("does not have");
  });
});
