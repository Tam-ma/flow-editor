//! The repositories on GitHub: git to and from them, signed in by `gh`, and what `gh` itself says
//! about the account and the pull requests.

use super::block::Block;
use super::check::sha256;
use super::shell::{End, Said, Shell, SHORT};
use super::tools::Need;
use super::{Other, Plan, Pull, FLOWS};
use crate::flows::semver;
use crate::published::is_revision;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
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

/// Who is signed in now. `gh` keeps the token, and says only the name.
pub fn account(shell: &Shell) -> Result<Account, End> {
    let said = shell.gh(&["api", "user", "--jq", "{login, id}"], SHORT)?;
    if let (true, Ok(account)) = (said.ok(), serde_json::from_str::<Account>(&said.out)) {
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
    let only = "{name: .full_name, push: (.permissions.push // false)}";
    let said = shell.gh(&["api", &at, "--jq", only], SHORT)?;
    let repository = serde_json::from_str::<Repository>(&said.out)
        .ok()
        .filter(|_| said.ok())
        .ok_or_else(|| format!("{login} cannot see {FLOWS}: {}", said.why()))?;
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
    let query = format!(
        "query=query {{ repository(owner: \"{owner}\", name: \"{name}\") {{ \
         main: ref(qualifiedName: \"refs/heads/main\") {{ target {{ oid }} }} \
         pullRequest(number: {number}) {{ {REQUEST} }} }} }}"
    );
    let said = shell.gh(&["api", "graphql", "-f", &query], SHORT)?;
    let answer: Value = serde_json::from_str(&said.out).unwrap_or_default();
    let repository = &answer["data"]["repository"];
    let pull = &repository["pullRequest"];
    let text = |v: &Value| v.as_str().map(str::to_owned);
    let (Some(state), Some(base), Some(head), Some(main), true) = (
        text(&pull["state"]),
        text(&pull["baseRefName"]),
        text(&pull["headRefOid"]),
        text(&repository["main"]["target"]["oid"]),
        said.ok(),
    ) else {
        return Err(format!("GitHub does not answer: {}", said.why()).into());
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
    let said = shell.gh(&["api", &at], SHORT)?;
    let rules: Option<Vec<Value>> = serde_json::from_str(&said.out).ok();
    let Some(rules) = rules.filter(|_| said.ok()) else {
        return Ok(Err(said.why()));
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
        let said = shell.gh(&["api", &format!("repos/{FLOWS}/rulesets/{id}")], SHORT)?;
        let rules: Value = serde_json::from_str(&said.out).unwrap_or_default();
        let never = rules["current_user_can_bypass"] == "never";
        if said.ok() && rules["enforcement"] == "active" && never {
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
    let sha = format!("sha={commit}");
    let owner = FLOWS.split('/').next().unwrap_or_default();
    let title = format!("commit_title=Merge pull request #{number} from {owner}/{branch}");
    let message = format!("commit_message=Publishes {}", files.join(", "));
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
