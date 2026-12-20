// Light or dark, before anything is drawn: the app's scripts and settings come later. The window
// has the owner's choice (src-tauri/src/window.rs); without one it is as the system.
document.documentElement.dataset.theme =
  { light: "light", dark: "dark" }[window.__MODE__] ??
  (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
