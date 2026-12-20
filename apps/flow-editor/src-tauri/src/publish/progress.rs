//! What became of a published version: its pull request, and the deploys of each product.
//! The host only asks, through the person's `gh`. The page says what the answers mean.

use super::shell::{End, Said, Shell, LONG, SHORT};
use super::tools::{Finder, Need, Tools};
use super::{blocking, branch_of, HOLDS};
use crate::flows::{self, ErrorKind, HostError, LIMIT};
use crate::layout::is_flow_id;
use crate::published::is_revision;
use crate::runner::Files;
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::Path;

/// Each product and its channels. GitHub keeps the deploys of each in an environment of the name
/// `<product>-<channel>`.
const PRODUCTS: [&str; 3] = ["desktop", "lite", "brain"];
const CHANNELS: [&str; 2] = ["staging", "production"];

/// The artifact with what a deploy did, and the file in it.
const REPORT: &str = "flow-deploy-report";

/// One answer with all there is to show: the newest pull request of the branch, and the latest
/// deploys to each environment.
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
    format!(
        "query($branch: String!) {{ repository(owner: \"{owner}\", name: \"{name}\") {{ \
         pullRequests(headRefName: $branch, baseRefName: \"main\", first: 1, \
         orderBy: {{field: CREATED_AT, direction: DESC}}) {{ nodes {{ \
         number url title state isDraft mergeStateStatus reviewDecision mergedAt \
         mergeCommit {{ oid }} \
         commits(last: 1) {{ nodes {{ commit {{ statusCheckRollup {{ state }} }} }} }} }} }} \
         {environments}}} }}"
    )
}

/// The run that deploys a merge, and what it reported.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct Deploy {
    /// As GitHub has it: `status`, `conclusion` and `html_url`. None when there is none (yet).
    pub run: Option<Value>,
    /// The text of the report; none when the run has none.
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
pub fn ask(finder: &Finder, folder: &str, id: &str, version: &str) -> Result<Value, HostError> {
    let known = HOLDS.iter().any(|(name, _)| *name == folder);
    if !known || !is_flow_id(id) || flows::semver(version).is_none() {
        return Err(super::invalid(format!(
            "{id} {version} is no version of a flow"
        )));
    }
    let query = format!("query={}", query());
    let branch = format!("branch={}", branch_of(folder, id, version));
    let args = ["api", "graphql", "-f", &query, "-f", &branch];
    let mut said = answer(shell(finder)?.gh(&args, SHORT))?;
    match said.pointer_mut("/data/repository") {
        Some(repository) if repository.is_object() => Ok(repository.take()),
        _ => Err(HostError::new(
            ErrorKind::Io,
            format!("GitHub shows you no {}", super::FLOWS),
        )),
    }
}

/// The newest deploy run of a commit of `main`, with its report once it has ended.
pub fn deploy(finder: &Finder, commit: &str) -> Result<Deploy, HostError> {
    if !is_revision(commit) {
        return Err(super::invalid("that is no commit"));
    }
    let shell = shell(finder)?;
    let at = format!(
        "repos/{}/actions/workflows/deploy.yml/runs?head_sha={commit}&per_page=1",
        super::FLOWS
    );
    let only = "{workflow_runs: [.workflow_runs[] | {id, status, conclusion, html_url}]}";
    let mut runs = answer(shell.gh(&["api", &at, "--jq", only], SHORT))?;
    let Some(run) = runs.pointer_mut("/workflow_runs/0").map(Value::take) else {
        return Ok(Deploy::default());
    };
    let mut report = None;
    if let (Some("completed"), Some(id)) = (run["status"].as_str(), run["id"].as_u64()) {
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
) -> Result<Value, HostError> {
    blocking(move || ask(&Finder::system(), &folder, &id, &version)).await
}

#[tauri::command]
pub async fn publish_deploy(commit: String) -> Result<Deploy, HostError> {
    blocking(move || deploy(&Finder::system(), &commit)).await
}

/// Shows a pull request of the flows repository in the browser.
#[tauri::command]
pub async fn publish_open(number: u64) -> Result<(), HostError> {
    blocking(move || {
        let number = number.to_string();
        let args = ["pr", "view", &number, "-R", super::FLOWS, "--web"];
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
        let said = ask(&finder, &var("FOLDER"), &var("ID"), &var("VERSION")).unwrap();
        let out = std::path::PathBuf::from(var("OUT"));
        fs::write(out.join("progress.json"), said.to_string()).unwrap();
        let pull = &said["pullRequests"]["nodes"][0];
        let commit = pull["mergeCommit"]["oid"].as_str().unwrap();
        let deploy = deploy(&finder, commit).unwrap();
        fs::write(
            out.join("deploy.json"),
            serde_json::to_string(&deploy).unwrap(),
        )
        .unwrap();
        println!(
            "run {}, report {}",
            deploy.run.is_some(),
            deploy.report.is_some()
        );
    }
}
