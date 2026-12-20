//! Working against GitHub: the person's sign-in, and the app's own copy of the flows repository.
//!
//! - **Sign-in.** Either the GitHub CLI's (`gh`), used only once the person said yes in the app,
//!   and then always through `gh` itself; or the app's own (device flow, `device`), whose token is
//!   kept in the system's keychain (`secret`). The settings say which one, never the token.
//! - **The copy** (`copy`) is in the app-data folder: cloned on the first start, fetched when the
//!   page asks, and brought up to date when the person asks.
//!
//! The page sees the account's name and the copy's state, never a token.

pub mod copy;
pub mod device;
pub mod secret;

use crate::publish::tools::Finder;
use crate::publish::tools::Need;
use crate::settings::{self, SignedIn};
use copy::{Auth, Copy, Reach};
use secret::{Keychain, Token};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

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
}

/// What is known between calls.
#[derive(Default)]
struct Known {
    /// The account `gh` says on this computer, read from its own settings without asking GitHub:
    /// `Some(None)` when there is none.
    gh_offer: Option<Option<String>>,
    reach: Option<Reach>,
    problem: Option<String>,
    copying: bool,
}

/// The sign-in and the copy, for the commands. Tests give it a keychain and a `gh` of their own.
pub struct GitHub {
    keychain: Box<dyn Keychain>,
    known: Mutex<Known>,
    /// Where git and `gh` are looked for.
    finder: Finder,
    /// Where `gh` is: found once.
    gh: Mutex<Option<Option<PathBuf>>>,
    /// The number of the app's sign-in under way. A new one, the `gh` sign-in and signing out
    /// each move it on; a sign-in that is no longer the current one saves nothing. Held while a
    /// sign-in is saved, so that none of those can come in between.
    attempt: Mutex<u64>,
}

impl Default for GitHub {
    fn default() -> Self {
        GitHub::new(Box::new(secret::System), Finder::system())
    }
}

/// Runs a program with fixed arguments and no shell, for at most `at_most`; what it wrote, when it
/// ended well.
fn ask(program: &Path, args: &[&str], at_most: Duration) -> Option<String> {
    let mut child = Command::new(program)
        .args(args)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let out = child.wait_with_output().ok()?;
                return status
                    .success()
                    .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned());
            }
            Ok(None) if start.elapsed() < at_most => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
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
            keychain,
            known: Mutex::default(),
            finder,
            gh: Mutex::default(),
            attempt: Mutex::new(0),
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

    /// The account `gh` has on this computer, from its own settings: GitHub is not asked, for
    /// the person has not said yet that the app may use it.
    fn gh_offer(&self) -> Option<String> {
        if let Some(known) = self.known.lock().unwrap().gh_offer.clone() {
            return known;
        }
        let login = self.gh().and_then(|gh| {
            ask(
                &gh,
                &["config", "get", "user", "-h", "github.com"],
                GH_AT_MOST,
            )
            .and_then(|s| login_of(&s))
        });
        self.known.lock().unwrap().gh_offer = Some(login.clone());
        login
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
        let gh_login = self.gh_offer();
        let account = settings::sign_in(&s).map(|(via, login)| Account { login, via });
        let known = self.known.lock().unwrap();
        let copy = self.copy(data);
        let state = if known.copying {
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
            problem: known.problem.clone(),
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
        *now
    }

    fn live(&self, attempt: u64) -> bool {
        *self.attempt.lock().unwrap() == attempt
    }

    /// The person said yes to the `gh` sign-in: only now is GitHub asked whose it is. A sign-in
    /// of the app's own, under way or done, ends, and its token is deleted.
    pub fn sign_in_with_gh(&self, config: &Path) -> Result<(), String> {
        let mut now = self.attempt.lock().unwrap();
        *now += 1;
        let login = self
            .gh()
            .and_then(|gh| ask(&gh, &["api", "user", "--jq", ".login"], GH_AT_MOST))
            .and_then(|s| login_of(&s))
            .ok_or("nobody is signed in to the GitHub command-line tool on this computer, or GitHub cannot be reached")?;
        self.forget_token()?;
        settings::save_sign_in(config, Some((SignedIn::Gh, &login))).map_err(|e| e.to_string())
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
        self.keychain.set(&token)?;
        if let Err(e) = settings::save_sign_in(config, Some((SignedIn::App, &login))) {
            let _ = self.keychain.delete();
            return Err(e.to_string());
        }
        drop(now);
        Ok(())
    }

    /// Signs out: any sign-in under way ends, the app's own token is deleted from the keychain
    /// (and is checked to be gone), and the settings forget the account. `gh` is left signed in,
    /// for that sign-in is the person's.
    pub fn sign_out(&self, config: &Path) -> Result<(), String> {
        let mut now = self.attempt.lock().unwrap();
        *now += 1;
        self.forget_token()?;
        settings::save_sign_in(config, None).map_err(|e| e.to_string())
    }

    /// Makes the copy when there is none, or asks GitHub for its changes. The copy stays readable
    /// whatever happens; a failure is kept for the page to say.
    pub fn check(&self, config: &Path, data: &Path) -> Result<(), String> {
        let via = settings::sign_in(&settings::load(config).unwrap_or_default()).map(|(v, _)| v);
        let token =
            match via {
                Some(SignedIn::Gh) => None,
                Some(SignedIn::App) => Some(self.keychain.get()?.ok_or(
                    "the sign-in is not in the keychain any more: sign in again".to_owned(),
                )?),
                None => return Err("sign in to GitHub first".into()),
            };
        let auth = match &token {
            Some(t) => Auth::Token(t),
            None => Auth::Gh,
        };
        let copy = self.copy(data);
        let made = copy.exists();
        if !made {
            self.known.lock().unwrap().copying = true;
        }
        let done = if made {
            copy.fetch(&auth)
        } else {
            copy.clone_from(&auth)
        };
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
}

/// The copy's folder in the app-data folder.
pub fn copy_dir(data: &Path) -> PathBuf {
    data.join("flows")
}

fn url() -> String {
    format!("https://github.com/{}.git", repository())
}

/// A sign-in under way: the page is given the code, and a thread asks GitHub until it ends, is
/// replaced, or the person signs out.
pub fn start_sign_in(
    github: Arc<GitHub>,
    config: PathBuf,
    on_end: impl FnOnce(Result<(), String>) + Send + 'static,
) -> Result<device::Shown, String> {
    let id = device::client_id().ok_or_else(|| {
        "this build has no GitHub app to sign in with: use the GitHub command-line tool".to_owned()
    })?;
    let attempt = github.begin_attempt();
    let started = device::start(id)?;
    let shown = started.shown.clone();
    std::thread::spawn(move || {
        let approved = device::wait_for(
            started.interval,
            started.expires_in,
            &mut || device::poll(id, &started),
            &mut std::thread::sleep,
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
        on_end(result);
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

        g.sign_in_with_gh(&config).unwrap();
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
    fn the_gh_sign_in_deletes_the_app_token_it_replaces() {
        let (config, _) = dirs("gh-replaces");
        let (g, _) = fake_gh(config.parent().unwrap());
        let a = g.begin_attempt();
        g.signed_in_with_app(&config, a, token("sample-secret"), "sample-owner".into())
            .unwrap();
        g.sign_in_with_gh(&config).unwrap();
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

    #[test]
    fn nothing_is_fetched_while_signed_out() {
        let (config, data) = dirs("out");
        assert_eq!(
            nobody().check(&config, &data).unwrap_err(),
            "sign in to GitHub first"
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
        };
        assert_eq!(
            serde_json::to_value(&s).unwrap(),
            json!({
                "account": { "login": "sample-owner", "via": "gh" },
                "ghLogin": null, "appSignIn": false, "repository": "sample-org/flows",
                "copy": { "state": "ready", "behind": 3, "revision": "5f3a9c2" },
                "reach": "no-access", "place": "/x/flows", "problem": null
            })
        );
    }
}
