//! Working against GitHub: the person's sign-in, and the app's own copy of the flows repository.
//!
//! - **Sign-in.** Either the GitHub CLI's (`gh`), used only once the person said yes in the app
//!   to the account shown, and then always through `gh` itself; or the app's own (device flow,
//!   `device`), whose token is kept in the system's keychain (`secret`) and nowhere else: git gets
//!   it from this same program, started as its credential helper, which reads the keychain and
//!   writes the token to git's pipe. The settings say which sign-in, and the account's name.
//! - **The copy** (`copy`) is in the app-data folder: cloned on the first start, fetched when the
//!   page asks, and brought up to date when the person asks.
//!
//! The page sees the account's name and the copy's state, never a token.

pub mod copy;
pub mod device;
pub mod secret;
pub mod tools;

use crate::flows;
use crate::publish::shell::Stop;
use crate::publish::tools::Finder;
use crate::publish::tools::Need;
use crate::publish::PublishAuth;
use crate::settings::{self, SignedIn};
use copy::{Auth, Copy, Reach};
use secret::{Keychain, Token};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tools::{Api, Fetched, FetchedState, Tooling};

/// The flows repository. A build may name another, for a fork or a test repository.
pub fn repository() -> &'static str {
    option_env!("FLOW_EDITOR_FLOWS_REPOSITORY")
        .map(str::trim)
        .filter(|r| !r.is_empty())
        .unwrap_or("Tam-ma/flows")
}

/// How long `gh` may take to say who is signed in.
const GH_AT_MOST: Duration = Duration::from_secs(20);

/// Who is signed in, as the page is told.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Account {
    pub login: String,
    pub via: SignedIn,
}

/// The copy, as the page is told.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum CopyState {
    None,
    /// Being made. How much is not known: git does not say it in a form to rely on.
    Copying,
    Ready {
        behind: u32,
        revision: String,
    },
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub account: Option<Account>,
    /// The account of a `gh` sign-in on this computer: offered, never used unasked.
    pub gh_login: Option<String>,
    /// The app was built with an OAuth app to sign in with.
    pub app_sign_in: bool,
    pub repository: String,
    pub copy: CopyState,
    pub reach: Reach,
    /// The folder of the copy.
    pub place: String,
    /// Why the last call to GitHub failed, in plain words.
    pub problem: Option<String>,
    /// The app's own sign-in under way, or how the last one ended; none when there was none since
    /// the app started, or it was replaced.
    pub sign_in: Option<SignInState>,
}

/// The app's own sign-in, as the page follows it: by its number, so that what a replaced one
/// says is never taken for the current one's.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SignInState {
    pub attempt: u64,
    #[serde(flatten)]
    pub state: SignInStep,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum SignInStep {
    Waiting,
    Done,
    Failed { why: String },
}

/// What the page shows when the app's own sign-in starts.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SignInStarted {
    pub attempt: u64,
    pub code: String,
    pub url: String,
}

/// A source's rules or runner, by where they come from: source, kind, repository and commit.
type ToolKey = (String, &'static str, String, String);

/// What is known between calls.
#[derive(Default)]
struct Known {
    /// The account `gh` says on this computer, read from its own settings without asking GitHub:
    /// `Some(None)` when there is none.
    gh_offer: Option<Option<String>>,
    /// What `gh config get user -h github.com` said when `sign_in_with_gh` last verified the
    /// approved account via `gh api user` (handles env-token overrides like `GH_TOKEN`).
    gh_verified_config: Option<Option<String>>,
    reach: Option<Reach>,
    problem: Option<String>,
    copying: bool,
    sign_in: Option<SignInState>,
    /// How the last try at each source's rules or runner went, by source, kind and commit, when
    /// it left nothing kept.
    tools: HashMap<ToolKey, FetchedState>,
    /// The runners found changed at a launch, until one is fetched or found whole again: never
    /// shown as kept, even when they could not be taken out of use.
    broken: HashMap<ToolKey, String>,
    /// Whether what earlier runs left has been cleared.
    tidied: bool,
}

/// Coordinates active clone/fetch cancellation with auth/session transitions so a sign-out while
/// `verify_gh` is awaiting the network never starts a clone or clobbers signed-out state.
#[derive(Default)]
struct OpState {
    epoch: u64,
    active: Option<Arc<Stop>>,
}

/// The sign-in and the copy, for the commands. Tests give it a keychain and a `gh` of their own.
pub struct GitHub {
    keychain: Arc<dyn Keychain>,
    known: Mutex<Known>,
    /// Where git and `gh` are looked for.
    finder: Finder,
    /// Where `gh` is: found once (re-probed on refresh when absent).
    gh: Mutex<Option<Option<PathBuf>>>,
    /// The number of the app's sign-in under way. A new one, the `gh` sign-in and signing out
    /// each move it on; a sign-in that is no longer the current one saves nothing. Held while a
    /// sign-in is saved, so that none of those can come in between.
    attempt: Mutex<u64>,
    /// Auth/session epoch and active clone/fetch stop handle (lock order: attempt -> op_state -> known).
    op_state: Mutex<OpState>,
    /// The settings and app-data folders, when they are not the app's: the tests'.
    dirs: Option<(PathBuf, PathBuf)>,
    /// GitHub as the tests make it, in place of the signed-in account's.
    api: Option<Arc<dyn Api>>,
    /// The runners being downloaded, by source: how many bytes of each have come.
    getting: Mutex<HashMap<String, Arc<AtomicU64>>>,
}

impl Default for GitHub {
    fn default() -> Self {
        GitHub::new(Box::new(secret::System), Finder::system())
    }
}

/// The most a program asked here may write: a name, or a line.
const ASK_MOST: u64 = 64 * 1024;

/// Runs a program with fixed arguments and no shell, for at most `at_most`; what it wrote, when it
/// ended well. Uses the exact same allowlisted environment as `runner::process` and `publish::shell`
/// (stripping `GH_TOKEN`/`GITHUB_TOKEN` etc.) so `gh` identity verification and git's
/// `gh auth git-credential` always see the exact same `gh` account.
fn ask(program: &Path, args: &[&str], at_most: Duration) -> Option<String> {
    use std::io::Read;
    use std::sync::mpsc;
    let mut child = Command::new(program)
        .args(args)
        .env_clear()
        .envs(
            crate::runner::process::ENVIRONMENT
                .iter()
                .chain(crate::publish::tools::ENVIRONMENT)
                .filter_map(|name| Some((name, std::env::var_os(name)?))),
        )
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut out = child.stdout.take()?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = vec![];
        let _ = (&mut out).take(ASK_MOST + 1).read_to_end(&mut bytes);
        let _ = tx.send(bytes);
    });
    let start = Instant::now();
    let left = || at_most.saturating_sub(start.elapsed());
    let stop = |child: &mut std::process::Child| {
        let _ = child.kill();
        let _ = child.wait();
    };
    let bytes = match rx.recv_timeout(left()) {
        Ok(b) if b.len() as u64 <= ASK_MOST => b,
        _ => {
            stop(&mut child);
            return None;
        }
    };
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return status
                    .success()
                    .then(|| String::from_utf8_lossy(&bytes).trim().to_owned())
            }
            Ok(None) if !left().is_zero() => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                stop(&mut child);
                return None;
            }
        }
    }
}

/// A GitHub login: what GitHub allows, so nothing else is ever shown as one.
fn login_of(said: &str) -> Option<String> {
    let s = said.trim();
    (!s.is_empty() && s.len() <= 39 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        .then(|| s.to_owned())
}

impl GitHub {
    pub fn new(keychain: Box<dyn Keychain>, finder: Finder) -> GitHub {
        GitHub {
            keychain: Arc::from(keychain),
            known: Mutex::default(),
            finder,
            gh: Mutex::default(),
            attempt: Mutex::new(0),
            op_state: Mutex::default(),
            dirs: None,
            api: None,
            getting: Mutex::default(),
        }
    }

    /// How many bytes of `source`'s runner have come, while it is being downloaded.
    pub fn runner_progress(&self, source: &str) -> Option<u64> {
        let getting = self.getting.lock().unwrap();
        getting.get(source).map(|n| n.load(Ordering::Relaxed))
    }

    /// For the tests of the app's commands: a keychain in memory, no `gh`, and folders of its own.
    pub fn for_tests() -> GitHub {
        let root = std::env::temp_dir().join(format!(
            "flow-editor-github-commands-{}",
            std::process::id()
        ));
        let mut g = GitHub::new(Box::<secret::Memory>::default(), Finder::default());
        g.dirs = Some((root.join("config"), root.join("data")));
        g
    }

    /// The folders the commands use: the tests', or those `app` gives.
    pub fn dirs(
        &self,
        app: impl FnOnce() -> Result<(PathBuf, PathBuf), String>,
    ) -> Result<(PathBuf, PathBuf), String> {
        match &self.dirs {
            Some(d) => Ok(d.clone()),
            None => app(),
        }
    }

    fn gh(&self) -> Option<PathBuf> {
        self.gh
            .lock()
            .unwrap()
            .get_or_insert_with(|| {
                self.finder
                    .find(&[Need::Gh], &|_, _| None)
                    .ok()
                    .map(|t| t.get(Need::Gh).program.clone())
            })
            .clone()
    }

    /// Invalidates cached `gh` detection so newly completed `gh auth login` (or a newly installed
    /// `gh`) is detected on the next status read.
    pub fn refresh_gh(&self) {
        self.known.lock().unwrap().gh_offer = None;
        let mut gh = self.gh.lock().unwrap();
        if matches!(&*gh, Some(None)) {
            *gh = None;
        }
    }

    /// Reads the currently configured `gh` login from `gh`'s local settings (never hits network).
    fn gh_current_local(&self) -> Option<String> {
        self.gh().and_then(|gh| {
            ask(
                &gh,
                &["config", "get", "user", "-h", "github.com"],
                GH_AT_MOST,
            )
            .and_then(|s| login_of(&s))
        })
    }

    /// The account `gh` has on this computer, from its own settings: GitHub is not asked, for
    /// the person has not said yet that the app may use it. An absent login is never cached so
    /// completing `gh auth login` is noticed right away.
    fn gh_offer(&self) -> Option<String> {
        if let Some(Some(known)) = self.known.lock().unwrap().gh_offer.clone() {
            return Some(known);
        }
        let login = self.gh_current_local();
        if login.is_some() {
            self.known.lock().unwrap().gh_offer = Some(login.clone());
        }
        login
    }

    /// Verifies that `gh` is still signed in as the approved `expected` login before any git or
    /// GitHub call runs. Never silently uses another account.
    fn verify_gh(&self, expected: &str, online: bool) -> Result<(), String> {
        self.verify_gh_at(expected, online, None)
    }

    fn verify_gh_at(
        &self,
        expected: &str,
        online: bool,
        epoch: Option<u64>,
    ) -> Result<(), String> {
        let Some(gh) = self.gh() else {
            return Err("the GitHub command-line tool is not on this computer any more".into());
        };
        let note_mismatch = |actual: Option<String>, why: &str| {
            let op = self.op_state.lock().unwrap();
            if epoch.is_some_and(|e| op.epoch != e) {
                return;
            }
            let mut known = self.known.lock().unwrap();
            known.gh_offer = actual.map(Some);
            known.gh_verified_config = None;
            known.problem = Some(why.to_owned());
        };
        if online {
            if let Some(actual) = ask(&gh, &["api", "user", "--jq", ".login"], GH_AT_MOST)
                .and_then(|s| login_of(&s))
            {
                if actual != expected {
                    let why = format!(
                        "the GitHub command-line tool is signed in as {actual} now, not {expected}: approve {actual} or switch gh back to {expected}"
                    );
                    note_mismatch(Some(actual), &why);
                    return Err(why);
                }
                return Ok(());
            }
        }
        let local = ask(
            &gh,
            &["config", "get", "user", "-h", "github.com"],
            GH_AT_MOST,
        )
        .and_then(|s| login_of(&s));
        match local {
            Some(ref actual) if actual != expected => {
                let why = format!(
                    "the GitHub command-line tool is signed in as {actual} now, not {expected}: approve {actual} or switch gh back to {expected}"
                );
                note_mismatch(Some(actual.clone()), &why);
                Err(why)
            }
            None => {
                let why = format!(
                    "the GitHub command-line tool is no longer signed in as {expected}: sign in again"
                );
                note_mismatch(None, &why);
                Err(why)
            }
            _ => Ok(()),
        }
    }

    /// Auth for publishing from the app's own copy (never silently falls back to an unapproved
    /// `gh` login). Captures the auth/session epoch before any I/O and re-verifies it afterwards
    /// so signing out while `verify_gh` is awaiting GitHub never returns stale credentials.
    pub fn publish_auth(&self, config: &Path) -> Result<PublishAuth, String> {
        let my_epoch = self.op_state.lock().unwrap().epoch;
        let s = settings::load(config).unwrap_or_default();
        match settings::sign_in(&s) {
            None => Err("sign in to GitHub before publishing".into()),
            Some((SignedIn::Gh, login)) => {
                self.verify_gh_at(&login, true, Some(my_epoch))?;
                let same_epoch = self.op_state.lock().unwrap().epoch == my_epoch;
                let same_sign_in = settings::sign_in(&settings::load(config).unwrap_or_default())
                    == Some((SignedIn::Gh, login.clone()));
                if !same_epoch || !same_sign_in {
                    return Err("sign in to GitHub before publishing".into());
                }
                Ok(PublishAuth::ApprovedGh { login })
            }
            Some((SignedIn::App, login)) => {
                self.keychain.get()?.ok_or_else(|| {
                    "the sign-in is not in the keychain any more: sign in again".to_owned()
                })?;
                let same_epoch = self.op_state.lock().unwrap().epoch == my_epoch;
                let same_sign_in = settings::sign_in(&settings::load(config).unwrap_or_default())
                    == Some((SignedIn::App, login.clone()));
                if !same_epoch || !same_sign_in {
                    return Err("sign in to GitHub before publishing".into());
                }
                let keychain = self.keychain.clone();
                Ok(PublishAuth::AppToken {
                    login,
                    token: Arc::new(move || {
                        keychain.get()?.ok_or_else(|| {
                            "the sign-in is not in the keychain any more: sign in again".to_owned()
                        })
                    }),
                    api_base: "https://api.github.com".into(),
                })
            }
        }
    }

    /// Cancels any device-code sign-in under way so it never persists credentials or account state.
    pub fn cancel_sign_in(&self) {
        let mut now = self.attempt.lock().unwrap();
        self.end_attempts(&mut now);
    }

    /// The copy, with git and `gh` looked for where this host looks.
    fn copy(&self, data: &Path) -> Copy {
        let mut copy = Copy::new(copy_dir(data), url());
        copy.finder = self.finder.clone();
        copy
    }

    /// Everything the page shows about GitHub. It asks GitHub nothing.
    pub fn status(&self, config: &Path, data: &Path) -> Status {
        let s = settings::load(config).unwrap_or_default();
        let saved = settings::sign_in(&s);
        let mut gh_login = self.gh_offer();
        let mut mismatch_problem: Option<String> = None;
        let account = match saved {
            Some((SignedIn::Gh, expected)) => {
                if self.gh().is_some() {
                    let current = self.gh_current_local();
                    let verified_cfg = self.known.lock().unwrap().gh_verified_config.clone();
                    match current {
                        Some(ref actual) if actual == &expected => Some(Account {
                            login: expected,
                            via: SignedIn::Gh,
                        }),
                        _ if verified_cfg.as_ref() == Some(&current) => Some(Account {
                            login: expected,
                            via: SignedIn::Gh,
                        }),
                        Some(actual) => {
                            let mut known = self.known.lock().unwrap();
                            known.gh_offer = Some(Some(actual.clone()));
                            known.gh_verified_config = None;
                            drop(known);
                            gh_login = Some(actual.clone());
                            mismatch_problem = Some(format!(
                                "the GitHub command-line tool is signed in as {actual} now, not {expected}: approve {actual} or switch gh back to {expected}"
                            ));
                            None
                        }
                        None => {
                            let mut known = self.known.lock().unwrap();
                            known.gh_offer = None;
                            known.gh_verified_config = None;
                            drop(known);
                            gh_login = None;
                            mismatch_problem = Some(format!(
                                "the GitHub command-line tool is no longer signed in as {expected}: sign in again"
                            ));
                            None
                        }
                    }
                } else {
                    Some(Account {
                        login: expected,
                        via: SignedIn::Gh,
                    })
                }
            }
            Some((SignedIn::App, login)) => Some(Account {
                login,
                via: SignedIn::App,
            }),
            None => None,
        };
        let known = self.known.lock().unwrap();
        let copy = self.copy(data);
        let state = if known.copying && account.is_some() {
            CopyState::Copying
        } else if copy.exists() {
            match copy.state() {
                Ok(s) => CopyState::Ready {
                    behind: s.behind,
                    revision: s.revision,
                },
                Err(_) => CopyState::None,
            }
        } else {
            CopyState::None
        };
        Status {
            account,
            gh_login,
            app_sign_in: device::client_id().is_some(),
            repository: repository().to_owned(),
            copy: state,
            reach: known.reach.unwrap_or(Reach::Online),
            place: copy.dir.to_string_lossy().into_owned(),
            problem: mismatch_problem.or_else(|| known.problem.clone()),
            sign_in: known.sign_in.clone(),
        }
    }

    /// Deletes the app's own token, and makes sure it is gone.
    fn forget_token(&self) -> Result<(), String> {
        self.keychain.delete()?;
        match self.keychain.get()? {
            None => Ok(()),
            Some(_) => Err("the sign-in could not be removed from the keychain".into()),
        }
    }

    /// Starts a sign-in of the app's own, ending any under way; its number.
    fn begin_attempt(&self) -> u64 {
        let mut now = self.attempt.lock().unwrap();
        *now += 1;
        self.known.lock().unwrap().sign_in = Some(SignInState {
            attempt: *now,
            state: SignInStep::Waiting,
        });
        *now
    }

    /// Notes how a sign-in ended, unless another took its place meanwhile.
    fn ended(&self, attempt: u64, result: &Result<(), String>) {
        let now = self.attempt.lock().unwrap();
        if *now != attempt {
            return;
        }
        self.known.lock().unwrap().sign_in = Some(SignInState {
            attempt,
            state: match result {
                Ok(()) => SignInStep::Done,
                Err(why) => SignInStep::Failed { why: why.clone() },
            },
        });
    }

    /// Ends the sign-in under way: what it says from now on is not heard.
    fn end_attempts(&self, now: &mut u64) {
        *now += 1;
        self.known.lock().unwrap().sign_in = None;
    }

    /// Puts back the token there was before a change, or says it could not.
    fn put_back(&self, old: Option<&Token>, why: String) -> String {
        let back = match old {
            Some(t) => self.keychain.set(t),
            None => self.keychain.delete(),
        };
        match back {
            Ok(()) => why,
            Err(e) => format!("{why}; and the sign-in from before could not be put back: {e}"),
        }
    }

    fn live(&self, attempt: u64) -> bool {
        *self.attempt.lock().unwrap() == attempt
    }

    /// The person said yes to the `gh` sign-in of the account they were shown, `offered`: only now
    /// is GitHub asked whose it is. When `gh` is signed in as another account by now, nothing is
    /// changed, and the new one is shown to be asked about again. A sign-in of the app's own,
    /// under way or done, ends, and its token is deleted; if the settings cannot be written, it is
    /// put back.
    pub fn sign_in_with_gh(&self, config: &Path, offered: &str) -> Result<(), String> {
        let mut now = self.attempt.lock().unwrap();
        self.end_attempts(&mut now);
        let login = self
            .gh()
            .and_then(|gh| ask(&gh, &["api", "user", "--jq", ".login"], GH_AT_MOST))
            .and_then(|s| login_of(&s))
            .ok_or("nobody is signed in to the GitHub command-line tool on this computer, or GitHub cannot be reached")?;
        if login != offered {
            let mut known = self.known.lock().unwrap();
            if known.gh_verified_config.is_none() {
                known.gh_verified_config = Some(Some(offered.to_owned()));
            }
            known.gh_offer = Some(Some(login.clone()));
            return Err(format!(
                "the GitHub command-line tool is signed in as {login} now, not {offered}: say again whether to use it"
            ));
        }
        let old = self.keychain.get()?;
        self.forget_token()?;
        if let Err(e) = settings::save_sign_in(config, Some((SignedIn::Gh, &login))) {
            return Err(self.put_back(old.as_ref(), e.to_string()));
        }
        {
            let mut op = self.op_state.lock().unwrap();
            op.epoch += 1;
            let mut known = self.known.lock().unwrap();
            known.gh_offer = Some(Some(login));
            known.problem = None;
        }
        Ok(())
    }

    /// The app's own sign-in, approved: the token goes to the keychain, and never anywhere else.
    /// Nothing is saved when another sign-in, or a sign-out, came meanwhile; and the keychain is
    /// put back when the settings cannot be written.
    pub fn signed_in_with_app(
        &self,
        config: &Path,
        attempt: u64,
        token: Token,
        login: String,
    ) -> Result<(), String> {
        let now = self.attempt.lock().unwrap();
        if *now != attempt {
            return Err("another sign-in, or a sign-out, took its place".into());
        }
        let old = self.keychain.get()?;
        self.keychain.set(&token)?;
        if let Err(e) = settings::save_sign_in(config, Some((SignedIn::App, &login))) {
            return Err(self.put_back(old.as_ref(), e.to_string()));
        }
        self.op_state.lock().unwrap().epoch += 1;
        drop(now);
        Ok(())
    }

    /// Signs out: any sign-in or clone/fetch under way ends, the app's own token is deleted from
    /// the keychain (and is checked to be gone), and the settings forget the account. `gh` is left
    /// signed in, for that sign-in is the person's.
    pub fn sign_out(&self, config: &Path) -> Result<(), String> {
        let mut now = self.attempt.lock().unwrap();
        self.end_attempts(&mut now);
        let prev = {
            let mut op = self.op_state.lock().unwrap();
            op.epoch += 1;
            let prev = op.active.take();
            let mut known = self.known.lock().unwrap();
            known.copying = false;
            known.gh_verified_config = None;
            known.problem = None;
            prev
        };
        if let Some(stop) = prev {
            stop.abort();
        }
        let old = self.keychain.get()?;
        self.forget_token()?;
        if let Err(e) = settings::save_sign_in(config, None) {
            return Err(self.put_back(old.as_ref(), e.to_string()));
        }
        Ok(())
    }

    /// Makes the copy when there is none, or asks GitHub for its changes. The copy stays readable
    /// whatever happens; a failure is kept for the page to say.
    pub fn check(&self, config: &Path, data: &Path) -> Result<(), String> {
        let my_epoch = self.op_state.lock().unwrap().epoch;
        let saved = settings::sign_in(&settings::load(config).unwrap_or_default());
        let auth = match saved {
            Some((SignedIn::Gh, expected)) => {
                self.verify_gh_at(&expected, true, Some(my_epoch))?;
                Auth::Gh
            }
            Some((SignedIn::App, _)) => {
                // The helper reads it itself; here it is only looked for.
                self.keychain.get()?.ok_or(
                    "the sign-in is not in the keychain any more: sign in again".to_owned(),
                )?;
                Auth::App
            }
            None => return Err("sign in to GitHub first".into()),
        };
        let copy = self.copy(data);
        let made = copy.exists();
        let stop = Arc::new(Stop::default());
        {
            let mut op = self.op_state.lock().unwrap();
            if op.epoch != my_epoch {
                return Err("it was stopped".into());
            }
            op.active = Some(stop.clone());
            if !made {
                self.known.lock().unwrap().copying = true;
            }
        }
        let done = if made {
            copy.fetch_with(&auth, stop.clone())
        } else {
            copy.clone_from_with(&auth, stop.clone())
        };
        let mut op = self.op_state.lock().unwrap();
        if op.active.as_ref().is_some_and(|s| Arc::ptr_eq(s, &stop)) {
            op.active = None;
        }
        if op.epoch != my_epoch || stop.asked() {
            return Err("it was stopped".into());
        }
        let mut known = self.known.lock().unwrap();
        known.copying = false;
        match done {
            Ok(()) => {
                known.reach = Some(Reach::Online);
                known.problem = None;
                Ok(())
            }
            Err(f) => {
                known.reach = Some(f.reach);
                let why = match f.reach {
                    Reach::Offline => "GitHub cannot be reached".to_owned(),
                    Reach::NoAccess => format!("this account cannot open {}", repository()),
                    Reach::Online => f.why,
                };
                known.problem = Some(why.clone());
                Err(why)
            }
        }
    }

    /// Takes the changes fetched last.
    pub fn update(&self, data: &Path) -> Result<(), String> {
        self.copy(data).update().map(drop).map_err(|f| f.why)
    }

    /// GitHub, as the signed-in account sees it: through `gh`, or with the app's token.
    fn api(&self, config: &Path) -> Result<Arc<dyn Api>, String> {
        if let Some(api) = &self.api {
            return Ok(api.clone());
        }
        match settings::sign_in(&settings::load(config).unwrap_or_default()) {
            Some((SignedIn::Gh, expected)) => {
                self.verify_gh(&expected, true)?;
                Ok(Arc::new(tools::GhApi(
                    self.gh()
                        .ok_or("the GitHub command-line tool is not on this computer any more")?,
                )))
            }
            Some((SignedIn::App, _)) => Ok(Arc::new(tools::TokenApi::new(self.keychain.get()?.ok_or(
                "the sign-in is not in the keychain any more: sign in again".to_owned(),
            )?))),
            None => Err("sign in to GitHub first".into()),
        }
    }

    /// Each source's tooling as the copy's `flows.json` names it; none before there is a copy.
    fn tooling(&self, data: &Path) -> BTreeMap<&'static str, Result<Option<Tooling>, String>> {
        let Ok(text) = std::fs::read_to_string(copy_dir(data).join("flows.json")) else {
            return BTreeMap::new();
        };
        match tools::tooling_of(&text) {
            Ok(named) => named,
            Err(why) => tools::SOURCES
                .iter()
                .map(|&s| (s, Err(why.clone())))
                .collect(),
        }
    }

    /// What the last try said, when it left nothing kept: whether something is kept is never
    /// remembered, but found out each time.
    fn remember(&self, source: &str, what: &'static str, t: &Tooling, state: FetchedState) {
        let key = Self::key(source, what, t);
        let mut known = self.known.lock().unwrap();
        if matches!(state, FetchedState::Kept { .. }) {
            known.tools.remove(&key);
        } else {
            known.tools.insert(key, state);
        }
    }

    fn key(source: &str, what: &'static str, t: &Tooling) -> ToolKey {
        (
            source.to_owned(),
            what,
            t.repository.clone(),
            t.commit.clone(),
        )
    }

    /// Each source's rules and runner, as the page lists them. It asks GitHub nothing.
    pub fn tools(&self, data: &Path) -> Vec<Fetched> {
        let root = tooling_dir(data);
        let mut known = self.known.lock().unwrap();
        if !std::mem::replace(&mut known.tidied, true) {
            tools::tidy(&root);
        }
        let mut list = vec![];
        for (source, named) in self.tooling(data) {
            for what in ["rules", "runner"] {
                let (from, version, state) = match &named {
                    Err(why) => (
                        None,
                        None,
                        FetchedState::Failed {
                            why: why.clone(),
                            detail: None,
                        },
                    ),
                    Ok(None) => (
                        None,
                        None,
                        FetchedState::Unpublished {
                            why: "the flows do not name it yet".into(),
                        },
                    ),
                    Ok(Some(t)) => {
                        let key = Self::key(source, what, t);
                        let kept = match what {
                            "rules" => tools::kept_rules(&root, source, t).map(|r| r.sha256),
                            _ if known.broken.contains_key(&key) => None,
                            _ => tools::kept_runner(&root, source, t, false).map(|(_, sha)| sha),
                        };
                        let state = match kept {
                            Some(sha256) => FetchedState::Kept { sha256 },
                            None if what == "runner" && tools::system().is_none() => {
                                FetchedState::Unpublished {
                                    why: "there is none for this computer".into(),
                                }
                            }
                            None => match known.tools.get(&key) {
                                Some(state) => state.clone(),
                                None => match known.broken.get(&key) {
                                    Some(why) => FetchedState::Failed {
                                        why: "was changed on this computer".into(),
                                        detail: Some(why.clone()),
                                    },
                                    None => FetchedState::Unknown,
                                },
                            },
                        };
                        (Some(t.repository.clone()), Some(t.commit.clone()), state)
                    }
                };
                list.push(Fetched {
                    source: source.to_owned(),
                    what: what.to_owned(),
                    from,
                    version,
                    state,
                });
            }
        }
        list
    }

    /// Fetches each source's rules, and finds out whether its runner is published and how big it
    /// is, without downloading it. What is not published yet is no failure.
    pub fn check_tools(&self, config: &Path, data: &Path) -> Result<Vec<Fetched>, String> {
        let api = self.api(config)?;
        let root = tooling_dir(data);
        for (source, named) in self.tooling(data) {
            let Ok(Some(t)) = named else { continue };
            let rules = match tools::fetch_rules(api.as_ref(), &root, source, &t) {
                Ok(rules) => FetchedState::Kept {
                    sha256: rules.sha256,
                },
                Err(f) => f.into(),
            };
            self.remember(source, "rules", &t, rules);
            // Every file is checked: one found changed is taken out of use and offered again. One
            // that cannot be read now is left as it is.
            let check = tools::checked(&root, source, &t);
            self.note_check(source, &t, &check);
            let offer = matches!(
                check,
                Err(tools::NotLaunchable::Absent | tools::NotLaunchable::Changed { .. })
            );
            if let (true, Some(system)) = (offer, tools::system()) {
                let runner = match tools::release(api.as_ref(), &t, system) {
                    Ok(r) => FetchedState::Available {
                        asset: r.archive.id,
                        size: r.archive.size,
                    },
                    Err(f) => f.into(),
                };
                self.remember(source, "runner", &t, runner);
            }
        }
        Ok(self.tools(data))
    }

    /// Downloads `source`'s runner, when a run needs it: the one the person was shown, from
    /// `repository` at `commit`, as `asset` of `size` bytes. If the flows or the release say
    /// otherwise now, nothing is downloaded, and the page is told what there is now.
    pub fn get_runner(
        &self,
        config: &Path,
        data: &Path,
        flows: Option<&Path>,
        source: &str,
        shown: &Shown,
    ) -> Result<Vec<Fetched>, String> {
        let t = match named_in(flows, source) {
            Ok(Some(t)) => t,
            Ok(None) => return Err(format!("the flows name no runner for {source}")),
            Err(Launch::Unreadable {
                why,
                detail: Some(detail),
            }) => return Err(format!("{why}: {detail}")),
            Err(Launch::Unreadable { why, detail: None }) => return Err(why),
            Err(_) => return Err("there are no flows: sign in with GitHub to get them".into()),
        };
        if t.repository != shown.repository || t.commit != shown.commit {
            return Err("the flows name another runner now: check again".into());
        }
        let system = tools::system().ok_or("there is no runner for this computer")?;
        let api = self.api(config)?;
        let asset = tools::Asset {
            id: shown.asset,
            name: format!("{}.tar.gz", tools::folder_of(system)),
            size: shown.size,
        };
        let root = tooling_dir(data);
        let seen = Arc::new(AtomicU64::new(0));
        self.getting
            .lock()
            .unwrap()
            .insert(source.to_owned(), seen.clone());
        let fetched = tools::fetch_runner_seen(
            api.as_ref(),
            &root,
            source,
            &t,
            system,
            &asset,
            &tools::LIMITS,
            Some(seen),
        );
        self.getting.lock().unwrap().remove(source);
        match fetched {
            Ok(_) => {
                let key = Self::key(source, "runner", &t);
                let mut known = self.known.lock().unwrap();
                known.tools.remove(&key);
                known.broken.remove(&key);
                drop(known);
                Ok(self.tools(data))
            }
            Err(f) => {
                let why = f.why().to_owned();
                let state = match tools::release(api.as_ref(), &t, system) {
                    // What there is now, to be shown before it is asked for again.
                    Ok(r) if r.archive != asset => FetchedState::Available {
                        asset: r.archive.id,
                        size: r.archive.size,
                    },
                    _ => f.into(),
                };
                self.remember(source, "runner", &t, state);
                Err(why)
            }
        }
    }

    /// `source`'s rules, for the version the flows name, read back and checked.
    pub fn rules(&self, data: &Path, source: &str) -> Option<Vec<flows::ContractFile>> {
        let t = self.tooling(data).remove(source)?.ok()??;
        tools::kept_rules(&tooling_dir(data), source, &t).map(|r| r.files)
    }

    /// `source`'s runner, for the version the flows name, with every file checked, as it is to be
    /// launched: the Brain runner client is to call this before every launch, and hold what it
    /// gives until the run ends, so that the version is not removed under it. (`runner.rs` starts
    /// the runner from a folder the person chose; this is where it takes this one instead.) One
    /// found changed is taken out of use, and the page offers it again. See
    /// [`tools::launchable`] for what this check can and cannot find.
    pub fn runner(&self, data: &Path, flows: Option<&Path>, source: &str) -> Option<RunnerLease> {
        let t = named_in(flows, source).ok()??;
        let root = tooling_dir(data);
        {
            let mut known = self.known.lock().unwrap();
            if !std::mem::replace(&mut known.tidied, true) {
                tools::tidy(&root);
            }
        }
        let check = tools::launch_check(&root, source, &t);
        self.note_check(source, &t, &check);
        check
            .ok()
            .map(|(program, lease)| RunnerLease { program, lease })
    }

    /// `source`'s runner as a run finds it: kept, or what getting it takes. See [`Ask`] for what is
    /// checked and asked each time.
    pub fn launch(
        &self,
        config: &Path,
        data: &Path,
        flows: Option<&Path>,
        source: &str,
        ask: Ask,
    ) -> Launch {
        let t = match named_in(flows, source) {
            Ok(None) => return Launch::NoneNamed,
            Err(launch) => return launch,
            Ok(Some(t)) => t,
        };
        let root = tooling_dir(data);
        match ask {
            Ask::Named => return Launch::NotKept,
            Ask::Start => {
                return match self.runner(data, flows, source) {
                    Some(RunnerLease { program, lease }) => Launch::Kept {
                        program,
                        lease: Some(lease),
                    },
                    None => Launch::NotKept,
                }
            }
            Ask::Status => {}
        }
        let key = Self::key(source, "runner", &t);
        let broken = self.known.lock().unwrap().broken.contains_key(&key);
        if let (false, Some((program, _))) = (broken, tools::kept_runner(&root, source, &t, false))
        {
            return Launch::Kept {
                program,
                lease: None,
            };
        }
        let Some(system) = tools::system() else {
            return Launch::NotAvailable("there is none for this computer".into());
        };
        let api = match self.api(config) {
            Ok(api) => api,
            Err(why) => return Launch::Failed { why, detail: None },
        };
        match tools::release(api.as_ref(), &t, system) {
            Ok(r) => {
                let state = FetchedState::Available {
                    asset: r.archive.id,
                    size: r.archive.size,
                };
                self.remember(source, "runner", &t, state);
                Launch::Get(Shown {
                    repository: t.repository.clone(),
                    commit: t.commit.clone(),
                    asset: r.archive.id,
                    size: r.archive.size,
                })
            }
            Err(tools::Failure::Offline) => Launch::Offline,
            Err(tools::Failure::Unpublished(why)) => Launch::NotAvailable(why),
            Err(tools::Failure::Failed { why, detail }) => Launch::Failed { why, detail },
        }
    }

    /// Keeps a runner found changed from being shown as kept, until it is whole again.
    fn note_check<T>(&self, source: &str, t: &Tooling, check: &Result<T, tools::NotLaunchable>) {
        let key = Self::key(source, "runner", t);
        let mut known = self.known.lock().unwrap();
        match check {
            Ok(_) => {
                known.broken.remove(&key);
            }
            Err(tools::NotLaunchable::Changed { why, .. }) => {
                known.broken.insert(key, why.clone());
            }
            Err(_) => {}
        }
    }
}

/// A runner checked for a launch, and its version held until this is dropped.
#[derive(Debug)]
pub struct RunnerLease {
    pub program: PathBuf,
    pub lease: tools::Lease,
}

/// How much a run's look for its runner checks and asks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ask {
    /// Only whether the flows name one: nothing is read or asked.
    Named,
    /// For the page: the kept one by its files' names and sizes; when none is kept, GitHub is
    /// asked what getting it takes.
    Status,
    /// For a start: every file of the kept one checked, and its version held for the run. GitHub
    /// is asked nothing.
    Start,
}

/// A source's runner as a run finds it.
#[derive(Debug)]
pub enum Launch {
    /// There are no flows to name one: none chosen, and no copy of them yet.
    NoFlows,
    /// The flows' flows.json cannot be read, or names it in a way this editor cannot read.
    Unreadable { why: String, detail: Option<String> },
    /// The flows name none.
    NoneNamed,
    /// Kept: its program, and for a start the lease that holds its version until the run ends.
    Kept {
        program: PathBuf,
        lease: Option<tools::Lease>,
    },
    /// Not kept, and GitHub was not asked.
    NotKept,
    /// Not kept, and published: what to download, as the page shows it.
    Get(Shown),
    /// Not kept, and GitHub cannot be reached.
    Offline,
    /// Not kept, and there is none of this version for this computer, as said.
    NotAvailable(String),
    /// Not kept, and asking about it failed.
    Failed { why: String, detail: Option<String> },
}

/// The runner the page showed, which it asks for.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    pub repository: String,
    pub commit: String,
    pub asset: u64,
    pub size: u64,
}

/// Where each source's rules and runners are kept.
pub fn tooling_dir(data: &Path) -> PathBuf {
    data.join("tooling")
}

/// Runs as git's credential helper for the flows repository (see `copy::HELPER_ARG`).
pub fn helper(op: Option<&str>) -> i32 {
    copy::run_helper(op, &url())
}

/// Runs as git's credential helper for either the flows repository or an explicitly scoped
/// GitHub repository (`--repo owner/name`).
pub fn helper_args(args: &[&str]) -> i32 {
    copy::run_helper_args(args, &url())
}

/// The flows the editor works from, whose flows.json names each source's runner: the folder a
/// developer chose, else the app's own copy once there is one.
pub fn flows_of(data: &Path, chosen: Option<&Path>) -> Option<PathBuf> {
    match chosen {
        Some(chosen) => Some(chosen.to_owned()),
        None => Some(copy_dir(data)).filter(|copy| copy.is_dir()),
    }
}

/// What the flows.json of `flows` names of `source`'s tooling: none, or why that is not known.
fn named_in(flows: Option<&Path>, source: &str) -> Result<Option<Tooling>, Launch> {
    let flows = flows.ok_or(Launch::NoFlows)?;
    let unreadable = |detail: String| Launch::Unreadable {
        why: "the flows' flows.json cannot be read".into(),
        detail: Some(detail),
    };
    let text = match std::fs::read_to_string(flows.join("flows.json")) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(Launch::Unreadable {
                why: "there is no flows.json in the flows".into(),
                detail: None,
            })
        }
        Err(e) => return Err(unreadable(e.to_string())),
    };
    match tools::tooling_of(&text).map_err(unreadable)?.remove(source) {
        None => Ok(None),
        Some(Ok(named)) => Ok(named),
        Some(Err(why)) => Err(Launch::Unreadable {
            why: "the flows' flows.json names it in a way this editor cannot read".into(),
            detail: Some(why),
        }),
    }
}

/// The copy's folder in the app-data folder.
pub fn copy_dir(data: &Path) -> PathBuf {
    data.join("flows")
}

/// Where the flows repository is fetched from.
pub fn url() -> String {
    format!("https://github.com/{}.git", repository())
}

/// A sign-in under way: the page is given the code and the sign-in's number, and a thread asks
/// GitHub until it ends, is replaced, or the person signs out. How it ends is in the status, under
/// its number.
pub fn start_sign_in(github: Arc<GitHub>, config: PathBuf) -> Result<SignInStarted, String> {
    let id = device::client_id().ok_or_else(|| {
        "this build has no GitHub app to sign in with: use the GitHub command-line tool".to_owned()
    })?;
    let attempt = github.begin_attempt();
    let started = device::start(id);
    // A code that comes after another sign-in began is not shown.
    if !github.live(attempt) {
        return Err("another sign-in, or a sign-out, took its place".into());
    }
    let started = match started {
        Ok(s) => s,
        Err(why) => {
            github.ended(attempt, &Err(why.clone()));
            return Err(why);
        }
    };
    let shown = SignInStarted {
        attempt,
        code: started.shown.code.clone(),
        url: started.shown.url.clone(),
    };
    std::thread::spawn(move || {
        let approved = device::wait_for(
            started.interval,
            started.expires_in,
            &mut || device::poll(id, &started),
            &mut std::thread::sleep,
            &Instant::now,
            &|| github.live(attempt),
        );
        let result = approved.and_then(|token| {
            // Signed in only once GitHub said whose the token is.
            let login = (0..3).find_map(|_| app_login(&token)).ok_or(
                "GitHub approved the sign-in, but did not say whose it is: sign in again"
                    .to_owned(),
            )?;
            github.signed_in_with_app(&config, attempt, token, login)
        });
        github.ended(attempt, &result);
    });
    Ok(shown)
}

/// The name of the account a token is for.
fn app_login(token: &Token) -> Option<String> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(20)))
        .build()
        .into();
    let mut answer = agent
        .get("https://api.github.com/user")
        .header("Accept", "application/vnd.github+json")
        .header("Authorization", &format!("Bearer {}", token.reveal()))
        .header("User-Agent", "tamma-flow-editor")
        .call()
        .ok()?;
    let user: serde_json::Value = answer.body_mut().read_json().ok()?;
    login_of(user.get("login")?.as_str()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::publish::tools::Tool;
    use serde_json::json;
    use std::collections::HashMap;

    fn dirs(name: &str) -> (PathBuf, PathBuf) {
        let root =
            std::env::temp_dir().join(format!("flow-editor-github-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        (root.join("config"), root.join("data"))
    }

    /// No `gh` at all, and no keychain but memory.
    fn nobody() -> GitHub {
        let finder = Finder {
            dirs: vec![],
            given: HashMap::new(),
        };
        GitHub::new(Box::<secret::Memory>::default(), finder)
    }

    /// A made-up `gh` that notes every call it gets, and says it is signed in as sample-owner.
    #[cfg(unix)]
    fn fake_gh(root: &Path) -> (GitHub, PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let log = root.join("gh-calls");
        let gh = root.join("gh");
        std::fs::write(
            &gh,
            format!(
                "#!/bin/sh\necho \"$*\" >> '{}'\necho sample-owner\n",
                log.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut given = HashMap::new();
        given.insert(
            Need::Gh,
            Tool {
                program: gh,
                first: vec![],
            },
        );
        let finder = Finder {
            dirs: vec![],
            given,
        };
        (GitHub::new(Box::<secret::Memory>::default(), finder), log)
    }

    /// A keychain whose writes fail, or whose deletes do nothing.
    struct Broken {
        set_fails: bool,
        kept: Mutex<Option<String>>,
    }

    impl Keychain for Broken {
        fn get(&self) -> Result<Option<Token>, String> {
            Ok(self.kept.lock().unwrap().clone().and_then(Token::new))
        }
        fn set(&self, t: &Token) -> Result<(), String> {
            if self.set_fails {
                return Err("the keychain refused it".into());
            }
            *self.kept.lock().unwrap() = Some(t.reveal().to_owned());
            Ok(())
        }
        fn delete(&self) -> Result<(), String> {
            Ok(())
        }
    }

    fn token(text: &str) -> Token {
        Token::new(text.into()).unwrap()
    }

    #[test]
    fn logins_are_only_what_github_allows() {
        assert_eq!(login_of("sample-owner\n").as_deref(), Some("sample-owner"));
        assert_eq!(login_of(""), None);
        assert_eq!(login_of("gho_not a login"), None);
        assert_eq!(login_of(&"a".repeat(40)), None);
    }

    #[test]
    fn the_first_start_is_signed_out_with_no_copy() {
        let (config, data) = dirs("first");
        let s = nobody().status(&config, &data);
        assert_eq!(s.account, None);
        assert_eq!(s.gh_login, None);
        assert_eq!(s.copy, CopyState::None);
        assert_eq!(s.reach, Reach::Online);
        assert_eq!(s.repository, repository());
        assert!(s.place.ends_with("flows"));
    }

    #[cfg(unix)]
    #[test]
    fn gh_is_offered_without_asking_github_and_asked_only_after_yes() {
        let (config, data) = dirs("gh");
        let (g, log) = fake_gh(config.parent().unwrap());
        let s = g.status(&config, &data);
        assert_eq!(s.gh_login.as_deref(), Some("sample-owner"));
        assert_eq!(s.account, None, "offered, not used");
        let calls = std::fs::read_to_string(&log).unwrap();
        assert_eq!(
            calls, "config get user -h github.com\n",
            "GitHub was asked: {calls}"
        );

        g.sign_in_with_gh(&config, "sample-owner").unwrap();
        let calls = std::fs::read_to_string(&log).unwrap();
        assert!(calls.ends_with("api user --jq .login\n"), "{calls}");
        assert_eq!(
            g.status(&config, &data).account,
            Some(Account {
                login: "sample-owner".into(),
                via: SignedIn::Gh
            })
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_yes_holds_only_for_the_account_shown() {
        use std::os::unix::fs::PermissionsExt;
        let (config, data) = dirs("gh-other");
        let (g, _) = fake_gh(config.parent().unwrap());
        // gh's settings say sample-a; GitHub says sample-b is signed in now.
        let gh = config.parent().unwrap().join("gh");
        std::fs::write(
            &gh,
            "#!/bin/sh\ncase \"$1\" in config) echo sample-a;; *) echo sample-b;; esac\n",
        )
        .unwrap();
        std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            g.status(&config, &data).gh_login.as_deref(),
            Some("sample-a")
        );
        let e = g.sign_in_with_gh(&config, "sample-a").unwrap_err();
        assert!(e.contains("sample-b"), "{e}");
        let s = g.status(&config, &data);
        assert_eq!(s.account, None);
        assert_eq!(
            s.gh_login.as_deref(),
            Some("sample-b"),
            "the new one is shown"
        );
        g.sign_in_with_gh(&config, "sample-b").unwrap();
        assert_eq!(g.status(&config, &data).account.unwrap().login, "sample-b");
    }

    #[test]
    fn what_a_replaced_sign_in_says_is_not_heard() {
        let (config, data) = dirs("replaced");
        let g = nobody();
        let first = g.begin_attempt();
        let second = g.begin_attempt();
        g.ended(first, &Err("sample-old".into()));
        assert_eq!(
            g.status(&config, &data).sign_in,
            Some(SignInState {
                attempt: second,
                state: SignInStep::Waiting
            })
        );
        g.sign_out(&config).unwrap();
        g.ended(second, &Ok(()));
        assert_eq!(g.status(&config, &data).sign_in, None);
    }

    #[cfg(unix)]
    #[test]
    fn the_gh_sign_in_deletes_the_app_token_it_replaces() {
        let (config, _) = dirs("gh-replaces");
        let (g, _) = fake_gh(config.parent().unwrap());
        let a = g.begin_attempt();
        g.signed_in_with_app(&config, a, token("sample-secret"), "sample-owner".into())
            .unwrap();
        g.sign_in_with_gh(&config, "sample-owner").unwrap();
        assert!(g.keychain.get().unwrap().is_none());
    }

    #[test]
    fn the_app_sign_in_keeps_its_token_in_the_keychain_alone() {
        let (config, data) = dirs("app");
        let g = nobody();
        let a = g.begin_attempt();
        g.signed_in_with_app(
            &config,
            a,
            token("sample-secret-token"),
            "sample-owner".into(),
        )
        .unwrap();
        assert_eq!(
            g.keychain.get().unwrap().unwrap().reveal(),
            "sample-secret-token"
        );
        let kept = std::fs::read_to_string(config.join("settings.json")).unwrap();
        assert!(!kept.contains("sample-secret"), "{kept}");
        let s = g.status(&config, &data);
        assert!(!serde_json::to_string(&s).unwrap().contains("sample-secret"));
        assert_eq!(
            s.account,
            Some(Account {
                login: "sample-owner".into(),
                via: SignedIn::App
            })
        );
        g.sign_out(&config).unwrap();
        assert!(g.keychain.get().unwrap().is_none());
        assert_eq!(g.status(&config, &data).account, None);
    }

    #[cfg(unix)]
    #[test]
    fn gh_account_switch_is_not_silently_used() {
        use std::os::unix::fs::PermissionsExt;
        let (config, data) = dirs("gh-switched");
        let (g, _) = fake_gh(config.parent().unwrap());
        let gh = config.parent().unwrap().join("gh");
        // First signed in as sample-a.
        std::fs::write(&gh, "#!/bin/sh\necho sample-a\n").unwrap();
        std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();
        g.sign_in_with_gh(&config, "sample-a").unwrap();
        assert_eq!(g.status(&config, &data).account.unwrap().login, "sample-a");

        // Now gh switches to sample-b without approval in the app.
        std::fs::write(&gh, "#!/bin/sh\necho sample-b\n").unwrap();
        std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();
        let st = g.status(&config, &data);
        assert_eq!(st.account, None, "must not display sample-a as signed in");
        assert_eq!(st.gh_login.as_deref(), Some("sample-b"));
        assert!(
            st.problem
                .as_deref()
                .is_some_and(|p| p.contains("sample-b") && p.contains("sample-a")),
            "{:?}",
            st.problem
        );
        let e = g.check(&config, &data).unwrap_err();
        assert!(e.contains("sample-b") && e.contains("sample-a"), "{e}");
        let e = g.publish_auth(&config).err().unwrap();
        assert!(e.contains("sample-b") && e.contains("sample-a"), "{e}");
    }

    #[cfg(unix)]
    #[test]
    fn refresh_gh_detects_newly_completed_gh_login() {
        use std::os::unix::fs::PermissionsExt;
        let (config, data) = dirs("gh-refresh");
        let (g, _) = fake_gh(config.parent().unwrap());
        let gh = config.parent().unwrap().join("gh");
        // Initially not signed in to gh.
        std::fs::write(&gh, "#!/bin/sh\nexit 1\n").unwrap();
        std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(g.status(&config, &data).gh_login, None);

        // User completes `gh auth login`.
        std::fs::write(&gh, "#!/bin/sh\necho fresh-owner\n").unwrap();
        std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();
        g.refresh_gh();
        assert_eq!(
            g.status(&config, &data).gh_login.as_deref(),
            Some("fresh-owner")
        );
    }

    #[test]
    fn sign_out_aborts_active_clone_and_clears_copying_state() {
        let (config, data) = dirs("signout-clone");
        let g = nobody();
        let a = g.begin_attempt();
        g.signed_in_with_app(&config, a, token("sample-tok"), "sample-owner".into())
            .unwrap();
        let stop = Arc::new(Stop::default());
        g.op_state.lock().unwrap().active = Some(stop.clone());
        g.known.lock().unwrap().copying = true;
        assert_eq!(g.status(&config, &data).copy, CopyState::Copying);

        g.sign_out(&config).unwrap();
        assert!(stop.asked(), "active clone/fetch must be aborted");
        let st = g.status(&config, &data);
        assert_eq!(st.account, None);
        assert_eq!(st.copy, CopyState::None);
    }

    #[test]
    fn cancel_sign_in_prevents_late_app_sign_in_from_saving_credentials() {
        let (config, data) = dirs("cancel-dev");
        let g = nobody();
        let a = g.begin_attempt();
        g.cancel_sign_in();
        assert!(g
            .signed_in_with_app(&config, a, token("sample-secret"), "sample-owner".into())
            .is_err());
        assert!(g.keychain.get().unwrap().is_none());
        let st = g.status(&config, &data);
        assert_eq!(st.account, None);
        assert_eq!(st.sign_in, None);
    }

    #[test]
    fn publish_auth_refuses_signed_out_and_supports_app_token() {
        let (config, _) = dirs("pub-auth");
        let g = nobody();
        assert!(g.publish_auth(&config).is_err());
        let a = g.begin_attempt();
        g.signed_in_with_app(&config, a, token("sample-tok"), "device-owner".into())
            .unwrap();
        match g.publish_auth(&config).unwrap() {
            PublishAuth::AppToken { login, token, .. } => {
                assert_eq!(login, "device-owner");
                assert_eq!(token().unwrap().reveal(), "sample-tok");
            }
            _ => panic!("expected AppToken"),
        }
    }

    #[test]
    fn a_sign_in_that_ends_after_a_sign_out_saves_nothing() {
        let (config, data) = dirs("late");
        let g = nobody();
        let a = g.begin_attempt();
        g.sign_out(&config).unwrap();
        assert!(g
            .signed_in_with_app(&config, a, token("sample-secret"), "sample-owner".into())
            .is_err());
        assert!(g.keychain.get().unwrap().is_none());
        assert_eq!(g.status(&config, &data).account, None);
    }

    #[test]
    fn of_two_sign_ins_only_the_newest_is_saved() {
        let (config, data) = dirs("two");
        let g = nobody();
        let first = g.begin_attempt();
        let second = g.begin_attempt();
        g.signed_in_with_app(&config, second, token("sample-new"), "sample-new".into())
            .unwrap();
        assert!(g
            .signed_in_with_app(&config, first, token("sample-old"), "sample-old".into())
            .is_err());
        assert_eq!(g.keychain.get().unwrap().unwrap().reveal(), "sample-new");
        assert_eq!(
            g.status(&config, &data).account.unwrap().login,
            "sample-new"
        );
    }

    #[test]
    fn a_keychain_that_refuses_leaves_the_person_signed_out() {
        let (config, data) = dirs("refused");
        let finder = Finder::default();
        let g = GitHub::new(
            Box::new(Broken {
                set_fails: true,
                kept: Mutex::default(),
            }),
            finder,
        );
        let a = g.begin_attempt();
        assert!(g
            .signed_in_with_app(&config, a, token("sample-secret"), "sample-owner".into())
            .is_err());
        assert_eq!(g.status(&config, &data).account, None);
    }

    #[test]
    fn signing_out_fails_when_the_token_is_still_in_the_keychain() {
        let (config, data) = dirs("kept");
        let g = GitHub::new(
            Box::new(Broken {
                set_fails: false,
                kept: Mutex::default(),
            }),
            Finder::default(),
        );
        let a = g.begin_attempt();
        g.signed_in_with_app(&config, a, token("sample-secret"), "sample-owner".into())
            .unwrap();
        let e = g.sign_out(&config).unwrap_err();
        assert!(e.contains("could not be removed"), "{e}");
        assert!(
            g.status(&config, &data).account.is_some(),
            "not said to be signed out"
        );
    }

    /// Settings that can be read and not written: the file written aside is a folder.
    fn unwritable(config: &Path) {
        std::fs::create_dir_all(config.join("settings.json.next")).unwrap();
    }

    fn writable(config: &Path) {
        std::fs::remove_dir(config.join("settings.json.next")).unwrap();
    }

    #[test]
    fn a_switch_of_account_that_fails_keeps_the_old_sign_in() {
        let (config, data) = dirs("switch");
        let g = nobody();
        let a = g.begin_attempt();
        g.signed_in_with_app(&config, a, token("sample-a"), "sample-a".into())
            .unwrap();
        unwritable(&config);
        let b = g.begin_attempt();
        assert!(g
            .signed_in_with_app(&config, b, token("sample-b"), "sample-b".into())
            .is_err());
        assert_eq!(g.keychain.get().unwrap().unwrap().reveal(), "sample-a");
        assert_eq!(g.status(&config, &data).account.unwrap().login, "sample-a");
        writable(&config);
    }

    #[test]
    fn a_sign_out_that_fails_keeps_the_sign_in() {
        let (config, data) = dirs("out-fails");
        let g = nobody();
        let a = g.begin_attempt();
        g.signed_in_with_app(&config, a, token("sample-a"), "sample-a".into())
            .unwrap();
        unwritable(&config);
        assert!(g.sign_out(&config).is_err());
        assert_eq!(g.keychain.get().unwrap().unwrap().reveal(), "sample-a");
        assert_eq!(g.status(&config, &data).account.unwrap().login, "sample-a");
        writable(&config);
    }

    #[cfg(unix)]
    #[test]
    fn a_switch_to_gh_that_fails_keeps_the_app_sign_in() {
        let (config, data) = dirs("gh-fails");
        let (g, _) = fake_gh(config.parent().unwrap());
        let a = g.begin_attempt();
        g.signed_in_with_app(&config, a, token("sample-a"), "sample-a".into())
            .unwrap();
        unwritable(&config);
        assert!(g.sign_in_with_gh(&config, "sample-owner").is_err());
        assert_eq!(g.keychain.get().unwrap().unwrap().reveal(), "sample-a");
        assert_eq!(g.status(&config, &data).account.unwrap().via, SignedIn::App);
        writable(&config);
    }

    #[cfg(unix)]
    #[test]
    fn a_program_that_writes_too_much_is_stopped_at_once() {
        use std::os::unix::fs::PermissionsExt;
        let (config, _) = dirs("loud");
        let loud = config.parent().unwrap().join("loud");
        std::fs::write(&loud, "#!/bin/sh\nhead -c 4000000 /dev/zero\nsleep 30\n").unwrap();
        std::fs::set_permissions(&loud, std::fs::Permissions::from_mode(0o755)).unwrap();
        let start = Instant::now();
        assert_eq!(ask(&loud, &[], Duration::from_secs(20)), None);
        assert!(
            start.elapsed() < Duration::from_secs(5),
            "{:?}",
            start.elapsed()
        );
    }

    #[test]
    fn nothing_is_fetched_while_signed_out() {
        let (config, data) = dirs("out");
        assert_eq!(
            nobody().check(&config, &data).unwrap_err(),
            "sign in to GitHub first"
        );
    }

    /// The tests' GitHub, signed in, with `api` as GitHub and a copy whose flows name Brain's
    /// tooling at the sample commit and Lite's, which has no release; Desktop's is not named.
    fn with_tools(name: &str, api: Arc<tools::tests::MemoryApi>) -> (GitHub, PathBuf, PathBuf) {
        let (config, data) = dirs(name);
        let mut g = nobody();
        g.api = Some(api);
        settings::save_sign_in(&config, Some((SignedIn::Gh, "sample-owner"))).unwrap();
        let copy = copy_dir(&data);
        std::fs::create_dir_all(&copy).unwrap();
        let c = tools::tests::COMMIT;
        std::fs::write(
            copy.join("flows.json"),
            format!(
                r#"{{"sources":{{"desktop":{{"tooling":null}},
                "brain":{{"tooling":{{"repository":"sample-org/brain","released":"{c}"}}}},
                "lite":{{"tooling":{{"repository":"sample-org/lite","released":"{c}"}}}}}}}}"#
            ),
        )
        .unwrap();
        (g, config, data)
    }

    /// What the page shows for `t`'s runner, as the made-up release has it.
    fn shown(t: &Tooling, size: usize) -> Shown {
        Shown {
            repository: t.repository.clone(),
            commit: t.commit.clone(),
            asset: 8,
            size: size as u64,
        }
    }

    fn state_of<'a>(list: &'a [Fetched], source: &str, what: &str) -> &'a FetchedState {
        &list
            .iter()
            .find(|f| f.source == source && f.what == what)
            .unwrap()
            .state
    }

    #[test]
    fn tooling_is_fetched_only_when_signed_in() {
        let api = Arc::new(tools::tests::MemoryApi::default());
        let (mut g, config, data) = with_tools("tools-signed-out", api.clone());
        g.api = None;
        settings::save_sign_in(&config, None).unwrap();
        assert_eq!(
            g.check_tools(&config, &data),
            Err("sign in to GitHub first".into())
        );
        assert!(api.asked().is_empty());
    }

    #[test]
    fn rules_come_first_and_the_runner_only_when_asked() {
        let api = Arc::new(tools::tests::MemoryApi::default());
        let (g, config, data) = with_tools("tools", api.clone());
        let brain = tools::tests::tooling("sample-org/brain");
        let lite = tools::tests::tooling("sample-org/lite");
        tools::tests::brain_repo(&api, &brain);
        api.has("repos/sample-org/lite", "{}");
        api.has(
            &tools::tests::contents(&lite, "Cargo.toml"),
            "[workspace]\n",
        );

        // Before GitHub is asked: nothing known, and Desktop's not named yet.
        let list = g.tools(&data);
        assert_eq!(list.len(), 6);
        assert_eq!(state_of(&list, "brain", "rules"), &FetchedState::Unknown);
        assert!(matches!(
            state_of(&list, "desktop", "rules"),
            FetchedState::Unpublished { .. }
        ));
        assert!(api.asked().is_empty());

        let Some(system) = tools::system() else {
            return;
        };
        let archive = tools::tests::archive_for(system);
        let sum = tools::sha256_of(&archive);
        tools::tests::published_for(&api, &brain, &archive, &sum, system);

        let list = g.check_tools(&config, &data).unwrap();
        assert!(matches!(
            state_of(&list, "brain", "rules"),
            FetchedState::Kept { .. }
        ));
        assert!(matches!(
            state_of(&list, "lite", "rules"),
            FetchedState::Kept { .. }
        ));
        assert_eq!(
            state_of(&list, "brain", "runner"),
            &FetchedState::Available {
                asset: 8,
                size: archive.len() as u64
            }
        );
        assert!(matches!(
            state_of(&list, "lite", "runner"),
            FetchedState::Unpublished { .. }
        ));
        assert!(
            api.asked().iter().all(|p| !p.contains("/assets/")),
            "nothing downloaded yet"
        );
        assert!(g.rules(&data, "brain").is_some());
        assert!(g.runner(&data, Some(&copy_dir(&data)), "brain").is_none());

        let list = g
            .get_runner(
                &config,
                &data,
                Some(&copy_dir(&data)),
                "brain",
                &shown(&brain, archive.len()),
            )
            .unwrap();
        assert_eq!(
            state_of(&list, "brain", "runner"),
            &FetchedState::Kept { sha256: sum }
        );
        assert!(g
            .runner(&data, Some(&copy_dir(&data)), "brain")
            .unwrap()
            .program
            .is_file());
        let e = g
            .get_runner(
                &config,
                &data,
                Some(&copy_dir(&data)),
                "lite",
                &shown(&lite, 1),
            )
            .unwrap_err();
        assert_eq!(e, "sample-org/lite has no release flow-runner-0123456 yet");
        assert!(matches!(
            state_of(&g.tools(&data), "lite", "runner"),
            FetchedState::Unpublished { .. }
        ));
    }

    #[test]
    fn a_kept_state_does_not_outlive_its_files() {
        let api = Arc::new(tools::tests::MemoryApi::default());
        let (g, config, data) = with_tools("tools-gone", api.clone());
        let brain = tools::tests::tooling("sample-org/brain");
        tools::tests::brain_repo(&api, &brain);
        let list = g.check_tools(&config, &data).unwrap();
        assert!(matches!(
            state_of(&list, "brain", "rules"),
            FetchedState::Kept { .. }
        ));
        let kept = tools::tests::in_use(&tooling_dir(&data).join("brain/rules"));
        std::fs::remove_file(
            kept.join("apps/tamma-elsa/flows/brain/catalog/activity-catalog.json"),
        )
        .unwrap();
        assert!(!matches!(
            state_of(&g.tools(&data), "brain", "rules"),
            FetchedState::Kept { .. }
        ));
    }

    #[test]
    fn the_runner_asked_for_is_the_one_shown_or_none() {
        let Some(system) = tools::system() else {
            return;
        };
        let api = Arc::new(tools::tests::MemoryApi::default());
        let (g, config, data) = with_tools("tools-shown", api.clone());
        let brain = tools::tests::tooling("sample-org/brain");
        let archive = tools::tests::archive_for(system);
        let sum = tools::sha256_of(&archive);
        tools::tests::published_for(&api, &brain, &archive, &sum, system);
        g.check_tools(&config, &data).unwrap();

        // Another size than the release has now: nothing is downloaded, and the page is told
        // what there is.
        let e = g
            .get_runner(
                &config,
                &data,
                Some(&copy_dir(&data)),
                "brain",
                &shown(&brain, archive.len() - 1),
            )
            .unwrap_err();
        assert_eq!(e, "changed since it was shown: check again");
        assert_eq!(
            state_of(&g.tools(&data), "brain", "runner"),
            &FetchedState::Available {
                asset: 8,
                size: archive.len() as u64
            }
        );
        // Another commit than the flows name now.
        let mut other = shown(&brain, archive.len());
        other.commit = "f".repeat(40);
        assert!(g
            .get_runner(&config, &data, Some(&copy_dir(&data)), "brain", &other)
            .is_err());
        assert!(api.asked().iter().all(|p| !p.ends_with("/assets/8")));

        g.get_runner(
            &config,
            &data,
            Some(&copy_dir(&data)),
            "brain",
            &shown(&brain, archive.len()),
        )
        .unwrap();
        assert!(g.runner(&data, Some(&copy_dir(&data)), "brain").is_some());
    }

    #[test]
    fn lites_runner_comes_from_its_own_release_as_brains_does() {
        let Some(system) = tools::system() else {
            return;
        };
        let api = Arc::new(tools::tests::MemoryApi::default());
        let (g, config, data) = with_tools("tools-lite", api.clone());
        let lite = tools::tests::tooling("sample-org/lite");
        let archive = tools::tests::lite_archive_for(system, false);
        tools::tests::published_for(&api, &lite, &archive, &tools::sha256_of(&archive), system);
        let list = g.check_tools(&config, &data).unwrap();
        assert_eq!(
            *state_of(&list, "lite", "runner"),
            FetchedState::Available {
                asset: 8,
                size: archive.len() as u64
            }
        );
        g.get_runner(
            &config,
            &data,
            Some(&copy_dir(&data)),
            "lite",
            &shown(&lite, archive.len()),
        )
        .unwrap();
        let program = g
            .runner(&data, Some(&copy_dir(&data)), "lite")
            .unwrap()
            .program;
        assert!(program.starts_with(tooling_dir(&data).join("lite/runner")));
        assert!(program.ends_with(tools::program_of("lite")));
        assert!(matches!(
            state_of(&g.tools(&data), "lite", "runner"),
            FetchedState::Kept { .. }
        ));
        assert!(
            api.asked()
                .iter()
                .any(|a| a == "repos/sample-org/lite/releases/tags/flow-runner-0123456"),
            "{:?}",
            api.asked()
        );
    }

    /// GitHub as a test makes it, which asks the editor how far it has come halfway through an
    /// archive it sends.
    struct Halfway {
        inner: Arc<tools::tests::MemoryApi>,
        g: std::sync::OnceLock<std::sync::Weak<GitHub>>,
        seen: Mutex<Vec<Option<u64>>>,
    }

    impl tools::Api for Halfway {
        fn get(
            &self,
            path: &str,
            accept: &str,
            most: u64,
            at_most: std::time::Duration,
            to: &mut dyn std::io::Write,
        ) -> Result<bool, tools::ApiError> {
            let mut all = vec![];
            let there = self.inner.get(path, accept, most, at_most, &mut all)?;
            let fail = |e: std::io::Error| tools::ApiError::Other(e.to_string());
            // SHA256SUMS is an asset too, and small.
            if there && path.contains("/releases/assets/") && all.len() > 256 {
                let half = all.len() / 2;
                to.write_all(&all[..half]).map_err(fail)?;
                let g = self.g.get().and_then(std::sync::Weak::upgrade).unwrap();
                self.seen.lock().unwrap().push(g.runner_progress("lite"));
                to.write_all(&all[half..]).map_err(fail)?;
            } else {
                to.write_all(&all).map_err(fail)?;
            }
            Ok(there)
        }
    }

    #[test]
    fn a_runner_being_downloaded_says_how_far_it_has_come() {
        let Some(system) = tools::system() else {
            return;
        };
        let api = Arc::new(tools::tests::MemoryApi::default());
        let (mut g, config, data) = with_tools("progress", api.clone());
        let halfway = Arc::new(Halfway {
            inner: api.clone(),
            g: std::sync::OnceLock::new(),
            seen: Mutex::new(vec![]),
        });
        g.api = Some(halfway.clone());
        let g = Arc::new(g);
        halfway.g.set(Arc::downgrade(&g)).unwrap();
        let lite = tools::tests::tooling("sample-org/lite");
        let archive = tools::tests::lite_archive_for(system, false);
        assert!(archive.len() > 256);
        tools::tests::published_for(&api, &lite, &archive, &tools::sha256_of(&archive), system);
        let Launch::Get(to_get) =
            g.launch(&config, &data, Some(&copy_dir(&data)), "lite", Ask::Status)
        else {
            panic!("nothing to get");
        };
        assert_eq!(g.runner_progress("lite"), None);
        g.get_runner(&config, &data, Some(&copy_dir(&data)), "lite", &to_get)
            .unwrap();
        // Halfway, the bytes written so far; once it is over, nothing is being downloaded.
        let half = (archive.len() / 2) as u64;
        assert_eq!(*halfway.seen.lock().unwrap(), vec![Some(half)]);
        assert_eq!(g.runner_progress("lite"), None);
        assert_eq!(g.runner_progress("brain"), None);

        // One that fails ends too.
        let (g2, config2, data2) = with_tools("progress-fails", api.clone());
        let mut other = to_get.clone();
        other.size += 1;
        assert!(g2
            .get_runner(&config2, &data2, Some(&copy_dir(&data2)), "lite", &other)
            .is_err());
        assert_eq!(g2.runner_progress("lite"), None);
    }

    #[test]
    fn the_flows_the_editor_works_from_name_the_runner_for_status_download_and_launch() {
        let Some(system) = tools::system() else {
            return;
        };
        let api = Arc::new(tools::tests::MemoryApi::default());
        let (g, config, data) = with_tools("which-flows", api.clone());
        let lite = tools::tests::tooling("sample-org/lite");
        let archive = tools::tests::lite_archive_for(system, true);
        tools::tests::published_for(&api, &lite, &archive, &tools::sha256_of(&archive), system);
        // The app's own copy names another version, which has no release.
        let other = "1111111111111111111111111111111111111111";
        let copy = copy_dir(&data);
        std::fs::write(
            copy.join("flows.json"),
            format!(r#"{{"sources":{{"lite":{{"tooling":{{"repository":"sample-org/lite","released":"{other}"}}}}}}}}"#),
        )
        .unwrap();
        // A flows folder chosen by a developer goes first.
        let chosen = data.join("chosen flows");
        std::fs::create_dir_all(&chosen).unwrap();
        let c = tools::tests::COMMIT;
        std::fs::write(
            chosen.join("flows.json"),
            format!(r#"{{"sources":{{"lite":{{"tooling":{{"repository":"sample-org/lite","released":"{c}"}}}}}}}}"#),
        )
        .unwrap();
        assert_eq!(flows_of(&data, Some(&chosen)), Some(chosen.clone()));
        assert_eq!(flows_of(&data, None), Some(copy.clone()));
        let Launch::Get(to_get) = g.launch(&config, &data, Some(&chosen), "lite", Ask::Status)
        else {
            panic!("nothing to get");
        };
        assert_eq!(to_get.commit, c);
        // The copy's pin is another, and downloading for it is refused.
        assert!(!matches!(
            g.launch(&config, &data, Some(&copy), "lite", Ask::Status),
            Launch::Get(_)
        ));
        let e = g
            .get_runner(&config, &data, Some(&copy), "lite", &to_get)
            .unwrap_err();
        assert!(e.contains("another runner"), "{e}");
        // Downloaded and launched from the chosen folder's pin.
        g.get_runner(&config, &data, Some(&chosen), "lite", &to_get)
            .unwrap();
        let Launch::Kept { lease, .. } =
            g.launch(&config, &data, Some(&chosen), "lite", Ask::Start)
        else {
            panic!("not kept");
        };
        assert!(lease.is_some());
        assert!(g.runner(&data, Some(&chosen), "lite").is_some());
        assert!(g.runner(&data, Some(&copy), "lite").is_none());

        // A flows.json that cannot be read is said apart from one that names none.
        let names_none = data.join("names none");
        std::fs::create_dir_all(&names_none).unwrap();
        std::fs::write(
            names_none.join("flows.json"),
            r#"{"sources":{"lite":{"tooling":null}}}"#,
        )
        .unwrap();
        assert!(matches!(
            g.launch(&config, &data, Some(&names_none), "lite", Ask::Status),
            Launch::NoneNamed
        ));
        let without = data.join("no manifest");
        std::fs::create_dir_all(&without).unwrap();
        let broken = data.join("broken manifest");
        std::fs::create_dir_all(&broken).unwrap();
        std::fs::write(broken.join("flows.json"), "{ not json").unwrap();
        for flows in [&without, &broken] {
            for ask in [Ask::Status, Ask::Start] {
                match g.launch(&config, &data, Some(flows), "lite", ask) {
                    Launch::Unreadable { why, .. } => assert!(why.contains("flows.json"), "{why}"),
                    other => panic!("{}: {other:?}", flows.display()),
                }
            }
        }
    }

    #[test]
    fn a_run_finds_the_runner_the_flows_name_kept_or_what_getting_it_takes() {
        let Some(system) = tools::system() else {
            return;
        };
        let other = if system == "x86_64-unknown-linux-gnu" {
            "aarch64-apple-darwin"
        } else {
            "x86_64-unknown-linux-gnu"
        };
        let api = Arc::new(tools::tests::MemoryApi::default());
        // No copy of the flows and none chosen: there are no flows to name one, and nothing is
        // used in its place.
        let (config, data) = dirs("launch-no-copy");
        let mut g = nobody();
        g.api = Some(api.clone());
        assert_eq!(flows_of(&data, None), None);
        assert!(matches!(
            g.launch(&config, &data, None, "lite", Ask::Status),
            Launch::NoFlows
        ));
        assert!(matches!(
            g.launch(&config, &data, None, "lite", Ask::Start),
            Launch::NoFlows
        ));

        let (g, config, data) = with_tools("launch", api.clone());
        assert!(matches!(
            g.launch(
                &config,
                &data,
                Some(&copy_dir(&data)),
                "desktop",
                Ask::Status
            ),
            Launch::NoneNamed
        ));
        // Not kept, and GitHub not to be asked, as when a run starts.
        assert!(matches!(
            g.launch(&config, &data, Some(&copy_dir(&data)), "lite", Ask::Start),
            Launch::NotKept
        ));
        assert!(api.asked().is_empty(), "{:?}", api.asked());

        // GitHub out of reach.
        let lite = tools::tests::tooling("sample-org/lite");
        let tag = format!("repos/{}/releases/tags/{}", lite.repository, lite.tag());
        api.fails(&tag, tools::ApiError::Offline);
        assert!(matches!(
            g.launch(&config, &data, Some(&copy_dir(&data)), "lite", Ask::Status),
            Launch::Offline
        ));
        // Another answer that is no release.
        api.fails(&tag, tools::ApiError::Answered(Some(500)));
        assert!(matches!(
            g.launch(&config, &data, Some(&copy_dir(&data)), "lite", Ask::Status),
            Launch::Failed { .. }
        ));

        // A release with none for this computer, as Lite's before Windows was built.
        let archive = tools::tests::lite_archive_for(other, false);
        tools::tests::published_for(&api, &lite, &archive, &tools::sha256_of(&archive), other);
        match g.launch(&config, &data, Some(&copy_dir(&data)), "lite", Ask::Status) {
            Launch::NotAvailable(why) => assert_eq!(
                why,
                format!(
                    "not available for this version on {}",
                    tools::computer(system)
                )
            ),
            other => panic!("{other:?}"),
        }

        // Published: what to download, and how big it is, before anything is downloaded.
        let archive = tools::tests::lite_archive_for(system, false);
        tools::tests::published_for(&api, &lite, &archive, &tools::sha256_of(&archive), system);
        let Launch::Get(to_get) =
            g.launch(&config, &data, Some(&copy_dir(&data)), "lite", Ask::Status)
        else {
            panic!("nothing to get");
        };
        assert_eq!(to_get, shown(&lite, archive.len()));
        assert!(api.asked().iter().all(|p| !p.contains("/assets/")));
        assert_eq!(
            serde_json::to_value(&to_get).unwrap(),
            serde_json::json!({
                "repository": "sample-org/lite",
                "commit": lite.commit,
                "asset": 8,
                "size": archive.len(),
            })
        );

        // Downloaded: kept, and found without asking GitHub. What the page is told is checked by
        // names and sizes; a start checks every file and holds the version for the run.
        g.get_runner(&config, &data, Some(&copy_dir(&data)), "lite", &to_get)
            .unwrap();
        let asked = api.asked().len();
        let Launch::Kept { program, lease } =
            g.launch(&config, &data, Some(&copy_dir(&data)), "lite", Ask::Status)
        else {
            panic!("not kept");
        };
        assert!(program.ends_with(tools::program_of("lite")));
        assert!(lease.is_none());
        let Launch::Kept {
            program: started,
            lease,
        } = g.launch(&config, &data, Some(&copy_dir(&data)), "lite", Ask::Start)
        else {
            panic!("not kept");
        };
        assert_eq!(started, program);
        assert!(lease.is_some());
        assert_eq!(api.asked().len(), asked);
    }

    #[test]
    fn a_lite_release_not_built_for_this_computer_is_a_plain_state() {
        let Some(system) = tools::system() else {
            return;
        };
        let other = if system == "x86_64-unknown-linux-gnu" {
            "aarch64-apple-darwin"
        } else {
            "x86_64-unknown-linux-gnu"
        };
        let api = Arc::new(tools::tests::MemoryApi::default());
        let (g, config, data) = with_tools("tools-lite-none", api.clone());
        let lite = tools::tests::tooling("sample-org/lite");
        let archive = tools::tests::archive_for(other);
        tools::tests::published_for(&api, &lite, &archive, &tools::sha256_of(&archive), other);
        let list = g.check_tools(&config, &data).unwrap();
        assert_eq!(
            *state_of(&list, "lite", "runner"),
            FetchedState::Unpublished {
                why: format!(
                    "not available for this version on {}",
                    tools::computer(system)
                )
            }
        );
    }

    #[test]
    fn a_runner_changed_on_this_computer_is_offered_again() {
        let Some(system) = tools::system() else {
            return;
        };
        let api = Arc::new(tools::tests::MemoryApi::default());
        let (g, config, data) = with_tools("tools-repair", api.clone());
        let brain = tools::tests::tooling("sample-org/brain");
        let archive = tools::tests::archive_for(system);
        tools::tests::published_for(&api, &brain, &archive, &tools::sha256_of(&archive), system);
        g.check_tools(&config, &data).unwrap();
        g.get_runner(
            &config,
            &data,
            Some(&copy_dir(&data)),
            "brain",
            &shown(&brain, archive.len()),
        )
        .unwrap();
        let program = g
            .runner(&data, Some(&copy_dir(&data)), "brain")
            .unwrap()
            .program;
        tools::tests::spoil_same_size(&program.with_file_name("lib").join("sample.dll"));

        assert!(
            g.runner(&data, Some(&copy_dir(&data)), "brain").is_none(),
            "a launch finds it changed"
        );
        assert!(
            !matches!(
                state_of(&g.tools(&data), "brain", "runner"),
                FetchedState::Kept { .. }
            ),
            "and the page is not told it is kept"
        );
        let list = g.check_tools(&config, &data).unwrap();
        assert!(matches!(
            state_of(&list, "brain", "runner"),
            FetchedState::Available { .. }
        ));
        g.get_runner(
            &config,
            &data,
            Some(&copy_dir(&data)),
            "brain",
            &shown(&brain, archive.len()),
        )
        .unwrap();
        assert!(
            g.runner(&data, Some(&copy_dir(&data)), "brain").is_some(),
            "downloaded again"
        );
    }

    #[test]
    fn a_runner_found_changed_stays_offered_again_while_it_cannot_be_put_out_of_use() {
        let Some(system) = tools::system() else {
            return;
        };
        let api = Arc::new(tools::tests::MemoryApi::default());
        let (g, config, data) = with_tools("tools-busy", api.clone());
        let brain = tools::tests::tooling("sample-org/brain");
        let archive = tools::tests::archive_for(system);
        tools::tests::published_for(&api, &brain, &archive, &tools::sha256_of(&archive), system);
        g.check_tools(&config, &data).unwrap();
        g.get_runner(
            &config,
            &data,
            Some(&copy_dir(&data)),
            "brain",
            &shown(&brain, archive.len()),
        )
        .unwrap();
        let program = g
            .runner(&data, Some(&copy_dir(&data)), "brain")
            .unwrap()
            .program;
        tools::tests::spoil_same_size(&program.with_file_name("lib").join("sample.dll"));
        // Someone else is fetching: the version cannot be put out of use now.
        let busy = copy::Lock::take(&tooling_dir(&data).join("brain/runner/fetch")).unwrap();
        assert!(g.runner(&data, Some(&copy_dir(&data)), "brain").is_none());
        assert!(!matches!(
            state_of(&g.tools(&data), "brain", "runner"),
            FetchedState::Kept { .. }
        ));
        drop(busy);
    }

    #[test]
    fn what_a_crash_left_is_cleared_when_the_tools_are_first_looked_at() {
        let api = Arc::new(tools::tests::MemoryApi::default());
        let (g, _config, data) = with_tools("tools-crash", api);
        let left = tooling_dir(&data)
            .join("brain/runner")
            .join(format!("{}.abc", tools::tests::COMMIT));
        std::fs::create_dir_all(left.join("half")).unwrap();
        g.tools(&data);
        assert!(!left.exists());
    }

    #[test]
    fn a_runner_that_was_not_the_file_expected_is_said_so_with_its_checksum() {
        let Some(system) = tools::system() else {
            return;
        };
        let api = Arc::new(tools::tests::MemoryApi::default());
        let (g, config, data) = with_tools("tools-bad", api.clone());
        let brain = tools::tests::tooling("sample-org/brain");
        let archive = tools::tests::archive_for(system);
        tools::tests::published_for(&api, &brain, &archive, &"a".repeat(64), system);
        assert_eq!(
            g.get_runner(
                &config,
                &data,
                Some(&copy_dir(&data)),
                "brain",
                &shown(&brain, archive.len())
            )
            .map(drop),
            Err("was not the file expected".into())
        );
        match state_of(&g.tools(&data), "brain", "runner") {
            FetchedState::Failed { why, detail } => {
                assert_eq!(why, "was not the file expected");
                assert!(detail.as_ref().unwrap().contains(&"a".repeat(64)));
            }
            s => panic!("{s:?}"),
        }
    }

    #[cfg(unix)]
    #[test]
    fn gh_verification_and_git_strip_token_env_and_use_same_identity() {
        use std::os::unix::fs::PermissionsExt;
        struct EnvGuard {
            old_gh: Option<std::ffi::OsString>,
            old_github: Option<std::ffi::OsString>,
        }
        impl Drop for EnvGuard {
            fn drop(&mut self) {
                match &self.old_gh {
                    Some(v) => std::env::set_var("GH_TOKEN", v),
                    None => std::env::remove_var("GH_TOKEN"),
                }
                match &self.old_github {
                    Some(v) => std::env::set_var("GITHUB_TOKEN", v),
                    None => std::env::remove_var("GITHUB_TOKEN"),
                }
            }
        }
        let _guard = EnvGuard {
            old_gh: std::env::var_os("GH_TOKEN"),
            old_github: std::env::var_os("GITHUB_TOKEN"),
        };
        std::env::set_var("GH_TOKEN", "sample-env-override-token");
        std::env::set_var("GITHUB_TOKEN", "sample-env-override-token");

        let (config, data) = dirs("gh-env-parity");
        let root = config.parent().unwrap();
        let gh = root.join("gh");
        // Returns `account-env` if GH_TOKEN or GITHUB_TOKEN leaked into the child environment,
        // and `account-config` otherwise — matching how `gh` behaves with env overrides vs config.
        std::fs::write(
            &gh,
            "#!/bin/sh\n\
             if [ -n \"$GH_TOKEN\" ] || [ -n \"$GITHUB_TOKEN\" ]; then\n\
               echo account-env\n\
             else\n\
               echo account-config\n\
             fi\n",
        )
        .unwrap();
        std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();

        let mut given = HashMap::new();
        given.insert(
            Need::Gh,
            Tool {
                program: gh.clone(),
                first: vec![],
            },
        );
        let finder = Finder {
            dirs: vec![],
            given,
        };
        let g = GitHub::new(Box::<secret::Memory>::default(), finder.clone());

        // Probing and signing in must strip GH_TOKEN/GITHUB_TOKEN and see `account-config`.
        assert_eq!(g.status(&config, &data).gh_login.as_deref(), Some("account-config"));
        assert!(g.sign_in_with_gh(&config, "account-env").is_err());
        g.sign_in_with_gh(&config, "account-config").unwrap();
        g.verify_gh("account-config", true).unwrap();

        // GhApi must also strip GH_TOKEN/GITHUB_TOKEN and see `account-config`.
        let mut out = vec![];
        assert_eq!(
            tools::GhApi(gh).get("user", tools::JSON, 1024, Duration::from_secs(5), &mut out),
            Ok(true)
        );
        assert_eq!(String::from_utf8_lossy(&out).trim(), "account-config");

        // Shell (used by git's credential helper and publish) sees the exact same `account-config`.
        let shell = crate::publish::shell::Shell::open(
            &finder,
            &[Need::Gh],
            "none",
            Duration::from_secs(5),
            None,
            Default::default(),
        )
        .unwrap();
        let said = shell.gh(&["api", "user"], Duration::from_secs(5)).unwrap();
        assert_eq!(said.out.trim(), "account-config");
    }

    #[cfg(unix)]
    #[test]
    fn sign_out_during_verify_gh_aborts_before_starting_first_clone() {
        use std::os::unix::fs::PermissionsExt;
        let (config, data) = dirs("signout-during-verify");
        let root = config.parent().unwrap();
        let entered = root.join("verify-entered");
        let release = root.join("verify-release");
        let git_log = root.join("git.log");
        let gh = root.join("gh");
        let git = root.join("git");

        std::fs::write(
            &gh,
            format!(
                "#!/bin/sh\n\
                 if [ \"$1\" = \"api\" ]; then\n\
                   touch '{}'\n\
                   while [ ! -f '{}' ]; do sleep 0.02; done\n\
                 fi\n\
                 echo sample-owner\n",
                entered.display(),
                release.display(),
            ),
        )
        .unwrap();
        std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();

        std::fs::write(
            &git,
            format!("#!/bin/sh\necho \"$*\" >> '{}'\nexit 0\n", git_log.display()),
        )
        .unwrap();
        std::fs::set_permissions(&git, std::fs::Permissions::from_mode(0o755)).unwrap();

        let mut given = HashMap::new();
        given.insert(
            Need::Gh,
            Tool {
                program: gh,
                first: vec![],
            },
        );
        given.insert(
            Need::Git,
            Tool {
                program: git,
                first: vec![],
            },
        );
        let finder = Finder {
            dirs: vec![],
            given,
        };
        let g = Arc::new(GitHub::new(Box::<secret::Memory>::default(), finder));
        // Sign in first while `release` is present.
        std::fs::write(&release, "go").unwrap();
        g.sign_in_with_gh(&config, "sample-owner").unwrap();
        std::fs::remove_file(&release).unwrap();
        let _ = std::fs::remove_file(&entered);

        // Start check() on a background thread; it will block inside verify_gh().
        let g_bg = g.clone();
        let cfg_bg = config.clone();
        let data_bg = data.clone();
        let handle = std::thread::spawn(move || g_bg.check(&cfg_bg, &data_bg));

        // Wait until verify_gh() is actively blocked on `gh api user`.
        let deadline = Instant::now() + Duration::from_secs(5);
        while !entered.exists() {
            assert!(Instant::now() < deadline, "verify_gh never started");
            std::thread::sleep(Duration::from_millis(10));
        }

        // Sign out while verify_gh() is still awaiting the network response!
        g.sign_out(&config).unwrap();
        // Now release verify_gh().
        std::fs::write(&release, "go").unwrap();

        let res = handle.join().unwrap();
        assert_eq!(res, Err("it was stopped".into()));
        assert!(
            !git_log.exists(),
            "first clone must NEVER start after sign-out during verify_gh"
        );
        let st = g.status(&config, &data);
        assert_eq!(st.account, None);
        assert_eq!(st.copy, CopyState::None);
        assert_eq!(st.problem, None);
    }

    #[cfg(unix)]
    #[test]
    fn sign_out_during_publish_auth_verify_gh_fails_cleanly() {
        use std::os::unix::fs::PermissionsExt;
        let (config, _data) = dirs("signout-during-publish-auth");
        let root = config.parent().unwrap();
        let entered = root.join("verify-entered");
        let release = root.join("verify-release");
        let gh = root.join("gh");

        std::fs::write(
            &gh,
            format!(
                "#!/bin/sh\n\
                 if [ \"$1\" = \"api\" ]; then\n\
                   touch '{}'\n\
                   while [ ! -f '{}' ]; do sleep 0.02; done\n\
                 fi\n\
                 echo sample-owner\n",
                entered.display(),
                release.display(),
            ),
        )
        .unwrap();
        std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();

        let mut given = HashMap::new();
        given.insert(
            Need::Gh,
            Tool {
                program: gh,
                first: vec![],
            },
        );
        let finder = Finder {
            dirs: vec![],
            given,
        };
        let g = Arc::new(GitHub::new(Box::<secret::Memory>::default(), finder));
        std::fs::write(&release, "go").unwrap();
        g.sign_in_with_gh(&config, "sample-owner").unwrap();
        std::fs::remove_file(&release).unwrap();
        let _ = std::fs::remove_file(&entered);

        let g_bg = g.clone();
        let cfg_bg = config.clone();
        let handle = std::thread::spawn(move || g_bg.publish_auth(&cfg_bg));

        let deadline = Instant::now() + Duration::from_secs(5);
        while !entered.exists() {
            assert!(Instant::now() < deadline, "verify_gh never started");
            std::thread::sleep(Duration::from_millis(10));
        }

        // Sign out while publish_auth()'s verify_gh() is awaiting GitHub.
        g.sign_out(&config).unwrap();
        std::fs::write(&release, "go").unwrap();

        let res = handle.join().unwrap();
        assert!(
            res.is_err(),
            "publish_auth must fail if sign_out ran during verify_gh"
        );
    }

    #[test]
    fn the_status_is_said_as_the_page_reads_it() {
        let s = Status {
            account: Some(Account {
                login: "sample-owner".into(),
                via: SignedIn::Gh,
            }),
            gh_login: None,
            app_sign_in: false,
            repository: "sample-org/flows".into(),
            copy: CopyState::Ready {
                behind: 3,
                revision: "5f3a9c2".into(),
            },
            reach: Reach::NoAccess,
            place: "/x/flows".into(),
            problem: None,
            sign_in: Some(SignInState {
                attempt: 2,
                state: SignInStep::Failed {
                    why: "sample".into(),
                },
            }),
        };
        assert_eq!(
            serde_json::to_value(&s).unwrap(),
            json!({
                "account": { "login": "sample-owner", "via": "gh" },
                "ghLogin": null, "appSignIn": false, "repository": "sample-org/flows",
                "copy": { "state": "ready", "behind": 3, "revision": "5f3a9c2" },
                "reach": "no-access", "place": "/x/flows", "problem": null,
                "signIn": { "attempt": 2, "state": "failed", "why": "sample" }
            })
        );
    }
}
