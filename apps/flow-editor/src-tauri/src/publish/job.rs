//! The steps of a publish, from looking for the programs to the pull request.

use super::block::{harmless, shown, Block};
use super::check::{sha256, Bench};
use super::hub::{self, Account, Copy};
use super::left::Notes;
use super::merge::Merge;
use super::review::{self, Answers, FileHash, Review};
use super::shell::{End, Shell};
use super::tools::Need;
use super::{
    branch_of, hold, Finish, Flow, Job, Plan, Pull, Reply, Request, Setup, State, Step, FLOWS,
};
use crate::flows;
use crate::layout::Layout;
use crate::published::plain;
use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;

/// The programs the flows need.
fn needs(flows: &[Flow], uses_gh: bool) -> Vec<Need> {
    let mut all = vec![Need::Git, Need::Python, Need::Node];
    if uses_gh {
        all.push(Need::Gh);
    }
    for (folder, need) in [("brain", Need::Dotnet), ("lite", Need::Cargo)] {
        if flows.iter().any(|f| f.folder == folder) {
            all.push(need);
        }
    }
    all
}

/// Whose commit it is: the person's name, with the address GitHub gives their account.
struct Author {
    name: String,
    email: String,
}

impl Author {
    fn new(name: &str, account: &Account) -> Author {
        // Git leaves these out of a name, and then it is another one.
        let name = name.replace(['<', '>', '\n'], "");
        let name = name.trim();
        Author {
            name: if name.is_empty() {
                &account.login
            } else {
                name
            }
            .into(),
            email: account.email(),
        }
    }

    fn shown(&self) -> String {
        format!("{} <{}>", self.name, self.email)
    }
}

struct Words {
    branch: String,
    title: String,
    body: String,
}

impl Words {
    /// The whole text of the pull request, which ends with what became of the review.
    fn with(&self, review: &Review, answers: &Answers) -> String {
        let mut text = self.body.clone();
        if review.personal {
            text.push_str(
                "\nThe agent that reviewed this also had personal instructions of the person who \
                 published it. They were not read for this text.\n",
            );
        }
        format!("{text}\n{}", Block::new(review, answers).text())
    }
}

fn words(summary: &str, flows: &[Flow]) -> Words {
    let first = &flows[0];
    let (folder, c) = (&first.folder, &first.chosen);
    let mut body = format!("{}\n", shown(&c.note));
    if let [_] = flows {
        body.push_str(&format!("\nFile: `{}`\n", c.file));
    } else {
        body.push_str("\n## Files\n\n");
        for f in flows {
            body.push_str(&format!("- `{}`\n", f.chosen.file));
        }
        for f in &flows[1..] {
            let (file, note) = (&f.chosen.file, shown(&f.chosen.note));
            body.push_str(&format!("\n### `{file}`\n\n{note}\n"));
        }
    }
    Words {
        branch: branch_of(folder, &c.id, &c.version),
        title: format!("{folder}/{}@{}: {}", c.id, c.version, harmless(summary)),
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

    /// What was said yes to after the branch was sent is still all that is known of these files:
    /// no other editor found more in them since, and nothing that was found was damaged. Else it
    /// ends where the review is, and is left to be taken back.
    fn still(&self, plan: &Plan) -> Result<(), End> {
        if self
            .past
            .lock()
            .unwrap()
            .again(&plan.review, None)
            .is_some()
        {
            self.step(Step::Review);
            return Err(STALE.into());
        }
        Ok(())
    }

    /// Shows the plan and waits for the answer.
    fn ask(&self, plan: &Plan) -> Result<Reply, End> {
        let mut now = self.progress.lock().unwrap();
        now.reply = None;
        now.asks += 1;
        let plan = Plan {
            ask: now.asks,
            ..plan.clone()
        };
        now.state = State::Confirm {
            plan: Box::new(plan),
        };
        loop {
            if self.stop.asked() {
                return Err(End::Cancelled);
            }
            if let Some(reply) = now.reply.take() {
                return Ok(reply);
            }
            now = self.changed.wait(now).unwrap();
        }
    }

    fn shell(&self, setup: &Setup, needs: &[Need], marks: Option<PathBuf>) -> Result<Shell, End> {
        let (protocol, stop) = (setup.target.protocol, self.stop.clone());
        Ok(
            Shell::open(&setup.finder, needs, protocol, setup.network, marks, stop)?
                .with_auth(setup.auth.clone()),
        )
    }

    pub(super) fn publish(
        &self,
        setup: &Setup,
        request: &Request,
        flows: &[Flow],
        marks: Option<PathBuf>,
        notes: &Notes,
    ) -> Result<Done, End> {
        let shell = self.shell(setup, &needs(flows, setup.auth.uses_gh()), marks)?;
        self.step(Step::SignIn);
        let name = whose(&shell, setup)?;
        let mut account = hub::sign_in(&shell)?;
        let mut was = notes.account().filter(|a| *a != account.login);
        let words = words(request.summary.trim(), flows);
        let (mut agent, mut last) = (request.agent.clone().or_else(|| notes.agent()), None);
        let mut tries = 0;
        loop {
            self.step(Step::Fetch);
            let tag = format!("{tries}");
            let dir = shell.files.dir.join(format!("flows-{tag}"));
            let bench = Bench {
                shell: &shell,
                target: &setup.target,
                flows,
                copy: Copy::new(&shell, dir, FLOWS, setup.target.url(FLOWS), &[])?,
                branch: &words.branch,
                tag,
                said: &|line| self.said(line),
            };
            let work = Work {
                words: &words,
                bench,
            };
            let base = work.bench.fetch()?;
            if let Some(pull) = work.already(&base)? {
                return Ok(Done::Opened {
                    pull,
                    already: true,
                });
            }
            work.bench.place()?;
            self.step(Step::Check);
            let checks = work.bench.check()?;
            work.unchanged()?;
            let before = work.bench.before(&base)?;
            // `anew`: the answer from before is no review of what is known now.
            let mut reviewed = |agent: Option<&str>, anew: bool| {
                self.step(Step::Review);
                let before: Vec<_> = before.iter().map(|b| b.as_ref().map(|b| &*b.1)).collect();
                let about = (&before[..], &request.reference[..]);
                let (found, asked) =
                    review::review(&shell, &setup.finder, agent, flows, about, &mut last, anew)?;
                Ok::<_, End>(self.past.lock().unwrap().with(found, flows, asked))
            };
            let review = reviewed(agent.as_deref(), false)?;
            let mut author = Author::new(&name, &account);
            let files: BTreeSet<&str> = flows.iter().map(|f| &*f.chosen.file).collect();
            let mut plan = Plan {
                ask: 0,
                account: account.login.clone(),
                was: was.clone(),
                repository: FLOWS.into(),
                author: author.shown(),
                commit: work.commit(&base, &author)?,
                branch: words.branch.clone(),
                title: words.title.clone(),
                body: words.with(&review, &Answers::default()),
                files: flows.iter().map(|f| f.chosen.file.clone()).collect(),
                folders: flows.iter().map(|f| f.folder.clone()).collect(),
                checks,
                review,
                before: before
                    .iter()
                    .map(|b| {
                        b.as_ref().map(|(path, text)| FileHash {
                            path: path.clone(),
                            sha256: sha256(text.as_bytes()),
                        })
                    })
                    .collect(),
                others: hub::others(&shell, &files, None)?,
                moved: tries > 0,
                pushed: false,
                broken: None,
                own_copy: setup.auth.is_own_copy(),
                folder: shell.files.dir.clone(),
            };
            // What was checked is what main has now, or it is checked again; and who said yes is
            // who sends it, or they are asked again.
            let said = loop {
                unedited(setup, flows)?;
                let answers = match self.ask(&plan)? {
                    Reply::Yes(answers) => answers,
                    Reply::Review(other) => {
                        // What was found before could not be read: only a new review will do.
                        let anew = plan.review.history.is_some();
                        plan.review = reviewed(Some(&other), anew)?;
                        plan.body = words.with(&plan.review, &Answers::default());
                        agent = Some(other);
                        continue;
                    }
                };
                // Another editor may have found something in these files meanwhile.
                if let Some(review) = self.past.lock().unwrap().again(&plan.review, Some(flows)) {
                    plan.review = review;
                    plan.body = words.with(&plan.review, &Answers::default());
                    continue;
                }
                unedited(setup, flows)?;
                if work.bench.copy.main(false)? != base {
                    break None;
                }
                if hub::account(&shell)? == account {
                    break Some(answers);
                }
                was = Some(std::mem::replace(&mut account, hub::sign_in(&shell)?).login);
                author = Author::new(&name, &account);
                (plan.account, plan.was) = (account.login.clone(), was.clone());
                (plan.author, plan.commit) = (author.shown(), work.commit(&base, &author)?);
                plan.others = hub::others(&shell, &files, None)?;
            };
            if let Some(answers) = said {
                unedited(setup, flows)?;
                plan.body = words.with(&plan.review, &answers);
                // What a program complained of is for this window only.
                plan.review.details.clear();
                let send = Send {
                    job: self,
                    copy: &work.bench.copy,
                    notes,
                    plan,
                };
                return send.all();
            }
            let _ = fs::remove_dir_all(&work.bench.copy.dir);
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
        let held = plan.folders.iter().find_map(|f| hold(f));
        if let (Some(why), Finish::Open) = (held, how) {
            return Err(why.into());
        }
        let finish_needs: &[Need] = if setup.auth.uses_gh() {
            &[Need::Git, Need::Gh]
        } else {
            &[Need::Git]
        };
        let shell = self.shell(setup, finish_needs, marks)?;
        self.step(Step::SignIn);
        plan.account = hub::sign_in(&shell)?.login;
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
        let there = hub::pull(&shell, &branch)?;
        if let Some(other) = there.as_ref().filter(|o| !o.is_of(&plan)) {
            // It has the branch now, and is theirs.
            notes.drop(&commit);
            return Err(not_ours(&other.pull).into());
        }
        let there = there.map(|o| o.pull);
        if how == Finish::Open {
            // What the note says was reviewed is what the branch has.
            let base = copy.main(false)?;
            copy.fetch(&[&format!("+refs/heads/{branch}:{THERE}")], false)?;
            let want = plan.review.files.iter();
            let want = want.map(|f| (&*f.path, f.sha256.clone())).collect();
            if copy.at(THERE)? != commit
                || !copy.adds(&format!("{base}...{commit}"), &commit, &want)?
            {
                return Err(format!(
                    "the branch {branch} in {FLOWS} has other files than were reviewed here. Take \
                     it back, or look at it there"
                )
                .into());
            }
            let files: BTreeSet<&str> = plan.files.iter().map(|f| &**f).collect();
            plan.others = hub::others(&shell, &files, there.as_ref().map(|p| p.number))?;
        }
        let send = Send {
            job: self,
            copy: &copy,
            notes,
            plan,
        };
        match how {
            // It got its pull request after all: that is not taken back, and is followed.
            Finish::Remove if there.is_some() => send.opened(there.expect("it is there"), true),
            Finish::Remove => {
                self.stop.too_late()?;
                self.step(Step::Push);
                send.take_back().map(|()| Done::Removed)
            }
            Finish::Open => {
                // A no leaves it as it was: noted, and to be finished another time.
                self.ask(&send.plan)?;
                self.still(&send.plan)?;
                self.stop.too_late()?;
                match there {
                    // It is there already, and is only to be followed.
                    Some(pull) => send.opened(pull, true),
                    None => send.open(),
                }
            }
        }
    }
}

/// Ends the publish when a file of the person's is not what was checked and reviewed any more: they
/// may have gone on with it meanwhile.
fn unedited(setup: &Setup, flows: &[Flow]) -> Result<(), End> {
    let root = Layout::open(&setup.flows)?.root;
    for f in flows {
        let c = &f.chosen;
        let path: PathBuf = c.file.split('/').collect();
        if !flows::read_file(&root, &path).is_ok_and(|text| text == c.text) {
            return Err(format!(
                "{} was changed since it was checked. Nothing was sent: publish it again, with a \
                 new review",
                c.file
            )
            .into());
        }
    }
    Ok(())
}

/// Where a branch of the flows repository is put to be read.
const THERE: &str = "refs/publish/there";

const STALE: &str = "something was found in these files since it was said yes to, or what was \
                     found was damaged on this computer. Take it back, and publish it again, with \
                     a new review";

fn not_ours(pull: &Pull) -> String {
    format!(
        "the branch has a pull request that this app did not open, or that was changed since: look \
         at {}",
        pull.url
    )
}

/// The name the person commits with, as git has it in the flows checkout, which must be a clone of
/// the flows repository. Empty when it has none.
fn whose(shell: &Shell, setup: &Setup) -> Result<String, End> {
    let checkout = plain(&setup.flows);
    let set = |name: &str| -> Result<String, End> {
        let said = shell.theirs(&checkout, &["config", "--get", name])?;
        Ok(said.out.trim().to_owned())
    };
    let origin = set("remote.origin.url")?;
    if !setup.target.is(&origin, FLOWS) {
        let is = if origin.is_empty() {
            "not set"
        } else {
            &origin
        };
        return Err(
            format!("the flows folder is not a copy of {FLOWS}: it comes from {is}").into(),
        );
    }
    let author = set("author.name")?;
    if author.is_empty() {
        set("user.name")
    } else {
        Ok(author)
    }
}

/// One go at it: a clone with the new files on top of what `main` is now.
struct Work<'a> {
    bench: Bench<'a>,
    words: &'a Words,
}

impl Work<'_> {
    /// The pull request of this very publish, when there is one: with these files, and no others.
    fn already(&self, base: &str) -> Result<Option<Pull>, End> {
        let branch = &self.words.branch;
        let Some(tip) = self.bench.copy.branch(branch)? else {
            return Ok(None);
        };
        let Some(there) = hub::pull(self.bench.shell, branch)? else {
            return Err(format!(
                "{FLOWS} has a branch {branch} already, with no open pull request. Open one from \
                 it, or delete it there, and try again"
            )
            .into());
        };
        if there.head == tip && there.base == "main" && self.has_just_these(base, &tip)? {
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
        let from = format!("+refs/heads/{}:{THERE}", self.words.branch);
        self.bench.copy.fetch(&[&from], false)?;
        Ok(self.bench.copy.at(THERE)? == tip
            && self.bench.added(&format!("{base}...{tip}"), tip)?)
    }

    /// Ends the publish when the check changed anything in the copy that it ran in.
    fn unchanged(&self) -> Result<(), End> {
        let want: BTreeSet<&str> = self.bench.flows.iter().map(|f| &*f.chosen.file).collect();
        let args = [
            "status",
            "--porcelain",
            "-z",
            "--untracked-files=all",
            "--no-renames",
        ];
        let changed = self.bench.copy.git("git", &args)?;
        for entry in changed.split('\0').filter(|s| !s.is_empty()) {
            let path = entry.get(3..).unwrap_or(entry);
            if !want.contains(path) || !entry.starts_with("??") {
                return Err(format!("the check changed {path}, which nobody chose").into());
            }
        }
        Ok(())
    }

    /// Makes the commit from the chosen texts themselves: what the check did to the files does not
    /// matter.
    fn commit(&self, base: &str, author: &Author) -> Result<String, End> {
        let (copy, flows) = (&self.bench.copy, self.bench.flows);
        let mut blobs = vec![];
        for f in flows {
            let args = ["hash-object", "-w", "--stdin"];
            let text = f.chosen.text.as_bytes();
            let blob = self.bench.shell.bytes(&copy.dir, &args, &[], text)?;
            let blob = String::from_utf8_lossy(&blob).trim().to_owned();
            blobs.push((blob, &*f.chosen.file));
        }
        let note = harmless(flows[0].chosen.note.trim());
        let message = format!("{}\n\n{note}\n", self.words.title);
        let who = (&*author.name, &*author.email);
        let commit = copy.commit(base, &blobs, &[base], who, &message)?;
        // What is in it, from git itself.
        if !self.bench.added(&format!("{base}..{commit}"), &commit)? {
            return Err("the commit has other files or other text".into());
        }
        Ok(commit)
    }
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
        self.notes.signed(&self.plan.account);
        self.job.step(Step::Push);
        self.push()?;
        self.open()
    }

    /// Its pull request is open. From here on the app follows it until it is merged, and that is on
    /// the disk before the note of the publish goes.
    fn opened(&self, pull: Pull, already: bool) -> Result<Done, End> {
        let plan = &self.plan;
        let noted = match Merge::new(plan, &pull) {
            Some(merge) => self.job.merges.add(&merge).map_err(|e| e.to_string()),
            None => Err("it is not whole".into()),
        };
        noted.map_err(|e| {
            format!(
                "pull request #{} is open, and could not be noted on this computer: {e}. Finish this \
                 publish, and the app follows it",
                pull.number
            )
        })?;
        if let Err(why) = self.job.past.lock().unwrap().forget(&plan.review) {
            // What was found comes back with the next publish of these files.
            self.job.said(&why);
        }
        self.notes.drop(&plan.commit);
        Ok(Done::Opened { pull, already })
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
                Ok(now) if now.login == self.plan.account => break,
                Ok(_) => hub::sign_in(shell),
                Err(e) => Err(e),
            };
            let now = match now {
                Ok(now) => now,
                Err(End::Failed(f)) => return self.undo(&f.message),
                Err(end) => return Err(end),
            };
            let before = std::mem::replace(&mut self.plan.account, now.login);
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
        // Another editor may have found something in these files while the branch was sent, or
        // while the person was asked again: then the branch is left, to be taken back.
        self.job.still(&self.plan)?;
        self.is_there()?;
        let Plan {
            title,
            body,
            branch,
            ..
        } = &self.plan;
        match hub::open(shell, title, body, branch) {
            Ok((pull, Some(head))) if head == self.plan.commit => self.opened(pull, false),
            Ok((_, None)) => self.undo("GitHub did not say what it opened"),
            Ok((pull, Some(_))) => {
                let why = format!(
                    "pull request #{} is open, but somebody changed its branch at that very \
                     moment, so it has other contents than were reviewed. Look at it: {}",
                    pull.number, pull.url
                );
                self.opened(pull, false)?;
                Err(why.into())
            }
            Err(End::Failed(f)) => self.undo(&f.message),
            Err(end) => Err(end),
        }
    }

    /// Whether the branch is still at the commit that was reviewed: somebody may have changed it
    /// while the person was asked.
    fn is_there(&self) -> Result<(), End> {
        let Plan { branch, commit, .. } = &self.plan;
        let why = match self.copy.branch(branch)? {
            Some(tip) if tip == *commit => return Ok(()),
            Some(_) => format!(
                "somebody changed the branch {branch} in {FLOWS}, so it is left as it is, and no \
                 pull request was opened"
            ),
            None => format!("the branch {branch} is not in {FLOWS} any more: publish again"),
        };
        self.notes.drop(commit);
        Err(why.into())
    }

    /// No pull request, as far as is known here. GitHub knows better: the answer may be what went
    /// missing. With none there, the branch is taken back.
    fn undo(&self, why: &str) -> Result<Done, End> {
        let why = format!("the pull request was not opened: {why}");
        let Plan { branch, .. } = &self.plan;
        match hub::pull(self.copy.shell, branch) {
            Ok(Some(there)) if there.is_of(&self.plan) => self.opened(there.pull, false),
            Ok(Some(there)) => {
                // It has the branch now, and is theirs.
                self.notes.drop(&self.plan.commit);
                Err(format!("{why}. And {}", not_ours(&there.pull)).into())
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

    /// Removes the branch: ours, and at our commit still, which the lease makes sure of. One with
    /// an open pull request stays, wherever that goes, and also when GitHub cannot say.
    fn take_back(&self) -> Result<(), End> {
        let Plan { branch, commit, .. } = &self.plan;
        match hub::pull(self.copy.shell, branch) {
            Ok(None) => {}
            Ok(Some(there)) => {
                return Err(format!(
                    "The branch {branch} was not removed: it has a pull request, {}",
                    there.pull.url
                )
                .into())
            }
            Err(End::Failed(_)) => {
                return Err(format!(
                    "The branch {branch} was not removed: nobody can say now whether it has a pull \
                     request"
                )
                .into())
            }
            Err(end) => return Err(end),
        }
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
