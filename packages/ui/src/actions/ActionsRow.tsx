import type { ActionCatalog, SourceId } from "@flow-editor/core";
import { useMemo } from "react";
import { ACTION_WORDS, entriesOf } from "./entries.ts";

/** The way to a source's actions, in the sidebar above its flows. */
export function ActionsRow(props: {
  source: SourceId;
  /** Null when the number is not known. */
  catalog: ActionCatalog | null;
  open: boolean;
  onOpen: () => void;
}) {
  const { catalog } = props;
  const count = useMemo(() => (catalog ? entriesOf(catalog).length : ""), [catalog]);
  return (
    <div className="side-section actions-section">
      <button
        type="button"
        className={props.open ? "source-button active" : "source-button"}
        aria-current={props.open ? "true" : undefined}
        onClick={props.onOpen}
        data-testid="actions"
      >
        <span className="source-name">{ACTION_WORDS[props.source].title}</span>
        <span className="source-meta">{count}</span>
      </button>
    </div>
  );
}
