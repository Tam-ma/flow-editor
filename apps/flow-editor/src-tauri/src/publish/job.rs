//! The steps of a publish, from looking for the programs to the pull request.

use super::block::{harmless, shown, Block};
use super::check::{sha256, Bench};
use super::hub::{self, Account, Copy};
use super::left::{Never, Note, Notes, Opened, Unnoted, Version};
use super::review::{self, Answers, FileHash, Review};
use super::shell::{End, Shell};
use super::tools::Need;
use super::{
    Contents, Failure, Fate, Flow, Job, Plan, Pull, Reply, Request, Setup, State, Step, FLOWS,
};
use crate::flows;
use crate::layout::Layout;
use crate::published::{is_revision, plain};
use std::collections::BTreeSet;
use std::fs;
use std::panic::AssertUnwindSafe;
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
        if review.why.is_some() {
            // It is only shown, for nothing goes out so.
            return format!(
                "{}\nThere is no review yet that it can be published with.\n",
                self.body
            );
        }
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
        branch: first.version().branch(),
        title: format!("{folder}/{}@{}: {}", c.id, c.version, harmless(summary)),
        body,
    }
}

/// How a publish ends when nothing went wrong.
pub(super) enum Done {
    Opened {
        pull: Pull,
        contents: Contents,
        stranger: bool,
        unnoted: Option<Unnoted>,
    },
    /// The branch is there already, and nothing was sent.
    Exists { branch: String, pull: Option<Pull> },
}

/// What was sent, before its note says so.
enum Sent {
    Opened(hub::New),
    /// The branch was there already.
    Exists,
}

/// What `work` ends with. When it breaks down in the middle, nobody knows how far it came: that is
/// an end like any other, or the publish would never be over.
fn caught<T>(work: impl FnOnce() -> Result<T, End>) -> Result<T, End> {
    std::panic::catch_unwind(AssertUnwindSafe(work)).unwrap_or_else(|_| {
        Err(Failure {
            message: "the app broke down in the middle of it".into(),
            fate: Fate::Unknown,
            ..Failure::default()
        }
        .into())
    })
}

impl Job {
    /// All of it, on a thread of its own. The job's folder is gone when it is over.
    pub(super) fn run(&self, work: impl FnOnce(&Job) -> Result<Done, End>) {
        let end = caught(|| work(self)).map_err(|end| match end {
            // Before anything could be sent it is known that nothing was.
            End::Failed(f) if f.fate == Fate::Unknown && !self.stop.is_late() => Failure {
                fate: Fate::NotOpened,
                ..*f
            }
            .into(),
            end => end,
        });
        let mut now = self.progress.lock().unwrap();
        let step = match &now.state {
            State::Working { step, .. } => *step,
            _ => Step::Prepare,
        };
        now.state = match end {
            Ok(Done::Opened {
                pull,
                contents,
                stranger,
                unnoted,
            }) => State::Opened {
                pull,
                contents,
                stranger,
                unnoted,
            },
            Ok(Done::Exists { branch, pull }) => State::Exists { branch, pull },
            Err(End::Cancelled) => State::Cancelled,
            Err(End::Failed(f)) => State::Failed {
                step,
                message: f.message,
                fate: f.fate,
                missing: f.missing,
                report: f.report,
                log: f.log,
                unnoted: f.unnoted,
                changed: f.changed,
                branch: f.branch,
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
        let account = hub::sign_in(&shell)?;
        let was = notes.account().filter(|a| *a != account.login);
        let words = words(request.summary.trim(), flows);
        let (mut agent, mut last) = (request.agent.clone(), None);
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
            if let Some(there) = work.already(&base)? {
                return Ok(there);
            }
            work.bench.place()?;
            self.step(Step::Check);
            let checks = work.bench.check()?;
            work.unchanged()?;
            let before = work.bench.before(&base)?;
            let mut reviewed = |agent: Option<&str>| {
                self.step(Step::Review);
                let before: Vec<_> = before.iter().map(|b| b.as_ref().map(|b| &*b.1)).collect();
                let about = (&before[..], &request.reference[..]);
                let found = review::review(&shell, &setup.finder, agent, flows, about, &mut last)?;
                let found = self.past.lock().unwrap().with(found, flows);
                self.step(Step::Prepare);
                found.ok_or(End::Cancelled)
            };
            let review = reviewed(agent.as_deref())?;
            let author = Author::new(&name, &account);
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
                folder: shell.files.dir.clone(),
            };
            // What was checked is what main has now, or it is checked again.
            let said = loop {
                unedited(setup, flows)?;
                let answers = match self.ask(&plan)? {
                    Reply::Yes(answers) => answers,
                    Reply::Review(other) => {
                        plan.review = reviewed(Some(&other))?;
                        plan.body = words.with(&plan.review, &Answers::default(), &plan.commit);
                        agent = Some(other);
                        continue;
                    }
                };
                unedited(setup, flows)?;
                if work.bench.copy.main(false)? != base {
                    break None;
                }
                break Some(answers);
            };
            if let Some(answers) = said {
                plan.body = words.with(&plan.review, &answers, &plan.commit);
                let send = Send {
                    job: self,
                    account: &account,
                    copy: &work.bench.copy,
                    notes,
                    plan: &plan,
                    versions: flows.iter().map(Flow::version).collect(),
                };
                return send.all(|| unedited(setup, flows));
            }
            let _ = fs::remove_dir_all(&work.bench.copy.dir);
            tries += 1;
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

/// The name the person commits with, as git has it in the flows checkout, which must be a clone of
/// the flows repository. Empty when it has none.
fn whose(shell: &Shell, setup: &Setup) -> Result<String, End> {
    let checkout = plain(&setup.flows);
    let set = |name: &str| -> Result<String, End> {
        let said = shell.theirs(&checkout, &["config", "--get", name])?;
        // 1 is its answer when there is none.
        if !matches!(said.code, Some(0 | 1)) {
            return Err(format!("the settings of git cannot be read: {}", said.why()).into());
        }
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
    /// Whether the branch is on GitHub already, and with it the open pull request that has these very
    /// files and no others. Who opened it, and whether it was reviewed, is not looked at.
    fn already(&self, base: &str) -> Result<Option<Done>, End> {
        let branch = &self.words.branch;
        let Some(tip) = self.bench.copy.branch(branch)? else {
            return Ok(None);
        };
        let open = hub::pulls(self.bench.shell, branch)?;
        let pull = match open.into_iter().next() {
            Some(p) if p.head == tip && p.base == "main" && self.has_just_these(base, &tip)? => {
                Some(p.pull)
            }
            _ => None,
        };
        let branch = branch.clone();
        Ok(Some(Done::Exists { branch, pull }))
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

/// Sends what was said yes to, once: a branch, and the request to open its pull request.
struct Send<'a> {
    job: &'a Job,
    /// Who said yes.
    account: &'a Account,
    copy: &'a Copy<'a>,
    notes: &'a Notes,
    plan: &'a Plan,
    versions: Vec<Version>,
}

impl Send<'_> {
    /// `unedited` says whether the files are still the ones that were reviewed.
    fn all(self, unedited: impl Fn() -> Result<(), End>) -> Result<Done, End> {
        let Plan { branch, commit, .. } = self.plan;
        self.job.stop.too_late()?;
        let _one = self.notes.sending()?;
        // Another editor may have sent one of these versions meanwhile.
        self.notes.free(&self.versions)?;
        self.same_account()?;
        if self.copy.branch(branch)?.is_some() {
            let branch = branch.clone();
            return Ok(Done::Exists { branch, pull: None });
        }
        unedited()?;
        self.job.step(Step::Push);
        let note = Note {
            publish: self.job.id.clone(),
            branch: branch.clone(),
            versions: self.versions.clone(),
            commit: commit.clone(),
            never: None,
            opened: None,
            changed: false,
        };
        if let Err(e) = self.notes.keep(&note, None) {
            let Unnoted { why, unsure, .. } = e.into();
            let because = if unsure {
                "the app couldn't confirm that its note was saved here"
            } else {
                "it could not be noted here"
            };
            // Nothing was sent, so a note that is there all the same goes.
            let left = unsure.then(|| self.notes.drop(&note).err()).flatten();
            return Err(Failure {
                message: format!("nothing was sent, because {because}: {why}"),
                unnoted: left.map(Unnoted::from),
                ..Failure::default()
            }
            .into());
        }
        self.notes.signed(&self.account.login);
        let end = caught(|| self.sent());
        self.settle(&note, end)
    }

    /// Sends it, and says how that ended. What that means for its note is for [`Self::settle`].
    fn sent(&self) -> Result<Sent, End> {
        let Plan {
            branch,
            commit,
            title,
            body,
            ..
        } = self.plan;
        if !self.copy.create(branch, commit)? {
            return Ok(Sent::Exists);
        }
        self.job.step(Step::Open);
        self.same_account()?;
        let now = self.copy.branch(branch)?;
        if now.as_ref() != Some(commit) {
            let changed = now.is_some();
            let did = if changed { "changed" } else { "removed" };
            return Err(Failure {
                message: format!(
                    "somebody {did} the branch {branch} in {FLOWS} meanwhile. No pull request was \
                     asked for"
                ),
                changed,
                ..Failure::default()
            }
            .into());
        }
        let ready = hub::ready(self.copy.shell, self.account, title, body, branch)?;
        hub::open(self.copy.shell, &ready).map(Sent::Opened)
    }

    /// The one way out once the note is there: brings the note to what is known now, however it
    /// ended. A note that went away meanwhile is written again, and one that anything else changed
    /// stays and is told of. Only what surely left nothing behind, or ended well, takes it away.
    fn settle(&self, note: &Note, end: Result<Sent, End>) -> Result<Done, End> {
        let mut failure = match end {
            Ok(Sent::Opened(new)) => return Ok(self.opened(note, new)),
            // Nothing of this publish is on GitHub, so nothing is to be noted of it.
            Ok(Sent::Exists) => match self.notes.drop(note) {
                Ok(()) => {
                    let branch = self.plan.branch.clone();
                    return Ok(Done::Exists { branch, pull: None });
                }
                Err(e) => Failure {
                    message: format!("nothing was sent, and its note cannot be removed: {e}"),
                    ..Failure::default()
                },
            },
            Err(End::Failed(failure)) => *failure,
            // It was too late for a cancel: the editor ends, and does not wait any longer.
            Err(End::Cancelled) => Failure {
                message: "it was stopped on its way to GitHub".into(),
                fate: Fate::Unknown,
                ..Failure::default()
            },
        };
        let never = match failure.fate {
            Fate::NotOpened => Some(Never::Unasked),
            Fate::NoPull => Some(Never::Refused),
            Fate::Unknown | Fate::Busy | Fate::Held => None,
        };
        if never.is_some() {
            failure.fate = Fate::NoPull;
        }
        let said = Note {
            never,
            changed: failure.changed,
            ..note.clone()
        };
        let noted = self.notes.keep(&said, Some(note));
        failure.unnoted = noted.err().map(Unnoted::from);
        failure.branch = Some(self.plan.branch.clone());
        Err(failure.into())
    }

    /// GitHub opens what the branch has at that moment, so the note goes only when that is what was
    /// reviewed.
    fn opened(&self, note: &Note, new: hub::New) -> Done {
        let Plan { commit, review, .. } = self.plan;
        let contents = match new.head.filter(|c| is_revision(c)) {
            Some(head) if head == *commit => Contents::Reviewed,
            Some(_) => Contents::Other,
            None => Contents::Unknown,
        };
        let stranger = new.account.as_ref() != Some(self.account);
        let noted = if contents == Contents::Reviewed && !stranger {
            // What was found is done with.
            self.job.past.lock().unwrap().forget(review);
            self.notes.drop(note).map_err(Unnoted::from)
        } else {
            let opened = Some(Opened {
                pull: new.pull.number,
                contents,
                stranger,
            });
            let said = Note {
                opened,
                ..note.clone()
            };
            self.notes.keep(&said, Some(note)).map_err(Unnoted::from)
        };
        Done::Opened {
            pull: new.pull,
            contents,
            stranger,
            unnoted: noted.err(),
        }
    }

    /// Who said yes is who sends it, or it ends.
    fn same_account(&self) -> Result<(), End> {
        hub::same(&hub::account(self.copy.shell)?, self.account)
    }
}
