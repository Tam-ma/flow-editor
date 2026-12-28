//! What a publish may leave in the flows repository: a branch without a pull request. It is noted
//! on this computer from just before the push until the pull request is open and noted in its turn,
//! or the branch is gone, so that the next look finds it, also after a crash.
//!
//! A note is written whole or not at all, and read back with every part of it checked: one that is
//! damaged, or from another version of the app, is named to the person and not acted on.

use super::agent::is_known;
use super::block::Block;
use super::review::FileHash;
use super::shell::End;
use super::{branch_of, strict, Failure, Fate, Plan, HOLDS};
use crate::flows::semver;
use crate::layout::is_flow_id;
use crate::published::is_revision;
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::json;
use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

/// Makes a folder that only this user can read, when it is not there.
pub fn folder(dir: &Path) -> io::Result<()> {
    if let Some(up) = dir.parent() {
        fs::create_dir_all(up)?;
    }
    match crate::runner::make_private(dir) {
        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => Err(e),
        _ => Ok(()),
    }
}

/// Writes a note, whole or not at all, in a folder that only this user can read. It is on the disk
/// when this returns. Two that write the same one at once do not mix theirs.
pub fn write(file: &Path, text: &[u8]) -> io::Result<()> {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    let dir = file.parent().unwrap_or(Path::new("."));
    folder(dir)?;
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let count = COUNT.fetch_add(1, Ordering::Relaxed);
    let next = dir.join(format!(".{name}.{}-{count}.next", std::process::id()));
    let done = (|| {
        let mut to = fs::File::create_new(&next)?;
        io::Write::write_all(&mut to, text)?;
        to.sync_all()?;
        drop(to);
        // Windows refuses for as long as somebody reads the one that is there.
        let mut tries = if cfg!(windows) { 50 } else { 0 };
        while let Err(e) = fs::rename(&next, file) {
            if tries == 0 || e.kind() != io::ErrorKind::PermissionDenied {
                return Err(e);
            }
            tries -= 1;
            std::thread::sleep(Duration::from_millis(10));
        }
        #[cfg(unix)]
        fs::File::open(dir)?.sync_all()?;
        Ok(())
    })();
    if done.is_err() {
        let _ = fs::remove_file(&next);
    }
    done
}

/// A file that is locked for as long as this is there, also for other programs. The system lets go
/// of it when the editor ends in any way.
pub struct Lock(fs::File);

impl Drop for Lock {
    fn drop(&mut self) {
        // A program that is just being started may have the file open for a moment longer.
        let _ = self.0.unlock();
    }
}

pub fn try_lock(dir: &Path, name: &str) -> io::Result<Option<Lock>> {
    folder(dir)?;
    let mut how = fs::File::options();
    let file = how.create(true).truncate(false).write(true);
    let file = file.open(dir.join(name))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(Lock(file))),
        Err(fs::TryLockError::WouldBlock) => Ok(None),
        Err(fs::TryLockError::Error(e)) => Err(e),
    }
}

/// Held by whoever reads a note of a folder to write it anew: for a moment.
pub fn lock(dir: &Path) -> io::Result<Lock> {
    let until = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(lock) = try_lock(dir, "notes.lock")? {
            return Ok(lock);
        }
        if Instant::now() > until {
            return Err(io::Error::other(
                "another editor does not let go of the notes",
            ));
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// Removes what a crash left half written.
pub fn tidy(dir: &Path) {
    let old = |e: &fs::DirEntry| {
        let at = e.metadata().and_then(|m| m.modified()).ok();
        let age = at.and_then(|at| at.elapsed().ok());
        e.path().extension().is_some_and(|x| x == "next")
            && age.is_some_and(|a| a > Duration::from_secs(3600))
    };
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        if old(&e) {
            let _ = fs::remove_file(e.path());
        }
    }
}

/// The form the notes are in. Another one is not read.
const FORMAT: u32 = 1;

pub fn noted<T: Serialize>(kept: &T) -> io::Result<Vec<u8>> {
    Ok(serde_json::to_vec(
        &json!({ "format": FORMAT, "kept": kept }),
    )?)
}

/// What a note holds, when it is in the form of this app to the last name: nothing left out,
/// nothing more, nothing twice.
pub fn read<T: Serialize + DeserializeOwned>(text: &[u8]) -> Option<T> {
    let all = strict::json(std::str::from_utf8(text).ok()?)?;
    let kept: T = serde_json::from_value(all.get("kept")?.clone()).ok()?;
    let same = json!({ "format": FORMAT, "kept": serde_json::to_value(&kept).ok()? });
    (all == same).then_some(kept)
}

pub fn is_hash(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The folder, the flow and the version in a file's path.
pub(super) fn parts(path: &str) -> Option<(&str, &str, &str)> {
    let (dir, name) = path.rsplit_once('/')?;
    let (folder, id) = dir.rsplit_once('/')?;
    let version = name.strip_suffix(".json")?;
    let fine = folder
        .split('/')
        .all(|p| !matches!(p, "" | "." | "..") && !p.contains(['\\', ':']));
    (fine && is_flow_id(id) && semver(version).is_some()).then_some((dir, id, version))
}

/// Whether these say, together, what was published: each file with its folder of `flows.json` and
/// the version before it, on the branch that has the name of the first.
pub fn fits(
    branch: &str,
    folders: &[String],
    files: &[FileHash],
    before: &[Option<FileHash>],
) -> bool {
    let known = |f: &String| HOLDS.iter().any(|(name, _)| name == f);
    let paths: BTreeSet<&str> = files.iter().map(|f| &*f.path).collect();
    if files.is_empty() || paths.len() != files.len() || !folders.iter().all(known) {
        return false;
    }
    if (folders.len(), before.len()) != (files.len(), files.len()) {
        return false;
    }
    let first = parts(&files[0].path);
    if !first.is_some_and(|(_, id, version)| branch == branch_of(&folders[0], id, version)) {
        return false;
    }
    files.iter().zip(before).all(|(file, before)| {
        let Some((dir, _, version)) = parts(&file.path) else {
            return false;
        };
        let earlier = before.as_ref().is_none_or(|b| {
            is_hash(&b.sha256)
                && parts(&b.path).is_some_and(|(d, _, v)| d == dir && semver(v) < semver(version))
        });
        is_hash(&file.sha256) && earlier
    })
}

/// Why nothing is done with a note.
pub const BROKEN: &str =
    "what was noted of it on this computer is damaged, or from another version of the app";

/// Whether a note says all that a publish is, as it was said yes to.
fn is_whole(plan: &Plan, commit: &str) -> bool {
    let review = &plan.review;
    let paths = review.files.iter().map(|f| &f.path);
    let Some(block) = Block::read(&plan.body) else {
        return false;
    };
    let says = |s: &Option<String>| s.as_deref().is_some_and(|s| !s.trim().is_empty());
    let reviewed = review.agent.as_deref().is_some_and(is_known)
        && says(&review.name)
        && says(&review.model)
        && review.history.is_none();
    plan.broken.is_none()
        && plan.commit == commit
        && is_revision(commit)
        && !plan.account.is_empty()
        && !plan.title.is_empty()
        && plan.files.iter().eq(paths)
        && fits(&plan.branch, &plan.folders, &review.files, &plan.before)
        && reviewed
        && block.ends(review)
}

/// The folder of the notes; none in a publish that keeps none.
#[derive(Debug, Clone, Default)]
pub struct Notes(pub Option<PathBuf>);

impl Notes {
    fn file(&self, commit: &str) -> Option<PathBuf> {
        Some(self.0.as_ref()?.join(format!("{commit}.json")))
    }

    /// Notes what is about to be sent. It may hold text of the flows, so only this user can read it.
    pub fn keep(&self, plan: &Plan) -> io::Result<()> {
        let Some(file) = self.file(&plan.commit) else {
            return Ok(());
        };
        let text = noted(plan)?;
        if !read::<Plan>(&text).is_some_and(|p| is_whole(&p, &plan.commit)) {
            return Err(io::Error::other("it could not be read again"));
        }
        write(&file, &text)
    }

    fn word(&self, name: &str) -> Option<String> {
        fs::read_to_string(self.0.as_ref()?.join(name)).ok()
    }

    fn keep_word(&self, name: &str, word: &str) {
        if let Some(dir) = &self.0 {
            // Nothing that is sent hangs on it.
            let _ = write(&dir.join(name), word.as_bytes());
        }
    }

    /// The account that the last publish was sent with.
    pub fn account(&self) -> Option<String> {
        self.word("account")
    }

    pub fn signed(&self, account: &str) {
        self.keep_word("account", account);
    }

    /// The agent that the person chose to review with.
    pub fn agent(&self) -> Option<String> {
        self.word("agent").filter(|a| is_known(a))
    }

    pub fn chose(&self, agent: &str) {
        self.keep_word("agent", agent);
    }

    /// Held by the one publish that writes to GitHub, or clears up there, in all editors: until that
    /// has ended. The notes are read again once it is held.
    pub fn sending(&self) -> Result<Option<Lock>, End> {
        let Some(dir) = &self.0 else {
            return Ok(None);
        };
        match try_lock(dir, "sending.lock") {
            Ok(Some(lock)) => Ok(Some(lock)),
            Ok(None) => Err(Failure {
                message: "another editor window is publishing now: nothing was sent from here"
                    .into(),
                fate: Fate::Busy,
                ..Failure::default()
            }
            .into()),
            Err(e) => {
                Err(format!("nothing was sent, because it could not be noted here: {e}").into())
            }
        }
    }

    pub fn drop(&self, commit: &str) {
        if let Some(file) = self.file(commit) {
            let _ = fs::remove_file(file);
        }
    }

    /// All of them. One that is not whole says so, and has only the commit in its name.
    pub fn all(&self) -> Vec<Plan> {
        let files = self.0.iter().filter_map(|dir| fs::read_dir(dir).ok());
        let of = |e: fs::DirEntry| -> Option<Plan> {
            let path = e.path();
            let commit = path
                .file_name()?
                .to_str()?
                .strip_suffix(".json")?
                .to_owned();
            let text = match fs::read(&path) {
                // It was finished meanwhile.
                Err(e) if e.kind() == io::ErrorKind::NotFound => return None,
                text => text.unwrap_or_default(),
            };
            let plan = read::<Plan>(&text).filter(|p| is_whole(p, &commit));
            Some(plan.unwrap_or_else(|| Plan {
                commit,
                broken: Some(BROKEN.into()),
                ..Plan::default()
            }))
        };
        let mut all: Vec<Plan> = files.flatten().flatten().filter_map(of).collect();
        all.sort_by(|a, b| (&a.branch, &a.commit).cmp(&(&b.branch, &b.commit)));
        all
    }
}
