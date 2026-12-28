//! What happens once a pull request is open. The app never merges it, and never changes its branch:
//! people do that on GitHub, after the reviews. It looks at the pull request until that has ended,
//! and tells the person how it stands. Until then each one is noted on this computer, without any
//! text of a flow, so that the next editor goes on. What the note says is asked of GitHub again.
//!
//! The notes are the truth, and several editors may be open with the same ones. One at a time
//! writes them, one of all goes on with the looks: what is said in one editor counts in all.

use super::block::Block;
use super::hub::{self, Check, Copy, Request};
use super::left::{
    self, fits, is_hash, noted, read, remove, text, write, Lock, Notes, BROKEN, UNREAD,
};
use super::review::FileHash;
use super::shell::{End, Shell, Stop};
use super::tools::{Finder, Need};
use super::{invalid, Plan, PublishAuth, Pull, Target, FLOWS};
use crate::flows::{ErrorKind, HostError};
use crate::published::is_revision;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

pub use super::hub::Passed;

/// How many times an earlier version of the app took main into a branch, at most.
const ROUNDS: u32 = 5;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "stage", rename_all = "kebab-case")]
pub enum Stage {
    Waiting {
        /// What for, in words. None before the first look.
        why: Option<String>,
        /// It does not end by itself: a person or a rule of the repository holds it.
        blocked: bool,
        /// GitHub could not be asked, or did not say it clearly: `why` is what went wrong.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        unknown: bool,
        checks: Vec<Check>,
    },
    /// Only in a note of an earlier version of the app, which merged by itself: it is read when such
    /// a note is moved, and never kept.
    Merging,
    Merged {
        /// The commit on main.
        merged: String,
    },
    Stopped {
        why: String,
        /// Whether it can go on as it is. Else it is to be published again.
        again: bool,
    },
}

impl Stage {
    fn goes_on(&self) -> bool {
        matches!(self, Stage::Waiting { .. })
    }
}

fn waits(why: impl Into<String>) -> Stage {
    Stage::Waiting {
        why: Some(why.into()),
        blocked: false,
        unknown: false,
        checks: vec![],
    }
}

/// How it stands is not known now. The next look may go better.
fn unknown_now(why: String) -> Stage {
    Stage::Waiting {
        why: Some(why),
        blocked: false,
        unknown: true,
        checks: vec![],
    }
}

fn held(why: impl Into<String>) -> Stage {
    Stage::Waiting {
        why: Some(why.into()),
        blocked: true,
        unknown: false,
        checks: vec![],
    }
}

/// It can go on when the person says so.
fn stops(why: impl Into<String>) -> Stage {
    Stage::Stopped {
        why: why.into(),
        again: true,
    }
}

/// It is not what the person said yes to any more.
fn ends(why: impl Into<String>) -> Stage {
    Stage::Stopped {
        why: why.into(),
        again: false,
    }
}

pub(super) fn closed() -> Stage {
    ends("it was closed on GitHub without a merge")
}

/// A pull request that this app has opened, until it has ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Merge {
    pub pull: u64,
    pub url: String,
    /// Who said yes to it.
    pub account: String,
    /// Whose commits they are: `Name <address>`.
    pub author: String,
    pub branch: String,
    /// What the branch is at, as far as this app has put it there.
    pub commit: String,
    /// The commit that GitHub answered to have opened it at; none when that is not known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opened: Option<String>,
    /// The commit that GitHub has now, by the last look; none when that is not known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    /// What it was about to be put at, when the answer got lost.
    next: Option<String>,
    /// The main that the branch is known to have.
    base: Option<String>,
    /// The block at the end of its text, by its [`Block::mark`].
    block: String,
    /// The folder of `flows.json` of each file.
    folders: Vec<String>,
    pub files: Vec<FileHash>,
    /// The version of each that main had before it.
    pub before: Vec<Option<FileHash>>,
    /// How many times main was taken in.
    pub updates: u32,
    /// Whether this pull request was published from the app's own GitHub copy (not developer folders).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub own_copy: bool,
    #[serde(flatten)]
    pub stage: Stage,
}

fn page(pull: u64) -> String {
    format!("https://github.com/{FLOWS}/pull/{pull}")
}

impl Merge {
    /// None when the plan is not whole.
    pub(super) fn new(
        plan: &Plan,
        pull: &Pull,
        opened: Option<&str>,
        head: Option<&str>,
    ) -> Option<Merge> {
        let merge = Merge {
            pull: pull.number,
            url: page(pull.number),
            account: plan.account.clone(),
            author: plan.author.clone(),
            branch: plan.branch.clone(),
            commit: plan.commit.clone(),
            opened: opened.map(str::to_owned),
            head: head.map(str::to_owned),
            next: None,
            base: None,
            block: Block::mark(&plan.body)?,
            folders: plan.folders.clone(),
            files: plan.review.files.clone(),
            before: plan.before.clone(),
            updates: 0,
            own_copy: plan.own_copy,
            stage: NEW,
        };
        merge.is_whole(pull.number).then_some(merge)
    }

    /// Whether all of it can be what this app has noted.
    fn is_whole(&self, pull: u64) -> bool {
        let who = self.author.strip_suffix('>').unwrap_or_default();
        let merged = match &self.stage {
            Stage::Merged { merged } => Some(merged),
            _ => None,
        };
        let commits = [
            Some(&self.commit),
            self.opened.as_ref(),
            self.head.as_ref(),
            self.next.as_ref(),
            self.base.as_ref(),
            merged,
        ];
        (self.pull, &*self.url) == (pull, &*page(pull))
            && !self.account.trim().is_empty()
            && who
                .split_once(" <")
                .is_some_and(|(name, at)| !name.is_empty() && at.contains('@'))
            && commits.into_iter().flatten().all(|c| is_revision(c))
            && is_hash(&self.block)
            && self.updates <= ROUNDS
            && fits(&self.branch, &self.folders, &self.files, &self.before)
    }

    /// What is shown of a note that cannot be used.
    fn broken(pull: u64) -> Merge {
        Merge::bare(
            pull,
            ends(format!(
                "{BROKEN}, so it cannot be watched, and how its pull request stands is not known \
                 here"
            )),
        )
    }

    /// One of which no more is known than its number.
    fn bare(pull: u64, stage: Stage) -> Merge {
        Merge {
            pull,
            url: page(pull),
            account: String::new(),
            author: String::new(),
            branch: String::new(),
            commit: String::new(),
            opened: None,
            head: None,
            next: None,
            base: None,
            block: String::new(),
            folders: vec![],
            files: vec![],
            before: vec![],
            updates: 0,
            own_copy: false,
            stage,
        }
    }

    /// The files, by what they must hold.
    fn want(&self) -> BTreeMap<&str, String> {
        let all = self.files.iter();
        all.map(|f| (&*f.path, f.sha256.clone())).collect()
    }
}

/// Before the first look.
const NEW: Stage = Stage::Waiting {
    why: None,
    blocked: false,
    unknown: false,
    checks: vec![],
};

/// Resolves the authentication for a merge look (`own_copy`: whether the publish came from the
/// app's own GitHub copy).
pub type AuthResolver = Arc<dyn Fn(bool) -> Result<PublishAuth, String> + Send + Sync>;

/// How to go on with what is open.
pub struct Follow {
    pub target: Target,
    pub finder: Finder,
    /// How long one thing over the network may take.
    pub network: Duration,
    /// How long to wait between two looks at GitHub.
    pub every: Duration,
    /// Resolves auth for each look. When `None`, uses `PublishAuth::DefaultGh`.
    pub auth: Option<AuthResolver>,
}

impl Follow {
    fn resolve_auth(&self, own_copy: bool) -> Result<PublishAuth, String> {
        match &self.auth {
            Some(f) => f(own_copy),
            None => Ok(PublishAuth::DefaultGh),
        }
    }
}

/// The notes of the pull requests, a file for each, and nothing else that knows of them.
#[derive(Clone)]
struct Records {
    dir: PathBuf,
    /// Where earlier versions of the app keep theirs. Those merge by themselves what they find
    /// there, so nothing new is ever put in it.
    old: PathBuf,
    /// The notes of publishes that were left, which are moved in the same way.
    left: Notes,
}

/// The pull requests that a folder has notes of.
fn pulls(dir: &Path) -> Vec<u64> {
    let of = |e: fs::DirEntry| {
        let name = e.file_name();
        let pull = name.to_str()?.strip_suffix(".json")?.parse().ok()?;
        (name.to_str()? == note(pull)).then_some(pull)
    };
    let files = fs::read_dir(dir).into_iter().flatten().flatten();
    let mut all: Vec<u64> = files.filter_map(of).collect();
    all.sort_unstable();
    all
}

fn note(pull: u64) -> String {
    format!("{pull}.json")
}

impl Records {
    /// Held by whoever reads a note to write it anew: for a moment.
    fn lock(&self) -> io::Result<Lock> {
        left::lock(&self.dir)
    }

    /// Held by the one editor that goes on with the looks.
    fn lead(&self) -> io::Result<Option<Lock>> {
        left::try_lock(&self.dir, "pulls.lock")
    }

    fn file(&self, pull: u64) -> PathBuf {
        self.dir.join(note(pull))
    }

    fn text(&self, pull: u64) -> io::Result<Option<Vec<u8>>> {
        text(&self.file(pull))
    }

    /// Moves the notes of an earlier version of the app here, damaged ones letter by letter: only
    /// while no such editor goes on with them. What it said of how one stands is not taken over: that
    /// is asked of GitHub anew. Each is written here before it is removed there, so when this breaks
    /// off, the next one ends it.
    fn take_over(&self) -> io::Result<()> {
        if pulls(&self.old).is_empty() && !self.left.has_old() {
            return Ok(());
        }
        // The lock that those editors hold for as long as they go on with the merges.
        let Some(_lead) = left::try_lock(&self.old, "merges.lock")? else {
            return Ok(());
        };
        self.left.take_over()?;
        let _old = left::lock(&self.old)?;
        let _one = self.lock()?;
        for pull in pulls(&self.old) {
            let from = self.old.join(note(pull));
            let (Ok(Some(was)), Ok(now)) = (text(&from), self.text(pull)) else {
                continue;
            };
            // One that is here already is the newer one.
            if !now.is_some_and(|now| is_note(pull, &now) || !is_note(pull, &was)) {
                match read::<Merge>(&was).filter(|m| m.is_whole(pull)) {
                    Some(merge) => drop(self.write(&Merge {
                        stage: NEW,
                        ..merge
                    })?),
                    None => write(&self.file(pull), &was)?,
                }
            }
            remove(&from)?;
        }
        Ok(())
    }

    fn of(pull: u64, text: &[u8]) -> Merge {
        let merge = read::<Merge>(text).filter(|m| m.is_whole(pull));
        merge.unwrap_or_else(|| Merge::broken(pull))
    }

    fn get(&self, pull: u64) -> Result<Merge, HostError> {
        match self.text(pull) {
            Ok(Some(text)) => Ok(Self::of(pull, &text)),
            Ok(None) => Err(unknown()),
            Err(e) => Err(crate::io(e)),
        }
    }

    fn all(&self) -> Vec<Merge> {
        let of = |pull| match self.text(pull) {
            Ok(text) => Some(Self::of(pull, &text?)),
            // That is not damage: the next look may read it.
            Err(_) => Some(Merge::bare(pull, unknown_now(UNREAD.into()))),
        };
        pulls(&self.dir).into_iter().filter_map(of).collect()
    }

    /// Writes a note, and gives it as it is written. It can be read again, or it is an error.
    fn write(&self, merge: &Merge) -> io::Result<Vec<u8>> {
        let text = noted(merge)?;
        if !is_note(merge.pull, &text) {
            return Err(io::Error::other("it could not be read again"));
        }
        write(&self.file(merge.pull), &text)?;
        Ok(text)
    }
}

fn is_note(pull: u64, text: &[u8]) -> bool {
    read::<Merge>(text).is_some_and(|m| m.is_whole(pull))
}

fn unknown() -> HostError {
    HostError::new(ErrorKind::Missing, "that pull request is not followed")
}

#[derive(Default)]
struct Now {
    /// None in a publisher that keeps no notes, and merges nothing.
    records: Option<Records>,
    /// The one that is looked at.
    at: Option<(u64, Arc<Stop>)>,
    /// There is a thread that goes on with them, when no other editor does.
    followed: bool,
    over: bool,
    /// The editor is about to restart into a new version: no pull request is looked at.
    held: bool,
}

/// The pull requests this app has opened and not yet forgotten.
#[derive(Default)]
pub struct Merges(Mutex<Now>, Condvar);

impl Merges {
    /// Keeps the notes in a folder of their own in `data`, the app's folder.
    pub fn keep_in(&self, data: &Path) {
        let (dir, old) = (data.join("pulls"), data.join("merges"));
        left::tidy(&dir);
        left::tidy(&old);
        let left = Notes(Some(data.to_owned()));
        self.0.lock().unwrap().records = Some(Records { dir, old, left });
        self.1.notify_all();
    }

    fn records(&self) -> Option<Records> {
        self.0.lock().unwrap().records.clone()
    }

    /// Takes in one that was just opened. It is on the disk when this returns.
    pub(super) fn add(&self, merge: &Merge) -> io::Result<()> {
        let Some(records) = self.records() else {
            return Ok(());
        };
        let _one = records.lock()?;
        let there = records.get(merge.pull).ok();
        // Another editor may have been faster, and may have gone on with it. One that the person
        // stopped there stays stopped.
        let has = there.is_some_and(|m| {
            let ended = matches!(m.stage, Stage::Stopped { again: false, .. });
            m.branch == merge.branch && !ended
        });
        if !has {
            records.write(merge)?;
        }
        self.1.notify_all();
        Ok(())
    }

    pub fn all(&self) -> Vec<Merge> {
        self.records().map_or(vec![], |r| r.all())
    }

    pub fn stop(&self, pull: u64) -> Result<(), HostError> {
        let records = self.records().ok_or_else(unknown)?;
        {
            let _one = records.lock().map_err(crate::io)?;
            let mut merge = records.get(pull)?;
            match merge.stage {
                Stage::Merged { .. } => return Err(invalid("it is merged already")),
                _ if !merge.stage.goes_on() => return Ok(()),
                _ => {}
            }
            merge.stage = stops("You stopped watching it, so how it stands now is not known here.");
            merge.head = None;
            records.write(&merge).map_err(crate::io)?;
        }
        // What runs for it here ends at once, and in another editor before its next step.
        let now = self.0.lock().unwrap();
        if let Some((_, stop)) = now.at.as_ref().filter(|(n, _)| *n == pull) {
            stop.ask();
        }
        Ok(())
    }

    pub fn resume(&self, pull: u64) -> Result<(), HostError> {
        let records = self.records().ok_or_else(unknown)?;
        let _one = records.lock().map_err(crate::io)?;
        let mut merge = records.get(pull)?;
        match &merge.stage {
            Stage::Stopped { again: true, .. } => {}
            Stage::Stopped { why, .. } => return Err(invalid(why.clone())),
            _ => return Ok(()),
        }
        (merge.updates, merge.stage) = (0, NEW);
        records.write(&merge).map_err(crate::io)?;
        self.1.notify_all();
        Ok(())
    }

    /// Refuses while it goes on.
    pub fn may_forget(&self, pull: u64) -> Result<(), HostError> {
        let records = self.records().ok_or_else(unknown)?;
        if records.get(pull)?.stage.goes_on() {
            return Err(invalid("stop it first"));
        }
        Ok(())
    }

    /// One that is gone already is forgotten too.
    pub fn forget(&self, pull: u64) -> Result<(), HostError> {
        let records = self.records().ok_or_else(unknown)?;
        let _one = records.lock().map_err(crate::io)?;
        match self.may_forget(pull) {
            Err(e) if e.kind == ErrorKind::Missing => Ok(()),
            Err(e) => Err(e),
            Ok(()) => remove(&records.file(pull)).map_err(crate::io),
        }
    }

    /// Goes on with all of them, on a thread of its own, until [`Merges::close`]; or waits to do so
    /// for as long as another editor does.
    pub fn follow(self: &Arc<Self>, follow: Follow) {
        let mut now = self.0.lock().unwrap();
        if std::mem::replace(&mut now.followed, true) || now.over {
            return;
        }
        let own = self.clone();
        let work = move || {
            let mut lead = None;
            while !own.0.lock().unwrap().over {
                if let Some(records) = own.records() {
                    // What cannot be moved now is moved another time.
                    let _ = records.take_over();
                    lead = lead.or_else(|| records.lead().ok().flatten());
                    let open = records.all().into_iter().filter(|m| m.stage.goes_on());
                    for merge in open.filter(|_| lead.is_some()) {
                        own.look_at(&records, merge.pull, &follow);
                    }
                }
                let now = own.0.lock().unwrap();
                if !now.over {
                    drop(own.1.wait_timeout(now, follow.every));
                }
            }
            drop(lead);
            own.0.lock().unwrap().followed = false;
            own.1.notify_all();
        };
        let thread = std::thread::Builder::new().name("merge".into());
        now.followed = thread.spawn(work).is_ok();
    }

    fn look_at(&self, records: &Records, pull: u64, follow: &Follow) {
        let stop = Arc::<Stop>::default();
        if !self.begin(pull, &stop) {
            return;
        }
        if let Ok(Some(was)) = records.text(pull) {
            let merge = Records::of(pull, &was);
            if merge.stage.goes_on() {
                let look = Look {
                    records,
                    follow,
                    stop: &stop,
                    merge,
                    was,
                };
                look.run();
            }
        }
        self.0.lock().unwrap().at = None;
        self.1.notify_all();
    }

    /// Takes a pull request to look at, unless no more are, or the editor is about to restart.
    fn begin(&self, pull: u64, stop: &Arc<Stop>) -> bool {
        let mut now = self.0.lock().unwrap();
        if now.over || now.held {
            return false;
        }
        // From here on a stop finds it, and its note is read after that.
        now.at = Some((pull, stop.clone()));
        true
    }

    /// Whether a pull request is being looked at: a step with GitHub, a merge among them.
    pub fn is_busy(&self) -> bool {
        self.0.lock().unwrap().at.is_some()
    }

    /// Holds off the looks for a restart into a new version: refused while one is under way;
    /// from then on none starts, until [`Merges::let_go`]. Those that wait are on the disk, and
    /// the new version goes on with them.
    pub fn hold(&self) -> Result<(), &'static str> {
        let mut now = self.0.lock().unwrap();
        if now.at.is_some() {
            return Err("a pull request is being looked at");
        }
        now.held = true;
        Ok(())
    }

    /// The looks go on: the restart did not happen.
    pub fn let_go(&self) {
        self.0.lock().unwrap().held = false;
        self.1.notify_all();
    }

    /// As the thread that follows them does: takes a pull request to look at, and is done.
    #[cfg(test)]
    pub(super) fn looks_at(&self, pull: u64) -> bool {
        self.begin(pull, &Arc::default())
    }

    #[cfg(test)]
    pub(super) fn looked(&self) {
        self.0.lock().unwrap().at = None;
    }

    /// Starts nothing more, and stops what can be stopped.
    pub fn close(&self) {
        let mut now = self.0.lock().unwrap();
        now.over = true;
        if let Some((_, stop)) = &now.at {
            stop.ask();
        }
        self.1.notify_all();
    }

    /// Waits for the end of it, and then stops it wherever it is: the next editor asks GitHub.
    pub fn end(&self, at_most: Duration) {
        let wait = |at_most| {
            let now = self.0.lock().unwrap();
            let all = self.1.wait_timeout_while(now, at_most, |n| n.followed);
            let now = all.unwrap().0;
            now.at.as_ref().map(|(_, stop)| stop.clone())
        };
        if let Some(stop) = wait(at_most) {
            stop.abort();
            wait(Duration::from_secs(5));
        }
    }
}

/// One look at a pull request, and what follows from it.
struct Look<'a> {
    records: &'a Records,
    follow: &'a Follow,
    stop: &'a Arc<Stop>,
    merge: Merge,
    /// Its note, as this look has read or written it last.
    was: Vec<u8>,
}

impl Look<'_> {
    fn run(mut self) {
        self.merge.stage = match self.look() {
            Ok(stage) => stage,
            // By the person, who is told already, by another editor, or by the end of this one.
            Err(End::Cancelled) => return,
            Err(End::Failed(f)) => unknown_now(f.message),
        };
        // When it cannot be noted, the next look finds the same.
        let _ = self.keep();
    }

    /// Notes how it stands, unless the note is not as this look has read it: then somebody has
    /// stopped it, or changed it.
    fn keep(&mut self) -> Result<(), End> {
        let cannot = |e: io::Error| End::from(format!("it could not be noted here: {e}"));
        let _one = self.records.lock().map_err(cannot)?;
        let now = self.records.text(self.merge.pull).map_err(cannot)?;
        if self.stop.asked() || now.as_ref() != Some(&self.was) {
            return Err(End::Cancelled);
        }
        if noted(&self.merge).map_err(cannot)? != self.was {
            self.was = self.records.write(&self.merge).map_err(cannot)?;
        }
        Ok(())
    }

    fn look(&mut self) -> Result<Stage, End> {
        self.merge.head = None;
        let auth = match self.follow.resolve_auth(self.merge.own_copy) {
            Ok(auth) => auth,
            Err(why) => return Ok(stops(why)),
        };
        let Follow {
            target,
            finder,
            network,
            ..
        } = self.follow;
        let needs: &[Need] = if auth.uses_gh() {
            &[Need::Git, Need::Gh]
        } else {
            &[Need::Git]
        };
        let stop = self.stop.clone();
        let shell =
            &Shell::open(finder, needs, target.protocol, *network, None, stop)?.with_auth(auth);
        let seen = hub::request(shell, self.merge.pull)?;
        self.merge.head = Some(seen.head.clone()).filter(|c| is_revision(c));
        Ok(match self.ended(shell, &seen)? {
            Some(stage) => stage,
            None => stands(&self.merge, &seen),
        })
    }

    /// Whether it has ended on GitHub, as `over` tells. Merged, it is published only when its
    /// merge is in main and has the very files that were reviewed, whoever merged it from where.
    fn ended(&mut self, shell: &Shell, seen: &Request) -> Result<Option<Stage>, End> {
        let stage = over(&mut self.merge, seen);
        let Some(Stage::Merged { merged }) = &stage else {
            return Ok(stage);
        };
        let dir = shell.files.dir.join("flows");
        let copy = Copy::new(shell, dir, FLOWS, self.follow.target.url(FLOWS), &[])?;
        let main = copy.main(false)?;
        let all = copy.git("git", &["rev-list", &main])?;
        if !all.lines().any(|c| c == merged) {
            return Ok(Some(ends(
                "GitHub says it was merged, and main does not have that merge, so it is not published",
            )));
        }
        for (path, sha256) in self.merge.want() {
            let there = ["ls-tree", "--name-only", merged, "--", path];
            if copy.git("git", &there)?.is_empty()
                || super::check::sha256(&copy.blob(merged, path)?) != sha256
            {
                return Ok(Some(ends(BY_ANOTHER)));
            }
        }
        Ok(stage)
    }
}

/// What only a person can do something about.
fn held_by_somebody(seen: &Request) -> Option<Stage> {
    let why = if seen.draft {
        "somebody made it a draft on GitHub"
    } else if seen.review.as_deref() == Some("CHANGES_REQUESTED") {
        "somebody asked for changes on GitHub"
    } else if seen.review.as_deref() == Some("REVIEW_REQUIRED") {
        "GitHub asks for the approval of another person"
    } else if seen.talks {
        "a conversation on GitHub is not resolved yet"
    } else {
        return None;
    };
    Some(held(why))
}

impl Merge {
    /// The branch is at the commit that an earlier version of the app made for it.
    fn taken(&mut self, commit: String) {
        (self.commit, self.next) = (commit, None);
        self.updates = ROUNDS.min(self.updates + 1);
    }
}

const BY_ANOTHER: &str =
    "it was merged on GitHub with other contents than were reviewed here, so it is \
                          not what you published. Look at it there";

/// Whether it has ended on GitHub, or is not what was sent any more.
fn over(merge: &mut Merge, seen: &Request) -> Option<Stage> {
    if let Some(merged) = &seen.merged {
        if seen.base != "main" {
            return Some(ends(format!(
                "it was merged on GitHub into {}, not into main, so it is not published",
                seen.base
            )));
        }
        return Some(Stage::Merged {
            merged: merged.clone(),
        });
    }
    if seen.state != "OPEN" {
        return Some(closed());
    }
    if merge.next.as_ref() == Some(&seen.head) {
        merge.taken(seen.head.clone());
    }
    if seen.base != "main" {
        return Some(ends(
            "somebody pointed the pull request at another branch on GitHub, so it is left to them",
        ));
    }
    let ours = seen.author == merge.account
        && (&*seen.from, &*seen.branch) == (FLOWS, &*merge.branch)
        && Block::mark(&seen.body).as_ref() == Some(&merge.block);
    (!ours).then(|| {
        ends(
            "the pull request on GitHub is not as this app opened it: by another account, from \
             another branch, or with another review in its text. Look at it there",
        )
    })
}

/// How an open one stands. Whatever it is, people merge it, not this app.
fn stands(merge: &Merge, seen: &Request) -> Stage {
    let of = |passed: Passed| -> Vec<&str> {
        let all = seen.checks.iter().filter(|c| c.passed == passed);
        all.map(|c| &*c.name).collect()
    };
    let (failed, running) = (of(Passed::No), of(Passed::NotYet));
    let stage = if seen.head != merge.commit {
        held(
            "its branch on GitHub was changed since it was reviewed, so the review does not cover \
             what it has now",
        )
    } else if seen.status == "DIRTY" {
        held("it conflicts with main now")
    } else if !failed.is_empty() {
        held(format!("a check did not pass: {}", failed.join(", ")))
    } else if let Some(stage) = held_by_somebody(seen) {
        stage
    } else if seen.more_talks {
        unknown_now(
            "it has more conversations than this app reads, so whether all of them are resolved \
             is not known here"
                .into(),
        )
    } else if seen.more_checks {
        unknown_now(
            "it has more checks than this app reads, so whether all of them have passed is not \
             known here"
                .into(),
        )
    } else if seen.checks.is_empty() {
        waits("GitHub names no checks for it yet")
    } else if !running.is_empty() {
        waits(format!("waiting for {}", running.join(", ")))
    } else {
        match &*seen.status {
            "BEHIND" => held("main has moved, so its branch needs the newest main first"),
            // Nothing that was read says who or what could change that.
            "BLOCKED" => waits("GitHub holds it back and doesn't say why"),
            "CLEAN" | "HAS_HOOKS" | "UNSTABLE" => {
                held("none of its checks has failed, and GitHub allows the merge")
            }
            _ => waits("GitHub has not said yet whether it can be merged"),
        }
    };
    match stage {
        Stage::Waiting {
            why,
            blocked,
            unknown,
            ..
        } => Stage::Waiting {
            why,
            blocked,
            unknown,
            checks: seen.checks.clone(),
        },
        stage => stage,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::github::secret::{Memory, Token};
    use crate::github::GitHub;
    use crate::publish::check::sha256;
    use crate::publish::review::{Answers, Review};
    use std::io::Write;
    use std::net::TcpListener;
    use std::process::Command;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Instant;

    fn git(at: &std::path::Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .current_dir(at)
            .args([
                "-c",
                "user.name=Sample",
                "-c",
                "user.email=sample@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "-c",
                "init.defaultBranch=main",
            ])
            .args(args)
            .output()
            .expect("git runs");
        assert!(
            out.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_owned()
    }

    fn make_own_copy_merge(
        branch: &str,
        commit: &str,
        file: &str,
        content: &str,
        account: &str,
    ) -> (Merge, String) {
        let review = Review {
            files: vec![FileHash {
                path: file.into(),
                sha256: sha256(content.as_bytes()),
            }],
            ..Review::default()
        };
        let body = format!(
            "Note\n\n{}",
            Block::new(&review, &Answers::default()).text()
        );
        let plan = Plan {
            account: account.into(),
            author: format!("Sample <42+{account}@users.noreply.github.com>"),
            branch: branch.into(),
            commit: commit.into(),
            body: body.clone(),
            folders: vec!["lite".into()],
            files: vec![file.into()],
            review,
            before: vec![None],
            own_copy: true,
            ..Plan::default()
        };
        let pull = Pull {
            number: 7,
            url: page(7),
        };
        let at = Some(commit);
        (Merge::new(&plan, &pull, at, at).expect("whole merge"), body)
    }

    #[test]
    fn device_code_look_sees_a_merge_on_github_without_gh() {
        let root =
            std::env::temp_dir().join(format!("flow-editor-merge-apptoken-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let bare = root.join("Tam-ma").join("flows.git");
        let work = root.join("work");
        let records_dir = root.join("records");
        fs::create_dir_all(&bare).unwrap();
        fs::create_dir_all(&work).unwrap();
        fs::create_dir_all(&records_dir).unwrap();

        git(&bare, &["init", "--bare", "--initial-branch=main"]);
        git(&work, &["init", "--initial-branch=main"]);
        git(&work, &["remote", "add", "origin", &bare.to_string_lossy()]);
        fs::write(work.join("flows.json"), r#"{"layout_version":1}"#).unwrap();
        git(&work, &["add", "flows.json"]);
        git(&work, &["commit", "-m", "init"]);
        git(&work, &["push", "origin", "main"]);
        let main_sha = git(&work, &["rev-parse", "HEAD"]);

        let branch = "flow/lite-sample-1.0.0";
        let file = "lite/sample/1.0.0.json";
        let content = r#"{"pack_id":"sample","version":"1.0.0"}"#;
        git(&work, &["checkout", "-b", branch]);
        fs::create_dir_all(work.join("lite/sample")).unwrap();
        fs::write(work.join(file), content).unwrap();
        git(&work, &["add", file]);
        git(&work, &["commit", "-m", "add flow"]);
        git(&work, &["push", "origin", branch]);
        let head_sha = git(&work, &["rev-parse", "HEAD"]);

        let (merge, pr_body) = make_own_copy_merge(branch, &head_sha, file, content, "device-user");

        // Local mock GitHub API server requiring Bearer token. Somebody merges
        // the branch there after the app has looked twice; the app only reads.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let stop_server = Arc::new(AtomicBool::new(false));
        let stop_srv = stop_server.clone();
        let bare_srv = bare.clone();
        let head_srv = head_sha.clone();
        let main_srv = main_sha.clone();
        let branch_srv = branch.to_owned();
        let body_srv = pr_body.clone();
        let server = std::thread::spawn(move || {
            listener.set_nonblocking(true).unwrap();
            let mut merged_sha: Option<String> = None;
            let mut looks = 0;
            while !stop_srv.load(Ordering::Relaxed) {
                let Ok((mut stream, _)) = listener.accept() else {
                    std::thread::sleep(Duration::from_millis(5));
                    continue;
                };
                stream.set_nonblocking(false).unwrap();
                let req = crate::stand_in::whole(&mut stream);
                assert!(
                    req.contains("Authorization: Bearer sample-device-token")
                        || req.contains("authorization: Bearer sample-device-token"),
                    "missing bearer header: {req}"
                );
                let first = req.lines().next().unwrap_or("");
                let resp_body = if first.starts_with("GET /user ") {
                    r#"{"login":"device-user","id":42}"#.to_owned()
                } else if first.starts_with("POST /graphql ") {
                    assert!(req.contains(r#""query": "query"#), "it only asks: {req}");
                    looks += 1;
                    if looks == 3 {
                        // Advance bare main to the feature commit so `Look::ended` verifies real git.
                        let out = Command::new("git")
                            .current_dir(&bare_srv)
                            .args(["update-ref", "refs/heads/main", &head_srv])
                            .output()
                            .unwrap();
                        assert!(out.status.success());
                        merged_sha = Some(head_srv.clone());
                    }
                    let (state, main_now, merge_commit) = match &merged_sha {
                        Some(m) => ("MERGED", m.as_str(), serde_json::json!({ "oid": m })),
                        None => ("OPEN", main_srv.as_str(), serde_json::Value::Null),
                    };
                    serde_json::json!({
                        "data": {
                            "repository": {
                                "main": { "target": { "oid": main_now } },
                                "pullRequest": {
                                    "state": state,
                                    "isDraft": false,
                                    "baseRefName": "main",
                                    "headRefOid": head_srv,
                                    "mergeStateStatus": "CLEAN",
                                    "reviewDecision": null,
                                    "author": { "login": "device-user" },
                                    "headRefName": branch_srv,
                                    "headRepository": { "nameWithOwner": "Tam-ma/flows" },
                                    "isCrossRepository": false,
                                    "body": body_srv,
                                    "mergeCommit": merge_commit,
                                    "reviewThreads": { "pageInfo": { "hasNextPage": false }, "nodes": [] },
                                    "commits": {
                                        "nodes": [{
                                            "commit": {
                                                "oid": head_srv,
                                                "statusCheckRollup": {
                                                    "contexts": {
                                                        "pageInfo": { "hasNextPage": false },
                                                        "nodes": [{
                                                            "__typename": "CheckRun",
                                                            "name": "ok",
                                                            "status": "COMPLETED",
                                                            "conclusion": "SUCCESS",
                                                            "detailsUrl": "https://github.com/Tam-ma/flows/actions/runs/1",
                                                            "checkSuite": { "app": { "databaseId": 15368 } }
                                                        }]
                                                    }
                                                }
                                            }
                                        }]
                                    }
                                }
                            }
                        }
                    })
                    .to_string()
                } else {
                    panic!("the app only reads: {first}")
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp_body.len(),
                    resp_body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });

        // Finder with ONLY `git` (NO `gh` binary at all!).
        let git_path = Finder::system()
            .find(&[Need::Git], &|_, _| Some("git version 2.40.0".into()))
            .unwrap()
            .get(Need::Git)
            .clone();
        let mut finder = Finder::default();
        finder.given.insert(Need::Git, git_path);

        let api_base = format!("http://{addr}");
        let merges = Arc::new(Merges::default());
        merges.keep_in(&records_dir);
        merges.add(&merge).unwrap();
        merges.follow(Follow {
            target: Target::at(&root.to_string_lossy()),
            finder,
            network: Duration::from_secs(10),
            every: Duration::from_millis(20),
            auth: Some(Arc::new(move |own_copy| {
                assert!(own_copy, "expected own_copy=true");
                Ok(PublishAuth::AppToken {
                    login: "device-user".into(),
                    token: Arc::new(|| Ok(Token::new("sample-device-token".into()).unwrap())),
                    api_base: api_base.clone(),
                })
            })),
        });

        let deadline = Instant::now() + Duration::from_secs(15);
        let final_stage = loop {
            let all = merges.all();
            if let Some(m) = all.first() {
                if matches!(m.stage, Stage::Merged { .. } | Stage::Stopped { .. }) {
                    break m.stage.clone();
                }
            }
            assert!(Instant::now() < deadline, "timed out: {:?}", merges.all());
            std::thread::sleep(Duration::from_millis(20));
        };
        merges.close();
        merges.end(Duration::from_secs(5));
        stop_server.store(true, Ordering::Relaxed);
        server.join().unwrap();

        assert_eq!(
            final_stage,
            Stage::Merged {
                merged: head_sha.clone()
            }
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn signed_out_own_copy_look_stops_even_when_gh_is_signed_in() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!(
            "flow-editor-merge-signedout-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        let config = root.join("config");
        let records_dir = root.join("records");
        fs::create_dir_all(&config).unwrap();
        fs::create_dir_all(&records_dir).unwrap();

        // A real fake `gh` that is signed in as `sample-owner` and logs any invocation.
        let gh_log = root.join("gh.log");
        let gh_bin = root.join("gh");
        fs::write(
            &gh_bin,
            format!(
                "#!/bin/sh\necho \"$*\" >> '{}'\necho '{{\"login\":\"sample-owner\",\"id\":1}}'\n",
                gh_log.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&gh_bin, fs::Permissions::from_mode(0o755)).unwrap();

        let mut finder = Finder::default();
        finder.given.insert(
            Need::Gh,
            crate::publish::tools::Tool {
                program: gh_bin,
                first: vec![],
            },
        );
        let git_path = Finder::system()
            .find(&[Need::Git], &|_, _| Some("git version 2.40.0".into()))
            .unwrap()
            .get(Need::Git)
            .clone();
        finder.given.insert(Need::Git, git_path);

        // App is signed out (even though `gh` CLI stays signed in!).
        let github = Arc::new(GitHub::new(Box::<Memory>::default(), finder.clone()));
        github.sign_out(&config).unwrap();

        let (merge, _) = make_own_copy_merge(
            "flow/lite-sample-1.0.0",
            "0123456789abcdef0123456789abcdef01234567",
            "lite/sample/1.0.0.json",
            "{}",
            "sample-owner",
        );

        let merges = Arc::new(Merges::default());
        merges.keep_in(&records_dir);
        merges.add(&merge).unwrap();
        let gh_auth = github.clone();
        let cfg_auth = config.clone();
        merges.follow(Follow {
            target: Target::at(&root.to_string_lossy()),
            finder,
            network: Duration::from_secs(10),
            every: Duration::from_millis(20),
            auth: Some(Arc::new(move |own_copy| {
                if !own_copy {
                    Ok(PublishAuth::DefaultGh)
                } else {
                    gh_auth.publish_auth(&cfg_auth)
                }
            })),
        });

        let deadline = Instant::now() + Duration::from_secs(10);
        let stage = loop {
            let all = merges.all();
            if let Some(m) = all.first() {
                if matches!(m.stage, Stage::Stopped { .. }) {
                    break m.stage.clone();
                }
            }
            assert!(Instant::now() < deadline, "timed out: {:?}", merges.all());
            std::thread::sleep(Duration::from_millis(20));
        };
        merges.close();
        merges.end(Duration::from_secs(5));

        match stage {
            Stage::Stopped { why, again } => {
                assert!(again, "should allow resuming once signed in again");
                assert!(why.to_lowercase().contains("sign in"), "{why}");
            }
            other => panic!("expected Stopped, got {other:?}"),
        }
        assert!(
            !gh_log.exists(),
            "gh must NEVER be called when the app is signed out"
        );
        let _ = fs::remove_dir_all(&root);
    }
}
