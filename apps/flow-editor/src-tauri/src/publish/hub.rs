//! The repositories on GitHub: git to and from them, signed in by `gh`, and what `gh` itself says
//! about the account and the pull requests.

use super::block::Block;
use super::check::sha256;
use super::shell::{End, Said, Shell, SHORT};
use super::tools::Need;
use super::{Other, Plan, PublishAuth, Pull, FLOWS};
use crate::flows::semver;
use crate::github::copy::{app_helper_for, credential_config, gh_helper};
use crate::published::is_revision;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::PathBuf;
use std::time::Duration;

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
        let helper = match &self.shell.auth {
            PublishAuth::AppToken { .. } if self.shell.protocol == "https" => {
                let me = std::env::current_exe().map_err(|e| End::from(e.to_string()))?;
                let h = app_helper_for(&me, &self.url)
                    .ok_or_else(|| End::from(format!("cannot authenticate to {}", self.url)))?;
                Some(h)
            }
            PublishAuth::AppToken { .. } => None,
            PublishAuth::DefaultGh | PublishAuth::ApprovedGh { .. } => {
                Some(gh_helper(&self.shell.tools.get(Need::Gh).program))
            }
        };
        let pairs = credential_config(&self.url, helper.as_deref());
        let sign_in: Vec<(&str, &str)> = pairs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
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

    /// Whether `changes` are these files, each added, and `commit` has the very contents.
    pub fn adds(
        &self,
        changes: &str,
        commit: &str,
        want: &BTreeMap<&str, String>,
    ) -> Result<bool, End> {
        let args = ["diff", "--no-renames", "--name-status", "-z", changes, "--"];
        let has = self.git("git", &args)?;
        let has: Vec<&str> = has.split('\0').filter(|s| !s.is_empty()).collect();
        let is: BTreeSet<(&str, &str)> = has
            .chunks(2)
            .map(|c| (c[0], c.get(1).copied().unwrap_or_default()))
            .collect();
        if is != want.keys().map(|f| ("A", *f)).collect() {
            return Ok(false);
        }
        for (file, hash) in want {
            if sha256(&self.blob(commit, file)?) != *hash {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// The contents of a file in a commit.
    pub fn blob(&self, commit: &str, file: &str) -> Result<Vec<u8>, End> {
        let object = format!("{commit}:{file}");
        let args = ["cat-file", "blob", &object];
        self.shell.bytes(&self.dir, &args, &[], b"")
    }

    /// The versions of a flow in a commit that are next to the one in `file`: the newest before it,
    /// and the newest of all when that is after it.
    pub fn around(
        &self,
        commit: &str,
        file: &str,
    ) -> Result<(Option<String>, Option<String>), End> {
        let (dir, _) = file.rsplit_once('/').unwrap_or_default();
        let version = |path: &str| {
            let name = path.strip_prefix(dir)?.strip_prefix('/')?;
            semver(name.strip_suffix(".json")?)
        };
        let dir = format!("{dir}/");
        let all = self.git("git", &["ls-tree", "--name-only", "-z", commit, "--", &dir])?;
        let all = all.split('\0').filter_map(|p| Some((version(p)?, p)));
        let (mut before, mut after) = (None, None);
        for one in all {
            let to = if Some(one.0) < version(file) {
                &mut before
            } else if Some(one.0) > version(file) {
                &mut after
            } else {
                continue;
            };
            *to = (*to).max(Some(one));
        }
        let path = |one: Option<(_, &str)>| one.map(|(_, p)| p.to_owned());
        Ok((path(before), path(after)))
    }

    /// Makes a commit: its tree is that of `from` with these files on top, each as the number git
    /// has for its contents.
    pub fn commit(
        &self,
        from: &str,
        blobs: &[(String, &str)],
        parents: &[&str],
        (name, email): (&str, &str),
        message: &str,
    ) -> Result<String, End> {
        let index = self.dir.join(".git/publish-index");
        let index = index.to_string_lossy();
        let env = [
            ("GIT_INDEX_FILE", &*index),
            ("GIT_AUTHOR_NAME", name),
            ("GIT_AUTHOR_EMAIL", email),
            ("GIT_COMMITTER_NAME", name),
            ("GIT_COMMITTER_EMAIL", email),
        ];
        let object = |args: &[&str], input: &[u8]| -> Result<String, End> {
            let said = self.shell.bytes(&self.dir, args, &env, input)?;
            Ok(String::from_utf8_lossy(&said).trim().to_owned())
        };
        object(&["read-tree", from], b"")?;
        for (blob, file) in blobs {
            let entry = format!("100644,{blob},{file}");
            object(&["update-index", "--add", "--cacheinfo", &entry], b"")?;
        }
        let tree = object(&["write-tree"], b"")?;
        let mut args = vec!["commit-tree", &tree];
        for parent in parents {
            args.extend(["-p", parent]);
        }
        let commit = object(&args, message.as_bytes())?;
        // The author, from git itself.
        let by = ["log", "-1", "--format=%an <%ae>%n%cn <%ce>", &commit];
        let who = format!("{name} <{email}>");
        if !is_revision(&commit) || self.git("git", &by)? != format!("{who}\n{who}") {
            return Err(format!("git made no commit of {who}").into());
        }
        Ok(commit)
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

    /// Adds to a branch. GitHub takes only what goes on from where the branch is.
    pub fn add_to(&self, name: &str, commit: &str) -> Result<Said, End> {
        let to = format!("{commit}:refs/heads/{name}");
        self.remote(&["push", "-q", "--no-verify", "origin", &to])
    }

    /// Removes a branch, when it is at the commit still.
    pub fn delete(&self, name: &str, commit: &str) -> Result<Said, End> {
        let lease = format!("--force-with-lease=refs/heads/{name}:{commit}");
        let to = format!(":refs/heads/{name}");
        self.remote(&["push", "-q", "--no-verify", &lease, "origin", &to])
    }
}

/// Who is signed in to GitHub.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Account {
    pub login: String,
    id: u64,
}

impl Account {
    /// The address GitHub gives everyone to commit with: it belongs to the account, and is no
    /// private one.
    pub fn email(&self) -> String {
        format!("{}+{}@users.noreply.github.com", self.id, self.login)
    }
}

/// Sends a GitHub API request with the app's keychain OAuth token. Never logs the token, and
/// refuses redirects so the token is never sent to another host.
fn token_api(
    token_fn: &dyn Fn() -> Result<crate::github::secret::Token, String>,
    api_base: &str,
    method: &str,
    path: &str,
    body: Option<&Value>,
    at_most: Duration,
) -> Result<Value, End> {
    let token = token_fn().map_err(End::from)?;
    let url = format!("{}/{}", api_base.trim_end_matches('/'), path.trim_start_matches('/'));
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(at_most))
        .max_redirects(0)
        .http_status_as_error(false)
        .build()
        .into();
    let bearer = format!("Bearer {}", token.reveal());
    let answer = match method {
        "GET" => agent
            .get(&url)
            .header("Accept", "application/vnd.github+json")
            .header("Authorization", &bearer)
            .header("User-Agent", "tamma-flow-editor")
            .call(),
        "POST" => agent
            .post(&url)
            .header("Accept", "application/vnd.github+json")
            .header("Authorization", &bearer)
            .header("User-Agent", "tamma-flow-editor")
            .send_json(body.unwrap_or(&Value::Null)),
        "PATCH" => agent
            .patch(&url)
            .header("Accept", "application/vnd.github+json")
            .header("Authorization", &bearer)
            .header("User-Agent", "tamma-flow-editor")
            .send_json(body.unwrap_or(&Value::Null)),
        "PUT" => agent
            .put(&url)
            .header("Accept", "application/vnd.github+json")
            .header("Authorization", &bearer)
            .header("User-Agent", "tamma-flow-editor")
            .send_json(body.unwrap_or(&Value::Null)),
        _ => return Err("unsupported GitHub request".into()),
    };
    let mut answer = answer.map_err(|_| End::from("GitHub cannot be reached"))?;
    let status = answer.status().as_u16();
    let text = answer
        .body_mut()
        .read_to_string()
        .unwrap_or_default();
    if status == 401 {
        return Err("the GitHub sign-in is no longer accepted: sign in again".into());
    }
    if !(200..300).contains(&status) {
        let msg = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v["message"].as_str().map(str::to_owned));
        return Err(match msg {
            Some(m) if !m.is_empty() => format!("GitHub answered (HTTP {status}): {m}").into(),
            _ => format!("GitHub answered (HTTP {status})").into(),
        });
    }
    serde_json::from_str(&text).map_err(|_| End::from("GitHub's answer could not be read"))
}

/// Who is signed in now. `gh` keeps its token, or the app reads its own from the keychain.
pub fn account(shell: &Shell) -> Result<Account, End> {
    if let PublishAuth::AppToken {
        token, api_base, ..
    } = &shell.auth
    {
        let user = token_api(token.as_ref(), api_base, "GET", "user", None, SHORT)?;
        let login = user["login"].as_str().map(str::to_owned);
        let id = user["id"].as_u64();
        return match (login, id) {
            (Some(login), Some(id)) => Ok(Account { login, id }),
            _ => Err("GitHub did not say which account is signed in".into()),
        };
    }
    let said = shell.gh(&["api", "user", "--jq", "{login, id}"], SHORT)?;
    if let (true, Ok(account)) = (said.ok(), serde_json::from_str::<Account>(&said.out)) {
        if let PublishAuth::ApprovedGh { login } = &shell.auth {
            if account.login != *login {
                return Err(format!(
                    "the GitHub command-line tool is signed in as {} now, not {login}: approve {} or switch gh back to {login}",
                    account.login, account.login
                )
                .into());
            }
        }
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
pub fn sign_in(shell: &Shell) -> Result<Account, End> {
    let account = account(shell)?;
    let login = &account.login;
    #[derive(Deserialize)]
    struct Repository {
        name: String,
        push: bool,
    }
    let at = format!("repos/{FLOWS}");
    let repository = if let PublishAuth::AppToken {
        token, api_base, ..
    } = &shell.auth
    {
        let v = token_api(token.as_ref(), api_base, "GET", &at, None, SHORT)?;
        let name = v["full_name"]
            .as_str()
            .ok_or_else(|| End::from(format!("{login} cannot see {FLOWS}")))?
            .to_owned();
        let push = v["permissions"]["push"].as_bool().unwrap_or(false);
        Repository { name, push }
    } else {
        let only = "{name: .full_name, push: (.permissions.push // false)}";
        let said = shell.gh(&["api", &at, "--jq", only], SHORT)?;
        serde_json::from_str::<Repository>(&said.out)
            .ok()
            .filter(|_| said.ok())
            .ok_or_else(|| format!("{login} cannot see {FLOWS}: {}", said.why()))?
    };
    if repository.name != FLOWS {
        return Err(format!("{FLOWS} is {} now", repository.name).into());
    }
    if !repository.push {
        return Err(format!("{login} may not push to {FLOWS}").into());
    }
    Ok(account)
}

/// An open pull request into `main`, and the commit its branch is at.
#[derive(Deserialize)]
pub struct Opened {
    #[serde(flatten)]
    pub pull: Pull,
    pub head: String,
    author: Option<String>,
    /// The repository the branch is in.
    from: Option<String>,
    body: Option<String>,
}

impl Opened {
    /// Whether it is what this app opens for a plan: the person's, from its branch, at its commit,
    /// and with its review in the text.
    pub fn is_of(&self, plan: &Plan) -> bool {
        self.head == plan.commit
            && self.author.as_ref() == Some(&plan.account)
            && self.from.as_deref() == Some(FLOWS)
            && self.body.as_deref().is_some_and(|b| {
                let block = Block::mark(b);
                block.is_some() && block == Block::mark(&plan.body)
            })
    }
}

/// The open pull request of a branch.
pub fn pull(shell: &Shell, branch: &str) -> Result<Option<Opened>, End> {
    let owner = FLOWS.split('/').next().unwrap_or_default();
    let at = format!("repos/{FLOWS}/pulls?state=open&base=main&head={owner}:{branch}");
    if let PublishAuth::AppToken {
        token, api_base, ..
    } = &shell.auth
    {
        let arr = token_api(token.as_ref(), api_base, "GET", &at, None, SHORT)?;
        let Some(first) = arr.as_array().and_then(|a| a.first()) else {
            return Ok(None);
        };
        let pull = Pull {
            number: first["number"]
                .as_u64()
                .ok_or_else(|| End::from("GitHub's answer could not be read"))?,
            url: first["html_url"]
                .as_str()
                .ok_or_else(|| End::from("GitHub's answer could not be read"))?
                .to_owned(),
        };
        return Ok(Some(Opened {
            pull,
            head: first["head"]["sha"].as_str().unwrap_or_default().to_owned(),
            author: first["user"]["login"].as_str().map(str::to_owned),
            from: first["head"]["repo"]["full_name"]
                .as_str()
                .map(str::to_owned),
            body: first["body"].as_str().map(str::to_owned),
        }));
    }
    let only = "map({number, html_url, head: .head.sha, author: .user.login, \
                from: .head.repo.full_name, body})";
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
    let at = format!("repos/{FLOWS}/pulls");
    if let PublishAuth::AppToken {
        token, api_base, ..
    } = &shell.auth
    {
        let v = token_api(
            token.as_ref(),
            api_base,
            "POST",
            &at,
            Some(&request),
            shell.network.min(SHORT),
        )?;
        return serde_json::from_value::<Pull>(v)
            .map_err(|_| End::from("GitHub's answer could not be read"));
    }
    let file = shell.files.dir.join("pull-request.json");
    fs::write(&file, request.to_string()).map_err(|e| e.to_string())?;
    let file = file.to_string_lossy();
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
    let raw_query = format!(
        "query($after: String) {{ repository(owner: \"{owner}\", name: \"{name}\") {{ {open} }} }}"
    );
    let query = format!("query={raw_query}");
    let mut out = vec![];
    let mut after = None::<String>;
    loop {
        let answer: Value = if let PublishAuth::AppToken {
            token, api_base, ..
        } = &shell.auth
        {
            let body = serde_json::json!({
                "query": raw_query,
                "variables": { "after": after },
            });
            token_api(token.as_ref(), api_base, "POST", "graphql", Some(&body), SHORT)?
        } else {
            let mut args = vec!["api", "graphql", "-f", &query];
            let at = after.as_ref().map(|a| format!("after={a}"));
            if let Some(at) = &at {
                args.extend(["-f", at]);
            }
            let said = shell.gh(&args, SHORT)?;
            if !said.ok() {
                return Err(format!("GitHub does not say what else is open: {}", said.why()).into());
            }
            serde_json::from_str(&said.out).unwrap_or_default()
        };
        let open = &answer["data"]["repository"]["open"];
        let Some(nodes) = open["nodes"].as_array() else {
            return Err("GitHub does not say what else is open".into());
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

/// How a check ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Passed {
    Yes,
    No,
    NotYet,
    /// It did not run, or says neither yes nor no.
    Skipped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Check {
    pub name: String,
    pub passed: Passed,
    pub url: Option<String>,
    /// The app on GitHub that made it.
    #[serde(skip)]
    pub app: Option<u64>,
}

/// A pull request as GitHub has it now.
pub struct Request {
    pub state: String,
    /// The commit of the merge.
    pub merged: Option<String>,
    pub draft: bool,
    /// The branch it goes into, and the commit main is at.
    pub base: String,
    pub main: String,
    pub head: String,
    /// Who opened it, and from which branch of which repository.
    pub author: Option<String>,
    pub branch: String,
    pub from: String,
    pub body: String,
    /// What GitHub makes of it all: `CLEAN`, `BLOCKED` and others.
    pub status: String,
    pub review: Option<String>,
    /// A conversation in it is not resolved.
    pub talks: bool,
    pub checks: Vec<Check>,
    /// Whether these are all.
    pub all: bool,
}

const REQUEST: &str = "state isDraft baseRefName headRefOid mergeStateStatus reviewDecision \
    author { login } headRefName headRepository { nameWithOwner } isCrossRepository body \
    mergeCommit { oid } reviewThreads(first: 100) { pageInfo { hasNextPage } nodes { isResolved } } \
    commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100) { \
    pageInfo { hasNextPage } nodes { __typename \
    ... on CheckRun { name status conclusion detailsUrl checkSuite { app { databaseId } } } \
    ... on StatusContext { context state targetUrl } } } } } } }";

fn check(node: &Value) -> Check {
    let text = |key: &str| node[key].as_str().map(str::to_owned);
    if node["__typename"] == "StatusContext" {
        return Check {
            name: text("context").unwrap_or_default(),
            passed: match node["state"].as_str() {
                Some("SUCCESS") => Passed::Yes,
                Some("PENDING" | "EXPECTED") => Passed::NotYet,
                _ => Passed::No,
            },
            url: text("targetUrl"),
            app: None,
        };
    }
    Check {
        name: text("name").unwrap_or_default(),
        passed: match (node["status"].as_str(), node["conclusion"].as_str()) {
            (Some("COMPLETED"), Some("SUCCESS")) => Passed::Yes,
            (Some("COMPLETED"), Some("SKIPPED" | "NEUTRAL")) => Passed::Skipped,
            (Some("COMPLETED"), _) => Passed::No,
            _ => Passed::NotYet,
        },
        url: text("detailsUrl"),
        app: node["checkSuite"]["app"]["databaseId"].as_u64(),
    }
}

/// How a pull request stands.
pub fn request(shell: &Shell, number: u64) -> Result<Request, End> {
    let (owner, name) = FLOWS.split_once('/').unwrap_or_default();
    let raw_query = format!(
        "query {{ repository(owner: \"{owner}\", name: \"{name}\") {{ \
         main: ref(qualifiedName: \"refs/heads/main\") {{ target {{ oid }} }} \
         pullRequest(number: {number}) {{ {REQUEST} }} }} }}"
    );
    let (answer, why): (Value, String) = if let PublishAuth::AppToken {
        token, api_base, ..
    } = &shell.auth
    {
        let body = serde_json::json!({ "query": raw_query });
        let v = token_api(token.as_ref(), api_base, "POST", "graphql", Some(&body), SHORT)?;
        (v, "unexpected answer".into())
    } else {
        let query = format!("query={raw_query}");
        let said = shell.gh(&["api", "graphql", "-f", &query], SHORT)?;
        if !said.ok() {
            return Err(format!("GitHub does not answer: {}", said.why()).into());
        }
        (
            serde_json::from_str(&said.out).unwrap_or_default(),
            said.why(),
        )
    };
    let repository = &answer["data"]["repository"];
    let pull = &repository["pullRequest"];
    let text = |v: &Value| v.as_str().map(str::to_owned);
    let (Some(state), Some(base), Some(head), Some(main)) = (
        text(&pull["state"]),
        text(&pull["baseRefName"]),
        text(&pull["headRefOid"]),
        text(&repository["main"]["target"]["oid"]),
    ) else {
        return Err(format!("GitHub does not answer: {why}").into());
    };
    let last = &pull["commits"]["nodes"][0]["commit"];
    let contexts = &last["statusCheckRollup"]["contexts"];
    // The checks of another commit say nothing of this one.
    let ours = last["oid"] == *head;
    let nodes = contexts["nodes"].as_array().filter(|_| ours);
    let more = |v: &Value| v["pageInfo"]["hasNextPage"] != Value::Bool(false);
    let here = pull["isCrossRepository"] == Value::Bool(false);
    let from = text(&pull["headRepository"]["nameWithOwner"]).filter(|_| here);
    let talks = &pull["reviewThreads"];
    let open = |t: &Value| t["isResolved"] != Value::Bool(true);
    Ok(Request {
        merged: text(&pull["mergeCommit"]["oid"]).filter(|_| state == "MERGED"),
        state,
        draft: pull["isDraft"] != Value::Bool(false),
        base,
        main,
        head,
        author: text(&pull["author"]["login"]),
        branch: text(&pull["headRefName"]).unwrap_or_default(),
        from: from.unwrap_or_default(),
        body: text(&pull["body"]).unwrap_or_default(),
        status: text(&pull["mergeStateStatus"]).unwrap_or_default(),
        review: text(&pull["reviewDecision"]),
        talks: more(talks) || talks["nodes"].as_array().into_iter().flatten().any(open),
        checks: nodes.into_iter().flatten().map(check).collect(),
        all: !more(contexts),
    })
}

/// What main asks of a pull request.
#[derive(Default)]
pub struct Required {
    /// The checks, each with the app that must make it when main says which.
    pub checks: Vec<(String, Option<u64>)>,
    /// It is merged by a queue.
    pub queue: bool,
    /// The rulesets by which a branch must have main's newest state to be merged.
    pub strict: Vec<u64>,
}

/// The rules of main, or why they cannot be read.
pub fn required(shell: &Shell) -> Result<Result<Required, String>, End> {
    let at = format!("repos/{FLOWS}/rules/branches/main?per_page=100");
    let rules: Vec<Value> = if let PublishAuth::AppToken {
        token, api_base, ..
    } = &shell.auth
    {
        match token_api(token.as_ref(), api_base, "GET", &at, None, SHORT) {
            Ok(Value::Array(arr)) => arr,
            Ok(_) => return Ok(Err("GitHub's answer could not be read".into())),
            Err(End::Failed(f)) => return Ok(Err(f.message)),
            Err(End::Cancelled) => return Err(End::Cancelled),
        }
    } else {
        let said = shell.gh(&["api", &at], SHORT)?;
        let rules: Option<Vec<Value>> = serde_json::from_str(&said.out).ok();
        let Some(rules) = rules.filter(|_| said.ok()) else {
            return Ok(Err(said.why()));
        };
        rules
    };
    let mut out = Required::default();
    for rule in rules {
        match rule["type"].as_str() {
            Some("merge_queue") => out.queue = true,
            Some("required_status_checks") => {
                let all = &rule["parameters"]["required_status_checks"];
                let strict = &rule["parameters"]["strict_required_status_checks_policy"];
                // Without a check it asks for nothing.
                if *strict == Value::Bool(true) && all.as_array().is_some_and(|a| !a.is_empty()) {
                    out.strict.extend(rule["ruleset_id"].as_u64());
                }
                for check in all.as_array().into_iter().flatten() {
                    let Some(name) = check["context"].as_str() else {
                        return Ok(Err("a check in them has no name".into()));
                    };
                    out.checks
                        .push((name.into(), check["integration_id"].as_u64()));
                }
            }
            _ => {}
        }
    }
    Ok(Ok(out))
}

/// Whether one of these rulesets is in force, and the person signed in cannot get round it.
pub fn binds(shell: &Shell, rulesets: &[u64]) -> Result<bool, End> {
    for id in rulesets {
        let at = format!("repos/{FLOWS}/rulesets/{id}");
        let rules: Value = if let PublishAuth::AppToken {
            token, api_base, ..
        } = &shell.auth
        {
            match token_api(token.as_ref(), api_base, "GET", &at, None, SHORT) {
                Ok(v) => v,
                Err(End::Cancelled) => return Err(End::Cancelled),
                Err(End::Failed(_)) => continue,
            }
        } else {
            let said = shell.gh(&["api", &at], SHORT)?;
            if !said.ok() {
                continue;
            }
            serde_json::from_str(&said.out).unwrap_or_default()
        };
        let never = rules["current_user_can_bypass"] == "never";
        if rules["enforcement"] == "active" && never {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Merges a pull request when its branch is at this commit, with a merge commit: that one is the
/// answer. No rule is got round, and nothing is left for GitHub to do later. What the commit says
/// is ours, or GitHub may take the text of the pull request for it.
/// Closes a pull request without a merge.
pub fn close(shell: &Shell, number: u64) -> Result<(), End> {
    let at = format!("repos/{FLOWS}/pulls/{number}");
    if let PublishAuth::AppToken {
        token, api_base, ..
    } = &shell.auth
    {
        let body = serde_json::json!({ "state": "closed" });
        return token_api(
            token.as_ref(),
            api_base,
            "PATCH",
            &at,
            Some(&body),
            shell.network.min(SHORT),
        )
        .map(drop)
        .map_err(|e| match e {
            End::Failed(f) => {
                format!("pull request #{number} could not be closed: {}", f.message).into()
            }
            End::Cancelled => End::Cancelled,
        });
    }
    let args = ["api", "--method", "PATCH", &at, "-f", "state=closed"];
    let said = shell.gh(&args, shell.network.min(SHORT))?;
    if said.ok() {
        return Ok(());
    }
    Err(format!("pull request #{number} could not be closed: {}", said.why()).into())
}

pub fn merge(
    shell: &Shell,
    number: u64,
    branch: &str,
    commit: &str,
    files: &[&str],
) -> Result<String, End> {
    let at = format!("repos/{FLOWS}/pulls/{number}/merge");
    let owner = FLOWS.split('/').next().unwrap_or_default();
    let commit_title = format!("Merge pull request #{number} from {owner}/{branch}");
    let commit_message = format!("Publishes {}", files.join(", "));
    if let PublishAuth::AppToken {
        token, api_base, ..
    } = &shell.auth
    {
        let body = serde_json::json!({
            "sha": commit,
            "merge_method": "merge",
            "commit_title": commit_title,
            "commit_message": commit_message,
        });
        let answer = token_api(
            token.as_ref(),
            api_base,
            "PUT",
            &at,
            Some(&body),
            shell.network.min(SHORT),
        )?;
        return match (answer["merged"].as_bool(), answer["sha"].as_str()) {
            (Some(true), Some(merged)) if is_revision(merged) => Ok(merged.into()),
            _ => Err("GitHub did not merge it".into()),
        };
    }
    let sha = format!("sha={commit}");
    let title = format!("commit_title={commit_title}");
    let message = format!("commit_message={commit_message}");
    let args = [
        "api",
        "--method",
        "PUT",
        &at,
        "-f",
        &sha,
        "-f",
        "merge_method=merge",
        "-f",
        &title,
        "-f",
        &message,
    ];
    let said = shell.gh(&args, shell.network.min(SHORT))?;
    let answer: Value = serde_json::from_str(&said.out).unwrap_or_default();
    match (answer["merged"].as_bool(), answer["sha"].as_str()) {
        (Some(true), Some(merged)) if said.ok() && is_revision(merged) => Ok(merged.into()),
        _ => Err(said.why().into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::publish::tools::Finder;
    use std::sync::Arc;

    #[test]
    fn app_token_auth_queries_github_api_without_gh() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            for _ in 0..5 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap();
                let req = String::from_utf8_lossy(&buf[..n]);
                assert!(
                    req.contains("Authorization: Bearer sample-device-token")
                        || req.contains("authorization: Bearer sample-device-token"),
                    "missing bearer header: {req}"
                );
                let line = req.lines().next().unwrap_or("");
                let body = if line.starts_with("GET /user ") {
                    r#"{"login":"device-user","id":42}"#
                } else if line.starts_with("GET /repos/Tam-ma/flows ") {
                    r#"{"full_name":"Tam-ma/flows","permissions":{"push":true}}"#
                } else if line.starts_with("GET /repos/Tam-ma/flows/pulls?") {
                    r#"[]"#
                } else if line.starts_with("POST /repos/Tam-ma/flows/pulls ") {
                    r#"{"number":12,"html_url":"https://github.com/Tam-ma/flows/pull/12"}"#
                } else if line.starts_with("POST /graphql ") {
                    r#"{"data":{"repository":{"open":{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[]}}}}"#
                } else {
                    "{}"
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                stream.write_all(resp.as_bytes()).unwrap();
            }
        });
        let auth = PublishAuth::AppToken {
            login: "device-user".into(),
            token: Arc::new(|| {
                Ok(crate::github::secret::Token::new("sample-device-token".into()).unwrap())
            }),
            api_base: format!("http://{addr}"),
        };
        // No `gh` in Finder at all — only git is needed!
        let shell = Shell::open(&Finder::default(), &[], "none", SHORT, None, Default::default())
            .unwrap()
            .with_auth(auth);
        let acc = sign_in(&shell).unwrap();
        assert_eq!(acc.login, "device-user");
        assert!(pull(&shell, "flow/lite-sample-1.0.0").unwrap().is_none());
        let opened = open(&shell, "Title", "Body", "flow/lite-sample-1.0.0").unwrap();
        assert_eq!(opened.number, 12);
        let other = others(&shell, &BTreeSet::from(["lite/a/1.0.0.json"]), None).unwrap();
        assert!(other.is_empty());
        server.join().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn approved_gh_refuses_when_gh_switched_accounts() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("flow-editor-hub-gh-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let gh = dir.join("gh");
        fs::write(&gh, "#!/bin/sh\necho '{\"login\":\"account-b\",\"id\":2}'\n").unwrap();
        fs::set_permissions(&gh, fs::Permissions::from_mode(0o755)).unwrap();
        let mut finder = Finder::default();
        finder.given.insert(
            Need::Gh,
            crate::publish::tools::Tool {
                program: gh,
                first: vec![],
            },
        );
        let shell = Shell::open(&finder, &[Need::Gh], "none", SHORT, None, Default::default())
            .unwrap()
            .with_auth(PublishAuth::ApprovedGh {
                login: "account-a".into(),
            });
        let err = account(&shell).unwrap_err();
        let msg = match err {
            End::Failed(f) => f.message,
            End::Cancelled => panic!("unexpected cancel"),
        };
        assert!(msg.contains("account-b") && msg.contains("account-a"), "{msg}");
        let _ = fs::remove_dir_all(&dir);
    }

    /// For a look at the real thing, by hand: it only reads, and says only how much there is.
    #[test]
    #[ignore = "asks GitHub as the person signed in"]
    fn asks_how_a_real_pull_request_stands() {
        let number = std::env::var("PULL").unwrap().parse().unwrap();
        let finder = Finder::system();
        let stop = Default::default();
        let shell = Shell::open(&finder, &[Need::Gh], "none", SHORT, None, stop).unwrap();
        let account = account(&shell).unwrap();
        assert!(account.email().ends_with("@users.noreply.github.com"));
        let seen = request(&shell, number).unwrap();
        let passed = seen.checks.iter().filter(|c| c.passed == Passed::Yes);
        println!(
            "{} {} talks {} merged {} checks {} passed {} all {} apps {:?}",
            seen.state,
            seen.status,
            seen.talks,
            seen.merged.is_some(),
            seen.checks.len(),
            passed.count(),
            seen.all,
            seen.checks.iter().map(|c| c.app).collect::<BTreeSet<_>>()
        );
        let required = required(&shell).unwrap().unwrap();
        println!("requires {:?}, queue {}", required.checks, required.queue);
    }
}
