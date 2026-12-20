//! What happens once a pull request is open. The person's yes was also to the merge: the app does
//! it by itself, with their `gh`, once GitHub says that every check has passed, and only for the
//! very files that were reviewed. Until then each pull request is noted on this computer, without
//! any text of a flow, so that the next editor goes on. What the note says is asked of GitHub
//! again before anything is done.

use super::hub::{self, Check, Copy, Request};
use super::left::write;
use super::review::FileHash;
use super::shell::{End, Shell, Stop};
use super::tools::{Finder, Need};
use super::{invalid, Plan, Pull, Target, FLOWS};
use crate::flows::{ErrorKind, HostError};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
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
        commit: String,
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
    pub files: Vec<FileHash>,
    /// The version of each that main had before it.
    pub before: Vec<Option<FileHash>>,
    /// How many times main was taken in.
    pub updates: u32,
    #[serde(flatten)]
    pub stage: Stage,
}

impl Merge {
    pub(super) fn new(plan: &Plan, pull: &Pull) -> Merge {
        Merge {
            pull: pull.number,
            url: pull.url.clone(),
            account: plan.account.clone(),
            author: plan.author.clone(),
            branch: plan.branch.clone(),
            commit: plan.commit.clone(),
            next: None,
            base: None,
            files: plan.review.files.clone(),
            before: plan.before.clone(),
            updates: 0,
            stage: Stage::Waiting {
                why: None,
                blocked: false,
                checks: vec![],
            },
        }
    }

    /// The files, by what they must hold.
    fn want(&self) -> BTreeMap<&str, String> {
        let all = self.files.iter();
        all.map(|f| (&*f.path, f.sha256.clone())).collect()
    }
}

/// How to go on with what is open.
pub struct Follow {
    pub target: Target,
    pub finder: Finder,
    /// How long one thing over the network may take.
    pub network: Duration,
    /// How long to wait between two looks at GitHub.
    pub every: Duration,
}

#[derive(Default)]
struct Now {
    dir: Option<PathBuf>,
    all: Vec<Merge>,
    /// The one that is looked at.
    at: Option<(u64, Arc<Stop>)>,
    /// Somebody goes on with them.
    followed: bool,
    over: bool,
}

impl Now {
    /// Takes in how one stands now, and notes it.
    fn set(&mut self, merge: &Merge) -> std::io::Result<()> {
        match self.all.iter_mut().find(|m| m.pull == merge.pull) {
            Some(m) => *m = merge.clone(),
            None => self.all.push(merge.clone()),
        }
        match &self.dir {
            Some(dir) => write(
                &dir.join(format!("{}.json", merge.pull)),
                &serde_json::to_vec(merge)?,
            ),
            None => Ok(()),
        }
    }

    fn get(&mut self, pull: u64) -> Result<&mut Merge, HostError> {
        let one = self.all.iter_mut().find(|m| m.pull == pull);
        one.ok_or_else(|| HostError::new(ErrorKind::Missing, "that pull request is not followed"))
    }
}

/// The pull requests this app has opened and not yet forgotten.
#[derive(Default)]
pub struct Merges(Mutex<Now>, Condvar);

impl Merges {
    pub fn keep_in(&self, dir: PathBuf) {
        let files = fs::read_dir(&dir).into_iter().flatten().flatten();
        let mut all: Vec<Merge> = files
            .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
            .filter_map(|e| serde_json::from_slice(&fs::read(e.path()).ok()?).ok())
            .collect();
        all.sort_by_key(|m| m.pull);
        let mut now = self.0.lock().unwrap();
        (now.dir, now.all) = (Some(dir), all);
        self.1.notify_all();
    }

    pub(super) fn add(&self, merge: Merge) {
        // Without a note it is followed for as long as the app is open.
        let _ = self.0.lock().unwrap().set(&merge);
        self.1.notify_all();
    }

    pub fn all(&self) -> Vec<Merge> {
        self.0.lock().unwrap().all.clone()
    }

    pub fn stop(&self, pull: u64) -> Result<(), HostError> {
        let mut now = self.0.lock().unwrap();
        let mut merge = now.get(pull)?.clone();
        if let Stage::Merged { .. } = merge.stage {
            return Err(invalid("it is merged already"));
        }
        let at = now.at.as_ref().filter(|(n, _)| *n == pull);
        if at.is_some_and(|(_, stop)| !stop.ask()) {
            return Err(HostError::new(
                ErrorKind::Busy,
                "it is being merged: it cannot be stopped any more",
            ));
        }
        if merge.stage.goes_on() {
            merge.stage = stops("You stopped it. The pull request is still open.");
            now.set(&merge).map_err(crate::io)?;
        }
        Ok(())
    }

    pub fn resume(&self, pull: u64) -> Result<(), HostError> {
        let mut now = self.0.lock().unwrap();
        let mut merge = now.get(pull)?.clone();
        match &merge.stage {
            Stage::Stopped { again: true, .. } => {}
            Stage::Stopped { why, .. } => return Err(invalid(why.clone())),
            _ => return Ok(()),
        }
        merge.updates = 0;
        merge.stage = Stage::Waiting {
            why: None,
            blocked: false,
            checks: vec![],
        };
        now.set(&merge).map_err(crate::io)?;
        self.1.notify_all();
        Ok(())
    }

    pub fn forget(&self, pull: u64) -> Result<(), HostError> {
        let mut now = self.0.lock().unwrap();
        if now.get(pull)?.stage.goes_on() {
            return Err(invalid("stop it first"));
        }
        now.all.retain(|m| m.pull != pull);
        if let Some(dir) = &now.dir {
            let _ = fs::remove_file(dir.join(format!("{pull}.json")));
        }
        Ok(())
    }

    /// Goes on with all of them, on a thread of its own, until [`Merges::close`].
    pub fn follow(self: &Arc<Self>, follow: Follow) {
        let mut now = self.0.lock().unwrap();
        if std::mem::replace(&mut now.followed, true) || now.over {
            return;
        }
        let own = self.clone();
        let work = move || {
            while let Some(todo) = own.next() {
                for pull in todo {
                    own.look_at(pull, &follow);
                }
                let now = own.0.lock().unwrap();
                if !now.over {
                    drop(own.1.wait_timeout(now, follow.every));
                }
            }
            own.0.lock().unwrap().followed = false;
            own.1.notify_all();
        };
        let thread = std::thread::Builder::new().name("merge".into());
        now.followed = thread.spawn(work).is_ok();
    }

    /// Those that go on, once there are some. None when it is over.
    fn next(&self) -> Option<Vec<u64>> {
        let mut now = self.0.lock().unwrap();
        loop {
            if now.over {
                return None;
            }
            let open = now.all.iter().filter(|m| m.stage.goes_on());
            let open: Vec<u64> = open.map(|m| m.pull).collect();
            if !open.is_empty() {
                return Some(open);
            }
            now = self.1.wait(now).unwrap();
        }
    }

    fn look_at(&self, pull: u64, follow: &Follow) {
        let stop = Arc::<Stop>::default();
        let mut merge = {
            let mut now = self.0.lock().unwrap();
            let Ok(merge) = now.get(pull).cloned() else {
                return;
            };
            if now.over || !merge.stage.goes_on() {
                return;
            }
            now.at = Some((pull, stop.clone()));
            merge
        };
        let seen = Look {
            merges: self,
            follow,
            stop: &stop,
        }
        .look(&mut merge);
        let mut now = self.0.lock().unwrap();
        now.at = None;
        self.1.notify_all();
        let stage = match seen {
            Ok(stage) => stage,
            // By the person, who is told already, or by the end of the app.
            Err(End::Cancelled) => return,
            // The next look may go better.
            Err(End::Failed(f)) => waits(f.message),
        };
        // The person may have stopped it at the last moment.
        if now.get(pull).is_ok_and(|m| m.stage.goes_on()) {
            merge.stage = stage;
            let _ = now.set(&merge);
        }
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
    merges: &'a Merges,
    follow: &'a Follow,
    stop: &'a Arc<Stop>,
}

impl Look<'_> {
    fn look(&self, merge: &mut Merge) -> Result<Stage, End> {
        let Follow {
            target,
            finder,
            network,
            ..
        } = self.follow;
        let needs = [Need::Git, Need::Gh];
        let stop = self.stop.clone();
        let shell = &Shell::open(finder, &needs, target.protocol, *network, None, stop)?;
        let seen = hub::request(shell, merge.pull)?;
        if let Some(stage) = over(merge, &seen) {
            return Ok(stage);
        }
        let account = hub::account(shell)?.login;
        if account != merge.account {
            return Ok(held(format!(
                "{} said yes to it, and {account} is signed in to GitHub now",
                merge.account
            )));
        }
        // What may only be answered by a person does not need main's newest first.
        let held = self.held(&seen);
        let mut copy = None;
        if held.is_none() && merge.base.as_ref() != Some(&seen.main) {
            let copy = copy.insert(self.copy(shell, merge)?);
            if let Some(stage) = self.take_in(copy, merge)? {
                return Ok(stage);
            }
        }
        if let Some(stage) = checks(&seen, hub::required(shell)?) {
            return Ok(stage);
        }
        if let Some(stage) = held {
            return Ok(stage);
        }
        match &*seen.status {
            "CLEAN" | "HAS_HOOKS" | "UNSTABLE" => {}
            "BLOCKED" => {
                return Ok(self::held(
                    "a rule of the repository holds it: GitHub says which on its page",
                ))
            }
            "DIRTY" => return Ok(ends("it conflicts with main now: publish it again")),
            _ => return Ok(waits("GitHub is working out whether it can be merged")),
        }
        let copy = match copy {
            Some(copy) => copy,
            None => self.copy(shell, merge)?,
        };
        let changes = format!("{}...{}", seen.main, merge.commit);
        if !copy.adds(&changes, &merge.commit, &merge.want())? {
            return Ok(ends(OTHERS));
        }
        self.merge(shell, merge)
    }

    /// What only a person can do something about.
    fn held(&self, seen: &Request) -> Option<Stage> {
        let blocked = seen.status == "BLOCKED";
        let why = if seen.draft {
            "somebody made it a draft on GitHub"
        } else if seen.review.as_deref() == Some("CHANGES_REQUESTED") {
            "somebody asked for changes on GitHub"
        } else if seen.review.as_deref() == Some("REVIEW_REQUIRED") {
            "GitHub asks for the approval of another person"
        } else if blocked && seen.talks {
            "a conversation on GitHub is not resolved yet"
        } else {
            return None;
        };
        Some(held(why))
    }

    /// The branch as GitHub has it, and main.
    fn copy<'s>(&self, shell: &'s Shell, merge: &Merge) -> Result<Copy<'s>, End> {
        let dir = shell.files.dir.join("flows");
        let copy = Copy::new(shell, dir, FLOWS, self.follow.target.url(FLOWS), &[])?;
        copy.main(false)?;
        let from = format!("+refs/heads/{}:{THERE}", merge.branch);
        copy.fetch(&[&from], false)?;
        if copy.at(THERE)? != merge.commit {
            return Err("the branch is changing on GitHub".into());
        }
        Ok(copy)
    }

    /// Takes main into the branch when it has moved, and nothing in it is against that: always a
    /// merge on top of what is there. Nothing when the branch has it already.
    fn take_in(&self, copy: &Copy, merge: &mut Merge) -> Result<Option<Stage>, End> {
        let main = copy.at(hub::MAIN)?;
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
        // Noted first: a push whose answer gets lost is known again by it.
        merge.next = Some(commit.clone());
        self.note(merge)?;
        let said = copy.add_to(&merge.branch, &commit)?;
        if !said.ok() {
            let why = format!("main could not be taken in: {}", said.why());
            return Ok(Some(waits(why)));
        }
        merge.taken(commit);
        merge.base = Some(main);
        Ok(Some(waits(NOT_STARTED)))
    }

    fn note(&self, merge: &Merge) -> Result<(), End> {
        let mut now = self.merges.0.lock().unwrap();
        if self.stop.asked() {
            return Err(End::Cancelled);
        }
        now.set(merge)
            .map_err(|e| format!("it could not be noted here: {e}").into())
    }

    fn merge(&self, shell: &Shell, merge: &mut Merge) -> Result<Stage, End> {
        if hub::account(shell)?.login != merge.account {
            return Err("another account is signed in to GitHub now".into());
        }
        self.stop.too_late()?;
        merge.stage = Stage::Merging;
        self.note(merge)?;
        let why = match hub::merge(shell, merge.pull, &merge.commit) {
            Ok(commit) => return Ok(Stage::Merged { commit }),
            Err(End::Failed(f)) => f.message,
            Err(end) => return Err(end),
        };
        // GitHub knows better: the answer may be what went missing.
        let seen = hub::request(shell, merge.pull)?;
        Ok(over(merge, &seen).unwrap_or_else(|| stops(format!("GitHub did not merge it: {why}"))))
    }
}

/// Where the branch is kept in a copy.
const THERE: &str = "refs/publish/there";

const OTHERS: &str =
    "its files on GitHub are not those that were reviewed, so it needs a new review";

const NOT_STARTED: &str = "the checks have not started yet";

impl Merge {
    /// The branch is at the commit that was made for it.
    fn taken(&mut self, commit: String) {
        (self.commit, self.next) = (commit, None);
        self.updates += 1;
    }
}

/// Whether it has ended on GitHub, or is not what was sent any more.
fn over(merge: &mut Merge, seen: &Request) -> Option<Stage> {
    if let Some(commit) = &seen.merged {
        return Some(Stage::Merged {
            commit: commit.clone(),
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
    None
}

/// What the checks still hold it for. Every one must have passed, and those that main asks for must
/// be among them: one that is missing is not a pass.
fn checks(seen: &Request, required: Result<hub::Required, String>) -> Option<Stage> {
    let says = |stage: Stage| match stage {
        Stage::Waiting { why, blocked, .. } => Stage::Waiting {
            why,
            blocked,
            checks: seen.checks.clone(),
        },
        stage => stage,
    };
    let names = |all: Vec<&str>| all.join(", ");
    let of = |passed: Passed| -> Vec<&str> {
        let all = seen.checks.iter().filter(|c| c.passed == passed);
        all.map(|c| &*c.name).collect()
    };
    let required = match required {
        Ok(required) => required,
        Err(why) => {
            return Some(says(held(format!(
                "what main asks for cannot be read: {why}"
            ))))
        }
    };
    if required.queue {
        return Some(says(held(
            "main merges with a queue, which this app does not know",
        )));
    }
    if required.checks.is_empty() {
        return Some(says(held(
            "main asks for no check, so nothing says that it may be merged",
        )));
    }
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
    let there = |(name, app): &&(String, Option<u64>)| {
        let is = |c: &&Check| c.name == *name && (app.is_none() || c.app == *app);
        !seen.checks.iter().any(|c| is(&c))
    };
    let missing: Vec<&str> = required
        .checks
        .iter()
        .filter(there)
        .map(|(n, _)| &**n)
        .collect();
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
    None
}
