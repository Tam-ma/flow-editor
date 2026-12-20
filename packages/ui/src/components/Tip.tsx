import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { createPortal } from "react-dom";

interface TipState {
  text: string;
  x: number;
  y: number;
}

interface TipApi {
  show: (el: Element, text: string) => void;
  hide: () => void;
}

const TipContext = createContext<TipApi>({ show: () => {}, hide: () => {} });

/** The id of the one tip, for `aria-describedby`. */
const TIP_ID = "graph-tip";

/**
 * Text shown whole beside what the pointer is on or the keyboard focus is in. Drawn over the
 * window, not in the graph, so no pane cuts it off. Escape takes it away.
 */
export function TipProvider(props: { children: ReactNode }) {
  const [tip, setTip] = useState<TipState | null>(null);
  const show = useCallback((el: Element, text: string) => {
    const r = el.getBoundingClientRect();
    const x = Math.min(Math.max(r.left + r.width / 2, 150), window.innerWidth - 150);
    setTip({ text, x, y: r.bottom + 8 });
  }, []);
  const hide = useCallback(() => setTip(null), []);
  const [api] = useState<TipApi>({ show, hide });
  const open = tip !== null;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && hide();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, hide]);
  return (
    <TipContext.Provider value={api}>
      {props.children}
      {tip
        ? createPortal(
            <div id={TIP_ID} role="tooltip" className="tip" style={{ left: tip.x, top: tip.y }}>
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
    "aria-describedby": TIP_ID,
    onMouseEnter: (e: { currentTarget: Element }) => show(e.currentTarget, text),
    onMouseLeave: hide,
    onFocus: (e: { currentTarget: Element }) => show(e.currentTarget, text),
    onBlur: hide,
  });
}
