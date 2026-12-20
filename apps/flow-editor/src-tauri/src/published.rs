//! What is published: every file on the checkout's `origin/main`, as it was last fetched. Read
//! with git, with fixed arguments and no shell. Nothing is fetched, and nothing is changed.

use std::collections::HashSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const MAIN: &str = "refs/remotes/origin/main";
/// A git that takes longer is waiting for something it will not get here.
const TIME: Duration = Duration::from_secs(10);
/// The most output read: enough for a hundred thousand files.
const OUTPUT: u64 = 16 * 1024 * 1024;

/// The files under `folders` on origin/main, by their path from the root with `/`. When that
/// cannot be known, the reason: it never means that nothing is published.
pub fn files(root: &Path, folders: &[&Path]) -> Result<HashSet<String>, String> {
    let inside = git(root, &["rev-parse", "--show-prefix"])
        .map_err(|e| format!("{} cannot be read with git: {e}", plain(root).display()))?;
    if !inside.trim().is_empty() {
        return Err(format!(
            "{} is a folder inside another repository, not a git checkout itself",
            plain(root).display()
        ));
    }
    let folders: Vec<String> = folders.iter().map(|f| format!("{}/", slashed(f))).collect();
    let mut args = vec!["ls-tree", "-r", "-z", "--name-only", MAIN, "--"];
    args.extend(folders.iter().map(String::as_str));
    let listed = git(root, &args)
        .map_err(|e| format!("git cannot read origin/main of this checkout: {e}"))?;
    Ok(listed
        .split('\0')
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect())
}

/// A relative path with `/` between its parts, as git and the page write it.
pub fn slashed(path: &Path) -> String {
    let parts: Vec<_> = path.iter().map(|s| s.to_string_lossy()).collect();
    parts.join("/")
}

/// The path without the `\\?\` Windows puts before a canonical one, which git does not take.
fn plain(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => match text.strip_prefix(r"\\?\UNC\") {
            Some(share) => PathBuf::from(format!(r"\\{share}")),
            None => path.to_path_buf(),
        },
    }
}

fn git(root: &Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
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
        .env("GIT_NO_LAZY_FETCH", "1")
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
    let out = drain(child.stdout.take());
    let err = drain(child.stderr.take());
    let end = Instant::now() + TIME;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < end => std::thread::sleep(Duration::from_millis(5)),
            other => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(match other {
                    Err(e) => e.to_string(),
                    _ => format!("git did not answer in {} seconds", TIME.as_secs()),
                });
            }
        }
    };
    let late = "git's answer did not end".to_owned();
    let out = out.recv_timeout(TIME).map_err(|_| late.clone())?;
    if !status.success() {
        let err = err.recv_timeout(TIME).map_err(|_| late)?;
        let said = String::from_utf8_lossy(&err);
        let line = said.lines().find(|l| !l.trim().is_empty());
        return Err(line.unwrap_or("git failed").trim().to_owned());
    }
    if out.len() as u64 > OUTPUT {
        return Err("git lists more files than a flows checkout has".to_owned());
    }
    String::from_utf8(out).map_err(|_| "git lists a file whose name is not UTF-8".to_owned())
}

/// Reads a pipe to its end, or to just over [`OUTPUT`], while the process runs: a full pipe would
/// stop it.
fn drain(pipe: Option<impl Read + Send + 'static>) -> std::sync::mpsc::Receiver<Vec<u8>> {
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = vec![];
        if let Some(pipe) = pipe {
            let _ = pipe.take(OUTPUT + 1).read_to_end(&mut bytes);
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
}
