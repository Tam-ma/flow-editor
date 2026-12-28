//! What the page may ask of the publisher.

use super::agent::Agent;
use super::merge::{AuthResolver, Follow, Merge};
use super::progress::{ask, deploy, Deploy};
use super::review::Answers;
use super::shell::LONG;
use super::tools::Finder;
use super::{Plan, PublishAuth, Publisher, Request, Setup, State, Target, FLOWS, HOLDS};
use crate::flows::{ErrorKind, HostError};
use crate::io;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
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

/// How the pull requests that were opened are looked at while the app is open.
pub fn follow<R: Runtime>(app: AppHandle<R>) -> Follow {
    let Setup {
        target,
        finder,
        network,
        ..
    } = setup(PathBuf::new(), PublishAuth::DefaultGh);
    let auth: AuthResolver = Arc::new(move |own_copy| {
        if !own_copy {
            return Ok(PublishAuth::DefaultGh);
        }
        let github = app.state::<Arc<crate::github::GitHub>>();
        let (config, _) = crate::github_dirs(&app, &github).map_err(|e| e.message)?;
        github.publish_auth(&config)
    });
    Follow {
        target,
        finder,
        network,
        every: Duration::from_secs(20),
        auth: Some(auth),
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
        app.state::<Publisher>().start(setup(flows, auth), request)
    })
    .await
}

/// What earlier publishes left on GitHub.
#[tauri::command]
pub async fn publish_unfinished<R: Runtime>(app: AppHandle<R>) -> Result<Vec<Plan>, HostError> {
    blocking(move || Ok(app.state::<Publisher>().unfinished())).await
}

#[tauri::command]
pub async fn publish_finish<R: Runtime>(
    app: AppHandle<R>,
    commit: String,
) -> Result<u32, HostError> {
    // It needs no checkout: all there is to send is on GitHub or noted.
    blocking(move || {
        let publisher = app.state::<Publisher>();
        let checkouts = app.state::<crate::Checkouts>();
        let pending = publisher
            .unfinished()
            .into_iter()
            .find(|p| p.commit == commit);
        let auth = match pending {
            // Of a damaged note nothing is asked of GitHub.
            Some(ref p)
                if p.broken.is_none() && (p.own_copy || !checkouts.has_developer_folders()) =>
            {
                let github = app.state::<std::sync::Arc<crate::github::GitHub>>();
                let (config, _) = crate::github_dirs(&app, &github)?;
                github
                    .publish_auth(&config)
                    .map_err(|e| HostError::new(ErrorKind::Invalid, e))?
            }
            _ => PublishAuth::DefaultGh,
        };
        let setup = setup(PathBuf::new(), auth);
        publisher.finish(setup, &commit)
    })
    .await
}

/// Forgets the note of what was left, on this computer only. Nothing in it can ask GitHub anything.
#[tauri::command]
pub async fn publish_forget<R: Runtime>(
    app: AppHandle<R>,
    commit: String,
    mark: String,
) -> Result<(), HostError> {
    blocking(move || app.state::<Publisher>().forget(&commit, &mark)).await
}

#[tauri::command]
pub fn publish_read(publisher: tauri::State<Publisher>, job: u32) -> Result<State, HostError> {
    publisher.read(job)
}

#[tauri::command]
pub fn publish_confirm(
    publisher: tauri::State<Publisher>,
    job: u32,
    ask: u32,
    answers: Answers,
) -> Result<(), HostError> {
    publisher.confirm(job, ask, answers)
}

/// Another review, before the question is asked again.
#[tauri::command]
pub fn publish_review(
    publisher: tauri::State<Publisher>,
    job: u32,
    ask: u32,
    agent: String,
) -> Result<(), HostError> {
    publisher.review(job, ask, &agent)
}

/// The agents on this computer that can review.
#[tauri::command]
pub async fn publish_agents<R: Runtime>(app: AppHandle<R>) -> Result<Vec<Agent>, HostError> {
    blocking(move || app.state::<Publisher>().agents(&Finder::system())).await
}

#[tauri::command]
pub fn publish_merges(publisher: tauri::State<Publisher>) -> Vec<Merge> {
    publisher.merges()
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MergeOrder {
    Stop,
    Resume,
    Forget,
}

#[tauri::command]
pub async fn publish_tell_merge<R: Runtime>(
    app: AppHandle<R>,
    pull: u64,
    how: MergeOrder,
) -> Result<(), HostError> {
    blocking(move || {
        let publisher = app.state::<Publisher>();
        match how {
            MergeOrder::Stop => publisher.stop_merge(pull),
            MergeOrder::Resume => publisher.resume_merge(pull),
            MergeOrder::Forget => publisher.forget_merge(pull),
        }
    })
    .await
}

#[tauri::command]
pub async fn publish_cancel<R: Runtime>(app: AppHandle<R>, job: u32) -> Result<(), HostError> {
    blocking(move || app.state::<Publisher>().cancel(job)).await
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

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Page {
    Pull,
    Run,
    /// The branches: the number is not used.
    Branches,
}

/// The address of a page of the flows repository.
fn address(what: Page, number: u64) -> String {
    let page = match what {
        Page::Pull => format!("pull/{number}"),
        Page::Run => format!("actions/runs/{number}"),
        Page::Branches => "branches".into(),
    };
    format!("https://github.com/{FLOWS}/{page}")
}

/// Shows a page of the flows repository in the browser: only at an address that is made here.
#[tauri::command]
pub async fn publish_open(what: Page, number: u64) -> Result<(), HostError> {
    blocking(move || {
        crate::browser::open(&address(what, number))
            .map_err(|why| HostError::new(ErrorKind::Io, why))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_the_addresses_of_the_repository_itself() {
        for (what, page) in [
            (Page::Pull, "pull/7"),
            (Page::Run, "actions/runs/7"),
            (Page::Branches, "branches"),
        ] {
            assert_eq!(
                address(what, 7),
                format!("https://github.com/{FLOWS}/{page}")
            );
        }
    }
}
