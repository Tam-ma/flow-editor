//! What is published: every file on the checkout's `origin/main`, as it was last fetched, and its
//! text there. Read with git, with fixed arguments and no shell. Nothing is fetched, nothing is
//! changed, and nothing the checkout's own config names is run.

use std::collections::HashSet;
use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const MAIN: &str = "refs/remotes/origin/main^{commit}";
/// The most of a list that is read: enough for a hundred thousand files.
const LIST: u64 = 16 * 1024 * 1024;
/// The most of a file that is read: what a file here may hold.
pub const TEXT: u64 = crate::flows::LIMIT;

/// The git to ask, and how long it may take.
struct Git {
    program: OsString,
    time: Duration,
}

impl Default for Git {
    fn default() -> Self {
        Git {
            program: "git".into(),
            // One that takes longer is waiting for something it will not get here.
            time: Duration::from_secs(10),
        }
    }
}

/// The commit origin/main is at. When that cannot be known, the reason: it never means that
/// nothing is published.
pub fn revision(root: &Path) -> Result<String, String> {
    revision_by(&Git::default(), root)
}

fn revision_by(git: &Git, root: &Path) -> Result<String, String> {
    let inside = git
        .text(root, &["rev-parse", "--show-prefix"])
        .map_err(|e| format!("{} cannot be read with git: {e}", plain(root).display()))?;
    if !inside.trim().is_empty() {
        return Err(format!(
            "{} is a folder inside another repository, not a git checkout itself",
            plain(root).display()
        ));
    }
    let at = git
        .text(root, &["rev-parse", "--verify", MAIN])
        .map_err(|e| format!("git cannot read origin/main of this checkout: {e}"))?;
    let at = at.trim();
    if is_revision(at) {
        Ok(at.to_owned())
    } else {
        Err("git does not say which commit origin/main is at".to_owned())
    }
}

/// A commit's full name, SHA-1 or SHA-256: never an option, or a name that may move.
pub fn is_revision(s: &str) -> bool {
    matches!(s.len(), 40 | 64)
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The files under `folders` at a commit, by their path from the root with `/`.
pub fn files(root: &Path, revision: &str, folders: &[&Path]) -> Result<HashSet<String>, String> {
    // With no folder named, git would list every file.
    if folders.is_empty() {
        return Ok(HashSet::new());
    }
    let folders: Vec<String> = folders.iter().map(|f| format!("{}/", slashed(f))).collect();
    let mut args = vec!["ls-tree", "-r", "-z", "--name-only", revision, "--"];
    args.extend(folders.iter().map(String::as_str));
    let listed = Git::default()
        .text(root, &args)
        .map_err(|e| format!("git cannot read origin/main of this checkout: {e}"))?;
    Ok(listed
        .split('\0')
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect())
}

/// A file's text at a commit, byte for byte: `cat-file` applies no filter and no textconv.
pub fn text(root: &Path, revision: &str, file: &str) -> Result<String, String> {
    let name = format!("{revision}:{file}");
    let bytes = Git::default().run(root, &["cat-file", "blob", &name], TEXT)?;
    let bytes = bytes.ok_or("it is larger than 4 MiB")?;
    String::from_utf8(bytes).map_err(|_| "it is not UTF-8 text".to_owned())
}

/// A relative path with `/` between its parts, as git and the page write it.
pub fn slashed(path: &Path) -> String {
    let parts: Vec<_> = path.iter().map(|s| s.to_string_lossy()).collect();
    parts.join("/")
}

/// The path without the `\\?\` Windows puts before a canonical one, which git does not take.
pub(crate) fn plain(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => match text.strip_prefix(r"\\?\UNC\") {
            Some(share) => PathBuf::from(format!(r"\\{share}")),
            None => path.to_path_buf(),
        },
    }
}

impl Git {
    /// A short answer, or a list of files.
    fn text(&self, root: &Path, args: &[&str]) -> Result<String, String> {
        let bytes = self
            .run(root, args, LIST)?
            .ok_or("git lists more files than a flows checkout has")?;
        String::from_utf8(bytes).map_err(|_| "git lists a file whose name is not UTF-8".to_owned())
    }

    /// What git answers; none when that is more than `most` bytes.
    fn run(&self, root: &Path, args: &[&str], most: u64) -> Result<Option<Vec<u8>>, String> {
        let mut cmd = Command::new(&self.program);
        cmd.args(["--no-pager", "--no-replace-objects", "--literal-pathspecs"])
            .args(["-c", "core.fsmonitor=false"])
            .args(args)
            .current_dir(plain(root))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // What started the app must not choose another repository, or make git write somewhere.
        for (name, _) in std::env::vars_os() {
            if name.to_string_lossy().to_uppercase().starts_with("GIT_") {
                cmd.env_remove(name);
            }
        }
        cmd.env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_TERMINAL_PROMPT", "0")
            // A partial clone fetches what it lacks, with programs its config names. An older git
            // does not know the first of these; no protocol is called "none".
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_ALLOW_PROTOCOL", "none")
            .env("LC_ALL", "C");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd.spawn().map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "git is not installed".to_owned()
            } else {
                format!("git does not start: {e}")
            }
        })?;
        let out = drain(child.stdout.take(), most);
        let err = drain(child.stderr.take(), LIST);
        let end = Instant::now() + self.time;
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) if Instant::now() < end => std::thread::sleep(Duration::from_millis(5)),
                other => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(match other {
                        Err(e) => e.to_string(),
                        _ => format!("git did not answer in {} seconds", self.time.as_secs()),
                    });
                }
            }
        };
        let late = "git's answer did not end".to_owned();
        let out = out.recv_timeout(self.time).map_err(|_| late.clone())?;
        // Cut off, it may have failed to write the rest.
        if out.len() as u64 > most {
            return Ok(None);
        }
        if !status.success() {
            let err = err.recv_timeout(self.time).map_err(|_| late)?;
            let said = String::from_utf8_lossy(&err);
            let line = said.lines().find(|l| !l.trim().is_empty());
            return Err(line.unwrap_or("git failed").trim().to_owned());
        }
        Ok(Some(out))
    }
}

/// Reads a pipe to its end, or to just over `most`, while the process runs: a full pipe would
/// stop it.
fn drain(
    pipe: Option<impl Read + Send + 'static>,
    most: u64,
) -> std::sync::mpsc::Receiver<Vec<u8>> {
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = vec![];
        if let Some(pipe) = pipe {
            let _ = pipe.take(most + 1).read_to_end(&mut bytes);
        }
        let _ = send.send(bytes);
    });
    receive
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gives_git_paths_it_takes() {
        for (path, want) in [
            (r"\\?\C:\src\flows", r"C:\src\flows"),
            (r"\\?\UNC\server\share\flows", r"\\server\share\flows"),
            ("/src/flows", "/src/flows"),
        ] {
            assert_eq!(plain(Path::new(path)), PathBuf::from(want));
        }
        let nested: PathBuf = ["tiers", "lite"].iter().collect();
        assert_eq!(slashed(&nested), "tiers/lite");
    }

    #[test]
    fn names_a_commit_only_in_full() {
        assert!(is_revision(&"0a".repeat(20)));
        assert!(is_revision(&"0a".repeat(32)));
        for bad in ["", "HEAD", "--all", &"0A".repeat(20), &"0a".repeat(19)] {
            assert!(!is_revision(bad), "{bad}");
        }
    }

    /// A program that answers nothing for a long time.
    fn sleeper(dir: &Path) -> PathBuf {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let path = dir.join("git");
            std::fs::write(&path, "#!/bin/sh\nexec sleep 20\n").unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        }
        #[cfg(windows)]
        {
            let path = dir.join("git.cmd");
            std::fs::write(&path, "@ping -n 20 127.0.0.1 >nul\r\n").unwrap();
            path
        }
    }

    #[test]
    fn gives_up_on_a_git_that_hangs_or_is_not_there() {
        let dir = std::env::temp_dir().join(format!("flow-editor-git-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let start = Instant::now();
        let git = Git {
            program: sleeper(&dir).into(),
            time: Duration::from_secs(1),
        };
        let e = revision_by(&git, &dir).unwrap_err();
        assert!(e.contains("git did not answer in 1 seconds"), "{e}");
        assert!(start.elapsed() < Duration::from_secs(10));
        let git = Git {
            program: dir.join("nowhere").into(),
            ..git
        };
        let e = revision_by(&git, &dir).unwrap_err();
        assert!(e.contains("git is not installed"), "{e}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
