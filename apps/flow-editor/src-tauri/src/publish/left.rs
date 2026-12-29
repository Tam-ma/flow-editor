//! The note of a publish that was started, on this computer: from just before its branch is sent
//! until GitHub says that the pull request was opened with what was reviewed. Any other end leaves
//! it there, for the person to look on GitHub and to forget it. Nothing is done by a note.
//!
//! What earlier versions of the app noted is only listed: they may go on with it themselves.

use super::agent::is_known;
use super::check::sha256;
use super::shell::End;
use super::{branch_of, invalid, strict, Contents, Failure, Fate, HOLDS, STARTED};
use crate::flows::{self, semver, ErrorKind, HostError, LIMIT};
use crate::layout::{is_flow_id, is_id_in};
use crate::published::is_revision;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

/// Makes a folder that only this user can read, when it is not there. One that is only a link to a
/// folder is not used.
pub fn folder(dir: &Path) -> io::Result<()> {
    if let Some(up) = dir.parent() {
        fs::create_dir_all(up)?;
    }
    match crate::runner::make_private(dir) {
        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => Err(e),
        _ if is_in_the_way(dir) => Err(io::Error::other("what is in its place is no folder")),
        _ => Ok(()),
    }
}

/// Why a note is not known to be kept.
#[derive(Debug)]
pub enum Unkept {
    /// It was not written: what was there before still is.
    Unwritten(io::Error),
    /// It is there and can be read. Only nobody can say whether it still is after the computer
    /// went off without a word.
    Unsure(io::Error),
    /// It is there and can be read, and so is a copy of the one that it replaced, which could not be
    /// removed. `unsure` as above.
    Copied { why: io::Error, unsure: bool },
}

impl From<io::Error> for Unkept {
    fn from(e: io::Error) -> Self {
        Unkept::Unwritten(e)
    }
}

/// The same for the window: why the note on this computer is not as it should be.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Unnoted {
    pub why: String,
    /// It is as it should be, and may only not last.
    pub unsure: bool,
    /// Nobody can say whether it is: it could not be read.
    pub unread: bool,
    /// It is as it should be, and an older copy of it is still there.
    pub copied: bool,
}

/// Why a note, or their folder, could not be read, which says nothing of what is there.
#[derive(Debug)]
struct Unread(String);

impl std::fmt::Display for Unread {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Unread {}

fn unread(e: impl std::fmt::Display) -> io::Error {
    io::Error::other(Unread(e.to_string()))
}

impl<E: Into<Unkept>> From<E> for Unnoted {
    fn from(e: E) -> Self {
        let (e, unsure, copied) = match e.into() {
            Unkept::Unwritten(e) => (e, false, false),
            Unkept::Unsure(e) => (e, true, false),
            Unkept::Copied { why, unsure } => (why, unsure, true),
        };
        Unnoted {
            why: e.to_string(),
            unsure,
            unread: !copied && e.get_ref().is_some_and(|e| e.is::<Unread>()),
            copied,
        }
    }
}

/// Writes a file, whole or not at all, in a folder that only this user can read. It is on the disk
/// when this returns well. `install` gives the written one its name.
fn write<E: Into<Unkept>>(
    file: &Path,
    text: &[u8],
    install: impl FnOnce(&Path) -> Result<(), E>,
) -> Result<(), Unkept> {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    let dir = file.parent().unwrap_or(Path::new("."));
    folder(dir)?;
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let count = COUNT.fetch_add(1, Ordering::Relaxed);
    let next = dir.join(format!(".{name}.{}-{count}.next", std::process::id()));
    let done = (|| -> Result<(), Unkept> {
        let mut to = fs::File::create_new(&next)?;
        io::Write::write_all(&mut to, text)?;
        to.sync_all()?;
        drop(to);
        install(&next).map_err(E::into)
    })();
    // Where a file can't be renamed as a new one, it has both names now.
    let _ = fs::remove_file(&next);
    let copied = match done {
        Err(Unkept::Copied { why, .. }) => Some(why),
        done => done.map(|()| None)?,
    };
    // From here on it is the new one that is read, whatever goes wrong.
    #[cfg(unix)]
    let synced = fs::File::open(dir).and_then(|dir| dir.sync_all());
    #[cfg(not(unix))]
    let synced = io::Result::Ok(());
    match copied {
        Some(why) => Err(Unkept::Copied {
            why,
            unsure: synced.is_err(),
        }),
        None => synced.map_err(Unkept::Unsure),
    }
}

/// Gives a file its name in place of the one that has it.
fn write_over(next: &Path, file: &Path) -> io::Result<()> {
    // Windows refuses for as long as somebody reads the one that is there.
    let mut tries = if cfg!(windows) { 50 } else { 0 };
    while let Err(e) = fs::rename(next, file) {
        if tries == 0 || e.kind() != io::ErrorKind::PermissionDenied {
            return Err(e);
        }
        tries -= 1;
        std::thread::sleep(Duration::from_millis(10));
    }
    Ok(())
}

/// Gives a note its name when nothing has it, also when something else took it just before.
fn put_new(next: &Path, file: &Path) -> io::Result<()> {
    flows::rename_new(next, file).map_err(|e| match e.kind() {
        io::ErrorKind::AlreadyExists => io::Error::other(CHANGED),
        _ => e,
    })
}

/// Puts a note in place of the one that is meant, which goes only once the new one is there. When
/// anything else has or takes the name, that keeps it, and nothing is removed.
fn put_instead(
    next: &Path,
    file: &Path,
    is_meant: impl FnOnce(&Path) -> io::Result<bool>,
) -> Result<(), Unkept> {
    let mut is_put = false;
    let put = |held: &Path| {
        if is_meant(held)? {
            put_new(next, file)?;
            is_put = true;
        }
        Ok(is_put)
    };
    match take(file, put) {
        // Only the old one could not be removed.
        Err(why) if is_put => Err(Unkept::Copied { why, unsure: false }),
        Err(e) => Err(e.into()),
        // It went away meanwhile.
        Ok(None) => Ok(put_new(next, file)?),
        Ok(Some(true)) => Ok(()),
        Ok(Some(false)) => Err(io::Error::other(CHANGED).into()),
    }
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

/// Whether anything has this name, also a link that leads nowhere.
pub fn is_there(file: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(file) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

/// Opens the file of a lock, which is made when it is not there. Anything else with its name is not
/// opened: a pipe is waited for until somebody opens its other end.
fn lock_file(dir: &Path, name: &str) -> io::Result<fs::File> {
    folder(dir)?;
    let file = dir.join(name);
    match fs::symlink_metadata(&file) {
        Ok(about) if !about.is_file() => {
            return Err(io::Error::other(format!(
                "{name} in the app's folder can't be used, for it is no ordinary file"
            )))
        }
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    let mut how = fs::File::options();
    how.create(true).truncate(false).write(true).open(file)
}

pub fn try_lock(dir: &Path, name: &str) -> io::Result<Option<Lock>> {
    let file = lock_file(dir, name)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(Lock(file))),
        Err(fs::TryLockError::WouldBlock) => Ok(None),
        Err(fs::TryLockError::Error(e)) => Err(e),
    }
}

/// Held by whoever changes a note of an earlier version, for a moment. Such a version holds it as
/// well.
pub fn lock(dir: &Path) -> io::Result<Lock> {
    let until = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(lock) = try_lock(dir, "notes.lock")? {
            return Ok(lock);
        }
        if Instant::now() > until {
            return Err(io::Error::other(
                "the notes are in use, and that does not end",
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

/// The note of a publish as it is written: with a hash of all it says, so that a change of any part
/// of it is seen.
fn summed(note: &Note) -> io::Result<serde_json::Value> {
    let kept = serde_json::to_value(note)?;
    let sum = sha256(kept.to_string().as_bytes());
    Ok(json!({ "format": FORMAT, "kept": kept, "sha256": sum }))
}

fn written(note: &Note) -> io::Result<Vec<u8>> {
    Ok(summed(note)?.to_string().into_bytes())
}

fn read_note(text: &[u8]) -> Option<Note> {
    let all = strict::json(std::str::from_utf8(text).ok()?)?;
    let note: Note = serde_json::from_value(all.get("kept")?.clone()).ok()?;
    (all == summed(&note).ok()?).then_some(note)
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
    /// What is there can never be read as one: it is no file, or too large, or its name is not the
    /// name of one; or it is where the folder of the notes belongs, and is no folder.
    NoNote,
}

/// Why a note may be of a publish that goes on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Busy {
    /// The notes are in use, by an editor that is publishing or for something else.
    InUse,
    /// Nobody can say whether one is: the lock cannot be used.
    Unknown,
}

/// A version of a flow by what it is, wherever its file is: a source's folder may be moved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Version {
    /// The source, by its name in `flows.json`.
    pub folder: String,
    pub id: String,
    pub version: String,
}

impl Version {
    pub fn branch(&self) -> String {
        branch_of(&self.folder, &self.id, &self.version)
    }

    fn fits(&self) -> bool {
        HOLDS.iter().any(|(name, _)| *name == self.folder)
            && is_id_in(&self.folder, &self.id)
            && semver(&self.version).is_some()
    }
}

/// Why GitHub opened no pull request, when that is known.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Never {
    Refused,
    /// It ended before GitHub was asked for one.
    Unasked,
}

/// Whether this can be the number of a publish.
pub fn is_number(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64
}

/// What a note holds: nothing of a flow's text, and nothing that could be sent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Note {
    /// The number of the publish it is of, which the window made: two may have the same commit.
    pub publish: String,
    pub branch: String,
    /// Each version that was chosen. The first gives the branch its name.
    pub versions: Vec<Version>,
    /// The commit that was reviewed.
    pub commit: String,
    pub never: Option<Never>,
    /// The pull request, once GitHub said that it opened one, and not with what was reviewed.
    pub opened: Option<Opened>,
    /// The branch was seen with another commit than the reviewed one after it was sent: somebody
    /// changed it. Left out when it was not, as in the notes that say nothing of it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub changed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Opened {
    pub pull: u64,
    pub contents: Contents,
    /// GitHub did not name the account that was said yes to: it named another one, or none.
    pub stranger: bool,
}

impl Note {
    fn fits(&self, commit: &str) -> bool {
        let opened = self.opened.as_ref();
        let first = self.versions.first();
        let mut each = self.versions.iter().enumerate();
        self.commit == commit
            && is_number(&self.publish)
            && first.is_some_and(|v| v.branch() == self.branch)
            && each.all(|(i, v)| v.fits() && !self.versions[..i].contains(v))
            && (!self.changed || self.never == Some(Never::Unasked))
            && opened.is_none_or(|o| {
                let good = o.contents == Contents::Reviewed && !o.stranger;
                o.pull > 0 && !good && self.never.is_none()
            })
    }
}

/// A note as the window shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Left {
    pub place: Place,
    /// The name of its file byte by byte, for two that look alike; none of the whole folder.
    pub id: String,
    /// The number of the publish it is of, when it says one: a file's name is only of its commit.
    pub publish: Option<String>,
    /// The name of its file, without the end, as it is shown.
    pub name: String,
    pub branch: Option<String>,
    pub versions: Vec<Version>,
    pub never: Option<Never>,
    pub pull: Option<u64>,
    /// What the pull request was opened with, when GitHub opened one.
    pub contents: Option<Contents>,
    /// GitHub did not name the account that was said yes to.
    pub stranger: bool,
    /// Somebody changed the branch after it was sent.
    pub changed: bool,
    pub broken: Option<Broken>,
    /// Where that is which the person has to look at, when it is no note or cannot be read, or when
    /// the lock cannot be used: for the window, and nowhere else. It is only shown, so it may be no exact path.
    pub path: Option<String>,
    /// The notes are in use, and nothing is known of how this one ended: it may go on. Or the lock
    /// can't be used, whatever is known of this one: it can't be forgotten then.
    pub busy: Option<Busy>,
    /// The note as it was read, by its hash: only that one is forgotten.
    pub mark: Option<String>,
}

impl Left {
    /// One that nothing is known of yet.
    fn unread(place: Place, entry: &OsStr) -> Left {
        let bytes = entry.as_encoded_bytes().iter();
        Left {
            place,
            id: bytes.map(|b| format!("{b:02x}")).collect(),
            name: shown(entry),
            publish: None,
            branch: None,
            versions: vec![],
            never: None,
            pull: None,
            contents: None,
            stranger: false,
            changed: false,
            broken: Some(Broken::Unread),
            path: None,
            busy: None,
            mark: None,
        }
    }

    /// Whether it is the file of one that is just removed or replaced, or was when a crash came.
    fn is_held(&self) -> bool {
        let file = self.path.as_ref().and_then(|p| Path::new(p).file_name());
        file.and_then(held_name).is_some()
    }
}

/// Held by the one publish that writes to GitHub.
const SENDING: &str = "sending.lock";

/// Why nothing is published when nobody can say what is noted.
const UNREAD: &str = "A note can't be read right now. Try again.";

const DAMAGED: &str = "The note of a publish is damaged, and nothing is published before it is \
                       forgotten.";

const NO_NOTE: &str = "Something in the app's folder has the name of a note, or of a folder of \
                       notes, and can't be read as one. Nothing is published before it is moved \
                       away.";

const CHANGED: &str = "the note was changed since it was written, so it stays as it is";

/// In place of the name of an account that is not known.
const NOBODY_KNOWS: &str = "an account whose name can't be read on this computer";

const NO_FOLDER: &str = "the app's folder on this computer can't be found or made, and nothing is \
                         published without it";

/// Whether an ordinary file is there. A link is none, wherever it leads, and is not followed.
fn is_ordinary(file: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(file) {
        Ok(about) if about.is_file() => Ok(true),
        Ok(_) => Err(io::Error::other("it is no ordinary file")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(unread(e)),
    }
}

/// A note as it is, letter by letter; none when there is none. What is no ordinary file, or too
/// large for a note, cannot be read.
fn text(file: &Path) -> io::Result<Option<Vec<u8>>> {
    if !is_ordinary(file)? {
        return Ok(None);
    }
    match flows::read_bytes(file, file, LIMIT) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind == ErrorKind::Missing => Ok(None),
        Err(e) if is_no_note(file) => Err(io::Error::other(e.message)),
        Err(e) => Err(unread(e.message)),
    }
}

/// The hash of an ordinary file of any size; none when there is none.
fn mark(file: &Path) -> io::Result<Option<String>> {
    if !is_ordinary(file)? {
        return Ok(None);
    }
    let mut from = fs::File::open(file)?;
    let (mut hash, mut part) = (Sha256::new(), vec![0; 64 * 1024]);
    loop {
        match io::Read::read(&mut from, &mut part)? {
            0 => break,
            n => hash.update(&part[..n]),
        }
    }
    let hash = hash.finalize();
    Ok(Some(hash.iter().map(|b| format!("{b:02x}")).collect()))
}

/// The branch in a note of an earlier version, which has a form of its own.
fn old_branch(text: &[u8]) -> Option<String> {
    let all = strict::json(std::str::from_utf8(text).ok()?)?;
    let branch = all["kept"]["branch"].as_str()?;
    is_branch(branch).then(|| branch.to_owned())
}

/// Whether what is there is no file, which a link is not either: the app makes none.
fn is_no_file(file: &Path) -> bool {
    fs::symlink_metadata(file).is_ok_and(|m| !m.is_file())
}

/// Whether what is there can never be read as a note: it is no file, or too large. Of what cannot be looked at now, nobody knows.
fn is_no_note(file: &Path) -> bool {
    is_no_file(file) || fs::symlink_metadata(file).is_ok_and(|m| m.len() > LIMIT)
}

/// Whether something is where a folder belongs that is none, which a link is not either, wherever it
/// leads: two of the folders could be one then. Of what cannot be looked at now, nobody knows.
fn is_in_the_way(dir: &Path) -> bool {
    fs::symlink_metadata(dir).is_ok_and(|is| !is.is_dir())
}

/// The name of an entry without the end, as it is shown: what is no text in it is written out.
fn shown(entry: &OsStr) -> String {
    let written = || format!("{entry:?}").trim_matches('"').to_owned();
    let name = entry.to_str().map_or_else(written, str::to_owned);
    name.strip_suffix(".json").unwrap_or(&name).to_owned()
}

/// The name of an entry in the one spelling that the app gives a note. Some file systems take others
/// for the same name, so a file can be the note and have another one.
fn as_spelled(entry: &OsStr) -> String {
    // By way of the large letters, which are the same for more of the small ones.
    entry.to_string_lossy().to_uppercase().to_lowercase()
}

/// Removes an ordinary file, and nothing else that has its name by now. One that is gone already is
/// as good.
fn remove(file: &Path) -> io::Result<()> {
    #[cfg(test)]
    tests::stuck(file)?;
    if !is_ordinary(file)? {
        return Ok(());
    }
    match fs::remove_file(file) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// How the name of a note ends while it is looked at for the last time, before it is removed.
const HELD: &str = "held";

/// The name of the note that a file holds, when it is one of [`take`].
fn held_name(entry: &OsStr) -> Option<&str> {
    let name = entry.to_str()?.strip_prefix('.')?;
    let (note, one) = name
        .strip_suffix(HELD)?
        .strip_suffix('.')?
        .rsplit_once('.')?;
    let (process, count) = one.split_once('-')?;
    let is_number = |n: &str| n.parse::<u32>().is_ok();
    (is_number(process) && is_number(count)).then_some(note)
}

/// Removes a file when it is the one that is meant, and says whether it was; none when there is
/// none. An earlier version of the app can write another one at any moment, so the file is not
/// compared under its own name: it gets one that nobody else uses, and what is compared there is
/// what goes. Anything else gets its name back.
fn take(file: &Path, is_meant: impl FnOnce(&Path) -> io::Result<bool>) -> io::Result<Option<bool>> {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let held = loop {
        let count = COUNT.fetch_add(1, Ordering::Relaxed);
        let held = file.with_file_name(format!(".{name}.{}-{count}.{HELD}", std::process::id()));
        if !is_there(&held)? {
            break held;
        }
    };
    match fs::rename(file, &held) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        done => done?,
    }
    let done = is_meant(&held).and_then(|is| {
        if is {
            remove(&held)?;
        }
        Ok(is)
    });
    if matches!(done, Ok(true)) {
        return Ok(Some(true));
    }
    match (done, put_back(&held, file)) {
        (Err(e), _) => Err(e),
        // Another one was written meanwhile. Both are kept, and both are shown.
        (_, Err(e)) if e.kind() != io::ErrorKind::AlreadyExists => Err(e),
        _ => Ok(Some(false)),
    }
}

/// Gives a held file its name back, never in place of another one, unless that is the very same.
/// Those too large for a note of this version are not compared, for that could take long.
fn put_back(held: &Path, file: &Path) -> io::Result<()> {
    match flows::rename_new(held, file) {
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            let (one, other) = (text(held), text(file));
            if !matches!((one, other), (Ok(Some(one)), Ok(Some(other))) if one == other) {
                return Err(e);
            }
        }
        done => done?,
    }
    // Where a file can't be renamed so, it has both names now.
    remove(held)
}

/// Every name in a folder. When one of them can't be read, nobody can say what is in it.
fn names_in(dir: &Path) -> io::Result<Vec<OsString>> {
    let name = |entry: io::Result<fs::DirEntry>| {
        let name = entry?.file_name();
        #[cfg(test)]
        tests::unread(&name)?;
        Ok(name)
    };
    fs::read_dir(dir)?.map(name).collect()
}

/// What a folder of notes has, from one look.
#[derive(Default)]
struct Names {
    /// Whatever ends as a note does, in any spelling. The app's own other files there have other
    /// ends.
    notes: Vec<OsString>,
    /// The files that hold a note, each with the name of that: while one is removed or replaced, or
    /// since the editor crashed at that moment.
    held: Vec<(OsString, PathBuf)>,
}

/// The app's folder, with the notes in one of their own; none when it was not found. Nothing is
/// published then.
#[derive(Debug, Clone, Default)]
pub struct Notes(pub Option<PathBuf>);

const PLACES: [Place; 3] = [Place::Unfinished, Place::Publishes, Place::Merges];

const EARLIER: [Place; 2] = [Place::Publishes, Place::Merges];

/// Whether it holds every publish wherever it is: it can never be a note, or is a whole folder.
fn holds_all(left: &Left) -> bool {
    left.broken == Some(Broken::NoNote) || left.id.is_empty()
}

impl Notes {
    fn dir(&self, place: Place) -> Option<PathBuf> {
        let name = match place {
            Place::Unfinished => "unfinished",
            Place::Publishes => "publishes",
            Place::Merges => "merges",
        };
        Some(self.0.as_ref()?.join(name))
    }

    /// Only where this version writes: what an earlier one left in the third folder stays as it is.
    pub fn tidy(&self) {
        let own = [Place::Unfinished, Place::Publishes].into_iter();
        for place in own.filter(|p| self.in_the_way(*p).is_none()) {
            self.dir(place).iter().for_each(|dir| tidy(dir));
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

    /// Notes what is about to be sent, or what GitHub said of it. `was` is the note that this
    /// publish wrote before, and only that one is written over.
    pub fn keep(&self, note: &Note, was: Option<&Note>) -> Result<(), Unkept> {
        let Some(file) = self.file(Place::Unfinished, &note.commit) else {
            return Err(io::Error::other(NO_FOLDER).into());
        };
        self.is_as_written(&file, was)?;
        let next = written(note)?;
        if was == Some(note) && text(&file)?.is_some() {
            // It says all of it already.
            return Ok(());
        }
        write(&file, &next, |next| match was {
            None => Ok(put_new(next, &file)?),
            Some(was) => {
                let was = written(was)?;
                put_instead(next, &file, |held| {
                    Ok(text(held)?.is_some_and(|is| is == was))
                })
            }
        })
    }

    /// Removes the note of a publish that ended well, when it still is as that wrote it.
    pub fn drop(&self, note: &Note) -> io::Result<()> {
        let Some(file) = self.file(Place::Unfinished, &note.commit) else {
            return Ok(());
        };
        self.is_as_written(&file, Some(note))?;
        let own = written(note)?;
        match take(&file, |held| Ok(text(held)?.is_some_and(|is| is == own)))? {
            Some(false) => Err(io::Error::other(CHANGED)),
            _ => Ok(()),
        }
    }

    /// Refuses a file that is not, letter by letter, the note that this publish wrote: nobody has
    /// agreed that it goes. Where there is none any more, nothing is lost.
    fn is_as_written(&self, file: &Path, was: Option<&Note>) -> io::Result<()> {
        self.is_own(Place::Unfinished, file)?;
        match (text(file)?, was) {
            (None, _) => Ok(()),
            (Some(is), Some(was)) if is == written(was)? => Ok(()),
            _ => Err(io::Error::other(CHANGED)),
        }
    }

    /// Refuses a publish while any of its versions is in a note, or while nobody can say what is.
    pub fn free(&self, versions: &[Version]) -> Result<(), HostError> {
        let blocked = PLACES.iter().any(|p| self.in_the_way(*p).is_some());
        let dir = self.dir(Place::Unfinished);
        let Some(dir) = dir.filter(|d| blocked || folder(d).is_ok()) else {
            return Err(HostError::new(ErrorKind::Io, NO_FOLDER));
        };
        let (all, ..) = self.now();
        // Whatever they are of may be one of these versions.
        let broken = all.iter().find_map(|l| l.broken);
        if let Some(broken) = blocked.then_some(Broken::NoNote).or(broken) {
            let why = match broken {
                Broken::Damaged => DAMAGED,
                Broken::Unread => UNREAD,
                Broken::NoNote => NO_NOTE,
            };
            return Err(HostError::new(ErrorKind::Io, why));
        }
        let mut noted = all.iter().flat_map(|l| &l.versions);
        if noted.any(|v| versions.contains(v)) {
            return Err(HostError::new(ErrorKind::Held, STARTED));
        }
        // Nothing is sent without it, which is better known before all the checks.
        lock_file(&dir, SENDING)
            .map(|_| ())
            .map_err(|e| crate::io(format!("nothing can be published: {e}")))
    }

    /// An entry of the folder, when it is there, and whether it can be a note. It is not read, for
    /// that can take long. Those of earlier versions have other files beside their notes.
    fn look(&self, place: Place, entry: &OsStr) -> Option<Left> {
        let file = self.dir(place)?.join(entry);
        let mut left = Left::unread(place, entry);
        left.path = Some(file.display().to_string());
        let name = &*left.name.clone();
        let fits = self.file(place, name).as_ref() == Some(&file);
        match place {
            Place::Unfinished if is_no_note(&file) || !fits => {
                if is_there(&file).is_ok_and(|there| !there) {
                    return None;
                }
                left.broken = Some(Broken::NoNote);
                return Some(left);
            }
            _ if !fits => {
                let is = as_spelled(entry);
                self.file(place, is.strip_suffix(".json")?)?;
                left.broken = Some(Broken::NoNote);
                return Some(left);
            }
            // It may be of any size, but it is a file, which a link is not.
            _ if is_no_file(&file) => {
                left.broken = Some(Broken::NoNote);
                return Some(left);
            }
            Place::Merges => left.pull = name.parse().ok(),
            _ => {}
        }
        Some(left)
    }

    /// The same, with what it says.
    fn get(&self, place: Place, entry: &OsStr) -> Option<Left> {
        let mut left = self.look(place, entry)?;
        if left.broken == Some(Broken::NoNote) {
            return Some(left);
        }
        let file = self.dir(place)?.join(entry);
        if place != Place::Unfinished {
            // It may be of any size, and can be forgotten all the same.
            let Ok(mark) = mark(&file) else {
                return Some(left);
            };
            left.mark = Some(mark?);
            (left.broken, left.path) = (None, None);
            let text = text(&file).ok().flatten();
            let same = text.filter(|t| left.mark == Some(sha256(t)));
            left.branch = same.and_then(|t| old_branch(&t));
            return Some(left);
        }
        let Ok(text) = text(&file) else {
            return Some(left);
        };
        let text = text?;
        (left.broken, left.path) = (None, None);
        left.mark = Some(sha256(&text));
        if let Some(note) = read_note(&text).filter(|n| n.fits(&left.name)) {
            left.publish = Some(note.publish);
            left.branch = Some(note.branch);
            left.versions = note.versions;
            left.never = note.never;
            left.changed = note.changed;
            if let Some(opened) = note.opened {
                left.pull = Some(opened.pull);
                left.contents = Some(opened.contents);
                left.stranger = opened.stranger;
            }
        } else {
            left.broken = Some(Broken::Damaged);
        }
        Some(left)
    }

    /// What is in the way of the folder is not looked into.
    fn names(&self, place: Place) -> io::Result<Names> {
        let mut names = Names::default();
        let Some(dir) = self.dir(place) else {
            return Ok(names);
        };
        self.is_folder(place)?;
        if !is_there(&dir)? {
            return Ok(names);
        }
        for name in names_in(&dir).map_err(unread)? {
            let note = held_name(&name).and_then(|n| n.strip_suffix(".json"));
            if let Some(file) = note.and_then(|n| self.file(place, n)) {
                names.held.push((name, file));
            } else if as_spelled(&name).ends_with(".json") {
                names.notes.push(name);
            }
        }
        Ok(names)
    }

    /// Gives each note that a crash left held its name back. Not while somebody may be at it.
    fn recover(&self) {
        for place in PLACES {
            // What can't be read here is told of by the list.
            let held = || self.names(place).unwrap_or_default().held;
            if held().is_empty() {
                continue;
            }
            let dir = self.dir(place).unwrap_or_default();
            let _locks = match place {
                Place::Unfinished => match try_lock(&dir, SENDING) {
                    Ok(Some(lock)) => (Some(lock), None),
                    _ => continue,
                },
                _ => match self.older() {
                    Ok(locks) => (None, Some(locks)),
                    Err(_) => continue,
                },
            };
            for (entry, file) in held() {
                // One that can't have it is shown.
                let _ = put_back(&dir.join(entry), &file);
            }
        }
    }

    /// A held note as it is shown: by its own name, for it is the same one. When that is free it
    /// gets it back in a moment; else only the person can move one of the two.
    fn get_held(&self, place: Place, (entry, file): &(OsString, PathBuf)) -> Left {
        let mut left = Left::unread(place, entry);
        left.name = shown(file.file_name().unwrap_or_default());
        left.path = Some(file.with_file_name(entry).display().to_string());
        if is_there(file).is_ok_and(|there| there) {
            left.broken = Some(Broken::NoNote);
        }
        left
    }

    /// What is where the folder of a place belongs, when it is none.
    fn in_the_way(&self, place: Place) -> Option<PathBuf> {
        self.dir(place).filter(|dir| is_in_the_way(dir))
    }

    /// Refuses to look for a file in what is in the way: it may lead to the notes of another place.
    fn is_folder(&self, place: Place) -> io::Result<()> {
        match self.in_the_way(place) {
            Some(_) => Err(io::Error::other(NO_NOTE)),
            None => Ok(()),
        }
    }

    /// The same, and refuses a file that may be there under another spelling of its name: to write
    /// or remove it could be to write over that one, or to remove it.
    fn is_own(&self, place: Place, file: &Path) -> io::Result<()> {
        self.is_folder(place)?;
        let name = file.file_name().unwrap_or_default();
        let odd = |e: &OsString| e != name && as_spelled(e) == as_spelled(name);
        if self.names(place)?.notes.iter().any(odd) {
            return Err(io::Error::other(NO_NOTE));
        }
        Ok(())
    }

    /// What is in a place, each entry as `each` has it.
    fn of(&self, place: Place, each: fn(&Self, Place, &OsStr) -> Option<Left>) -> Vec<Left> {
        let blocked = self.in_the_way(place).is_some();
        let names = self.names(place);
        let Some(names) = names.ok().filter(|_| !blocked) else {
            // There may be any note in it.
            let mut left = Left::unread(place, OsStr::new(""));
            left.path = self.dir(place).map(|d| d.display().to_string());
            if blocked {
                left.broken = Some(Broken::NoNote);
            }
            return vec![left];
        };
        let notes = names.notes.iter();
        let mut all: Vec<Left> = notes.filter_map(|name| each(self, place, name)).collect();
        all.extend(names.held.iter().map(|held| self.get_held(place, held)));
        all.sort_by(|a, b| (&a.branch, a.pull, &a.name).cmp(&(&b.branch, b.pull, &b.name)));
        all
    }

    /// The notes of this version, and whatever else holds every publish. Of what is in the older
    /// places only the names are looked at, for it can be of any size. And whether an editor may be
    /// publishing, and whether none could change a note of this version meanwhile.
    fn now(&self) -> (Vec<Left>, Option<Busy>, bool) {
        // None starts to publish while they are read.
        let (busy, none) = self.busy();
        let mut all = self.of(Place::Unfinished, Self::get);
        if none.is_none() {
            // One that is written over has two names for a moment: it is not for the person to move.
            for left in all.iter_mut().filter(|l| l.is_held()) {
                left.broken = Some(Broken::Unread);
            }
        }
        for place in EARLIER {
            all.extend(self.of(place, Self::look).into_iter().filter(holds_all));
        }
        (all, busy, none.is_some())
    }

    /// The same as it is shown, soon: nothing in it waits for a note of an earlier version. And
    /// whether no editor could change one of this version meanwhile, which is held for a moment then.
    pub fn all(&self) -> (Vec<Left>, bool) {
        self.recover();
        let (mut all, busy, sure) = self.now();
        for left in &mut all {
            let open = left.pull.is_none() && left.never.is_none() && left.broken.is_none();
            // Without the lock none can be forgotten, however it ended.
            left.busy = busy.filter(|b| open || (*b == Busy::Unknown && left.mark.is_some()));
            if left.busy == Some(Busy::Unknown) {
                let dir = self.dir(Place::Unfinished);
                left.path = dir.map(|d| d.join(SENDING).display().to_string());
            }
        }
        (all, sure)
    }

    /// The other notes of earlier versions, which hold nothing. To read them can take long.
    pub fn earlier(&self) -> Vec<Left> {
        self.recover();
        let all = EARLIER.into_iter().flat_map(|p| self.of(p, Self::get));
        all.filter(|l| !holds_all(l)).collect()
    }

    /// Whether an editor may be publishing, which it may when that cannot be found out. When none is,
    /// none starts to while the lock is held that comes with it, which others who only look may have
    /// too. It is made when it is not there: the first publish makes it as well.
    fn busy(&self) -> (Option<Busy>, Option<Lock>) {
        let Some(dir) = self.dir(Place::Unfinished) else {
            return (None, None);
        };
        let Ok(file) = lock_file(&dir, SENDING) else {
            return (Some(Busy::Unknown), None);
        };
        match file.try_lock_shared() {
            Ok(()) => (None, Some(Lock(file))),
            Err(fs::TryLockError::WouldBlock) => (Some(Busy::InUse), None),
            Err(fs::TryLockError::Error(_)) => (Some(Busy::Unknown), None),
        }
    }

    /// Removes a note from this computer, when it still is the one that was shown. One that is gone
    /// was not forgotten by this: the publish it was of may have ended well meanwhile. There is
    /// nothing here to reach GitHub with.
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
        self.is_own(place, &file).map_err(failed)?;
        // What is too large for a note of this version is none, and one of an earlier version is only
        // compared.
        let now = |file: &Path| match place {
            Place::Unfinished => text(file).map(|t| t.map(|t| sha256(&t))),
            _ => self::mark(file),
        };
        let is_shown = |file: &Path| Ok(now(file)?.map(|now| now == mark));
        // First where it is, so that one that stays is not even touched.
        let mut done = is_shown(&file);
        if matches!(done, Ok(Some(true))) {
            done = take(&file, |held| Ok(is_shown(held)? == Some(true)));
        }
        match done.map_err(failed)? {
            None => Err(HostError::new(
                ErrorKind::Missing,
                "the note was gone already",
            )),
            Some(true) => Ok(()),
            Some(false) => Err(invalid("this has changed since it was shown: look again")),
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
                "this is in use, maybe by an earlier version of the editor that is open: close it, \
                 and try again",
            )),
        }
    }

    /// A setting; none also when it could be another folder's, or another file's.
    fn word(&self, name: &str) -> Option<String> {
        self.is_folder(Place::Publishes).ok()?;
        let file = self.dir(Place::Publishes)?.join(name);
        let text = text(&file).ok()??;
        String::from_utf8(text).ok().filter(|t| !t.is_empty())
    }

    fn keep_word(&self, name: &str, word: &str) {
        if let Some(dir) = self.dir(Place::Publishes) {
            // Nothing that is sent hangs on it.
            let file = dir.join(name);
            let _ = write(&file, word.as_bytes(), |next| write_over(next, &file));
        }
    }

    /// The account that the last publish was sent with; none before the first one. When what says it
    /// cannot be read, it may have been another one.
    pub fn account(&self) -> Option<String> {
        let file = self.dir(Place::Publishes)?.join("account");
        match self
            .is_folder(Place::Publishes)
            .and_then(|()| is_there(&file))
        {
            Ok(false) => None,
            _ => Some(self.word("account").unwrap_or_else(|| NOBODY_KNOWS.into())),
        }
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
        // One that only reads the notes lets go of it in a moment.
        let until = Instant::now() + Duration::from_secs(1);
        let mut one = try_lock(&dir, SENDING);
        while matches!(one, Ok(None)) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(5));
            one = try_lock(&dir, SENDING);
        }
        match one {
            Ok(Some(lock)) => Ok(lock),
            Ok(None) => Err(Failure {
                message: "the notes of publishes are in use right now: try again".into(),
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
    use std::cell::{Cell, RefCell};

    thread_local! {
        /// An entry whose reading fails in this test.
        static UNREAD_ENTRY: RefCell<Option<OsString>> = const { RefCell::new(None) };
        /// Whether no held file can be removed in this test.
        static STUCK: Cell<bool> = const { Cell::new(false) };
    }

    pub fn stuck(file: &Path) -> io::Result<()> {
        match STUCK.get() && file.file_name().and_then(held_name).is_some() {
            true => Err(io::Error::other("this file can't be removed")),
            false => Ok(()),
        }
    }

    pub fn unread(name: &OsStr) -> io::Result<()> {
        match UNREAD_ENTRY.with_borrow(|e| e.as_deref() == Some(name)) {
            true => Err(io::Error::other("this entry can't be read")),
            false => Ok(()),
        }
    }

    #[test]
    fn nothing_is_published_while_an_entry_beside_the_notes_cannot_be_read() {
        let name = format!("flow-editor-entry-{}", std::process::id());
        let dir = std::env::temp_dir().join(name);
        let _ = fs::remove_dir_all(&dir);
        let notes = Notes(Some(dir.clone()));
        let version = Version {
            folder: "lite".into(),
            id: "sample-pack".into(),
            version: "1.1.0".into(),
        };
        let free = || {
            notes
                .free(std::slice::from_ref(&version))
                .map_err(|e| e.message)
        };
        assert_eq!(free(), Ok(()));
        // Each place, after the first look found it free: a crash left only the held one.
        for (place, note) in [
            (Place::Unfinished, "d".repeat(40)),
            (Place::Publishes, "d".repeat(40)),
            (Place::Merges, "7".into()),
        ] {
            let held = format!(".{note}.json.999-0.held");
            let file = notes.dir(place).unwrap().join(&held);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(&file, "a note").unwrap();
            UNREAD_ENTRY.set(Some(held.into()));
            assert_eq!(free(), Err(UNREAD.into()), "{place:?}");
            let (shown, _) = notes.all();
            assert_eq!((shown.len(), &*shown[0].id), (1, ""), "{shown:?}");
            assert_eq!(shown[0].broken, Some(Broken::Unread));
            UNREAD_ENTRY.set(None);
            fs::remove_file(&file).unwrap();
            assert_eq!(free(), Ok(()));
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_note_that_is_there_and_may_not_last_is_not_called_unwritten() {
        use std::os::unix::fs::PermissionsExt;
        let name = format!("flow-editor-unsure-{}", std::process::id());
        let dir = std::env::temp_dir().join(name);
        let _ = fs::remove_dir_all(&dir);
        folder(&dir).unwrap();
        let file = dir.join("x.json");
        let may = |mode| fs::set_permissions(&dir, fs::Permissions::from_mode(mode)).unwrap();
        let write = |text| write(&file, text, |next| write_over(next, &file));
        write(b"old").unwrap();
        // Files can be made and renamed in it, and the folder itself can't be opened to be synced.
        may(0o300);
        let after = write(b"new").unwrap_err();
        // Nor can anything be made in it now.
        may(0o500);
        let before = write(b"newer").unwrap_err();
        may(0o700);
        assert_eq!(fs::read(&file).unwrap(), b"new");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        let (after, before) = (Unnoted::from(after), Unnoted::from(before));
        assert_eq!((after.unsure, before.unsure), (true, false));
        assert!(!after.why.is_empty() && !before.why.is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn what_is_not_meant_gets_its_name_back_and_writes_over_nothing() {
        let name = format!("flow-editor-take-{}", std::process::id());
        let dir = std::env::temp_dir().join(name);
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("7.json");
        let names = || fs::read_dir(&dir).unwrap().count();
        assert_eq!(take(&file, |_| Ok(true)).unwrap(), None);
        fs::write(&file, "other").unwrap();
        assert_eq!(take(&file, |_| Ok(false)).unwrap(), Some(false));
        assert!(take(&file, |_| Err(io::Error::other("unread"))).is_err());
        assert_eq!((fs::read(&file).unwrap(), names()), (b"other".to_vec(), 1));
        // Another one is written under its name meanwhile: both stay.
        let writes = |text: &'static str, meant| {
            take(&file, |held| {
                assert_eq!(held_name(held.file_name().unwrap()), Some("7.json"));
                fs::write(&file, text).unwrap();
                Ok(meant)
            })
        };
        assert_eq!(writes("newer", false).unwrap(), Some(false));
        assert_eq!((fs::read(&file).unwrap(), names()), (b"newer".to_vec(), 2));
        // And only the one that is meant goes.
        assert_eq!(writes("newest", true).unwrap(), Some(true));
        assert_eq!((fs::read(&file).unwrap(), names()), (b"newest".to_vec(), 2));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_note_that_comes_at_the_last_moment_is_not_written_over() {
        let name = format!("flow-editor-last-moment-{}", std::process::id());
        let dir = std::env::temp_dir().join(name);
        let _ = fs::remove_dir_all(&dir);
        let file = dir.join("7.json");
        let has = |names| {
            assert_eq!(fs::read(&file).unwrap(), b"theirs");
            assert_eq!(fs::read_dir(&dir).unwrap().count(), names);
        };
        // Where there was none.
        let put = |next: &Path| {
            fs::write(&file, "theirs").unwrap();
            put_new(next, &file)
        };
        assert!(write(&file, b"new", put).is_err());
        has(1);
        // In place of the one that was read, just before that is moved away.
        fs::write(&file, "old").unwrap();
        let is_old = |held: &Path| Ok(fs::read(held)? == b"old");
        let put = |next: &Path| {
            fs::write(&file, "theirs").unwrap();
            put_instead(next, &file, is_old)
        };
        assert!(write(&file, b"new", put).is_err());
        has(1);
        // And just after it was found to be the one: both stay.
        fs::write(&file, "old").unwrap();
        let put = |next: &Path| {
            put_instead(next, &file, |held| {
                let is = is_old(held)?;
                fs::write(&file, "theirs").unwrap();
                Ok(is)
            })
        };
        assert!(write(&file, b"new", put).is_err());
        has(2);
        // With nobody else there it is the new one, and nothing is left beside it.
        fs::remove_dir_all(&dir).unwrap();
        write(&file, b"old", |next| put_new(next, &file)).unwrap();
        write(&file, b"new", |next| put_instead(next, &file, is_old)).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"new");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn only_the_note_that_was_written_is_written_over_or_removed() {
        let name = format!("flow-editor-own-note-{}", std::process::id());
        let dir = std::env::temp_dir().join(name);
        let _ = fs::remove_dir_all(&dir);
        let notes = Notes(Some(dir.clone()));
        let version = Version {
            folder: "lite".into(),
            id: "sample-pack".into(),
            version: "1.1.0".into(),
        };
        let note = Note {
            publish: "one".into(),
            branch: version.branch(),
            versions: vec![version],
            commit: "d".repeat(40),
            never: None,
            opened: None,
            changed: false,
        };
        let never = Some(Never::Refused);
        let said = Note {
            never,
            ..note.clone()
        };
        let file = notes.file(Place::Unfinished, &note.commit).unwrap();
        notes.keep(&note, None).unwrap();
        // It is there, and the one who wants to write knows nothing of it.
        assert!(notes.keep(&said, None).is_err());
        assert!(notes.drop(&said).is_err());
        assert_eq!(fs::read(&file).unwrap(), written(&note).unwrap());
        notes.keep(&said, Some(&note)).unwrap();
        notes.drop(&said).unwrap();
        // It is gone: nothing is written over, and it holds its versions again.
        notes.drop(&note).unwrap();
        notes.keep(&said, Some(&note)).unwrap();
        assert_eq!(fs::read(&file).unwrap(), written(&said).unwrap());
        #[cfg(unix)]
        {
            // A link to the very same words is another thing.
            let theirs = dir.join("theirs");
            fs::rename(&file, &theirs).unwrap();
            std::os::unix::fs::symlink(&theirs, &file).unwrap();
            assert!(notes.keep(&note, Some(&said)).is_err());
            assert!(notes.drop(&said).is_err());
            assert!(file.is_symlink());
            assert_eq!(fs::read(&theirs).unwrap(), written(&said).unwrap());
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_note_whose_old_copy_cannot_be_removed_is_written_and_the_person_can_move_the_copy() {
        let name = format!("flow-editor-copied-{}", std::process::id());
        let dir = std::env::temp_dir().join(name);
        let _ = fs::remove_dir_all(&dir);
        let notes = Notes(Some(dir.clone()));
        let version = |id: &str| Version {
            folder: "lite".into(),
            id: id.into(),
            version: "1.1.0".into(),
        };
        let note = Note {
            publish: "one".into(),
            branch: version("sample-pack").branch(),
            versions: vec![version("sample-pack")],
            commit: "d".repeat(40),
            never: None,
            opened: None,
            changed: false,
        };
        let said = Note {
            never: Some(Never::Refused),
            ..note.clone()
        };
        notes.keep(&note, None).unwrap();
        STUCK.set(true);
        let unnoted = Unnoted::from(notes.keep(&said, Some(&note)).unwrap_err());
        STUCK.set(false);
        assert!(unnoted.copied && !unnoted.unsure && !unnoted.unread);
        assert_eq!(unnoted.why, "this file can't be removed");
        let file = notes.file(Place::Unfinished, &note.commit).unwrap();
        assert_eq!(fs::read(&file).unwrap(), written(&said).unwrap());
        // The copy is listed with its place, and holds every publish only until it is moved.
        let other = [version("other-pack")];
        assert_eq!(notes.free(&other).unwrap_err().message, NO_NOTE);
        let (shown, _) = notes.all();
        let [copy] = &shown.iter().filter(|l| l.is_held()).collect::<Vec<_>>()[..] else {
            panic!("{shown:?}")
        };
        assert_eq!((shown.len(), copy.broken), (2, Some(Broken::NoNote)));
        let copy = PathBuf::from(copy.path.as_ref().unwrap());
        assert_eq!(fs::read(&copy).unwrap(), written(&note).unwrap());
        fs::rename(&copy, dir.join("moved")).unwrap();
        assert!(notes.free(&other).is_ok());
        let (shown, _) = notes.all();
        assert_eq!((shown.len(), shown[0].never), (1, said.never));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn no_setting_is_read_through_a_link() {
        use std::os::unix::fs::symlink;
        let name = format!("flow-editor-settings-{}", std::process::id());
        let dir = std::env::temp_dir().join(name);
        let _ = fs::remove_dir_all(&dir);
        let theirs = dir.join("theirs");
        let own = dir.join("app").join("publishes");
        fs::create_dir_all(&theirs).unwrap();
        fs::create_dir_all(own.parent().unwrap()).unwrap();
        fs::write(theirs.join("agent"), "codex").unwrap();
        fs::write(theirs.join("account"), "somebody-elses").unwrap();
        let notes = Notes(Some(dir.join("app")));
        let says = || (notes.agent(), notes.account());
        assert_eq!(says(), (None, None));
        let unknown = (None, Some(NOBODY_KNOWS.to_owned()));
        // In place of the folder, and of the files in it.
        symlink(&theirs, &own).unwrap();
        assert_eq!(says(), unknown);
        // Nor does what isn't there say that there was none.
        fs::remove_file(theirs.join("account")).unwrap();
        assert_eq!(says(), unknown);
        fs::write(theirs.join("account"), "somebody-elses").unwrap();
        fs::remove_file(&own).unwrap();
        fs::create_dir(&own).unwrap();
        for name in ["agent", "account"] {
            symlink(theirs.join(name), own.join(name)).unwrap();
        }
        assert_eq!(says(), unknown);
        // What the app wrote itself is read.
        notes.chose("codex");
        notes.signed("someone");
        assert_eq!(says(), (Some("codex".into()), Some("someone".into())));
        let kept = fs::read_to_string(theirs.join("account")).unwrap();
        assert_eq!(kept, "somebody-elses");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_name_that_is_no_text_is_shown_and_told_apart() {
        use std::os::unix::ffi::OsStrExt;
        let shown = |name: &[u8]| shown(OsStr::from_bytes(name));
        assert_eq!(shown(b"abc.json"), "abc");
        assert_eq!(shown(b".json"), "");
        let (one, other) = (shown(b"a\xffb.json"), shown(b"a\xfeb.json"));
        assert_eq!((&*one, &*other), (r"a\xFFb", r"a\xFEb"));
        // One that has just that text as its name looks the same, and is another.
        let left = |name: &[u8]| Left::unread(Place::Unfinished, OsStr::from_bytes(name));
        let (odd, text) = (left(b"a\xffb.json"), left(br"a\xFFb.json"));
        assert_eq!(odd.name, text.name);
        assert_ne!(odd.id, text.id);
    }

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
