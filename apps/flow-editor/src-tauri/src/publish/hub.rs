//! The repositories on GitHub: git to and from them, signed in by `gh`, and what `gh` itself says
//! about the account and the pull requests.

use super::shell::{End, Said, Shell, SHORT};
use super::tools::Need;
use super::{Other, Pull, FLOWS};
use crate::published::is_revision;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;

pub const MAIN: &str = "refs/remotes/origin/main";

/// A repository of our own in the publish's folder, whose `origin` is one on GitHub.
pub struct Copy<'a> {
    pub shell: &'a Shell,
    pub dir: PathBuf,
    /// What it is called, and its address.
    name: String,
    url: String,
}

impl<'a> Copy<'a> {
    /// A new one, with nothing in it yet.
    pub fn new(
        shell: &'a Shell,
        dir: PathBuf,
        name: &str,
        url: String,
        kind: &[&str],
    ) -> Result<Self, End> {
        fs::create_dir(&dir).map_err(|e| e.to_string())?;
        let copy = Copy {
            shell,
            dir,
            name: name.into(),
            url,
        };
        let mut init = vec!["init", "-q", "--template=", "--initial-branch=main"];
        init.extend(kind);
        let cannot = "no repository could be made for the publish";
        copy.git(cannot, &init)?;
        copy.git(cannot, &["remote", "add", "origin", &copy.url])?;
        Ok(copy)
    }

    /// What git answers here, or the failure in words that start with `what`.
    pub fn git(&self, what: &str, args: &[&str]) -> Result<String, End> {
        self.shell.asked(&self.dir, what, args)
    }

    /// Git with GitHub: signed in by `gh`, and to the one address, which git itself confirms for
    /// both directions right before.
    fn remote(&self, args: &[&str]) -> Result<Said, End> {
        for push in [false, true] {
            let mut ask = vec!["remote", "get-url", "--all"];
            if push {
                ask.push("--push");
            }
            ask.push("origin");
            let real = self.git("git", &ask)?;
            if real != self.url {
                let does = if push { "send to" } else { "read from" };
                let real = super::shell::hidden(&real);
                return Err(format!("git would {does} {real} instead of {}", self.url).into());
            }
        }
        let gh = self.shell.tools.get(Need::Gh).program.to_string_lossy();
        let gh = gh.replace('\\', "/").replace('\'', r"'\''");
        let helper = format!("!'{gh}' auth git-credential");
        let sign_in = [("credential.helper", ""), ("credential.helper", &*helper)];
        let at_most = self.shell.network;
        self.shell.git_with(&self.dir, args, at_most, &sign_in)
    }

    /// Fetches `what`, and no more of its history when it is `shallow`.
    pub fn fetch(&self, what: &[&str], shallow: bool) -> Result<(), End> {
        let mut args = vec!["fetch", "-q", "--no-tags"];
        if shallow {
            args.push("--depth=1");
        }
        args.push("origin");
        args.extend(what);
        let said = self.remote(&args)?;
        if said.ok() {
            Ok(())
        } else {
            Err(format!("{} cannot be fetched: {}", self.name, said.why()).into())
        }
    }

    /// The commit a name is at here.
    pub fn at(&self, name: &str) -> Result<String, End> {
        let at = self.git(
            "git",
            &["rev-parse", "--verify", &format!("{name}^{{commit}}")],
        )?;
        if is_revision(&at) {
            Ok(at)
        } else {
            Err(format!("git does not say which commit {name} is").into())
        }
    }

    /// The commit `main` is at now, fetched.
    pub fn main(&self, shallow: bool) -> Result<String, End> {
        self.fetch(&[&format!("+refs/heads/main:{MAIN}")], shallow)?;
        self.at(MAIN)
    }

    /// The commit a branch is at on GitHub, when it is there.
    pub fn branch(&self, name: &str) -> Result<Option<String>, End> {
        let name = format!("refs/heads/{name}");
        let said = self.remote(&["ls-remote", "origin", &name])?;
        if !said.ok() {
            return Err(format!("{} does not answer: {}", self.name, said.why()).into());
        }
        Ok(said.out.split_whitespace().next().map(str::to_owned))
    }

    /// Makes a branch at the commit. One that is there, wherever it is, makes this fail.
    pub fn create(&self, name: &str, commit: &str) -> Result<Said, End> {
        let lease = format!("--force-with-lease=refs/heads/{name}:");
        let to = format!("{commit}:refs/heads/{name}");
        self.remote(&["push", "-q", "--no-verify", &lease, "origin", &to])
    }

    /// Removes a branch, when it is at the commit still.
    pub fn delete(&self, name: &str, commit: &str) -> Result<Said, End> {
        let lease = format!("--force-with-lease=refs/heads/{name}:{commit}");
        let to = format!(":refs/heads/{name}");
        self.remote(&["push", "-q", "--no-verify", &lease, "origin", &to])
    }
}

/// Who is signed in now. `gh` keeps the token, and says only the name.
pub fn account(shell: &Shell) -> Result<String, End> {
    let said = shell.gh(&["api", "user", "--jq", ".login"], SHORT)?;
    let account = said.out.trim().to_owned();
    if said.ok() && !account.is_empty() {
        return Ok(account);
    }
    let signed_out = said.code == Some(4) || said.err.iter().any(|l| l.contains("auth login"));
    Err(if signed_out {
        "nobody is signed in to GitHub: run `gh auth login` in a terminal, and try again".into()
    } else {
        format!("GitHub does not answer: {}", said.why()).into()
    })
}

/// Who is signed in, and that they may push to the flows repository.
pub fn sign_in(shell: &Shell) -> Result<String, End> {
    let account = account(shell)?;
    #[derive(Deserialize)]
    struct Repository {
        name: String,
        push: bool,
    }
    let at = format!("repos/{FLOWS}");
    let only = "{name: .full_name, push: (.permissions.push // false)}";
    let said = shell.gh(&["api", &at, "--jq", only], SHORT)?;
    let repository = serde_json::from_str::<Repository>(&said.out)
        .ok()
        .filter(|_| said.ok())
        .ok_or_else(|| format!("{account} cannot see {FLOWS}: {}", said.why()))?;
    if repository.name != FLOWS {
        return Err(format!("{FLOWS} is {} now", repository.name).into());
    }
    if !repository.push {
        return Err(format!("{account} may not push to {FLOWS}").into());
    }
    Ok(account)
}

/// An open pull request into `main`, and the commit its branch is at.
#[derive(Deserialize)]
pub struct Opened {
    #[serde(flatten)]
    pub pull: Pull,
    pub head: String,
}

/// The open pull request of a branch.
pub fn pull(shell: &Shell, branch: &str) -> Result<Option<Opened>, End> {
    let owner = FLOWS.split('/').next().unwrap_or_default();
    let at = format!("repos/{FLOWS}/pulls?state=open&base=main&head={owner}:{branch}");
    let only = "map({number, html_url, head: .head.sha})";
    let said = shell.gh(&["api", &at, "--jq", only], SHORT)?;
    let pulls: Vec<Opened> = serde_json::from_str(&said.out)
        .ok()
        .filter(|_| said.ok())
        .ok_or_else(|| format!("GitHub does not answer: {}", said.why()))?;
    Ok(pulls.into_iter().next())
}

/// Opens the pull request, or says why GitHub did not.
pub fn open(shell: &Shell, title: &str, body: &str, branch: &str) -> Result<Pull, End> {
    let request =
        serde_json::json!({ "title": title, "body": body, "head": branch, "base": "main" });
    let file = shell.files.dir.join("pull-request.json");
    fs::write(&file, request.to_string()).map_err(|e| e.to_string())?;
    let (at, file) = (format!("repos/{FLOWS}/pulls"), file.to_string_lossy());
    let args = ["api", "--method", "POST", &at, "--input", &file];
    let only = ["--jq", "{number, html_url}"];
    let said = shell.gh(&[&args[..], &only[..]].concat(), shell.network.min(SHORT))?;
    serde_json::from_str(&said.out)
        .ok()
        .filter(|_| said.ok())
        .ok_or_else(|| said.why().into())
}

/// What is asked about a pull request's files.
pub const FILES: &str = "files(first: 100) { pageInfo { hasNextPage } nodes { path } }";

/// The part of a question about the open pull requests.
pub fn open_ones(fields: &str) -> String {
    format!(
        "open: pullRequests(states: OPEN, baseRefName: \"main\", first: 50, after: $after, \
         orderBy: {{field: CREATED_AT, direction: DESC}}) \
         {{ pageInfo {{ hasNextPage endCursor }} nodes {{ {fields} }} }}"
    )
}

/// The open pull requests with any of the files, but for that of `ours`. One with too many files
/// to read may have them, and is named too.
pub fn others(shell: &Shell, files: &BTreeSet<&str>, ours: Option<u64>) -> Result<Vec<Other>, End> {
    let (owner, name) = FLOWS.split_once('/').unwrap_or_default();
    let open = open_ones(&format!("number title {FILES}"));
    let query = format!(
        "query=query($after: String) {{ repository(owner: \"{owner}\", name: \"{name}\") {{ {open} }} }}"
    );
    let mut out = vec![];
    let mut after = None::<String>;
    loop {
        let mut args = vec!["api", "graphql", "-f", &query];
        let at = after.as_ref().map(|a| format!("after={a}"));
        if let Some(at) = &at {
            args.extend(["-f", at]);
        }
        let said = shell.gh(&args, SHORT)?;
        let answer: Value = serde_json::from_str(&said.out).unwrap_or_default();
        let open = &answer["data"]["repository"]["open"];
        let (Some(nodes), true) = (open["nodes"].as_array(), said.ok()) else {
            return Err(format!("GitHub does not say what else is open: {}", said.why()).into());
        };
        for n in nodes {
            let paths = n["files"]["nodes"].as_array();
            let has = paths
                .into_iter()
                .flatten()
                .filter_map(|f| f["path"].as_str())
                .any(|p| files.contains(p));
            let more = n["files"]["pageInfo"]["hasNextPage"] != Value::Bool(false);
            let number = n["number"].as_u64().unwrap_or_default();
            if (has || more) && Some(number) != ours {
                out.push(Other {
                    number,
                    title: n["title"].as_str().unwrap_or_default().into(),
                    sure: has,
                });
            }
        }
        let page = &open["pageInfo"];
        after = page["endCursor"].as_str().map(str::to_owned);
        if page["hasNextPage"] != Value::Bool(true) || after.is_none() {
            return Ok(out);
        }
    }
}
