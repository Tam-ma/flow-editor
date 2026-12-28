//! The steps of a publish, from looking for the programs to the pull request.

use super::block::{harmless, shown, Block};
use super::check::{sha256, Bench};
use super::hub::{self, Account, Copy, Found};
use super::left::Notes;
use super::merge::{closed, Merge};
use super::review::{self, Answers, FileHash, Review};
use super::shell::{End, Shell};
use super::tools::Need;
use super::{
    branch_of, Contents, Failure, Fate, Flow, Job, Plan, Pull, Reply, Request, Settled, Setup,
    Standing, State, Step, FLOWS,
};
use crate::flows;
use crate::layout::Layout;
use crate::published::{is_revision, plain};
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
    /// The whole text of the pull request, which ends with what became of the review. GitHub opens
    /// one for a branch, not for a commit, so the text says which commit the review is of.
    fn with(&self, review: &Review, answers: &Answers, commit: &str) -> String {
        let mut text = format!(
            "{}\nThe review at the end of this text is of commit `{commit}`. It covers \
             no other commit that this branch has or gets.\n",
            self.body
        );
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
        standing: Standing,
        opened: Contents,
        now: Contents,
        /// Why it could not be noted here.
        unnoted: Option<String>,
    },
    /// There is one with the same files already, and nothing was sent.
    Exists(Pull),
    /// What was left is cleared up, and there is nothing to follow.
    Settled(Settled),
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
            Ok(Done::Opened {
                pull,
                standing,
                opened,
                now,
                unnoted,
            }) => State::Opened {
                pull,
                standing,
                opened,
                now,
                unnoted,
            },
            Ok(Done::Exists(pull)) => State::Exists { pull },
            Ok(Done::Settled(how)) => State::Settled { how },
            Err(End::Cancelled) => State::Cancelled,
            Err(End::Failed(f)) => State::Failed {
                step,
                message: f.message,
                fate: f.fate,
                pull: f.pull,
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
                return Ok(Done::Exists(pull));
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
            let commit = work.commit(&base, &author)?;
            let mut plan = Plan {
                ask: 0,
                account: account.login.clone(),
                was: was.clone(),
                repository: FLOWS.into(),
                author: author.shown(),
                commit: commit.clone(),
                branch: words.branch.clone(),
                title: words.title.clone(),
                body: words.with(&review, &Answers::default(), &commit),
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
                others: hub::others(&shell, &files)?,
                moved: tries > 0,
                pushed: false,
                broken: None,
                attempted: Some(false),
                opened_at: None,
                mark: None,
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
                        plan.body = words.with(&plan.review, &Answers::default(), &plan.commit);
                        agent = Some(other);
                        continue;
                    }
                };
                // Another editor may have found something in these files meanwhile.
                if let Some(review) = self.past.lock().unwrap().again(&plan.review, Some(flows)) {
                    plan.review = review;
                    plan.body = words.with(&plan.review, &Answers::default(), &plan.commit);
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
                plan.body = words.with(&plan.review, &Answers::default(), &plan.commit);
                plan.others = hub::others(&shell, &files)?;
            };
            if let Some(answers) = said {
                unedited(setup, flows)?;
                plan.body = words.with(&plan.review, &answers, &plan.commit);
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

    /// Clears up what an earlier publish left. Nothing is opened: GitHub is asked what is there. Our
    /// pull request is followed. The branch is taken back only when no pull request was asked for.
    pub(super) fn finish(
        &self,
        setup: &Setup,
        commit: &str,
        marks: Option<PathBuf>,
        notes: &Notes,
    ) -> Result<Done, End> {
        let Some(shown) = notes.get(commit) else {
            return Ok(Done::Settled(Settled::Already));
        };
        // Until GitHub has been asked, there may be a pull request, unless none was asked for.
        let fate = fate_of(&shown);
        // Another editor may have been at it until now, so it is read again once this is held.
        let _sending = notes.sending().map_err(|end| fated(end, fate))?;
        let Some(plan) = notes.get(commit) else {
            return Ok(Done::Settled(Settled::Already));
        };
        let fate = fate_of(&plan);
        if self.merges.all().iter().any(|m| m.commit == commit) {
            notes
                .drop(commit)
                .map_err(|e| fated(kept(&e).into(), Fate::Unknown))?;
            return Ok(Done::Settled(Settled::Already));
        }
        if let Some(why) = &plan.broken {
            return Err(fated(why.clone().into(), fate));
        }
        let needs: &[Need] = if setup.auth.uses_gh() {
            &[Need::Git, Need::Gh]
        } else {
            &[Need::Git]
        };
        let shell = self
            .shell(setup, needs, marks)
            .map_err(|end| fated(end, fate))?;
        self.step(Step::SignIn);
        // The plan keeps the account it was sent with: a pull request of it is by that one.
        hub::sign_in(&shell).map_err(|end| fated(end, fate))?;
        self.step(Step::Fetch);
        let dir = shell.files.dir.join("flows");
        let copy = Copy::new(&shell, dir, FLOWS, setup.target.url(FLOWS), &[])
            .map_err(|end| fated(end, fate))?;
        self.stop.too_late()?;
        self.step(Step::Open);
        let send = Send {
            job: self,
            copy: &copy,
            notes,
            plan,
        };
        if fate == Fate::NotOpened {
            send.take_back()?;
            return Ok(Done::Settled(Settled::TakenBack));
        }
        send.find()
    }
}

/// What is known of a pull request by its note alone.
fn fate_of(plan: &Plan) -> Fate {
    if plan.attempted == Some(false) {
        Fate::NotOpened
    } else {
        Fate::Unknown
    }
}

/// A failure from before GitHub was asked, with what is known all the same.
fn fated(end: End, fate: Fate) -> End {
    match end {
        End::Failed(f) if f.fate != Fate::Busy => Failure { fate, ..*f }.into(),
        end => end,
    }
}

/// Why a note is still there.
fn kept(e: &std::io::Error) -> String {
    format!("its note could not be removed from this computer: {e}")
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
    /// The open pull request with these very files and no others, when there is one. Who opened it,
    /// and whether it was reviewed, is not looked at.
    fn already(&self, base: &str) -> Result<Option<Pull>, End> {
        let branch = &self.words.branch;
        let Some(tip) = self.bench.copy.branch(branch)? else {
            return Ok(None);
        };
        let open = hub::pulls(self.bench.shell, branch, "open")?;
        let Some(there) = open.into_iter().next() else {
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
        let _one = self.notes.sending()?;
        self.plan.pushed = true;
        self.notes
            .keep(&self.plan)
            .map_err(|e| format!("nothing was sent, because it could not be noted here: {e}"))?;
        self.notes.signed(&self.plan.account);
        self.job.step(Step::Push);
        self.push()?;
        self.open()
    }

    /// Its pull request was opened. From here on the app follows it, and that is on the disk before
    /// the note of the publish goes. `at` is the commit that GitHub answered to have opened it at,
    /// and `now` the one that it has.
    fn opened(&self, pull: Pull, standing: Standing, at: Option<String>, now: &str) -> Done {
        let plan = &self.plan;
        let at = at.filter(|c| is_revision(c));
        let is = |commit: Option<&str>| match commit {
            Some(commit) if commit == plan.commit => Contents::Reviewed,
            Some(_) => Contents::Other,
            None => Contents::Unknown,
        };
        let now = Some(now).filter(|c| is_revision(c));
        let (opened, holds) = (is(at.as_deref()), is(now));
        let noted = match Merge::new(plan, &pull, at.as_deref(), now) {
            Some(mut merge) => {
                if standing == Standing::Closed {
                    merge.stage = closed();
                }
                self.job.merges.add(&merge).map_err(|e| e.to_string())
            }
            None => Err("it is not whole".into()),
        };
        if noted.is_ok() {
            // What was found is done with only when it is known to be what was opened.
            if opened == Contents::Reviewed {
                if let Err(why) = self.job.past.lock().unwrap().forget(&plan.review) {
                    // It comes back with the next publish of these files.
                    self.job.said(&why);
                }
            }
            // One that stays is known by its commit to be finished, and goes with the record.
            let _ = self.notes.drop(&plan.commit);
        } else if at.is_some() {
            // The next look at what was left knows this then, if it can be written.
            let _ = self.notes.keep(&Plan {
                opened_at: at,
                ..plan.clone()
            });
        }
        Done::Opened {
            pull,
            standing,
            opened,
            now: holds,
            unnoted: noted.err(),
        }
    }

    /// Nothing is left of it that this app could clear up, so its note goes; and why it ended.
    fn over(&self, why: String, pull: Option<Pull>) -> End {
        let message = match self.notes.drop(&self.plan.commit) {
            Ok(()) => why,
            Err(e) => format!("{why}. And {}", kept(&e)),
        };
        Failure {
            message,
            pull,
            ..Failure::default()
        }
        .into()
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
            Ok(Some(_)) => Err(self.over(
                format!(
                    "somebody made the branch {branch} in {FLOWS} meanwhile. It was left as it is"
                ),
                None,
            )),
            Ok(None) if ended => Err(self.over(why, None)),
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
                Err(End::Failed(f)) => return Err(self.undo(&f.message)),
                Err(end) => return Err(end),
            };
            let before = std::mem::replace(&mut self.plan.account, now.login);
            self.plan.was = Some(before);
            self.job.stop.early();
            let said = self.job.ask(&self.plan);
            if said.is_err() {
                self.job.stop.clean_up();
                self.job.step(Step::Open);
                return self.take_back().and(Err(End::Cancelled));
            }
            self.job.stop.too_late()?;
            self.job.step(Step::Open);
        }
        // Another editor may have found something in these files while the branch was sent, or
        // while the person was asked again: then the branch is left, to be taken back.
        self.job.still(&self.plan)?;
        self.is_there()?;
        // From here on there may be a pull request, whatever goes wrong, and the note says so before
        // GitHub is told. It is known by the account too.
        let noted = self.notes.keep(&Plan {
            attempted: Some(true),
            ..self.plan.clone()
        });
        if let Err(e) = noted {
            return Err(self.undo(&format!("it could not be noted on this computer: {e}")));
        }
        self.plan.attempted = Some(true);
        let Plan {
            title,
            body,
            branch,
            ..
        } = &self.plan;
        match hub::open(shell, title, body, branch) {
            // GitHub opens what the branch has at that moment, so it is compared once more.
            Ok((pull, head)) => {
                let now = head.clone().unwrap_or_default();
                Ok(self.opened(pull, Standing::Open, head, &now))
            }
            // The answer may be what went missing.
            Err(End::Failed(f)) => self.find().map_err(|end| {
                let why = "GitHub did not open the pull request, or did not say so";
                also(&format!("{why}: {}", f.message), end)
            }),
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
        Err(self.over(why, None))
    }

    /// GitHub was not told to open a pull request, so the branch is taken back.
    fn undo(&self, why: &str) -> End {
        let why = format!("the pull request was not opened: {why}");
        match self.take_back() {
            Ok(()) => why.into(),
            Err(end) => also(&why, end),
        }
    }

    /// Looks for the pull request that GitHub was told to open, among all that the branch has had.
    /// Without it nobody knows: it may still appear. So the branch and the note stay, always.
    fn find(&self) -> Result<Done, End> {
        let Plan {
            branch, opened_at, ..
        } = &self.plan;
        let unknown = |message, pull| {
            let fate = Fate::Unknown;
            End::from(Failure {
                message,
                fate,
                pull,
                ..Failure::default()
            })
        };
        let all = match hub::pulls(self.copy.shell, branch, "all") {
            Ok(all) => all,
            Err(End::Failed(f)) => {
                let why = format!(
                    "Nobody can say now whether the branch {branch} has a pull request in {FLOWS}: {}",
                    f.message
                );
                return Err(unknown(why, None));
            }
            Err(end) => return Err(end),
        };
        let ours = all.iter().filter(|p| p.is_of(&self.plan) == Some(true));
        if let Some(Found {
            pull,
            standing,
            head,
            ..
        }) = ours.min_by_key(|p| p.standing)
        {
            return Ok(self.opened(pull.clone(), *standing, opened_at.clone(), head));
        }
        let open = all.into_iter().find(|p| p.standing == Standing::Open);
        Err(match open {
            None => unknown(
                format!(
                    "GitHub names no pull request of this publish now, and one may still appear. \
                     The branch {branch} is left as it is"
                ),
                None,
            ),
            Some(p) if p.is_of(&self.plan).is_none() => unknown(
                format!(
                    "GitHub does not say all of the pull request that the branch {branch} has, so \
                     whether it is this one is not known now: look at {}",
                    p.pull.url
                ),
                Some(p.pull),
            ),
            Some(p) => unknown(
                format!(
                    "The branch {branch} has a pull request that this app did not open, or that \
                     was changed since. It is left as it is: look at {}",
                    p.pull.url
                ),
                Some(p.pull),
            ),
        })
    }

    /// Removes the branch, for which GitHub was never told to open a pull request: ours, and at our
    /// commit still, which the lease makes sure of. One that somebody opened by hand keeps it.
    fn take_back(&self) -> Result<(), End> {
        let Plan { branch, commit, .. } = &self.plan;
        match hub::pulls(self.copy.shell, branch, "open") {
            Ok(open) => {
                if let Some(theirs) = open.into_iter().next() {
                    let why = format!(
                        "Somebody opened a pull request for the branch {branch}, so it is left as \
                         it is: look at {}",
                        theirs.pull.url
                    );
                    return Err(self.over(why, Some(theirs.pull)));
                }
            }
            Err(End::Failed(f)) => {
                return Err(format!(
                    "The branch {branch} is still in {FLOWS}: nobody can say now whether somebody \
                     opened a pull request for it: {}",
                    f.message
                )
                .into())
            }
            Err(end) => return Err(end),
        }
        let gone = match self.copy.delete(branch, commit) {
            Err(End::Cancelled) => return Err(End::Cancelled),
            said => said.is_ok_and(|said| said.ok()),
        };
        let there = if gone {
            Ok(None)
        } else {
            self.copy.branch(branch)
        };
        match there {
            Ok(None) => self.notes.drop(commit).map_err(|e| {
                format!(
                    "the branch {branch} is not in {FLOWS} any more, but {}",
                    kept(&e)
                )
                .into()
            }),
            Ok(Some(tip)) if tip != *commit => Err(self.over(
                format!("Somebody changed the branch {branch} in {FLOWS}, so it is left as it is"),
                None,
            )),
            Err(End::Cancelled) => Err(End::Cancelled),
            _ => Err(format!(
                "The branch {branch} could not be removed, and may still be in {FLOWS}"
            )
            .into()),
        }
    }
}

/// A failure, after what led to it.
fn also(why: &str, end: End) -> End {
    match end {
        End::Failed(f) => Failure {
            message: format!("{why}. {}", f.message),
            ..*f
        }
        .into(),
        end => end,
    }
}
