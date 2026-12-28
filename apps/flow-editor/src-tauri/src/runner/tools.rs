//! The wrangler that an older release of Lite's runner gets with npm on its first run on a
//! computer. Its npx gets it without a word, which may take minutes; the editor gets it first, as
//! that npx would, so that the page can say so and show how far it has come.
//!
//! A release that brings its own wrangler (its folder `wrangler/`) needs none of this, and nor
//! does a developer folder's runner, which gets what it runs itself. To remove it once no
//! release in use is older: this file, the `wrangler` part of `lite-runner.json`, the two commands
//! in `lib.rs`, `build.rs` and the capabilities, and the page's tools step (`RunSession.tools`).

use super::lite::{self, Place};
use super::process::{Output, Process, Spec, LIMITS};
use super::{make_private, Found, Origin, Runner};
use crate::flows::{ErrorKind, HostError};
use crate::github::Ask;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha512};
use std::ffi::OsString;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime, State};

/// What the runner's npx gets: the package as the runner names it, about how much is downloaded
/// (its packages and npm's word on them), and how much it is once unpacked, which is how far it
/// has come is measured by.
#[derive(Deserialize)]
pub struct Tools {
    pub package: String,
    pub download: u64,
    pub unpacked: u64,
}

pub fn tools() -> Tools {
    #[derive(Deserialize)]
    struct Pin {
        wrangler: Tools,
    }
    let pin: Pin = serde_json::from_str(include_str!("../../../lite-runner.json"))
        .expect("lite-runner.json names the tools");
    pin.wrangler
}

/// What the page is told while they are not there: about how much is downloaded.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Need {
    pub bytes: u64,
}

/// How getting them goes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Progress {
    /// How much is unpacked, of about how much.
    Getting {
        done: u64,
        total: u64,
    },
    Ready,
    /// What npm said, for the details.
    Failed {
        details: String,
    },
}

/// Where npm keeps them for the runner: what it tells its npx, from the home folder the editor
/// gives it (`npm_config_cache`; the runner gets no setting of npm's of its own from the editor).
pub fn npm_cache(windows: bool, var: impl Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    if windows {
        var("LOCALAPPDATA").map(|d| PathBuf::from(d).join("npm-cache"))
    } else {
        var("HOME").map(|d| PathBuf::from(d).join(".npm"))
    }
}

/// npx's folder for one package in npm's cache: the start of the SHA-512 of its spec.
pub fn npx_folder(cache: &Path, package: &str) -> PathBuf {
    let hash = Sha512::digest(package.as_bytes());
    let hex: String = hash.iter().take(8).map(|b| format!("{b:02x}")).collect();
    cache.join("_npx").join(hex)
}

/// What the editor writes in npx's folder once the wrangler there has run: until then, what npx
/// left there is not taken for ready.
const READY: &str = "tamma-flow-editor-ran";

/// Whether the package is there whole and has run: npx writes its lock file once all is unpacked,
/// and the editor its mark once it ran.
fn are_there(folder: &Path, package: &str) -> bool {
    is_unpacked(folder, package) && folder.join(READY).is_file()
}

/// Whether npx unpacked the package whole.
fn is_unpacked(folder: &Path, package: &str) -> bool {
    let Some((name, version)) = package.rsplit_once('@') else {
        return false;
    };
    let modules = folder.join("node_modules");
    let said = fs::read(modules.join(name).join("package.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok());
    modules.join(".package-lock.json").is_file()
        && said.is_some_and(|v| v["version"].as_str() == Some(version))
}

/// The bytes of the files in a folder, through no link.
fn size(dir: &Path) -> u64 {
    let mut all = 0;
    let mut left = vec![dir.to_owned()];
    while let Some(dir) = left.pop() {
        for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
            match entry.file_type() {
                Ok(t) if t.is_dir() => left.push(entry.path()),
                Ok(t) if t.is_file() => all += entry.metadata().map_or(0, |m| m.len()),
                _ => {}
            }
        }
    }
    all
}

/// The lines of npm's kept for the details: its last.
const SAID: usize = 200;

/// npx getting them, with a home of its own, removed after it. Its own thread follows it to its
/// end, whether anyone asks how it goes or not, and lets go of what it held then.
pub struct Getting {
    process: Arc<Process>,
    folder: PathBuf,
    /// What was in its folder before: how far this attempt has come is measured from there.
    before: u64,
    /// How it ended, once it has.
    end: Arc<(Mutex<Option<Progress>>, Condvar)>,
}

impl Drop for Getting {
    fn drop(&mut self) {
        if !self.process.is_over() {
            self.process.stop();
        }
    }
}

/// Follows npx to its end: what it said, whether what it left runs, and then lets go of its home
/// and the lock. What it left that did not run is removed, to be got whole next time.
fn follow(
    process: Arc<Process>,
    folder: PathBuf,
    home: PathBuf,
    alone: Option<File>,
    end: Arc<(Mutex<Option<Progress>>, Condvar)>,
) {
    let mut said: Vec<String> = vec![];
    let code = loop {
        let over = process.is_over();
        let outs = process.read(Duration::from_millis(250));
        let quiet = outs.is_empty();
        let mut ended = None;
        for out in outs {
            match out {
                Output::Line { text } | Output::Stderr { text } | Output::Note { text } => {
                    said.push(text);
                }
                Output::Exit { code } => ended = Some(code),
                Output::Cut { .. } => {}
            }
        }
        let extra = said.len().saturating_sub(SAID);
        said.drain(..extra);
        if let Some(code) = ended {
            break code;
        }
        if over && quiet {
            break None;
        }
    };
    let package = tools().package;
    let version = package.rsplit_once('@').map_or("", |(_, v)| v);
    let ran = code == Some(0)
        && is_unpacked(&folder, &package)
        && said.iter().any(|line| line.contains(version));
    let result = if ran && fs::write(folder.join(READY), "").is_ok() {
        Progress::Ready
    } else {
        let _ = fs::remove_dir_all(&folder);
        let mut details = said.join("\n");
        if details.is_empty() {
            details = match code {
                Some(code) => format!("npx ended with code {code}, and said nothing."),
                None => "npx was stopped.".into(),
            };
        }
        Progress::Failed { details }
    };
    let _ = fs::remove_dir_all(&home);
    drop(alone);
    let (lock, ended) = &*end;
    *lock.lock().unwrap() = Some(result);
    ended.notify_all();
}

impl Runner {
    /// npm's folder for them, when the runner gets them itself and there is a home folder to have
    /// them in.
    fn tools_folder(&self, found: &Found) -> Option<PathBuf> {
        if !needs_tools(found) {
            return None;
        }
        let set = self.npm_cache.lock().unwrap().clone();
        let cache = set.or_else(|| npm_cache(cfg!(windows), |name| std::env::var_os(name)))?;
        Some(npx_folder(&cache, &tools().package))
    }

    /// About how much is downloaded before the first run, when they are not there.
    pub(super) fn tools_needed(&self, found: &Found) -> Option<Need> {
        let folder = self.tools_folder(found)?;
        let t = tools();
        (!are_there(&folder, &t.package)).then_some(Need { bytes: t.download })
    }

    /// Starts getting them, as the runner's npx would, unless they are there or being got.
    /// Where getting them stands: what a start notes as it begins, before it looks for the runner.
    pub(super) fn tools_epoch(&self) -> u64 {
        let _held = self.tools.lock().unwrap();
        self.tools_stops.load(Ordering::SeqCst)
    }

    /// Starts getting them, unless they are there or being got, or a stop came since `since`
    /// ([`Runner::tools_epoch`] as the start began): a start and a stop are one or the other.
    pub(super) fn get_tools(&self, found: &Found, since: u64) -> Result<(), HostError> {
        let Some(place) = &found.lite else {
            return Err(only_lite());
        };
        let mut getting = self.tools.lock().unwrap();
        if self.tools_stops.load(Ordering::SeqCst) != since {
            return Ok(());
        }
        if getting
            .as_ref()
            .is_some_and(|g| g.end.0.lock().unwrap().is_none())
        {
            return Ok(());
        }
        // A release that brings its own wrangler has nothing to get: no failure, and nothing starts.
        if !needs_tools(found) {
            *getting = None;
            return Ok(());
        }
        let Some(folder) = self.tools_folder(found) else {
            let why = "there is no home folder for npm to keep Lite's runner tools in";
            return Err(HostError::new(ErrorKind::Io, why));
        };
        let package = tools().package;
        if are_there(&folder, &package) {
            *getting = None;
            return Ok(());
        }
        let lock = self.marks.lock().unwrap().clone();
        let alone = lock
            .map(|marks| lite::alone(&marks.with_file_name("lite-runner.lock")))
            .transpose()?;
        let cache = folder.ancestors().nth(2).unwrap_or(&folder).to_owned();
        let home = new_home().map_err(crate::io)?;
        // npm's own settings files, empty: none of the person's, nor any beside the Node.
        for file in [USER_SETTINGS, GLOBAL_SETTINGS] {
            if let Err(e) = fs::write(home.join(file), "") {
                let _ = fs::remove_dir_all(&home);
                return Err(crate::io(e));
            }
        }
        let before = size(&folder);
        let spec = Spec {
            program: place
                .node
                .join(if cfg!(windows) { "npx.cmd" } else { "npx" }),
            args: ["--yes", &package, "--version"].map(Into::into).into(),
            dir: home.clone(),
            env: env(place, &cache, &home),
            input: None,
        };
        let process = Process::start(spec, LIMITS, |_| ()).map_err(|e| {
            let _ = fs::remove_dir_all(&home);
            HostError::new(ErrorKind::Io, format!("npx could not be started: {e}"))
        })?;
        let process = Arc::new(process);
        let end = Arc::new((Mutex::new(None), Condvar::new()));
        let (p, f, e) = (process.clone(), folder.clone(), end.clone());
        std::thread::spawn(move || follow(p, f, home, alone, e));
        *getting = Some(Getting {
            process,
            folder,
            before,
            end,
        });
        Ok(())
    }

    /// How getting them goes, waiting a while for it to end: none when they were never asked for.
    /// How far is what this attempt has unpacked, of about how much it has to.
    pub(super) fn read_tools(&self, wait: Duration) -> Option<Progress> {
        let (folder, before, end) = {
            let getting = self.tools.lock().unwrap();
            let g = getting.as_ref()?;
            (g.folder.clone(), g.before, g.end.clone())
        };
        let (lock, ended) = &*end;
        let said = lock.lock().unwrap();
        let (said, _) = ended
            .wait_timeout_while(said, wait, |end| end.is_none())
            .unwrap();
        if let Some(end) = &*said {
            return Some(end.clone());
        }
        Some(Progress::Getting {
            done: size(&folder).saturating_sub(before),
            total: tools().unpacked.saturating_sub(before),
        })
    }

    /// Stops getting them, as the editor ends.
    pub(super) fn stop_tools(&self) {
        let mut getting = self.tools.lock().unwrap();
        self.tools_stops.fetch_add(1, Ordering::SeqCst);
        *getting = None;
    }
}

/// A new folder for npx's home, which no settings of the person's are in.
fn new_home() -> std::io::Result<PathBuf> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    // Two may be made at the very same time, as the clock has it.
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let home = std::env::temp_dir().join(format!(
        "tamma-flow-editor-tools-{}-{now:x}-{}",
        std::process::id(),
        COUNT.fetch_add(1, Ordering::Relaxed)
    ));
    make_private(&home)?;
    Ok(home)
}

/// npm's settings files in npx's home, both empty.
const USER_SETTINGS: &str = "npmrc";
const GLOBAL_SETTINGS: &str = "global-npmrc";

/// Where npm gets packages from: its own registry, whatever settings there are.
const REGISTRY: &str = "https://registry.npmjs.org/";

/// What npx gets besides [`super::process::ENVIRONMENT`]: as the runner gives its own, the Node
/// of the run first on the PATH, npm's cache, an empty home and `CI`, so that npm finds the same
/// folder for the package, and asks nothing; and npm's registry, with settings files of its own
/// that are empty, so that no settings of the person's or beside the Node send it elsewhere.
fn env(place: &Place, cache: &Path, home: &Path) -> Vec<(OsString, OsString)> {
    let mut env: Vec<(OsString, OsString)> = vec![
        ("PATH".into(), lite::path_with(&place.node)),
        ("npm_config_cache".into(), cache.into()),
        ("npm_config_registry".into(), REGISTRY.into()),
        (
            "npm_config_userconfig".into(),
            home.join(USER_SETTINGS).into(),
        ),
        (
            "npm_config_globalconfig".into(),
            home.join(GLOBAL_SETTINGS).into(),
        ),
        ("CI".into(), "1".into()),
    ];
    if cfg!(windows) {
        env.extend(lite::run_env(home, true, |name| std::env::var_os(name)));
        for name in ["USERPROFILE", "APPDATA"] {
            env.push((name.into(), home.into()));
        }
    } else {
        env.push(("HOME".into(), home.into()));
    }
    env
}

/// Whether the runner is an older release, which gets its wrangler on its first run: one that
/// brings no `wrangler/` of its own.
fn needs_tools(found: &Found) -> bool {
    let released = found
        .real
        .as_ref()
        .is_some_and(|p| p.from == Origin::Release);
    released && found.lite.as_ref().is_some_and(|place| !place.wrangler)
}

fn only_lite() -> HostError {
    let why = "only Lite's runner has tools to get before its first run";
    HostError::new(ErrorKind::Invalid, why)
}

/// The Lite runner of the source, to get its tools for.
fn lite_found(
    runner: &Runner,
    checkouts: &crate::Checkouts,
    source: &str,
) -> Result<Found, HostError> {
    if source != "lite" {
        return Err(only_lite());
    }
    let found = runner.find(source, checkouts.product_checkout(source), Ask::Status);
    found.map_err(|status| status.refusal())
}

/// How many times getting the tools was stopped: what the page starts them under.
#[tauri::command]
pub(crate) fn tools_epoch(runner: State<'_, Runner>, source: String) -> Result<u64, HostError> {
    if source != "lite" {
        return Err(only_lite());
    }
    Ok(runner.tools_epoch())
}

/// Starts getting the tools of the source's runner before its first run, unless a stop came after
/// `since` ([`tools_epoch`] as the page began). The page gives it, not this: Tauri may run a
/// queued start after a stop that came later.
#[tauri::command]
pub(crate) async fn tools_start<R: Runtime>(
    app: AppHandle<R>,
    source: String,
    since: u64,
) -> Result<(), HostError> {
    if source != "lite" {
        return Err(only_lite());
    }
    // Stopped already: nothing is looked for. Checked again under the lock, right before npx.
    if app.state::<Runner>().tools_epoch() != since {
        return Ok(());
    }
    super::blocking(app, move |runner, checkouts| {
        runner.get_tools(&lite_found(runner, checkouts, &source)?, since)
    })
    .await
}

/// Stops getting them: npx and all it started. Its thread then lets go of the lock and its home.
#[tauri::command]
pub(crate) fn tools_stop(runner: State<'_, Runner>, source: String) -> Result<(), HostError> {
    if source != "lite" {
        return Err(only_lite());
    }
    runner.stop_tools();
    Ok(())
}

/// How getting them goes.
#[tauri::command]
pub(crate) async fn tools_read<R: Runtime>(
    app: AppHandle<R>,
    source: String,
) -> Result<Progress, HostError> {
    super::blocking(app, move |runner, checkouts| {
        // While they are got, or once they were, nothing is looked for again: how it goes is
        // known whether the runner can be found now or not.
        if let Some(progress) = runner.read_tools(Duration::from_millis(250)) {
            return Ok(progress);
        }
        let found = lite_found(runner, checkouts, &source)?;
        Ok(match runner.tools_needed(&found) {
            None => Progress::Ready,
            Some(_) => Progress::Failed {
                details: "They are not being downloaded.".into(),
            },
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    #[test]
    fn two_homes_at_the_same_time_are_two() {
        let homes =
            [(); 4].map(|_| std::thread::spawn(|| [(); 50].map(|_| super::new_home().unwrap())));
        for home in homes.into_iter().flat_map(|h| h.join().unwrap()) {
            std::fs::remove_dir(home).unwrap();
        }
    }

    use super::*;
    use crate::github::Ask;
    #[cfg(unix)]
    use crate::runner::lite::tests::{marks, put_editor_node, put_release, put_script, releases};
    use crate::runner::tests::scratch;
    use crate::runner::{Found, Runner, Status};
    use std::time::Instant;

    #[test]
    fn npm_keeps_them_where_the_runner_tells_npx_to() {
        let var = |name: &str| match name {
            "HOME" => Some(OsString::from("/home/a")),
            "LOCALAPPDATA" => Some(OsString::from(r"C:\Users\a\AppData\Local")),
            _ => None,
        };
        assert_eq!(npm_cache(false, var), Some(PathBuf::from("/home/a/.npm")));
        assert_eq!(
            npm_cache(true, var),
            Some(Path::new(r"C:\Users\a\AppData\Local").join("npm-cache"))
        );
        assert_eq!(npm_cache(false, |_| None), None);
        // npx's own folder for one package: the start of the SHA-512 of its spec.
        let folder = npx_folder(Path::new("/c"), "wrangler@4.169.1");
        assert_eq!(folder, Path::new("/c/_npx/342fab060b92676f"));
    }

    #[test]
    fn they_are_pinned_with_about_how_much_is_downloaded() {
        let t = tools();
        assert!(t.package.starts_with("wrangler@"), "{}", t.package);
        assert!(t.download > 10_000_000 && t.unpacked > t.download);
    }

    /// The version npx is to say it got.
    fn version() -> String {
        tools().package.trim_start_matches("wrangler@").to_owned()
    }

    /// An older release of Lite's runner, kept as GitHub's tooling keeps it, before its first run:
    /// the editor's Node is in a folder with spaces, and its `npx` does `npx` (and answers
    /// `--version` as npm's does). npm's cache is in `dir`.
    #[cfg(unix)]
    fn first_run(dir: &Path, npx: &str) -> (Runner, Found) {
        let program = put_release(&dir.join("kept"), false, "exit 0");
        let node = put_editor_node(&dir.join("Tamma Flow Editor/lite-runner/node"));
        put_script(
            &node.join("npx"),
            &format!("[ \"$1\" = --version ] && {{ echo 11.0.0; exit 0; }}\n{npx}"),
        );
        let runner = Runner::default();
        marks(&runner, dir);
        runner.node_at(node);
        releases(&runner, Some(program), || unreachable!());
        fs::create_dir_all(dir.join("cache")).unwrap();
        *runner.npm_cache.lock().unwrap() = Some(dir.join("cache"));
        let found = runner.find_lite(Ask::Status, "macos", vec![]);
        (runner, found.unwrap())
    }

    /// npx's folder for the pinned package, in the cache of [`first_run`].
    fn folder(dir: &Path) -> PathBuf {
        npx_folder(&dir.join("cache"), &tools().package)
    }

    /// As npx leaves them: the package, then its lock file last.
    fn unpacked(dir: &Path) -> String {
        let at = folder(dir).join("node_modules");
        format!(
            r#"mkdir -p "{at}/wrangler"
echo '{{"version":"{version}"}}' > "{at}/wrangler/package.json"
echo '{{}}' > "{at}/.package-lock.json""#,
            at = at.display(),
            version = version(),
        )
    }

    /// Reads until `done` says so, and not for ever.
    fn read_until(runner: &Runner, done: impl Fn(&Progress) -> bool) -> Progress {
        let end = Instant::now() + Duration::from_secs(20);
        loop {
            let p = runner
                .read_tools(Duration::from_millis(100))
                .expect("being got");
            if done(&p) {
                return p;
            }
            assert!(Instant::now() < end, "still {p:?}");
        }
    }

    /// Waits for `what` to be so, and not for ever.
    fn soon(what: &str, until: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(20);
        while !until() {
            assert!(Instant::now() < end, "never {what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[cfg(unix)]
    #[test]
    fn only_a_release_that_brings_no_wrangler_of_its_own_gets_it_first() {
        let dir = std::fs::canonicalize(scratch("tools-which")).unwrap();
        let (runner, found) = first_run(&dir, "exit 0");
        assert!(runner.tools_needed(&found).is_some());
        // One that brings its own runs it on the editor's Node.
        let mut place = found.lite.clone().unwrap();
        place.wrangler = true;
        let theirs = Found {
            lite: Some(place),
            ..found
        };
        assert!(runner.tools_needed(&theirs).is_none());
        // Asked for all the same, as a page that still shows an older release asks: there is
        // nothing to get, which is no failure, and nothing is started.
        runner.get_tools(&theirs, runner.tools_epoch()).unwrap();
        assert!(runner.read_tools(Duration::ZERO).is_none());
        assert!(!dir.join("cache/_npx").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn stopping_them_stops_npm_and_all_it_started_and_lets_go_of_the_lock_and_its_home() {
        let dir = std::fs::canonicalize(scratch("tools-stop")).unwrap();
        // An install that stalls, with a process of its own beneath it.
        let npx = r#"echo "$HOME" > "$npm_config_cache/home"
sleep 60 &
echo $! > "$npm_config_cache/child"
wait"#;
        let (runner, found) = first_run(&dir, npx);
        let lock = dir.join("config/lite-runner.lock");
        let cache = dir.join("cache");
        runner.get_tools(&found, runner.tools_epoch()).unwrap();
        soon("npx started", || cache.join("child").is_file());
        let read = |name: &str| fs::read_to_string(cache.join(name)).unwrap();
        soon("npx said its home", || !read("home").trim().is_empty());
        let home = PathBuf::from(read("home").trim());
        let child: u32 = read("child").trim().parse().unwrap();
        assert!(crate::runner::is_running(child));

        runner.stop_tools();
        soon("let go of the lock", || {
            crate::runner::lite::turn(&lock, "another", Duration::ZERO).is_ok()
        });
        soon("removed its home", || !home.exists());
        soon("stopped what it started", || {
            !crate::runner::is_running(child)
        });
        assert!(runner.read_tools(Duration::ZERO).is_none());
        assert!(runner.tools_needed(&found).is_some());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn the_first_run_gets_them_first_with_how_far_this_attempt_has_come_and_then_not_again() {
        let dir = std::fs::canonicalize(scratch("tools-first")).unwrap();
        let cache = dir.join("cache");
        let at = folder(&dir).join("node_modules");
        // Part of them is there from an attempt before: not counted as this one's.
        fs::create_dir_all(&at).unwrap();
        fs::write(at.join("before"), vec![0u8; 3000]).unwrap();
        let npx = format!(
            r#"echo "$HOME" > "$npm_config_cache/home"; echo "$CI" > "$npm_config_cache/ci"
echo "$*" > "$npm_config_cache/args"
head -c 5000 /dev/zero > "{at}/part"
while [ ! -e "$npm_config_cache/go" ]; do sleep 0.05; done
{unpacked}
echo {version}"#,
            at = at.display(),
            unpacked = unpacked(&dir),
            version = version(),
        );
        let (runner, found) = first_run(&dir, &npx);
        let need = runner.tools_needed(&found).expect("not there yet");
        assert_eq!(need.bytes, tools().download);
        // The page is told how much, with the rest of what is ready.
        let status = Status::Ready {
            simulated: false,
            supports: found.supports.clone(),
            program: None,
            tools: Some(Box::new(need)),
        };
        let said = serde_json::to_value(&status).unwrap();
        assert_eq!(
            said["tools"],
            serde_json::json!({ "bytes": tools().download })
        );
        assert!(runner.read_tools(Duration::ZERO).is_none(), "nothing yet");

        runner.get_tools(&found, runner.tools_epoch()).unwrap();
        // Asked again while it goes: it is the same one.
        runner.get_tools(&found, runner.tools_epoch()).unwrap();
        let p = read_until(
            &runner,
            |p| matches!(p, Progress::Getting { done, .. } if *done >= 5000),
        );
        assert_eq!(
            p,
            Progress::Getting {
                done: 5000,
                total: tools().unpacked - 3000
            }
        );
        fs::write(cache.join("go"), "").unwrap();
        read_until(&runner, |p| matches!(p, Progress::Ready));
        assert!(runner.tools_needed(&found).is_none());
        assert!(folder(&dir).join(READY).is_file());

        // npx ran as the runner runs it: the same package, with a home of its own that is gone
        // now, so that no settings of the person's are used.
        let read = |name: &str| fs::read_to_string(cache.join(name)).unwrap();
        assert_eq!(
            read("args").trim(),
            format!("--yes {} --version", tools().package)
        );
        assert_eq!(read("ci").trim(), "1");
        let home = PathBuf::from(read("home").trim());
        assert_ne!(
            Some(home.clone()),
            std::env::var_os("HOME").map(PathBuf::from)
        );
        assert!(!home.exists(), "{}", home.display());

        // There: nothing is started again.
        fs::remove_file(cache.join("args")).unwrap();
        runner.get_tools(&found, runner.tools_epoch()).unwrap();
        assert!(!cache.join("args").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn npm_takes_no_settings_but_the_registry_whatever_npmrc_there_is() {
        let dir = std::fs::canonicalize(scratch("tools-npmrc")).unwrap();
        // npm's own settings beside the editor's Node, which would send it elsewhere.
        let node = dir.join("Tamma Flow Editor/lite-runner/node");
        fs::create_dir_all(node.join("etc")).unwrap();
        fs::write(node.join("etc/npmrc"), "registry=http://127.0.0.1:9/\n").unwrap();
        let npx = format!(
            r#"echo "$npm_config_registry" > "$npm_config_cache/registry"
echo "$npm_config_userconfig" > "$npm_config_cache/userconfig"
echo "$npm_config_globalconfig" > "$npm_config_cache/globalconfig"
cat "$npm_config_userconfig" "$npm_config_globalconfig" > "$npm_config_cache/settings"
{unpacked}
echo {version}"#,
            unpacked = unpacked(&dir),
            version = version(),
        );
        let (runner, found) = first_run(&dir, &npx);
        runner.get_tools(&found, runner.tools_epoch()).unwrap();
        read_until(&runner, |p| matches!(p, Progress::Ready));
        let read = |name: &str| fs::read_to_string(dir.join("cache").join(name)).unwrap();
        assert_eq!(read("registry").trim(), "https://registry.npmjs.org/");
        for name in ["userconfig", "globalconfig"] {
            let file = PathBuf::from(read(name).trim());
            assert_ne!(file, node.join("etc/npmrc"));
            assert!(file.is_absolute() && !file.exists(), "{}", file.display());
        }
        // Both were there while it ran, and empty.
        assert_eq!(read("settings"), "");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_stop_while_a_start_still_looks_for_the_runner_leaves_nothing_started() {
        let dir = std::fs::canonicalize(scratch("tools-stop-first")).unwrap();
        let npx = r#"echo started > "$npm_config_cache/started"
sleep 30"#;
        let (runner, found) = first_run(&dir, npx);
        let lock = dir.join("config/lite-runner.lock");
        let started = dir.join("cache/started");
        // A start began, and looks for the runner; a stop comes meanwhile.
        let began = runner.tools_epoch();
        runner.stop_tools();
        // The start that sees it starts nothing, and holds nothing.
        runner.get_tools(&found, began).unwrap();
        assert!(runner.read_tools(Duration::ZERO).is_none());
        std::thread::sleep(Duration::from_millis(300));
        assert!(!started.exists(), "npx was started after the stop");
        assert!(crate::runner::lite::turn(&lock, "another", Duration::from_secs(10)).is_ok());
        // A start that began after the stop goes on.
        runner.get_tools(&found, runner.tools_epoch()).unwrap();
        soon("npx started", || started.is_file());
        runner.stop_tools();
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn they_are_ready_only_once_they_run_and_a_half_kept_cache_is_put_right() {
        let dir = std::fs::canonicalize(scratch("tools-ready")).unwrap();
        // npx unpacked them, then its `--version` failed: not ready, and what it left is gone.
        let npx = format!(
            "{}\necho 'npm error could not run wrangler' >&2\nexit 1",
            unpacked(&dir)
        );
        let (runner, found) = first_run(&dir, &npx);
        runner.get_tools(&found, runner.tools_epoch()).unwrap();
        let p = read_until(&runner, |p| matches!(p, Progress::Failed { .. }));
        let Progress::Failed { details } = p else {
            unreachable!()
        };
        assert!(details.contains("could not run wrangler"), "{details}");
        assert!(runner.tools_needed(&found).is_some());
        assert!(!folder(&dir).exists(), "left behind");

        // There as npx leaves them, but never checked (the runner got them itself): checked
        // first, and only then ready.
        let dir = std::fs::canonicalize(scratch("tools-unchecked")).unwrap();
        let (runner, found) = first_run(&dir, &format!("echo {}", version()));
        let at = folder(&dir).join("node_modules");
        fs::create_dir_all(at.join("wrangler")).unwrap();
        let said = format!(r#"{{"version":"{}"}}"#, version());
        fs::write(at.join("wrangler/package.json"), said).unwrap();
        fs::write(at.join(".package-lock.json"), "{}").unwrap();
        assert!(runner.tools_needed(&found).is_some());
        runner.get_tools(&found, runner.tools_epoch()).unwrap();
        read_until(&runner, |p| matches!(p, Progress::Ready));
        assert!(runner.tools_needed(&found).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn npm_cut_short_leaves_nothing_held_and_nothing_taken_for_ready() {
        let dir = std::fs::canonicalize(scratch("tools-cut")).unwrap();
        let npx = format!("{}\nkill -9 $$", unpacked(&dir));
        let (runner, found) = first_run(&dir, &npx);
        let lock = dir.join("config/lite-runner.lock");
        runner.get_tools(&found, runner.tools_epoch()).unwrap();
        // Nobody asks how it goes: it is over all the same, and lets go of the lock and its home.
        soon("let go of the lock", || {
            crate::runner::lite::turn(&lock, "another", Duration::ZERO).is_ok()
        });
        let p = runner.read_tools(Duration::ZERO).expect("it was got");
        assert!(matches!(p, Progress::Failed { .. }), "{p:?}");
        assert!(runner.tools_needed(&found).is_some());
        assert!(!folder(&dir).exists(), "left behind");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn what_npm_says_when_it_cannot_get_them_is_kept_for_the_details_and_it_can_be_tried_again() {
        let dir = std::fs::canonicalize(scratch("tools-failed")).unwrap();
        let npx = r#"echo "npm error code ENOTFOUND" >&2
echo "npm error network request to https://registry.npmjs.org/wrangler failed" >&2
exit 1"#;
        let (runner, found) = first_run(&dir, npx);
        runner.get_tools(&found, runner.tools_epoch()).unwrap();
        let p = read_until(&runner, |p| matches!(p, Progress::Failed { .. }));
        let Progress::Failed { details } = p else {
            unreachable!()
        };
        assert!(details.contains("npm error code ENOTFOUND"), "{details}");
        assert!(details.contains("registry.npmjs.org"), "{details}");
        assert!(runner.tools_needed(&found).is_some());
        // Tried again, it starts again.
        runner.get_tools(&found, runner.tools_epoch()).unwrap();
        let p = read_until(&runner, |p| matches!(p, Progress::Failed { .. }));
        assert!(matches!(p, Progress::Failed { .. }));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn they_are_not_got_while_another_editor_runs_a_lite_flow_for_the_first_time() {
        let dir = std::fs::canonicalize(scratch("tools-busy")).unwrap();
        let (runner, found) = first_run(&dir, "sleep 30");
        let lock = dir.join("config/lite-runner.lock");
        // Waited for: a process another test starts meanwhile may hold the lock for a moment.
        let first = crate::runner::lite::turn(&lock, "a build", Duration::from_secs(10)).unwrap();
        let e = runner.get_tools(&found, runner.tools_epoch()).unwrap_err();
        assert_eq!(e.kind, crate::flows::ErrorKind::Busy, "{e:?}");
        drop(first);
        // Let go: it starts, once a process another test forks meanwhile has let go too.
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            match runner.get_tools(&found, runner.tools_epoch()) {
                Ok(()) => break,
                Err(e) if e.kind == crate::flows::ErrorKind::Busy && Instant::now() < until => {
                    std::thread::sleep(Duration::from_millis(50))
                }
                Err(e) => panic!("{e:?}"),
            }
        }
        runner.stop_tools();
        let _ = fs::remove_dir_all(&dir);
    }
}
