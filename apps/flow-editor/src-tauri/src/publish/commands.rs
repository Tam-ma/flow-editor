//! What the page may ask of the publisher.

use super::agent::Agent;
use super::left::is_branch;
use super::progress::{ask, deploy, Deploy};
use super::review::{Answers, Open};
use super::shell::LONG;
use super::tools::Finder;
use super::{
    Left, Listed, Place, PublishAuth, Publisher, Request, Setup, State, Target, FLOWS, HOLDS,
};
use crate::flows::{ErrorKind, HostError};
use crate::io;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Runtime};

/// Publishing to the real repository, from this checkout of it.
fn setup(flows: PathBuf, auth: PublishAuth) -> Setup {
    Setup {
        target: Target::github(),
        finder: Finder::system(),
        flows,
        network: LONG,
        auth,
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
    job: String,
    checkout: String,
    request: Request,
) -> Result<(), HostError> {
    // Before anything that takes a while: the page may be loaded again meanwhile.
    let turn = app.state::<Publisher>().turn();
    blocking(move || {
        let checkouts = app.state::<crate::Checkouts>();
        let github = app.state::<std::sync::Arc<crate::github::GitHub>>();
        let (flows, auth) = if checkouts.has_developer_folders() {
            (
                checkouts.for_publishing_with(&checkout, None)?,
                PublishAuth::DefaultGh,
            )
        } else {
            let copy = crate::own_copy(&app, &github);
            let flows = checkouts.for_publishing_with(&checkout, copy.as_deref())?;
            let (config, _) = crate::github_dirs(&app, &github)?;
            let auth = github
                .publish_auth(&config)
                .map_err(|e| HostError::new(ErrorKind::Invalid, e))?;
            (flows, auth)
        };
        let publisher = app.state::<Publisher>();
        publisher.start(&job, turn, setup(flows, auth), request)
    })
    .await
}

/// What must still be fixed: closing the editor forgets it.
#[tauri::command]
pub fn publish_open_points(publisher: tauri::State<Publisher>) -> Vec<Open> {
    publisher.open_points()
}

/// The notes of publishes, and whether one goes on.
#[tauri::command]
pub async fn publish_unfinished<R: Runtime>(app: AppHandle<R>) -> Result<Listed, HostError> {
    blocking(move || Ok(app.state::<Publisher>().listed())).await
}

/// The notes of earlier versions of the app, which can take long to read.
#[tauri::command]
pub async fn publish_earlier<R: Runtime>(app: AppHandle<R>) -> Result<Vec<Left>, HostError> {
    blocking(move || app.state::<Publisher>().earlier()).await
}

/// Forgets a note, on this computer only. Nothing in it can ask GitHub anything.
#[tauri::command]
pub async fn publish_forget<R: Runtime>(
    app: AppHandle<R>,
    place: Place,
    name: String,
    mark: String,
) -> Result<(), HostError> {
    blocking(move || app.state::<Publisher>().forget(place, &name, &mark)).await
}

/// Sets aside what has the name of a note, or of their folder, and can never be read as one.
#[tauri::command]
pub async fn publish_set_aside<R: Runtime>(
    app: AppHandle<R>,
    place: Place,
    id: String,
) -> Result<(), HostError> {
    blocking(move || app.state::<Publisher>().set_aside(place, &id)).await
}

#[tauri::command]
pub fn publish_read(publisher: tauri::State<Publisher>, job: String) -> Result<State, HostError> {
    publisher.read(&job)
}

#[tauri::command]
pub fn publish_confirm(
    publisher: tauri::State<Publisher>,
    job: String,
    ask: u32,
    answers: Answers,
) -> Result<(), HostError> {
    publisher.confirm(&job, ask, answers)
}

/// Another review, before the question is asked again.
#[tauri::command]
pub fn publish_review(
    publisher: tauri::State<Publisher>,
    job: String,
    ask: u32,
    agent: String,
) -> Result<(), HostError> {
    publisher.review(&job, ask, &agent)
}

/// The agents on this computer that can review.
#[tauri::command]
pub async fn publish_agents<R: Runtime>(app: AppHandle<R>) -> Result<Vec<Agent>, HostError> {
    blocking(move || app.state::<Publisher>().agents(&Finder::system())).await
}

#[tauri::command]
pub async fn publish_cancel<R: Runtime>(app: AppHandle<R>, job: String) -> Result<(), HostError> {
    blocking(move || app.state::<Publisher>().cancel(&job)).await
}

/// Where the version's pull request and the deploys are now.
#[tauri::command]
pub async fn publish_progress(
    folder: String,
    id: String,
    version: String,
    file: String,
) -> Result<Value, HostError> {
    blocking(move || ask(&Finder::system(), &folder, &id, &version, &file)).await
}

#[tauri::command]
pub async fn publish_deploy(commit: String, have: Option<String>) -> Result<Deploy, HostError> {
    blocking(move || deploy(&Finder::system(), &commit, have.as_deref())).await
}

/// A page of the flows repository.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Page {
    Pull(u64),
    Run(u64),
    /// All pull requests that a branch has had, open and ended; of every branch when none is known.
    Branch(Option<String>),
}

/// The address of a page; none for a branch that the app would not name so.
fn address(page: &Page) -> Option<String> {
    let page = match page {
        Page::Pull(number) => format!("pull/{number}"),
        Page::Run(number) => format!("actions/runs/{number}"),
        Page::Branch(None) => "pulls?q=is%3Apr".into(),
        // The slash is the only sign in such a name that has to be written another way.
        Page::Branch(Some(name)) if is_branch(name) => {
            format!("pulls?q=is%3Apr+head%3A{}", name.replace('/', "%2F"))
        }
        Page::Branch(_) => return None,
    };
    Some(format!("https://github.com/{FLOWS}/{page}"))
}

/// Shows a page of the flows repository in the browser: only at an address that is made here.
#[tauri::command]
pub async fn publish_open(page: Page) -> Result<(), HostError> {
    let at = address(&page).ok_or_else(|| super::invalid("that is not a branch of a publish"))?;
    blocking(move || crate::browser::open(&at).map_err(|why| HostError::new(ErrorKind::Io, why)))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_the_addresses_of_the_repository_itself() {
        let branch = |name: &str| Page::Branch(Some(name.into()));
        for (what, page) in [
            (Page::Pull(7), "pull/7"),
            (Page::Run(7), "actions/runs/7"),
            (Page::Branch(None), "pulls?q=is%3Apr"),
            // Open and ended: the search names no state.
            (
                branch("flow/lite-sample.pack-1.1.0"),
                "pulls?q=is%3Apr+head%3Aflow%2Flite-sample.pack-1.1.0",
            ),
        ] {
            let want = format!("https://github.com/{FLOWS}/{page}");
            assert_eq!(address(&what), Some(want));
        }
        assert_eq!(address(&branch("main")), None);
        assert_eq!(address(&branch("flow/lite-a&b=c-1.1.0")), None);
    }
}
