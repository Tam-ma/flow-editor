//! What happens once a pull request is open. The person's yes was also to the merge: the app does
//! it by itself, with their `gh`, once GitHub says that its check has passed, and only for the very
//! files that were reviewed. Until then each pull request is noted on this computer, without any
//! text of a flow, so that the next editor goes on. What the note says is asked of GitHub again
//! before anything is done.
//!
//! Nothing here is taken as fine because nothing speaks against it: a check, a rule, an answer or a
//! note that is not clear stops the merge, and the person is told why.
//!
//! The notes are the truth, and several editors may be open with the same ones. One at a time
//! writes them, one of all goes on with the merges, and it reads the note again before each thing
//! it does: what is said in one editor counts in all.

use super::block::Block;
use super::hub::{self, Check, Copy, Request};
use super::left::{self, fits, is_hash, noted, read, write, Lock, BROKEN};
use super::review::FileHash;
use super::shell::{End, Shell, Stop};
use super::tools::{Finder, Need};
use super::{hold, invalid, Plan, PublishAuth, Pull, Target, FLOWS};
use crate::flows::{ErrorKind, HostError};
use crate::published::is_revision;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

pub use super::hub::Passed;

/// How many times main is taken into a branch before the person is asked.
const ROUNDS: u32 = 5;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "stage", rename_all = "kebab-case")]
pub enum Stage {
    Waiting {
        /// What for, in words. None before the first look.
        why: Option<String>,
        /// It does not end by itself: a person or a rule of the repository holds it.
        blocked: bool,
        checks: Vec<Check>,
    },
    /// GitHub is being told. From here on it cannot be stopped.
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
        matches!(self, Stage::Waiting { .. } | Stage::Merging)
    }
}

fn waits(why: impl Into<String>) -> Stage {
    Stage::Waiting {
        why: Some(why.into()),
        blocked: false,
        checks: vec![],
    }
}

fn held(why: impl Into<String>) -> Stage {
    Stage::Waiting {
        why: Some(why.into()),
        blocked: true,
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

/// A pull request on its way into main.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Merge {
    pub pull: u64,
    pub url: String,
    /// Who said yes, and who merges it.
    pub account: String,
    /// Whose commits they are: `Name <address>`.
    pub author: String,
    pub branch: String,
    /// What the branch is at, as far as this app has put it there.
    pub commit: String,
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
    pub(super) fn new(plan: &Plan, pull: &Pull) -> Option<Merge> {
        let merge = Merge {
            pull: pull.number,
            url: page(pull.number),
            account: plan.account.clone(),
            author: plan.author.clone(),
            branch: plan.branch.clone(),
            commit: plan.commit.clone(),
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

    pub(super) fn goes_on(&self) -> bool {
        self.stage.goes_on()
    }

    /// Whether all of it can be what this app has noted.
    fn is_whole(&self, pull: u64) -> bool {
        let who = self.author.strip_suffix('>').unwrap_or_default();
        let commits = [Some(&self.commit), self.next.as_ref(), self.base.as_ref()];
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
        Merge {
            pull,
            url: page(pull),
            account: String::new(),
            author: String::new(),
            branch: String::new(),
            commit: String::new(),
            next: None,
            base: None,
            block: String::new(),
            folders: vec![],
            files: vec![],
            before: vec![],
            updates: 0,
            own_copy: false,
            stage: ends(format!(
                "{BROKEN}, so it is not merged by itself. The pull request is still open on GitHub, \
                 if nobody has closed it"
            )),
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

    /// Re-verifies own-copy authorization right before a mutating remote action (pushing a branch
    /// update, closing a PR, or merging), ensuring the app is still signed in as `expected`.
    fn verify_own_copy_mutation(&self, expected: &str) -> Result<(), String> {
        let auth = self.resolve_auth(true)?;
        match auth {
            PublishAuth::ApprovedGh { login } | PublishAuth::AppToken { login, .. }
                if login == expected =>
            {
                Ok(())
            }
            PublishAuth::ApprovedGh { login } | PublishAuth::AppToken { login, .. } => Err(format!(
                "{expected} said yes to it, and {login} is signed in to GitHub now"
            )),
            PublishAuth::DefaultGh => Ok(()),
        }
    }
}

/// The notes of the pull requests, a file for each, and nothing else that knows of them.
#[derive(Clone)]
struct Records(PathBuf);

impl Records {
    /// Held by whoever reads a note to write it anew: for a moment.
    fn lock(&self) -> io::Result<Lock> {
        left::lock(&self.0)
    }

    /// Held by the one editor that goes on with the merges.
    fn lead(&self) -> io::Result<Option<Lock>> {
        left::try_lock(&self.0, "merges.lock")
    }

    fn file(&self, pull: u64) -> PathBuf {
        self.0.join(format!("{pull}.json"))
    }

    /// A note as it is, letter by letter; none when there is none.
    fn text(&self, pull: u64) -> io::Result<Option<Vec<u8>>> {
        match fs::read(self.file(pull)) {
            Ok(text) => Ok(Some(text)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        }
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
        let of = |e: fs::DirEntry| {
            let name = e.file_name();
            let pull = name.to_str()?.strip_suffix(".json")?.parse().ok()?;
            match self.text(pull) {
                Ok(text) => Some(Self::of(pull, &text?)),
                Err(_) => Some(Merge::broken(pull)),
            }
        };
        let files = fs::read_dir(&self.0).into_iter().flatten().flatten();
        let mut all: Vec<Merge> = files.filter_map(of).collect();
        all.sort_by_key(|m| m.pull);
        all
    }

    /// Writes a note, and gives it as it is written. It can be read again, or it is an error.
    fn write(&self, merge: &Merge) -> io::Result<Vec<u8>> {
        let text = noted(merge)?;
        if !read::<Merge>(&text).is_some_and(|m| m.is_whole(merge.pull)) {
            return Err(io::Error::other("it could not be read again"));
        }
        write(&self.file(merge.pull), &text)?;
        Ok(text)
    }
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
    pub fn keep_in(&self, dir: PathBuf) {
        left::tidy(&dir);
        self.0.lock().unwrap().records = Some(Records(dir));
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
        // Another editor may have been faster, and may have gone on with it.
        let has = there.is_some_and(|m| {
            m.branch == merge.branch
                && (m.stage.goes_on() || matches!(m.stage, Stage::Merged { .. }))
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
                // One that nobody goes on with was left by an editor that ended.
                Stage::Merging if !matches!(records.lead(), Ok(Some(_))) => {
                    return Err(HostError::new(
                        ErrorKind::Busy,
                        "it is being merged: it cannot be stopped any more",
                    ));
                }
                _ if !merge.stage.goes_on() => return Ok(()),
                _ => {}
            }
            merge.stage = stops("You stopped it. The pull request is still open.");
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

    pub fn forget(&self, pull: u64) -> Result<(), HostError> {
        let records = self.records().ok_or_else(unknown)?;
        let _one = records.lock().map_err(crate::io)?;
        if records.get(pull)?.stage.goes_on() {
            return Err(invalid("stop it first"));
        }
        fs::remove_file(records.file(pull)).map_err(crate::io)
    }

    /// A record that cannot be read is forgotten, and its pull request closed on GitHub when it is
    /// still open, and was opened as the account that is signed in: nothing else is closed. One
    /// that was merged is not closed, and the record stays: what became of it is said instead.
    /// When it cannot be closed, the record stays too.
    pub fn close_pull(&self, follow: &Follow, pull: u64) -> Result<Option<String>, HostError> {
        self.close_pull_as(follow, pull, false)
    }

    /// Same as [`Merges::close_pull`], resolving own-copy auth when `own_copy` is true.
    pub fn close_pull_as(
        &self,
        follow: &Follow,
        pull: u64,
        own_copy: bool,
    ) -> Result<Option<String>, HostError> {
        let records = self.records().ok_or_else(unknown)?;
        let was = {
            let _one = records.lock().map_err(crate::io)?;
            let text = records.text(pull).map_err(crate::io)?.ok_or_else(unknown)?;
            if read::<Merge>(&text).is_some_and(|m| m.is_whole(pull)) {
                return Err(invalid(
                    "its record can be read: it is stopped, or merged, as any other",
                ));
            }
            text
        };
        let failed = super::progress::failed;
        let auth = follow.resolve_auth(own_copy).map_err(invalid)?;
        let Follow {
            target,
            finder,
            network,
            ..
        } = follow;
        let needs: &[Need] = if auth.uses_gh() {
            &[Need::Git, Need::Gh]
        } else {
            &[Need::Git]
        };
        let stop = Arc::default();
        let shell = Shell::open(finder, needs, target.protocol, *network, None, stop);
        let shell = &shell.map_err(failed)?.with_auth(auth);
        let seen = hub::request(shell, pull).map_err(failed)?;
        if let Some(merged) = &seen.merged {
            return Ok(Some(
                merged_as(shell, target, &seen, merged).map_err(failed)?,
            ));
        }
        if seen.state == "OPEN" {
            let me = hub::account(shell).map_err(failed)?.login;
            let by = seen.author.as_deref().unwrap_or("somebody");
            if by != me || seen.from != FLOWS || !seen.branch.starts_with("flow/") {
                return Err(invalid(format!(
                    "pull request #{pull} on GitHub was opened by {by}, from {}, and not by this                      app as {me}, so it is left as it is",
                    seen.branch
                )));
            }
            // Re-verify app sign-in right before closing the PR so sign-out mid-check never closes it.
            if own_copy {
                follow.verify_own_copy_mutation(&me).map_err(invalid)?;
            }
            hub::close(shell, pull).map_err(failed)?;
        }
        // The very record that was read: another editor may have done something with it.
        let _one = records.lock().map_err(crate::io)?;
        if records.text(pull).map_err(crate::io)?.as_deref() == Some(&*was) {
            fs::remove_file(records.file(pull)).map_err(crate::io)?;
        }
        Ok(None)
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
            return Err("a pull request is being merged");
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
            // The next look may go better.
            Err(End::Failed(f)) => waits(f.message),
        };
        // When it cannot be noted, the next look finds the same.
        let _ = self.keep(false);
    }

    /// Notes how far it is. Before anything is sent this comes first, and it ends the look when the
    /// note is not as this look has left it: somebody has stopped it, or changed it. After the
    /// `last` one it cannot be stopped any more.
    fn keep(&mut self, last: bool) -> Result<(), End> {
        let cannot = |e: io::Error| End::from(format!("it could not be noted here: {e}"));
        let _one = self.records.lock().map_err(cannot)?;
        let now = self.records.text(self.merge.pull).map_err(cannot)?;
        if self.stop.asked() || now.as_ref() != Some(&self.was) {
            return Err(End::Cancelled);
        }
        if last {
            self.stop.too_late()?;
        }
        if noted(&self.merge).map_err(cannot)? != self.was {
            self.was = self.records.write(&self.merge).map_err(cannot)?;
        }
        Ok(())
    }

    fn look(&mut self) -> Result<Stage, End> {
        if let Some(why) = self.merge.folders.iter().find_map(|f| hold(f)) {
            return Ok(stops(why));
        }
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
        if let Some(stage) = self.ended(shell, &seen, None)? {
            return Ok(stage);
        }
        if let Some(stage) = self.account(shell)? {
            return Ok(stage);
        }
        // What may only be answered by a person does not need main's newest first.
        let held = held_by_somebody(&seen);
        let mut copy = None;
        if held.is_none() && self.merge.base.as_ref() != Some(&seen.main) {
            let copy = copy.insert(self.copy(shell)?);
            self.fetch(copy)?;
            if let Some(stage) = self.take_in(copy)? {
                return Ok(stage);
            }
        }
        if let Some(stage) = passes(&seen, &hub::required(shell)?) {
            return Ok(stage);
        }
        // So far nothing speaks against it. Now with the files, and main as it is at this moment.
        let copy = match copy {
            Some(copy) => copy,
            None => self.copy(shell)?,
        };
        self.fetch(&copy)?;
        match self.take_in(&copy)? {
            Some(stage) => Ok(stage),
            None => self.merge(shell, &copy),
        }
    }

    /// Whether it has ended on GitHub, as `over` tells. Merged, it is published only when its
    /// merge is in main and has the very files that were reviewed, whoever merged it from where.
    /// `copy` is the copy of the flows that was made for this look already, if one was.
    fn ended(
        &mut self,
        shell: &Shell,
        seen: &Request,
        copy: Option<&Copy>,
    ) -> Result<Option<Stage>, End> {
        let stage = over(&mut self.merge, seen);
        let Some(Stage::Merged { merged }) = &stage else {
            return Ok(stage);
        };
        let made;
        let copy = match copy {
            Some(copy) => copy,
            None => {
                made = self.copy(shell)?;
                &made
            }
        };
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

    /// Nothing is done for anybody but the one who said yes.
    fn account(&self, shell: &Shell) -> Result<Option<Stage>, End> {
        let account = hub::account(shell)?.login;
        let other = account != self.merge.account;
        Ok(other.then(|| {
            held(format!(
                "{} said yes to it, and {account} is signed in to GitHub now",
                self.merge.account
            ))
        }))
    }

    fn copy<'s>(&self, shell: &'s Shell) -> Result<Copy<'s>, End> {
        let dir = shell.files.dir.join("flows");
        Copy::new(shell, dir, FLOWS, self.follow.target.url(FLOWS), &[])
    }

    /// The branch as GitHub has it now, and main.
    fn fetch(&self, copy: &Copy) -> Result<(), End> {
        copy.main(false)?;
        let from = format!("+refs/heads/{}:{THERE}", self.merge.branch);
        copy.fetch(&[&from], false)?;
        if copy.at(THERE)? != self.merge.commit {
            return Err("the branch is changing on GitHub".into());
        }
        Ok(())
    }

    /// Takes main into the branch when it has moved, and nothing in it is against that: always a
    /// merge on top of what is there. Nothing when the branch has it already, and has the files
    /// that were reviewed and no others.
    fn take_in(&mut self, copy: &Copy) -> Result<Option<Stage>, End> {
        let main = copy.at(hub::MAIN)?;
        let merge = &mut self.merge;
        if merge.files.len() != merge.before.len() {
            return Ok(Some(ends(BROKEN)));
        }
        for (file, before) in merge.files.iter().zip(&merge.before) {
            let path = &*file.path;
            let there = ["ls-tree", "--name-only", &main, "--", path];
            if !copy.git("git", &there)?.is_empty() {
                let why = "main has this version already, from somebody else: make a new version";
                return Ok(Some(ends(why)));
            }
            let (was, newer) = copy.around(&main, path)?;
            if newer.is_some() {
                let why = "main has a newer version now: make one that comes after it";
                return Ok(Some(ends(why)));
            }
            let same = match (&was, before) {
                (None, None) => true,
                (Some(path), Some(b)) => {
                    *path == b.path && super::check::sha256(&copy.blob(&main, path)?) == b.sha256
                }
                _ => false,
            };
            if !same {
                let why = "main has another version before this one now, so it needs a new review";
                return Ok(Some(ends(why)));
            }
        }
        if !copy.adds(&format!("{main}...{THERE}"), THERE, &merge.want())? {
            return Ok(Some(ends(OTHERS)));
        }
        if copy.git("git", &["merge-base", &main, THERE])? == main {
            merge.base = Some(main);
            return Ok(None);
        }
        if merge.updates >= ROUNDS {
            return Ok(Some(stops(format!(
                "main keeps changing: it was taken in {ROUNDS} times, and has moved again"
            ))));
        }
        let mut blobs = vec![];
        for f in &merge.files {
            let blob = copy.git("git", &["rev-parse", &format!("{THERE}:{}", f.path)])?;
            blobs.push((blob, &*f.path));
        }
        let who = merge.author.trim_end_matches('>').split_once(" <");
        let who = who.ok_or("nobody knows whose commit it is")?;
        let parents = [&*merge.commit, &*main];
        let message = format!("Merge main into {}\n", merge.branch);
        let commit = copy.commit(&main, &blobs, &parents, who, &message)?;
        if !copy.adds(&format!("{main}..{commit}"), &commit, &merge.want())? {
            return Ok(Some(ends(OTHERS)));
        }
        // Re-verify app sign-in right before recording and pushing a branch update so sign-out
        // during fetch/local-merge never pushes to GitHub.
        if self.merge.own_copy {
            if let Err(why) = self.follow.verify_own_copy_mutation(&self.merge.account) {
                return Ok(Some(stops(why)));
            }
        }
        // Noted first: a push whose answer gets lost is known again by it.
        self.merge.next = Some(commit.clone());
        self.keep(false)?;
        // Re-verify immediately after `keep()` (which may have waited for the records lock)
        // so sign-out during `keep()` reverts `merge.next` and never pushes to GitHub.
        if self.merge.own_copy {
            if let Err(why) = self.follow.verify_own_copy_mutation(&self.merge.account) {
                self.merge.next = None;
                return Ok(Some(stops(why)));
            }
        }
        let said = copy.add_to(&self.merge.branch, &commit)?;
        if !said.ok() {
            let why = format!("main could not be taken in: {}", said.why());
            return Ok(Some(waits(why)));
        }
        self.merge.taken(commit);
        self.merge.base = Some(main);
        Ok(Some(waits(NOT_STARTED)))
    }

    /// Merges it, when all of it still holds right before. From then on GitHub sees to it that the
    /// commit is this one, by its number, and that main has not moved, by main's own rule.
    fn merge(&mut self, shell: &Shell, copy: &Copy) -> Result<Stage, End> {
        let seen = hub::request(shell, self.merge.pull)?;
        if let Some(stage) = self.ended(shell, &seen, Some(copy))? {
            return Ok(stage);
        }
        if self.merge.base.as_ref() != Some(&seen.main) {
            return Ok(waits(MOVED));
        }
        let required = hub::required(shell)?;
        if let Some(stage) = passes(&seen, &required) {
            return Ok(stage);
        }
        if !hub::binds(shell, &required.unwrap_or_default().strict)? {
            return Ok(held(
                "GitHub does not say that main's rules hold for you too, so main could move unseen",
            ));
        }
        if let Some(stage) = self.account(shell)? {
            return Ok(stage);
        }
        // Re-verify app sign-in right before telling GitHub to merge so signing out mid-look
        // never completes a merge.
        if self.merge.own_copy {
            if let Err(why) = self.follow.verify_own_copy_mutation(&self.merge.account) {
                return Ok(stops(why));
            }
        }
        self.merge.stage = Stage::Merging;
        self.keep(true)?;
        // Re-verify immediately after `keep(true)` (which may have waited for the records lock)
        // so sign-out during `keep(true)` releases `stop`, reverts `Stage::Merging`, and never merges.
        if self.merge.own_copy {
            if let Err(why) = self.follow.verify_own_copy_mutation(&self.merge.account) {
                self.stop.early();
                return Ok(stops(why));
            }
        }
        let Merge {
            pull,
            branch,
            commit,
            files,
            ..
        } = &self.merge;
        let files: Vec<&str> = files.iter().map(|f| &*f.path).collect();
        let why = match hub::merge(shell, *pull, branch, commit, &files) {
            // Merged, it is published only when the merge is where anybody's would have to be:
            // somebody may have pointed it at another branch right before.
            Ok(_) => {
                let seen = hub::request(shell, self.merge.pull)?;
                return Ok(match self.ended(shell, &seen, Some(copy))? {
                    Some(stage) => stage,
                    None => waits("GitHub says it merged it, and does not show that yet"),
                });
            }
            Err(End::Failed(f)) => f.message,
            Err(end) => return Err(end),
        };
        // GitHub knows better: the answer may be what went missing.
        let seen = hub::request(shell, self.merge.pull)?;
        if let Some(stage) = self.ended(shell, &seen, Some(copy))? {
            return Ok(stage);
        }
        if self.merge.base.as_ref() != Some(&seen.main) {
            return Ok(waits(MOVED));
        }
        Ok(if why.contains("(HTTP 4") {
            stops(format!("GitHub did not merge it: {why}"))
        } else {
            waits(format!(
                "nobody can say yet whether GitHub merged it: {why}"
            ))
        })
    }
}

/// What became of a pull request that was merged, when its record cannot say what was reviewed:
/// where it went, and whether main has it. Its files cannot be told from those of another.
fn merged_as(shell: &Shell, target: &Target, seen: &Request, merged: &str) -> Result<String, End> {
    if seen.base != "main" {
        return Ok(format!(
            "It was merged on GitHub into {}, not into main, so it is not published.",
            seen.base
        ));
    }
    let copy = Copy::new(
        shell,
        shell.files.dir.join("flows"),
        FLOWS,
        target.url(FLOWS),
        &[],
    )?;
    let main = copy.main(false)?;
    if !copy
        .git("git", &["rev-list", &main])?
        .lines()
        .any(|c| c == merged)
    {
        return Ok(
            "GitHub says it was merged, and main does not have that merge, so it is not \
                   published."
                .into(),
        );
    }
    Ok(
        "It was merged into main on GitHub. What was reviewed is not known on this computer any \
        more, so whether it is what you published cannot be told here: look at it on GitHub."
            .into(),
    )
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

/// Where the branch is kept in a copy.
const THERE: &str = "refs/publish/there";

const OTHERS: &str =
    "its files on GitHub are not those that were reviewed, so it needs a new review";

const NOT_STARTED: &str = "the checks have not started yet";

const MOVED: &str = "main has just moved, and is taken in first";

/// The check that says that all of the flows repository's checks have passed, and the app on
/// GitHub that makes it: GitHub Actions. Without it nothing is merged, whatever main asks for.
const OK: (&str, u64) = ("ok", 15368);

impl Merge {
    /// The branch is at the commit that was made for it.
    fn taken(&mut self, commit: String) {
        (self.commit, self.next) = (commit, None);
        self.updates += 1;
    }
}

const BY_ANOTHER: &str = "it was merged on GitHub by somebody else, with other contents than were \
                          reviewed, so it is not what you published. Look at it there";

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
        return Some(ends("it was closed on GitHub without a merge"));
    }
    if merge.next.as_ref() == Some(&seen.head) {
        merge.taken(seen.head.clone());
    }
    if seen.head != merge.commit || seen.base != "main" {
        return Some(ends(
            "somebody changed the pull request on GitHub, so it is left to them",
        ));
    }
    let ours = seen.author.as_deref() == Some(&*merge.account)
        && (&*seen.from, &*seen.branch) == (FLOWS, &*merge.branch)
        && Block::mark(&seen.body).as_ref() == Some(&merge.block);
    (!ours).then(|| {
        ends(
            "the pull request on GitHub is not as this app opened it: by another account, from \
             another branch, or with another review in its text. Look at it there",
        )
    })
}

/// What still holds it, by its checks, the rules of main and what GitHub makes of it. The check
/// `ok` must have passed, and so must every other one: one that is missing, or was skipped where
/// it is asked for, is not a pass.
fn passes(seen: &Request, required: &Result<hub::Required, String>) -> Option<Stage> {
    let says = |stage: Stage| match stage {
        Stage::Waiting { why, blocked, .. } => Stage::Waiting {
            why,
            blocked,
            checks: seen.checks.clone(),
        },
        stage => stage,
    };
    let required = match required {
        Ok(required) => required,
        Err(why) => {
            return Some(says(held(format!(
                "what main asks for cannot be read: {why}"
            ))))
        }
    };
    let asks = if required.queue {
        "main merges with a queue, which this app does not know"
    } else if required.checks.is_empty() {
        "main asks for no check, so nothing says that it may be merged"
    } else if required.strict.is_empty() {
        "main does not ask that a branch has its newest state, so it could move unseen"
    } else {
        ""
    };
    if !asks.is_empty() {
        return Some(says(held(asks)));
    }
    let names = |all: Vec<&str>| all.join(", ");
    let of = |passed: Passed| -> Vec<&str> {
        let all = seen.checks.iter().filter(|c| c.passed == passed);
        all.map(|c| &*c.name).collect()
    };
    let failed = of(Passed::No);
    if !failed.is_empty() {
        return Some(stops(format!("a check did not pass: {}", names(failed))));
    }
    if seen.checks.is_empty() {
        return Some(says(waits(NOT_STARTED)));
    }
    if !seen.all {
        return Some(says(held("it has more checks than this app can read")));
    }
    let (mut missing, mut skipped) = (vec![], vec![]);
    let asked = required.checks.iter().map(|(name, app)| (&**name, *app));
    for (name, app) in [(OK.0, Some(OK.1))].into_iter().chain(asked) {
        let is = |c: &&Check| c.name == name && (app.is_none() || c.app == app);
        let mut runs = seen.checks.iter().filter(is).peekable();
        if runs.peek().is_none() && !missing.contains(&name) {
            missing.push(name);
        }
        if runs.any(|c| c.passed == Passed::Skipped) && !skipped.contains(&name) {
            skipped.push(name);
        }
    }
    if !skipped.is_empty() {
        let why = format!("a check was skipped that must pass: {}", names(skipped));
        return Some(stops(why));
    }
    if !missing.is_empty() {
        return Some(says(waits(format!(
            "{} has not started yet",
            names(missing)
        ))));
    }
    let running = of(Passed::NotYet);
    if !running.is_empty() {
        return Some(says(waits(format!("waiting for {}", names(running)))));
    }
    if let Some(stage) = held_by_somebody(seen) {
        return Some(stage);
    }
    match &*seen.status {
        "CLEAN" => None,
        "BLOCKED" => Some(held(
            "a rule of the repository holds it: GitHub says which on its page",
        )),
        "DIRTY" => Some(ends("it conflicts with main now: publish it again")),
        _ => Some(waits("GitHub is working out whether it can be merged")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::github::secret::{Memory, Token};
    use crate::github::GitHub;
    use crate::publish::check::sha256;
    use crate::publish::review::{Answers, Review};
    use std::io::{Read, Write};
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
        let body = format!("Note\n\n{}", Block::new(&review, &Answers::default()).text());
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
        (Merge::new(&plan, &pull).expect("whole merge"), body)
    }

    #[test]
    fn device_code_merge_completes_without_gh() {
        let root = std::env::temp_dir().join(format!(
            "flow-editor-merge-apptoken-{}",
            std::process::id()
        ));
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

        // Local mock GitHub API server requiring Bearer token; merges branch into bare main on PUT.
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
            while !stop_srv.load(Ordering::Relaxed) {
                let Ok((mut stream, _)) = listener.accept() else {
                    std::thread::sleep(Duration::from_millis(5));
                    continue;
                };
                stream.set_nonblocking(false).unwrap();
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                assert!(
                    req.contains("Authorization: Bearer sample-device-token")
                        || req.contains("authorization: Bearer sample-device-token"),
                    "missing bearer header: {req}"
                );
                let first = req.lines().next().unwrap_or("");
                let resp_body = if first.starts_with("GET /user ") {
                    r#"{"login":"device-user","id":42}"#.to_owned()
                } else if first.starts_with("GET /repos/Tam-ma/flows/rules/branches/main") {
                    serde_json::json!([{
                        "type": "required_status_checks",
                        "ruleset_id": 1,
                        "parameters": {
                            "strict_required_status_checks_policy": true,
                            "required_status_checks": [{ "context": "ok", "integration_id": 15368 }]
                        }
                    }])
                    .to_string()
                } else if first.starts_with("GET /repos/Tam-ma/flows/rulesets/1 ") {
                    r#"{"enforcement":"active","current_user_can_bypass":"never"}"#.to_owned()
                } else if first.starts_with("PUT /repos/Tam-ma/flows/pulls/7/merge ") {
                    // Advance bare main to the feature commit so `Look::ended` verifies real git.
                    let out = Command::new("git")
                        .current_dir(&bare_srv)
                        .args(["update-ref", "refs/heads/main", &head_srv])
                        .output()
                        .unwrap();
                    assert!(out.status.success());
                    merged_sha = Some(head_srv.clone());
                    serde_json::json!({ "merged": true, "sha": head_srv }).to_string()
                } else if first.starts_with("POST /graphql ") {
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
                    "{}".to_owned()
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
        merges.keep_in(records_dir);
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
    fn signed_out_own_copy_merge_stops_even_when_gh_is_signed_in() {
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
        merges.keep_in(records_dir);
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

    #[test]
    fn sign_out_during_branch_update_fetch_prevents_push() {
        let root = std::env::temp_dir().join(format!(
            "flow-editor-merge-signout-push-{}",
            std::process::id()
        ));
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

        // Advance main so `Look::take_in` needs to create a merge commit and push to the branch.
        git(&work, &["checkout", "main"]);
        fs::write(work.join("README.md"), "moved main\n").unwrap();
        git(&work, &["add", "README.md"]);
        git(&work, &["commit", "-m", "advance main"]);
        git(&work, &["push", "origin", "main"]);
        let moved_main = git(&work, &["rev-parse", "HEAD"]);

        let (merge, pr_body) = make_own_copy_merge(branch, &head_sha, file, content, "device-user");
        let signed_in = Arc::new(AtomicBool::new(true));
        let signed_in_srv = signed_in.clone();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let stop_server = Arc::new(AtomicBool::new(false));
        let stop_srv = stop_server.clone();
        let head_srv = head_sha.clone();
        let main_srv = moved_main.clone();
        let branch_srv = branch.to_owned();
        let body_srv = pr_body.clone();
        let server = std::thread::spawn(move || {
            listener.set_nonblocking(true).unwrap();
            while !stop_srv.load(Ordering::Relaxed) {
                let Ok((mut stream, _)) = listener.accept() else {
                    std::thread::sleep(Duration::from_millis(5));
                    continue;
                };
                stream.set_nonblocking(false).unwrap();
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first = req.lines().next().unwrap_or("");
                let resp_body = if first.starts_with("GET /user ") {
                    // Simulate the user signing out right as `Look` moves into fetching `main`
                    // to update the branch.
                    signed_in_srv.store(false, Ordering::SeqCst);
                    r#"{"login":"device-user","id":42}"#.to_owned()
                } else if first.starts_with("POST /graphql ") {
                    serde_json::json!({
                        "data": {
                            "repository": {
                                "main": { "target": { "oid": main_srv } },
                                "pullRequest": {
                                    "state": "OPEN",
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
                                    "mergeCommit": null,
                                    "reviewThreads": { "pageInfo": { "hasNextPage": false }, "nodes": [] },
                                    "commits": { "nodes": [{ "commit": { "oid": head_srv, "statusCheckRollup": { "contexts": { "pageInfo": { "hasNextPage": false }, "nodes": [] } } } }] }
                                }
                            }
                        }
                    })
                    .to_string()
                } else {
                    "{}".to_owned()
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp_body.len(),
                    resp_body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });

        let git_path = Finder::system()
            .find(&[Need::Git], &|_, _| Some("git version 2.40.0".into()))
            .unwrap()
            .get(Need::Git)
            .clone();
        let mut finder = Finder::default();
        finder.given.insert(Need::Git, git_path);

        let api_base = format!("http://{addr}");
        let signed_in_auth = signed_in.clone();
        let merges = Arc::new(Merges::default());
        merges.keep_in(records_dir);
        merges.add(&merge).unwrap();
        merges.follow(Follow {
            target: Target::at(&root.to_string_lossy()),
            finder,
            network: Duration::from_secs(10),
            every: Duration::from_millis(20),
            auth: Some(Arc::new(move |own_copy| {
                assert!(own_copy);
                if !signed_in_auth.load(Ordering::SeqCst) {
                    return Err("sign in to GitHub before publishing".into());
                }
                Ok(PublishAuth::AppToken {
                    login: "device-user".into(),
                    token: Arc::new(|| Ok(Token::new("sample-device-token".into()).unwrap())),
                    api_base: api_base.clone(),
                })
            })),
        });

        let deadline = Instant::now() + Duration::from_secs(15);
        let stage = loop {
            let all = merges.all();
            if let Some(m) = all.first() {
                if matches!(m.stage, Stage::Stopped { .. })
                    || matches!(&m.stage, Stage::Waiting { why: Some(w), .. } if w == NOT_STARTED)
                {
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

        // Must stop with sign-in-required and NEVER push a merge commit to the remote branch!
        match stage {
            Stage::Stopped { why, again } => {
                assert!(again);
                assert!(why.to_lowercase().contains("sign in"), "{why}");
            }
            other => panic!("expected Stopped after sign-out before push, got {other:?}"),
        }
        let remote_tip = git(&bare, &["rev-parse", &format!("refs/heads/{branch}")]);
        assert_eq!(
            remote_tip, head_sha,
            "branch must NOT be pushed after sign-out"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sign_out_before_close_pull_prevents_closing_pr() {
        let root = std::env::temp_dir().join(format!(
            "flow-editor-merge-signout-close-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        let records_dir = root.join("records");
        fs::create_dir_all(&records_dir).unwrap();
        // Write a broken record for pull #7 so `close_pull_as` runs.
        fs::write(records_dir.join("7.json"), b"{not valid json").unwrap();

        let signed_in = Arc::new(AtomicBool::new(true));
        let signed_in_srv = signed_in.clone();
        let closed_called = Arc::new(AtomicBool::new(false));
        let closed_srv = closed_called.clone();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let stop_server = Arc::new(AtomicBool::new(false));
        let stop_srv = stop_server.clone();
        let server = std::thread::spawn(move || {
            listener.set_nonblocking(true).unwrap();
            while !stop_srv.load(Ordering::Relaxed) {
                let Ok((mut stream, _)) = listener.accept() else {
                    std::thread::sleep(Duration::from_millis(5));
                    continue;
                };
                stream.set_nonblocking(false).unwrap();
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first = req.lines().next().unwrap_or("");
                let resp_body = if first.starts_with("PATCH /repos/Tam-ma/flows/pulls/7 ") {
                    closed_srv.store(true, Ordering::SeqCst);
                    r#"{"state":"closed"}"#.to_owned()
                } else if first.starts_with("GET /user ") {
                    // Simulate signing out right before `hub::close` runs.
                    signed_in_srv.store(false, Ordering::SeqCst);
                    r#"{"login":"device-user","id":42}"#.to_owned()
                } else if first.starts_with("POST /graphql ") {
                    serde_json::json!({
                        "data": {
                            "repository": {
                                "main": { "target": { "oid": "0123456789abcdef0123456789abcdef01234567" } },
                                "pullRequest": {
                                    "state": "OPEN",
                                    "isDraft": false,
                                    "baseRefName": "main",
                                    "headRefOid": "0123456789abcdef0123456789abcdef01234567",
                                    "mergeStateStatus": "CLEAN",
                                    "reviewDecision": null,
                                    "author": { "login": "device-user" },
                                    "headRefName": "flow/lite-sample-1.0.0",
                                    "headRepository": { "nameWithOwner": "Tam-ma/flows" },
                                    "isCrossRepository": false,
                                    "body": "",
                                    "mergeCommit": null,
                                    "reviewThreads": { "pageInfo": { "hasNextPage": false }, "nodes": [] },
                                    "commits": { "nodes": [] }
                                }
                            }
                        }
                    })
                    .to_string()
                } else {
                    "{}".to_owned()
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp_body.len(),
                    resp_body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });

        let git_path = Finder::system()
            .find(&[Need::Git], &|_, _| Some("git version 2.40.0".into()))
            .unwrap()
            .get(Need::Git)
            .clone();
        let mut finder = Finder::default();
        finder.given.insert(Need::Git, git_path);

        let api_base = format!("http://{addr}");
        let signed_in_auth = signed_in.clone();
        let follow = Follow {
            target: Target::at(&root.to_string_lossy()),
            finder,
            network: Duration::from_secs(10),
            every: Duration::from_millis(20),
            auth: Some(Arc::new(move |own_copy| {
                assert!(own_copy);
                if !signed_in_auth.load(Ordering::SeqCst) {
                    return Err("sign in to GitHub before publishing".into());
                }
                Ok(PublishAuth::AppToken {
                    login: "device-user".into(),
                    token: Arc::new(|| Ok(Token::new("sample-device-token".into()).unwrap())),
                    api_base: api_base.clone(),
                })
            })),
        };

        let merges = Merges::default();
        merges.keep_in(records_dir.clone());
        let res = merges.close_pull_as(&follow, 7, true);
        stop_server.store(true, Ordering::Relaxed);
        server.join().unwrap();

        let err = res.expect_err("close_pull_as must fail after sign-out");
        assert!(err.message.to_lowercase().contains("sign in"), "{err:?}");
        assert!(
            !closed_called.load(Ordering::SeqCst),
            "PR must NOT be closed after sign-out"
        );
        assert!(
            records_dir.join("7.json").exists(),
            "record must remain when close was refused"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sign_out_during_keep_before_branch_push_reverts_next_and_prevents_push() {
        use std::sync::atomic::AtomicUsize;
        let root = std::env::temp_dir().join(format!(
            "flow-editor-merge-keep-push-{}",
            std::process::id()
        ));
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

        // Advance main so `Look::take_in` wants to push a merge commit.
        git(&work, &["checkout", "main"]);
        fs::write(work.join("README.md"), "moved main\n").unwrap();
        git(&work, &["add", "README.md"]);
        git(&work, &["commit", "-m", "advance main"]);
        git(&work, &["push", "origin", "main"]);
        let moved_main = git(&work, &["rev-parse", "HEAD"]);

        let (merge, pr_body) = make_own_copy_merge(branch, &head_sha, file, content, "device-user");

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let stop_server = Arc::new(AtomicBool::new(false));
        let stop_srv = stop_server.clone();
        let head_srv = head_sha.clone();
        let main_srv = moved_main.clone();
        let branch_srv = branch.to_owned();
        let body_srv = pr_body.clone();
        let server = std::thread::spawn(move || {
            listener.set_nonblocking(true).unwrap();
            while !stop_srv.load(Ordering::Relaxed) {
                let Ok((mut stream, _)) = listener.accept() else {
                    std::thread::sleep(Duration::from_millis(5));
                    continue;
                };
                stream.set_nonblocking(false).unwrap();
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first = req.lines().next().unwrap_or("");
                let resp_body = if first.starts_with("GET /user ") {
                    r#"{"login":"device-user","id":42}"#.to_owned()
                } else if first.starts_with("POST /graphql ") {
                    serde_json::json!({
                        "data": {
                            "repository": {
                                "main": { "target": { "oid": main_srv } },
                                "pullRequest": {
                                    "state": "OPEN",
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
                                    "mergeCommit": null,
                                    "reviewThreads": { "pageInfo": { "hasNextPage": false }, "nodes": [] },
                                    "commits": { "nodes": [{ "commit": { "oid": head_srv, "statusCheckRollup": { "contexts": { "pageInfo": { "hasNextPage": false }, "nodes": [] } } } }] }
                                }
                            }
                        }
                    })
                    .to_string()
                } else {
                    "{}".to_owned()
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp_body.len(),
                    resp_body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });

        let git_path = Finder::system()
            .find(&[Need::Git], &|_, _| Some("git version 2.40.0".into()))
            .unwrap()
            .get(Need::Git)
            .clone();
        let mut finder = Finder::default();
        finder.given.insert(Need::Git, git_path);

        let api_base = format!("http://{addr}");
        let calls = Arc::new(AtomicUsize::new(0));
        let signed_in = Arc::new(AtomicBool::new(true));
        let calls_auth = calls.clone();
        let signed_in_auth = signed_in.clone();
        let records_lock_dir = records_dir.clone();

        let merges = Arc::new(Merges::default());
        merges.keep_in(records_dir.clone());
        merges.add(&merge).unwrap();
        merges.follow(Follow {
            target: Target::at(&root.to_string_lossy()),
            finder,
            network: Duration::from_secs(10),
            every: Duration::from_millis(20),
            auth: Some(Arc::new(move |own_copy| {
                assert!(own_copy);
                let n = calls_auth.fetch_add(1, Ordering::SeqCst);
                if !signed_in_auth.load(Ordering::SeqCst) {
                    return Err("sign in to GitHub before publishing".into());
                }
                if n == 1 {
                    // Pre-keep check inside `take_in`: hold the records lock so `keep()` blocks,
                    // flip to signed-out while `keep()` waits, then release the lock.
                    let lock = left::lock(&records_lock_dir).unwrap();
                    let signed_in_bg = signed_in_auth.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(40));
                        signed_in_bg.store(false, Ordering::SeqCst);
                        drop(lock);
                    });
                }
                Ok(PublishAuth::AppToken {
                    login: "device-user".into(),
                    token: Arc::new(|| Ok(Token::new("sample-device-token".into()).unwrap())),
                    api_base: api_base.clone(),
                })
            })),
        });

        let deadline = Instant::now() + Duration::from_secs(15);
        let final_merge = loop {
            let all = merges.all();
            if let Some(m) = all.first() {
                if matches!(m.stage, Stage::Stopped { .. })
                    || matches!(&m.stage, Stage::Waiting { why: Some(w), .. } if w == NOT_STARTED)
                {
                    break m.clone();
                }
            }
            assert!(Instant::now() < deadline, "timed out: {:?}", merges.all());
            std::thread::sleep(Duration::from_millis(20));
        };
        merges.close();
        merges.end(Duration::from_secs(5));
        stop_server.store(true, Ordering::Relaxed);
        server.join().unwrap();

        match &final_merge.stage {
            Stage::Stopped { why, again } => {
                assert!(*again);
                assert!(why.to_lowercase().contains("sign in"), "{why}");
            }
            other => panic!("expected Stopped after sign-out during keep(), got {other:?}"),
        }
        assert_eq!(
            final_merge.next, None,
            "persisted merge.next must be reverted when sign-out happens during keep()"
        );
        let remote_tip = git(&bare, &["rev-parse", &format!("refs/heads/{branch}")]);
        assert_eq!(
            remote_tip, head_sha,
            "branch must NOT be pushed when sign-out happens during keep()"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sign_out_during_keep_before_merge_reverts_merging_and_prevents_merge() {
        use std::sync::atomic::AtomicUsize;
        let root = std::env::temp_dir().join(format!(
            "flow-editor-merge-keep-merge-{}",
            std::process::id()
        ));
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

        let merge_put_called = Arc::new(AtomicBool::new(false));
        let merge_put_srv = merge_put_called.clone();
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
            while !stop_srv.load(Ordering::Relaxed) {
                let Ok((mut stream, _)) = listener.accept() else {
                    std::thread::sleep(Duration::from_millis(5));
                    continue;
                };
                stream.set_nonblocking(false).unwrap();
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first = req.lines().next().unwrap_or("");
                let resp_body = if first.starts_with("GET /user ") {
                    r#"{"login":"device-user","id":42}"#.to_owned()
                } else if first.starts_with("GET /repos/Tam-ma/flows/rules/branches/main") {
                    serde_json::json!([{
                        "type": "required_status_checks",
                        "ruleset_id": 1,
                        "parameters": {
                            "strict_required_status_checks_policy": true,
                            "required_status_checks": [{ "context": "ok", "integration_id": 15368 }]
                        }
                    }])
                    .to_string()
                } else if first.starts_with("GET /repos/Tam-ma/flows/rulesets/1 ") {
                    r#"{"enforcement":"active","current_user_can_bypass":"never"}"#.to_owned()
                } else if first.starts_with("PUT /repos/Tam-ma/flows/pulls/7/merge ") {
                    merge_put_srv.store(true, Ordering::SeqCst);
                    let out = Command::new("git")
                        .current_dir(&bare_srv)
                        .args(["update-ref", "refs/heads/main", &head_srv])
                        .output()
                        .unwrap();
                    assert!(out.status.success());
                    merged_sha = Some(head_srv.clone());
                    serde_json::json!({ "merged": true, "sha": head_srv }).to_string()
                } else if first.starts_with("POST /graphql ") {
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
                    "{}".to_owned()
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp_body.len(),
                    resp_body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });

        let git_path = Finder::system()
            .find(&[Need::Git], &|_, _| Some("git version 2.40.0".into()))
            .unwrap()
            .get(Need::Git)
            .clone();
        let mut finder = Finder::default();
        finder.given.insert(Need::Git, git_path);

        let api_base = format!("http://{addr}");
        let calls = Arc::new(AtomicUsize::new(0));
        let signed_in = Arc::new(AtomicBool::new(true));
        let calls_auth = calls.clone();
        let signed_in_auth = signed_in.clone();
        let records_lock_dir = records_dir.clone();

        let merges = Arc::new(Merges::default());
        merges.keep_in(records_dir.clone());
        merges.add(&merge).unwrap();
        merges.follow(Follow {
            target: Target::at(&root.to_string_lossy()),
            finder,
            network: Duration::from_secs(10),
            every: Duration::from_millis(20),
            auth: Some(Arc::new(move |own_copy| {
                assert!(own_copy);
                let n = calls_auth.fetch_add(1, Ordering::SeqCst);
                if !signed_in_auth.load(Ordering::SeqCst) {
                    return Err("sign in to GitHub before publishing".into());
                }
                if n == 1 {
                    // Pre-keep check inside `merge()`: hold the records lock so `keep(true)` blocks,
                    // flip to signed-out while `keep(true)` waits, then release the lock.
                    let lock = left::lock(&records_lock_dir).unwrap();
                    let signed_in_bg = signed_in_auth.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(40));
                        signed_in_bg.store(false, Ordering::SeqCst);
                        drop(lock);
                    });
                }
                Ok(PublishAuth::AppToken {
                    login: "device-user".into(),
                    token: Arc::new(|| Ok(Token::new("sample-device-token".into()).unwrap())),
                    api_base: api_base.clone(),
                })
            })),
        });

        let deadline = Instant::now() + Duration::from_secs(15);
        let final_merge = loop {
            let all = merges.all();
            if let Some(m) = all.first() {
                if matches!(m.stage, Stage::Merged { .. } | Stage::Stopped { .. }) {
                    break m.clone();
                }
            }
            assert!(Instant::now() < deadline, "timed out: {:?}", merges.all());
            std::thread::sleep(Duration::from_millis(20));
        };
        merges.close();
        merges.end(Duration::from_secs(5));
        stop_server.store(true, Ordering::Relaxed);
        server.join().unwrap();

        match &final_merge.stage {
            Stage::Stopped { why, again } => {
                assert!(*again);
                assert!(why.to_lowercase().contains("sign in"), "{why}");
            }
            other => panic!("expected Stopped after sign-out during keep(true), got {other:?}"),
        }
        assert!(
            !merge_put_called.load(Ordering::SeqCst),
            "PR must NOT be merged when sign-out happens during keep(true)"
        );
        let _ = fs::remove_dir_all(&root);
    }
}
