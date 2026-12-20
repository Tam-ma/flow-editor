//! The main window, light or dark from the start.
//!
//! It is made here and not from the config alone, as its theme is in the settings. The theme is
//! the native window's and the page's: what the system draws (its frame, lists, and on macOS the
//! folder and file dialogs) goes by it, and so does `prefers-color-scheme`. The page also gets it
//! before its first script (`public/mode.js`). The window is shown when the page has loaded, so a
//! page that is still white is never seen.

use crate::settings::{self, Mode};
use std::time::Duration;
use tauri::utils::config::Color;
use tauri::{App, AppHandle, Manager, Runtime, Theme, WebviewWindow, WebviewWindowBuilder};

/// The page's colours, where the one behind the page is looked up.
const COLORS: &str = include_str!("../../../../packages/ui/src/colors.css");
/// A page that does not load leaves a window that can be seen, and closed.
const SHOWN_ANYWAY: Duration = Duration::from_secs(5);

fn theme(mode: Mode) -> Option<Theme> {
    match mode {
        Mode::Light => Some(Theme::Light),
        Mode::Dark => Some(Theme::Dark),
        Mode::System => None,
    }
}

/// Tells the page what was chosen, before it has anything to draw. As the system, it looks itself.
fn script(mode: Mode) -> String {
    let name = match mode {
        Mode::Light => "light",
        Mode::Dark => "dark",
        Mode::System => "system",
    };
    format!("window.__MODE__ = \"{name}\";")
}

/// The colour of the empty page.
fn background(theme: Theme) -> Option<Color> {
    let dark = COLORS.find("[data-theme=\"dark\"]")?;
    let colors = match theme {
        Theme::Dark => &COLORS[dark..],
        _ => &COLORS[..dark],
    };
    let hex = colors.split_once("--bg: #")?.1.get(..6)?;
    let part = |i: usize| u8::from_str_radix(hex.get(i..i + 2)?, 16).ok();
    Some(Color(part(0)?, part(2)?, part(4)?, 255))
}

/// Opens the main window as the config has it, in the mode that was chosen.
pub fn open<R: Runtime>(app: &App<R>) -> tauri::Result<()> {
    let mode = crate::config_dir(app.handle())
        .ok()
        .and_then(|dir| settings::load(&dir).ok())
        .map(|s| settings::mode(&s))
        .unwrap_or_default();
    for config in &app.config().app.windows {
        let window = WebviewWindowBuilder::from_config(app, config)?
            .theme(theme(mode))
            .initialization_script(script(mode))
            .visible(false)
            .build()?;
        paint(&window);
        std::thread::spawn(move || {
            std::thread::sleep(SHOWN_ANYWAY);
            show(&window);
        });
    }
    Ok(())
}

/// Shows the window, once: one that was hidden or put away since stays as it is.
pub fn show<R: Runtime>(window: &WebviewWindow<R>) {
    if let Ok(false) = window.is_visible() {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Puts the colour of the page behind the page, which shows at the edge while it is resized.
pub fn paint<R: Runtime>(window: &WebviewWindow<R>) {
    if let Ok(theme) = window.theme() {
        let _ = window.set_background_color(background(theme));
    }
}

/// Gives the mode to the window that is open.
pub fn follow<R: Runtime>(app: &AppHandle<R>, mode: Mode) -> tauri::Result<()> {
    for window in app.webview_windows().values() {
        window.set_theme(theme(mode))?;
        paint(window);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_colour_behind_the_page_is_the_pages_own() {
        let light = background(Theme::Light).unwrap();
        let dark = background(Theme::Dark).unwrap();
        assert!(light.0 > 200 && light.1 > 200 && light.2 > 200, "{light:?}");
        assert!(dark.0 < 50 && dark.1 < 50 && dark.2 < 50, "{dark:?}");
    }

    #[test]
    fn the_page_is_told_what_the_window_is() {
        assert_eq!(script(Mode::Dark), "window.__MODE__ = \"dark\";");
        assert_eq!(theme(Mode::Dark), Some(Theme::Dark));
        assert_eq!(theme(Mode::System), None);
    }

    #[test]
    fn the_window_is_made_here_and_not_before_the_settings_are_read() {
        let context: tauri::Context<tauri::test::MockRuntime> = crate::context();
        let windows = &context.config().app.windows;
        assert_eq!(windows.len(), 1);
        assert!(!windows[0].create);
    }
}
