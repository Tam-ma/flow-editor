import type { ActionCatalog, NodeKind, SourceId } from "@flow-editor/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { KIND_INFO } from "../components/kinds.tsx";
import { composing, trapTab } from "../focus.ts";
import { ActionList } from "./ActionList.tsx";
import { isStep, PICKING } from "./ActionPick.tsx";
import { type ActionEntry, entriesOf } from "./entries.ts";

/** Adds a step after the selected one: one that runs an action, or one of another kind. */
export function AddStep(props: {
  kinds: readonly NodeKind[];
  source: SourceId;
  catalog: ActionCatalog;
  onAdd: (kind: NodeKind) => void;
  onAction: (entry: ActionEntry) => void;
  disabled?: boolean;
  /** It opened or closed: what is behind it is out of reach while it is open. */
  onOpen?: (open: boolean) => void;
}) {
  const { kinds, source, catalog } = props;
  const [open, setOpen] = useState(false);
  const { onOpen } = props;
  // Also when it goes while open, with the view it is in.
  useEffect(() => {
    if (!open) return;
    onOpen?.(true);
    return () => onOpen?.(false);
  }, [open, onOpen]);
  const [place, setPlace] = useState(PICKING);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const entries = useMemo(
    () => entriesOf(catalog, source).filter((e) => e.use === "none" || kinds.includes(e.kind)),
    [catalog, source, kinds],
  );
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const others = kinds.filter((k) => k !== "action");
  const q = place.query.trim().toLowerCase();
  const strip = others.filter((k) => `${k} ${KIND_INFO[k].blurb}`.toLowerCase().includes(q));
  return (
    <div className="add-menu" ref={ref}>
      <button
        type="button"
        ref={button}
        className="accent"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={props.disabled}
        onClick={() => {
          setPlace(PICKING);
          setOpen(!open);
        }}
        aria-label="Add step"
        data-testid="add-step"
      >
        + <span className="add-word">Add </span>
        <span className="step-word">step</span>
      </button>
      {open ? (
        <div
          className="menu add-panel"
          role="dialog"
          aria-label="Add a step"
          onKeyDown={(e) => {
            trapTab(e);
            if (e.key !== "Escape" || e.defaultPrevented || composing(e)) return;
            e.preventDefault();
            close();
          }}
        >
          <div className="menu-head">Add after the selected step</div>
          <ActionList
            small
            entries={entries}
            place={place}
            onPlace={setPlace}
            usable={isStep}
            usableWord="Usable"
            onPick={(e) => {
              close();
              props.onAction(e);
            }}
            onEscape={close}
          >
            {strip.length ? (
              <fieldset className="add-kinds" aria-label="Other kinds of step">
                {strip.map((k) => (
                  <button
                    key={k}
                    type="button"
                    data-testid={`add-${k}`}
                    onClick={() => {
                      close();
                      props.onAdd(k);
                    }}
                  >
                    <span className={`menu-glyph k-${k}`} aria-hidden>
                      {KIND_INFO[k].glyph}
                    </span>
                    <span className="menu-text">
                      <span className="menu-kind">{k}</span>
                      <span className="menu-blurb">{KIND_INFO[k].blurb}</span>
                    </span>
                  </button>
                ))}
              </fieldset>
            ) : null}
          </ActionList>
        </div>
      ) : null}
    </div>
  );
}
