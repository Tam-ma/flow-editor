//! The app's own copy of the flows repository, in its app-data folder: cloned once, fetched in
//! the background, and brought up to date when the person asks. Git runs with fixed arguments and
//! no shell. It signs in through `gh`, or with the token of the app's own sign-in, which only git's
//! credential helper reads, from the environment of that one git: never an argument or a file.

use super::secret::Token;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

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
    Gh(&'a Path),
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

/// The copy as it is: the commit it is at, and the changes on GitHub it does not have yet.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct State {
    pub revision: String,
    pub behind: u32,
}

/// The environment variable the credential helper reads the token from.
const TOKEN_VAR: &str = "FLOW_EDITOR_GIT_TOKEN";

/// What git said, read for whether it was the network or the access.
pub fn reach_of(said: &str) -> Reach {
    let s = said.to_ascii_lowercase();
    const OFFLINE: [&str; 6] = [
        "could not resolve host",
        "failed to connect",
        "connection timed out",
        "network is unreachable",
        "operation timed out",
        "couldn't connect",
    ];
    const DENIED: [&str; 6] = [
        "repository not found",
        "authentication failed",
        "403",
        "401",
        "permission denied",
        "could not read username",
    ];
    if OFFLINE.iter().any(|w| s.contains(w)) {
        Reach::Offline
    } else if DENIED.iter().any(|w| s.contains(w)) {
        Reach::NoAccess
    } else {
        Reach::Online
    }
}

/// The last line git wrote that says why, without anything after a `://` (an address may hold a
/// name).
fn why_of(err: &str) -> String {
    let line = err
        .lines()
        .rev()
        .find(|l| l.starts_with("fatal: ") || l.starts_with("error: "))
        .or_else(|| err.lines().rev().find(|l| !l.trim().is_empty()))
        .unwrap_or("git did not say why")
        .trim();
    match line.find("://") {
        Some(at) => format!("{}://…", &line[..at]),
        None => line.to_owned(),
    }
}

pub struct Copy {
    /// The folder of the copy.
    pub dir: PathBuf,
    /// The repository on GitHub: `https://github.com/<owner>/<name>.git`.
    pub url: String,
}

impl Copy {
    pub fn new(dir: PathBuf, url: impl Into<String>) -> Copy {
        Copy {
            dir,
            url: url.into(),
        }
    }

    /// Whether the copy has been made.
    pub fn exists(&self) -> bool {
        self.dir.join(".git").is_dir()
    }

    fn git(&self, at: &Path, args: &[&str], auth: &Auth) -> Result<String, Failed> {
        let mut c = Command::new("git");
        c.current_dir(at)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "never")
            .env_remove("GIT_ASKPASS")
            .env_remove("SSH_ASKPASS")
            .env_remove(TOKEN_VAR)
            .args(["-c", "core.hooksPath=", "-c", "credential.helper="])
            // A download that stalls for 30 seconds is offline.
            .args(["-c", "http.lowSpeedLimit=1", "-c", "http.lowSpeedTime=30"]);
        match auth {
            Auth::Gh(gh) => {
                let gh = gh
                    .to_string_lossy()
                    .replace('\\', "/")
                    .replace('\'', r"'\''");
                c.arg("-c")
                    .arg(format!("credential.helper=!'{gh}' auth git-credential"));
            }
            Auth::Token(token) => {
                c.arg("-c").arg(format!(
                    "credential.helper=!f() {{ echo username=x-access-token; echo \"password=${TOKEN_VAR}\"; }}; f"
                ));
                c.env(TOKEN_VAR, token.reveal());
            }
            Auth::None => {}
        }
        let out = c
            .args(args)
            .stdin(Stdio::null())
            .output()
            .map_err(|e| Failed {
                reach: Reach::Online,
                why: format!("git could not be started: {e}"),
            })?;
        if out.status.success() {
            return Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned());
        }
        let err = String::from_utf8_lossy(&out.stderr);
        Err(Failed {
            reach: reach_of(&err),
            why: why_of(&err),
        })
    }

    /// Makes the copy: cloned next to where it goes, and moved there whole, so that a clone cut
    /// short leaves nothing that looks like a copy.
    pub fn clone_from(&self, auth: &Auth) -> Result<(), Failed> {
        if self.exists() {
            return Ok(());
        }
        let parent = self.dir.parent().ok_or_else(|| Failed {
            reach: Reach::Online,
            why: "the copy has no folder to be in".into(),
        })?;
        let io = |e: std::io::Error| Failed {
            reach: Reach::Online,
            why: e.to_string(),
        };
        fs::create_dir_all(parent).map_err(io)?;
        let partial = parent.join(format!(
            "{}.partial",
            self.dir.file_name().unwrap_or_default().to_string_lossy()
        ));
        let _ = fs::remove_dir_all(&partial);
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
        );
        if let Err(e) = cloned {
            let _ = fs::remove_dir_all(&partial);
            return Err(e);
        }
        if self.dir.exists() {
            // An empty folder left from before.
            fs::remove_dir(&self.dir).map_err(io)?;
        }
        fs::rename(&partial, &self.dir).map_err(io)
    }

    /// Asks GitHub for its changes; the copy's own files stay as they are.
    pub fn fetch(&self, auth: &Auth) -> Result<(), Failed> {
        self.git(
            &self.dir,
            &[
                "fetch",
                "--no-tags",
                "--prune",
                "origin",
                "+refs/heads/main:refs/remotes/origin/main",
            ],
            auth,
        )
        .map(drop)
    }

    /// The commit the copy is at, and how many changes GitHub has that it does not; from what was
    /// last fetched, so it works offline.
    pub fn state(&self) -> Result<State, Failed> {
        let revision = self.git(&self.dir, &["rev-parse", "--verify", "HEAD"], &Auth::None)?;
        let behind = self.git(
            &self.dir,
            &["rev-list", "--count", "HEAD..refs/remotes/origin/main"],
            &Auth::None,
        )?;
        Ok(State {
            revision,
            behind: behind.parse().unwrap_or(0),
        })
    }

    /// Takes GitHub's changes, fetched before. Refused, and nothing changed, when an edit in the
    /// copy is in the way.
    pub fn update(&self) -> Result<State, Failed> {
        self.git(
            &self.dir,
            &["merge", "--ff-only", "--quiet", "refs/remotes/origin/main"],
            &Auth::None,
        )
        .map_err(|e| Failed {
            why: format!("the copy could not be brought up to date: {}", e.why),
            ..e
        })?;
        self.state()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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

    #[test]
    fn why_never_carries_an_address() {
        assert_eq!(
            why_of("remote: x\nfatal: repository 'https://sample@github.com/x/y.git/' not found\n"),
            "fatal: repository 'https://…"
        );
    }
}
