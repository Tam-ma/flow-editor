import { useLayoutEffect } from "react";
import type { Mode } from "./host.ts";

const DARK = "(prefers-color-scheme: dark)";

/**
 * Keeps the page in the mode chosen (`data-theme`, which colors.css goes by), and follows the
 * system when that is the choice. Until the settings are read the page stays as it was opened.
 */
export function useMode(mode: Mode | undefined): void {
  useLayoutEffect(() => {
    const page = document.documentElement;
    if (!mode) return;
    // For `public/mode.js`, when this window reads the page again: what the window says then is
    // what was chosen when it was made.
    sessionStorage.setItem("mode", mode);
    if (mode !== "system") {
      page.dataset.theme = mode;
      return;
    }
    const system = window.matchMedia(DARK);
    const follow = () => {
      page.dataset.theme = system.matches ? "dark" : "light";
    };
    follow();
    system.addEventListener("change", follow);
    return () => system.removeEventListener("change", follow);
  }, [mode]);
}
