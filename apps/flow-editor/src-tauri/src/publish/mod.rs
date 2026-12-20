//! Publishing: a pull request in the flows repository, made of files of the person's flows
//! checkout.
//!
//! All of it happens in a repository of its own, in a temporary folder: the person's checkout is
//! only read. Nothing is sent before the person has seen what it is and said yes. GitHub is asked
//! and told through the person's own `gh`: the app never reads, keeps or logs a token.

mod job;
pub mod progress;
mod shell;
pub mod tools;

use crate::flows::{ErrorKind, HostError, LIMIT};
use crate::layout::{is_flow_id, Layout};
use crate::published::slashed;
use crate::{flows, io};
use serde::{Deserialize, Serialize};
use shell::Stop;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime};
use tools::{Finder, Missing};

/// The folders of the flows repository, and why one takes no flows from here for now. None of the
/// flows in a publish may be from a folder that is on hold.
const HOLDS: [(&str, Option<&str>); 4] = [
    ("shared", None),
    ("local", None),
    ("lite", None),
    (
        "brain",
        Some("Publishing Brain flows is on hold for now: the products are not ready for new versions."),
    ),
];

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
        let base = self.base.replace('\\', "/");
        let path = [
            &*base,
            "https://github.com",
            "ssh://git@github.com",
            "git@github.com:",
        ]
        .iter()
        .find_map(|start| {
            let rest = url.get(..start.len())?;
            (rest.eq_ignore_ascii_case(start)).then(|| url[start.len()..].trim_start_matches('/'))
        });
        path.is_some_and(|p| {
            let p = p.trim_end_matches('/');
            p.strip_suffix(".git")
                .unwrap_or(p)
                .eq_ignore_ascii_case(repository)
        })
    }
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
}

#[derive(Debug, Clone, Deserialize)]
pub struct Request {
    /// What changes, for the title.
    pub summary: String,
    /// The first gives the pull request its name.
    pub flows: Vec<Chosen>,
}

/// Where everything is.
pub struct Setup {
    pub target: Target,
    pub finder: Finder,
    /// The flows checkout.
    pub flows: PathBuf,
    /// The product checkouts, by source.
    pub products: HashMap<String, PathBuf>,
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
    Push,
    Open,
}

/// All that is about to be sent, for the person to say yes to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Plan {
    /// Who is signed in to GitHub.
    pub account: String,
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

/// Why nothing was published.
#[derive(Debug, Default)]
pub struct Failure {
    pub message: String,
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
        plan: Plan,
    },
    Opened {
        pull: Pull,
        /// It was there before.
        already: bool,
    },
    Failed {
        step: Step,
        message: String,
        missing: Vec<Missing>,
        report: Option<Report>,
        log: Vec<String>,
    },
    Cancelled,
}

struct Progress {
    state: State,
    /// The commit the person said yes to.
    yes: Option<String>,
    over: bool,
}

/// A publish under way, or over.
struct Job {
    id: u32,
    stop: Arc<Stop>,
    progress: Mutex<Progress>,
    changed: Condvar,
}

/// The publish under way, if any: one at a time.
#[derive(Default)]
pub struct Publisher {
    job: Mutex<Option<Arc<Job>>>,
    marks: Mutex<Option<PathBuf>>,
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
        if !is_flow_id(id) || flows::semver(version).is_none() {
            return Err(invalid(format!("{name} is no version of a flow")));
        }
        let folder = layout
            .folders()
            .find(|(_, path)| *file == format!("{}/{id}/{version}.json", slashed(path)));
        let Some((folder, _)) = folder else {
            return Err(invalid(format!(
                "{name} is not in a folder of the flows checkout"
            )));
        };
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
    /// Notes each process in `marks` from now on, so that what a crash leaves is stopped and
    /// removed when the editor starts again.
    pub fn watch(&self, marks: PathBuf) {
        *self.marks.lock().unwrap() = Some(marks);
    }

    /// Starts to publish. Its number is what the rest is asked with.
    pub fn start(&self, setup: Setup, request: Request) -> Result<u32, HostError> {
        let flows = flows_of(&setup.flows, &request)?;
        let mut now = self.job.lock().unwrap();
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
                yes: None,
                over: false,
            }),
            changed: Condvar::new(),
        });
        let marks = self.marks.lock().unwrap().clone();
        let run = job.clone();
        std::thread::Builder::new()
            .name("publish".into())
            .spawn(move || run.run(setup, request.summary.trim(), &flows, marks))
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

    /// The person's yes to the plan with this commit.
    pub fn confirm(&self, job: u32, commit: &str) -> Result<(), HostError> {
        let job = self.job(job)?;
        let mut now = job.progress.lock().unwrap();
        match &now.state {
            State::Confirm { plan } if plan.commit == commit => {
                now.state = State::Working {
                    step: Step::Push,
                    said: None,
                };
                now.yes = Some(commit.to_owned());
                job.changed.notify_all();
                Ok(())
            }
            _ => Err(invalid("that is not what is about to be published now")),
        }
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

    /// Cancels what is under way, and waits for its end: one that cannot be cancelled any more
    /// ends by itself, with a pull request or with nothing.
    pub fn stop(&self, at_most: Duration) {
        let job = self.job.lock().unwrap().clone();
        if let Some(job) = job {
            job.cancel();
            let now = job.progress.lock().unwrap();
            let _ = job
                .changed
                .wait_timeout_while(now, at_most, |p| !p.over)
                .unwrap();
        }
    }

    /// Cancels what is under way and can be, and waits for nothing: the page goes away.
    pub fn abandon(&self) {
        if let Some(job) = self.job.lock().unwrap().clone() {
            std::thread::spawn(move || job.cancel());
        }
    }
}

impl Job {
    fn is_over(&self) -> bool {
        self.progress.lock().unwrap().over
    }

    fn cancel(&self) -> bool {
        let stopped = self.stop.ask();
        // It may wait for a yes.
        let _now = self.progress.lock().unwrap();
        self.changed.notify_all();
        stopped
    }
}

/// What publishing is like here, before anything is started.
#[derive(Serialize)]
pub struct Info {
    repository: &'static str,
    holds: Vec<Held>,
}

#[derive(Serialize)]
struct Held {
    folder: &'static str,
    why: &'static str,
}

#[tauri::command]
pub fn publish_info() -> Info {
    Info {
        repository: FLOWS,
        holds: HOLDS
            .iter()
            .filter_map(|(folder, why)| {
                Some(Held {
                    folder,
                    why: (*why)?,
                })
            })
            .collect(),
    }
}

/// Runs what may take a while off the threads that answer the page.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, HostError> + Send + 'static,
) -> Result<T, HostError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(io)?
}

#[tauri::command]
pub async fn publish_start<R: Runtime>(
    app: AppHandle<R>,
    checkout: String,
    request: Request,
) -> Result<u32, HostError> {
    blocking(move || {
        let (flows, products) = app.state::<crate::Checkouts>().for_publishing(&checkout)?;
        let setup = Setup {
            target: Target::github(),
            finder: Finder::system(),
            flows,
            products,
        };
        app.state::<Publisher>().start(setup, request)
    })
    .await
}

#[tauri::command]
pub fn publish_read(publisher: tauri::State<Publisher>, job: u32) -> Result<State, HostError> {
    publisher.read(job)
}

#[tauri::command]
pub fn publish_confirm(
    publisher: tauri::State<Publisher>,
    job: u32,
    commit: String,
) -> Result<(), HostError> {
    publisher.confirm(job, &commit)
}

#[tauri::command]
pub async fn publish_cancel<R: Runtime>(app: AppHandle<R>, job: u32) -> Result<(), HostError> {
    blocking(move || app.state::<Publisher>().cancel(job)).await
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
        ] {
            assert!(github.is(url, FLOWS), "{url}");
        }
        for url in [
            "https://github.com/someone/flows",
            "https://github.com.example.invalid/Tam-ma/flows",
            "https://github.com/Tam-ma/flows-2",
            "https://example.invalid/Tam-ma/flows",
            "git@example.invalid:Tam-ma/flows.git",
            "",
            "ü",
        ] {
            assert!(!github.is(url, FLOWS), "{url}");
        }
        assert!(Target::at(r"C:\hub").is("C:/hub/Tam-ma/flows.git", FLOWS));
    }

    #[test]
    fn says_why_a_source_is_on_hold() {
        assert!(hold("brain").is_some());
        for open in ["shared", "local", "lite"] {
            assert_eq!(hold(open), None);
        }
    }
}
