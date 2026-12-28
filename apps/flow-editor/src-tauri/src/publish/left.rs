//! The note of a publish that was started, on this computer: from just before its branch is sent
//! until GitHub says that the pull request was opened with what was reviewed. Any other end leaves
//! it there, for the person to look on GitHub and to forget it. Nothing is done by a note.
//!
//! What earlier versions of the app noted is only listed: they may go on with it themselves.

use super::agent::is_known;
use super::check::sha256;
use super::shell::{End, SHORT};
use super::{branch_of, invalid, strict, Contents, Failure, Fate, HOLDS, STARTED};
use crate::flows::{semver, ErrorKind, HostError};
use crate::layout::is_flow_id;
use crate::published::is_revision;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::json;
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

/// Held by whoever reads a note of a folder to write it anew: for a moment, or for as long as an
/// editor waits for GitHub to open a pull request.
pub fn lock(dir: &Path) -> io::Result<Lock> {
    let until = Instant::now() + SHORT + Duration::from_secs(15);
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

/// Whether a branch is one that the app names, for a version of a flow.
pub fn is_branch(branch: &str) -> bool {
    HOLDS.iter().any(|(folder, _)| {
        let rest = branch.strip_prefix(&format!("flow/{folder}-"));
        rest.and_then(|r| r.rsplit_once('-'))
            .is_some_and(|(id, version)| {
                is_flow_id(id)
                    && semver(version).is_some()
                    && branch == branch_of(folder, id, version)
            })
    })
}

/// The folder that a note is in: ours, or one of an earlier version of the app.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Place {
    Unfinished,
    /// What an earlier version sent.
    Publishes,
    /// The pull requests that it opened.
    Merges,
}

/// Why a note says nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Broken {
    Damaged,
    /// It cannot be read now. That is not damage: the next look may read it.
    Unread,
}

/// What a note holds: nothing of a flow's text, and nothing that could be sent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Note {
    pub branch: String,
    /// The file of each version that was chosen.
    pub files: Vec<String>,
    /// The commit that was reviewed.
    pub commit: String,
    /// The pull request, once GitHub said that it opened one, and not with what was reviewed.
    pub opened: Option<Opened>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Opened {
    pub pull: u64,
    pub contents: Contents,
}

impl Note {
    fn fits(&self, commit: &str) -> bool {
        let opened = self.opened.as_ref();
        self.commit == commit
            && is_branch(&self.branch)
            && !self.files.is_empty()
            && self.files.iter().all(|f| parts(f).is_some())
            && opened.is_none_or(|o| o.pull > 0 && o.contents != Contents::Reviewed)
    }
}

/// A note as the window shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Left {
    pub place: Place,
    /// The name of its file, without the end.
    pub name: String,
    pub branch: Option<String>,
    /// The file of each version in it.
    pub files: Vec<String>,
    pub pull: Option<u64>,
    /// What the pull request was opened with, when that is known not to be what was reviewed.
    pub contents: Option<Contents>,
    pub broken: Option<Broken>,
    /// The note as it was read, by its hash: only that one is forgotten.
    pub mark: Option<String>,
}

impl Left {
    /// One that nothing is known of yet.
    fn unread(place: Place, name: &str) -> Left {
        Left {
            place,
            name: name.into(),
            branch: None,
            files: vec![],
            pull: None,
            contents: None,
            broken: Some(Broken::Unread),
            mark: None,
        }
    }
}

/// Why nothing is published when nobody can say what is noted.
const UNREAD: &str = "A note can't be read right now. Try again.";

const NO_FOLDER: &str = "the app's folder on this computer can't be found or made, and nothing is \
                         published without it";

/// A note as it is, letter by letter; none when there is none.
fn text(file: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::read(file) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// The branch in a note of an earlier version, which has a form of its own.
fn old_branch(text: &[u8]) -> Option<String> {
    let all = strict::json(std::str::from_utf8(text).ok()?)?;
    let branch = all["kept"]["branch"].as_str()?;
    is_branch(branch).then(|| branch.to_owned())
}

/// Removes a file. One that is gone already is as good.
fn remove(file: &Path) -> io::Result<()> {
    match fs::remove_file(file) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// The app's folder, with the notes in one of their own; none when it was not found. Nothing is
/// published then.
#[derive(Debug, Clone, Default)]
pub struct Notes(pub Option<PathBuf>);

impl Notes {
    fn dir(&self, place: Place) -> Option<PathBuf> {
        let name = match place {
            Place::Unfinished => "unfinished",
            Place::Publishes => "publishes",
            Place::Merges => "merges",
        };
        Some(self.0.as_ref()?.join(name))
    }

    pub fn tidy(&self) {
        for dir in [Place::Unfinished, Place::Publishes].map(|p| self.dir(p)) {
            dir.iter().for_each(|dir| tidy(dir));
        }
    }

    /// The file of a note, when it can be the name of one: it may come from the window.
    fn file(&self, place: Place, name: &str) -> Option<PathBuf> {
        let fits = match place {
            Place::Merges => name.parse::<u64>().is_ok_and(|n| n.to_string() == name),
            _ => is_revision(name),
        };
        fits.then(|| Some(self.dir(place)?.join(format!("{name}.json"))))?
    }

    /// Notes what is about to be sent, or what GitHub said of it.
    pub fn keep(&self, note: &Note) -> io::Result<()> {
        let Some(file) = self.file(Place::Unfinished, &note.commit) else {
            return Err(io::Error::other(NO_FOLDER));
        };
        write(&file, &noted(note)?)
    }

    /// Removes the note of a publish that ended well.
    pub fn drop(&self, commit: &str) -> io::Result<()> {
        let file = self.file(Place::Unfinished, commit);
        file.map_or(Ok(()), |file| remove(&file))
    }

    /// Refuses a publish while any of its files is in a note, or while nobody can say what is.
    pub fn free(&self, files: &[String]) -> Result<(), HostError> {
        let ready = self
            .dir(Place::Unfinished)
            .is_some_and(|d| folder(&d).is_ok());
        if !ready {
            return Err(HostError::new(ErrorKind::Io, NO_FOLDER));
        }
        let all = self.of(Place::Unfinished);
        if all.iter().any(|l| l.broken == Some(Broken::Unread)) {
            return Err(HostError::new(ErrorKind::Io, UNREAD));
        }
        if all.iter().flat_map(|l| &l.files).any(|f| files.contains(f)) {
            return Err(HostError::new(ErrorKind::Exists, STARTED));
        }
        Ok(())
    }

    fn get(&self, place: Place, name: &str) -> Option<Left> {
        let mut left = Left::unread(place, name);
        if place == Place::Merges {
            left.pull = name.parse().ok();
        }
        let Ok(text) = text(&self.file(place, name)?) else {
            return Some(left);
        };
        let text = text?;
        left.broken = None;
        left.mark = Some(sha256(&text));
        if place != Place::Unfinished {
            left.branch = old_branch(&text);
        } else if let Some(note) = read::<Note>(&text).filter(|n| n.fits(name)) {
            left.branch = Some(note.branch);
            left.files = note.files;
            left.pull = note.opened.as_ref().map(|o| o.pull);
            left.contents = note.opened.map(|o| o.contents);
        } else {
            left.broken = Some(Broken::Damaged);
        }
        Some(left)
    }

    fn of(&self, place: Place) -> Vec<Left> {
        let Some(dir) = self.dir(place) else {
            return vec![];
        };
        let names = fs::read_dir(dir).and_then(|all| {
            let names = all.map(|e| Ok(e?.file_name()));
            names.collect::<io::Result<Vec<_>>>()
        });
        let names = match names {
            Ok(names) => names,
            Err(e) if e.kind() == io::ErrorKind::NotFound => vec![],
            // There may be any note in it.
            Err(_) => return vec![Left::unread(place, "")],
        };
        let mut all: Vec<Left> = names
            .iter()
            .filter_map(|name| self.get(place, name.to_str()?.strip_suffix(".json")?))
            .collect();
        all.sort_by(|a, b| (&a.branch, a.pull, &a.name).cmp(&(&b.branch, b.pull, &b.name)));
        all
    }

    /// Every note there is, those of earlier versions last.
    pub fn all(&self) -> Vec<Left> {
        let places = [Place::Unfinished, Place::Publishes, Place::Merges];
        places.into_iter().flat_map(|p| self.of(p)).collect()
    }

    /// Removes a note from this computer, when it still is the one that was shown. There is nothing
    /// here to reach GitHub with.
    pub fn forget(&self, place: Place, name: &str, mark: &str) -> Result<(), HostError> {
        let Some(file) = self.file(place, name) else {
            return Err(invalid("that is not the name of a note"));
        };
        let _ours = match place {
            Place::Unfinished => Some(self.sending().map_err(super::progress::failed)?),
            _ => None,
        };
        let _theirs = match place {
            Place::Unfinished => None,
            _ => Some(self.older()?),
        };
        let failed = |e: io::Error| crate::io(format!("it could not be forgotten: {e}"));
        match text(&file).map_err(failed)? {
            None => Ok(()),
            Some(text) if sha256(&text) == mark => remove(&file).map_err(failed),
            Some(_) => Err(invalid("this has changed since it was shown: look again")),
        }
    }

    /// What an earlier version of the app holds while it is open and goes on with its notes, and
    /// what it holds to write one.
    fn older(&self) -> Result<(Lock, Lock), HostError> {
        let dir = self.dir(Place::Merges).unwrap_or_default();
        match try_lock(&dir, "merges.lock").map_err(crate::io)? {
            Some(open) => Ok((open, lock(&dir).map_err(crate::io)?)),
            None => Err(HostError::new(
                ErrorKind::Busy,
                "an earlier version of the editor is open and may still use this: close it, and \
                 try again",
            )),
        }
    }

    fn word(&self, name: &str) -> Option<String> {
        fs::read_to_string(self.dir(Place::Publishes)?.join(name)).ok()
    }

    fn keep_word(&self, name: &str, word: &str) {
        if let Some(dir) = self.dir(Place::Publishes) {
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

    /// Held by the one publish that writes to GitHub, in all editors, until that has ended.
    pub fn sending(&self) -> Result<Lock, End> {
        let dir = self.dir(Place::Unfinished).ok_or(NO_FOLDER)?;
        match try_lock(&dir, "sending.lock") {
            Ok(Some(lock)) => Ok(lock),
            Ok(None) => Err(Failure {
                message: "another editor window is publishing now: try again when it is done"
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_the_branches_that_the_app_names() {
        for good in ["flow/lite-sample-pack-1.1.0", "flow/local-sample.one-1.0.1"] {
            assert!(is_branch(good), "{good}");
        }
        for bad in [
            "main",
            "flow/lite-1.1.0",
            "flow/other-sample-1.1.0",
            "flow/lite-sample-1.1",
            "flow/lite-sample pack-1.1.0",
            "flow/lite-a&q=b-1.1.0",
            "flow/lite-../x-1.1.0",
        ] {
            assert!(!is_branch(bad), "{bad}");
        }
    }
}
