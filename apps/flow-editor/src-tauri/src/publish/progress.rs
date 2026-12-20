//! What became of a published version: its pull request, and the deploys of each product.
//! The host only asks, through the person's `gh`. The page says what the answers mean.

use super::shell::{End, Said, Shell, LONG, SHORT};
use super::tools::{Finder, Need};
use super::{blocking, branch_of, hub, HOLDS};
use crate::flows::{self, ErrorKind, HostError, LIMIT};
use crate::layout::is_flow_id;
use crate::published::is_revision;
use crate::runner::Files;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::Path;

/// Each product and its channels. GitHub keeps the deploys of each in an environment of the name
/// `<product>-<channel>`.
const PRODUCTS: [&str; 3] = ["desktop", "lite", "brain"];
const CHANNELS: [&str; 2] = ["staging", "production"];

/// The artifact with what a deploy did, and the file in it.
const REPORT: &str = "flow-deploy-report";

/// What is asked about a pull request.
const PULL: &str = "number url title state isDraft mergeStateStatus reviewDecision mergedAt \
    mergeCommit { oid } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }";

/// One answer with all there is to show: the pull requests a version may be in, and the latest
/// deploys to each environment. The pull request is that which put its file on `main`, or an open
/// one with the file; its own branch says the rest.
fn query() -> String {
    let mut environments = String::new();
    for product in PRODUCTS {
        for channel in CHANNELS {
            environments.push_str(&format!(
                "{product}_{channel}: deployments(environments: [\"{product}-{channel}\"], first: 20, \
                 orderBy: {{field: CREATED_AT, direction: DESC}}) {{ pageInfo {{ hasNextPage }} \
                 nodes {{ createdAt commitOid payload latestStatus {{ state createdAt }} }} }} "
            ));
        }
    }
    let (owner, name) = super::FLOWS.split_once('/').unwrap_or_default();
    let pull = format!("{PULL} {}", hub::FILES);
    let open = hub::open_ones(&pull);
    format!(
        "query($branch: String!, $path: String!, $after: String) {{ \
         repository(owner: \"{owner}\", name: \"{name}\") {{ \
         pullRequests(headRefName: $branch, baseRefName: \"main\", first: 1, \
         orderBy: {{field: CREATED_AT, direction: DESC}}) {{ nodes {{ {pull} }} }} {open} \
         main: object(expression: \"refs/heads/main\") {{ ... on Commit {{ \
         history(first: 1, path: $path) {{ nodes {{ oid \
         associatedPullRequests(first: 1) {{ nodes {{ {pull} }} }} }} }} }} }} \
         {environments}}} }}"
    )
}

/// The run that deploys a merge, and what it reported.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct Deploy {
    /// As GitHub has it: `id`, `run_attempt`, `status`, `conclusion` and `html_url`. None when
    /// there is none (yet).
    pub run: Option<Value>,
    /// The text of the report; none when the run has none, or when the caller has it.
    pub report: Option<String>,
}

fn shell(finder: &Finder) -> Result<Shell, HostError> {
    let tools = finder.find(&[Need::Gh], &|_, _| None);
    Ok(Shell {
        files: Files::new().map_err(crate::io)?,
        marks: None,
        stop: Default::default(),
        tools: tools.map_err(|missing| {
            let missing: Vec<_> = missing
                .iter()
                .map(|m| format!("{} is missing. {}", m.name, m.why))
                .collect();
            HostError::new(ErrorKind::Io, missing.join(" "))
        })?,
        protocol: "none",
        network: LONG,
    })
}

fn failed(end: End) -> HostError {
    let message = match end {
        End::Cancelled => "it was stopped".into(),
        End::Failed(f) => f.message,
    };
    HostError::new(ErrorKind::Io, message)
}

fn answer(said: Result<Said, End>) -> Result<Value, HostError> {
    let said = said.map_err(failed)?;
    serde_json::from_str(&said.out)
        .ok()
        .filter(|_| said.ok())
        .ok_or_else(|| {
            HostError::new(
                ErrorKind::Io,
                format!("GitHub does not answer: {}", said.why()),
            )
        })
}

/// The repository's part of the answer to [`query`].
pub fn ask(
    finder: &Finder,
    folder: &str,
    id: &str,
    version: &str,
    file: &str,
) -> Result<Value, HostError> {
    let known = HOLDS.iter().any(|(name, _)| *name == folder);
    let path = file.strip_suffix(&format!("/{id}/{version}.json"));
    let inside = path.is_some_and(|p| !p.split('/').any(|s| matches!(s, "" | "." | "..")));
    if !known || !is_flow_id(id) || flows::semver(version).is_none() || !inside {
        return Err(super::invalid(format!(
            "{id} {version} is no version of a flow"
        )));
    }
    let query = format!("query={}", query());
    let branch = format!("branch={}", branch_of(folder, id, version));
    let path = format!("path={file}");
    let args = ["api", "graphql", "-f", &query, "-f", &branch, "-f", &path];
    let mut said = answer(shell(finder)?.gh(&args, SHORT))?;
    match said.pointer_mut("/data/repository") {
        Some(repository) if repository.is_object() => Ok(repository.take()),
        _ => Err(HostError::new(
            ErrorKind::Io,
            format!("GitHub shows you no {}", super::FLOWS),
        )),
    }
}

/// The latest deploy run of a commit of `main`, with its report once it has ended. `have` is the
/// run, as `id/attempt`, whose report is known already: a run that is started again is another.
pub fn deploy(finder: &Finder, commit: &str, have: Option<&str>) -> Result<Deploy, HostError> {
    if !is_revision(commit) {
        return Err(super::invalid("that is no commit"));
    }
    let shell = shell(finder)?;
    let at = format!(
        "repos/{}/actions/workflows/deploy.yml/runs?head_sha={commit}&per_page=30",
        super::FLOWS
    );
    let only = "{workflow_runs: [.workflow_runs[] | \
                {id, run_attempt, run_started_at, status, conclusion, html_url}]}";
    let mut runs = answer(shell.gh(&["api", &at, "--jq", only], SHORT))?;
    let runs = runs["workflow_runs"].as_array_mut().map(std::mem::take);
    // An old one may be started again, and is then the latest.
    let last = runs.into_iter().flatten().max_by_key(|r| {
        let at = r["run_started_at"].as_str().unwrap_or_default().to_owned();
        (at, r["id"].as_u64())
    });
    let Some(run) = last else {
        return Ok(Deploy::default());
    };
    let key = format!("{}/{}", run["id"], run["run_attempt"]);
    let mut report = None;
    let ended = run["status"] == "completed" && have != Some(&*key);
    if let (true, Some(id)) = (ended, run["id"].as_u64()) {
        let dir = shell.files.dir.join("report");
        fs::create_dir(&dir).map_err(crate::io)?;
        let (id, to) = (id.to_string(), dir.to_string_lossy());
        let args = [
            "run",
            "download",
            &id,
            "-R",
            super::FLOWS,
            "-n",
            REPORT,
            "--dir",
            &to,
        ];
        // A run that failed early has none, and an old one's is gone.
        if shell.gh(&args, LONG).map_err(failed)?.ok() {
            report = read_report(&dir);
        }
    }
    Ok(Deploy {
        run: Some(run),
        report,
    })
}

/// The one JSON file of the artifact.
fn read_report(dir: &Path) -> Option<String> {
    let mut files = fs::read_dir(dir).ok()?.flatten().map(|e| e.path());
    let file = files.find(|p| p.extension().is_some_and(|e| e == "json"))?;
    let about = fs::symlink_metadata(&file).ok()?;
    (about.is_file() && about.len() <= LIMIT).then(|| fs::read_to_string(&file).ok())?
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
}

/// Shows a pull request or a deploy run of the flows repository in the browser.
#[tauri::command]
pub async fn publish_open(what: Page, number: u64) -> Result<(), HostError> {
    blocking(move || {
        let number = number.to_string();
        let kind = match what {
            Page::Pull => "pr",
            Page::Run => "run",
        };
        let args = [kind, "view", &number, "-R", super::FLOWS, "--web"];
        let said = shell(&Finder::system())?.gh(&args, SHORT).map_err(failed)?;
        if said.ok() {
            Ok(())
        } else {
            Err(HostError::new(ErrorKind::Io, said.why()))
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// For a look at the real thing, by hand: it reads, and says only how much there is.
    #[test]
    #[ignore = "asks GitHub as the person signed in"]
    fn asks_the_real_repository() {
        let var = |name: &str| std::env::var(name).unwrap();
        let finder = Finder::system();
        let (folder, id, version) = (var("FOLDER"), var("ID"), var("VERSION"));
        let file = format!("{folder}/{id}/{version}.json");
        let said = ask(&finder, &folder, &id, &version, &file).unwrap();
        let out = std::path::PathBuf::from(var("OUT"));
        fs::write(out.join("progress.json"), said.to_string()).unwrap();
        let commit = &said["main"]["history"]["nodes"][0]["associatedPullRequests"]["nodes"][0]
            ["mergeCommit"]["oid"];
        let deployed = deploy(&finder, commit.as_str().unwrap(), None).unwrap();
        let text = serde_json::to_string(&deployed).unwrap();
        fs::write(out.join("deploy.json"), text).unwrap();
        let run = deployed.run.unwrap();
        let key = format!("{}/{}", run["id"], run["run_attempt"]);
        let again = deploy(&finder, commit.as_str().unwrap(), Some(&key)).unwrap();
        println!(
            "report {}, asked for again {}",
            deployed.report.is_some(),
            again.report.is_some()
        );
    }
}
