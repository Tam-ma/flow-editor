//! What is said before the window is closed: what must still be fixed is kept only for as long as
//! the editor is open (see `publish::review`).
//!
//! It holds nothing: a window that ends in another way ends.

use crate::publish::{review::Open, Publisher};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager, RunEvent, Runtime, WebviewWindow, WindowEvent};

/// The most that is shown of them, and of each: the system's dialog doesn't scroll. The page's own
/// question before a restart has the same limits (`packages/ui/src/publish/points.ts`).
const SHOWN: usize = 8;
const LONGEST: usize = 160;
/// Where all of them are, each of them whole.
const REST: &str = "The whole list is in the publish window.";

/// Whether the person is being asked.
#[derive(Default)]
pub struct Leaving {
    asked: AtomicBool,
    #[cfg(test)]
    pub(crate) stand_in: std::sync::Mutex<StandIn>,
}

/// In place of the system's dialog.
#[cfg(test)]
#[derive(Default)]
pub(crate) struct StandIn {
    pub asked: Vec<String>,
    /// What the person answers.
    pub answers: std::collections::VecDeque<bool>,
    /// What a review finds while the person is asked, one at each question.
    pub late: std::collections::VecDeque<[String; 3]>,
}

/// The one sentence, and what it is about.
fn words(open: &[Open]) -> String {
    let mut text = String::from(
        "These points must still be fixed, and they will not be remembered once the editor is \
         closed:\n",
    );
    let mut whole = true;
    for point in open.iter().take(SHOWN) {
        let place = point.place.iter().map(|p| format!(" {p}"));
        let mut line = format!(
            "{}{}: {}",
            point.file,
            place.collect::<String>(),
            point.message
        );
        if line.chars().count() > LONGEST {
            line = line.chars().take(LONGEST - 1).collect();
            line.push('…');
            whole = false;
        }
        text.push_str(&format!("\n• {line}"));
    }
    if open.len() > SHOWN {
        let more = open.len() - SHOWN;
        text.push_str(&format!("\nand {more} more, not shown here. {REST}"));
    } else if !whole {
        text.push_str(&format!("\n{REST}"));
    }
    text
}

/// Keeps a window that is about to be closed while something must still be fixed, and asks.
pub fn watch<R: Runtime>(app: &AppHandle<R>, event: &RunEvent) {
    let RunEvent::WindowEvent { label, event, .. } = event else {
        return;
    };
    let WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    let Some(window) = app.get_webview_window(label) else {
        return;
    };
    let Err(open) = app.state::<Publisher>().close(&[]) else {
        return;
    };
    api.prevent_close();
    if app.state::<Leaving>().asked.swap(true, Ordering::SeqCst) {
        // The question is there already.
        return;
    }
    tell(window, open);
}

/// Says what is forgotten, and closes the window when the person wants that all the same. A review
/// may have found something meanwhile: what was not said before is said first.
fn tell<R: Runtime>(window: WebviewWindow<R>, open: Vec<Open>) {
    let of = window.clone();
    ask(&window, words(&open), move |close| {
        let publisher = of.state::<Publisher>();
        if close {
            if let Err(now) = publisher.close(&open) {
                return tell(of.clone(), now);
            }
        }
        of.state::<Leaving>().asked.store(false, Ordering::SeqCst);
        if close && of.destroy().is_err() {
            publisher.stay();
        }
    });
}

#[cfg(test)]
fn ask<R: Runtime>(
    window: &WebviewWindow<R>,
    text: String,
    then: impl FnOnce(bool) + Send + 'static,
) {
    let leaving = window.state::<Leaving>();
    let mut stand_in = leaving.stand_in.lock().unwrap();
    stand_in.asked.push(text);
    if let Some([file, place, message]) = stand_in.late.pop_front() {
        window.state::<Publisher>().found(&file, &place, &message);
    }
    // Without an answer the question stays.
    if let Some(answer) = stand_in.answers.pop_front() {
        drop(stand_in);
        then(answer);
    }
}

#[cfg(not(test))]
fn ask<R: Runtime>(
    window: &WebviewWindow<R>,
    text: String,
    then: impl FnOnce(bool) + Send + 'static,
) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    window
        .dialog()
        .message(text)
        .title("Close the editor?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Close anyway".into(),
            "Go back".into(),
        ))
        .parent(window)
        .show(then);
}

/// The menu of the app on macOS, whose own "Quit" ends the app without a word to its window: this
/// one closes the window, and the app ends with it.
#[cfg(target_os = "macos")]
pub fn menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{Menu, MenuItem};
    let menu = Menu::default(app)?;
    let items = menu.items()?;
    if let Some(first) = items.first().and_then(|i| i.as_submenu()) {
        if let Some(last) = first.items()?.len().checked_sub(1) {
            first.remove_at(last)?;
        }
        let name = format!("Quit {}", app.package_info().name);
        first.append(&MenuItem::with_id(app, QUIT, name, true, Some("Cmd+Q"))?)?;
    }
    Ok(menu)
}

#[cfg(target_os = "macos")]
const QUIT: &str = "quit";

/// Quits when that was chosen in the menu: as when the window is closed by its own button.
#[cfg(target_os = "macos")]
pub fn chosen<R: Runtime>(app: &AppHandle<R>, event: tauri::menu::MenuEvent) {
    if event.id() != QUIT {
        return;
    }
    let windows = app.webview_windows();
    if windows.is_empty() {
        app.exit(0);
    }
    for window in windows.values() {
        let _ = window.close();
    }
}
