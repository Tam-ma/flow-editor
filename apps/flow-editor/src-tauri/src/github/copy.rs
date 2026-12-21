//! The app's own copy of the flows repository, in its app-data folder: cloned once, fetched in
//! the background, and brought up to date when the person asks.
//!
//! Git runs as publishing runs it (`publish::shell`): fixed arguments, no shell, a time limit and
//! a cap on what it writes, `LC_ALL=C`, and none of the computer's or the person's git settings (no
//! `url.insteadOf`, no tracing, no helper of theirs). It always talks to the address the app gives
//! it, never to what the copy's `origin` says. It signs in through `gh`, or with the token of the
//! app's own sign-in; either is given to git for that one address alone. For the app's own, git's
//! credential helper is this same program, started with [`HELPER_ARG`]: it reads the token from
//! the keychain itself and writes it to git on its stdout. The token is never in a file, an
//! argument or an environment.

use super::secret::{Keychain, System};
use crate::publish::shell::{End, Shell, Stop, LONG, SHORT};
use crate::publish::tools::{Finder, Need};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Whether GitHub can be reached, and the repository read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Reach {
    Online,
    Offline,
    NoAccess,
}

/// How git signs in to GitHub.
pub enum Auth {
    /// The GitHub CLI's own sign-in, through its credential helper.
    Gh,
    /// The app's own sign-in, which the helper reads from the keychain.
    App,
    /// None: a repository on this computer, as in tests.
    None,
}

/// A git command that did not work, and whether GitHub could be reached at all.
#[derive(Debug, PartialEq)]
pub struct Failed {
    pub reach: Reach,
    pub why: String,
}

impl Failed {
    fn here(why: impl Into<String>) -> Failed {
        Failed {
            reach: Reach::Online,
            why: why.into(),
        }
    }
}

/// The copy as it is: the commit it is at, and the changes on GitHub it does not have yet.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct State {
    pub revision: String,
    pub behind: u32,
}

/// What git said, read for whether it was the network or the access. Git runs with `LC_ALL=C`,
/// so these are its own words; anything else, a failure on this computer among them, is neither.
pub fn reach_of(said: &str) -> Reach {
    let s = said.to_ascii_lowercase();
    const OFFLINE: [&str; 7] = [
        "could not resolve host",
        "failed to connect to",
        "connection timed out",
        "network is unreachable",
        "operation timed out",
        "couldn't connect to server",
        "connection refused",
    ];
    const DENIED: [&str; 6] = [
        "repository not found",
        "authentication failed for",
        "the requested url returned error: 401",
        "the requested url returned error: 403",
        "could not read username for",
        "invalid username or password",
    ];
    if OFFLINE.iter().any(|w| s.contains(w)) {
        Reach::Offline
    } else if DENIED.iter().any(|w| s.contains(w)) {
        Reach::NoAccess
    } else {
        Reach::Online
    }
}

/// Held while the copy is made, fetched or brought up to date: an exclusive lock of the system
/// on a file next to it, which ends with the process that holds it, even when it crashes. Another
/// attempt, in this app or another, does not wait: it is told the copy is busy. The rules and
/// runners kept for each source are fetched under one too.
pub(crate) struct Lock(#[allow(dead_code)] fs::File);

/// The beginning of the name of a folder a clone is made in, next to the copy.
const STAGING: &str = ".flows-partial-";

/// How long a lock found taken is tried again before the copy is said to be busy.
const LOCK_WAIT: Duration = Duration::from_millis(500);

impl Lock {
    /// Locks `dir`, and clears what an attempt that held this lock before left half made next
    /// to it (see [`staging`]).
    pub(crate) fn take(dir: &Path) -> Result<Lock, Failed> {
        Lock::take_within(dir, LOCK_WAIT)
    }

    /// Locks `dir` if it is free now, without waiting, as [`Lock::take`] does otherwise.
    pub(crate) fn try_now(dir: &Path) -> Result<Lock, Failed> {
        Lock::take_within(dir, Duration::ZERO)
    }

    fn take_within(dir: &Path, wait: Duration) -> Result<Lock, Failed> {
        let parent = dir
            .parent()
            .ok_or_else(|| Failed::here("the copy has no folder to be in"))?;
        fs::create_dir_all(parent).map_err(|e| Failed::here(e.to_string()))?;
        let path = parent.join(format!(
            "{}.lock",
            dir.file_name().unwrap_or_default().to_string_lossy()
        ));
        let file = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&path)
            .map_err(|e| Failed::here(e.to_string()))?;
        // A process being started anywhere in this app shares the lock's open file with the
        // kernel's copy of the app for a moment, until it runs its program: a lock let go in that
        // moment is free a few milliseconds later. One that is held, is held for a git run.
        let until = Instant::now() + wait;
        loop {
            match file.try_lock() {
                Ok(()) => break,
                Err(fs::TryLockError::WouldBlock) if Instant::now() < until => {
                    std::thread::sleep(Duration::from_millis(5))
                }
                Err(fs::TryLockError::WouldBlock) => return Err(Failed::here(
                    "the flows on this computer are being updated already: try again in a moment",
                )),
                Err(fs::TryLockError::Error(e)) => return Err(Failed::here(e.to_string())),
            }
        }
        // Whoever made these holds no lock any more: it ended before it was done.
        if let Ok(entries) = fs::read_dir(parent) {
            for e in entries.flatten() {
                if e.file_name().to_string_lossy().starts_with(STAGING) {
                    let _ = fs::remove_dir_all(e.path());
                }
            }
        }
        Ok(Lock(file))
    }
}

/// A name in `parent` for this attempt alone, to make something in before it is moved into place.
/// The next one to take the lock clears what one that ended before it was done left.
pub(crate) fn staging(parent: &Path) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    parent.join(format!("{STAGING}{}-{nanos:x}", std::process::id()))
}

/// A folder that is itself, not a link to another.
fn real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
}

pub struct Copy {
    /// The folder of the copy.
    pub dir: PathBuf,
    /// The repository on GitHub: `https://github.com/<owner>/<name>.git`.
    pub url: String,
    /// The protocols git may use: `https`, or `file` for a repository on this computer.
    protocol: &'static str,
    /// Where git and `gh` are looked for.
    pub finder: Finder,
}

impl Copy {
    pub fn new(dir: PathBuf, url: impl Into<String>) -> Copy {
        let url = url.into();
        let protocol = if url.starts_with("https://") {
            "https"
        } else {
            "file"
        };
        Copy {
            dir,
            url,
            protocol,
            finder: Finder::system(),
        }
    }

    /// Whether the copy has been made: its folder and its `.git` are folders, not links.
    pub fn exists(&self) -> bool {
        real_dir(&self.dir) && real_dir(&self.dir.join(".git"))
    }

    fn made(&self) -> Result<(), Failed> {
        if self.exists() {
            Ok(())
        } else {
            Err(Failed::here(
                "there is no copy of the flows on this computer yet",
            ))
        }
    }

    fn shell(&self, auth: &Auth, stop: Arc<Stop>) -> Result<Shell, Failed> {
        let needs: &[Need] = match auth {
            Auth::Gh => &[Need::Git, Need::Gh],
            _ => &[Need::Git],
        };
        Shell::open(&self.finder, needs, self.protocol, LONG, None, stop).map_err(ended)
    }

    /// Runs git, with the sign-in given for the app's address alone.
    fn git(
        &self,
        at: &Path,
        args: &[&str],
        auth: &Auth,
        at_most: Duration,
    ) -> Result<String, Failed> {
        self.git_stop(at, args, auth, at_most, Arc::new(Stop::default()))
    }

    fn git_stop(
        &self,
        at: &Path,
        args: &[&str],
        auth: &Auth,
        at_most: Duration,
        stop: Arc<Stop>,
    ) -> Result<String, Failed> {
        let shell = self.shell(auth, stop)?;
        let helper = match auth {
            Auth::Gh => Some(gh_helper(&shell.tools.get(Need::Gh).program)),
            Auth::App => {
                let me = std::env::current_exe().map_err(|e| Failed::here(e.to_string()))?;
                Some(app_helper(&me))
            }
            Auth::None => None,
        };
        let pairs = credential_config(&self.url, helper.as_deref());
        let more: Vec<(&str, &str)> = pairs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        let said = shell.git_with(at, args, at_most, &more).map_err(ended)?;
        if said.ok() {
            return Ok(said.out.trim().to_owned());
        }
        Err(Failed {
            reach: reach_of(&said.err.join("\n")),
            why: said.why(),
        })
    }

    /// Makes the copy: cloned into a folder of this attempt's own, and moved there whole, so that
    /// a clone cut short, or another at the same time, leaves nothing that looks like a copy.
    pub fn clone_from(&self, auth: &Auth) -> Result<(), Failed> {
        self.clone_from_with(auth, Arc::new(Stop::default()))
    }

    /// Like [`Copy::clone_from`], stopping when `stop` is asked to stop.
    pub fn clone_from_with(&self, auth: &Auth, stop: Arc<Stop>) -> Result<(), Failed> {
        let _lock = Lock::take(&self.dir)?;
        if self.exists() {
            return Ok(());
        }
        let parent = self
            .dir
            .parent()
            .ok_or_else(|| Failed::here("the copy has no folder to be in"))?;
        let partial = staging(parent);
        let target = partial.to_string_lossy().into_owned();
        let cloned = self.git_stop(
            parent,
            &[
                "clone",
                "--no-tags",
                "--single-branch",
                "--branch",
                "main",
                "--",
                &self.url,
                &target,
            ],
            auth,
            LONG,
            stop.clone(),
        );
        if let Err(e) = cloned {
            let _ = fs::remove_dir_all(&partial);
            return Err(e);
        }
        if stop.asked() {
            let _ = fs::remove_dir_all(&partial);
            return Err(Failed::here("it was stopped"));
        }
        if fs::symlink_metadata(&self.dir).is_ok() {
            // An empty folder left from before; anything else stays, and the clone does not.
            if let Err(e) = fs::remove_dir(&self.dir) {
                let _ = fs::remove_dir_all(&partial);
                return Err(Failed::here(format!(
                    "{} is in the way: {e}",
                    self.dir.display()
                )));
            }
        }
        fs::rename(&partial, &self.dir).map_err(|e| {
            let _ = fs::remove_dir_all(&partial);
            Failed::here(e.to_string())
        })
    }

    /// Asks GitHub for its changes, from the app's address; the copy's own files stay as they are.
    pub fn fetch(&self, auth: &Auth) -> Result<(), Failed> {
        self.fetch_with(auth, Arc::new(Stop::default()))
    }

    /// Like [`Copy::fetch`], stopping when `stop` is asked to stop.
    pub fn fetch_with(&self, auth: &Auth, stop: Arc<Stop>) -> Result<(), Failed> {
        let _lock = Lock::take(&self.dir)?;
        self.made()?;
        self.git_stop(
            &self.dir,
            &[
                "fetch",
                "--no-tags",
                "--",
                &self.url,
                "+refs/heads/main:refs/remotes/origin/main",
            ],
            auth,
            LONG,
            stop,
        )
        .map(drop)
    }

    /// The commit the copy is at, and how many changes GitHub has that it does not; from what was
    /// last fetched, so it works offline.
    pub fn state(&self) -> Result<State, Failed> {
        self.made()?;
        let revision = self.git(
            &self.dir,
            &["rev-parse", "--verify", "HEAD"],
            &Auth::None,
            SHORT,
        )?;
        let behind = self.git(
            &self.dir,
            &["rev-list", "--count", "HEAD..refs/remotes/origin/main"],
            &Auth::None,
            SHORT,
        )?;
        Ok(State {
            revision,
            behind: behind.parse().unwrap_or(0),
        })
    }

    /// Takes GitHub's changes, fetched before. Refused, and nothing changed, when the copy is on
    /// another branch, has edits to its files (a deleted one among them), or an ignored file of
    /// the person's would be written over.
    pub fn update(&self) -> Result<State, Failed> {
        let _lock = Lock::take(&self.dir)?;
        self.made()?;
        let refuse =
            |why: &str| Failed::here(format!("the copy could not be brought up to date: {why}"));
        let branch = self.git(
            &self.dir,
            &["symbolic-ref", "-q", "HEAD"],
            &Auth::None,
            SHORT,
        );
        if branch.as_deref().ok() != Some("refs/heads/main") {
            return Err(refuse("it is not on main"));
        }
        let edits = self.git(
            &self.dir,
            &["status", "--porcelain", "--untracked-files=no"],
            &Auth::None,
            SHORT,
        )?;
        if !edits.is_empty() {
            return Err(refuse(
                "your edits to its files are in the way: publish them first",
            ));
        }
        self.git(
            &self.dir,
            &[
                "merge",
                "--ff-only",
                "--no-overwrite-ignore",
                "--quiet",
                "refs/remotes/origin/main",
            ],
            &Auth::None,
            SHORT,
        )
        .map_err(|e| refuse(&e.why))?;
        self.state()
    }
}

/// A publish's way of ending, as a failure here.
fn ended(e: End) -> Failed {
    match e {
        End::Cancelled => Failed::here("it was stopped"),
        End::Failed(f) => Failed::here(f.message),
    }
}

/// A program's path as git's shell reads it inside single quotes.
fn quoted(p: &Path) -> String {
    p.to_string_lossy()
        .replace('\\', "/")
        .replace('\'', r"'\''")
}

/// The helper that asks `gh` for its sign-in.
pub fn gh_helper(gh: &Path) -> String {
    format!("!'{}' auth git-credential", quoted(gh))
}

/// The helper that is this program, given as `program`: it answers from the keychain.
pub fn app_helper(program: &Path) -> String {
    format!("!'{}' {HELPER_ARG}", quoted(program))
}

/// Whether `repo` is a strict `owner/name` GitHub repository slug (no wildcards, paths, or shell
/// metacharacters).
pub fn valid_github_repo(repo: &str) -> bool {
    let ok = |part: Option<&str>| {
        part.is_some_and(|p| {
            !p.is_empty()
                && p.len() <= 100
                && p != "."
                && p != ".."
                && p.chars()
                    .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
        })
    };
    let mut parts = repo.split('/');
    ok(parts.next()) && ok(parts.next()) && parts.next().is_none()
}

/// Extracts `owner/name` from an exact `https://github.com/<owner>/<name>.git` URL.
fn github_https_repo(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("https://github.com/")?;
    let repo = rest.strip_suffix(".git")?;
    valid_github_repo(repo).then_some(repo)
}

/// The app credential helper scoped strictly to the exact GitHub HTTPS repository in `url`.
/// Returns `None` for any non-GitHub, non-HTTPS, wildcard, or malformed URL.
pub fn app_helper_for(program: &Path, url: &str) -> Option<String> {
    let repo = github_https_repo(url)?;
    Some(format!("!'{}' {HELPER_ARG} --repo {repo}", quoted(program)))
}

/// The settings every git run is given about sign-ins: no helper from anywhere else, the path
/// is part of what is asked, and `helper`, if any, for `url` alone.
pub fn credential_config(url: &str, helper: Option<&str>) -> Vec<(String, String)> {
    let mut more = vec![
        ("credential.helper".to_owned(), String::new()),
        ("credential.useHttpPath".to_owned(), "true".to_owned()),
    ];
    if let Some(h) = helper {
        more.push((format!("credential.{url}.helper"), h.to_owned()));
    }
    more
}

/// The argument that starts this program as git's credential helper, not as the app.
pub const HELPER_ARG: &str = "--flow-editor-git-credential";

/// The helper's answer to what git asks (`get`, with `protocol`, `host` and `path` on its
/// stdin): the token, only for the flows repository on GitHub over https; nothing otherwise.
pub fn helper_answer(asked: &str, url: &str, token: Option<&str>) -> Option<String> {
    let mut said = std::collections::HashMap::new();
    for line in asked.lines() {
        if let Some((k, v)) = line.split_once('=') {
            said.insert(k, v);
        }
    }
    let path = url.strip_prefix("https://github.com/")?;
    let fits = said.get("protocol") == Some(&"https")
        && said.get("host") == Some(&"github.com")
        && said
            .get("path")
            .is_some_and(|p| p.eq_ignore_ascii_case(path));
    let token = token.filter(|t| !t.contains('\n'))?;
    fits.then(|| format!("username=x-access-token\npassword={token}\n"))
}

/// The token the helper gives: the keychain's. A debug build, and only a debug build, takes
/// [`TEST_TOKEN`] from its environment instead, for the tests that start the real program as
/// git would; a release build never reads it.
fn helper_token() -> Option<String> {
    #[cfg(debug_assertions)]
    if let Some(t) = std::env::var_os(TEST_TOKEN) {
        return t.into_string().ok();
    }
    System.get().ok().flatten().map(|t| t.reveal().to_owned())
}

/// See [`helper_token`]: read in debug builds alone.
pub const TEST_TOKEN: &str = "FLOW_EDITOR_HELPER_TEST_TOKEN";

/// Resolves the exact target URL and operation from helper CLI arguments after [`HELPER_ARG`].
/// Accepts either `[op]` (default flows URL) or `["--repo", "<owner>/<name>", op]` (pinned to
/// `https://github.com/<owner>/<name>.git`). Returns `None` for any invalid arguments.
pub fn parse_helper_args<'a>(args: &'a [&str], default_url: &str) -> Option<(&'a str, String)> {
    match args {
        [op] => Some((*op, default_url.to_owned())),
        ["--repo", repo, op] if valid_github_repo(repo) => {
            Some((*op, format!("https://github.com/{repo}.git")))
        }
        _ => None,
    }
}

/// Runs as git's credential helper using parsed CLI arguments after [`HELPER_ARG`].
pub fn run_helper_args(args: &[&str], default_url: &str) -> i32 {
    let Some((op, target_url)) = parse_helper_args(args, default_url) else {
        return 0;
    };
    run_helper(Some(op), &target_url)
}

/// Runs as git's credential helper: answers `get` from the keychain, and nothing else. What it is
/// asked is on stdin; it writes the token only to git, on stdout.
pub fn run_helper(op: Option<&str>, url: &str) -> i32 {
    use std::io::{Read, Write};
    if op != Some("get") {
        return 0;
    }
    let mut asked = String::new();
    if std::io::stdin()
        .take(64 * 1024)
        .read_to_string(&mut asked)
        .is_err()
    {
        return 1;
    }
    let token = helper_token();
    match helper_answer(&asked, url, token.as_deref()) {
        Some(answer) => i32::from(std::io::stdout().write_all(answer.as_bytes()).is_err()),
        None => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use std::sync::atomic::{AtomicU32, Ordering};

    static N: AtomicU32 = AtomicU32::new(0);

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "flow-editor-copy-{}-{}-{name}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn run(at: &Path, args: &[&str]) {
        let ok = Command::new("git")
            .current_dir(at)
            .args([
                "-c",
                "user.name=sample",
                "-c",
                "user.email=sample@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "-c",
                "init.defaultBranch=main",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(ok.status.success(), "{args:?}: {ok:?}");
    }

    /// A made-up flows repository on this computer, standing for the one on GitHub.
    fn origin() -> (PathBuf, PathBuf) {
        let root = temp("origin");
        let work = root.join("work");
        fs::create_dir_all(&work).unwrap();
        run(&work, &["init", "-q"]);
        fs::write(work.join("flows.json"), "{\"layout_version\": 1}\n").unwrap();
        run(&work, &["add", "."]);
        run(&work, &["commit", "-qm", "first"]);
        run(&root, &["clone", "-q", "--bare", "work", "origin.git"]);
        run(&work, &["remote", "add", "origin", "../origin.git"]);
        (root.join("origin.git"), work)
    }

    fn change(work: &Path, n: u32) {
        for i in 0..n {
            fs::write(work.join(format!("sample-{i}.json")), "{}\n").unwrap();
            run(work, &["add", "."]);
            run(work, &["commit", "-qm", "change"]);
        }
        run(work, &["push", "-q", "origin", "main"]);
    }

    #[test]
    fn the_copy_is_made_then_fetched_then_brought_up_to_date() {
        let (origin, work) = origin();
        let copy = Copy::new(
            temp("app").join("flows"),
            origin.to_string_lossy().into_owned(),
        );
        assert!(!copy.exists());
        copy.clone_from(&Auth::None).unwrap();
        assert!(copy.exists());
        assert!(copy.dir.join("flows.json").is_file());
        assert_eq!(copy.state().unwrap().behind, 0);

        change(&work, 3);
        // Nothing new until it is fetched.
        assert_eq!(copy.state().unwrap().behind, 0);
        copy.fetch(&Auth::None).unwrap();
        let before = copy.state().unwrap();
        assert_eq!(before.behind, 3);
        assert!(!copy.dir.join("sample-0.json").exists());

        let after = copy.update().unwrap();
        assert_eq!(after.behind, 0);
        assert_ne!(after.revision, before.revision);
        assert!(copy.dir.join("sample-2.json").is_file());
    }

    #[test]
    fn a_clone_that_fails_leaves_no_copy_and_nothing_aside() {
        let copy = Copy::new(
            temp("app").join("flows"),
            temp("none")
                .join("missing.git")
                .to_string_lossy()
                .into_owned(),
        );
        assert!(copy.clone_from(&Auth::None).is_err());
        assert!(!copy.exists());
        let left: Vec<_> = fs::read_dir(copy.dir.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|n| n != "flows.lock")
            .collect();
        assert!(left.is_empty(), "{left:?}");
    }

    #[test]
    fn a_lock_left_by_a_process_that_ended_is_taken_at_once() {
        let (origin, _) = origin();
        let dir = temp("app").join("flows");
        fs::write(dir.with_file_name("flows.lock"), "").unwrap();
        fs::create_dir_all(dir.with_file_name(".flows-partial-1-0")).unwrap();
        let copy = Copy::new(dir, origin.to_string_lossy().into_owned());
        copy.clone_from(&Auth::None).unwrap();
        assert!(copy.exists());
        assert!(!copy.dir.with_file_name(".flows-partial-1-0").exists());
    }

    #[test]
    fn a_held_lock_turns_the_next_away_and_is_free_once_dropped() {
        let (origin, _) = origin();
        let dir = temp("app").join("flows");
        let staging = dir.with_file_name(".flows-partial-9-0");
        let held = Lock::take(&dir).unwrap();
        // The holder's clone is under way in its own folder.
        fs::create_dir_all(&staging).unwrap();
        fs::write(staging.join("half"), "").unwrap();

        let copy = Copy::new(dir.clone(), origin.to_string_lossy().into_owned());
        let busy = copy.clone_from(&Auth::None).unwrap_err();
        assert!(busy.why.contains("being updated already"), "{}", busy.why);
        assert!(Lock::take(&dir).is_err());
        assert!(
            staging.join("half").exists(),
            "the holder's work is left alone"
        );
        assert!(!copy.exists());

        drop(held);
        copy.clone_from(&Auth::None).unwrap();
        assert!(copy.exists());
        assert!(!staging.exists(), "what the old holder left is cleared");
    }

    /// A child that runs until its input ends.
    fn waiting_child() -> std::process::Child {
        Command::new("git")
            .args(["hash-object", "--stdin"])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap()
    }

    #[test]
    fn a_child_started_under_the_lock_does_not_keep_it() {
        let dir = temp("app").join("flows");
        let held = Lock::take(&dir).unwrap();
        let mut child = waiting_child();
        drop(held);
        let start = Instant::now();
        let again = Lock::take(&dir);
        let took = start.elapsed();
        assert_eq!(child.try_wait().unwrap(), None, "the child still runs");
        drop(child.stdin.take());
        child.wait().unwrap();
        assert!(again.is_ok(), "the running child kept the lock");
        assert!(took < LOCK_WAIT, "the lock was free only after {took:?}");
    }

    #[test]
    fn a_lock_let_go_while_processes_start_is_free_at_once() {
        use std::sync::atomic::AtomicBool;
        let dir = temp("app").join("flows");
        let stop = Arc::new(AtomicBool::new(false));
        let starters: Vec<_> = (0..4)
            .map(|_| {
                let stop = stop.clone();
                std::thread::spawn(move || {
                    while !stop.load(Ordering::Relaxed) {
                        let _ = Command::new("git")
                            .arg("--version")
                            .stdout(std::process::Stdio::null())
                            .status();
                    }
                })
            })
            .collect();
        let mut busy = 0;
        for _ in 0..300 {
            match Lock::take(&dir) {
                Ok(held) => drop(held),
                Err(_) => busy += 1,
            }
        }
        stop.store(true, Ordering::Relaxed);
        for s in starters {
            s.join().unwrap();
        }
        assert_eq!(busy, 0, "a lock let go was said to be busy");
    }

    #[test]
    fn an_edit_in_the_way_stops_the_update_and_is_kept() {
        let (origin, work) = origin();
        let copy = Copy::new(
            temp("app").join("flows"),
            origin.to_string_lossy().into_owned(),
        );
        copy.clone_from(&Auth::None).unwrap();
        fs::write(copy.dir.join("sample-0.json"), "{\"mine\": true}\n").unwrap();
        change(&work, 1);
        copy.fetch(&Auth::None).unwrap();
        let e = copy.update().unwrap_err();
        assert!(
            e.why
                .starts_with("the copy could not be brought up to date"),
            "{e:?}"
        );
        assert_eq!(
            fs::read_to_string(copy.dir.join("sample-0.json")).unwrap(),
            "{\"mine\": true}\n"
        );
        assert_eq!(copy.state().unwrap().behind, 1);
    }

    /// The copy, made from a new origin, and the origin's own work folder.
    fn made() -> (Copy, PathBuf) {
        let (origin, work) = origin();
        let copy = Copy::new(
            temp("app").join("flows"),
            origin.to_string_lossy().into_owned(),
        );
        copy.clone_from(&Auth::None).unwrap();
        (copy, work)
    }

    #[test]
    fn an_ignored_draft_is_never_written_over_by_an_update() {
        let (origin, work) = origin();
        fs::write(work.join(".gitignore"), "draft.json\n").unwrap();
        run(&work, &["add", ".gitignore"]);
        run(&work, &["commit", "-qm", "ignore drafts"]);
        run(&work, &["push", "-q", "origin", "main"]);
        let copy = Copy::new(
            temp("app").join("flows"),
            origin.to_string_lossy().into_owned(),
        );
        copy.clone_from(&Auth::None).unwrap();
        fs::write(copy.dir.join("draft.json"), "{\"mine\": true}\n").unwrap();
        fs::write(work.join("draft.json"), "{\"theirs\": true}\n").unwrap();
        run(&work, &["add", "-f", "draft.json"]);
        run(&work, &["commit", "-qm", "theirs"]);
        run(&work, &["push", "-q", "origin", "main"]);
        copy.fetch(&Auth::None).unwrap();
        assert!(copy.update().is_err());
        assert_eq!(
            fs::read_to_string(copy.dir.join("draft.json")).unwrap(),
            "{\"mine\": true}\n"
        );
    }

    #[test]
    fn a_deleted_file_stops_the_update_and_stays_deleted() {
        let (copy, work) = made();
        fs::remove_file(copy.dir.join("flows.json")).unwrap();
        change(&work, 1);
        copy.fetch(&Auth::None).unwrap();
        let e = copy.update().unwrap_err();
        assert!(e.why.contains("edits"), "{e:?}");
        assert!(!copy.dir.join("flows.json").exists());
    }

    #[test]
    fn an_update_never_moves_another_branch() {
        let (copy, work) = made();
        run(&copy.dir, &["checkout", "-qb", "other"]);
        change(&work, 1);
        copy.fetch(&Auth::None).unwrap();
        assert!(copy.update().is_err());
        assert!(!copy.dir.join("sample-0.json").exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_copy_behind_a_link_is_refused() {
        let (copy, _) = made();
        let link = temp("link").join("flows");
        std::os::unix::fs::symlink(&copy.dir, &link).unwrap();
        let linked = Copy::new(link, copy.url.clone());
        assert!(!linked.exists());
        assert!(linked.update().is_err());
        assert!(linked.state().is_err());
    }

    #[test]
    fn a_failure_on_this_computer_is_not_no_access() {
        assert_eq!(
            reach_of("error: cannot open .git/FETCH_HEAD: Permission denied"),
            Reach::Online
        );
        assert_eq!(
            reach_of("fatal: sample-401-file.json is broken"),
            Reach::Online
        );
        assert_eq!(
            reach_of("fatal: unable to access 'https://github.com/x/y.git/': The requested URL returned error: 403"),
            Reach::NoAccess
        );
    }

    #[test]
    fn fetch_goes_to_the_apps_address_whatever_origin_says() {
        let (copy, work) = made();
        run(
            &copy.dir,
            &["remote", "set-url", "origin", "/nowhere/else.git"],
        );
        change(&work, 2);
        copy.fetch(&Auth::None).unwrap();
        assert_eq!(copy.state().unwrap().behind, 2);
    }

    #[test]
    fn two_clones_at_once_leave_one_whole_copy() {
        let (origin, _) = origin();
        let dir = temp("app").join("flows");
        let url = origin.to_string_lossy().into_owned();
        let both: Vec<_> = (0..2)
            .map(|_| {
                let (dir, url) = (dir.clone(), url.clone());
                std::thread::spawn(move || Copy::new(dir, url).clone_from(&Auth::None))
            })
            .collect();
        let ok = both
            .into_iter()
            .map(|t| t.join().unwrap())
            .filter(Result::is_ok)
            .count();
        assert!(ok >= 1);
        let copy = Copy::new(dir.clone(), url);
        assert!(copy.exists());
        assert!(copy.dir.join("flows.json").is_file());
        let left: Vec<_> = fs::read_dir(dir.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|n| n != "flows.lock")
            .collect();
        assert_eq!(left, ["flows"], "{left:?}");
    }

    #[test]
    fn the_helper_gives_the_token_to_the_flows_repository_alone() {
        let url = "https://github.com/sample-org/flows.git";
        let ask = |rest: &str| format!("protocol=https\nhost=github.com\n{rest}\n");
        assert_eq!(
            helper_answer(&ask("path=sample-org/flows.git"), url, Some("sample-token")).as_deref(),
            Some("username=x-access-token\npassword=sample-token\n")
        );
        for other in [
            ask("path=sample-org/other.git"),
            ask(""),
            "protocol=http\nhost=github.com\npath=sample-org/flows.git\n".into(),
            "protocol=https\nhost=example.invalid\npath=sample-org/flows.git\n".into(),
        ] {
            assert_eq!(
                helper_answer(&other, url, Some("sample-token")),
                None,
                "{other}"
            );
        }
        assert_eq!(
            helper_answer(&ask("path=sample-org/flows.git"), url, None),
            None
        );
    }

    #[test]
    fn app_helper_for_scopes_strictly_to_exact_github_https_repo() {
        let bin = Path::new("/tmp/tamma-flow-editor");
        let h = app_helper_for(bin, "https://github.com/Tam-ma/tamma-lite.git").unwrap();
        assert_eq!(
            h,
            "!'/tmp/tamma-flow-editor' --flow-editor-git-credential --repo Tam-ma/tamma-lite"
        );
        for bad in [
            "https://github.com/Tam-ma/*.git",
            "https://github.com/Tam-ma/..git",
            "https://github.com/Tam-ma/..",
            "https://github.com/Tam-ma/a/b.git",
            "https://example.invalid/Tam-ma/tamma-lite.git",
            "http://github.com/Tam-ma/tamma-lite.git",
            "https://github.com/Tam-ma/tamma-lite",
            "file:///tmp/Tam-ma/tamma-lite.git",
        ] {
            assert_eq!(app_helper_for(bin, bad), None, "{bad}");
        }
        assert_eq!(
            parse_helper_args(
                &["--repo", "Tam-ma/tamma-lite", "get"],
                "https://github.com/Tam-ma/flows.git"
            ),
            Some(("get", "https://github.com/Tam-ma/tamma-lite.git".into()))
        );
        assert_eq!(
            parse_helper_args(
                &["--repo", "Tam-ma/*", "get"],
                "https://github.com/Tam-ma/flows.git"
            ),
            None
        );
        assert_eq!(
            parse_helper_args(
                &["--repo", "../evil", "get"],
                "https://github.com/Tam-ma/flows.git"
            ),
            None
        );
    }

    #[test]
    fn what_git_says_tells_offline_from_no_access() {
        assert_eq!(
            reach_of("fatal: unable to access 'https://github.com/x/y.git/': Could not resolve host: github.com"),
            Reach::Offline
        );
        assert_eq!(
            reach_of("remote: Repository not found.\nfatal: repository 'https://github.com/x/y.git/' not found"),
            Reach::NoAccess
        );
        assert_eq!(
            reach_of("fatal: could not read Username for 'https://github.com': terminal prompts disabled"),
            Reach::NoAccess
        );
        assert_eq!(reach_of("fatal: not a git repository"), Reach::Online);
    }
}
