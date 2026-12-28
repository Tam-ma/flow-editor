//! Publishing: a pull request in the flows repository, made of files of the person's flows
//! checkout.
//!
//! All of it happens in a repository of its own, in a temporary folder: the person's checkout is
//! only read. Nothing is sent before the person has seen what it is and said yes. GitHub is asked
//! and told through the person's own `gh`: the app never reads, keeps or logs a token.

pub mod agent;
pub mod block;
mod check;
pub mod commands;
mod hub;
mod job;
mod left;
pub mod merge;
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
use merge::{Follow, Merge, Merges};
use review::{Answers, FileHash, Past, Review};
use serde::{Deserialize, Serialize};
use shell::{Shell, Stop};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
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
    /// The agent to review with, from now on; else the one that was chosen before, or the first that
    /// is ready.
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

    /// Whether this publish belongs to the app's own GitHub copy (not developer folders).
    pub fn is_own_copy(&self) -> bool {
        !matches!(self, PublishAuth::DefaultGh)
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
    Push,
    Open,
}

/// All that is about to be sent, for the person to say yes to.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Plan {
    /// Which question it is: a yes is to this one, and to no other.
    pub ask: u32,
    /// Who is signed in to GitHub.
    pub account: String,
    /// Who was, when this was asked before or something was published last, when that was somebody
    /// else.
    pub was: Option<String>,
    pub repository: String,
    /// Whose commit it is.
    pub author: String,
    pub commit: String,
    pub branch: String,
    pub title: String,
    pub body: String,
    pub files: Vec<String>,
    /// The folder of `flows.json` of each.
    pub folders: Vec<String>,
    /// The product checks that passed.
    pub checks: Vec<ProductCheck>,
    pub review: Review,
    /// The version of each flow that main had before this one. The review is about the two.
    pub before: Vec<Option<FileHash>>,
    /// Other open pull requests with any of the files.
    pub others: Vec<Other>,
    /// `main` moved since the last yes, so all of it was checked again.
    pub moved: bool,
    /// The branch is there already, and only the pull request is to be opened.
    pub pushed: bool,
    /// Why nothing more is known of it than its commit: its note cannot be used.
    pub broken: Option<String>,
    /// Whether GitHub may have been told to open the pull request: noted before it is. None in a note
    /// of an earlier version of the app, which did not say, so it may have been.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attempted: Option<bool>,
    /// The commit that GitHub said it opened the pull request at, when that is all that could be
    /// noted of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opened_at: Option<String>,
    /// The note as it was read, by its hash: only that one is forgotten. Never in the note itself, and
    /// none when it could not be read now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mark: Option<String>,
    /// Whether this publish started from the app's own GitHub copy (not developer folders).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub own_copy: bool,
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pull {
    pub number: u64,
    #[serde(rename(deserialize = "html_url"))]
    pub url: String,
}

/// An open pull request that has some of the files too.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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
    /// There is none from this publish.
    #[default]
    NotOpened,
    /// There may be one: GitHub could not be asked, or did not say it clearly.
    Unknown,
    /// Nothing was tried: another editor is publishing.
    Busy,
}

/// What a pull request has at some moment, next to what was reviewed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Contents {
    Reviewed,
    /// Another commit.
    Other,
    /// GitHub did not say which commit, or was not asked at that moment.
    Unknown,
}

/// How GitHub has a pull request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Standing {
    Open,
    Merged,
    Closed,
}

/// How something that an earlier publish left was cleared up, with no pull request to follow.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Settled {
    /// Its branch is not on GitHub any more.
    TakenBack,
    /// It was done before, here or in another editor.
    Already,
}

/// Why a publish did not end well.
#[derive(Debug, Default)]
pub struct Failure {
    pub message: String,
    pub fate: Fate,
    /// The pull request that the branch has, when one is known.
    pub pull: Option<Pull>,
    pub missing: Vec<Missing>,
    pub report: Option<Report>,
    /// The last lines of the check.
    pub log: Vec<String>,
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
    /// Its pull request was opened, now or by what GitHub has of it.
    Opened {
        pull: Pull,
        standing: Standing,
        /// What it was opened with, by what GitHub answered to that.
        opened: Contents,
        /// What it has now.
        now: Contents,
        /// Why it could not be noted on this computer, and so is not followed.
        unnoted: Option<String>,
    },
    /// Nothing was sent: there is an open pull request with the same files already.
    Exists {
        pull: Pull,
    },
    /// Something that was left is cleared up.
    Settled {
        how: Settled,
    },
    Failed {
        step: Step,
        message: String,
        fate: Fate,
        pull: Option<Pull>,
        missing: Vec<Missing>,
        report: Option<Report>,
        log: Vec<String>,
    },
    Cancelled,
}

/// What the person says to the question.
enum Reply {
    Yes(Answers),
    /// Another review first, by this agent.
    Review(String),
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
    id: u32,
    stop: Arc<Stop>,
    progress: Mutex<Progress>,
    changed: Condvar,
    merges: Arc<Merges>,
    /// What was found so far.
    past: Arc<Mutex<Past>>,
}

/// The publish under way, if any: one at a time.
#[derive(Default)]
pub struct Publisher {
    job: Mutex<Option<Arc<Job>>>,
    marks: Mutex<Option<PathBuf>>,
    notes: Mutex<Notes>,
    merges: Arc<Merges>,
    past: Arc<Mutex<Past>>,
    /// The editor is about to restart into a new version: nothing is published. Read and
    /// written with `job` held, so a publish starts before the hold, and is seen by it, or is
    /// refused after.
    held: std::sync::atomic::AtomicBool,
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

/// The branch of a version's pull request, as the flows repository names them.
fn branch_of(folder: &str, id: &str, version: &str) -> String {
    format!("flow/{folder}-{id}-{version}")
}

impl Publisher {
    /// Keeps notes in `dir` from now on: of each process, so that what a crash leaves is stopped
    /// and removed when the editor starts again, and of what may be left on GitHub.
    pub fn watch(&self, dir: PathBuf) {
        *self.marks.lock().unwrap() = Some(dir.join("runs"));
        let notes = Notes(Some(dir.clone()));
        notes.tidy();
        *self.notes.lock().unwrap() = notes;
        self.merges.keep_in(&dir);
        self.past.lock().unwrap().keep_in(dir.join("merges"));
    }

    /// The agents that can review, and why one cannot now.
    pub fn agents(&self, finder: &Finder) -> Result<Vec<Agent>, HostError> {
        let (marks, notes) = self.places();
        let shell = Shell::open(finder, &[], "none", shell::SHORT, marks, Arc::default());
        let shell = shell.map_err(progress::failed)?;
        Ok(agent::all(&shell, finder, notes.agent().as_deref()))
    }

    /// Goes on from now on with what was published and is not merged yet.
    pub fn follow(&self, follow: Follow) {
        self.merges.follow(follow);
    }

    /// What was published, and how far each has come.
    pub fn merges(&self) -> Vec<Merge> {
        self.merges.all()
    }

    /// Watches a pull request no more. Refused once it is known to be merged.
    pub fn stop_merge(&self, pull: u64) -> Result<(), HostError> {
        self.merges.stop(pull)
    }

    /// Goes on with one that was stopped.
    pub fn resume_merge(&self, pull: u64) -> Result<(), HostError> {
        self.merges.resume(pull)
    }

    /// Forgets one that is merged or stopped, or whose note is damaged: GitHub has it still. When the
    /// note of its publish is there too, that one goes first, or it would come back as unfinished.
    pub fn forget_merge(&self, pull: u64) -> Result<(), HostError> {
        let notes = self.places().1;
        let merges = self.merges.all();
        let commit = merges.iter().find(|m| m.pull == pull).map(|m| &m.commit);
        let _one = match commit.filter(|c| notes.get(c).is_some()) {
            Some(commit) => {
                let one = notes.sending().map_err(progress::failed)?;
                self.merges.may_forget(pull)?;
                notes.drop(commit).map_err(io)?;
                one
            }
            None => None,
        };
        self.merges.forget(pull)
    }

    /// Forgets the note of a publish that was left, on this computer only: there is nothing here to
    /// reach GitHub with. Only the note that was shown, by its mark.
    pub fn forget(&self, commit: &str, mark: &str) -> Result<(), HostError> {
        let notes = self.places().1;
        let _one = notes.sending().map_err(progress::failed)?;
        match notes.get(commit) {
            None => Ok(()),
            Some(Plan { mark: None, .. }) => Err(HostError::new(ErrorKind::Io, left::UNREAD)),
            Some(plan) if plan.mark.as_deref() != Some(mark) => {
                Err(invalid("this has changed since it was shown: look again"))
            }
            Some(_) => notes.drop(commit).map_err(io),
        }
    }

    /// Starts to publish. Its number is what the rest is asked with.
    pub fn start(&self, setup: Setup, request: Request) -> Result<u32, HostError> {
        let flows = flows_of(&setup.flows, &request)?;
        if request.agent.as_ref().is_some_and(|a| !agent::is_known(a)) {
            return Err(invalid("that agent is not known"));
        }
        let (marks, notes) = self.places();
        if let Some(agent) = &request.agent {
            notes.chose(agent);
        }
        self.launch(move |job| job.publish(&setup, &request, &flows, marks, &notes))
    }

    /// What earlier publishes left on GitHub, as far as is known here. Not while one goes on: it
    /// may be about that one.
    pub fn unfinished(&self) -> Vec<Plan> {
        let busy = self
            .job
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|j| !j.is_over());
        if busy {
            return vec![];
        }
        // One whose pull request is noted already is finished: only its note was left.
        let merges = self.merges.all();
        let mut all = self.places().1.all();
        all.retain(|p| !merges.iter().any(|m| m.commit == p.commit));
        all
    }

    /// Clears up what an earlier publish left, by what GitHub has now: its pull request is followed
    /// when there is one. Its branch is taken back only when GitHub was never told to open one.
    pub fn finish(&self, setup: Setup, commit: &str) -> Result<u32, HostError> {
        let (marks, notes) = self.places();
        let commit = commit.to_owned();
        self.launch(move |job| job.finish(&setup, &commit, marks, &notes))
    }

    fn places(&self) -> (Option<PathBuf>, Notes) {
        let marks = self.marks.lock().unwrap().clone();
        (marks, self.notes.lock().unwrap().clone())
    }

    fn launch(
        &self,
        work: impl FnOnce(&Job) -> Result<job::Done, shell::End> + Send + 'static,
    ) -> Result<u32, HostError> {
        let mut now = self.job.lock().unwrap();
        if self.held.load(std::sync::atomic::Ordering::SeqCst) {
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
        let job = Arc::new(Job {
            id: now.as_ref().map_or(1, |j| j.id + 1),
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
            merges: self.merges.clone(),
            past: self.past.clone(),
        });
        let run = job.clone();
        std::thread::Builder::new()
            .name("publish".into())
            .spawn(move || run.run(work))
            .map_err(io)?;
        let id = job.id;
        *now = Some(job);
        Ok(id)
    }

    fn job(&self, id: u32) -> Result<Arc<Job>, HostError> {
        let now = self.job.lock().unwrap();
        now.as_ref()
            .filter(|j| j.id == id)
            .cloned()
            .ok_or_else(|| HostError::new(ErrorKind::Missing, "that publish is over"))
    }

    pub fn read(&self, job: u32) -> Result<State, HostError> {
        Ok(self.job(job)?.progress.lock().unwrap().state.clone())
    }

    /// The person's yes to the question with this number, with what it needs to say of the review.
    pub fn confirm(&self, job: u32, ask: u32, answers: Answers) -> Result<(), HostError> {
        self.job(job)?.reply(ask, |plan| {
            if plan.pushed {
                return Ok((Step::Open, Reply::Yes(answers)));
            }
            match plan.review.misses(&answers) {
                Some(why) => Err(invalid(why)),
                None => Ok((Step::Push, Reply::Yes(answers))),
            }
        })
    }

    /// Another review, by this agent from now on, before the question is asked again.
    pub fn review(&self, job: u32, ask: u32, agent: &str) -> Result<(), HostError> {
        self.job(job)?.reply(ask, |plan| {
            if plan.pushed || !agent::is_known(agent) {
                return Err(invalid("that cannot be reviewed now, or not by that agent"));
            }
            Ok((Step::Review, Reply::Review(agent.into())))
        })?;
        self.places().1.chose(agent);
        Ok(())
    }

    /// Stops it, and removes what it made. Refused once the branch is being sent.
    pub fn cancel(&self, job: u32) -> Result<(), HostError> {
        let job = self.job(job)?;
        if job.is_over() || job.cancel() {
            return Ok(());
        }
        Err(HostError::new(
            ErrorKind::Busy,
            "the pull request is being opened: it cannot be stopped any more",
        ))
    }

    /// Cancels what is under way, and waits for its end: one that cannot be cancelled any more has
    /// `at_most` to end by itself, with a pull request or with nothing. Then it is stopped where it
    /// is, and what it may leave on GitHub is noted.
    pub fn stop(&self, at_most: Duration) {
        let job = self.job.lock().unwrap().clone();
        let until = Instant::now() + at_most;
        if let Some(job) = &job {
            job.cancel();
        }
        self.merges.close();
        if let Some(job) = job {
            if !job.ends(at_most) {
                job.stop.abort();
                job.ends(Duration::from_secs(5));
            }
        }
        self.merges
            .end(until.saturating_duration_since(Instant::now()));
    }

    /// Whether a publish is under way, or a pull request it opened is being looked at: the editor is
    /// not restarted over either.
    pub fn is_busy(&self) -> bool {
        let job = self.job.lock().unwrap();
        job.as_ref().is_some_and(|j| !j.is_over()) || self.merges.is_busy()
    }

    /// Holds off publishes, and looks at pull requests, for a restart into a new version: refused
    /// while one is under way; from then on none starts, until [`Publisher::let_go`].
    pub fn hold(&self) -> Result<(), &'static str> {
        let job = self.job.lock().unwrap();
        if job.as_ref().is_some_and(|j| !j.is_over()) {
            return Err("a publish is under way");
        }
        self.merges.hold()?;
        self.held.store(true, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }

    /// Publishes and looks may start again: the restart did not happen.
    pub fn let_go(&self) {
        let _job = self.job.lock().unwrap();
        self.held.store(false, std::sync::atomic::Ordering::SeqCst);
        self.merges.let_go();
    }

    /// Cancels what is under way and can be, and waits for nothing: the page goes away.
    pub fn abandon(&self) {
        if let Some(job) = self.job.lock().unwrap().clone() {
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
            .launch(move |_| {
                let _ = wait.recv();
                Ok(job::Done::Settled(Settled::TakenBack))
            })
            .unwrap();
        assert_eq!(publisher.hold(), Err("a publish is under way"));
        go.send(()).unwrap();
        ends(&publisher);
        assert_eq!(publisher.hold(), Ok(()));
        let refused = publisher
            .launch(|_| Ok(job::Done::Settled(Settled::TakenBack)))
            .unwrap_err();
        assert_eq!(
            (refused.kind, &*refused.message),
            (ErrorKind::Busy, "the editor is restarting to update")
        );
        publisher.let_go();
        publisher
            .launch(|_| Ok(job::Done::Settled(Settled::TakenBack)))
            .unwrap();
        ends(&publisher);
    }

    #[test]
    fn the_look_that_follows_a_publish_holds_the_restart_after_the_publish_ended() {
        let publisher = Publisher::default();
        // The publish opened its pull request and ended; the thread that follows it took it up.
        publisher
            .launch(|_| Ok(job::Done::Settled(Settled::TakenBack)))
            .unwrap();
        ends(&publisher);
        assert!(publisher.merges.looks_at(7));
        assert!(publisher.is_busy());
        assert_eq!(publisher.hold(), Err("a pull request is being looked at"));
        publisher.merges.looked();
        assert!(!publisher.is_busy());
        assert_eq!(publisher.hold(), Ok(()));
        // Held: the thread takes up no pull request until the restart is given up.
        assert!(!publisher.merges.looks_at(7));
        publisher.let_go();
        assert!(publisher.merges.looks_at(7));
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
