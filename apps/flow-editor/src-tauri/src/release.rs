//! The editor's own updates, after Tamma Desktop's (`updates.rs` there), and the note on the
//! system's warning the first time an install opens.
//!
//! The updater reads `latest.json` of the newest GitHub release (`plugins.updater` in
//! tauri.conf.json) and installs only what is signed with the editor's own key, whose public half
//! is in that config, and only from this repository's releases. The page asks for each step:
//! look, download, restart. Only an installed release updates itself: never a build of
//! `tauri dev`, nor one outside an installed app.
//!
//! A restart is one move with the page ([`Pending::reserve`]): the host holds its work (no run
//! or publish starts, and it is refused while one is under way), the page freezes and reads
//! its own once more, and the restart goes on only with the token of the hold and the page's word
//! that nothing is unsaved. The hold lasts until the install fails or the editor ends.

use crate::flows::{ErrorKind, HostError};
use serde::Serialize;
use std::collections::HashSet;
use std::hash::{BuildHasher, Hasher};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime, State, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Where the editor's releases are downloaded from, and nowhere else.
pub const RELEASES: &str = "https://github.com/Tam-ma/flow-editor/releases/download/";

/// The release found by the last look; the one downloaded and checked, which stays ready until a
/// newer one is; and the token of the hold for a restart.
#[derive(Default)]
pub struct Pending {
    found: Mutex<Option<Update>>,
    ready: Mutex<Option<(Update, Vec<u8>)>>,
    hold: Mutex<Hold>,
    /// Only the last look for a release says what is found, and only the last download becomes
    /// ready: an answer may come late, also to a page that is gone.
    looks: Last,
    downloads: Last,
}

/// Counts what may overtake each other, so that only the last one that began counts.
#[derive(Default)]
struct Last(AtomicU64);

impl Last {
    /// One begins, and those before it are given up; its number.
    fn begin(&self) -> u64 {
        self.0.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Refused when it is not the last one any more. Asked while what it writes to is locked.
    fn check(&self, number: u64) -> Result<(), HostError> {
        if self.0.load(Ordering::SeqCst) == number {
            Ok(())
        } else {
            Err(busy("this was asked for again since"))
        }
    }
}

#[derive(Default)]
struct Hold {
    /// The token of the restart that holds the work.
    now: Option<String>,
    /// Those that were let go of. None of them holds any more, also when it is asked for only
    /// afterwards: a call may arrive late.
    over: HashSet<String>,
}

/// Work of the host that a restart would lose, and that it holds off.
pub trait Holds {
    /// From now on none starts. Refused, saying why, while some is under way.
    fn hold(&self) -> Result<(), &'static str>;
    /// It may start again.
    fn let_go(&self);
}

impl Holds for crate::runner::Runner {
    fn hold(&self) -> Result<(), &'static str> {
        crate::runner::Runner::hold(self)
    }
    fn let_go(&self) {
        crate::runner::Runner::let_go(self)
    }
}

impl Holds for crate::publish::Publisher {
    fn hold(&self) -> Result<(), &'static str> {
        crate::publish::Publisher::hold(self)
    }
    fn let_go(&self) {
        crate::publish::Publisher::let_go(self)
    }
}

fn busy(why: impl Into<String>) -> HostError {
    HostError::new(ErrorKind::Busy, why)
}

impl Pending {
    /// Holds all of `work` for a restart into what is ready, by the token the page gives: it can
    /// let go of the hold also when this answer never reaches it. Refused while a restart is
    /// under way, nothing is ready, or some work is.
    pub fn reserve(&self, token: &str, ready: bool, work: &[&dyn Holds]) -> Result<(), HostError> {
        let mut hold = self.hold.lock().unwrap();
        if hold.over.contains(token) {
            return Err(HostError::new(
                ErrorKind::Invalid,
                "this restart was stopped",
            ));
        }
        if hold.now.is_some() {
            return Err(busy("a restart is under way"));
        }
        if !ready {
            return Err(HostError::new(
                ErrorKind::Missing,
                "the update is not downloaded",
            ));
        }
        for (i, w) in work.iter().enumerate() {
            if let Err(why) = w.hold() {
                work[..i].iter().for_each(|w| w.let_go());
                return Err(busy(why));
            }
        }
        hold.now = Some(token.into());
        Ok(())
    }

    /// The restart goes on: only with the token of the hold, and the page's word that nothing
    /// is unsaved. The work stays held; the token is spent.
    pub fn take(
        &self,
        token: &str,
        nothing_unsaved: bool,
        work: &[&dyn Holds],
    ) -> Result<(), HostError> {
        let mut hold = self.hold.lock().unwrap();
        if hold.now.as_deref() != Some(token) {
            return Err(HostError::new(
                ErrorKind::Invalid,
                "no restart was asked for",
            ));
        }
        hold.now = None;
        if !nothing_unsaved {
            work.iter().for_each(|w| w.let_go());
            return Err(busy("there are unsaved changes"));
        }
        Ok(())
    }

    /// The restart, from its hold to the install: whatever stops it after the hold was taken
    /// (`on`, the build no longer an installed one; unsaved work; the install) lets go of the hold
    /// and of the work, so runs and publishes start again. Another's token lets go of
    /// nothing. When the install is done, the work stays held until the editor ends.
    pub fn restart(
        &self,
        token: &str,
        nothing_unsaved: bool,
        on: Result<(), HostError>,
        work: &[&dyn Holds],
        install: impl FnOnce() -> Result<(), HostError>,
    ) -> Result<(), HostError> {
        if let Err(e) = on {
            self.unreserve(token, work);
            return Err(e);
        }
        self.take(token, nothing_unsaved, work)?;
        install().inspect_err(|_| work.iter().for_each(|w| w.let_go()))
    }

    /// Lets go of the hold of this token, if it is the one. From now on it can't hold any more.
    pub fn unreserve(&self, token: &str, work: &[&dyn Holds]) {
        let mut hold = self.hold.lock().unwrap();
        hold.over.insert(token.into());
        if hold.now.as_deref() == Some(token) {
            hold.now = None;
            work.iter().for_each(|w| w.let_go());
        }
    }

    /// Lets go of any hold and gives up any look and download: the page that asked is gone.
    pub fn forget(&self, work: &[&dyn Holds]) {
        self.looks.begin();
        self.downloads.begin();
        if self.hold.lock().unwrap().now.take().is_some() {
            work.iter().for_each(|w| w.let_go());
        }
    }

    fn is_ready(&self) -> bool {
        self.ready.lock().unwrap().is_some()
    }
}

/// A token nobody can guess from the ones before.
pub(crate) fn token() -> String {
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u128(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos()),
    );
    let a = h.finish();
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u64(a);
    format!("{a:016x}{:016x}", h.finish())
}

/// A newer version, as its release says.
#[derive(Serialize, Debug, PartialEq)]
pub struct Release {
    version: String,
    notes: Option<String>,
}

impl Release {
    fn of(update: &Update) -> Release {
        Release {
            version: update.version.clone(),
            notes: update.body.clone().filter(|b| !b.trim().is_empty()),
        }
    }
}

fn io(e: impl std::fmt::Display) -> HostError {
    HostError::new(ErrorKind::Io, e.to_string())
}

/// Whether an update's file is one of the editor's releases: an https address on github.com, in
/// this repository's release downloads, with nothing else to it.
pub fn from_releases(url: &Url) -> bool {
    url.as_str().starts_with(RELEASES)
        && url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && !url.path().split('/').any(|p| p == ".." || p == ".")
}

/// Whether `exe` is the program of an installed app: in a `.app` on macOS, in the folder of an
/// install with its uninstaller on Windows. Nothing else is: a build of cargo's is not.
pub fn in_app(exe: &Path, os: &str) -> bool {
    match os {
        "macos" => {
            fn up<'a>(p: Option<&'a Path>, name: &str) -> Option<&'a Path> {
                p.filter(|p| p.file_name().is_some_and(|n| n == name))
                    .and_then(Path::parent)
            }
            let contents = up(exe.parent(), "MacOS");
            let app = up(contents, "Contents");
            app.and_then(Path::extension).is_some_and(|e| e == "app")
        }
        "windows" => exe
            .parent()
            .is_some_and(|dir| dir.join("uninstall.exe").is_file()),
        _ => false,
    }
}

/// Whether this build updates itself: a release build, in an installed app.
pub fn installed() -> bool {
    !cfg!(debug_assertions)
        && std::env::current_exe().is_ok_and(|exe| in_app(&exe, std::env::consts::OS))
}

fn updates_on() -> Result<(), HostError> {
    if installed() {
        Ok(())
    } else {
        Err(HostError::new(
            ErrorKind::Invalid,
            "this build is not an installed release: it does not update itself",
        ))
    }
}

/// This build's version.
#[tauri::command]
pub fn release_version<R: Runtime>(app: AppHandle<R>) -> String {
    app.package_info().version.to_string()
}

/// Whether this build updates itself.
#[tauri::command]
pub fn release_installed() -> bool {
    installed()
}

/// Looks for a newer release. The one found is kept for the download; what is ready stays.
#[tauri::command]
pub async fn release_check<R: Runtime>(
    app: AppHandle<R>,
    pending: State<'_, Pending>,
) -> Result<Option<Release>, HostError> {
    updates_on()?;
    let number = pending.looks.begin();
    let update = app.updater().map_err(io)?.check().await.map_err(io)?;
    if let Some(u) = update.as_ref().filter(|u| !from_releases(&u.download_url)) {
        return Err(HostError::new(
            ErrorKind::Invalid,
            format!(
                "the update is not on the editor's releases page: {}",
                u.download_url
            ),
        ));
    }
    let release = update.as_ref().map(Release::of);
    let mut found = pending.found.lock().unwrap();
    pending.looks.check(number)?;
    *found = update;
    Ok(release)
}

/// Downloads the release found, checks its signature, and says which one it was; tells how far it has come, in percent
/// (none while the size is not known). What was ready before stays ready until this one is. If
/// another download begins, or the page loads again, this one is given up.
#[tauri::command]
pub async fn release_download(
    pending: State<'_, Pending>,
    progress: Channel<Option<u64>>,
) -> Result<Release, HostError> {
    updates_on()?;
    let update = pending
        .found
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| HostError::new(ErrorKind::Missing, "no update was found"))?;
    let number = pending.downloads.begin();
    let bytes = update
        .download(percent(progress), || {})
        .await
        .map_err(io)?;
    let mut ready = pending.ready.lock().unwrap();
    pending.downloads.check(number)?;
    let release = Release::of(&update);
    *ready = Some((update, bytes));
    Ok(release)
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

/// The work a restart holds: runs and publishes. Without a publisher to ask,
/// nobody can say none is under way, and the restart is refused.
fn with_work<R: Runtime, T>(
    app: &AppHandle<R>,
    then: impl FnOnce(&[&dyn Holds]) -> Result<T, HostError>,
) -> Result<T, HostError> {
    let runner = app.state::<crate::runner::Runner>();
    let publisher = app
        .try_state::<crate::publish::Publisher>()
        .ok_or_else(|| busy("the editor cannot tell whether a publish is under way"))?;
    then(&[&*runner, &*publisher])
}

/// Lets go of a hold whose page is gone: it loaded again, or anew.
pub fn forget<R: Runtime>(app: &AppHandle<R>) {
    let _ = with_work(app, |work| {
        app.state::<Pending>().forget(work);
        Ok(())
    });
}

/// Holds the host's work for a restart into what is downloaded, by the page's `token`, and tells
/// what that is: the page may know of another. Refused (`busy`) while a run or a publish is under
/// way.
#[tauri::command]
pub fn release_reserve<R: Runtime>(
    app: AppHandle<R>,
    pending: State<'_, Pending>,
    token: String,
) -> Result<Option<Release>, HostError> {
    updates_on()?;
    with_work(&app, |work| {
        pending.reserve(&token, pending.is_ready(), work)
    })?;
    let ready = pending.ready.lock().unwrap();
    Ok(ready.as_ref().map(|(update, _)| Release::of(update)))
}

/// Lets go of the hold: the page found work a restart would lose.
#[tauri::command]
pub fn release_unreserve<R: Runtime>(
    app: AppHandle<R>,
    pending: State<'_, Pending>,
    token: String,
) -> Result<(), HostError> {
    with_work(&app, |work| {
        pending.unreserve(&token, work);
        Ok(())
    })
}

/// Whether what is `ready` is the version that the person was told: a download in the background
/// may have put a newer one in its place since.
fn is_told(ready: &str, told: &str) -> Result<(), HostError> {
    if ready == told {
        Ok(())
    } else {
        Err(busy("a newer version is ready"))
    }
}

/// Installs what was downloaded and starts the new version: only with the token of the hold, the
/// version that the person was told and the page's word, read with the page frozen, that nothing
/// is unsaved. On Windows the installer
/// takes over and ends the editor; on macOS the app is replaced in place and started again. When
/// the install fails, runs and publishes may start again.
#[tauri::command]
pub async fn release_restart<R: Runtime>(
    app: AppHandle<R>,
    pending: State<'_, Pending>,
    token: String,
    version: String,
    nothing_unsaved: bool,
) -> Result<(), HostError> {
    with_work(&app, |work| {
        pending.restart(&token, nothing_unsaved, updates_on(), work, || {
            pending
                .ready
                .lock()
                .unwrap()
                .as_ref()
                .ok_or_else(|| HostError::new(ErrorKind::Missing, "the update is not downloaded"))
                .and_then(|(update, bytes)| {
                    is_told(&update.version, &version)?;
                    update.install(bytes).map_err(io)
                })
        })
    })?;
    app.restart()
}

/// The mark that the note on the system's warning was read.
const SEEN: &str = "first-run-seen";

/// Whether the note is to be shown: in an installed build, until it is read.
pub fn first_run(config: &Path, installed: bool) -> bool {
    installed && !config.join(SEEN).exists()
}

/// Marks the note as read: only in an installed build, whose note it is. Another build (one of
/// `tauri dev`) leaves the mark of the installed one alone.
pub fn saw_first_run(config: &Path, installed: bool) -> std::io::Result<()> {
    if !installed {
        return Ok(());
    }
    std::fs::create_dir_all(config)?;
    std::fs::write(config.join(SEEN), "")
}

/// Whether this is the first time this install opens.
#[tauri::command]
pub fn release_first_run<R: Runtime>(app: AppHandle<R>) -> Result<bool, HostError> {
    let config = app.path().app_config_dir().map_err(io)?;
    Ok(first_run(&config, installed()))
}

/// The note on the system's warning was read: it is not shown again by itself.
#[tauri::command]
pub fn release_saw_first_run<R: Runtime>(app: AppHandle<R>) -> Result<(), HostError> {
    let config = app.path().app_config_dir().map_err(io)?;
    saw_first_run(&config, installed()).map_err(io)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Work that is under way or not, and is held or not, as a test says.
    #[derive(Default)]
    struct Work {
        under_way: std::cell::Cell<Option<&'static str>>,
        held: std::cell::Cell<bool>,
    }

    impl Holds for Work {
        fn hold(&self) -> Result<(), &'static str> {
            match self.under_way.get() {
                Some(why) => Err(why),
                None => {
                    self.held.set(true);
                    Ok(())
                }
            }
        }
        fn let_go(&self) {
            self.held.set(false);
        }
    }

    #[test]
    fn a_restart_holds_all_the_work_or_none_and_says_what_is_under_way() {
        let (runs, publishes) = (Work::default(), Work::default());
        let pending = Pending::default();
        let refused = pending
            .reserve("another", false, &[&runs, &publishes])
            .unwrap_err();
        assert_eq!(refused.message, "the update is not downloaded");
        publishes.under_way.set(Some("a publish is under way"));
        let refused = pending
            .reserve("another", true, &[&runs, &publishes])
            .unwrap_err();
        assert_eq!(
            (refused.kind, &*refused.message),
            (ErrorKind::Busy, "a publish is under way")
        );
        // What was held before the refusal is let go.
        assert!(!runs.held.get());
        publishes.under_way.set(None);
        let token = "hold 1";
        pending.reserve(token, true, &[&runs, &publishes]).unwrap();
        assert!(runs.held.get() && publishes.held.get());
        let twice = pending
            .reserve("another", true, &[&runs, &publishes])
            .unwrap_err();
        assert_eq!(twice.message, "a restart is under way");
        pending.unreserve("not the token", &[&runs, &publishes]);
        assert!(runs.held.get());
        pending.unreserve(token, &[&runs, &publishes]);
        assert!(!runs.held.get() && !publishes.held.get());
    }

    #[test]
    fn the_restart_goes_on_only_with_the_token_of_the_hold_and_nothing_unsaved() {
        let runs = Work::default();
        let pending = Pending::default();
        let refused = pending.take("made up", true, &[&runs]).unwrap_err();
        assert_eq!(
            (refused.kind, &*refused.message),
            (ErrorKind::Invalid, "no restart was asked for")
        );
        let token = "hold 2";
        pending.reserve(token, true, &[&runs]).unwrap();
        assert!(pending.take("made up", true, &[&runs]).is_err());
        let unsaved = pending.take(token, false, &[&runs]).unwrap_err();
        assert_eq!(unsaved.kind, ErrorKind::Busy);
        assert!(!runs.held.get());
        // Spent: it goes on once.
        assert!(pending.take(token, true, &[&runs]).is_err());
        let token = "hold 3";
        pending.reserve(token, true, &[&runs]).unwrap();
        pending.take(token, true, &[&runs]).unwrap();
        // Still held: until the install fails, or the editor ends.
        assert!(runs.held.get());
        assert!(pending.take(token, true, &[&runs]).is_err());
    }

    #[test]
    fn a_restart_that_cannot_go_on_lets_go_of_its_hold_whatever_stops_it() {
        let runs = Work::default();
        let pending = Pending::default();
        let fails = |why: &str| HostError::new(ErrorKind::Invalid, why);
        // The install can no longer be told (its uninstaller cannot be read): before the token is
        // even looked at, the hold goes.
        let token = "hold 4";
        pending.reserve(token, true, &[&runs]).unwrap();
        let err = pending
            .restart(
                token,
                true,
                Err(fails("not installed")),
                &[&runs],
                || Ok(()),
            )
            .unwrap_err();
        assert_eq!(err.message, "not installed");
        assert!(!runs.held.get());
        // The install fails.
        let token = "hold 5";
        pending.reserve(token, true, &[&runs]).unwrap();
        let err = pending
            .restart(token, true, Ok(()), &[&runs], || Err(fails("bad bytes")))
            .unwrap_err();
        assert_eq!(err.message, "bad bytes");
        assert!(!runs.held.get());
        // Unsaved work.
        let token = "hold 6";
        pending.reserve(token, true, &[&runs]).unwrap();
        assert!(pending
            .restart(token, false, Ok(()), &[&runs], || Ok(()))
            .is_err());
        assert!(!runs.held.get());
        // Each time the next restart can be asked for.
        let token = "hold 7";
        pending.reserve(token, true, &[&runs]).unwrap();
        // Another's token lets go of nothing, and the hold stays the one it was.
        let installs = std::cell::Cell::new(0);
        let wrong = pending.restart(
            "made up",
            true,
            Err(fails("not installed")),
            &[&runs],
            || {
                installs.set(installs.get() + 1);
                Ok(())
            },
        );
        assert!(wrong.is_err());
        assert!(runs.held.get());
        pending
            .restart(token, true, Ok(()), &[&runs], || {
                installs.set(installs.get() + 1);
                Ok(())
            })
            .unwrap();
        assert_eq!(installs.get(), 1);
        // Installed: held until the editor ends.
        assert!(runs.held.get());
    }

    #[test]
    fn only_the_last_look_and_the_last_download_count() {
        let pending = Pending::default();
        for last in [&pending.looks, &pending.downloads] {
            let first = last.begin();
            assert!(last.check(first).is_ok());
            let second = last.begin();
            assert!(last.check(first).is_err());
            assert!(last.check(second).is_ok());
            // The page that asked for it is gone.
            pending.forget(&[]);
            assert!(last.check(second).is_err());
        }
    }

    #[test]
    fn only_the_version_that_was_told_is_installed() {
        assert!(is_told("0.3.0", "0.3.0").is_ok());
        let refused = is_told("0.4.0", "0.3.0").unwrap_err();
        assert_eq!(
            (refused.kind, &*refused.message),
            (ErrorKind::Busy, "a newer version is ready")
        );
    }

    #[test]
    fn a_restart_that_was_let_go_of_does_not_hold_afterwards() {
        let runs = Work::default();
        let pending = Pending::default();
        // It arrives only after it was let go of.
        pending.unreserve("late", &[&runs]);
        let refused = pending.reserve("late", true, &[&runs]).unwrap_err();
        assert_eq!(refused.message, "this restart was stopped");
        assert!(!runs.held.get());
        // The next one holds.
        pending.reserve("next", true, &[&runs]).unwrap();
        assert!(runs.held.get());
    }

    #[test]
    fn a_page_that_loads_again_lets_go_of_its_hold() {
        let runs = Work::default();
        let pending = Pending::default();
        pending.reserve("another", true, &[&runs]).unwrap();
        pending.forget(&[&runs]);
        assert!(!runs.held.get());
        pending.reserve("another", true, &[&runs]).unwrap();
    }

    #[test]
    fn the_tokens_cannot_be_told_from_one_another() {
        let all: std::collections::HashSet<String> = (0..100).map(|_| token()).collect();
        assert_eq!(all.len(), 100);
        assert!(all.iter().all(|t| t.len() == 32));
    }

    #[test]
    fn installs_only_what_is_on_the_editors_releases() {
        let url = |s: &str| Url::parse(s).unwrap();
        assert!(from_releases(&url(
            "https://github.com/Tam-ma/flow-editor/releases/download/v0.2.0/TammaFlowEditor-macos-arm64.app.tar.gz"
        )));
        for wrong in [
            "http://github.com/Tam-ma/flow-editor/releases/download/v0.2.0/a.tar.gz",
            "https://github.com:8443/Tam-ma/flow-editor/releases/download/v0.2.0/a.tar.gz",
            "https://someone@github.com/Tam-ma/flow-editor/releases/download/v0.2.0/a.tar.gz",
            "https://github.com.example.invalid/Tam-ma/flow-editor/releases/download/v0.2.0/a",
            "https://github.com/Tam-ma/flow-editor-2/releases/download/v0.2.0/a.tar.gz",
            "https://github.com/someone/flow-editor/releases/download/v0.2.0/a.tar.gz",
            "https://github.com/Tam-ma/flow-editor/releases/download/v0.2.0/a.tar.gz?x=1",
            "https://github.com/Tam-ma/flow-editor/releases/download/v0.2.0/a.tar.gz#x",
            "https://github.com/Tam-ma/tamma-desktop/releases/download/v0.2.0/a.tar.gz",
            "https://example.invalid/Tam-ma/flow-editor/releases/download/v0.2.0/a.tar.gz",
        ] {
            assert!(!from_releases(&url(wrong)), "{wrong}");
        }
    }

    #[test]
    fn only_an_installed_app_updates_itself() {
        let p = |s: &str| std::path::PathBuf::from(s);
        assert!(in_app(
            &p("/Applications/Tamma Flow Editor.app/Contents/MacOS/tamma-flow-editor"),
            "macos"
        ));
        for not in [
            "/Volumes/Big/cargo-build/flow-editor/release/target/debug/tamma-flow-editor",
            "/Applications/Tamma Flow Editor/Contents/MacOS/tamma-flow-editor",
            "/Applications/Tamma Flow Editor.app/MacOS/tamma-flow-editor",
            "tamma-flow-editor",
        ] {
            assert!(!in_app(&p(not), "macos"), "{not}");
        }
        let dir = std::env::temp_dir().join(format!("fe-installed-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("tamma-flow-editor.exe");
        assert!(!in_app(&exe, "windows"));
        std::fs::write(dir.join("uninstall.exe"), "").unwrap();
        assert!(in_app(&exe, "windows"));
        assert!(!in_app(&exe, "linux"));
        std::fs::remove_dir_all(&dir).unwrap();
        // The tests are a debug build, never an installed one.
        assert!(!installed());
    }

    #[test]
    fn the_note_on_the_warning_shows_once_and_only_when_installed() {
        let dir = std::env::temp_dir().join(format!("fe-first-run-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(!first_run(&dir, false));
        assert!(first_run(&dir, true));
        // A build that is not installed leaves the mark of the installed one alone.
        saw_first_run(&dir, false).unwrap();
        assert!(first_run(&dir, true));
        saw_first_run(&dir, true).unwrap();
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
