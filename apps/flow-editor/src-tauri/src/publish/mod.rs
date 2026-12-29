//! Publishing: a pull request in the flows repository, made of files of the person's flows
//! checkout.
//!
//! All of it happens in a repository of its own, in a temporary folder: the person's checkout is
//! only read. Nothing is sent before the person has seen what it is and said yes. GitHub is asked
//! and told through the person's own `gh`, whose token the app never reads, or with the app's own
//! sign-in, which it reads from the keychain and never logs. Once the pull request is open nothing
//! more is asked or told: people do the rest on GitHub.

pub mod agent;
pub mod block;
mod check;
pub mod commands;
mod hub;
mod job;
mod left;
pub mod progress;
pub mod review;
pub(crate) mod shell;
mod strict;
pub mod tools;

use crate::flows::{ErrorKind, HostError, LIMIT};
use crate::layout::{is_id_in, Layout};
use crate::published::slashed;
use crate::{flows, io};
use agent::Agent;
use left::Notes;
pub use left::{Broken, Busy, Left, Never, Place, Unnoted, Version};
use review::{Answers, FileHash, Open, Past, Review};
use serde::{Deserialize, Serialize};
use shell::{Shell, Stop};
use std::collections::btree_map::{BTreeMap, Entry};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;
use tools::{Finder, Missing};

/// The folders of the flows repository, and why one takes no flows from here for now. None of the
/// flows in a publish may be from a folder that is on hold.
const HOLDS: [(&str, Option<&str>); 4] = [
    ("shared", Some(NO_CHECKS)),
    ("local", Some(NO_CHECKS)),
    ("lite", None),
    // Not to be lifted before a publish counts the number of a Brain version anew: Elsa's `version`
    // is its place among the files on disk, drafts too, and a draft that stays behind would leave a
    // gap on main. `counts_the_number_of_a_brain_version_before_the_hold_is_lifted` holds you to it.
    (
        "brain",
        Some("Publishing Brain flows is on hold for now: the products are not ready for new versions."),
    ),
];

/// The flows repository's check refuses a flow of a folder without a product to check it with.
const NO_CHECKS: &str =
    "Publishing Desktop's flows is on hold for now: the products have no checks for these flows yet.";

fn hold(folder: &str) -> Option<&'static str> {
    HOLDS.iter().find(|(name, _)| *name == folder)?.1
}

/// The repository the flows are in.
const FLOWS: &str = "Tam-ma/flows";

/// Where the repositories are.
#[derive(Debug, Clone)]
pub struct Target {
    base: String,
    /// The protocol that goes with it, as git names it.
    protocol: &'static str,
}

impl Target {
    pub fn github() -> Target {
        Target {
            base: "https://github.com".into(),
            protocol: "https",
        }
    }

    /// A folder with bare repositories, for the tests.
    pub fn at(folder: &str) -> Target {
        Target {
            base: folder.into(),
            protocol: "file",
        }
    }

    fn url(&self, repository: &str) -> String {
        format!("{}/{repository}.git", self.base)
    }

    /// Whether an address, as a checkout's `origin` has it, is the repository's.
    fn is(&self, url: &str, repository: &str) -> bool {
        // Windows writes a folder with either kind of slash.
        let url = url.trim().replace('\\', "/");
        let path = if self.protocol == "file" {
            let base = self.base.replace('\\', "/");
            url.strip_prefix(&base)
                .and_then(|p| p.strip_prefix('/'))
                .or_else(|| on_github(&url))
        } else {
            on_github(&url)
        };
        path.is_some_and(|p| {
            let p = p.trim_end_matches('/');
            p.strip_suffix(".git")
                .unwrap_or(p)
                .eq_ignore_ascii_case(repository)
        })
    }
}

/// The path in an address of github.com itself: `https://`, `ssh://`, or `git@github.com:path`.
fn on_github(url: &str) -> Option<&str> {
    let (place, path) = match url.split_once("://") {
        Some((scheme, rest)) => {
            let port = match &*scheme.to_ascii_lowercase() {
                "https" => ":443",
                "ssh" => ":22",
                _ => return None,
            };
            let (place, path) = rest.split_once('/')?;
            (place.strip_suffix(port).unwrap_or(place), path)
        }
        None => url.split_once(':')?,
    };
    let host = place.rsplit_once('@').map_or(place, |(_, host)| host);
    let path = path.trim_start_matches('/');
    host.eq_ignore_ascii_case("github.com").then_some(path)
}

/// A version to publish.
#[derive(Debug, Clone, Deserialize)]
pub struct Chosen {
    /// The path from the checkout's root, with `/`.
    pub file: String,
    pub id: String,
    pub version: String,
    /// The text the page has checked. The file must have it still.
    pub text: String,
    /// The changelog note.
    pub note: String,
    /// What changed since the version before it, in words, for the review.
    #[serde(default)]
    pub changes: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Request {
    /// What changes, for the title.
    pub summary: String,
    /// The first gives the pull request its name.
    pub flows: Vec<Chosen>,
    /// The agent to review with, from now on: the one that the person was shown. Without one nobody
    /// reviews it: another editor may have changed which one is remembered.
    #[serde(default)]
    pub agent: Option<String>,
    /// What a review needs to judge them, each with its name: the schema, the catalog.
    #[serde(default)]
    pub reference: Vec<(String, String)>,
}

/// How publishing authenticates with GitHub and git.
#[derive(Clone, Default)]
pub enum PublishAuth {
    /// Developer folder mode: authenticates through the person's `gh` CLI.
    #[default]
    DefaultGh,
    /// App's own GitHub copy signed in via `gh`: refuses if `gh` switched to another account.
    ApprovedGh { login: String },
    /// App's own GitHub copy signed in via device code (OAuth token kept in keychain).
    AppToken {
        login: String,
        /// Reads the token on demand; never stored in plain text or logged.
        token: Arc<dyn Fn() -> Result<crate::github::secret::Token, String> + Send + Sync>,
        /// Base URL for GitHub's API (`https://api.github.com` in production; local server in tests).
        api_base: String,
    },
}

impl PublishAuth {
    pub fn uses_gh(&self) -> bool {
        !matches!(self, PublishAuth::AppToken { .. })
    }
}

/// Where everything is.
pub struct Setup {
    pub target: Target,
    pub finder: Finder,
    /// The flows checkout.
    pub flows: PathBuf,
    /// How long one thing over the network may take.
    pub network: Duration,
    /// How git and GitHub API calls authenticate.
    pub auth: PublishAuth,
}

/// A version to publish, with its folder of `flows.json`.
struct Flow {
    folder: String,
    chosen: Chosen,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Step {
    Tools,
    SignIn,
    Fetch,
    Check,
    Review,
    /// All between the review and the sending: the commit, what else is open, and after the yes
    /// the last looks.
    Prepare,
    Push,
    Open,
}

/// All that is about to be sent, for the person to say yes to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Plan {
    /// Which question it is: a yes is to this one, and to no other.
    pub ask: u32,
    /// Who is signed in to GitHub.
    pub account: String,
    /// Who was when something was published last, when that was somebody else.
    pub was: Option<String>,
    pub repository: String,
    /// Whose commit it is.
    pub author: String,
    pub commit: String,
    pub branch: String,
    pub title: String,
    pub body: String,
    pub files: Vec<String>,
    /// The product checks that passed.
    pub checks: Vec<ProductCheck>,
    pub review: Review,
    /// The version of each flow that main had before this one. The review is about the two.
    pub before: Vec<Option<FileHash>>,
    /// Other open pull requests with any of the files.
    pub others: Vec<Other>,
    /// `main` moved since the last yes, so all of it was checked again.
    pub moved: bool,
    #[serde(skip)]
    pub folder: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProductCheck {
    pub source: String,
    pub repository: String,
    /// `released` or `main`.
    pub product: String,
    /// The product's commit.
    pub commit: String,
    pub status: String,
}

/// What the flows repository's check said.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Report {
    /// Each starts with the file it is about, when it is about one.
    pub problems: Vec<String>,
    pub checks: Vec<ProductCheck>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Pull {
    pub number: u64,
    pub url: String,
}

impl Pull {
    /// The link is made here, whatever GitHub's answer says or leaves out.
    fn new(number: u64) -> Pull {
        let url = format!("https://github.com/{FLOWS}/pull/{number}");
        Pull { number, url }
    }
}

/// An open pull request that has some of the files too.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Other {
    pub number: u64,
    pub title: String,
    /// Not when it has too many files to read them all.
    pub sure: bool,
}

/// What is known of the pull request when a publish did not end well.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Fate {
    /// There is none from this publish: nothing was sent.
    #[default]
    NotOpened,
    /// There is none, and the branch may be on GitHub. Its note is there.
    NoPull,
    /// GitHub was asked to open it, and its answer is missing or says nothing. Its note is there.
    Unknown,
    /// Nothing was tried: the notes are in use.
    Busy,
    /// Nothing was sent: a note of another publish has one of the versions.
    Held,
}

/// What a pull request was opened with, by what GitHub answered to that.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Contents {
    Reviewed,
    /// Another commit.
    Other,
    /// GitHub did not say which commit.
    Unknown,
}

/// Why a publish did not end well.
#[derive(Debug, Default)]
pub struct Failure {
    pub message: String,
    pub fate: Fate,
    pub missing: Vec<Missing>,
    pub report: Option<Report>,
    /// The last lines of the check.
    pub log: Vec<String>,
    /// Why the note on this computer does not say what is known, or is not there as it should be.
    pub unnoted: Option<Unnoted>,
    /// Somebody changed the branch after it was sent.
    pub changed: bool,
    /// The branch that may be on GitHub.
    pub branch: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum State {
    Working {
        step: Step,
        /// The last line the program wrote.
        said: Option<String>,
    },
    /// Waits for [`Publisher::confirm`].
    Confirm {
        plan: Box<Plan>,
    },
    Opened {
        pull: Pull,
        contents: Contents,
        /// GitHub did not name the account that was said yes to: it named another one, or none.
        stranger: bool,
        /// Why the note on this computer is not as it should be.
        unnoted: Option<Unnoted>,
    },
    /// Nothing was sent: the branch of this version is on GitHub already.
    Exists {
        branch: String,
        /// The open pull request with these very files, when it has one.
        pull: Option<Pull>,
    },
    Failed {
        step: Step,
        message: String,
        fate: Fate,
        missing: Vec<Missing>,
        report: Option<Report>,
        log: Vec<String>,
        /// Why the note on this computer does not say what is known, or is not there as it should be.
        unnoted: Option<Unnoted>,
        /// Somebody changed the branch after it was sent.
        changed: bool,
        /// The branch that may be on GitHub, which may have no note.
        branch: Option<String>,
    },
    Cancelled,
}

/// What the person says to the question.
enum Reply {
    Yes(Answers),
    /// Another review first, by this agent.
    Review(String),
}

/// The notes, and whether a publish of this editor goes on, which may still change them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Listed {
    pub busy: bool,
    /// None could be written over or removed while they were read: one that is missing is gone.
    pub sure: bool,
    pub notes: Vec<Left>,
}

struct Progress {
    state: State,
    reply: Option<Reply>,
    /// How many times they were asked.
    asks: u32,
    over: bool,
}

/// A publish under way, or over.
struct Job {
    /// The window made it, to know this publish by whatever answer is lost.
    id: String,
    stop: Arc<Stop>,
    progress: Mutex<Progress>,
    changed: Condvar,
    /// What was found so far.
    past: Arc<Mutex<Past>>,
}

/// Lets one at a time read what can take long, and then only the last who asked.
#[derive(Default)]
struct Turns {
    /// How many times it was asked for, and whether it is being read.
    now: Mutex<(u64, bool)>,
    changed: Condvar,
}

struct Turn<'a>(&'a Turns);

impl Turns {
    fn take(&self) -> Result<Turn<'_>, HostError> {
        let mut now = self.now.lock().unwrap();
        now.0 += 1;
        let my = now.0;
        self.changed.notify_all();
        let waits = |now: &mut (u64, bool)| now.0 == my && now.1;
        now = self.changed.wait_while(now, waits).unwrap();
        if now.0 != my {
            let why = "this was asked for again since";
            return Err(HostError::new(ErrorKind::Busy, why));
        }
        now.1 = true;
        Ok(Turn(self))
    }
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.0.now.lock().unwrap().1 = false;
        self.0.changed.notify_all();
    }
}

/// The publish under way, if any: one at a time.
#[derive(Default)]
pub struct Publisher {
    job: Mutex<Option<Arc<Job>>>,
    /// The number of every publish that was started, or cancelled before that: none is taken twice.
    /// With each, whether a cancel of it was taken: once more gets the same answer.
    had: Mutex<BTreeMap<String, bool>>,
    /// How many times the page went away. Read and written with `job` held, as `held` is.
    turn: AtomicU64,
    marks: Mutex<Option<PathBuf>>,
    notes: Mutex<Notes>,
    earlier: Turns,
    past: Arc<Mutex<Past>>,
    /// The editor is about to restart into a new version: nothing is published. Read and
    /// written with `job` held, so a publish starts before the hold, and is seen by it, or is
    /// refused after.
    held: AtomicBool,
}

fn invalid(message: impl Into<String>) -> HostError {
    HostError::new(ErrorKind::Invalid, message)
}

/// The flows of a request, each one a file of the checkout as the page has checked it.
fn flows_of(root: &Path, request: &Request) -> Result<Vec<Flow>, HostError> {
    let layout = Layout::open(root)?;
    let summary = request.summary.trim();
    if summary.is_empty() || summary.len() > 200 || summary.contains(char::is_control) {
        return Err(invalid("say in one short line what changes"));
    }
    let mut out: Vec<Flow> = vec![];
    for chosen in &request.flows {
        let Chosen {
            file, id, version, ..
        } = chosen;
        let name = format!("{id} {version}");
        let folder = layout
            .folders()
            .find(|(_, path)| *file == format!("{}/{id}/{version}.json", slashed(path)));
        let Some((folder, _)) = folder else {
            return Err(invalid(format!(
                "{name} is not in a folder of the flows folder"
            )));
        };
        if !is_id_in(folder, id) || flows::semver(version).is_none() {
            return Err(invalid(format!("{name} is no version of a flow")));
        }
        if let Some(why) = hold(folder) {
            return Err(invalid(why));
        }
        if out.iter().any(|f| f.chosen.file == *file) {
            return Err(invalid(format!("{name} is chosen twice")));
        }
        if chosen.note.trim().is_empty() {
            return Err(invalid(format!("{name} has no changelog note")));
        }
        let path: PathBuf = file.split('/').collect();
        if chosen.text.len() as u64 > LIMIT || flows::read_file(&layout.root, &path)? != chosen.text
        {
            return Err(invalid(format!(
                "the file of {name} is not what was checked: save it, or open it again"
            )));
        }
        out.push(Flow {
            folder: folder.to_owned(),
            chosen: chosen.clone(),
        });
    }
    if out.is_empty() {
        return Err(invalid("choose what to publish"));
    }
    Ok(out)
}

impl Flow {
    fn version(&self) -> Version {
        Version {
            folder: self.folder.clone(),
            id: self.chosen.id.clone(),
            version: self.chosen.version.clone(),
        }
    }
}

/// Why a version is not published again while there is a note of it.
const STARTED: &str = "a publish with this version was started before, and its note is still on \
                       this computer";

/// Why a start does nothing any more.
const LOADED_AGAIN: &str = "the window was loaded again before this publish started";

/// The branch of a version's pull request, as the flows repository names them.
fn branch_of(folder: &str, id: &str, version: &str) -> String {
    format!("flow/{folder}-{id}-{version}")
}

impl Publisher {
    /// Keeps notes in `dir` from now on: of each process, so that what a crash leaves is stopped
    /// and removed when the editor starts again, and of each publish that was sent.
    pub fn watch(&self, dir: PathBuf) {
        *self.marks.lock().unwrap() = Some(dir.join("runs"));
        let notes = Notes(Some(dir));
        notes.tidy();
        *self.notes.lock().unwrap() = notes;
    }

    /// What must still be fixed, in whatever folder. It is not remembered once the editor is closed,
    /// which the person is told first.
    pub fn open_points(&self) -> Vec<Open> {
        self.past.lock().unwrap().open()
    }

    /// Decides that the editor is closed, unless something must be fixed that the person was not
    /// `told`: then gives all there is. A review that ends later is not taken any more, and its
    /// publish ends with it.
    pub fn close(&self, told: &[Open]) -> Result<(), Vec<Open>> {
        self.past.lock().unwrap().close(told)
    }

    /// The editor was not closed after all.
    pub fn stay(&self) {
        self.past.lock().unwrap().stay();
    }

    /// As if a review had found this in some contents of a file.
    #[cfg(test)]
    pub(crate) fn found(&self, file: &str, place: &str, message: &str) {
        self.past.lock().unwrap().found(file, place, message);
    }

    /// The agents that can review, and why one cannot now.
    pub fn agents(&self, finder: &Finder) -> Result<Vec<Agent>, HostError> {
        let (marks, notes) = self.places();
        let shell = Shell::open(finder, &[], "none", shell::SHORT, marks, Arc::default());
        let shell = shell.map_err(progress::failed)?;
        Ok(agent::all(&shell, finder, notes.agent().as_deref()))
    }

    /// Forgets a note, on this computer only: there is nothing here to reach GitHub with. Only the
    /// note that was shown, by its mark.
    pub fn forget(&self, place: Place, name: &str, mark: &str) -> Result<(), HostError> {
        self.places().1.forget(place, name, mark)
    }

    /// Sets aside what has the name of a note, or of their folder, and can never be read as one.
    pub fn set_aside(&self, place: Place, id: &str) -> Result<(), HostError> {
        self.places().1.set_aside(place, id)
    }

    /// The turn of the page that is there now, which a start from it is given with.
    pub fn turn(&self) -> u64 {
        let _job = self.job.lock().unwrap();
        self.turn.load(Ordering::SeqCst)
    }

    /// Starts to publish. The rest is asked with `id`, which the window made for this one. Refused
    /// when the page of that turn is gone: nobody would see what it asks.
    pub fn start(
        &self,
        id: &str,
        turn: u64,
        setup: Setup,
        request: Request,
    ) -> Result<(), HostError> {
        let flows = flows_of(&setup.flows, &request)?;
        if request.agent.as_ref().is_some_and(|a| !agent::is_known(a)) {
            return Err(invalid("that agent is not known"));
        }
        let (marks, notes) = self.places();
        let versions: Vec<Version> = flows.iter().map(Flow::version).collect();
        notes.free(&versions)?;
        if let Some(agent) = &request.agent {
            notes.chose(agent);
        }
        self.launch(id, turn, move |job| {
            job.publish(&setup, &request, &flows, marks, &notes)
        })
    }

    /// The notes there are, also that of a publish that goes on now, and all that holds every
    /// publish. The page may know nothing of one that goes on: it was loaded again. That is looked at
    /// first: when none does, the notes are read after its end.
    pub fn listed(&self) -> Listed {
        let busy = self.is_busy();
        let (notes, sure) = self.places().1.all();
        Listed { busy, sure, notes }
    }

    /// The other notes of earlier versions of the app. They can take long to read, so nothing waits
    /// for them, and one who has asked again since is not answered.
    pub fn earlier(&self) -> Result<Vec<Left>, HostError> {
        let _one = self.earlier.take()?;
        Ok(self.places().1.earlier())
    }

    fn places(&self) -> (Option<PathBuf>, Notes) {
        let marks = self.marks.lock().unwrap().clone();
        (marks, self.notes.lock().unwrap().clone())
    }

    fn launch(
        &self,
        id: &str,
        turn: u64,
        work: impl FnOnce(&Job) -> Result<job::Done, shell::End> + Send + 'static,
    ) -> Result<(), HostError> {
        let mut now = self.job.lock().unwrap();
        if turn != self.turn.load(Ordering::SeqCst) {
            return Err(invalid(LOADED_AGAIN));
        }
        if self.held.load(Ordering::SeqCst) {
            return Err(HostError::new(
                ErrorKind::Busy,
                "the editor is restarting to update",
            ));
        }
        if now.as_ref().is_some_and(|j| !j.is_over()) {
            return Err(HostError::new(
                ErrorKind::Busy,
                "something is being published already",
            ));
        }
        if !self.take(id)? {
            return Err(invalid("that publish was started or cancelled before"));
        }
        let job = Arc::new(Job {
            id: id.into(),
            stop: Arc::default(),
            progress: Mutex::new(Progress {
                state: State::Working {
                    step: Step::Tools,
                    said: None,
                },
                reply: None,
                asks: 0,
                over: false,
            }),
            changed: Condvar::new(),
            past: self.past.clone(),
        });
        let run = job.clone();
        std::thread::Builder::new()
            .name("publish".into())
            .spawn(move || run.run(work))
            .map_err(io)?;
        *now = Some(job);
        Ok(())
    }

    /// Whether the number of a publish was not taken before. It is from here on. Asked with `job` held.
    fn take(&self, id: &str) -> Result<bool, HostError> {
        if !left::is_number(id) {
            return Err(invalid("a publish needs a number of its own"));
        }
        match self.had.lock().unwrap().entry(id.into()) {
            Entry::Occupied(_) => Ok(false),
            Entry::Vacant(new) => {
                new.insert(false);
                Ok(true)
            }
        }
    }

    /// Whether a cancel of this number was taken before.
    fn was_cancelled(&self, id: &str) -> bool {
        self.had.lock().unwrap().get(id) == Some(&true)
    }

    fn job(&self, id: &str) -> Result<Arc<Job>, HostError> {
        let now = self.job.lock().unwrap();
        now.as_ref()
            .filter(|j| j.id == id)
            .cloned()
            .ok_or_else(|| HostError::new(ErrorKind::Missing, "that publish is over"))
    }

    pub fn read(&self, job: &str) -> Result<State, HostError> {
        Ok(self.job(job)?.progress.lock().unwrap().state.clone())
    }

    /// The person's yes to the question with this number, with what it needs to say of the review.
    pub fn confirm(&self, job: &str, ask: u32, answers: Answers) -> Result<(), HostError> {
        self.job(job)?
            .reply(ask, |plan| match plan.review.misses(&answers) {
                Some(why) => Err(invalid(why)),
                None => Ok((Step::Prepare, Reply::Yes(answers))),
            })
    }

    /// Another review, by this agent from now on, before the question is asked again.
    pub fn review(&self, job: &str, ask: u32, agent: &str) -> Result<(), HostError> {
        self.job(job)?.reply(ask, |_| {
            if !agent::is_known(agent) {
                return Err(invalid("that agent is not known"));
            }
            Ok((Step::Review, Reply::Review(agent.into())))
        })?;
        self.places().1.chose(agent);
        Ok(())
    }

    /// Stops it, and removes what it made. Refused once the branch is being sent. One that was never
    /// started is not started any more either: its start may still be on its way. Told once more, for
    /// its answer may be lost, it says the same.
    pub fn cancel(&self, id: &str) -> Result<(), HostError> {
        let now = self.job.lock().unwrap();
        let is_new = !now.as_ref().is_some_and(|j| j.id == id) && self.take(id)?;
        drop(now);
        let done = is_new || self.was_cancelled(id) || {
            let job = self.job(id)?;
            job.is_over() || job.cancel()
        };
        if done {
            self.had.lock().unwrap().insert(id.into(), true);
            return Ok(());
        }
        Err(HostError::new(
            ErrorKind::Busy,
            "the pull request is being opened: it cannot be stopped any more",
        ))
    }

    /// Cancels what is under way, and waits for its end: one that cannot be cancelled any more has
    /// `at_most` to end by itself. Then it is stopped where it is, and its note stays.
    pub fn stop(&self, at_most: Duration) {
        let Some(job) = self.job.lock().unwrap().clone() else {
            return;
        };
        job.cancel();
        if !job.ends(at_most) {
            job.stop.abort();
            job.ends(Duration::from_secs(5));
        }
    }

    /// Whether a publish is under way: the editor is not restarted over it.
    pub fn is_busy(&self) -> bool {
        let job = self.job.lock().unwrap();
        job.as_ref().is_some_and(|j| !j.is_over())
    }

    /// Holds off publishes for a restart into a new version: refused while one is under way; from
    /// then on none starts, until [`Publisher::let_go`].
    pub fn hold(&self) -> Result<(), &'static str> {
        let job = self.job.lock().unwrap();
        if job.as_ref().is_some_and(|j| !j.is_over()) {
            return Err("a publish is under way");
        }
        self.held.store(true, Ordering::SeqCst);
        Ok(())
    }

    /// Publishes may start again: the restart did not happen.
    pub fn let_go(&self) {
        let _job = self.job.lock().unwrap();
        self.held.store(false, Ordering::SeqCst);
    }

    /// Cancels what is under way and can be, and waits for nothing: the page goes away. What it
    /// asked for and has not started yet does not start any more.
    pub fn abandon(&self) {
        let now = self.job.lock().unwrap();
        self.turn.fetch_add(1, Ordering::SeqCst);
        if let Some(job) = now.clone() {
            std::thread::spawn(move || job.cancel());
        }
    }
}

impl Job {
    /// Takes the person's answer to the question with this number.
    fn reply(
        &self,
        ask: u32,
        with: impl FnOnce(&Plan) -> Result<(Step, Reply), HostError>,
    ) -> Result<(), HostError> {
        let mut now = self.progress.lock().unwrap();
        let (step, reply) = match &now.state {
            State::Confirm { plan } if plan.ask == ask => with(plan)?,
            _ => return Err(invalid("that is not what is about to be published now")),
        };
        now.state = State::Working { step, said: None };
        now.reply = Some(reply);
        self.changed.notify_all();
        Ok(())
    }

    fn is_over(&self) -> bool {
        self.progress.lock().unwrap().over
    }

    /// Waits for its end: whether it came in time.
    fn ends(&self, at_most: Duration) -> bool {
        let now = self.progress.lock().unwrap();
        let wait = self.changed.wait_timeout_while(now, at_most, |p| !p.over);
        wait.unwrap().0.over
    }

    fn cancel(&self) -> bool {
        let stopped = self.stop.ask();
        // It may wait for a yes.
        let _now = self.progress.lock().unwrap();
        self.changed.notify_all();
        stopped
    }
}

#[cfg(test)]
mod unit_tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn knows_the_repository_by_any_of_its_addresses() {
        let github = Target::github();
        for url in [
            "https://github.com/Tam-ma/flows",
            "https://github.com/tam-ma/Flows.git/",
            "git@github.com:Tam-ma/flows.git",
            "ssh://git@github.com/Tam-ma/flows.git",
            "ssh://github.com:22/Tam-ma/flows.git",
            "https://someone@GitHub.com:443/Tam-ma/flows.git",
        ] {
            assert!(github.is(url, FLOWS), "{url}");
        }
        for url in [
            "https://github.com/someone/flows",
            "https://github.com.example.invalid/Tam-ma/flows",
            "https://github.com/Tam-ma/flows-2",
            "https://example.invalid/Tam-ma/flows",
            "git@example.invalid:Tam-ma/flows.git",
            "https://github.comTam-ma/flows.git",
            "https://github.com@example.invalid/Tam-ma/flows.git",
            "https://example.invalid/github.com/Tam-ma/flows.git",
            "https://github.com:8443/Tam-ma/flows.git",
            "http://github.com/Tam-ma/flows.git",
            "git@github.com.example.invalid:Tam-ma/flows.git",
            "github.com/Tam-ma/flows.git",
            "",
            "ü",
        ] {
            assert!(!github.is(url, FLOWS), "{url}");
        }
        assert!(Target::at(r"C:\hub").is("C:/hub/Tam-ma/flows.git", FLOWS));
    }

    #[test]
    fn counts_the_number_of_a_brain_version_before_the_hold_is_lifted() {
        // Who lifts the hold puts a test in place of this one: with a draft left behind, the
        // version that is published gets the number after the last one on main, and the text that
        // is checked, reviewed and sent is the one with that number.
        assert!(
            hold("brain").is_some(),
            "count Elsa's `version` against main at publish time first: see docs/DESIGN.md#publish"
        );
    }

    fn ends(publisher: &Publisher) {
        let until = Instant::now() + Duration::from_secs(10);
        while publisher.is_busy() {
            assert!(Instant::now() < until, "the publish never ended");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn a_restart_holds_off_publishes_and_waits_for_one_under_way() {
        let publisher = Publisher::default();
        let (go, wait) = std::sync::mpsc::channel::<()>();
        publisher
            .launch("1", 0, move |_| {
                let _ = wait.recv();
                Err(shell::End::Cancelled)
            })
            .unwrap();
        assert_eq!(publisher.hold(), Err("a publish is under way"));
        go.send(()).unwrap();
        ends(&publisher);
        assert_eq!(publisher.hold(), Ok(()));
        let refused = publisher
            .launch("2", 0, |_| Err(shell::End::Cancelled))
            .unwrap_err();
        assert_eq!(
            (refused.kind, &*refused.message),
            (ErrorKind::Busy, "the editor is restarting to update")
        );
        publisher.let_go();
        // One that was refused was not started, and can be.
        publisher
            .launch("2", 0, |_| Err(shell::End::Cancelled))
            .unwrap();
        ends(&publisher);
        // The number of one that was is not taken again, however long it is over.
        for had in ["1", "2"] {
            let e = publisher
                .launch(had, 0, |_| Err(shell::End::Cancelled))
                .unwrap_err();
            assert_eq!(e.kind, ErrorKind::Invalid);
        }
    }

    #[test]
    fn one_that_breaks_down_is_over() {
        let publisher = Publisher::default();
        publisher
            .launch("1", 0, |_| panic!("a made-up breakdown"))
            .unwrap();
        ends(&publisher);
        let state = publisher.read("1").unwrap();
        assert!(matches!(&state, State::Failed { fate, .. } if *fate == Fate::NotOpened));
        publisher
            .launch("2", 0, |job| {
                job.stop.too_late()?;
                panic!("a made-up breakdown")
            })
            .unwrap();
        ends(&publisher);
        // Something may have been sent by then.
        let state = publisher.read("2").unwrap();
        assert!(matches!(&state, State::Failed { fate, .. } if *fate == Fate::Unknown));
    }

    #[test]
    fn a_start_from_a_page_that_is_gone_starts_nothing() {
        let publisher = Publisher::default();
        let turn = publisher.turn();
        publisher.abandon();
        let start = |id, turn| publisher.launch(id, turn, |_| Err(shell::End::Cancelled));
        assert_eq!(start("1", turn).unwrap_err().message, LOADED_AGAIN);
        assert!(!publisher.is_busy());
        assert_eq!(publisher.read("1").unwrap_err().kind, ErrorKind::Missing);
        start("2", publisher.turn()).unwrap();
        ends(&publisher);
    }

    #[test]
    fn says_why_a_source_is_on_hold() {
        // The flows repository's check refuses these two, for it has no product to check them with.
        for desktop in ["shared", "local"] {
            assert!(hold(desktop).unwrap().contains("no checks"), "{desktop}");
        }
        assert_eq!(hold("lite"), None);
    }
}
