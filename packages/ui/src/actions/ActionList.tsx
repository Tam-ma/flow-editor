import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { composing } from "../focus.ts";
import { type ActionEntry, grouped, searched } from "./entries.ts";

/** With more than this, the groups start folded. */
const FOLD_ABOVE = 40;

export type Shown = "all" | "usable";

/** What was looked for and picked, kept by whoever shows the list. */
export interface ListPlace {
  query: string;
  shown: Shown;
  /** The groups that are the other way round than they start: open ones folded, or folded open. */
  turned: readonly string[];
  /** The key of the action that is marked. */
  at: string | null;
}

export const START: ListPlace = { query: "", shown: "all", turned: [], at: null };

/** The entries a list shows: those found, and only the usable ones when that was chosen. */
export function listedOf(
  entries: readonly ActionEntry[],
  place: ListPlace,
  usable: (entry: ActionEntry) => boolean,
): { found: ActionEntry[]; listed: ActionEntry[] } {
  const found = searched(entries, place.query);
  const some = entries.some(usable) && !entries.every(usable);
  return { found, listed: some && place.shown === "usable" ? found.filter(usable) : found };
}

/** A row the arrow keys stop at: the heading of a group, or an action. */
type Row = { id: string; group: string; open: boolean } | { id: string; entry: ActionEntry };

/** What is said beside an action's name, as far as its source says it. */
function marksOf(e: ActionEntry): string[] {
  return [e.level?.name, e.effect, e.waits ? "Waits here" : undefined].filter(
    (x): x is string => x !== undefined,
  );
}

/**
 * The searchable list of a source's actions. The focus stays in the search box: the arrow keys go
 * through the groups and actions, Enter picks an action or folds a group.
 */
export function ActionList(props: {
  entries: readonly ActionEntry[];
  place: ListPlace;
  onPlace: (place: ListPlace) => void;
  /** An action was clicked, or Enter pressed on it. */
  onPick: (entry: ActionEntry, by: "click" | "key") => void;
  /** Says what the arrow keys are on, for a page beside the list that follows them. */
  follow?: boolean;
  /** Which can be picked, and how that is called. */
  usable: (entry: ActionEntry) => boolean;
  usableWord: string;
  /** The key of the one in use now. */
  current?: string;
  /** In a narrow place. */
  small?: boolean;
  /** Between the search box and the list. */
  children?: ReactNode;
  onEscape?: () => void;
}) {
  const { entries, place, usable } = props;
  const base = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  /** The heading the arrow keys are on; on the marked action when there is none. */
  const [heading, setHeading] = useState<string | null>(null);
  const usableCount = useMemo(() => entries.filter(usable).length, [entries, usable]);
  const some = usableCount > 0 && usableCount < entries.length;
  const { query, shown } = place;
  const { found, listed } = useMemo(
    () => listedOf(entries, { ...START, query, shown }, usable),
    [entries, query, shown, usable],
  );
  const searching = place.query.trim() !== "";
  const startOpen = searching || entries.length <= FOLD_ABOVE || listed.length <= FOLD_ABOVE;
  const groups = useMemo(() => grouped(listed), [listed]);
  const isOpen = (id: string) => startOpen !== place.turned.includes(id);
  const rows: Row[] = groups.flatMap((g) => [
    ...(g.title ? [{ id: `g:${g.id}`, group: g.id, open: isOpen(g.id) }] : []),
    ...(!g.title || isOpen(g.id) ? g.entries.map((entry) => ({ id: entry.key, entry })) : []),
  ]);
  const at = rows.find((r) => r.id === (heading ?? place.at))?.id ?? null;
  const domId = (id: string) => `${base}-${id}`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: only when another row is marked
  useEffect(() => {
    const row = at === null ? null : document.getElementById(domId(at));
    row?.scrollIntoView?.({ block: "nearest" });
  }, [at]);

  // The list was asked for, and opens ready to type; not when it only came after what is typed in
  // the sidebar meanwhile.
  useEffect(() => {
    if (!document.activeElement?.closest(".sidebar input")) box.current?.focus();
  }, []);

  const turn = (group: string) => {
    const { turned } = place;
    props.onPlace({
      ...place,
      turned: turned.includes(group) ? turned.filter((x) => x !== group) : [...turned, group],
    });
  };
  const mark = (row: Row | undefined) => {
    if (!row) return;
    if ("entry" in row) {
      setHeading(null);
      props.onPlace({ ...place, at: row.id });
    } else setHeading(row.id);
  };
  const look = (next: Partial<ListPlace>) => {
    setHeading(null);
    // What is open or folded is of the list as it was.
    props.onPlace({ ...place, turned: [], ...(props.follow ? {} : { at: null }), ...next });
    if (scroller.current) scroller.current.scrollTop = 0;
  };
  const step = (by: number) => {
    const now = rows.findIndex((r) => r.id === at);
    const to = now < 0 ? (by > 0 ? 0 : rows.length - 1) : now + by;
    mark(rows[Math.max(0, Math.min(to, rows.length - 1))]);
  };
  const enter = () => {
    const row = rows.find((r) => r.id === at) ?? rows.find((r) => "entry" in r);
    if (!row) return;
    if ("entry" in row) {
      mark(row);
      if (props.follow || usable(row.entry)) props.onPick(row.entry, "key");
    } else turn(row.group);
  };
  const click = (e: ActionEntry) => {
    mark({ id: e.key, entry: e });
    if (props.follow || usable(e)) props.onPick(e, "click");
  };
  // The same function each time, or every row would be drawn again for one that changes.
  const clicked = useRef(click);
  useEffect(() => {
    clicked.current = click;
  });
  const onRow = useCallback((e: ActionEntry) => clicked.current(e), []);
  const hidden = found.length - listed.length;
  return (
    <div className={props.small ? "action-list small-list" : "action-list"}>
      <div className="al-tools">
        <input
          ref={box}
          type="search"
          role="combobox"
          aria-label="Search actions"
          aria-expanded={listed.length > 0}
          aria-haspopup="tree"
          aria-controls={listed.length ? `${base}-tree` : undefined}
          aria-activedescendant={at === null ? undefined : domId(at)}
          placeholder="Search actions"
          value={place.query}
          onChange={(e) => look({ query: e.target.value })}
          data-testid="action-search"
          onKeyDown={(e) => {
            if (composing(e)) return;
            if (e.key === "ArrowDown") step(1);
            else if (e.key === "ArrowUp") step(-1);
            else if (e.key === "PageDown") step(8);
            else if (e.key === "PageUp") step(-8);
            else if (e.key === "Enter") enter();
            else if (e.key === "Escape" && place.query) look({ query: "" });
            else if (e.key === "Escape" && props.onEscape) props.onEscape();
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        />
        {some ? (
          <fieldset className="al-shown" aria-label="Which to show">
            {(["all", "usable"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={place.shown === v}
                className={place.shown === v ? "active" : ""}
                onClick={() => {
                  look({ shown: v });
                  box.current?.focus();
                }}
                data-testid={`show-${v}`}
              >
                {v === "all" ? "All" : props.usableWord}{" "}
                <span className="al-count">{v === "all" ? entries.length : usableCount}</span>
              </button>
            ))}
          </fieldset>
        ) : null}
      </div>
      {props.children}
      <div className="al-scroll" ref={scroller}>
        {listed.length ? (
          <div role="tree" id={`${base}-tree`} aria-label="Actions" tabIndex={-1}>
            {groups.map((g) => (
              // biome-ignore lint/a11y/useSemanticElements: a group of a tree
              <div key={g.id} role="group" aria-label={g.title || "Actions"}>
                {g.title ? (
                  // biome-ignore lint/a11y/useKeyWithClickEvents: the search box has the keys
                  // biome-ignore lint/a11y/useFocusableInteractive: it keeps the focus too
                  <div
                    role="treeitem"
                    id={domId(`g:${g.id}`)}
                    aria-level={1}
                    aria-expanded={isOpen(g.id)}
                    aria-selected={false}
                    className={at === `g:${g.id}` ? "al-group at" : "al-group"}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => turn(g.id)}
                    data-testid={`action-group-${g.id}`}
                  >
                    <span className="al-fold" aria-hidden>
                      {isOpen(g.id) ? "▾" : "▸"}
                    </span>
                    <span className="al-group-title">{g.title}</span>
                    <span className="al-count">
                      {g.usable && g.usable < g.entries.length
                        ? `${g.usable} of ${g.entries.length} usable`
                        : g.entries.length}
                    </span>
                  </div>
                ) : null}
                {!g.title || isOpen(g.id)
                  ? g.entries.map((e) => (
                      <ActionRow
                        key={e.key}
                        id={domId(e.key)}
                        entry={e}
                        at={at === e.key}
                        current={props.current === e.key}
                        off={!usable(e)}
                        small={props.small ?? false}
                        onClick={onRow}
                      />
                    ))
                  : null}
              </div>
            ))}
          </div>
        ) : (
          <div className="al-none" role="status" data-testid="no-match">
            <strong>No action has “{place.query.trim()}” in it.</strong>
            {hidden ? (
              <button type="button" onClick={() => look({ shown: "all" })}>
                Show {hidden} that cannot be used here
              </button>
            ) : (
              <span className="muted">Try another word, or part of one.</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const ActionRow = memo(function ActionRow(props: {
  id: string;
  entry: ActionEntry;
  at: boolean;
  current: boolean;
  off: boolean;
  small: boolean;
  onClick: (entry: ActionEntry) => void;
}) {
  const { entry: e } = props;
  const none = e.use === "none";
  const marks = marksOf(e);
  const classes = ["al-row", props.at ? "at" : "", props.off ? "off" : ""].filter(Boolean);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the search box has the keys
    // biome-ignore lint/a11y/useFocusableInteractive: it keeps the focus too
    <div
      role="treeitem"
      id={props.id}
      aria-level={2}
      aria-selected={props.at}
      aria-current={props.current || undefined}
      aria-disabled={(props.small && props.off) || undefined}
      className={classes.join(" ")}
      onMouseDown={(ev) => ev.preventDefault()}
      onClick={() => props.onClick(e)}
      data-testid={`action-${e.key}`}
    >
      <span className="al-text">
        <span className="al-title">
          {e.title}
          {props.current ? <span className="al-now">in use</span> : null}
          {none ? <span className="al-none-yet">Not in flows yet</span> : null}
        </span>
        {e.description ? <span className="al-about">{e.description}</span> : null}
        {props.small && props.off && e.why ? <span className="al-why">{e.why}</span> : null}
      </span>
      {marks.length ? (
        <span className="al-marks">
          {marks.map((m) => (
            <span key={m}>{m}</span>
          ))}
        </span>
      ) : null}
    </div>
  );
});
