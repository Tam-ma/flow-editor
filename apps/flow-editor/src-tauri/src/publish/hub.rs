//! The repositories on GitHub: git to and from them, signed in by `gh`, and what `gh` itself says
//! about the account and the pull requests.

use super::check::sha256;
use super::shell::{End, Said, Shell, KEPT, SHORT};
use super::tools::Need;
use super::{strict, Failure, Fate, Other, PublishAuth, Pull, FLOWS};
use crate::flows::semver;
use crate::github::copy::{app_helper_for, credential_config, gh_helper};
use crate::github::secret::Token;
use crate::published::is_revision;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::PathBuf;
use std::time::Duration;

const NO_ANSWER: &str = "GitHub's answer could not be read";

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

    /// The commit a branch is at on GitHub, when it is there. Git has a line for each, with all of
    /// both names. When one says anything else, nobody knows.
    pub fn branch(&self, name: &str) -> Result<Option<String>, End> {
        let name = format!("refs/heads/{name}");
        let said = self.remote(&["ls-remote", "origin", &name])?;
        if !said.ok() {
            return Err(format!("{} does not answer: {}", self.name, said.why()).into());
        }
        let mut at = None;
        for line in said.out.lines() {
            match line.split_once('\t').filter(|(is, _)| is_revision(is)) {
                Some((is, of)) if of == name && at.is_none() => at = Some(is.to_owned()),
                // It also gives others that only end so.
                Some((_, of)) if of.ends_with(&format!("/{name}")) => {}
                _ => {
                    let why = format!("git does not say clearly where {name} is on GitHub");
                    return Err(why.into());
                }
            }
        }
        Ok(at)
    }

    /// Makes a branch at the commit, and says whether it did: git is content with one that is at
    /// this very commit already, which another publish made. One that is anywhere else makes this
    /// fail, and so does an answer that says neither of this very branch: it may be there then.
    pub fn create(&self, name: &str, commit: &str) -> Result<bool, End> {
        let lease = format!("--force-with-lease=refs/heads/{name}:");
        let to = format!("{commit}:refs/heads/{name}");
        // Only `-v` makes git name a branch that was there already.
        let args = [
            "push",
            "-v",
            "--porcelain",
            "--no-verify",
            &lease,
            "origin",
            &to,
        ];
        let said = self.remote(&args)?;
        if !said.ok() {
            return Err(format!("the branch could not be sent: {}", said.why()).into());
        }
        // Beside where it went and that it is done, there is one line, which says all of this very
        // branch. Any other, also one that is not whole, may say something else of it.
        let is_status = |l: &&str| !l.starts_with("To ") && *l != "Done";
        let lines: Vec<&str> = said.out.lines().filter(is_status).collect();
        match lines[..] {
            [l] if l == format!("*\t{to}\t[new branch]") => Ok(true),
            [l] if l == format!("=\t{to}\t[up to date]") => Ok(false),
            _ => Err("git did not say whether it made the branch".into()),
        }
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
    token_fn: &dyn Fn() -> Result<Token, String>,
    api_base: &str,
    method: &str,
    path: &str,
    body: Option<&Value>,
    at_most: Duration,
) -> Result<Value, End> {
    let token = token_fn().map_err(End::from)?;
    let (status, text) = call(&token, api_base, method, path, body, at_most)?;
    Ok(answered(status, &text)?)
}

/// One request with this very token: the status of GitHub's answer, and its text.
fn call(
    token: &Token,
    api_base: &str,
    method: &str,
    path: &str,
    body: Option<&Value>,
    at_most: Duration,
) -> Result<(u16, String), End> {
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
    Ok((status, text))
}

/// What GitHub answered, or why that is no answer.
fn answered(status: u16, text: &str) -> Result<Value, String> {
    if status == 401 {
        return Err("the GitHub sign-in is no longer accepted: sign in again".into());
    }
    if !(200..300).contains(&status) {
        let msg = serde_json::from_str::<Value>(text)
            .ok()
            .and_then(|v| v["message"].as_str().map(str::to_owned));
        return Err(match msg {
            Some(m) if !m.is_empty() => format!("GitHub answered (HTTP {status}): {m}"),
            _ => format!("GitHub answered (HTTP {status})"),
        });
    }
    serde_json::from_str(text).map_err(|_| NO_ANSWER.into())
}

/// The account in an answer to `user`.
fn account_in(user: &Value) -> Result<Account, End> {
    strict::object(user).ok_or_else(|| "GitHub did not say which account is signed in".into())
}

/// The object that `gh` wrote.
fn said_object<T: serde::de::DeserializeOwned>(said: &Said) -> Option<T> {
    strict::object(&strict::json(&said.out)?)
}

/// Who is signed in now. `gh` keeps its token, or the app reads its own from the keychain.
pub fn account(shell: &Shell) -> Result<Account, End> {
    if let PublishAuth::AppToken {
        token, api_base, ..
    } = &shell.auth
    {
        let user = token_api(token.as_ref(), api_base, "GET", "user", None, SHORT)?;
        return account_in(&user);
    }
    let said = shell.gh(&["api", "user", "--jq", "{login, id}"], SHORT)?;
    if let (true, Some(account)) = (said.ok(), said_object::<Account>(&said)) {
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
        said_object::<Repository>(&said)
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

/// An open pull request of a branch, where it goes, and the commit its branch is at.
pub struct Found {
    pub pull: Pull,
    pub head: String,
    /// The branch it goes into.
    pub base: String,
}

/// The open pull requests of a branch, wherever they go: somebody may have pointed one at another
/// branch. Those into `main` come first.
pub fn pulls(shell: &Shell, branch: &str) -> Result<Vec<Found>, End> {
    let owner = FLOWS.split('/').next().unwrap_or_default();
    let at = format!("repos/{FLOWS}/pulls?state=open&head={owner}:{branch}");
    let answer = if let PublishAuth::AppToken {
        token, api_base, ..
    } = &shell.auth
    {
        token_api(token.as_ref(), api_base, "GET", &at, None, SHORT)?
    } else {
        // The same names as in the answer itself, and no more of it than is read.
        let only = "map({number, base: {ref: .base.ref}, head: {sha: .head.sha}})";
        let said = shell.gh(&["api", &at, "--jq", only], SHORT)?;
        serde_json::from_str(&said.out)
            .ok()
            .filter(|_| said.ok())
            .ok_or_else(|| format!("GitHub does not answer: {}", said.why()))?
    };
    let found = |pull: &Value| {
        Some(Found {
            pull: Pull::new(pull["number"].as_u64()?),
            head: pull["head"]["sha"].as_str()?.to_owned(),
            base: pull["base"]["ref"].as_str()?.to_owned(),
        })
    };
    let mut all: Vec<Found> = answer
        .as_array()
        .and_then(|all| all.iter().map(found).collect())
        .ok_or(NO_ANSWER)?;
    all.sort_by_key(|p| p.base != "main");
    Ok(all)
}

/// Who said yes is who sends it, or it ends. A name can go to another account: the number can't.
pub fn same(now: &Account, yes: &Account) -> Result<(), End> {
    if now == yes {
        return Ok(());
    }
    let (now, name) = (&now.login, &yes.login);
    let who = if now == name {
        format!("another account with the name {name} is signed in to GitHub now than")
    } else {
        format!("{now} is signed in to GitHub now, and {name} was")
    };
    Err(format!("{who} when you said yes. No pull request was asked for").into())
}

/// A pull request that GitHub opened, with the commit and the account it opened it for, each when
/// it says that: it takes the branch by its name.
#[derive(Debug)]
pub struct New {
    pub pull: Pull,
    pub head: Option<String>,
    /// Its name and its number, or nothing.
    pub account: Option<Account>,
}

/// What GitHub said to the request to open one, each part of it on its own; else `why` not. Only an
/// answer that says it went well can name one, and only a refusal of GitHub's own says that there
/// is none. One that says a thing twice says nothing: the two may differ.
fn new(text: &str, status: Option<u16>, why: String) -> Result<New, End> {
    let answer = strict::json(text).unwrap_or_default();
    let is = |range: std::ops::Range<u16>| status.is_some_and(|s| range.contains(&s));
    let number = answer["number"].as_u64().filter(|n| *n > 0);
    if let Some(number) = number.filter(|_| is(200..300)) {
        return Ok(New {
            pull: Pull::new(number),
            head: answer["head"]["sha"].as_str().map(str::to_owned),
            account: strict::object(&answer["user"]),
        });
    }
    // 408: it waited too long for the request, or for itself.
    let refused = is(400..500) && status != Some(408);
    let (says, fate) = if refused {
        ("GitHub did not open the pull request", Fate::NoPull)
    } else {
        (
            "GitHub did not say whether it opened the pull request",
            Fate::Unknown,
        )
    };
    Err(Failure {
        message: format!("{says}: {why}"),
        fate,
        ..Failure::default()
    }
    .into())
}

/// A request to open a pull request, with all done that comes before it.
pub enum Ready<'a> {
    /// The token whose account was asked for, and where to send it.
    Token(Token, &'a str, Value),
    /// What `gh` sends. It gets that on its standard input: what was found, and the person's
    /// reasons, are in no file.
    Gh(String),
}

/// Gets ready to open a pull request as `account`.
pub fn ready<'a>(
    shell: &'a Shell,
    account: &Account,
    title: &str,
    body: &str,
    branch: &str,
) -> Result<Ready<'a>, End> {
    let request =
        serde_json::json!({ "title": title, "body": body, "head": branch, "base": "main" });
    if let PublishAuth::AppToken {
        token, api_base, ..
    } = &shell.auth
    {
        // One token for both, whoever signs in meanwhile.
        let token = token().map_err(End::from)?;
        let (status, user) = call(&token, api_base, "GET", "user", None, SHORT)?;
        same(&account_in(&answered(status, &user)?)?, account)?;
        return Ok(Ready::Token(token, api_base, request));
    }
    Ok(Ready::Gh(request.to_string()))
}

/// Whether a text may speak of an HTTP status: it names HTTP, other than at the start of an address,
/// or has a number that can be one. Part of a longer number or of a version is none.
fn speaks_of_a_status(text: &str) -> bool {
    let text = text.to_ascii_lowercase();
    let names = |(at, http): (usize, &str)| {
        let after = &text[at + http.len()..];
        !after.starts_with("://") && !after.starts_with("s://")
    };
    let is_one = |word: &str| {
        let word = word.trim_matches('.');
        word.len() == 3 && word.parse().is_ok_and(|n: u16| (100..600).contains(&n))
    };
    text.match_indices("http").any(names)
        || text
            .split(|c: char| !c.is_alphanumeric() && c != '.')
            .any(is_one)
}

/// The status of GitHub's answer to the request that `gh` failed with, when that is sure: the one
/// line in which `gh` itself says it, "gh: Validation Failed (HTTP 422)" or "gh: HTTP 422". When
/// anything else speaks of a status too, or not every line was kept, nobody can say whose it is; and
/// when `gh` did not take all of the request, it is not of that.
fn status_of(said: &Said) -> Option<u16> {
    if said.unread.is_some() {
        return None;
    }
    let mut lines = said.err.iter().filter(|l| speaks_of_a_status(l));
    let (line, None) = (lines.next()?, lines.next()) else {
        return None;
    };
    let (what, number) = line.strip_prefix("gh: ")?.split_once("HTTP ")?;
    let number = match what {
        "" => number,
        what => number.strip_suffix(')').filter(|_| what.ends_with(" ("))?,
    };
    if speaks_of_a_status(what) {
        return None;
    }
    if said.err.len() >= KEPT || number.len() != 3 || !number.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    // GitHub's own answer says it once more. One that can't be read may say another one.
    let answer = match said.out.trim() {
        "" => Value::Null,
        out => strict::json(out)?,
    };
    let again = &answer["status"];
    let same = again.is_null() || again.to_string().trim_matches('"') == number;
    number.parse().ok().filter(|_| same)
}

/// Opens the pull request with one request, or says why GitHub did not.
pub fn open(shell: &Shell, ready: &Ready) -> Result<New, End> {
    let at = format!("repos/{FLOWS}/pulls");
    let at_most = shell.network.min(SHORT);
    let answer = match ready {
        Ready::Token(token, api_base, request) => {
            call(token, api_base, "POST", &at, Some(request), at_most).map(|(status, text)| {
                let why = answered(status, &text).err();
                (text, Some(status), why.unwrap_or_else(|| NO_ANSWER.into()))
            })
        }
        Ready::Gh(request) => {
            let args = ["api", "--method", "POST", &at, "--input", "-"];
            let said = shell.gh_with(&args, Some(request.as_bytes()), at_most);
            said.map(|said| {
                if said.ok() {
                    // It ends well only when GitHub's answer says so.
                    return (said.out, Some(200), NO_ANSWER.into());
                }
                let status = status_of(&said);
                let why = said.why();
                (said.out, status.filter(|s| *s >= 300), why)
            })
        }
    };
    match answer {
        Ok((text, status, why)) => new(&text, status, why),
        Err(End::Failed(f)) => new("", None, f.message),
        Err(end) => Err(end),
    }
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

const NOT_SAID: &str = "GitHub does not say what else is open";

/// The open pull requests with any of the files. One whose files GitHub does not all give may have
/// them, and is named too.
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
            return Err(NOT_SAID.into());
        };
        for n in nodes {
            // Each file with its path, or none of them is known to be all.
            let paths: Option<Vec<Option<&str>>> = n["files"]["nodes"]
                .as_array()
                .map(|all| all.iter().map(|f| f["path"].as_str()).collect());
            let paths = paths.unwrap_or(vec![None]);
            let has = paths.iter().flatten().any(|p| files.contains(p));
            let more = paths.contains(&None)
                || n["files"]["pageInfo"]["hasNextPage"] != Value::Bool(false);
            let Some(number) = n["number"].as_u64() else {
                return Err(NOT_SAID.into());
            };
            if has || more {
                out.push(Other {
                    number,
                    title: n["title"].as_str().unwrap_or_default().into(),
                    sure: has,
                });
            }
        }
        let page = &open["pageInfo"];
        if page["hasNextPage"] == Value::Bool(false) {
            return Ok(out);
        }
        // An answer that ends before the last one is not taken for all there are.
        let next = page["endCursor"].as_str().map(str::to_owned);
        if next.is_none() || next == after {
            return Err(NOT_SAID.into());
        }
        after = next;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::publish::tools::Finder;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    fn someone(login: &str, id: u64) -> Account {
        let login = login.into();
        Account { login, id }
    }

    #[test]
    fn reads_what_a_partial_answer_has_and_calls_only_a_refusal_no() {
        let whole = r#"{"number":7,"head":{"sha":"a"},"user":{"login":"b","id":1}}"#;
        let read = |text: &str| new(text, Some(201), "x".into()).unwrap();
        let all =
            read(r#"{"number":7,"head":{"sha":"a"},"user":{"login":"b","id":1},"html_url":3}"#);
        assert_eq!(all.pull.url, "https://github.com/Tam-ma/flows/pull/7");
        assert_eq!(
            (all.head.as_deref(), all.account),
            (Some("a"), Some(someone("b", 1)))
        );
        let bare = read(r#"{"number":7,"head":"a"}"#);
        assert_eq!((bare.pull.number, bare.head, bare.account), (7, None, None));
        // Half of an account is none.
        for user in [
            r#"{"login":"b"}"#,
            r#"{"id":1}"#,
            r#"{"login":"b","id":"1"}"#,
            r#"{"login":7,"id":1}"#,
            // A list of the same values is no account.
            r#"["b",1]"#,
            r#"[["login","b"],["id",1]]"#,
            r#"[{"login":"b","id":1}]"#,
        ] {
            let half = read(&format!(r#"{{"number":7,"user":{user}}}"#));
            assert_eq!(half.account, None, "{user}");
        }
        for (status, fate) in [
            (Some(422), Fate::NoPull),
            (Some(408), Fate::Unknown),
            (Some(502), Fate::Unknown),
            (Some(201), Fate::Unknown),
            (None, Fate::Unknown),
        ] {
            // Said twice, each of them as it should be the second time: it is not known what holds.
            if status == Some(201) {
                for text in [
                    r#"{"number":8,"number":7,"head":{"sha":"a"},"user":{"login":"b"}}"#,
                    r#"{"number":7,"head":{"sha":"c","sha":"a"},"user":{"login":"b"}}"#,
                    r#"{"number":7,"head":{"sha":"a"},"user":{"login":"c","login":"b","id":1}}"#,
                ] {
                    let Err(End::Failed(f)) = new(text, status, "x".into()) else {
                        panic!("{text}");
                    };
                    assert_eq!(f.fate, Fate::Unknown, "{text}");
                }
            }
            // A number counts only in an answer that says it went well.
            let whole = if status == Some(201) { "" } else { whole };
            for text in ["", "{}", r#"{"number":0}"#, r#"{"number":"7"}"#, whole] {
                let Err(End::Failed(f)) = new(text, status, "x".into()) else {
                    panic!("{text}");
                };
                assert_eq!(f.fate, fate, "{status:?} {text}");
            }
        }
    }

    #[test]
    fn only_the_one_status_of_the_request_itself_is_taken_for_githubs_answer() {
        let of = |out: &str, err: &[&str]| {
            status_of(&Said {
                code: Some(1),
                out: out.into(),
                err: err.iter().map(|l| l.to_string()).collect(),
                ..Said::default()
            })
        };
        let refused = "gh: Validation Failed (HTTP 422)";
        assert_eq!(of("", &[refused]), Some(422));
        assert_eq!(of("", &["gh: HTTP 422"]), Some(422));
        let more = "A pull request already exists for x.";
        assert_eq!(of("", &["", refused, more]), Some(422));
        assert_eq!(of(r#"{"status":"422"}"#, &[refused]), Some(422));
        // An address, a version and a longer number are no status.
        let more = "See https://example.invalid/pulls about flow/lite-x-1.100.0 and #5021.";
        assert_eq!(of("", &[refused, more]), Some(422));
        for (out, err) in [
            // Something else that `gh` or a program beside it says, with or without the answer.
            ("", &["warning: no telemetry (HTTP 404)"][..]),
            ("", &["warning: no telemetry (HTTP 404)", refused]),
            ("", &[refused, "* Request to example.invalid (HTTP 422)"]),
            ("", &["< HTTP/1.1 502 Bad Gateway", refused]),
            // Two answers.
            ("", &["gh: Bad Gateway (HTTP 502)", refused]),
            ("", &["gh: Not Found (HTTP 404) (HTTP 502)"]),
            ("", &["gh: HTTP/1.1 502 Bad Gateway (HTTP 422)"]),
            ("", &["gh: http/2 502 (HTTP 422)"]),
            ("", &["gh: 502 Bad Gateway (HTTP 422)"]),
            ("", &["gh: the proxy said: status=502. (HTTP 422)"]),
            ("", &["502 Bad Gateway", refused]),
            ("", &[refused, "< http/2 502"]),
            (r#"{"status":"502"}"#, &[refused]),
            // None.
            ("", &[]),
            ("", &["gh: connection reset"]),
            ("", &["gh: Validation Failed (HTTP 4222)"]),
            ("", &["gh: Validation Failed (HTTP +422)"]),
            ("", &["gh: Validation Failed (HTTP 422) or so"]),
        ] {
            assert_eq!(of(out, err), None, "{out} {err:?}");
        }
        // An answer that can't be read, or that says it twice, may say another one.
        for out in [
            r#"{"status":"502","status":"422"}"#,
            r#"{"status":"422","message":"Valid"#,
            "<html>",
        ] {
            assert_eq!(of(out, &[refused]), None, "{out}");
        }
        assert_eq!(of("\n", &[refused]), Some(422));
        // It is about a part of the request only.
        let part = Said {
            code: Some(1),
            err: vec![refused.into()],
            unread: Some("broken pipe".into()),
            ..Said::default()
        };
        assert_eq!(status_of(&part), None);
        // Lines that were not kept may say another one.
        let many = [&["x"; KEPT - 1][..], &[refused]].concat();
        assert_eq!(of("", &many), None);
    }

    #[test]
    fn an_account_is_an_object_with_a_name_and_a_number() {
        let read = |user: Value| account_in(&user).ok();
        let user = serde_json::json!({ "login": "b", "id": 1, "name": null });
        assert_eq!(read(user), Some(someone("b", 1)));
        for bad in [
            serde_json::json!(["b", 1]),
            serde_json::json!([["b", 1]]),
            serde_json::json!({ "login": ["b"], "id": 1 }),
            serde_json::json!({ "login": "b", "id": [1] }),
            serde_json::json!({ "login": "b", "id": -1 }),
            serde_json::json!({ "login": null, "id": 1 }),
            Value::Null,
        ] {
            assert_eq!(read(bad.clone()), None, "{bad}");
        }
    }

    /// `gh` itself gives an object here. What it gives is held to that all the same.
    #[cfg(unix)]
    #[test]
    fn a_list_from_gh_is_no_account_and_no_repository() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("flow-editor-hub-list-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let gh = dir.join("gh");
        let ask = |user: &str, repo: &str| {
            let says = format!(
                "#!/bin/sh\ncase \"$2\" in user) echo '{user}' ;; *) echo '{repo}' ;; esac\n"
            );
            fs::write(&gh, says).unwrap();
            fs::set_permissions(&gh, fs::Permissions::from_mode(0o755)).unwrap();
            let tool = crate::publish::tools::Tool {
                program: gh.clone(),
                first: vec![],
            };
            let mut finder = Finder::default();
            finder.given.insert(Need::Gh, tool);
            let stop = Default::default();
            let shell = Shell::open(&finder, &[Need::Gh], "none", SHORT, None, stop).unwrap();
            sign_in(&shell).is_ok()
        };
        let (user, repo) = (
            r#"{"login":"b","id":1}"#,
            r#"{"name":"Tam-ma/flows","push":true}"#,
        );
        assert!(ask(user, repo));
        assert!(!ask(r#"["b",1]"#, repo));
        assert!(!ask(user, r#"["Tam-ma/flows",true]"#));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn app_token_auth_queries_github_api_without_gh() {
        use std::io::Write;
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            for _ in 0..8 {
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
                    r#"{"number":12,"head":null,"user":{"login":"device-user","id":42}}"#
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
        let auth = |token| PublishAuth::AppToken {
            login: "device-user".into(),
            token,
            api_base: format!("http://{addr}"),
        };
        let ours = || Ok(Token::new("sample-device-token".into()).unwrap());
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
        .with_auth(auth(Arc::new(ours)));
        let acc = sign_in(&shell).unwrap();
        assert_eq!(acc.login, "device-user");
        assert!(pulls(&shell, "flow/lite-sample-1.0.0").unwrap().is_empty());
        // Another account signs in after the token was taken: it opens nothing.
        let taken = Arc::new(AtomicBool::new(false));
        let then = taken.clone();
        let shell = shell.with_auth(auth(Arc::new(move || {
            assert!(!then.swap(true, Ordering::SeqCst), "one token for both");
            Ok(Token::new("sample-device-token".into()).unwrap())
        })));
        let open = |account: Account| {
            let ready = ready(&shell, &account, "Title", "Body", "flow/lite-sample-1.0.0")?;
            super::open(&shell, &ready)
        };
        let opened = open(someone("device-user", 42)).unwrap();
        assert_eq!(opened.pull, Pull::new(12));
        assert_eq!(
            (opened.head, opened.account),
            (None, Some(someone("device-user", 42)))
        );
        taken.store(false, Ordering::SeqCst);
        // It is not asked for one when the token is not the account's.
        assert!(open(someone("somebody", 42)).is_err());
        taken.store(false, Ordering::SeqCst);
        // Nor when it is another account's that has the name now.
        let Err(End::Failed(f)) = open(someone("device-user", 41)) else {
            panic!()
        };
        assert!(f.message.contains("another account with the name"));
        let shell = shell.with_auth(auth(Arc::new(ours)));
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
}
