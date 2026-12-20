//! The steps of a publish, from looking for the programs to the pull request.

use super::shell::{hidden, End, Run, Said, Shell, LONG, SHORT};
use super::tools::{Need, Tools};
use super::{
    branch_of, Failure, Flow, Job, Plan, ProductCheck, Pull, Report, Setup, State, Step, FLOWS,
};
use crate::flows::{folder_inside, read_small};
use crate::layout::{Layout, FILE};
use crate::published::{is_revision, plain, slashed};
use crate::runner::Files;
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The products are built from nothing, which takes a while.
const CHECK: Duration = Duration::from_secs(90 * 60);

const MAIN: &str = "refs/remotes/origin/main";

/// The programs the flows need.
fn needs(flows: &[Flow]) -> Vec<Need> {
    let mut all = vec![Need::Git, Need::Gh, Need::Python, Need::Node];
    for (folder, need) in [("brain", Need::Dotnet), ("lite", Need::Cargo)] {
        if flows.iter().any(|f| f.folder == folder) {
            all.push(need);
        }
    }
    all
}

/// What the check prints.
#[derive(Deserialize)]
struct Checked {
    report_version: u64,
    ok: bool,
    partial: bool,
    flows: Vec<CheckedFlow>,
    problems: Vec<String>,
    product_checks: Vec<ProductCheck>,
}

#[derive(Deserialize)]
struct CheckedFlow {
    path: String,
    state: String,
}

/// Who publishes, and what it is called.
struct Who {
    account: String,
    name: String,
    email: String,
}

struct Words {
    branch: String,
    title: String,
    body: String,
}

fn words(summary: &str, flows: &[Flow]) -> Words {
    let first = &flows[0];
    let (folder, c) = (&first.folder, &first.chosen);
    let mut body = format!("{}\n", c.note.trim());
    if let [_] = flows {
        body.push_str(&format!("\nFile: `{}`\n", c.file));
    } else {
        body.push_str("\n## Files\n\n");
        for f in flows {
            body.push_str(&format!("- `{}`\n", f.chosen.file));
        }
        for f in &flows[1..] {
            let (file, note) = (&f.chosen.file, f.chosen.note.trim());
            body.push_str(&format!("\n### `{file}`\n\n{note}\n"));
        }
    }
    Words {
        branch: branch_of(folder, &c.id, &c.version),
        title: format!("{folder}/{}@{}: {summary}", c.id, c.version),
        body,
    }
}

impl Job {
    /// All of it, on a thread of its own. The job's folder is gone when it is over.
    pub(super) fn run(&self, setup: Setup, summary: &str, flows: &[Flow], marks: Option<PathBuf>) {
        let end = self.publish(&setup, summary, flows, marks);
        let mut now = self.progress.lock().unwrap();
        let step = match &now.state {
            State::Working { step, .. } => *step,
            _ => Step::Push,
        };
        now.state = match end {
            Ok((pull, already)) => State::Opened { pull, already },
            Err(End::Cancelled) => State::Cancelled,
            Err(End::Failed(f)) => State::Failed {
                step,
                message: f.message,
                missing: f.missing,
                report: f.report,
                log: f.log,
            },
        };
        now.over = true;
        self.changed.notify_all();
    }

    fn step(&self, step: Step) {
        self.progress.lock().unwrap().state = State::Working { step, said: None };
    }

    fn said(&self, line: &str) {
        if let State::Working { said, .. } = &mut self.progress.lock().unwrap().state {
            *said = Some(line.chars().take(300).collect());
        }
    }

    /// Shows the plan and waits for the answer.
    fn ask(&self, plan: Plan) -> Result<(), End> {
        let mut now = self.progress.lock().unwrap();
        now.yes = None;
        now.state = State::Confirm { plan };
        while now.yes.is_none() {
            if self.stop.asked() {
                return Err(End::Cancelled);
            }
            now = self.changed.wait(now).unwrap();
        }
        Ok(())
    }

    fn publish(
        &self,
        setup: &Setup,
        summary: &str,
        flows: &[Flow],
        marks: Option<PathBuf>,
    ) -> Result<(Pull, bool), End> {
        let mut shell = Shell {
            files: Files::new().map_err(|e| format!("no temporary folder could be made: {e}"))?,
            marks,
            stop: self.stop.clone(),
            tools: Tools::none(&setup.finder),
            protocol: setup.target.protocol,
        };
        let found = setup.finder.find(&needs(flows), &|tool, args| {
            let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
            let run = Run {
                dir: &shell.files.dir,
                env: &[],
                at_most: SHORT,
                line: &|_| {},
            };
            let said = shell.run(tool, &args, &run).ok()?;
            said.ok().then_some(said.out)
        });
        if self.stop.asked() {
            return Err(End::Cancelled);
        }
        shell.tools = found.map_err(|missing| Failure {
            message: "some programs that publishing needs are missing".into(),
            missing,
            ..Failure::default()
        })?;
        self.step(Step::SignIn);
        let who = sign_in(&shell, setup)?;
        let words = words(summary, flows);
        let mut tries = 0;
        loop {
            self.step(Step::Fetch);
            let work = Work {
                job: self,
                shell: &shell,
                setup,
                flows,
                words: &words,
                who: &who,
                url: setup.target.url(FLOWS),
                dir: shell.files.dir.join(format!("flows-{tries}")),
            };
            let base = work.fetch()?;
            if let Some(pull) = work.already()? {
                return Ok((pull, true));
            }
            work.place()?;
            self.step(Step::Check);
            let checks = work.check()?;
            let commit = work.commit()?;
            self.ask(Plan {
                account: who.account.clone(),
                repository: FLOWS.into(),
                author: format!("{} <{}>", who.name, who.email),
                commit: commit.clone(),
                branch: words.branch.clone(),
                title: words.title.clone(),
                body: words.body.clone(),
                files: flows.iter().map(|f| f.chosen.file.clone()).collect(),
                checks,
                moved: tries > 0,
                folder: shell.files.dir.clone(),
            })?;
            // What was checked is what main has now, or it is checked again.
            if work.main()? == base {
                self.stop.too_late()?;
                work.push(&commit)?;
                self.step(Step::Open);
                return Ok((work.open(&commit)?, false));
            }
            let _ = fs::remove_dir_all(&work.dir);
            tries += 1;
        }
    }
}

/// Who is signed in, and that they may push to the flows repository, which the checkout is a
/// clone of.
fn sign_in(shell: &Shell, setup: &Setup) -> Result<Who, End> {
    let checkout = plain(&setup.flows);
    let config = |name: &str| -> Result<String, End> {
        let said = shell.git(&checkout, &["config", "--get", name], SHORT)?;
        Ok(said.out.trim().to_owned())
    };
    let origin = config("remote.origin.url")?;
    if !setup.target.is(&origin, FLOWS) {
        return Err(format!(
            "the flows checkout is not a clone of {FLOWS}: its origin is {}",
            if origin.is_empty() {
                "not set".into()
            } else {
                hidden(&origin)
            }
        )
        .into());
    }
    let said = shell.gh(&["api", "user", "--jq", ".login"], SHORT)?;
    let account = said.out.trim().to_owned();
    if !said.ok() || account.is_empty() {
        let signed_out = said.code == Some(4) || said.err.iter().any(|l| l.contains("auth login"));
        return Err(if signed_out {
            "nobody is signed in to GitHub: run `gh auth login` in a terminal, and try again".into()
        } else {
            format!("GitHub does not answer: {}", said.why()).into()
        });
    }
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
    let (name, email) = (config("user.name")?, config("user.email")?);
    if name.is_empty() || email.is_empty() {
        return Err(
            "git does not know who you are: set user.name and user.email with `git config`".into(),
        );
    }
    Ok(Who {
        account,
        name,
        email,
    })
}

/// One go at it: a clone with the new files on top of what `main` is now.
struct Work<'a> {
    job: &'a Job,
    shell: &'a Shell,
    setup: &'a Setup,
    flows: &'a [Flow],
    words: &'a Words,
    who: &'a Who,
    url: String,
    dir: PathBuf,
}

impl Work<'_> {
    fn git(&self, what: &str, args: &[&str]) -> Result<String, End> {
        self.shell.asked(&self.dir, what, args)
    }

    /// Git with another computer: signed in by `gh`, and to this very address.
    fn remote(&self, dir: &Path, args: &[&str], url: &str) -> Result<Said, End> {
        let gh = self.shell.tools.get(Need::Gh).program.to_string_lossy();
        let gh = gh.replace('\\', "/").replace('\'', r"'\''");
        let helper = format!("credential.helper=!'{gh}' auth git-credential");
        // The person's settings may turn one address into another. The longest match counts.
        let (fetch, push) = (
            format!("url.{url}.insteadOf={url}"),
            format!("url.{url}.pushInsteadOf={url}"),
        );
        let first = [
            "-c",
            "credential.helper=",
            "-c",
            &helper,
            "-c",
            &fetch,
            "-c",
            &push,
        ];
        let mut look = first.to_vec();
        look.extend(["ls-remote", "--get-url", url]);
        let real = self.shell.asked(dir, "git", &look)?;
        if real != url {
            return Err(format!("git would go to {} instead of {url}", hidden(&real)).into());
        }
        let mut all = first.to_vec();
        all.extend(args);
        self.shell.git(dir, &all, LONG)
    }

    /// The commit `main` is at now, fetched.
    fn main(&self) -> Result<String, End> {
        let to = format!("+refs/heads/main:{MAIN}");
        let said = self.remote(
            &self.dir,
            &["fetch", "-q", "--no-tags", &self.url, &to],
            &self.url,
        )?;
        if !said.ok() {
            return Err(format!("{FLOWS} cannot be fetched: {}", said.why()).into());
        }
        let at = self.git("git cannot read main", &["rev-parse", MAIN])?;
        if is_revision(&at) {
            Ok(at)
        } else {
            Err("git does not say which commit main is at".into())
        }
    }

    /// Makes the clone, and looks at what main has already.
    fn fetch(&self) -> Result<String, End> {
        fs::create_dir(&self.dir).map_err(|e| e.to_string())?;
        let cannot = "no repository could be made for the branch";
        self.git(cannot, &["init", "-q", "--template="])?;
        self.git(cannot, &["remote", "add", "origin", &self.url])?;
        let base = self.main()?;
        self.git(cannot, &["checkout", "-q", "--detach", &base])?;
        let layout = Layout::open(&self.dir)?;
        for f in self.flows {
            let c = &f.chosen;
            let there = layout
                .folder(&f.folder)
                .map(|(_, p)| format!("{}/{}/{}.json", slashed(p), c.id, c.version));
            if there.as_ref() != Some(&c.file) {
                return Err(format!(
                    "{} is not where main keeps {} flows now: update the checkout",
                    c.file, f.folder
                )
                .into());
            }
            if fs::symlink_metadata(self.file(f)).is_ok() {
                return Err(format!(
                    "{}/{}@{} is already on main: it never changes, so make a new version",
                    f.folder, c.id, c.version
                )
                .into());
            }
        }
        Ok(base)
    }

    fn file(&self, flow: &Flow) -> PathBuf {
        flow.chosen
            .file
            .split('/')
            .fold(self.dir.clone(), |p, s| p.join(s))
    }

    /// The commit the branch is at in the repository, when it is there.
    fn branch(&self) -> Result<Option<String>, End> {
        let name = format!("refs/heads/{}", self.words.branch);
        let said = self.remote(&self.dir, &["ls-remote", &self.url, &name], &self.url)?;
        if !said.ok() {
            return Err(format!("{FLOWS} does not answer: {}", said.why()).into());
        }
        Ok(said.out.split_whitespace().next().map(str::to_owned))
    }

    /// The open pull request of the branch.
    fn pull(&self) -> Result<Option<Pull>, End> {
        let owner = FLOWS.split('/').next().unwrap_or_default();
        let at = format!(
            "repos/{FLOWS}/pulls?state=open&head={owner}:{}",
            self.words.branch
        );
        let only = "map({number, html_url})";
        let said = self.shell.gh(&["api", &at, "--jq", only], SHORT)?;
        let pulls: Vec<Pull> = serde_json::from_str(&said.out)
            .ok()
            .filter(|_| said.ok())
            .ok_or_else(|| format!("GitHub does not answer: {}", said.why()))?;
        Ok(pulls.into_iter().next())
    }

    /// The pull request of this version, when somebody opened it before.
    fn already(&self) -> Result<Option<Pull>, End> {
        if self.branch()?.is_none() {
            return Ok(None);
        }
        let pull = self.pull()?;
        if pull.is_none() {
            return Err(format!(
                "{FLOWS} has a branch {} already, with no open pull request. Open one from it, or \
                 delete it there, and try again",
                self.words.branch
            )
            .into());
        }
        Ok(pull)
    }

    /// Writes the new files.
    fn place(&self) -> Result<(), End> {
        let root = fs::canonicalize(&self.dir).map_err(|e| e.to_string())?;
        for f in self.flows {
            let path: PathBuf = f.chosen.file.split('/').collect();
            let dir = folder_inside(&root, path.parent().unwrap_or(&path), true)?;
            let file = dir.join(path.file_name().unwrap_or_default());
            fs::write(&file, &f.chosen.text).map_err(|e| format!("{}: {e}", f.chosen.file))?;
        }
        Ok(())
    }

    /// The clone of a product, for each source that has checks there. Its `main` is fetched, and
    /// nothing else of it changes.
    fn products(&self) -> Result<BTreeMap<&str, PathBuf>, End> {
        let text = read_small(&self.dir.join(FILE), Path::new(FILE))?;
        let layout: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        let mut out = BTreeMap::new();
        for source in self.flows.iter().map(|f| &*f.folder) {
            let tooling = &layout["sources"][source]["tooling"];
            let Some(repository) = tooling["repository"].as_str() else {
                continue;
            };
            if out.contains_key(source) {
                continue;
            }
            let clone = self.setup.products.get(source).map(|p| plain(p));
            let clone = clone.ok_or_else(|| {
                format!(
                    "the checks of {source} flows run in a checkout of {repository}: choose it first"
                )
            })?;
            let args = ["config", "--get", "remote.origin.url"];
            let origin = self.shell.git(&clone, &args, SHORT)?.out;
            if !self.setup.target.is(&origin, repository) {
                return Err(format!("{} is not a clone of {repository}", clone.display()).into());
            }
            let url = self.setup.target.url(repository);
            let to = format!("+refs/heads/main:{MAIN}");
            let args = [
                "fetch",
                "-q",
                "--no-tags",
                "--no-write-fetch-head",
                &url,
                &to,
            ];
            let said = self.remote(&clone, &args, &url)?;
            if !said.ok() {
                return Err(format!("{repository} cannot be fetched: {}", said.why()).into());
            }
            out.insert(source, clone);
        }
        Ok(out)
    }

    /// Runs the flows repository's own check, as it is on main.
    fn check(&self) -> Result<Vec<ProductCheck>, End> {
        let products = self.products()?;
        let dir = |name: &str| -> Result<PathBuf, End> {
            let dir = self.shell.files.dir.join(name);
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            Ok(dir)
        };
        let (temporary, built) = (dir("tmp")?, dir("target")?);
        let mut args = vec!["tools/check.py".to_owned(), "--json".to_owned()];
        for (source, clone) in &products {
            args.extend(["--tooling".into(), format!("{source}={}", clone.display())]);
        }
        let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
        let env = [
            ("TMPDIR", temporary.as_os_str()),
            ("TEMP", temporary.as_os_str()),
            ("TMP", temporary.as_os_str()),
            // The product is built twice, at two commits that differ little.
            ("CARGO_TARGET_DIR", built.as_os_str()),
            ("PYTHONDONTWRITEBYTECODE", OsStr::new("1")),
            ("PYTHONUTF8", OsStr::new("1")),
            ("GIT_TERMINAL_PROMPT", OsStr::new("0")),
        ];
        let said = self.shell.run(
            self.shell.tools.get(Need::Python),
            &args,
            &Run {
                dir: &self.dir,
                env: &env,
                at_most: CHECK,
                line: &|line| self.job.said(line),
            },
        )?;
        let fail = |message: String, report: Option<Report>| -> End {
            Failure {
                message,
                report,
                log: said.err.clone(),
                ..Failure::default()
            }
            .into()
        };
        let Ok(c) = serde_json::from_str::<Checked>(&said.out) else {
            let why = format!(
                "the check gave no report: {}",
                said.err.last().map_or("", |l| l)
            );
            return Err(fail(why, None));
        };
        if c.report_version != 1 {
            let why = format!(
                "the check's report has version {}, and the editor knows 1: update the editor",
                c.report_version
            );
            return Err(fail(why, None));
        }
        let report = Report {
            problems: c.problems,
            checks: c.product_checks,
        };
        let bad = |status: &str| report.checks.iter().find(|p| p.status == status);
        let ours: BTreeSet<&str> = self.flows.iter().map(|f| &*f.chosen.file).collect();
        let new: BTreeSet<&str> = c
            .flows
            .iter()
            .filter(|f| f.state == "new")
            .map(|f| &*f.path)
            .collect();
        let why = if !report.problems.is_empty() {
            let n = report.problems.len();
            format!(
                "the check found {n} problem{}",
                if n == 1 { "" } else { "s" }
            )
        } else if let Some(p) = bad("failed") {
            format!("the checks of {} at {} failed", p.repository, p.product)
        } else if c.partial || bad("not_run").is_some() {
            "the check did not run everything, so it does not count".into()
        } else if !c.ok || !said.ok() {
            "the check failed".into()
        } else if new != ours {
            "the check saw other new versions than the chosen ones".into()
        } else {
            return Ok(report.checks);
        };
        Err(fail(why, Some(report)))
    }

    /// Commits the chosen files, and nothing else.
    fn commit(&self) -> Result<String, End> {
        let cannot = "the files could not be committed";
        let want: BTreeSet<&str> = self.flows.iter().map(|f| &*f.chosen.file).collect();
        let args = [
            "status",
            "--porcelain",
            "-z",
            "--untracked-files=all",
            "--no-renames",
        ];
        let changed = self.git(cannot, &args)?;
        for entry in changed.split('\0').filter(|s| !s.is_empty()) {
            let path = entry.get(3..).unwrap_or(entry);
            if !want.contains(path) || !entry.starts_with("??") {
                return Err(format!("the check changed {path}, which nobody chose").into());
            }
        }
        for f in self.flows {
            if fs::read(self.file(f)).ok().as_deref() != Some(f.chosen.text.as_bytes()) {
                return Err(format!("the check changed {}", f.chosen.file).into());
            }
        }
        let mut add = vec!["add", "--"];
        add.extend(&want);
        self.git(cannot, &add)?;
        let (name, email) = (
            format!("user.name={}", self.who.name),
            format!("user.email={}", self.who.email),
        );
        let note = self.flows[0].chosen.note.trim();
        let mut commit = vec!["-c", &name, "-c", &email, "commit", "-q", "--no-verify"];
        commit.extend(["--cleanup=verbatim", "-m", &self.words.title, "-m", note]);
        self.git(cannot, &commit)?;
        // What is in it, from git: these files, added, each byte for byte.
        let args = [
            "diff-tree",
            "-r",
            "--no-renames",
            "--name-status",
            "-z",
            "--no-commit-id",
            "HEAD",
        ];
        let has = self.git(cannot, &args)?;
        let has: Vec<&str> = has.split('\0').filter(|s| !s.is_empty()).collect();
        let is: BTreeSet<&str> = has
            .chunks(2)
            .filter(|c| c[0] == "A")
            .map(|c| c[1])
            .collect();
        if is != want || has.len() != 2 * want.len() {
            return Err(format!("{cannot}: the commit has other files").into());
        }
        for f in self.flows {
            let file = &f.chosen.file;
            let kept = self.git(cannot, &["rev-parse", &format!("HEAD:{file}")])?;
            let own = self.git(cannot, &["hash-object", "--no-filters", "--", file])?;
            if kept != own {
                return Err(format!("git would change the line ends of {file}").into());
            }
        }
        let commit = self.git(cannot, &["rev-parse", "HEAD"])?;
        if is_revision(&commit) {
            Ok(commit)
        } else {
            Err(cannot.into())
        }
    }

    /// Sends the commit as the branch, which is new. Never by force.
    fn push(&self, commit: &str) -> Result<(), End> {
        let to = format!("{commit}:refs/heads/{}", self.words.branch);
        let args = ["push", "-q", "--no-verify", &self.url, &to];
        let said = self.remote(&self.dir, &args, &self.url)?;
        if said.ok() || self.branch()?.as_deref() == Some(commit) {
            return Ok(());
        }
        Err(format!("the branch could not be pushed: {}", said.why()).into())
    }

    fn open(&self, commit: &str) -> Result<Pull, End> {
        let Words {
            branch,
            title,
            body,
        } = self.words;
        let request =
            serde_json::json!({ "title": title, "body": body, "head": branch, "base": "main" });
        let file = self.shell.files.dir.join("pull-request.json");
        fs::write(&file, request.to_string()).map_err(|e| e.to_string())?;
        let (at, file) = (format!("repos/{FLOWS}/pulls"), file.to_string_lossy());
        let mut args = vec!["api", "--method", "POST", &at, "--input", &file];
        args.extend(["--jq", "{number, html_url}"]);
        let said = self.shell.gh(&args, SHORT);
        let why = match said {
            Ok(said) => match serde_json::from_str(&said.out) {
                Ok(pull) if said.ok() => return Ok(pull),
                _ => said.why(),
            },
            Err(End::Failed(f)) => f.message,
            Err(end) => return Err(end),
        };
        let why = format!("the pull request was not opened: {why}");
        // The answer may be what went missing.
        match self.pull() {
            Ok(Some(pull)) => return Ok(pull),
            Ok(None) => {}
            Err(_) => {
                return Err(format!(
                    "{why}. Nobody can say whether it is there: look for the branch {branch} in {FLOWS}"
                )
                .into())
            }
        }
        // Ours, and at our commit still: the lease is what makes sure of that.
        let (lease, name) = (
            format!("--force-with-lease=refs/heads/{branch}:{commit}"),
            format!(":refs/heads/{branch}"),
        );
        let args = ["push", "-q", "--no-verify", &lease, &self.url, &name];
        match self.remote(&self.dir, &args, &self.url) {
            Ok(said) if said.ok() => Err(why.into()),
            _ => Err(format!("{why}. The branch {branch} is still in {FLOWS}").into()),
        }
    }
}
