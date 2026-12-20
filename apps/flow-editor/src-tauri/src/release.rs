//! The editor's own updates, after Tamma Desktop's (`updates.rs` there), and the note on the
//! system's warning the first time an install opens.
//!
//! The updater reads `latest.json` of the newest GitHub release (`plugins.updater` in
//! tauri.conf.json) and installs only what is signed with the editor's own key, whose public half
//! is in that config. The page asks for each step: look, download, restart. A restart is refused
//! while the host has work it would lose: a run that is going, or a publish.

use crate::flows::{ErrorKind, HostError};
use serde::Serialize;
use std::path::Path;
use tauri::async_runtime::Mutex;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_updater::{Update, UpdaterExt};

/// The release found by the last look, and its bytes once they are downloaded and checked.
#[derive(Default)]
pub struct Pending(Mutex<Option<(Update, Option<Vec<u8>>)>>);

/// A newer version, as its release says.
#[derive(Serialize, Debug, PartialEq)]
pub struct Release {
    version: String,
    notes: Option<String>,
}

fn io(e: impl std::fmt::Display) -> HostError {
    HostError::new(ErrorKind::Io, e.to_string())
}

/// This build's version.
#[tauri::command]
pub fn release_version<R: Runtime>(app: AppHandle<R>) -> String {
    app.package_info().version.to_string()
}

/// Looks for a newer release. The one found is kept for the download.
#[tauri::command]
pub async fn release_check<R: Runtime>(
    app: AppHandle<R>,
    pending: State<'_, Pending>,
) -> Result<Option<Release>, HostError> {
    let update = app.updater().map_err(io)?.check().await.map_err(io)?;
    let mut kept = pending.0.lock().await;
    Ok(keep(&mut kept, update))
}

fn keep(kept: &mut Option<(Update, Option<Vec<u8>>)>, update: Option<Update>) -> Option<Release> {
    let release = update.as_ref().map(|u| Release {
        version: u.version.clone(),
        notes: u.body.clone().filter(|b| !b.trim().is_empty()),
    });
    *kept = update.map(|u| (u, None));
    release
}

/// Downloads the release found, and checks its signature; tells how far it has come, in percent
/// (none while the size is not known).
#[tauri::command]
pub async fn release_download(
    pending: State<'_, Pending>,
    progress: Channel<Option<u64>>,
) -> Result<(), HostError> {
    let mut kept = pending.0.lock().await;
    let (update, bytes) = kept
        .as_mut()
        .ok_or_else(|| HostError::new(ErrorKind::Missing, "no update was found"))?;
    *bytes = None;
    let downloaded = update
        .download(percent(progress), || {})
        .await
        .map_err(io)?;
    *bytes = Some(downloaded);
    Ok(())
}

/// Sends the percent only when it changes.
fn percent(progress: Channel<Option<u64>>) -> impl FnMut(usize, Option<u64>) {
    let mut received = 0u64;
    let mut previous = Some(u64::MAX);
    move |chunk, total| {
        received += chunk as u64;
        let now = total
            .filter(|n| *n > 0)
            .map(|n| (100 * received / n).min(100));
        if now != previous {
            let _ = progress.send(now);
            previous = now;
        }
    }
}

/// Why the editor may not restart now, in a sentence the page shows; none when it may.
pub fn busy(run_going: bool, publishing: bool) -> Option<&'static str> {
    if publishing {
        Some("a publish is under way")
    } else if run_going {
        Some("a run is going")
    } else {
        None
    }
}

/// Installs what was downloaded and starts the new version. Refused (`busy`) while a run is
/// going or a publish is under way. On Windows the installer takes over and ends the editor; on
/// macOS the app is replaced in place and started again.
#[tauri::command]
pub async fn release_restart<R: Runtime>(
    app: AppHandle<R>,
    pending: State<'_, Pending>,
) -> Result<(), HostError> {
    let runner = app.state::<crate::runner::Runner>();
    let publishing = app
        .try_state::<crate::publish::Publisher>()
        .is_some_and(|p| p.is_busy());
    if let Some(why) = busy(runner.is_going(), publishing) {
        return Err(HostError::new(ErrorKind::Busy, why));
    }
    let kept = pending.0.lock().await;
    let (update, bytes) = kept
        .as_ref()
        .ok_or_else(|| HostError::new(ErrorKind::Missing, "no update was found"))?;
    let bytes = bytes
        .as_ref()
        .ok_or_else(|| HostError::new(ErrorKind::Missing, "the update is not downloaded"))?;
    runner.stop();
    update.install(bytes).map_err(io)?;
    app.restart()
}

/// The mark that the note on the system's warning was read.
const SEEN: &str = "first-run-seen";

/// Whether the note is to be shown: in an installed build, until it is read.
pub fn first_run(config: &Path, installed: bool) -> bool {
    installed && !config.join(SEEN).exists()
}

pub fn saw_first_run(config: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(config)?;
    std::fs::write(config.join(SEEN), "")
}

/// Whether this is the first time this install opens.
#[tauri::command]
pub fn release_first_run<R: Runtime>(app: AppHandle<R>) -> Result<bool, HostError> {
    let config = app.path().app_config_dir().map_err(io)?;
    Ok(first_run(&config, !cfg!(debug_assertions)))
}

/// The note on the system's warning was read: it is not shown again by itself.
#[tauri::command]
pub fn release_saw_first_run<R: Runtime>(app: AppHandle<R>) -> Result<(), HostError> {
    let config = app.path().app_config_dir().map_err(io)?;
    saw_first_run(&config).map_err(io)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_publish_or_a_run_holds_the_restart() {
        assert_eq!(busy(false, false), None);
        assert_eq!(busy(true, false), Some("a run is going"));
        assert_eq!(busy(false, true), Some("a publish is under way"));
        assert_eq!(busy(true, true), Some("a publish is under way"));
    }

    #[test]
    fn the_note_on_the_warning_shows_once_and_only_when_installed() {
        let dir = std::env::temp_dir().join(format!("fe-first-run-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(!first_run(&dir, false));
        assert!(first_run(&dir, true));
        saw_first_run(&dir).unwrap();
        assert!(!first_run(&dir, true));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_download_tells_only_changes() {
        let (tx, rx) = std::sync::mpsc::channel();
        let channel = Channel::new(move |response| {
            tx.send(response.deserialize::<Option<u64>>()?).unwrap();
            Ok(())
        });
        let mut report = percent(channel);
        report(0, None);
        report(0, None);
        report(50, Some(200));
        report(1, Some(200));
        report(149, Some(200));
        report(10, Some(200));
        assert_eq!(
            rx.try_iter().collect::<Vec<_>>(),
            vec![None, Some(25), Some(100)]
        );
    }

    #[test]
    fn the_config_says_where_and_with_which_key() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater = &conf["plugins"]["updater"];
        assert_eq!(
            updater["endpoints"],
            serde_json::json!([
                "https://github.com/Tam-ma/flow-editor/releases/latest/download/latest.json"
            ])
        );
        let key = updater["pubkey"].as_str().unwrap();
        let text =
            String::from_utf8(base64_decode(key).expect("the public key is base64")).unwrap();
        assert!(text.starts_with("untrusted comment: minisign public key"));
        // Tamma Desktop's key is never this one.
        assert!(
            !key.starts_with("dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEMwNzIwREY5")
        );
    }

    /// Plain base64, enough for the test.
    fn base64_decode(s: &str) -> Option<Vec<u8>> {
        const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = vec![];
        let (mut acc, mut bits) = (0u32, 0);
        for c in s.bytes().filter(|c| *c != b'=') {
            acc = (acc << 6) | A.iter().position(|a| *a == c)? as u32;
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                out.push((acc >> bits) as u8);
                acc &= (1 << bits) - 1;
            }
        }
        Some(out)
    }
}
