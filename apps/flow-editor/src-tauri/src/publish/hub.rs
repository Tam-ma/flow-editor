//! The repositories on GitHub: git to and from them, signed in by `gh`, and what `gh` itself says
//! about the account and the pull requests.

use super::block::Block;
use super::check::sha256;
use super::shell::{End, Said, Shell, SHORT};
use super::tools::Need;
use super::{Other, Plan, PublishAuth, Pull, Standing, FLOWS};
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

    /// The newest version of a flow in a commit that comes before the one in `file`.
    pub fn before(&self, commit: &str, file: &str) -> Result<Option<String>, End> {
        let (dir, _) = file.rsplit_once('/').unwrap_or_default();
        let version = |path: &str| {
            let name = path.strip_prefix(dir)?.strip_prefix('/')?;
            semver(name.strip_suffix(".json")?)
        };
        let dir = format!("{dir}/");
        let all = self.git("git", &["ls-tree", "--name-only", "-z", commit, "--", &dir])?;
        let all = all.split('\0').filter_map(|p| Some((version(p)?, p)));
        let before = all.filter(|(v, _)| Some(*v) < version(file)).max();
        Ok(before.map(|(_, path)| path.to_owned()))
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
    let url = format!(
        "{}/{}",
        api_base.trim_end_matches('/'),
        path.trim_start_matches('/')
    );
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
        _ => return Err("unsupported GitHub request".into()),
    };
    let mut answer = answer.map_err(|_| End::from("GitHub cannot be reached"))?;
    let status = answer.status().as_u16();
    let text = answer.body_mut().read_to_string().unwrap_or_default();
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

/// A pull request of a branch, where it goes, and the commit its branch is at.
pub struct Found {
    pub pull: Pull,
    pub standing: Standing,
    pub head: String,
    /// The branch it goes into.
    pub base: String,
    author: Option<String>,
    /// The repository the branch is in.
    from: Option<String>,
    body: Option<String>,
}

impl Found {
    /// None when GitHub does not say which it is, how it stands or where its branch is.
    fn read(pull: &Value) -> Option<Found> {
        let text = |v: &Value| v.as_str().map(str::to_owned);
        Some(Found {
            pull: Pull {
                number: pull["number"].as_u64()?,
                url: text(&pull["html_url"])?,
            },
            standing: match pull["state"].as_str()? {
                "open" => Standing::Open,
                "closed" if pull.get("merged_at")?.is_null() => Standing::Closed,
                "closed" => Standing::Merged,
                _ => return None,
            },
            head: text(&pull["head"]["sha"]).filter(|c| is_revision(c))?,
            base: text(&pull["base"]["ref"])?,
            author: text(&pull["user"]["login"]),
            from: text(&pull["head"]["repo"]["full_name"]),
            body: text(&pull["body"]),
        })
    }

    /// Whether it is what this app opens for a plan: the person's, from its branch, and with its
    /// review in the text. Its branch may be at another commit by now. None when GitHub leaves out
    /// anything of that: only a whole answer says that it is not ours.
    pub fn is_of(&self, plan: &Plan) -> Option<bool> {
        let (author, from, body) = (
            self.author.as_ref()?,
            self.from.as_ref()?,
            self.body.as_ref()?,
        );
        let block = Block::mark(body);
        // One that has ended may be of an earlier publish of the same files, with the same review.
        let this = self.standing == Standing::Open
            || self.head == plan.commit
            || body.contains(&plan.commit);
        Some(
            self.base == "main"
                && *author == plan.account
                && from == FLOWS
                && block.is_some()
                && block == Block::mark(&plan.body)
                && this,
        )
    }
}

/// The pull requests of a branch, the open ones or `all`, wherever they go: somebody may have
/// pointed one at another branch. Those into `main` come first.
pub fn pulls(shell: &Shell, branch: &str, state: &str) -> Result<Vec<Found>, End> {
    let owner = FLOWS.split('/').next().unwrap_or_default();
    let at = format!("repos/{FLOWS}/pulls?state={state}&head={owner}:{branch}");
    let answer = if let PublishAuth::AppToken {
        token, api_base, ..
    } = &shell.auth
    {
        token_api(token.as_ref(), api_base, "GET", &at, None, SHORT)?
    } else {
        // The same names as in the answer itself, and no more of it than is read. A key that is not
        // there would come out as null, which `merged_at` may be: without it the state is not known.
        let only = "map({number, html_url, merged_at, body, base: {ref: .base.ref}, \
                    state: (if has(\"merged_at\") then .state else null end), \
                    user: {login: .user.login}, \
                    head: {sha: .head.sha, repo: {full_name: .head.repo.full_name}}})";
        let said = shell.gh(&["api", &at, "--jq", only], SHORT)?;
        serde_json::from_str(&said.out)
            .ok()
            .filter(|_| said.ok())
            .ok_or_else(|| format!("GitHub does not answer: {}", said.why()))?
    };
    let all = answer.as_array().map(|all| all.iter().map(Found::read));
    let mut all: Vec<Found> = all
        .and_then(Iterator::collect::<Option<_>>)
        .ok_or("GitHub's answer could not be read")?;
    all.sort_by_key(|p| p.base != "main");
    Ok(all)
}

/// Opens the pull request, or says why GitHub did not. With the commit that GitHub opened it at,
/// when it says that: it takes the branch by its name.
pub fn open(
    shell: &Shell,
    title: &str,
    body: &str,
    branch: &str,
) -> Result<(Pull, Option<String>), End> {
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
        let head = v["head"]["sha"].as_str().map(str::to_owned);
        return serde_json::from_value::<Pull>(v)
            .map(|pull| (pull, head))
            .map_err(|_| End::from("GitHub's answer could not be read"));
    }
    let file = shell.files.dir.join("pull-request.json");
    fs::write(&file, request.to_string()).map_err(|e| e.to_string())?;
    let file = file.to_string_lossy();
    let args = ["api", "--method", "POST", &at, "--input", &file];
    let only = ["--jq", "{number, html_url, head: .head.sha}"];
    let said = shell.gh(&[&args[..], &only[..]].concat(), shell.network.min(SHORT))?;
    #[derive(Deserialize)]
    struct New {
        #[serde(flatten)]
        pull: Pull,
        head: Option<String>,
    }
    serde_json::from_str::<New>(&said.out)
        .ok()
        .filter(|_| said.ok())
        .map(|new| (new.pull, new.head))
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

/// The open pull requests with any of the files. One with too many files to read may have them,
/// and is named too.
pub fn others(shell: &Shell, files: &BTreeSet<&str>) -> Result<Vec<Other>, End> {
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
            token_api(
                token.as_ref(),
                api_base,
                "POST",
                "graphql",
                Some(&body),
                SHORT,
            )?
        } else {
            let mut args = vec!["api", "graphql", "-f", &query];
            let at = after.as_ref().map(|a| format!("after={a}"));
            if let Some(at) = &at {
                args.extend(["-f", at]);
            }
            let said = shell.gh(&args, SHORT)?;
            if !said.ok() {
                return Err(
                    format!("GitHub does not say what else is open: {}", said.why()).into(),
                );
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
            if has || more {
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
}

/// A pull request as GitHub has it now.
pub struct Request {
    pub state: String,
    /// The commit of the merge.
    pub merged: Option<String>,
    pub draft: bool,
    /// The branch it goes into.
    pub base: String,
    pub head: String,
    /// Who opened it, and from which branch of which repository.
    pub author: String,
    pub branch: String,
    pub from: String,
    pub body: String,
    /// What GitHub makes of it all: `CLEAN`, `BLOCKED` and others.
    pub status: String,
    pub review: Option<String>,
    /// A conversation in it is not resolved, of those that were read.
    pub talks: bool,
    /// Whether it has more conversations than were read.
    pub more_talks: bool,
    pub checks: Vec<Check>,
    /// Whether it has more checks than these.
    pub more_checks: bool,
}

const REQUEST: &str = "state isDraft baseRefName headRefOid mergeStateStatus reviewDecision \
    author { login } headRefName headRepository { nameWithOwner } isCrossRepository body \
    mergeCommit { oid } reviewThreads(first: 100) { pageInfo { hasNextPage } nodes { isResolved } } \
    commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100) { \
    pageInfo { hasNextPage } nodes { __typename \
    ... on CheckRun { name status conclusion detailsUrl } \
    ... on StatusContext { context state targetUrl } } } } } } }";

/// None when it does not say which it is and how it ended.
fn check(node: &Value) -> Option<Check> {
    let text = |key: &str| node[key].as_str().map(str::to_owned);
    if node["__typename"] == "StatusContext" {
        return Some(Check {
            name: text("context")?,
            passed: match &*text("state")? {
                "SUCCESS" => Passed::Yes,
                "PENDING" | "EXPECTED" => Passed::NotYet,
                _ => Passed::No,
            },
            url: text("targetUrl"),
        });
    }
    Some(Check {
        name: text("name")?,
        passed: match &*text("status")? {
            "COMPLETED" => match &*text("conclusion")? {
                "SUCCESS" => Passed::Yes,
                "SKIPPED" | "NEUTRAL" => Passed::Skipped,
                _ => Passed::No,
            },
            _ => Passed::NotYet,
        },
        url: text("detailsUrl"),
    })
}

/// The entries of a list, and whether there are more of them. None when it does not say both.
fn page(list: &Value) -> Option<(&Vec<Value>, bool)> {
    let more = list["pageInfo"]["hasNextPage"].as_bool()?;
    Some((list["nodes"].as_array()?, more))
}

/// How a pull request stands, from a whole answer: when anything is missing in it, that is not
/// known now, and is never taken for a difference.
pub fn request(shell: &Shell, number: u64) -> Result<Request, End> {
    let (owner, name) = FLOWS.split_once('/').unwrap_or_default();
    let raw_query = format!(
        "query {{ repository(owner: \"{owner}\", name: \"{name}\") {{ \
         pullRequest(number: {number}) {{ {REQUEST} }} }} }}"
    );
    let (answer, why): (Value, String) = if let PublishAuth::AppToken {
        token, api_base, ..
    } = &shell.auth
    {
        let body = serde_json::json!({ "query": raw_query });
        let v = token_api(
            token.as_ref(),
            api_base,
            "POST",
            "graphql",
            Some(&body),
            SHORT,
        )?;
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
    if answer["errors"].as_array().is_some_and(|e| !e.is_empty()) {
        return Err("GitHub answers with an error, so how it stands is not known now".into());
    }
    let pull = &answer["data"]["repository"]["pullRequest"];
    if pull.is_null() {
        return Err(format!("GitHub does not answer: {why}").into());
    }
    read(pull).ok_or_else(|| "GitHub does not say clearly how it stands".into())
}

/// What an answer says of a pull request; none when anything is missing.
fn read(pull: &Value) -> Option<Request> {
    let text = |v: &Value| v.as_str().map(str::to_owned);
    let (state, head) = (text(&pull["state"])?, text(&pull["headRefOid"])?);
    // A key that is missing is not one that is null.
    let merged = text(&pull.get("mergeCommit")?["oid"]);
    let merged = merged.filter(|c| state == "MERGED" && is_revision(c));
    let review = pull.get("reviewDecision")?;
    if !matches!(&*state, "OPEN" | "CLOSED" | "MERGED") || (state == "MERGED") != merged.is_some() {
        return None;
    }
    let from = text(&pull["headRepository"]["nameWithOwner"])?;
    let elsewhere = pull["isCrossRepository"].as_bool()?;
    let (talks, more_talks) = page(&pull["reviewThreads"])?;
    let mut open = false;
    for t in talks {
        open |= !t["isResolved"].as_bool()?;
    }
    let last = &pull["commits"]["nodes"][0]["commit"];
    // The checks of another commit say nothing of this one, and one without any has no rollup.
    if last["oid"].as_str()? != head {
        return None;
    }
    let rollup = last.get("statusCheckRollup")?;
    let (checks, more_checks) = if rollup.is_null() {
        (vec![], false)
    } else {
        let (nodes, more) = page(&rollup["contexts"])?;
        (nodes.iter().map(check).collect::<Option<_>>()?, more)
    };
    Some(Request {
        merged,
        state,
        draft: pull["isDraft"].as_bool()?,
        base: text(&pull["baseRefName"])?,
        head,
        author: text(&pull["author"]["login"])?,
        branch: text(&pull["headRefName"])?,
        from: if elsewhere { String::new() } else { from },
        body: text(&pull["body"])?,
        status: text(&pull["mergeStateStatus"])?,
        review: if review.is_null() {
            None
        } else {
            Some(text(review)?)
        },
        talks: open,
        more_talks,
        checks,
        more_checks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::publish::tools::Finder;
    use serde_json::json;
    use std::sync::Arc;

    #[test]
    fn app_token_says_not_known_when_github_leaves_something_out_of_a_pull_request() {
        use std::io::Write;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let commit = "a".repeat(40);
        let block = Block::new(&Default::default(), &Default::default());
        let body = format!("Of {commit}.\n\n{}", block.text());
        let whole = json!({
            "number": 7, "html_url": "https://github.com/Tam-ma/flows/pull/7", "state": "closed",
            "merged_at": null, "body": body, "user": { "login": "device-user" },
            "base": { "ref": "main" }, "head": { "sha": commit, "repo": { "full_name": FLOWS } },
        });
        let without = |path: &[&str]| {
            let mut pull = whole.clone();
            let (last, on) = path.split_last().unwrap();
            let at = on.iter().fold(&mut pull, |at, key| &mut at[*key]);
            at.as_object_mut().unwrap().remove(*last);
            pull
        };
        // Whether it is this app's is not known, and the whole answer says that it is.
        let whose = [
            without(&["user", "login"]),
            without(&["head", "repo", "full_name"]),
            without(&["body"]),
        ];
        // Nothing is known of what the branch has.
        let none = [
            without(&["number"]),
            without(&["head", "sha"]),
            without(&["merged_at"]),
            without(&["state"]),
            without(&["base", "ref"]),
        ];
        let answers: Vec<Value> = [&whole]
            .into_iter()
            .chain(&whose)
            .chain(&none)
            .cloned()
            .collect();
        let server = std::thread::spawn(move || {
            for pull in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let asks = crate::stand_in::whole(&mut stream);
                assert!(asks.starts_with("GET /repos/Tam-ma/flows/pulls?state=all"));
                let body = json!([pull]).to_string();
                let head = "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length:";
                write!(stream, "{head} {}\r\n\r\n{body}", body.len()).unwrap();
            }
        });
        let token = || Ok(crate::github::secret::Token::new("sample-device-token".into()).unwrap());
        let finder = Finder::default();
        let shell = Shell::open(&finder, &[], "none", SHORT, None, Default::default()).unwrap();
        let shell = shell.with_auth(PublishAuth::AppToken {
            login: "device-user".into(),
            token: Arc::new(token),
            api_base: format!("http://{addr}"),
        });
        let plan = Plan {
            account: "device-user".into(),
            commit,
            body,
            ..Plan::default()
        };
        let look = || pulls(&shell, "flow/lite-sample-1.0.0", "all");
        assert_eq!(look().unwrap()[0].is_of(&plan), Some(true));
        for _ in &whose {
            assert_eq!(look().unwrap()[0].is_of(&plan), None);
        }
        for _ in &none {
            assert!(look().is_err());
        }
        server.join().unwrap();
    }

    #[test]
    fn app_token_auth_queries_github_api_without_gh() {
        use std::io::Write;
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            for _ in 0..5 {
                let (mut stream, _) = listener.accept().unwrap();
                let req = crate::stand_in::whole(&mut stream);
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
        let shell = Shell::open(
            &Finder::default(),
            &[],
            "none",
            SHORT,
            None,
            Default::default(),
        )
        .unwrap()
        .with_auth(auth);
        let acc = sign_in(&shell).unwrap();
        assert_eq!(acc.login, "device-user");
        assert!(pulls(&shell, "flow/lite-sample-1.0.0", "all")
            .unwrap()
            .is_empty());
        let opened = open(&shell, "Title", "Body", "flow/lite-sample-1.0.0").unwrap();
        assert_eq!(opened.0.number, 12);
        let other = others(&shell, &BTreeSet::from(["lite/a/1.0.0.json"])).unwrap();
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
        fs::write(
            &gh,
            "#!/bin/sh\necho '{\"login\":\"account-b\",\"id\":2}'\n",
        )
        .unwrap();
        fs::set_permissions(&gh, fs::Permissions::from_mode(0o755)).unwrap();
        let mut finder = Finder::default();
        finder.given.insert(
            Need::Gh,
            crate::publish::tools::Tool {
                program: gh,
                first: vec![],
            },
        );
        let shell = Shell::open(
            &finder,
            &[Need::Gh],
            "none",
            SHORT,
            None,
            Default::default(),
        )
        .unwrap()
        .with_auth(PublishAuth::ApprovedGh {
            login: "account-a".into(),
        });
        let err = account(&shell).unwrap_err();
        let msg = match err {
            End::Failed(f) => f.message,
            End::Cancelled => panic!("unexpected cancel"),
        };
        assert!(
            msg.contains("account-b") && msg.contains("account-a"),
            "{msg}"
        );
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
            "{} {} talks {} merged {} checks {} passed {} all {}",
            seen.state,
            seen.status,
            seen.talks,
            seen.merged.is_some(),
            seen.checks.len(),
            passed.count(),
            !seen.more_checks
        );
    }
}
