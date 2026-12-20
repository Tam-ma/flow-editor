import type { ActionCatalog, SourceId } from "@flow-editor/core";
import { entriesOf, unreadable } from "./entries.ts";

/** The way to a source's actions, in the sidebar above its flows. */
export function ActionsRow(props: {
  source: SourceId;
  /** Null when the number is not known. */
  catalog: ActionCatalog | null;
  open: boolean;
  onOpen: () => void;
}) {
  const { source, catalog } = props;
  const count = catalog && !unreadable(catalog, source) ? entriesOf(catalog, source).length : "";
  return (
    <div className="side-section actions-section">
      <button
        type="button"
        className={props.open ? "source-button active" : "source-button"}
        aria-current={props.open ? "true" : undefined}
        onClick={props.onOpen}
        data-testid="actions"
      >
        <span className="source-name">Actions</span>
        <span className="source-meta">{count}</span>
      </button>
    </div>
  );
}
