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

use crate::publish::tools::{Finder, Need};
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
    /// The `gh` account, once asked: `Some(None)` when nobody is signed in to `gh`.
    gh_login: Option<Option<String>>,
    /// The app's own account, once GitHub said its name.
    app_login: Option<String>,
    reach: Option<Reach>,
    problem: Option<String>,
    copying: bool,
}

/// The sign-in and the copy, for the commands. Tests give it a keychain and folders of their own.
pub struct GitHub {
    keychain: Box<dyn Keychain>,
    known: Mutex<Known>,
    /// Where `gh` is: found once.
    gh: Mutex<Option<Option<PathBuf>>>,
}

impl Default for GitHub {
    fn default() -> Self {
        GitHub::new(Box::new(secret::System))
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
    pub fn new(keychain: Box<dyn Keychain>) -> GitHub {
        GitHub {
            keychain,
            known: Mutex::default(),
            gh: Mutex::default(),
        }
    }

    fn gh(&self) -> Option<PathBuf> {
        self.gh
            .lock()
            .unwrap()
            .get_or_insert_with(|| {
                Finder::system()
                    .find(&[Need::Gh], &|_, _| None)
                    .ok()
                    .map(|t| t.get(Need::Gh).program.clone())
            })
            .clone()
    }

    /// Who `gh` is signed in as; asked once, and again after `forget_gh`.
    fn gh_login(&self) -> Option<String> {
        if let Some(known) = self.known.lock().unwrap().gh_login.clone() {
            return known;
        }
        let login = self.gh().and_then(|gh| {
            ask(&gh, &["api", "user", "--jq", ".login"], GH_AT_MOST).and_then(|s| login_of(&s))
        });
        self.known.lock().unwrap().gh_login = Some(login.clone());
        login
    }

    /// How git signs in, as the settings say; none when signed out.
    fn auth_parts(&self, via: Option<SignedIn>) -> Result<AuthParts, String> {
        match via {
            Some(SignedIn::Gh) => self
                .gh()
                .map(AuthParts::Gh)
                .ok_or_else(|| "the GitHub command-line tool (gh) is not on this computer".into()),
            Some(SignedIn::App) => {
                self.keychain.get()?.map(AuthParts::Token).ok_or_else(|| {
                    "the sign-in is not in the keychain any more: sign in again".into()
                })
            }
            None => Err("sign in to GitHub first".into()),
        }
    }

    /// Everything the page shows about GitHub. It asks `gh` once, and GitHub not at all.
    pub fn status(&self, config: &Path, data: &Path) -> Status {
        let s = settings::load(config).unwrap_or_default();
        let via = settings::signed_in(&s);
        let gh_login = self.gh_login();
        let known = self.known.lock().unwrap();
        let account = match via {
            Some(SignedIn::Gh) => gh_login.clone().map(|login| Account {
                login,
                via: SignedIn::Gh,
            }),
            // Kept in the settings with the sign-in: a name, never the token.
            Some(SignedIn::App) => known
                .app_login
                .clone()
                .or_else(|| s["github_login"].as_str().and_then(login_of))
                .map(|login| Account {
                    login,
                    via: SignedIn::App,
                }),
            None => None,
        };
        let copy = Copy::new(copy_dir(data), url());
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

    /// The person said yes to the `gh` sign-in.
    pub fn sign_in_with_gh(&self, config: &Path) -> Result<(), String> {
        self.known.lock().unwrap().gh_login = None;
        if self.gh_login().is_none() {
            return Err(
                "nobody is signed in to the GitHub command-line tool on this computer".into(),
            );
        }
        settings::save_signed_in(config, Some(SignedIn::Gh)).map_err(|e| e.to_string())
    }

    /// The app's own sign-in, approved: the token goes to the keychain, and never anywhere else.
    pub fn signed_in_with_app(
        &self,
        config: &Path,
        token: Token,
        login: String,
    ) -> Result<(), String> {
        self.keychain.set(&token)?;
        settings::save_signed_in(config, Some(SignedIn::App)).map_err(|e| e.to_string())?;
        settings::save_login(config, Some(&login)).map_err(|e| e.to_string())?;
        self.known.lock().unwrap().app_login = Some(login);
        Ok(())
    }

    /// Signs out: the app's own token is deleted from the keychain; `gh` is left signed in, for it
    /// is the person's.
    pub fn sign_out(&self, config: &Path) -> Result<(), String> {
        self.keychain.delete()?;
        self.known.lock().unwrap().app_login = None;
        settings::save_login(config, None).map_err(|e| e.to_string())?;
        settings::save_signed_in(config, None).map_err(|e| e.to_string())
    }

    /// Makes the copy when there is none, or asks GitHub for its changes. The copy stays readable
    /// whatever happens; a failure is kept for the page to say.
    pub fn check(&self, config: &Path, data: &Path) -> Result<(), String> {
        let via = settings::signed_in(&settings::load(config).unwrap_or_default());
        let parts = self.auth_parts(via)?;
        let copy = Copy::new(copy_dir(data), url());
        let made = copy.exists();
        if !made {
            self.known.lock().unwrap().copying = true;
        }
        let done = if made {
            copy.fetch(&parts.auth())
        } else {
            copy.clone_from(&parts.auth())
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
        Copy::new(copy_dir(data), url())
            .update()
            .map(drop)
            .map_err(|f| f.why)
    }
}

/// How git signs in, owned for the length of one call.
enum AuthParts {
    Gh(PathBuf),
    Token(Token),
}

impl AuthParts {
    fn auth(&self) -> Auth<'_> {
        match self {
            AuthParts::Gh(p) => Auth::Gh(p),
            AuthParts::Token(t) => Auth::Token(t),
        }
    }
}

/// The copy's folder in the app-data folder.
pub fn copy_dir(data: &Path) -> PathBuf {
    data.join("flows")
}

fn url() -> String {
    format!("https://github.com/{}.git", repository())
}

/// A sign-in under way: the page is given the code, and a thread asks GitHub until it ends.
pub fn start_sign_in(
    github: Arc<GitHub>,
    config: PathBuf,
    on_end: impl FnOnce(Result<(), String>) + Send + 'static,
) -> Result<device::Shown, String> {
    let id = device::client_id().ok_or_else(|| {
        "this build has no GitHub app to sign in with: use the GitHub command-line tool".to_owned()
    })?;
    let started = device::start(id)?;
    let shown = started.shown.clone();
    std::thread::spawn(move || {
        let end = Instant::now() + started.expires_in;
        let mut every = started.interval;
        let result = loop {
            std::thread::sleep(every);
            if Instant::now() > end {
                break Err("the code expired: sign in again".to_owned());
            }
            match device::poll(id, &started) {
                device::Poll::Wait => {}
                device::Poll::SlowDown(more) => every += more,
                device::Poll::Ended(why) => break Err(why),
                device::Poll::Done(token) => {
                    let login = app_login(&token).unwrap_or_default();
                    break github.signed_in_with_app(&config, token, login);
                }
            }
        };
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
    use serde_json::json;

    fn dirs(name: &str) -> (PathBuf, PathBuf) {
        let root =
            std::env::temp_dir().join(format!("flow-editor-github-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        (root.join("config"), root.join("data"))
    }

    /// A `gh` that says nobody is signed in, and no keychain but memory.
    fn nobody() -> GitHub {
        let g = GitHub::new(Box::<secret::Memory>::default());
        g.known.lock().unwrap().gh_login = Some(None);
        g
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
        assert_eq!(s.copy, CopyState::None);
        assert_eq!(s.reach, Reach::Online);
        assert_eq!(s.repository, repository());
        assert!(s.place.ends_with("flows"));
    }

    #[test]
    fn gh_is_used_only_once_the_person_said_yes() {
        let (config, data) = dirs("gh");
        let g = nobody();
        g.known.lock().unwrap().gh_login = Some(Some("sample-owner".into()));
        let s = g.status(&config, &data);
        assert_eq!(s.gh_login.as_deref(), Some("sample-owner"));
        assert_eq!(s.account, None, "offered, not used");
        settings::save_signed_in(&config, Some(SignedIn::Gh)).unwrap();
        assert_eq!(
            g.status(&config, &data).account,
            Some(Account {
                login: "sample-owner".into(),
                via: SignedIn::Gh
            })
        );
    }

    #[test]
    fn the_app_sign_in_keeps_its_token_in_the_keychain_alone() {
        let (config, data) = dirs("app");
        let g = nobody();
        g.signed_in_with_app(
            &config,
            Token::new("sample-secret-token".into()).unwrap(),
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
        assert_eq!(s.account.unwrap().via, SignedIn::App);
        // After a restart the name is still known.
        g.known.lock().unwrap().app_login = None;
        assert_eq!(
            g.status(&config, &data).account.unwrap().login,
            "sample-owner"
        );

        g.sign_out(&config).unwrap();
        assert!(g.keychain.get().unwrap().is_none());
        assert_eq!(g.status(&config, &data).account, None);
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
