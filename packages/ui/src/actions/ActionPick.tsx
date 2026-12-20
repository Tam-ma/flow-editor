import type { ActionCatalog, SourceId } from "@flow-editor/core";
import { useMemo, useRef, useState } from "react";
import { composing } from "../focus.ts";
import { ActionList, type ListPlace, START } from "./ActionList.tsx";
import { type ActionEntry, entriesOf, keyOf } from "./entries.ts";

export const isStep = (e: ActionEntry) => e.use === "step";
/** Where something is to be picked, what cannot be is out of the way at first. */
export const PICKING: ListPlace = { ...START, shown: "usable" };

/** The action of a step: a button with its name, that opens the list to pick another. */
export function ActionPick(props: {
  id: string;
  source: SourceId;
  catalog: ActionCatalog;
  value: string | undefined;
  onPick: (id: string) => void;
}) {
  const { source, catalog, value } = props;
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const entries = useMemo(() => entriesOf(catalog, source), [catalog, source]);
  const [place, setPlace] = useState(PICKING);
  const now = entries.find((e) => isStep(e) && e.id === value);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    <div className="action-pick">
      <button
        type="button"
        id={props.id}
        ref={button}
        className="pick-button"
        aria-haspopup="tree"
        aria-expanded={open}
        value={value ?? ""}
        onClick={() => {
          setPlace({ ...PICKING, at: now?.key ?? null });
          setOpen(!open);
        }}
        data-testid="pick-action"
      >
        <span className="pick-text">
          <span className="pick-title">{now?.title ?? (value || "Choose one")}</span>
          {now && now.title !== now.id ? <span className="pick-id mono">{now.id}</span> : null}
        </span>
        <span className="pick-fold" aria-hidden>
          {open ? "▴" : "▾"}
        </span>
      </button>
      {open ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: Escape, from whatever in it has the focus
        <div
          className="pick-panel"
          data-testid="pick-panel"
          onKeyDown={(e) => {
            if (e.key !== "Escape" || e.defaultPrevented || composing(e)) return;
            e.preventDefault();
            close();
          }}
        >
          <ActionList
            small
            entries={entries}
            place={place}
            onPlace={setPlace}
            usable={isStep}
            usableWord="Usable"
            {...(value === undefined ? {} : { current: keyOf(value) })}
            onPick={(e) => {
              close();
              if (e.id !== value) props.onPick(e.id);
            }}
            onEscape={close}
          />
        </div>
      ) : null}
    </div>
  );
}
