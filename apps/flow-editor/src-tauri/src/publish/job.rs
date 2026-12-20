//! The steps of a publish, from looking for the programs to the pull request.

use super::hub::{self, Copy};
use super::left::Notes;
use super::shell::{hidden, End, Run, Shell, SHORT};
use super::tools::{Need, Tools};
use super::{
    branch_of, Failure, Finish, Flow, Job, Plan, ProductCheck, Pull, Report, Setup, State, Step,
    FLOWS,
};
use crate::flows::{folder_inside, read_small};
use crate::layout::{Layout, FILE};
use crate::published::{is_revision, plain, slashed};
use crate::runner::Files;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The products are built from nothing, which takes a while.
const CHECK: Duration = Duration::from_secs(90 * 60);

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
    /// Of the bytes that were checked.
    sha256: String,
}

fn sha256(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// Whose commit it is.
struct Author {
    name: String,
    email: String,
}

impl Author {
    fn shown(&self) -> String {
        format!("{} <{}>", self.name, self.email)
    }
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

/// How a publish ends well.
pub(super) enum Done {
    Opened {
        pull: Pull,
        /// It was there before.
        already: bool,
    },
    /// The branch that was left is gone.
    Removed,
}

impl Job {
    /// All of it, on a thread of its own. The job's folder is gone when it is over.
    pub(super) fn run(&self, work: impl FnOnce(&Job) -> Result<Done, End>) {
        let end = work(self);
        let mut now = self.progress.lock().unwrap();
        let step = match &now.state {
            State::Working { step, .. } => *step,
            _ => Step::Push,
        };
        now.state = match end {
            Ok(Done::Opened { pull, already }) => State::Opened { pull, already },
            Ok(Done::Removed) | Err(End::Cancelled) => State::Cancelled,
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
    fn ask(&self, plan: &Plan) -> Result<(), End> {
        let mut now = self.progress.lock().unwrap();
        now.yes = false;
        now.asks += 1;
        let plan = Plan {
            ask: now.asks,
            ..plan.clone()
        };
        now.state = State::Confirm { plan };
        while !now.yes {
            if self.stop.asked() {
                return Err(End::Cancelled);
            }
            now = self.changed.wait(now).unwrap();
        }
        Ok(())
    }

    /// The publish's own folder, and the programs it needs.
    fn shell(&self, setup: &Setup, needs: &[Need], marks: Option<PathBuf>) -> Result<Shell, End> {
        let mut shell = Shell {
            files: Files::new().map_err(|e| format!("no temporary folder could be made: {e}"))?,
            network: setup.network,
            marks,
            stop: self.stop.clone(),
            tools: Tools::none(&setup.finder),
            protocol: setup.target.protocol,
        };
        let found = setup.finder.find(needs, &|tool, args| {
            let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
            let run = Run {
                dir: &shell.files.dir,
                env: vec![],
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
        Ok(shell)
    }

    pub(super) fn publish(
        &self,
        setup: &Setup,
        summary: &str,
        flows: &[Flow],
        marks: Option<PathBuf>,
        notes: &Notes,
    ) -> Result<Done, End> {
        let shell = self.shell(setup, &needs(flows), marks)?;
        self.step(Step::SignIn);
        let author = whose(&shell, setup)?;
        let mut account = hub::sign_in(&shell)?;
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
                author: &author,
                copy: Copy::new(
                    &shell,
                    shell.files.dir.join(format!("flows-{tries}")),
                    FLOWS,
                    setup.target.url(FLOWS),
                    &[],
                )?,
                tries,
            };
            let base = work.fetch()?;
            if let Some(pull) = work.already(&base)? {
                return Ok(Done::Opened {
                    pull,
                    already: true,
                });
            }
            work.place()?;
            self.step(Step::Check);
            let checks = work.check()?;
            let commit = work.commit(&base)?;
            let files: BTreeSet<&str> = flows.iter().map(|f| &*f.chosen.file).collect();
            let mut plan = Plan {
                ask: 0,
                account: account.clone(),
                was: None,
                repository: FLOWS.into(),
                author: author.shown(),
                commit,
                branch: words.branch.clone(),
                title: words.title.clone(),
                body: words.body.clone(),
                files: flows.iter().map(|f| f.chosen.file.clone()).collect(),
                checks,
                others: hub::others(&shell, &files, None)?,
                moved: tries > 0,
                pushed: false,
                folder: shell.files.dir.clone(),
            };
            // What was checked is what main has now, or it is checked again; and who said yes is
            // who sends it, or they are asked again.
            let same = loop {
                self.ask(&plan)?;
                if work.copy.main(false)? != base {
                    break false;
                }
                if hub::account(&shell)? == account {
                    break true;
                }
                let before = std::mem::replace(&mut account, hub::sign_in(&shell)?);
                plan.account = account.clone();
                plan.was = Some(before);
                plan.others = hub::others(&shell, &files, None)?;
            };
            if same {
                let send = Send {
                    job: self,
                    copy: &work.copy,
                    notes,
                    plan,
                };
                return send.all();
            }
            let _ = fs::remove_dir_all(&work.copy.dir);
            tries += 1;
        }
    }

    /// Goes on with what an earlier publish left.
    pub(super) fn finish(
        &self,
        setup: &Setup,
        mut plan: Plan,
        how: Finish,
        marks: Option<PathBuf>,
        notes: &Notes,
    ) -> Result<Done, End> {
        let shell = self.shell(setup, &[Need::Git, Need::Gh], marks)?;
        self.step(Step::SignIn);
        plan.account = hub::sign_in(&shell)?;
        (plan.was, plan.moved, plan.pushed) = (None, false, true);
        plan.folder = shell.files.dir.clone();
        self.step(Step::Fetch);
        let dir = shell.files.dir.join("flows");
        let copy = Copy::new(&shell, dir, FLOWS, setup.target.url(FLOWS), &[])?;
        let (branch, commit) = (plan.branch.clone(), plan.commit.clone());
        match copy.branch(&branch)? {
            None => {
                notes.drop(&commit);
                return match how {
                    Finish::Remove => Ok(Done::Removed),
                    Finish::Open => Err(format!(
                        "the branch {branch} is not in {FLOWS} any more: publish again"
                    )
                    .into()),
                };
            }
            Some(tip) if tip != commit => {
                notes.drop(&commit);
                return Err(format!(
                    "somebody changed the branch {branch} in {FLOWS}, so it is left as it is"
                )
                .into());
            }
            Some(_) => {}
        }
        if let Some(there) = hub::pull(&shell, &branch)? {
            notes.drop(&commit);
            return Ok(Done::Opened {
                pull: there.pull,
                already: true,
            });
        }
        let files: BTreeSet<&str> = plan.files.iter().map(|f| &**f).collect();
        plan.others = hub::others(&shell, &files, None)?;
        let send = Send {
            job: self,
            copy: &copy,
            notes,
            plan,
        };
        match how {
            Finish::Remove => {
                self.stop.too_late()?;
                self.step(Step::Push);
                send.take_back().map(|()| Done::Removed)
            }
            Finish::Open => {
                // A no leaves it as it was: noted, and to be finished another time.
                self.ask(&send.plan)?;
                self.stop.too_late()?;
                send.open()
            }
        }
    }
}

/// Whose commits they are, as git has it in the flows checkout, which must be a clone of the flows
/// repository.
fn whose(shell: &Shell, setup: &Setup) -> Result<Author, End> {
    let checkout = plain(&setup.flows);
    let said = shell.theirs(&checkout, &["config", "--get", "remote.origin.url"])?;
    let origin = said.out.trim();
    if !setup.target.is(origin, FLOWS) {
        let is = if origin.is_empty() { "not set" } else { origin };
        return Err(
            format!("the flows checkout is not a clone of {FLOWS}: its origin is {is}").into(),
        );
    }
    let said = shell.theirs(&checkout, &["var", "GIT_AUTHOR_IDENT"])?;
    // `Name <email> time zone`
    let who = said.out.rsplit_once('>').map_or("", |(who, _)| who);
    match who.split_once(" <") {
        Some((name, email)) if said.ok() && !name.is_empty() && !email.is_empty() => Ok(Author {
            name: name.into(),
            email: email.into(),
        }),
        _ => Err(
            "git does not know who you are: set user.name and user.email with `git config`".into(),
        ),
    }
}

/// One go at it: a clone with the new files on top of what `main` is now.
struct Work<'a> {
    job: &'a Job,
    shell: &'a Shell,
    setup: &'a Setup,
    flows: &'a [Flow],
    words: &'a Words,
    author: &'a Author,
    copy: Copy<'a>,
    tries: u32,
}

impl Work<'_> {
    fn git(&self, what: &str, args: &[&str]) -> Result<String, End> {
        self.copy.git(what, args)
    }

    /// Fetches main, and looks at what it has already.
    fn fetch(&self) -> Result<String, End> {
        let base = self.copy.main(false)?;
        let cannot = "main could not be checked out";
        self.git(cannot, &["checkout", "-q", "--detach", &base])?;
        let layout = Layout::open(&self.copy.dir)?;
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
            .fold(self.copy.dir.clone(), |p, s| p.join(s))
    }

    /// The pull request of this very publish, when there is one: with these files, and no others.
    fn already(&self, base: &str) -> Result<Option<Pull>, End> {
        let branch = &self.words.branch;
        let Some(tip) = self.copy.branch(branch)? else {
            return Ok(None);
        };
        let Some(there) = hub::pull(self.shell, branch)? else {
            return Err(format!(
                "{FLOWS} has a branch {branch} already, with no open pull request. Open one from \
                 it, or delete it there, and try again"
            )
            .into());
        };
        if there.head == tip && self.has_just_these(base, &tip)? {
            return Ok(Some(there.pull));
        }
        Err(format!(
            "pull request #{} of {FLOWS} has the name of this version, {branch}, and not the same \
             files and text. Look at it first",
            there.pull.number
        )
        .into())
    }

    /// Whether a commit on GitHub adds the chosen files as they are here, and changes nothing else.
    fn has_just_these(&self, base: &str, tip: &str) -> Result<bool, End> {
        const THERE: &str = "refs/publish/there";
        let from = format!("+refs/heads/{}:{THERE}", self.words.branch);
        self.copy.fetch(&[&from], false)?;
        Ok(self.copy.at(THERE)? == tip && self.added(&format!("{base}...{tip}"), tip)?)
    }

    /// Whether `changes` are the chosen files, each added, and `commit` has their very text.
    fn added(&self, changes: &str, commit: &str) -> Result<bool, End> {
        let args = ["diff", "--no-renames", "--name-status", "-z", changes, "--"];
        let has = self.git("git", &args)?;
        let has: Vec<&str> = has.split('\0').filter(|s| !s.is_empty()).collect();
        let is: BTreeSet<(&str, &str)> = has
            .chunks(2)
            .map(|c| (c[0], c.get(1).copied().unwrap_or_default()))
            .collect();
        let want = self.flows.iter().map(|f| ("A", &*f.chosen.file)).collect();
        if is != want {
            return Ok(false);
        }
        for f in self.flows {
            let object = format!("{commit}:{}", f.chosen.file);
            let kept = self.bytes(&["cat-file", "blob", &object], &[], b"")?;
            if kept != f.chosen.text.as_bytes() {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn bytes(&self, args: &[&str], more: &[(&str, &str)], input: &[u8]) -> Result<Vec<u8>, End> {
        self.shell.bytes(&self.copy.dir, args, more, input)
    }

    /// Writes the new files.
    fn place(&self) -> Result<(), End> {
        let root = fs::canonicalize(&self.copy.dir).map_err(|e| e.to_string())?;
        for f in self.flows {
            let path: PathBuf = f.chosen.file.split('/').collect();
            let dir = folder_inside(&root, path.parent().unwrap_or(&path), true)?;
            let file = dir.join(path.file_name().unwrap_or_default());
            fs::write(&file, &f.chosen.text).map_err(|e| format!("{}: {e}", f.chosen.file))?;
        }
        Ok(())
    }

    /// A clone of each product whose checks run, made from GitHub here: at its released commit and
    /// at its `main`, with nothing in it that the person's own checkout has.
    fn products(&self) -> Result<BTreeMap<&str, Product<'_>>, End> {
        let text = read_small(&self.copy.dir.join(FILE), Path::new(FILE))?;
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
            let released = tooling["released"].as_str().unwrap_or_default();
            if !is_revision(released) {
                return Err(format!("main does not say which {repository} is released").into());
            }
            self.job.said(&format!("Fetching {repository}"));
            let dir = format!("product-{source}-{}", self.tries);
            let copy = Copy::new(
                self.shell,
                self.shell.files.dir.join(dir),
                repository,
                self.setup.target.url(repository),
                &["--bare"],
            )?;
            let main = copy.main(true)?;
            copy.fetch(&[&format!("+{released}:refs/heads/released")], true)?;
            copy.git("git", &["update-ref", "refs/heads/main", &main])?;
            let released = released.to_owned();
            out.insert(
                source,
                Product {
                    copy,
                    released,
                    main,
                },
            );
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
        for (source, p) in &products {
            args.extend([
                "--tooling".into(),
                format!("{source}={}", p.copy.dir.display()),
            ]);
        }
        let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
        // The git it starts has the settings of this publish too, and clones from here.
        let mut env = self.shell.settings("file:https", &[]);
        env.extend(
            [
                ("TMPDIR", temporary.as_os_str()),
                ("TEMP", temporary.as_os_str()),
                ("TMP", temporary.as_os_str()),
                // The product is built twice, at two commits that differ little.
                ("CARGO_TARGET_DIR", built.as_os_str()),
                ("PYTHONDONTWRITEBYTECODE", OsStr::new("1")),
                ("PYTHONUTF8", OsStr::new("1")),
            ]
            .map(|(k, v)| (OsString::from(k), v.to_owned())),
        );
        let said = self.shell.run(
            self.shell.tools.get(Need::Python),
            &args,
            &Run {
                dir: &self.copy.dir,
                env,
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
            problems: c.problems.iter().map(|p| hidden(p)).collect(),
            checks: c.product_checks,
        };
        let bad = |status: &str| report.checks.iter().find(|p| p.status == status);
        let ours: BTreeMap<&str, String> = self
            .flows
            .iter()
            .map(|f| (&*f.chosen.file, sha256(&f.chosen.text)))
            .collect();
        let new: BTreeMap<&str, String> = c
            .flows
            .iter()
            .filter(|f| f.state == "new")
            .map(|f| (&*f.path, f.sha256.to_lowercase()))
            .collect();
        // The commits fetched here, and no others.
        let elsewhere = report.checks.iter().find(|p| {
            let at = products.get(&*p.source).map(|own| match &*p.product {
                "released" => &own.released,
                _ => &own.main,
            });
            at != Some(&p.commit)
        });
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
        } else if let Some(p) = elsewhere {
            format!(
                "the check used another commit of {} than the one fetched",
                p.repository
            )
        } else if !new.keys().eq(ours.keys()) {
            "the check saw other new versions than the chosen ones".into()
        } else if new != ours {
            "the check saw other contents than the chosen ones".into()
        } else {
            return Ok(report.checks);
        };
        Err(fail(why, Some(report)))
    }

    /// Makes the commit from the chosen texts themselves: what the check did to the files does not
    /// matter, and any other change of it ends the publish.
    fn commit(&self, base: &str) -> Result<String, End> {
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
        let index = self.shell.files.dir.join(format!("index-{}", self.tries));
        let index = index.to_string_lossy();
        let Author { name, email } = self.author;
        let env = [
            ("GIT_INDEX_FILE", &*index),
            ("GIT_AUTHOR_NAME", name),
            ("GIT_AUTHOR_EMAIL", email),
            ("GIT_COMMITTER_NAME", name),
            ("GIT_COMMITTER_EMAIL", email),
        ];
        let object = |args: &[&str], input: &[u8]| -> Result<String, End> {
            let said = self.bytes(args, &env, input)?;
            Ok(String::from_utf8_lossy(&said).trim().to_owned())
        };
        object(&["read-tree", base], b"")?;
        for f in self.flows {
            let blob = object(&["hash-object", "-w", "--stdin"], f.chosen.text.as_bytes())?;
            let entry = format!("100644,{blob},{}", f.chosen.file);
            object(&["update-index", "--add", "--cacheinfo", &entry], b"")?;
        }
        let tree = object(&["write-tree"], b"")?;
        let message = format!(
            "{}\n\n{}\n",
            self.words.title,
            self.flows[0].chosen.note.trim()
        );
        let args = ["commit-tree", &tree, "-p", base];
        let commit = object(&args, message.as_bytes())?;
        if !is_revision(&commit) {
            return Err(cannot.into());
        }
        // What is in it, from git itself.
        if !self.added(&format!("{base}..{commit}"), &commit)? {
            return Err(format!("{cannot}: the commit has other files or other text").into());
        }
        let by = ["log", "-1", "--format=%an <%ae>%n%cn <%ce>", &commit];
        let shown = self.author.shown();
        if self.git(cannot, &by)? != format!("{shown}\n{shown}") {
            return Err(format!("{cannot}: git has another author than {shown}").into());
        }
        Ok(commit)
    }
}

/// A product as it was fetched for the checks.
struct Product<'a> {
    copy: Copy<'a>,
    released: String,
    main: String,
}

/// Sends what was said yes to. Whatever happens on the way, GitHub is asked what is there, and
/// what stays there without a pull request stays noted.
struct Send<'a> {
    job: &'a Job,
    copy: &'a Copy<'a>,
    notes: &'a Notes,
    plan: Plan,
}

impl Send<'_> {
    fn all(mut self) -> Result<Done, End> {
        self.job.stop.too_late()?;
        self.plan.pushed = true;
        self.notes
            .keep(&self.plan)
            .map_err(|e| format!("nothing was sent, because it could not be noted here: {e}"))?;
        self.job.step(Step::Push);
        self.push()?;
        self.open()
    }

    fn push(&self) -> Result<(), End> {
        let Plan { branch, commit, .. } = &self.plan;
        let (why, ended) = match self.copy.create(branch, commit) {
            Ok(said) if said.ok() => return Ok(()),
            Ok(said) => (said.why(), true),
            Err(End::Failed(f)) => (f.message, false),
            Err(end) => return Err(end),
        };
        let why = format!("the branch could not be pushed: {why}");
        match self.copy.branch(branch) {
            // Nobody else has this commit: it did arrive.
            Ok(Some(tip)) if tip == *commit => Ok(()),
            Ok(Some(_)) => {
                self.notes.drop(commit);
                Err(format!(
                    "somebody made the branch {branch} in {FLOWS} meanwhile. It was left as it is"
                )
                .into())
            }
            Ok(None) if ended => {
                self.notes.drop(commit);
                Err(why.into())
            }
            Ok(None) => Err(format!("{why}. It is not there now, and may still arrive").into()),
            Err(End::Failed(_)) => {
                Err(format!("{why}. Nobody can say now whether {branch} is in {FLOWS}").into())
            }
            Err(end) => Err(end),
        }
    }

    /// Opens the pull request of the branch, as the account that was said yes to.
    fn open(mut self) -> Result<Done, End> {
        self.job.step(Step::Open);
        let shell = self.copy.shell;
        loop {
            let now = match hub::account(shell) {
                Ok(now) if now == self.plan.account => break,
                Ok(_) => hub::sign_in(shell),
                Err(e) => Err(e),
            };
            let now = match now {
                Ok(now) => now,
                Err(End::Failed(f)) => return self.undo(&f.message),
                Err(end) => return Err(end),
            };
            let before = std::mem::replace(&mut self.plan.account, now);
            self.plan.was = Some(before);
            self.job.stop.early();
            let said = self.job.ask(&self.plan);
            if said.is_err() {
                self.job.stop.clean_up();
                self.job.step(Step::Open);
                return self.take_back().map(|()| Done::Removed);
            }
            self.job.stop.too_late()?;
            self.job.step(Step::Open);
        }
        let Plan {
            title,
            body,
            branch,
            commit,
            ..
        } = &self.plan;
        match hub::open(shell, title, body, branch) {
            Ok(pull) => {
                self.notes.drop(commit);
                Ok(Done::Opened {
                    pull,
                    already: false,
                })
            }
            Err(End::Failed(f)) => self.undo(&f.message),
            Err(end) => Err(end),
        }
    }

    /// No pull request, as far as is known here. GitHub knows better: the answer may be what went
    /// missing. With none there, the branch is taken back.
    fn undo(&self, why: &str) -> Result<Done, End> {
        let why = format!("the pull request was not opened: {why}");
        let Plan { branch, commit, .. } = &self.plan;
        match hub::pull(self.copy.shell, branch) {
            Ok(Some(there)) => {
                self.notes.drop(commit);
                Ok(Done::Opened {
                    pull: there.pull,
                    already: false,
                })
            }
            Ok(None) => match self.take_back() {
                Ok(()) => Err(why.into()),
                Err(End::Failed(f)) => Err(format!("{why}. {}", f.message).into()),
                Err(end) => Err(end),
            },
            Err(End::Failed(_)) => Err(format!(
                "{why}. The branch {branch} is in {FLOWS}, and nobody can say now whether it has one"
            )
            .into()),
            Err(end) => Err(end),
        }
    }

    /// Removes the branch: ours, and at our commit still, which the lease makes sure of.
    fn take_back(&self) -> Result<(), End> {
        let Plan { branch, commit, .. } = &self.plan;
        let said = self.copy.delete(branch, commit);
        let gone = match &said {
            Err(End::Cancelled) => return Err(End::Cancelled),
            Ok(said) if said.ok() => true,
            _ => matches!(self.copy.branch(branch), Ok(tip) if tip.as_deref() != Some(commit)),
        };
        if gone {
            self.notes.drop(commit);
            return Ok(());
        }
        Err(format!("The branch {branch} could not be removed, and is still in {FLOWS}").into())
    }
}
