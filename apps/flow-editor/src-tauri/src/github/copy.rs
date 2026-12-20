//! The app's own copy of the flows repository, in its app-data folder: cloned once, fetched in
//! the background, and brought up to date when the person asks.
//!
//! Git runs as publishing runs it (`publish::shell`): fixed arguments, no shell, a time limit and
//! a cap on what it writes, `LC_ALL=C`, and none of the computer's or the person's git settings (no
//! `url.insteadOf`, no tracing, no helper of theirs). It always talks to the address the app gives
//! it, never to what the copy's `origin` says. It signs in through `gh`, or with the token of the
//! app's own sign-in; either is given to git for that one address alone. The token is in a file
//! only this user can read, in the private folder of that one git, deleted when it ends: never an
//! argument or the environment.

use super::secret::Token;
use crate::publish::shell::{End, Shell, Stop, LONG, SHORT};
use crate::publish::tools::{Finder, Need};
use serde::Serialize;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Whether GitHub can be reached, and the repository read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Reach {
    Online,
    Offline,
    NoAccess,
}

/// How git signs in to GitHub.
pub enum Auth<'a> {
    /// The GitHub CLI's own sign-in, through its credential helper.
    Gh,
    /// The app's own sign-in.
    Token(&'a Token),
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

/// Held while the copy is made, fetched or brought up to date: a file next to it, made only when
/// there is none. Another attempt, in this app or another, does not wait: it is told the copy is
/// busy. A lock left by a crash is taken over after a while.
struct Lock(PathBuf);

/// How old a lock may be before it is taken to be left by a crash.
const STALE: Duration = Duration::from_secs(30 * 60);

impl Lock {
    fn take(dir: &Path) -> Result<Lock, Failed> {
        let parent = dir
            .parent()
            .ok_or_else(|| Failed::here("the copy has no folder to be in"))?;
        fs::create_dir_all(parent).map_err(|e| Failed::here(e.to_string()))?;
        let path = parent.join(format!(
            "{}.lock",
            dir.file_name().unwrap_or_default().to_string_lossy()
        ));
        for _ in 0..2 {
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(_) => return Ok(Lock(path)),
                Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                    let old = fs::metadata(&path)
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|t| t.elapsed().ok())
                        .is_some_and(|age| age > STALE);
                    if !old {
                        break;
                    }
                    let _ = fs::remove_file(&path);
                }
                Err(e) => return Err(Failed::here(e.to_string())),
            }
        }
        Err(Failed::here(
            "the flows on this computer are being updated already: try again in a moment",
        ))
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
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

    fn shell(&self, auth: &Auth) -> Result<Shell, Failed> {
        let needs: &[Need] = match auth {
            Auth::Gh => &[Need::Git, Need::Gh],
            _ => &[Need::Git],
        };
        Shell::open(
            &self.finder,
            needs,
            self.protocol,
            LONG,
            None,
            Arc::new(Stop::default()),
        )
        .map_err(ended)
    }

    /// Runs git, with the sign-in given for the app's address alone.
    fn git(
        &self,
        at: &Path,
        args: &[&str],
        auth: &Auth,
        at_most: Duration,
    ) -> Result<String, Failed> {
        let shell = self.shell(auth)?;
        let quote = |p: &Path| {
            p.to_string_lossy()
                .replace('\\', "/")
                .replace('\'', r"'\''")
        };
        let helper = match auth {
            Auth::Gh => Some(format!(
                "!'{}' auth git-credential",
                quote(&shell.tools.get(Need::Gh).program)
            )),
            Auth::Token(token) => {
                let file = shell.files.dir.join("sign-in");
                write_private(&file, token.reveal()).map_err(|e| Failed::here(e.to_string()))?;
                Some(format!(
                    "!f() {{ test \"$1\" = get || exit 0; echo username=x-access-token; printf 'password='; cat '{}'; echo; }}; f",
                    quote(&file)
                ))
            }
            Auth::None => None,
        };
        let scoped = format!("credential.{}.helper", self.url);
        let mut more = vec![
            ("credential.helper", ""),
            ("credential.useHttpPath", "true"),
        ];
        if let Some(h) = &helper {
            more.push((scoped.as_str(), h.as_str()));
        }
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
        let _lock = Lock::take(&self.dir)?;
        if self.exists() {
            return Ok(());
        }
        let parent = self
            .dir
            .parent()
            .ok_or_else(|| Failed::here("the copy has no folder to be in"))?;
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let partial = parent.join(format!(".flows-partial-{}-{nanos:x}", std::process::id()));
        let target = partial.to_string_lossy().into_owned();
        let cloned = self.git(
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
        );
        if let Err(e) = cloned {
            let _ = fs::remove_dir_all(&partial);
            return Err(e);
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
        let _lock = Lock::take(&self.dir)?;
        self.made()?;
        self.git(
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

/// A file only this user can read.
fn write_private(path: &Path, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut o = fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
    o.open(path)?.write_all(text.as_bytes())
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
    fn a_clone_that_fails_leaves_no_copy() {
        let copy = Copy::new(
            temp("app").join("flows"),
            temp("none")
                .join("missing.git")
                .to_string_lossy()
                .into_owned(),
        );
        assert!(copy.clone_from(&Auth::None).is_err());
        assert!(!copy.exists());
        assert!(!copy.dir.with_file_name("flows.partial").exists());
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
            .collect();
        assert_eq!(left, ["flows"], "{left:?}");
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
