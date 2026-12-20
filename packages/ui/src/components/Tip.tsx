import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

interface Trigger {
  el: Element;
  text: string;
}

/** What asks for the tip: the pointer and the keyboard focus, each on its own. */
type By = "hover" | "focus";

interface TipApi {
  show: (by: By, el: Element, text: string) => void;
  hide: (by: By) => void;
  /** Follows what the tip is for after it moved or went. */
  refresh: () => void;
}

const TipContext = createContext<TipApi>({ show: () => {}, hide: () => {}, refresh: () => {} });

const TIP_ID = "graph-tip";
/** The space kept to the window's edges, and to what the tip is for. */
const EDGE = 8;
/** Time for the pointer to reach a tip that scrolls. */
const LINGER_MS = 150;

/**
 * Text shown whole beside what the pointer is on, or else what has the keyboard focus. Drawn over
 * the window, not in the graph, so no pane cuts it off, and always inside the window: one that is
 * too long scrolls, with the wheel or the arrow keys. Escape takes it away.
 */
export function TipProvider(props: { children: ReactNode }) {
  const [on, setOn] = useState<Partial<Record<By, Trigger>>>({});
  const [, setMoved] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const by: By = on.hover ? "hover" : "focus";
  const tip = on[by];

  const hide = useCallback((who: By) => {
    clearTimeout(leaving.current);
    const drop = () => setOn((o) => (o[who] ? { ...o, [who]: undefined } : o));
    const scrolls = box.current && box.current.scrollHeight > box.current.clientHeight + 1;
    if (who === "hover" && scrolls) leaving.current = setTimeout(drop, LINGER_MS);
    else drop();
  }, []);
  const api = useMemo<TipApi>(
    () => ({
      show: (who, el, text) => {
        if (who === "hover") clearTimeout(leaving.current);
        setOn((o) => ({ ...o, [who]: { el, text } }));
      },
      hide,
      refresh: () => {
        setOn((o) => {
          const gone = (Object.keys(o) as By[]).filter((k) => o[k] && !o[k].el.isConnected);
          return gone.length ? { ...o, ...Object.fromEntries(gone.map((k) => [k, undefined])) } : o;
        });
        setMoved((n) => n + 1);
      },
    }),
    [hide],
  );
  useEffect(() => () => clearTimeout(leaving.current), []);

  // Only what the tip is for now is described by it.
  useEffect(() => {
    if (!tip) return;
    tip.el.setAttribute("aria-describedby", TIP_ID);
    return () => tip.el.removeAttribute("aria-describedby");
  }, [tip]);

  // Below what it is for, or above when there is more room there, and never past an edge.
  // Placed after every render, as what it is for may have moved.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !tip) return;
    const at = tip.el.getBoundingClientRect();
    el.style.maxHeight = "none";
    const { offsetWidth: w, scrollHeight } = el;
    const h = scrollHeight + el.offsetHeight - el.clientHeight;
    const below = window.innerHeight - at.bottom - 2 * EDGE;
    const above = at.top - 2 * EDGE;
    const under = h <= below || below >= above;
    const height = Math.min(h, Math.max(under ? below : above, 40));
    const top = under ? at.bottom + EDGE : at.top - EDGE - height;
    const clamp = (v: number, most: number) => Math.max(EDGE, Math.min(v, most - EDGE));
    el.style.maxHeight = `${height}px`;
    el.style.top = `${clamp(top, window.innerHeight - height)}px`;
    el.style.left = `${clamp(at.left + at.width / 2 - w / 2, window.innerWidth - w)}px`;
    el.style.pointerEvents = h > height + 1 ? "auto" : "none";
  });

  const open = tip !== undefined;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOn({});
        return;
      }
      const el = box.current;
      // The arrows are the tip's only while the focus is on what it is for.
      if (by !== "focus" || !el || el.scrollHeight <= el.clientHeight + 1) return;
      const step = { ArrowDown: 40, ArrowUp: -40, PageDown: 200, PageUp: -200 }[e.key];
      if (step === undefined) return;
      e.preventDefault();
      el.scrollTop += step;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, by]);

  return (
    <TipContext.Provider value={api}>
      {props.children}
      {tip
        ? createPortal(
            <div
              ref={box}
              id={TIP_ID}
              role="tooltip"
              className="tip"
              onMouseEnter={() => clearTimeout(leaving.current)}
              onMouseLeave={() => hide("hover")}
            >
              {tip.text}
            </div>,
            document.body,
          )
        : null}
    </TipContext.Provider>
  );
}

export const useTip = () => useContext(TipContext);

/** The props that show `text` on hover and on keyboard focus. */
export function useTipProps() {
  const { show, hide } = useTip();
  return (text: string) => ({
    onMouseEnter: (e: { currentTarget: Element }) => show("hover", e.currentTarget, text),
    onMouseLeave: () => hide("hover"),
    // Only the keyboard's focus: a click leaves the focus behind, and the tip would stay with it.
    onFocus: (e: { currentTarget: Element }) => {
      if (e.currentTarget.matches(":focus-visible")) show("focus", e.currentTarget, text);
    },
    onBlur: () => hide("focus"),
  });
}
