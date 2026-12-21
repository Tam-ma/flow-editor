//! Each source's rules and runner, at the version the flows name.
//!
//! `flows.json` in the app's copy names, for each source, the repository its tooling comes from
//! and the commit that was released (`sources.<source>.tooling`). From that commit:
//!
//! - **Rules**: the source's contract files ([`flows::contract_places`]), read from the
//!   repository at that commit and kept under `<data>/tooling/<source>/rules/`. The list of them
//!   and the SHA-256 of each is kept with them; they are used only as read back and checked
//!   against it, all of them and nothing more.
//! - **Runner**: the release `flow-runner-<short commit>` of that repository, whose tag must be
//!   on that commit, with one archive for each system and `SHA256SUMS`. Its size is known before
//!   it is downloaded, and it is downloaded only when asked, as it was shown. It must be the size
//!   the release says and the checksum `SHA256SUMS` says; it is unpacked from the file that was
//!   checked, with nothing outside its folder; it must say the whole commit; it is started once,
//!   with nothing of the editor's environment but what a runner gets; and only then kept, with
//!   the SHA-256 of every file it has. Every launch checks them all again.
//!
//! Each version is kept in a folder of its own, and `<commit>.current` names the one in use: a
//! new one takes its place in one step, so what was kept is never lost to a failed replace.
//!
//! A source with no release yet is "not published yet", never a failure. A download that failed
//! leaves what was kept before as it was. GitHub is asked only through an [`Api`]: `gh`, or the
//! app's own token, which is never shown.

use super::copy::{staging, Lock};
use super::secret::Token;
use crate::flows::{self, ContractFile};
use crate::runner::{process::ENVIRONMENT, tree};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{self, Read, Seek, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

/// The sources that have tooling of their own.
pub const SOURCES: [&str; 3] = ["desktop", "lite", "brain"];

/// How long a small answer from GitHub may take.
const SMALL: Duration = Duration::from_secs(60);
/// How long a runner's archive may take to download.
const BIG: Duration = Duration::from_secs(30 * 60);
/// The most bytes a contract file may have.
const MOST_FILE: u64 = 16 * 1024 * 1024;
/// The most bytes an answer about a repository, a folder or a release may have.
const MOST_JSON: u64 = 4 * 1024 * 1024;
/// The most release manifests read from a folder.
const MOST_LISTED: usize = 1000;
/// How long the runner may take to answer the first time it is started.
const START_AT_MOST: Duration = Duration::from_secs(120);

/// What an archive may unpack to.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Entries of every kind.
    pub entries: usize,
    /// Bytes of the whole unpacked stream: headers, metadata and files.
    pub bytes: u64,
    /// Bytes of one long name, or of one entry of metadata.
    pub meta: u64,
}

pub const LIMITS: Limits = Limits {
    entries: 50_000,
    bytes: 4 * 1024 * 1024 * 1024,
    meta: 64 * 1024,
};

/// What is kept next to what was fetched, to check it by.
const KEPT: &str = "fetched.json";

/// The runner's program in its folder.
pub const PROGRAM: &str = if cfg!(windows) {
    "Tamma.FlowRunner.exe"
} else {
    "Tamma.FlowRunner"
};

/// Lite's runner's program, in the folder of Lite's releases.
const LITE_PROGRAM: &str = "tamma-brain-flows";

/// What GitHub out of reach is said as.
const OFFLINE: &str = "GitHub cannot be reached";

/// A source's runner's program in its folder: Lite's is its own, every other is Brain's.
pub fn program_of(source: &str) -> String {
    match source {
        "lite" => format!("{LITE_PROGRAM}{}", std::env::consts::EXE_SUFFIX),
        _ => PROGRAM.into(),
    }
}

/// The name the release gives this computer's system, if it builds one.
pub fn system() -> Option<&'static str> {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Some("aarch64-apple-darwin")
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        Some("x86_64-apple-darwin")
    } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        Some("x86_64-pc-windows-msvc")
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        Some("x86_64-unknown-linux-gnu")
    } else {
        None
    }
}

/// Where a source's tooling comes from: a repository, at the commit that was released.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tooling {
    pub repository: String,
    pub commit: String,
}

impl Tooling {
    pub fn tag(&self) -> String {
        format!("flow-runner-{}", &self.commit[..7])
    }
}

fn repository_ok(r: &str) -> bool {
    let part = |p: Option<&str>| {
        p.is_some_and(|p| {
            !p.is_empty()
                && p.len() <= 100
                && p != "."
                && p != ".."
                && p.chars()
                    .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
        })
    };
    let mut parts = r.split('/');
    part(parts.next()) && part(parts.next()) && parts.next().is_none()
}

fn commit_ok(c: &str) -> bool {
    c.len() == 40 && c.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f'))
}

/// Each source's tooling as `flows.json` names it: `Ok(None)` when it names none, and an error
/// for what is not a repository and a whole commit.
#[allow(clippy::type_complexity)]
pub fn tooling_of(
    flows_json: &str,
) -> Result<BTreeMap<&'static str, Result<Option<Tooling>, String>>, String> {
    let v: Value =
        serde_json::from_str(flows_json).map_err(|_| "flows.json could not be read".to_owned())?;
    Ok(SOURCES
        .iter()
        .map(|&s| {
            let named = match v.pointer(&format!("/sources/{s}/tooling")) {
                None | Some(Value::Null) => Ok(None),
                Some(t) => {
                    let repository = t.get("repository").and_then(Value::as_str);
                    let commit = t.get("released").and_then(Value::as_str);
                    match (repository, commit) {
                        (Some(r), Some(c)) if repository_ok(r) && commit_ok(c) => {
                            Ok(Some(Tooling {
                                repository: r.to_owned(),
                                commit: c.to_owned(),
                            }))
                        }
                        _ => Err(format!(
                            "flows.json does not name {s}'s tooling as a repository and a commit"
                        )),
                    }
                }
            };
            (s, named)
        })
        .collect())
}

// ---------------------------------------------------------------------------------------------
// Asking GitHub
// ---------------------------------------------------------------------------------------------

/// Why GitHub's answer was not had. Each kind is said in this app's own words: nothing GitHub
/// or `gh` wrote reaches the page, or anywhere else.
#[derive(Debug, Clone, PartialEq)]
pub enum ApiError {
    Offline,
    NoAccess,
    TooBig,
    /// Said in this app's own words.
    Other(String),
    /// GitHub answered with an error: its HTTP status, when it is known.
    Answered(Option<u16>),
}

impl ApiError {
    fn said(&self, repository: &str) -> String {
        match self {
            ApiError::Offline => OFFLINE.into(),
            ApiError::NoAccess => format!("this account cannot open {repository}"),
            ApiError::TooBig => "it was larger than it should be".into(),
            ApiError::Other(why) => why.clone(),
            ApiError::Answered(_) => "GitHub answered with an error".into(),
        }
    }

    fn detail(&self) -> Option<String> {
        match self {
            ApiError::Answered(Some(code)) => Some(format!("GitHub answered {code}")),
            ApiError::Answered(None) => Some("gh ended with an error it did not explain".into()),
            _ => None,
        }
    }
}

pub const JSON: &str = "application/vnd.github+json";
pub const RAW: &str = "application/vnd.github.raw+json";
pub const BYTES: &str = "application/octet-stream";

/// GitHub's API, as the signed-in account sees it.
pub trait Api: Send + Sync {
    /// Writes GitHub's answer to `GET https://api.github.com/<path>` to `to`: `false` when there
    /// is no such thing. An answer of more than `most` bytes, one that cannot be read to its end,
    /// or one that takes longer than `at_most`, is an error. What was written is to be dropped
    /// unless this says `true`.
    fn get(
        &self,
        path: &str,
        accept: &str,
        most: u64,
        at_most: Duration,
        to: &mut dyn Write,
    ) -> Result<bool, ApiError>;
}

fn get_bytes(
    api: &dyn Api,
    path: &str,
    accept: &str,
    most: u64,
) -> Result<Option<Vec<u8>>, ApiError> {
    let mut bytes = vec![];
    Ok(api
        .get(path, accept, most, SMALL, &mut bytes)?
        .then_some(bytes))
}

/// A part of a path, as it goes in a URL: what is not a letter, a digit or `-._~` is encoded.
fn encoded(part: &str) -> String {
    part.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Where GitHub's API answers with `path` of `t`'s repository at its commit.
fn contents_at(t: &Tooling, path: &str) -> String {
    let path: Vec<String> = path.split('/').map(encoded).collect();
    format!(
        "{}/contents/{}?ref={}",
        repo_at(t),
        path.join("/"),
        encoded(&t.commit)
    )
}

fn repo_at(t: &Tooling) -> String {
    let (owner, name) = t.repository.split_once('/').expect("an owner and a name");
    format!("repos/{}/{}", encoded(owner), encoded(name))
}

/// Copies at most `most` bytes, and fails on more, or on what cannot be read.
fn copy_most(from: &mut dyn Read, most: u64, to: &mut dyn Write) -> Result<(), ApiError> {
    let mut buf = vec![0; 64 * 1024];
    let mut n = 0u64;
    loop {
        let k = from.read(&mut buf).map_err(|_| ApiError::Offline)?;
        if k == 0 {
            return Ok(());
        }
        n += k as u64;
        if n > most {
            return Err(ApiError::TooBig);
        }
        to.write_all(&buf[..k])
            .map_err(|e| ApiError::Other(e.to_string()))?;
    }
}

/// GitHub's API with the app's own token. The token goes to GitHub's API alone: a redirect, as a
/// release's file is answered with, is followed without it.
pub struct TokenApi {
    token: Token,
    base: String,
}

impl TokenApi {
    pub fn new(token: Token) -> TokenApi {
        TokenApi {
            token,
            base: "https://api.github.com".into(),
        }
    }
}

impl Api for TokenApi {
    fn get(
        &self,
        path: &str,
        accept: &str,
        most: u64,
        at_most: Duration,
        to: &mut dyn Write,
    ) -> Result<bool, ApiError> {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(at_most))
            .http_status_as_error(false)
            .build()
            .into();
        let mut answer = agent
            .get(&format!("{}/{path}", self.base))
            .header("Accept", accept)
            .header("Authorization", &format!("Bearer {}", self.token.reveal()))
            .header("X-GitHub-Api-Version", "2022-11-28")
            .header("User-Agent", "tamma-flow-editor")
            .call()
            .map_err(|_| ApiError::Offline)?;
        match answer.status().as_u16() {
            200..=299 => {}
            404 => return Ok(false),
            401 | 403 => return Err(ApiError::NoAccess),
            s => return Err(ApiError::Answered(Some(s))),
        }
        copy_most(&mut answer.body_mut().with_config().reader(), most, to)?;
        Ok(true)
    }
}

/// GitHub's API through `gh api`, signed in as `gh` is, on github.com whatever the environment
/// says.
pub struct GhApi(pub PathBuf);

/// What of the editor's environment `gh` does not get: what would send it to another host, or
/// have it write what it sends and gets.
const GH_UNSET: [&str; 8] = [
    "GH_HOST",
    "GH_REPO",
    "GH_DEBUG",
    "DEBUG",
    "GH_PAGER",
    "GH_FORCE_TTY",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
];

/// The HTTP status `gh` names, as in `gh: Not Found (HTTP 404)`.
fn http_status(said: &str) -> Option<u16> {
    let (_, after) = said.rsplit_once("(HTTP ")?;
    let code = after.get(..3)?;
    after[3..]
        .starts_with(')')
        .then(|| code.parse().ok())
        .flatten()
}

/// What `gh api` wrote to say why it failed, sorted into a kind: `Ok(false)` when there is no
/// such thing. Its words are only read here.
pub fn gh_failed(said: &str) -> Result<bool, ApiError> {
    match http_status(said) {
        Some(404) => return Ok(false),
        Some(401 | 403) => return Err(ApiError::NoAccess),
        Some(code) => return Err(ApiError::Answered(Some(code))),
        None => {}
    }
    if said.contains("gh auth login") || said.contains("not logged in") {
        return Err(ApiError::NoAccess);
    }
    let lower = said.to_ascii_lowercase();
    if [
        "error connecting",
        "dial tcp",
        "no such host",
        "connection refused",
        "timeout",
        "network is unreachable",
    ]
    .iter()
    .any(|p| lower.contains(p))
    {
        return Err(ApiError::Offline);
    }
    Err(ApiError::Answered(None))
}

impl Api for GhApi {
    fn get(
        &self,
        path: &str,
        accept: &str,
        most: u64,
        at_most: Duration,
        to: &mut dyn Write,
    ) -> Result<bool, ApiError> {
        let until = Instant::now() + at_most;
        let left = || until.saturating_duration_since(Instant::now());
        let mut command = Command::new(&self.0);
        command
            .args([
                "api",
                "--hostname",
                "github.com",
                "-H",
                &format!("Accept: {accept}"),
                path,
            ])
            .env("GH_PROMPT_DISABLED", "1")
            .env("GH_NO_UPDATE_NOTIFIER", "1")
            .env("NO_COLOR", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for name in GH_UNSET {
            command.env_remove(name);
        }
        // The head of its own tree, waited for as a tree: when it ends, or when its time is up,
        // what it left running is stopped with it.
        let (mut child, tree) = tree::spawn(&mut command)
            .map_err(|e| ApiError::Other(format!("gh could not start: {e}")))?;
        let tree = Arc::new(tree);
        let mut out = child.stdout.take().expect("piped");
        let mut err = child.stderr.take().expect("piped");
        let (ended_tx, ended_rx) = mpsc::channel();
        let waits = tree.clone();
        std::thread::spawn(move || {
            let _ = ended_tx.send(waits.wait(&mut child));
        });
        let (said_tx, said_rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut said = vec![];
            let _ = (&mut err).take(4096).read_to_end(&mut said);
            let _ = said_tx.send(said);
            let _ = io::copy(&mut err, &mut io::sink());
        });
        let (tx, rx) = mpsc::sync_channel::<io::Result<Vec<u8>>>(16);
        std::thread::spawn(move || loop {
            let mut buf = vec![0; 64 * 1024];
            let read = out.read(&mut buf).map(|k| {
                buf.truncate(k);
                buf
            });
            let end = !matches!(&read, Ok(b) if !b.is_empty());
            if tx.send(read).is_err() || end {
                return;
            }
        });
        let mut n = 0u64;
        let read = loop {
            // The time is checked on its own: more may always be waiting.
            if left().is_zero() {
                break Err(ApiError::Offline);
            }
            match rx.recv_timeout(left()) {
                Ok(Ok(b)) if b.is_empty() => break Ok(()),
                Ok(Ok(b)) => {
                    n += b.len() as u64;
                    if n > most {
                        break Err(ApiError::TooBig);
                    }
                    if let Err(e) = to.write_all(&b) {
                        break Err(ApiError::Other(e.to_string()));
                    }
                }
                Ok(Err(_)) => break Err(ApiError::Other("gh's answer could not be read".into())),
                Err(_) => break Err(ApiError::Offline),
            }
        };
        drop(rx);
        let ended = match &read {
            Ok(()) => ended_rx.recv_timeout(left()).ok(),
            Err(_) => None,
        };
        if ended.is_none() {
            tree.kill();
            let _ = ended_rx.recv_timeout(Duration::from_secs(5));
        }
        let said = said_rx
            .recv_timeout(Duration::from_secs(2))
            .unwrap_or_default();
        let said = String::from_utf8_lossy(&said).into_owned();
        read?;
        match ended {
            Some(Ok(s)) if s.success() => Ok(true),
            Some(Ok(_)) => gh_failed(&said),
            Some(Err(_)) | None => Err(ApiError::Offline),
        }
    }
}

// ---------------------------------------------------------------------------------------------
// What is kept
// ---------------------------------------------------------------------------------------------

/// What went wrong, in plain words, and what a person who looks closer is shown.
#[derive(Debug, Clone, PartialEq)]
pub enum Failure {
    /// There is no release of it yet, or none for this computer.
    Unpublished(String),
    /// GitHub cannot be reached: what is kept, if anything, is still used.
    Offline,
    Failed {
        why: String,
        detail: Option<String>,
    },
}

impl Failure {
    fn failed(why: impl Into<String>) -> Failure {
        Failure::Failed {
            why: why.into(),
            detail: None,
        }
    }

    fn api(e: ApiError, repository: &str) -> Failure {
        match e {
            ApiError::Offline => Failure::Offline,
            e => Failure::Failed {
                why: e.said(repository),
                detail: e.detail(),
            },
        }
    }

    fn not_expected(detail: impl Into<String>) -> Failure {
        Failure::Failed {
            why: "was not the file expected".into(),
            detail: Some(detail.into()),
        }
    }

    pub fn why(&self) -> &str {
        match self {
            Failure::Unpublished(why) | Failure::Failed { why, .. } => why,
            Failure::Offline => OFFLINE,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Kept {
    repository: String,
    commit: String,
    /// Every file, by its path from the kept folder with `/` between its parts.
    #[serde(default)]
    files: Vec<KeptFile>,
    /// Every link, and where it goes.
    #[serde(default)]
    links: Vec<KeptLink>,
    /// The rules the commit does not have.
    #[serde(default)]
    missing: Vec<String>,
    #[serde(default)]
    archive: Option<KeptArchive>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct KeptFile {
    path: String,
    sha256: String,
    size: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct KeptLink {
    path: String,
    target: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct KeptArchive {
    /// The release's asset it was downloaded as.
    #[serde(default)]
    asset: u64,
    name: String,
    sha256: String,
    size: u64,
    /// The program, from the kept folder, with `/` between its parts.
    program: String,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub(crate) fn sha256_of(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

/// A name each system reads as itself: no character Windows reserves or reads as a separator, a
/// drive or a stream, no control character, no name Windows keeps for a device, and no dot or
/// space at the end, which Windows drops.
fn plain_name(s: &str) -> bool {
    const DEVICES: [&str; 4] = ["CON", "PRN", "AUX", "NUL"];
    let stem = s
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    let numbered = |p: &str| {
        stem.strip_prefix(p).is_some_and(|d| {
            d.len() == 1 && d.chars().all(|c| c.is_ascii_digit() || "¹²³".contains(c))
        }) || stem
            .strip_prefix(p)
            .is_some_and(|d| ["¹", "²", "³"].contains(&d))
    };
    !s.is_empty()
        && !s
            .chars()
            .any(|c| c.is_control() || "<>:\"|?*\\".contains(c))
        && !s.ends_with('.')
        && !s.ends_with(' ')
        && !DEVICES.contains(&stem.as_str())
        && !numbered("COM")
        && !numbered("LPT")
}

/// A path in an archive or a repository, made of plain names only: never absolute, never `..`,
/// and nothing any system would read as another name ([`plain_name`]).
fn plain(path: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            Component::CurDir => {}
            Component::Normal(n) => {
                let s = n.to_str()?;
                if !plain_name(s) {
                    return None;
                }
                out.push(s);
            }
            _ => return None,
        }
    }
    Some(out)
}

/// A plain path with `/` between its parts, as it is kept.
fn slashed(path: &Path) -> String {
    path.components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

/// The folder each kind of tooling of a source is kept in.
fn kept_in(root: &Path, source: &str, what: &str) -> PathBuf {
    root.join(source).join(what)
}

/// The file that names the folder in use for `commit`.
fn pointer(parent: &Path, commit: &str) -> PathBuf {
    parent.join(format!("{commit}.current"))
}

/// What the pointer for a commit says.
#[derive(Debug, PartialEq)]
enum Pointer {
    /// There is none: nothing is in use.
    Missing,
    /// It names this folder.
    At(PathBuf),
    /// It could not be read now, or says what no pointer here says: nothing is known.
    Doubt,
}

/// What the pointer for `commit` says.
fn pointed(parent: &Path, commit: &str) -> Pointer {
    let name = match fs::read_to_string(pointer(parent, commit)) {
        Ok(name) => name,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Pointer::Missing,
        Err(_) => return Pointer::Doubt,
    };
    let name = name.trim();
    match name.strip_prefix(commit).and_then(|v| v.strip_prefix('.')) {
        Some(v) if is_version(v) => Pointer::At(parent.join(name)),
        _ => Pointer::Doubt,
    }
}

fn is_version(v: &str) -> bool {
    !v.is_empty() && v.chars().all(|c| c.is_ascii_hexdigit())
}

/// The folder in use for `commit`, as its pointer names it.
fn current(parent: &Path, commit: &str) -> Option<PathBuf> {
    match pointed(parent, commit) {
        Pointer::At(dir) => Some(dir),
        _ => None,
    }
}

#[cfg(test)]
thread_local! {
    /// Makes the next switch fail, as a full disk or a crash would.
    pub static FAIL_SWITCH: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// The file a version is held by: a run holds it shared, and only who holds it alone may remove
/// the version. A lock of the system's own, so that it holds across every instance of the app.
fn lease_file(dir: &Path) -> PathBuf {
    let mut name = dir.file_name().unwrap_or_default().to_os_string();
    name.push(".lease");
    dir.with_file_name(name)
}

fn open_lease(dir: &Path) -> io::Result<fs::File> {
    fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(lease_file(dir))
}

/// A version held while a run uses it: what is no longer in use is removed only once no lease
/// holds it, in this instance of the app or another. Held across the launch and the whole run;
/// when the last one lets go, what is no longer in use is removed.
#[derive(Debug)]
pub struct Lease {
    file: Option<fs::File>,
    parent: PathBuf,
    commit: String,
    dir: PathBuf,
}

/// How long a lock that looks held is waited for, where it is only expected to be free: when a
/// process starts anywhere in the app, it shares every file the app has open, the locks among
/// them, until it runs its program. A lock let go in that moment is free a few milliseconds later.
const SHARED_WHILE_STARTING: Duration = Duration::from_millis(500);

impl Lease {
    /// Holds `dir`, a version of `commit` in `parent`. Waits a moment for a cleanup that holds it
    /// alone; when that cleanup removed it, the caller finds it gone from the pointer.
    fn take(parent: &Path, commit: &str, dir: &Path) -> io::Result<Lease> {
        let file = open_lease(dir)?;
        // Like the fetch lock, one let go is free a few milliseconds after a process starts.
        let until = Instant::now() + SHARED_WHILE_STARTING;
        loop {
            match file.try_lock_shared() {
                Ok(()) => break,
                Err(fs::TryLockError::WouldBlock) if Instant::now() < until => {
                    std::thread::sleep(Duration::from_millis(5))
                }
                Err(fs::TryLockError::WouldBlock) => {
                    return Err(io::Error::new(
                        io::ErrorKind::WouldBlock,
                        "it is being removed",
                    ))
                }
                Err(fs::TryLockError::Error(e)) => return Err(e),
            }
        }
        Ok(Lease {
            file: Some(file),
            parent: parent.to_path_buf(),
            commit: commit.to_owned(),
            dir: dir.to_path_buf(),
        })
    }
}

#[cfg(test)]
impl Lease {
    /// Holds `dir` as a run does, for a test of what holds it.
    pub fn held(dir: &Path) -> Lease {
        let file = open_lease(dir).unwrap();
        file.try_lock_shared().unwrap();
        let parent = dir.parent().unwrap().to_owned();
        let commit = "held-by-a-test";
        // A pointer that is in doubt: letting go of the test's lease removes nothing.
        fs::write(pointer(&parent, commit), "a test's").unwrap();
        Lease {
            file: Some(file),
            parent,
            commit: commit.into(),
            dir: dir.to_owned(),
        }
    }
}

/// Whether a run holds `dir`.
#[cfg(test)]
pub fn is_held(dir: &Path) -> bool {
    open_lease(dir).is_ok_and(|f| f.try_lock().is_err())
}

impl Drop for Lease {
    fn drop(&mut self) {
        drop(self.file.take());
        // The locks are waited for a moment, as a process being started may share them: one
        // that is really held is a fetch, which removes what it can itself, or another run of
        // this version, which removes it when it lets go.
        let Ok(_lock) = Lock::take(&self.parent.join("fetch")) else {
            return;
        };
        match pointed(&self.parent, &self.commit) {
            Pointer::At(dir) if dir == self.dir => {}
            Pointer::Doubt => return,
            _ => remove_unheld_within(&self.dir, SHARED_WHILE_STARTING),
        }
        sweep(&self.parent, &self.commit);
    }
}

/// Removes `dir`, a version no longer in use, unless a run holds it.
fn remove_unheld(dir: &Path) {
    remove_unheld_within(dir, Duration::ZERO)
}

/// [`remove_unheld`], waiting up to `wait` for its lease file to be free.
fn remove_unheld_within(dir: &Path, wait: Duration) {
    let Ok(file) = open_lease(dir) else { return };
    let until = Instant::now() + wait;
    let free = loop {
        match file.try_lock() {
            Ok(()) => break true,
            Err(fs::TryLockError::WouldBlock) if Instant::now() < until => {
                std::thread::sleep(Duration::from_millis(5))
            }
            Err(_) => break false,
        }
    };
    if free {
        if fs::symlink_metadata(dir).is_ok() {
            let _ = fs::remove_dir_all(dir);
        }
        if fs::symlink_metadata(dir).is_err() {
            let _ = fs::remove_file(lease_file(dir));
        }
    }
}

/// Removes the versions of `commit` that are not in use and that no run holds. Called with the
/// lock held. When the pointer cannot be read now, nothing is removed.
fn sweep(parent: &Path, commit: &str) {
    let in_use = match pointed(parent, commit) {
        Pointer::Doubt => return,
        Pointer::Missing => None,
        Pointer::At(dir) => Some(dir),
    };
    let Ok(entries) = fs::read_dir(parent) else {
        return;
    };
    let prefix = format!("{commit}.");
    for e in entries.flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        let Some(rest) = n.strip_prefix(&prefix) else {
            continue;
        };
        let version = rest.strip_suffix(".lease").unwrap_or(rest);
        if !is_version(version) {
            continue;
        }
        let dir = parent.join(format!("{prefix}{version}"));
        if in_use.as_deref() != Some(dir.as_path()) {
            remove_unheld(&dir);
        }
    }
}

/// What earlier attempts and runs left in `root`: versions no longer in use that nothing holds.
/// Each folder is cleaned only when its lock is free now; none is waited for.
pub fn tidy(root: &Path) {
    let Ok(sources) = fs::read_dir(root) else {
        return;
    };
    for source in sources.flatten() {
        for what in ["rules", "runner"] {
            let parent = source.path().join(what);
            let Ok(entries) = fs::read_dir(&parent) else {
                continue;
            };
            let commits: std::collections::BTreeSet<String> = entries
                .flatten()
                .filter_map(|e| {
                    let n = e.file_name().to_string_lossy().into_owned();
                    let (commit, _) = n.split_once('.')?;
                    commit_ok(commit).then(|| commit.to_owned())
                })
                .collect();
            if commits.is_empty() {
                continue;
            }
            if let Ok(_lock) = Lock::try_now(&parent.join("fetch")) {
                for commit in &commits {
                    sweep(&parent, commit);
                }
            }
        }
    }
}

/// Takes `dir` out of use for `commit`, when it still is: the next check offers a download of it
/// again. Called when it was found changed; says why when it could not be.
fn put_out_of_use(parent: &Path, commit: &str, dir: &Path) -> Result<(), String> {
    let _lock = locked(parent).map_err(|f| f.why().to_owned())?;
    match pointed(parent, commit) {
        Pointer::At(d) if d == dir => {
            fs::remove_file(pointer(parent, commit)).map_err(|e| e.to_string())?
        }
        Pointer::Doubt => return Err("what is in use could not be read".into()),
        _ => {}
    }
    sweep(parent, commit);
    Ok(())
}

/// Puts `made`, checked already, in use for `commit`: moved next to what is in use under a name
/// of its own, then the pointer is replaced in one step. Until then what was in use stays in use;
/// when anything fails it still is, and `made` is gone. What is no longer in use is removed
/// after, unless a run holds it. Called with the lock held.
fn switch_to(made: &Path, parent: &Path, commit: &str) -> io::Result<PathBuf> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let name = format!("{commit}.{nanos:x}");
    let dir = parent.join(&name);
    fs::rename(made, &dir)?;
    let next = staging(parent);
    let switched = (|| {
        #[cfg(test)]
        if FAIL_SWITCH.with(|f| f.replace(false)) {
            return Err(io::Error::other("the switch failed"));
        }
        fs::write(&next, &name)?;
        fs::rename(&next, pointer(parent, commit))
    })();
    if let Err(e) = switched {
        let _ = fs::remove_file(&next);
        let _ = fs::remove_dir_all(&dir);
        return Err(e);
    }
    sweep(parent, commit);
    Ok(dir)
}

/// Removes a folder of this attempt's own, whatever happened.
struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn locked(parent: &Path) -> Result<Lock, Failure> {
    Lock::take(&parent.join("fetch")).map_err(|f| Failure::failed(f.why))
}

/// Everything in `dir` but [`KEPT`] itself: files by their path with `/` and their metadata, and
/// links by their path with where they go. Anything else there is an error of kind `InvalidData`.
type Found = (Vec<(String, fs::Metadata)>, Vec<(String, PathBuf)>);

fn walk(dir: &Path) -> io::Result<Found> {
    let mut files = vec![];
    let mut links = vec![];
    let mut stack = vec![PathBuf::new()];
    while let Some(rel) = stack.pop() {
        for e in fs::read_dir(dir.join(&rel))? {
            let rel = rel.join(e?.file_name());
            let meta = fs::symlink_metadata(dir.join(&rel))?;
            if meta.is_dir() {
                stack.push(rel);
            } else if meta.is_symlink() {
                links.push((slashed(&rel), fs::read_link(dir.join(&rel))?));
            } else if meta.is_file() {
                if rel != Path::new(KEPT) {
                    files.push((slashed(&rel), meta));
                }
            } else {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("{} is neither a file nor a folder", slashed(&rel)),
                ));
            }
        }
    }
    Ok((files, links))
}

/// GitHub answers "not found" both for what is not there and for a repository the account cannot
/// open: this tells which.
fn can_open(api: &dyn Api, t: &Tooling) -> Result<(), Failure> {
    match get_bytes(api, &repo_at(t), JSON, MOST_JSON) {
        Ok(Some(_)) => Ok(()),
        Ok(None) => Err(Failure::api(ApiError::NoAccess, &t.repository)),
        Err(e) => Err(Failure::api(e, &t.repository)),
    }
}

// ---------------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------------

/// The rules of a source, as checked: each contract file as [`flows::read_contract`] would give
/// it, one SHA-256 for them all, and the folder they were read from.
#[derive(Debug, Clone, PartialEq)]
pub struct Rules {
    pub files: Vec<ContractFile>,
    pub sha256: String,
    pub dir: PathBuf,
}

/// One SHA-256 for all the rules: of the list of their files and theirs, one a line, as
/// `SHA256SUMS` would list them.
fn rules_sha(kept: &Kept) -> String {
    let mut lines: Vec<String> = kept
        .files
        .iter()
        .map(|f| format!("{}  {}\n", f.sha256, f.path))
        .collect();
    lines.sort();
    sha256_of(lines.concat().as_bytes())
}

/// The paths `source`'s rules must have, in the order they are read, from what was kept: each
/// fixed one, which was fetched or missing, and the listed ones that were fetched. `None` when
/// the list is not that.
fn rules_order(source: &str, kept: &Kept) -> Option<Vec<(String, String)>> {
    let (fixed, listed) = flows::contract_places(source)?;
    let fetched: HashMap<&str, usize> = kept.files.iter().map(|f| (f.path.as_str(), 0)).collect();
    if fetched.len() != kept.files.len() {
        return None;
    }
    let mut order = vec![];
    for (name, path) in &fixed {
        let had = fetched.contains_key(path) as u8 + kept.missing.iter().any(|m| m == path) as u8;
        if had != 1 {
            return None;
        }
        order.push((name.to_string(), path.to_string()));
    }
    let mut more: Vec<&str> = kept
        .files
        .iter()
        .map(|f| f.path.as_str())
        .filter(|p| !fixed.iter().any(|(_, f)| f == p))
        .collect();
    for p in &more {
        let name = listed.and_then(|folder| p.strip_prefix(folder)?.strip_prefix('/'))?;
        if !name.ends_with(".json") || name.contains('/') {
            return None;
        }
    }
    if kept.missing.len() > fixed.len() {
        return None;
    }
    more.sort();
    order.extend(more.into_iter().map(|p| (p.to_owned(), p.to_owned())));
    Some(order)
}

/// The rules kept for `t`, read and checked: every file that was fetched, unchanged, and nothing
/// else there.
pub fn kept_rules(root: &Path, source: &str, t: &Tooling) -> Option<Rules> {
    rules_at(
        &current(&kept_in(root, source, "rules"), &t.commit)?,
        source,
        t,
    )
}

/// The rules in `dir`, read and checked.
fn rules_at(dir: &Path, source: &str, t: &Tooling) -> Option<Rules> {
    let dir = dir.to_path_buf();
    let kept: Kept = serde_json::from_slice(&fs::read(dir.join(KEPT)).ok()?).ok()?;
    if kept.repository != t.repository || kept.commit != t.commit || kept.archive.is_some() {
        return None;
    }
    let order = rules_order(source, &kept)?;
    let (there, links) = walk(&dir).ok()?;
    if !links.is_empty() || there.len() != kept.files.len() {
        return None;
    }
    let sums: HashMap<&str, &str> = kept
        .files
        .iter()
        .map(|f| (f.path.as_str(), f.sha256.as_str()))
        .collect();
    let mut files = vec![];
    for (name, path) in order {
        let Some(sum) = sums.get(path.as_str()) else {
            files.push(ContractFile::Missing { name });
            continue;
        };
        let bytes = fs::read(dir.join(plain(Path::new(&path))?)).ok()?;
        if sha256_of(&bytes) != *sum {
            return None;
        }
        files.push(match String::from_utf8(bytes) {
            Ok(text) => ContractFile::Present { name, text },
            Err(_) => ContractFile::Unreadable {
                name,
                message: "it is not text".into(),
            },
        });
    }
    Some(Rules {
        files,
        sha256: rules_sha(&kept),
        dir,
    })
}

/// Fetches `source`'s contract files at `t`'s commit, unless they are kept already. A file the
/// commit does not have is read as missing.
pub fn fetch_rules(
    api: &dyn Api,
    root: &Path,
    source: &str,
    t: &Tooling,
) -> Result<Rules, Failure> {
    if let Some(kept) = kept_rules(root, source, t) {
        return Ok(kept);
    }
    let (fixed, listed) = flows::contract_places(source)
        .ok_or_else(|| Failure::failed(format!("{source} is no source")))?;
    let parent = kept_in(root, source, "rules");
    let _lock = locked(&parent)?;
    if let Some(kept) = kept_rules(root, source, t) {
        return Ok(kept);
    }
    can_open(api, t)?;
    let fail = |e| Failure::api(e, &t.repository);
    let mut paths: Vec<String> = fixed.iter().map(|&(_, p)| p.to_owned()).collect();
    if let Some(folder) = listed {
        if let Some(bytes) =
            get_bytes(api, &contents_at(t, folder), JSON, MOST_JSON).map_err(fail)?
        {
            let list: Vec<Value> = serde_json::from_slice(&bytes).map_err(|_| {
                Failure::failed(format!("GitHub's list of {folder} could not be read"))
            })?;
            let mut names: Vec<&str> = list
                .iter()
                .filter(|e| e.get("type").and_then(Value::as_str) == Some("file"))
                .filter_map(|e| e.get("name").and_then(Value::as_str))
                .filter(|n| {
                    n.ends_with(".json")
                        && plain(Path::new(n)).is_some_and(|p| p.components().count() == 1)
                })
                .collect();
            if names.len() > MOST_LISTED {
                return Err(Failure::failed(format!(
                    "{folder} has more than {MOST_LISTED} manifests"
                )));
            }
            names.sort();
            names.dedup();
            paths.extend(names.into_iter().map(|n| format!("{folder}/{n}")));
        }
    }
    let made = Scratch(staging(&parent));
    let mut kept = Kept {
        repository: t.repository.clone(),
        commit: t.commit.clone(),
        files: vec![],
        links: vec![],
        missing: vec![],
        archive: None,
    };
    let io_fail = |e: io::Error| Failure::failed(e.to_string());
    fs::create_dir_all(&made.0).map_err(io_fail)?;
    for path in paths {
        let Some(bytes) = get_bytes(api, &contents_at(t, &path), RAW, MOST_FILE).map_err(fail)?
        else {
            kept.missing.push(path);
            continue;
        };
        let to = made.0.join(plain(Path::new(&path)).expect("a plain path"));
        fs::create_dir_all(to.parent().expect("in a folder")).map_err(io_fail)?;
        fs::write(&to, &bytes).map_err(io_fail)?;
        kept.files.push(KeptFile {
            sha256: sha256_of(&bytes),
            size: bytes.len() as u64,
            path,
        });
    }
    kept.missing.retain(|m| fixed.iter().any(|&(_, p)| p == m));
    let text = serde_json::to_vec_pretty(&kept).expect("serializes");
    fs::write(made.0.join(KEPT), text).map_err(io_fail)?;
    // Checked as they will be read, before they take the place of what is in use.
    let rules = rules_at(&made.0, source, t)
        .ok_or_else(|| Failure::failed("the rules could not be read back"))?;
    let dir = switch_to(&made.0, &parent, &t.commit).map_err(io_fail)?;
    Ok(Rules { dir, ..rules })
}

// ---------------------------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Asset {
    pub id: u64,
    pub name: String,
    pub size: u64,
}

/// A release's archive for this computer, and its `SHA256SUMS`.
#[derive(Debug, Clone, PartialEq)]
pub struct Release {
    pub archive: Asset,
    pub sums: Asset,
}

/// The archive's name for `system`, and the folder in it.
pub fn folder_of(system: &str) -> String {
    format!("tamma-flow-runner-{system}")
}

/// The commit a tag is on.
fn tagged(api: &dyn Api, t: &Tooling) -> Result<Option<String>, ApiError> {
    let at = format!("{}/git/ref/tags/{}", repo_at(t), encoded(&t.tag()));
    let Some(bytes) = get_bytes(api, &at, JSON, MOST_JSON)? else {
        return Ok(None);
    };
    let v: Value = serde_json::from_slice(&bytes).unwrap_or_default();
    let object = |v: &Value| {
        let o = v.get("object")?;
        Some((
            o.get("type")?.as_str()?.to_owned(),
            o.get("sha")?.as_str()?.to_owned(),
        ))
    };
    match object(&v) {
        Some((kind, sha)) if kind == "commit" => Ok(Some(sha)),
        // An annotated tag: what it is on.
        Some((kind, sha)) if kind == "tag" && commit_ok(&sha) => {
            let at = format!("{}/git/tags/{sha}", repo_at(t));
            let tag: Value = get_bytes(api, &at, JSON, MOST_JSON)?
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or_default();
            Ok(object(&tag).filter(|(k, _)| k == "commit").map(|(_, s)| s))
        }
        _ => Ok(None),
    }
}

/// The release of `t`'s runner, for `system`: what it is, and how big, without downloading it.
/// Its tag must be on `t`'s commit itself.
/// A system as the page names it.
pub(crate) fn computer(system: &str) -> &'static str {
    match system {
        "aarch64-apple-darwin" => "a Mac with Apple silicon",
        "x86_64-apple-darwin" => "an Intel Mac",
        "x86_64-pc-windows-msvc" => "Windows",
        "x86_64-unknown-linux-gnu" => "Linux",
        _ => "this computer",
    }
}

pub fn release(api: &dyn Api, t: &Tooling, system: &str) -> Result<Release, Failure> {
    let at = format!("{}/releases/tags/{}", repo_at(t), encoded(&t.tag()));
    let bytes = match get_bytes(api, &at, JSON, MOST_JSON) {
        Ok(Some(b)) => b,
        Ok(None) => {
            can_open(api, t)?;
            return Err(Failure::Unpublished(format!(
                "{} has no release {} yet",
                t.repository,
                t.tag()
            )));
        }
        Err(e) => return Err(Failure::api(e, &t.repository)),
    };
    let v: Value = serde_json::from_slice(&bytes)
        .map_err(|_| Failure::failed("GitHub's answer about the release could not be read"))?;
    let asset = |name: &str| {
        v.get("assets")?
            .as_array()?
            .iter()
            .find(|a| a.get("name").and_then(Value::as_str) == Some(name))
            .and_then(|a| {
                Some(Asset {
                    id: a.get("id")?.as_u64()?,
                    name: name.to_owned(),
                    size: a.get("size")?.as_u64()?,
                })
            })
    };
    let name = format!("{}.tar.gz", folder_of(system));
    let found = match (asset(&name), asset("SHA256SUMS")) {
        (Some(archive), Some(sums)) => Release { archive, sums },
        (None, _) => {
            // Older releases were not built for every system: that is no error.
            return Err(Failure::Unpublished(format!(
                "not available for this version on {}",
                computer(system)
            )));
        }
        (_, None) => {
            return Err(Failure::Unpublished(format!(
                "release {} has no SHA256SUMS",
                t.tag()
            )))
        }
    };
    match tagged(api, t).map_err(|e| Failure::api(e, &t.repository))? {
        Some(sha) if sha == t.commit => Ok(found),
        on => Err(Failure::not_expected(format!(
            "its tag {} is on {}, not on {}",
            t.tag(),
            on.as_deref().unwrap_or("no commit"),
            t.commit
        ))),
    }
}

/// The SHA-256 `SHA256SUMS` gives for `name`.
pub fn sum_for(sums: &str, name: &str) -> Option<String> {
    sums.lines().find_map(|line| {
        let (sum, file) = line.trim().split_once(char::is_whitespace)?;
        let file = file.trim_start().trim_start_matches('*');
        (file == name && sum.len() == 64 && sum.chars().all(|c| c.is_ascii_hexdigit()))
            .then(|| sum.to_ascii_lowercase())
    })
}

/// Writes and counts the bytes, and their SHA-256, on the way.
struct Hashing<W> {
    to: W,
    sha: Sha256,
    n: u64,
    /// Told how many bytes have come, as they come.
    seen: Option<Arc<AtomicU64>>,
}

impl<W: Write> Hashing<W> {
    fn new(to: W) -> Self {
        Hashing {
            to,
            sha: Sha256::new(),
            n: 0,
            seen: None,
        }
    }
}

impl<W: Write> Write for Hashing<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.to.write(buf)?;
        self.sha.update(&buf[..n]);
        self.n += n as u64;
        if let Some(seen) = &self.seen {
            seen.store(self.n, Ordering::Relaxed);
        }
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.to.flush()
    }
}

/// Reads at most `left` bytes, and fails on more.
struct Bounded<R> {
    from: R,
    left: u64,
}

impl<R: Read> Read for Bounded<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.from.read(buf)?;
        self.left = self
            .left
            .checked_sub(n as u64)
            .ok_or_else(|| io::Error::other("the archive unpacks to more than it should"))?;
        Ok(n)
    }
}

/// A link's target, from the link's own folder, that goes only down: to a file or folder next to
/// it or below. Such a link, and any chain of them, stays inside the folder it is in.
fn goes_down(target: &Path) -> bool {
    !target.as_os_str().is_empty()
        && target
            .components()
            .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
}

/// A path from the archive's own bytes: UTF-8, and nothing after a NUL.
fn path_of(bytes: &[u8]) -> Result<PathBuf, String> {
    let bytes = bytes.split(|&b| b == 0).next().unwrap_or_default();
    std::str::from_utf8(bytes)
        .map(PathBuf::from)
        .map_err(|_| "the archive has a name that is not text".to_owned())
}

/// What a PAX record is for here.
enum Pax {
    Path,
    Link,
    /// What is about the file but changes nothing written: times, owners, attributes.
    Ignored,
    Refused,
}

/// What a PAX record `key` is for, wherever it is: a name or a link's target only for the entry
/// it is before, never for all of them; what is about owners, times and attributes is left out;
/// anything else, such as another size or a sparse file, is refused.
fn pax_use(key: &str, global: bool) -> Pax {
    match key {
        "path" if !global => Pax::Path,
        "linkpath" if !global => Pax::Link,
        "mtime" | "atime" | "ctime" | "uid" | "gid" | "uname" | "gname" | "comment" => Pax::Ignored,
        k if ["SCHILY.xattr.", "LIBARCHIVE.xattr."]
            .iter()
            .any(|p| k.starts_with(p)) =>
        {
            Pax::Ignored
        }
        _ => Pax::Refused,
    }
}

/// What was unpacked: every file with its SHA-256, and every link.
struct Unpacked {
    files: Vec<KeptFile>,
    links: Vec<KeptLink>,
}

/// Unpacks a `.tar.gz` from `archive` into `into`, where everything must be in the folder
/// `top`. Nothing is written outside it: no absolute paths, no `..`, no hard links, no links but
/// to what is next to or below them, and nothing written through a link. The whole stream, the
/// names and the metadata are bounded by `limits`, before any of it is held.
fn unpack(archive: impl Read, into: &Path, top: &str, limits: &Limits) -> Result<Unpacked, String> {
    let stream = Bounded {
        from: flate2::read::GzDecoder::new(io::BufReader::new(archive)),
        left: limits.bytes,
    };
    let mut tar = tar::Archive::new(stream);
    fs::create_dir_all(into).map_err(|e| e.to_string())?;
    let mut out = Unpacked {
        files: vec![],
        links: vec![],
    };
    let mut count = 0;
    let unreadable = |e: io::Error| format!("the archive could not be read: {e}");
    let (mut long_path, mut long_link): (Option<Vec<u8>>, Option<Vec<u8>>) = (None, None);
    let mut seen: HashMap<String, (String, bool)> = HashMap::new();
    // The tar crate reads long names and metadata into memory itself unless it is told not to:
    // here they are read only once their size is known to be within the limit.
    for entry in tar.entries().map_err(unreadable)?.raw(true) {
        let mut entry = entry.map_err(unreadable)?;
        count += 1;
        if count > limits.entries {
            return Err(format!(
                "the archive has more than {} entries",
                limits.entries
            ));
        }
        let kind = entry.header().entry_type();
        let size = entry.size();
        let meta = |entry: &mut tar::Entry<_>| -> Result<Vec<u8>, String> {
            if size > limits.meta {
                return Err("the archive has a name or metadata longer than it should be".into());
            }
            let mut v = vec![];
            entry.read_to_end(&mut v).map_err(unreadable)?;
            Ok(v)
        };
        if kind.is_gnu_longname() {
            long_path = Some(meta(&mut entry)?);
            continue;
        }
        if kind.is_gnu_longlink() {
            long_link = Some(meta(&mut entry)?);
            continue;
        }
        if kind.is_pax_global_extensions() || kind.is_pax_local_extensions() {
            let global = kind.is_pax_global_extensions();
            let data = meta(&mut entry)?;
            for ext in tar::PaxExtensions::new(&data) {
                let ext = ext.map_err(unreadable)?;
                let key = ext
                    .key()
                    .map_err(|_| "the archive has metadata that is not text")?;
                match pax_use(key, global) {
                    Pax::Path => long_path = Some(ext.value_bytes().to_vec()),
                    Pax::Link => long_link = Some(ext.value_bytes().to_vec()),
                    Pax::Ignored => {}
                    Pax::Refused => {
                        return Err(format!("the archive has metadata not read here: {key}"))
                    }
                }
            }
            continue;
        }
        let raw = match long_path.take() {
            Some(p) => path_of(&p)?,
            None => path_of(&entry.path_bytes())?,
        };
        let link = match long_link.take() {
            Some(l) => Some(path_of(&l)?),
            None => entry.link_name_bytes().map(|l| path_of(&l)).transpose()?,
        };
        let rel = plain(&raw).ok_or_else(|| {
            format!(
                "the archive has a path outside its folder: {}",
                raw.display()
            )
        })?;
        if rel.as_os_str().is_empty() {
            continue;
        }
        if rel.components().next() != Some(Component::Normal(top.as_ref())) {
            return Err(format!(
                "the archive has something outside {top}: {}",
                raw.display()
            ));
        }
        // Nothing is written through a link the archive made.
        let mut on_the_way = into.to_path_buf();
        for c in rel.parent().into_iter().flat_map(Path::components) {
            on_the_way.push(c);
            if fs::symlink_metadata(&on_the_way).is_ok_and(|m| m.is_symlink()) {
                return Err(format!(
                    "the archive writes through a link: {}",
                    raw.display()
                ));
            }
        }
        // Two names that differ only in case are one where case is not told apart: the folders
        // a path goes through as much as the path itself.
        let mut so_far = PathBuf::new();
        let parts: Vec<_> = rel.components().collect();
        for (i, c) in parts.iter().enumerate() {
            so_far.push(c);
            let last = i + 1 == parts.len();
            let is_dir = !last || kind.is_dir();
            let name = slashed(&so_far);
            match seen.get(&name.to_lowercase()) {
                Some((was, dir)) if *was == name && *dir && is_dir => {}
                Some(_) => {
                    return Err(format!("the archive has two entries for {}", raw.display()))
                }
                None => {
                    seen.insert(name.to_lowercase(), (name, is_dir));
                }
            }
        }
        let dest = into.join(&rel);
        if kind.is_dir() {
            fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
        } else if kind.is_file() {
            fs::create_dir_all(dest.parent().expect("in a folder")).map_err(|e| e.to_string())?;
            let file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&dest)
                .map_err(|e| format!("{}: {e}", raw.display()))?;
            let mut to = Hashing::new(file);
            io::copy(&mut entry, &mut to).map_err(unreadable)?;
            to.flush().map_err(|e| e.to_string())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let runs = entry.header().mode().unwrap_or(0) & 0o111 != 0;
                let mode = if runs { 0o755 } else { 0o644 };
                fs::set_permissions(&dest, fs::Permissions::from_mode(mode))
                    .map_err(|e| e.to_string())?;
            }
            out.files.push(KeptFile {
                path: slashed(&rel),
                sha256: hex(&to.sha.finalize()),
                size: to.n,
            });
        } else if kind.is_symlink() {
            let target = link.ok_or("the archive has a link to nothing")?;
            if !goes_down(&target) || plain(&target).is_none() {
                return Err(format!(
                    "the archive has a link out of its folder: {}",
                    raw.display()
                ));
            }
            fs::create_dir_all(dest.parent().expect("in a folder")).map_err(|e| e.to_string())?;
            #[cfg(unix)]
            std::os::unix::fs::symlink(&target, &dest).map_err(|e| e.to_string())?;
            #[cfg(not(unix))]
            return Err(format!("the archive has a link: {}", raw.display()));
            #[allow(unreachable_code)]
            out.links.push(KeptLink {
                path: slashed(&rel),
                target: slashed(&target),
            });
        } else {
            return Err(format!(
                "the archive has something that is not a file, folder or link: {}",
                raw.display()
            ));
        }
    }
    Ok(out)
}

/// Takes away the mark macOS puts on what was downloaded, so that the runner starts without
/// asking: it is not signed. The downloads here do not make one; this is for any that did. Only
/// what is in `dir` itself: a link is not followed.
fn unquarantine(dir: &Path) {
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::ffi::OsStrExt;
        let mut stack = vec![dir.to_path_buf()];
        while let Some(at) = stack.pop() {
            if let Ok(c) = std::ffi::CString::new(at.as_os_str().as_bytes()) {
                // SAFETY: both are NUL-terminated strings that live through the call.
                unsafe {
                    libc::removexattr(
                        c.as_ptr(),
                        c"com.apple.quarantine".as_ptr(),
                        libc::XATTR_NOFOLLOW,
                    );
                }
            }
            if fs::symlink_metadata(&at).is_ok_and(|m| m.is_dir()) {
                if let Ok(entries) = fs::read_dir(&at) {
                    stack.extend(entries.flatten().map(|e| e.path()));
                }
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = dir;
}

/// Starts the runner as the release says to check it: `manifest --flows <an empty folder>`, which
/// ends with 0. Lite's has no `manifest`: it says what it is when asked `run` alone.
pub fn starts(program: &Path) -> Result<(), String> {
    let lite = program.file_stem().is_some_and(|stem| stem == LITE_PROGRAM);
    if lite {
        return crate::runner::lite_speaks(program, START_AT_MOST);
    }
    starts_within(program, START_AT_MOST)
}

/// [`starts`], within `at_most`. It gets of the editor's environment only what every run of a
/// runner gets, and it is started as the head of its own tree: what it leaves running, or all of
/// it when it takes too long, is stopped.
pub fn starts_within(program: &Path, at_most: Duration) -> Result<(), String> {
    let empty = staging(&std::env::temp_dir());
    fs::create_dir_all(&empty).map_err(|e| e.to_string())?;
    let _gone = Scratch(empty.clone());
    let mut command = Command::new(program);
    command
        .arg("manifest")
        .arg("--flows")
        .arg(&empty)
        .current_dir(program.parent().unwrap_or(Path::new(".")))
        .env_clear()
        .envs(
            ENVIRONMENT
                .iter()
                .filter_map(|name| Some((name, std::env::var_os(name)?))),
        )
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let (mut child, tree) =
        tree::spawn(&mut command).map_err(|e| format!("it could not start: {e}"))?;
    let tree = Arc::new(tree);
    let (tx, rx) = mpsc::channel();
    let waits = tree.clone();
    std::thread::spawn(move || {
        let _ = tx.send(waits.wait(&mut child));
    });
    match rx.recv_timeout(at_most) {
        Ok(Ok(s)) if s.success() => Ok(()),
        Ok(Ok(s)) => Err(match s.code() {
            Some(code) => format!("it ended with {code}"),
            None => "it was stopped".into(),
        }),
        Ok(Err(e)) => Err(e.to_string()),
        Err(_) => {
            tree.kill();
            let _ = rx.recv_timeout(Duration::from_secs(10));
            Err(format!("it did not end in {} seconds", at_most.as_secs()))
        }
    }
}

/// The runner kept for `t`: its program, and the SHA-256 of the archive it came from. `deep`
/// reads every file and checks its SHA-256, as before every launch; otherwise their names, kinds
/// and sizes are checked, as for what the page is told. Either way nothing may be there that was
/// not unpacked, and nothing unpacked may be missing.
pub fn kept_runner(
    root: &Path,
    source: &str,
    t: &Tooling,
    deep: bool,
) -> Option<(PathBuf, String)> {
    let dir = current(&kept_in(root, source, "runner"), &t.commit)?;
    runner_at(&dir, t, deep)
        .good()
        .map(|(program, a)| (program, a.sha256))
}

/// What a check of a kept runner found.
#[derive(Debug)]
enum Check {
    /// Every file as it was unpacked: its program, and the archive it came from.
    Good(PathBuf, KeptArchive),
    /// Found changed for certain: a file missing, added, of another size or another SHA-256.
    Changed(String),
    /// It could not be read now: nothing is known about it.
    Unsure(String),
}

impl Check {
    fn good(self) -> Option<(PathBuf, KeptArchive)> {
        match self {
            Check::Good(program, archive) => Some((program, archive)),
            _ => None,
        }
    }
}

/// An error reading a kept version: what is not there has changed; any other is no proof.
fn read_error(what: &str, e: io::Error) -> Check {
    match e.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::InvalidData => {
            Check::Changed(format!("{what}: {e}"))
        }
        _ => Check::Unsure(format!("{what}: {e}")),
    }
}

/// The runner in `dir`, checked as [`kept_runner`] says.
fn runner_at(dir: &Path, t: &Tooling, deep: bool) -> Check {
    let changed = |why: &str| Check::Changed(why.to_owned());
    let bytes = match fs::read(dir.join(KEPT)) {
        Ok(b) => b,
        Err(e) => return read_error(KEPT, e),
    };
    let Ok(kept) = serde_json::from_slice::<Kept>(&bytes) else {
        return changed("its list of files is not one");
    };
    if kept.repository != t.repository || kept.commit != t.commit {
        return changed("it is another version");
    }
    let Some(archive) = kept.archive else {
        return changed("it says no archive");
    };
    let (files, links) = match walk(dir) {
        Ok(found) => found,
        Err(e) => return read_error("its folder", e),
    };
    if files.len() != kept.files.len() || links.len() != kept.links.len() {
        return changed("files were added or removed");
    }
    let want: HashMap<&str, &KeptFile> = kept.files.iter().map(|f| (f.path.as_str(), f)).collect();
    for (path, meta) in &files {
        let Some(f) = want.get(path.as_str()) else {
            return Check::Changed(format!("{path} was not unpacked"));
        };
        if meta.len() != f.size {
            return Check::Changed(format!("{path} is another size"));
        }
        if deep {
            let Some(at) = plain(Path::new(path)) else {
                return Check::Changed(format!("{path} is no plain path"));
            };
            let mut to = Hashing::new(io::sink());
            let read = fs::File::open(dir.join(at)).and_then(|mut f| io::copy(&mut f, &mut to));
            if let Err(e) = read {
                return read_error(path, e);
            }
            if hex(&to.sha.finalize()) != f.sha256 {
                return Check::Changed(format!("{path} is another file"));
            }
        }
    }
    let goes: HashMap<&str, &str> = kept
        .links
        .iter()
        .map(|l| (l.path.as_str(), l.target.as_str()))
        .collect();
    for (path, target) in &links {
        if goes.get(path.as_str()) != Some(&slashed(target).as_str()) {
            return Check::Changed(format!("{path} goes elsewhere"));
        }
    }
    if !want.contains_key(archive.program.as_str()) {
        return changed("it has no program");
    }
    let Some(program) = plain(Path::new(&archive.program)) else {
        return changed("its program is no plain path");
    };
    Check::Good(dir.join(program), archive)
}

/// Why a kept runner cannot be launched.
#[derive(Debug, PartialEq)]
pub enum NotLaunchable {
    /// None is kept.
    Absent,
    /// It could not be read now; it stays as it is.
    Unsure(String),
    /// It was found changed, as `why` says. It is taken out of use, so that the page offers it
    /// again; when that could not be done, `taken_out` says why.
    Changed {
        why: String,
        taken_out: Result<(), String>,
    },
}

/// The runner kept for `t`, every file checked, as it is to be launched: its program, and a lease
/// to hold across the launch and the whole run. One found changed is taken out of use, so that
/// the page offers it again.
///
/// What this checks is the app's own folder in the person's app data, which only the person's own
/// programs can change: it finds what changed there by accident, such as a broken disk or a stray
/// program, before a run starts. It cannot keep a program of the person's from changing a file
/// between this check and the launch; nothing short of the system's own code signing could.
pub fn launchable(root: &Path, source: &str, t: &Tooling) -> Option<(PathBuf, Lease)> {
    launch_check(root, source, t).ok()
}

/// [`launchable`], saying why not. The version is held before it is checked, and then found
/// still in use, so that no cleanup removes it in between: one taken out of use in between is
/// looked for again.
pub fn launch_check(
    root: &Path,
    source: &str,
    t: &Tooling,
) -> Result<(PathBuf, Lease), NotLaunchable> {
    let parent = kept_in(root, source, "runner");
    let mut tries = 0;
    let (dir, lease) = loop {
        let dir = match pointed(&parent, &t.commit) {
            Pointer::Missing => return Err(NotLaunchable::Absent),
            Pointer::Doubt => {
                return Err(NotLaunchable::Unsure(
                    "what is in use could not be read".into(),
                ))
            }
            Pointer::At(dir) => dir,
        };
        let lease = Lease::take(&parent, &t.commit, &dir);
        if pointed(&parent, &t.commit) == Pointer::At(dir.clone()) {
            match lease {
                Ok(lease) => break (dir, lease),
                Err(e) => return Err(NotLaunchable::Unsure(e.to_string())),
            }
        }
        tries += 1;
        if tries == 3 {
            return Err(NotLaunchable::Unsure(
                "it is being replaced: try again in a moment".into(),
            ));
        }
    };
    match runner_at(&dir, t, true) {
        Check::Good(program, _) => Ok((program, lease)),
        Check::Unsure(why) => Err(NotLaunchable::Unsure(why)),
        Check::Changed(why) => {
            drop(lease);
            let taken_out = put_out_of_use(&parent, &t.commit, &dir);
            Err(NotLaunchable::Changed { why, taken_out })
        }
    }
}

/// Whether the runner kept for `t` is there with every file as it was unpacked; one that is not
/// is taken out of use, so that the page offers it again.
pub fn checked(root: &Path, source: &str, t: &Tooling) -> Result<(), NotLaunchable> {
    launch_check(root, source, t).map(|_| ())
}

/// The runner kept for `t`, every file checked, if it came as `shown`.
fn kept_as_shown(
    root: &Path,
    source: &str,
    t: &Tooling,
    shown: &Asset,
) -> Option<(PathBuf, String)> {
    let dir = current(&kept_in(root, source, "runner"), &t.commit)?;
    let (program, a) = runner_at(&dir, t, true).good()?;
    (a.asset == shown.id && a.name == shown.name && a.size == shown.size)
        .then_some((program, a.sha256))
}

/// Downloads `source`'s runner for `system`, unless it is kept already: its program, and the
/// SHA-256 of its archive. `shown` is the archive the person was shown; if the release has
/// another now, nothing is downloaded. `start` is how it is tried before it is kept
/// ([`starts`]).
#[allow(clippy::too_many_arguments)]
pub fn fetch_runner(
    api: &dyn Api,
    root: &Path,
    source: &str,
    t: &Tooling,
    system: &str,
    shown: &Asset,
    start: &dyn Fn(&Path) -> Result<(), String>,
    limits: &Limits,
) -> Result<(PathBuf, String), Failure> {
    fetch_runner_seen(api, root, source, t, system, shown, start, limits, None)
}

/// [`fetch_runner`], telling `seen` how many bytes of the archive have come, as they come.
#[allow(clippy::too_many_arguments)]
pub fn fetch_runner_seen(
    api: &dyn Api,
    root: &Path,
    source: &str,
    t: &Tooling,
    system: &str,
    shown: &Asset,
    start: &dyn Fn(&Path) -> Result<(), String>,
    limits: &Limits,
    seen: Option<Arc<AtomicU64>>,
) -> Result<(PathBuf, String), Failure> {
    if let Some(kept) = kept_as_shown(root, source, t, shown) {
        return Ok(kept);
    }
    let parent = kept_in(root, source, "runner");
    let _lock = locked(&parent)?;
    if let Some(kept) = kept_as_shown(root, source, t, shown) {
        return Ok(kept);
    }
    let rel = release(api, t, system)?;
    if &rel.archive != shown {
        return Err(Failure::Failed {
            why: "changed since it was shown: check again".into(),
            detail: Some(format!(
                "{} is {} bytes now, where {} bytes were shown",
                rel.archive.name, rel.archive.size, shown.size
            )),
        });
    }
    let not_downloaded = |e: ApiError| Failure::Failed {
        why: "could not be downloaded".into(),
        detail: Some(e.detail().unwrap_or_else(|| e.said(&t.repository))),
    };
    let sums = get_bytes(api, &asset_path(t, &rel.sums), BYTES, 64 * 1024)
        .map_err(not_downloaded)?
        .ok_or_else(|| not_downloaded(ApiError::Other("SHA256SUMS is not there".into())))?;
    let expected =
        sum_for(&String::from_utf8_lossy(&sums), &rel.archive.name).ok_or_else(|| {
            Failure::not_expected(format!("SHA256SUMS does not list {}", rel.archive.name))
        })?;

    let work = Scratch(staging(&parent));
    let io_fail = |e: io::Error| Failure::failed(e.to_string());
    fs::create_dir_all(&work.0).map_err(io_fail)?;
    // One handle, from the download to the unpacking: what is unpacked is what was checked.
    let file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(work.0.join(&rel.archive.name))
        .map_err(io_fail)?;
    let mut to = Hashing::new(file);
    to.seen = seen;
    let there = api
        .get(
            &asset_path(t, &rel.archive),
            BYTES,
            rel.archive.size,
            BIG,
            &mut to,
        )
        .map_err(not_downloaded)?;
    if !there {
        return Err(not_downloaded(ApiError::Other(format!(
            "{} is not there",
            rel.archive.name
        ))));
    }
    to.flush().map_err(io_fail)?;
    if to.n != rel.archive.size {
        return Err(not_downloaded(ApiError::Other(format!(
            "it ended after {} of {} bytes",
            to.n, rel.archive.size
        ))));
    }
    let got = hex(&to.sha.finalize());
    if got != expected {
        return Err(Failure::not_expected(format!(
            "SHA-256 {got}, where SHA256SUMS says {expected}"
        )));
    }
    let mut file = to.to;
    file.rewind().map_err(io_fail)?;

    let top = folder_of(system);
    let unpacked = work.0.join("unpacked");
    let made = unpack(&mut file, &unpacked, &top, limits).map_err(Failure::not_expected)?;
    drop(file);
    let mut says = vec![];
    if let Ok(f) = fs::File::open(unpacked.join(&top).join("COMMIT")) {
        let _ = f.take(129).read_to_end(&mut says);
    }
    if says.len() > 128 {
        return Err(Failure::not_expected(
            "its COMMIT file is longer than a commit",
        ));
    }
    let says = String::from_utf8_lossy(&says);
    let says = says.trim();
    if says != t.commit {
        return Err(Failure::not_expected(format!(
            "it says it was built from {:?}, not {}",
            says.chars().take(64).collect::<String>(),
            t.commit
        )));
    }
    let name = program_of(source);
    let program = format!("{top}/{name}");
    if !made.files.iter().any(|f| f.path == program) {
        return Err(Failure::not_expected(format!("it has no {name}")));
    }
    if source == "lite" {
        crate::runner::lite::release_layout(&unpacked.join(&top), system)
            .map_err(Failure::not_expected)?;
    }
    unquarantine(&unpacked);
    start(&unpacked.join(&top).join(&name)).map_err(|why| Failure::Failed {
        why: "did not start".into(),
        detail: Some(why),
    })?;
    let kept = Kept {
        repository: t.repository.clone(),
        commit: t.commit.clone(),
        files: made.files,
        links: made.links,
        missing: vec![],
        archive: Some(KeptArchive {
            asset: rel.archive.id,
            name: rel.archive.name.clone(),
            sha256: got,
            size: rel.archive.size,
            program,
        }),
    };
    fs::write(
        unpacked.join(KEPT),
        serde_json::to_vec_pretty(&kept).expect("serializes"),
    )
    .map_err(io_fail)?;
    // Its trial may have changed it: every file is checked again before it takes the place of
    // what is in use, which stays until then.
    if runner_at(&unpacked, t, true).good().is_none() {
        return Err(Failure::not_expected(
            "it changed its own files when it was tried",
        ));
    }
    let dir = switch_to(&unpacked, &parent, &t.commit).map_err(io_fail)?;
    let sha = kept.archive.map(|a| a.sha256).unwrap_or_default();
    Ok((dir.join(&top).join(name), sha))
}

fn asset_path(t: &Tooling, a: &Asset) -> String {
    format!("{}/releases/assets/{}", repo_at(t), a.id)
}

// ---------------------------------------------------------------------------------------------
// As the page is told
// ---------------------------------------------------------------------------------------------

/// One source's rules or runner, as the page lists them under Details.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fetched {
    pub source: String,
    /// `rules` or `runner`.
    pub what: String,
    /// The repository it comes from, when the flows name one.
    pub from: Option<String>,
    /// The commit.
    pub version: Option<String>,
    #[serde(flatten)]
    pub state: FetchedState,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "state",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum FetchedState {
    /// Kept on this computer and checked just now.
    Kept { sha256: String },
    /// Published, not downloaded yet: a runner, before a run needs it. The page asks for it by
    /// this asset and size, so that what is downloaded is what it showed.
    Available { asset: u64, size: u64 },
    /// Not published yet: never a failure.
    Unpublished { why: String },
    /// The last try failed. What was kept before, if anything, is still used.
    Failed { why: String, detail: Option<String> },
    /// Not asked about yet.
    Unknown,
}

impl From<Failure> for FetchedState {
    fn from(f: Failure) -> Self {
        match f {
            Failure::Unpublished(why) => FetchedState::Unpublished { why },
            Failure::Failed { why, detail } => FetchedState::Failed { why, detail },
            Failure::Offline => FetchedState::Failed {
                why: OFFLINE.into(),
                detail: None,
            },
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::Mutex;

    pub const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";

    /// Fetches the runner as the page asks for it: the archive the release has now, as shown.
    fn run_fetch(
        api: &dyn Api,
        root: &Path,
        source: &str,
        t: &Tooling,
        system: &str,
        start: &dyn Fn(&Path) -> Result<(), String>,
    ) -> Result<(PathBuf, String), Failure> {
        let shown = release(api, t, system).map(|r| r.archive).unwrap_or(Asset {
            id: 0,
            name: String::new(),
            size: 0,
        });
        fetch_runner(api, root, source, t, system, &shown, start, &LIMITS)
    }

    fn unpack_at(archive: &Path, into: &Path, top: &str) -> Result<(), String> {
        unpack(fs::File::open(archive).unwrap(), into, top, &LIMITS).map(drop)
    }

    /// The folder in use for `COMMIT` in `parent`.
    pub fn in_use(parent: &Path) -> PathBuf {
        current(parent, COMMIT).expect("one is in use")
    }

    static N: AtomicU32 = AtomicU32::new(0);

    pub fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "flow-editor-tools-{}-{}-{name}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    pub enum Answer {
        Found(Vec<u8>),
        Fail(ApiError),
    }

    /// GitHub as a test makes it: what is not given is not there.
    #[derive(Default)]
    pub struct MemoryApi {
        pub answers: Mutex<HashMap<String, Answer>>,
        pub asked: Mutex<Vec<String>>,
    }

    impl MemoryApi {
        pub fn has(&self, path: &str, bytes: impl Into<Vec<u8>>) {
            self.answers
                .lock()
                .unwrap()
                .insert(path.into(), Answer::Found(bytes.into()));
        }
        pub fn fails(&self, path: &str, e: ApiError) {
            self.answers
                .lock()
                .unwrap()
                .insert(path.into(), Answer::Fail(e));
        }
        pub fn asked(&self) -> Vec<String> {
            self.asked.lock().unwrap().clone()
        }
    }

    impl Api for MemoryApi {
        fn get(
            &self,
            path: &str,
            _accept: &str,
            most: u64,
            _at_most: Duration,
            to: &mut dyn Write,
        ) -> Result<bool, ApiError> {
            self.asked.lock().unwrap().push(path.into());
            match self.answers.lock().unwrap().get(path) {
                None => Ok(false),
                Some(Answer::Fail(e)) => Err(e.clone()),
                Some(Answer::Found(b)) => {
                    copy_most(&mut b.as_slice(), most, to)?;
                    Ok(true)
                }
            }
        }
    }

    pub fn tooling(repository: &str) -> Tooling {
        Tooling {
            repository: repository.into(),
            commit: COMMIT.into(),
        }
    }

    pub fn contents(t: &Tooling, path: &str) -> String {
        format!("repos/{}/contents/{path}?ref={}", t.repository, t.commit)
    }

    /// Brain's repository at the commit, made up: its two contract files.
    pub fn brain_repo(api: &MemoryApi, t: &Tooling) {
        api.has(&format!("repos/{}", t.repository), "{}");
        api.has(
            &contents(
                t,
                "apps/tamma-elsa/flows/brain/schema/brain-flow.schema.json",
            ),
            r#"{"title":"sample schema"}"#,
        );
        api.has(
            &contents(
                t,
                "apps/tamma-elsa/flows/brain/catalog/activity-catalog.json",
            ),
            r#"{"activities":[]}"#,
        );
    }

    #[test]
    fn the_flows_name_each_sources_tooling_or_none() {
        let named = tooling_of(&format!(
            r#"{{"sources":{{
                "brain":{{"tooling":{{"repository":"sample-org/brain","released":"{COMMIT}"}}}},
                "lite":{{"tooling":null}},
                "desktop":{{"tooling":{{"repository":"sample-org/desktop","released":"main"}}}}
            }}}}"#
        ))
        .unwrap();
        assert_eq!(named["brain"], Ok(Some(tooling("sample-org/brain"))));
        assert_eq!(named["lite"], Ok(None));
        assert!(named["desktop"].is_err(), "a branch is no commit");
        assert_eq!(tooling(COMMIT).tag(), "flow-runner-0123456");
        for bad in ["a/b/c", "../b", "a", "a/b c", "a/.."] {
            assert!(!repository_ok(bad), "{bad}");
        }
        assert!(tooling_of("not json").is_err());
        assert_eq!(tooling_of("{}").unwrap()["brain"], Ok(None));
    }

    #[test]
    fn rules_are_fetched_at_the_commit_and_read_as_the_contract() {
        let root = temp("rules");
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        brain_repo(&api, &t);
        let Rules {
            dir, sha256: sha, ..
        } = fetch_rules(&api, &root, "brain", &t).unwrap();
        assert_eq!(dir, in_use(&root.join("brain/rules")));
        assert_eq!(sha.len(), 64);
        let read = kept_rules(&root, "brain", &t).unwrap().files;
        assert_eq!(read, flows::read_contract("brain", &dir).unwrap());
        assert!(
            read.iter()
                .all(|f| matches!(f, flows::ContractFile::Present { .. })),
            "{read:?}"
        );
        assert!(api
            .asked()
            .iter()
            .all(|p| p == "repos/sample-org/brain" || p.ends_with(&format!("?ref={COMMIT}"))));

        // Kept: GitHub is not asked again.
        let before = api.asked().len();
        let again = fetch_rules(&api, &root, "brain", &t).unwrap();
        assert_eq!((again.dir, again.sha256), (dir.clone(), sha));
        assert_eq!(api.asked().len(), before);

        // Changed on this computer: fetched again.
        fs::write(
            dir.join("apps/tamma-elsa/flows/brain/catalog/activity-catalog.json"),
            "changed",
        )
        .unwrap();
        assert!(kept_rules(&root, "brain", &t).is_none());
        fetch_rules(&api, &root, "brain", &t).unwrap();
        assert!(api.asked().len() > before);
        assert!(kept_rules(&root, "brain", &t).is_some());
    }

    #[test]
    fn lites_release_manifests_are_listed_and_fetched_too() {
        let root = temp("lite");
        let api = MemoryApi::default();
        let t = tooling("sample-org/lite");
        api.has(&format!("repos/{}", t.repository), "{}");
        api.has(&contents(&t, "Cargo.toml"), "[workspace]\n");
        api.has(
            &contents(&t, "deploy/lite/releases"),
            r#"[{"name":"0.1.0.json","type":"file"},{"name":"notes.md","type":"file"},
                {"name":"old","type":"dir"},{"name":"0.2.0.json","type":"file"}]"#,
        );
        api.has(&contents(&t, "deploy/lite/releases/0.1.0.json"), "{}");
        api.has(&contents(&t, "deploy/lite/releases/0.2.0.json"), "{}");
        let Rules { dir, .. } = fetch_rules(&api, &root, "lite", &t).unwrap();
        let read = flows::read_contract("lite", &dir).unwrap();
        let names = |present: bool| -> Vec<String> {
            read.iter()
                .filter_map(|f| match f {
                    flows::ContractFile::Present { name, .. } if present => Some(name.clone()),
                    flows::ContractFile::Missing { name } if !present => Some(name.clone()),
                    _ => None,
                })
                .collect()
        };
        assert_eq!(
            names(true),
            [
                "Cargo.toml",
                "deploy/lite/releases/0.1.0.json",
                "deploy/lite/releases/0.2.0.json"
            ]
        );
        // What the commit does not have is read as missing, not a failure.
        assert_eq!(names(false).len(), 3);
    }

    #[test]
    fn a_failed_fetch_keeps_what_was_kept_and_leaves_nothing_half_made() {
        let root = temp("offline");
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        brain_repo(&api, &t);
        let Rules { dir: old, .. } = fetch_rules(&api, &root, "brain", &t).unwrap();

        let newer = Tooling {
            commit: "fedcba9876543210fedcba9876543210fedcba98".into(),
            ..t.clone()
        };
        api.fails(
            &contents(
                &newer,
                "apps/tamma-elsa/flows/brain/schema/brain-flow.schema.json",
            ),
            ApiError::Offline,
        );
        let e = fetch_rules(&api, &root, "brain", &newer).unwrap_err();
        assert_eq!(e.why(), "GitHub cannot be reached");
        assert!(kept_rules(&root, "brain", &t).is_some());
        assert!(old.exists());
        let mut left: Vec<_> = fs::read_dir(root.join("brain/rules"))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n != "fetch.lock")
            .collect();
        left.sort();
        assert_eq!(left.len(), 2, "{left:?}");
        assert_eq!(left[1], format!("{COMMIT}.current"));
        assert_eq!(old, in_use(&root.join("brain/rules")));
    }

    #[test]
    fn a_repository_the_account_cannot_open_is_said_so() {
        let root = temp("access");
        let api = MemoryApi::default();
        let t = tooling("sample-org/hidden");
        let e = fetch_rules(&api, &root, "brain", &t).unwrap_err();
        assert_eq!(e.why(), "this account cannot open sample-org/hidden");
        let e = release(&api, &t, "x86_64-unknown-linux-gnu").unwrap_err();
        assert_eq!(e.why(), "this account cannot open sample-org/hidden");
    }

    // ----- runner -----

    const SYSTEM: &str = "x86_64-unknown-linux-gnu";

    /// A `.tar.gz` of `entries`: (path, kind, contents or link target), written as given, even
    /// what the tar crate would refuse to write.
    pub fn targz(entries: &[(&str, tar::EntryType, &[u8])]) -> Vec<u8> {
        let gz = flate2::write::GzEncoder::new(vec![], flate2::Compression::fast());
        let mut b = tar::Builder::new(gz);
        for (path, kind, data) in entries {
            let mut h = tar::Header::new_gnu();
            let name = path.as_bytes();
            h.set_entry_type(*kind);
            if name.len() > 100 {
                // A longer name, as GNU tar writes it: in an entry of its own before.
                let mut long = tar::Header::new_gnu();
                long.as_old_mut().name[..13].copy_from_slice(b"././@LongLink");
                long.set_entry_type(tar::EntryType::GNULongName);
                long.set_mode(0o644);
                long.set_size(name.len() as u64 + 1);
                long.set_cksum();
                b.append(&long, [name, b"\0"].concat().as_slice()).unwrap();
                h.as_old_mut().name.copy_from_slice(&name[..100]);
            } else {
                h.as_old_mut().name[..name.len()].copy_from_slice(name);
            }
            h.set_mode(
                if path.ends_with("FlowRunner") || path.ends_with("tamma-brain-flows") {
                    0o755
                } else {
                    0o644
                },
            );
            if kind.is_symlink() || kind.is_hard_link() {
                h.set_link_name_literal(data).unwrap();
                h.set_size(0);
                h.set_cksum();
                b.append(&h, io::empty()).unwrap();
            } else {
                h.set_size(data.len() as u64);
                h.set_cksum();
                b.append(&h, *data).unwrap();
            }
        }
        b.into_inner().unwrap().finish().unwrap()
    }

    fn good_archive() -> Vec<u8> {
        archive_for(SYSTEM)
    }

    /// A runner's archive for `system`, as a release has it, made up.
    pub fn archive_for(system: &str) -> Vec<u8> {
        let top = folder_of(system);
        targz(&[
            (&format!("{top}/"), tar::EntryType::Directory, b""),
            (
                &format!("{top}/{PROGRAM}"),
                tar::EntryType::Regular,
                b"#!/bin/sh\nexit 0\n",
            ),
            (
                &format!("{top}/lib/sample.dll"),
                tar::EntryType::Regular,
                b"sample",
            ),
            (
                &format!("{top}/COMMIT"),
                tar::EntryType::Regular,
                format!("{COMMIT}\n").as_bytes(),
            ),
        ])
    }

    fn published(api: &MemoryApi, t: &Tooling, archive: &[u8], sum: &str) {
        published_for(api, t, archive, sum, SYSTEM)
    }

    /// A release of the runner at `t`, with `archive` for `system` and `SHA256SUMS` saying `sum`.
    pub fn published_for(api: &MemoryApi, t: &Tooling, archive: &[u8], sum: &str, system: &str) {
        let name = format!("{}.tar.gz", folder_of(system));
        api.has(&format!("repos/{}", t.repository), "{}");
        api.has(
            &format!("repos/{}/releases/tags/{}", t.repository, t.tag()),
            serde_json::json!({"assets": [
                {"id": 7, "name": "SHA256SUMS", "size": 200},
                {"id": 8, "name": name, "size": archive.len()},
                {"id": 9, "name": "tamma-flow-runner-another-system.tar.gz", "size": 1}
            ]})
            .to_string(),
        );
        api.has(
            &format!("repos/{}/releases/assets/7", t.repository),
            format!("{}  other.tar.gz\n{sum} *{name}\n", "0".repeat(64)),
        );
        api.has(
            &format!("repos/{}/releases/assets/8", t.repository),
            archive.to_vec(),
        );
        api.has(
            &format!("repos/{}/git/ref/tags/{}", t.repository, t.tag()),
            format!(r#"{{"object":{{"type":"commit","sha":"{}"}}}}"#, t.commit),
        );
    }

    fn started() -> impl Fn(&Path) -> Result<(), String> {
        |p: &Path| {
            assert!(p.ends_with(PROGRAM));
            Ok(())
        }
    }

    #[test]
    fn a_release_without_this_computers_archive_is_not_available_for_this_version() {
        // As Lite's releases before Windows was built: every other system, and no Windows.
        let api = MemoryApi::default();
        let t = tooling("sample-org/lite");
        published_for(&api, &t, b"x", &"0".repeat(64), "aarch64-apple-darwin");
        let e = release(&api, &t, "x86_64-pc-windows-msvc").unwrap_err();
        assert_eq!(
            e,
            Failure::Unpublished("not available for this version on Windows".into())
        );
        assert_eq!(
            FetchedState::from(e),
            FetchedState::Unpublished {
                why: "not available for this version on Windows".into()
            }
        );
    }

    /// The entries of Lite's archive for `system`, shaped as flow-runner-db3f458's (from its
    /// listing), made up: its own program, the Worker it starts, and with `wrangler` the wrangler
    /// it runs, with that system's workerd, which releases from db3f458 bring.
    pub fn lite_entries(system: &str, wrangler: bool) -> Vec<(String, tar::EntryType, Vec<u8>)> {
        let top = folder_of(system);
        let program = program_of("lite");
        let file = |path: &str, data: &[u8]| {
            (
                format!("{top}/{path}"),
                tar::EntryType::Regular,
                data.to_vec(),
            )
        };
        let mut entries = vec![
            (format!("{top}/"), tar::EntryType::Directory, b"".to_vec()),
            file(&program, b"#!/bin/sh\nexit 0\n"),
            file("lite-worker/index.js", b"export default {}"),
            file("lite-worker/index_bg.wasm", b"\0asm"),
            file("lite-worker/package.json", b"{}"),
            file("lite-worker/worker/shim.mjs", b"export {}"),
            file("COMMIT", format!("{COMMIT}\n").as_bytes()),
        ];
        if wrangler {
            let (workerd, exe) = crate::runner::lite::workerd_of(system).unwrap();
            entries.extend([
                file(
                    "wrangler/package.json",
                    br#"{"name":"tamma-flow-runner-wrangler","dependencies":{"wrangler":"4.169.1"}}"#,
                ),
                file("wrangler/package-lock.json", b"{}"),
                file(
                    "wrangler/node_modules/wrangler/package.json",
                    br#"{"name":"wrangler","version":"4.169.1"}"#,
                ),
                file("wrangler/node_modules/wrangler/bin/wrangler.js", b"// wrangler"),
                file(
                    &format!("wrangler/node_modules/@cloudflare/{workerd}/bin/{exe}"),
                    b"workerd",
                ),
            ]);
        }
        entries
    }

    /// Lite's archive for `system`, as [`lite_entries`] has it.
    pub fn lite_archive_for(system: &str, wrangler: bool) -> Vec<u8> {
        lite_archive_of(&lite_entries(system, wrangler))
    }

    pub fn lite_archive_of(entries: &[(String, tar::EntryType, Vec<u8>)]) -> Vec<u8> {
        let entries: Vec<_> = entries
            .iter()
            .map(|(p, k, d)| (p.as_str(), *k, d.as_slice()))
            .collect();
        targz(&entries)
    }

    #[test]
    fn a_release_of_lites_runner_is_kept_only_whole_as_db3f458_has_it() {
        let api = MemoryApi::default();
        let t = tooling("sample-org/lite");
        let fetch = |entries: &[(String, tar::EntryType, Vec<u8>)], name: &str| {
            let root = temp(name);
            let archive = lite_archive_of(entries);
            published(&api, &t, &archive, &sha256_of(&archive));
            run_fetch(&api, &root, "lite", &t, SYSTEM, &|_: &Path| Ok(()))
        };
        // As db3f458 has it, and as the older ones, which bring no wrangler.
        let (program, _) = fetch(&lite_entries(SYSTEM, true), "lite-whole").unwrap();
        let released = crate::runner::lite::released(&program);
        assert!(released.wrangler);
        let (program, _) = fetch(&lite_entries(SYSTEM, false), "lite-older").unwrap();
        assert!(!crate::runner::lite::released(&program).wrangler);

        let refused = |entries: Vec<(String, tar::EntryType, Vec<u8>)>, name: &str| {
            let e = fetch(&entries, name).unwrap_err();
            let Failure::Failed { why, detail } = e else {
                panic!("{e:?}")
            };
            format!("{why}: {}", detail.unwrap_or_default())
        };
        let without = |gone: &str| {
            let mut entries = lite_entries(SYSTEM, true);
            entries.retain(|(p, _, _)| !p.ends_with(gone));
            entries
        };
        // Its Worker.
        let e = refused(without("lite-worker/index.js"), "lite-no-worker");
        assert!(e.contains("lite-worker/index.js"), "{e}");
        // Its wrangler: what it says it is, its program, and the workerd of this system.
        let e = refused(without("bin/wrangler.js"), "lite-no-wrangler-js");
        assert!(e.contains("wrangler"), "{e}");
        let mut other = lite_entries(SYSTEM, true);
        for (path, _, data) in &mut other {
            if path.ends_with("node_modules/wrangler/package.json") {
                *data = br#"{"name":"wrangler","version":"4.1.0"}"#.to_vec();
            }
        }
        let e = refused(other, "lite-other-wrangler");
        assert!(e.contains("4.1.0") && e.contains("4.169.1"), "{e}");
        let (workerd, exe) = crate::runner::lite::workerd_of(SYSTEM).unwrap();
        let ours = format!("{workerd}/bin/{exe}");
        let e = refused(without(&ours), "lite-no-workerd");
        assert!(e.contains("workerd"), "{e}");
        // The workerd of another system is none.
        let (theirs, exe) = crate::runner::lite::workerd_of("x86_64-pc-windows-msvc").unwrap();
        let mut entries = without(&ours);
        let top = folder_of(SYSTEM);
        entries.push((
            format!("{top}/wrangler/node_modules/@cloudflare/{theirs}/bin/{exe}"),
            tar::EntryType::Regular,
            b"workerd".to_vec(),
        ));
        let e = refused(entries, "lite-their-workerd");
        assert!(e.contains("workerd"), "{e}");
    }

    #[test]
    fn lites_archive_has_its_own_program_and_brains_has_brains() {
        assert_eq!(program_of("brain"), PROGRAM);
        assert_eq!(program_of("desktop"), PROGRAM);
        assert_eq!(
            program_of("lite"),
            format!("tamma-brain-flows{}", std::env::consts::EXE_SUFFIX)
        );
        let root = temp("lite-program");
        let api = MemoryApi::default();
        let t = tooling("sample-org/lite");
        let archive = lite_archive_for(SYSTEM, true);
        published(&api, &t, &archive, &sha256_of(&archive));
        let tried = |p: &Path| {
            assert!(p.ends_with(program_of("lite")), "{}", p.display());
            Ok(())
        };
        let (program, _) = run_fetch(&api, &root, "lite", &t, SYSTEM, &tried).unwrap();
        assert!(program.ends_with(program_of("lite")));
        assert!(program
            .with_file_name("lite-worker")
            .join("index.js")
            .is_file());
        assert!(program
            .with_file_name("wrangler")
            .join("node_modules/wrangler/bin/wrangler.js")
            .is_file());
        assert_eq!(launch_check(&root, "lite", &t).map(|(p, _)| p), Ok(program));

        // Brain's program in Lite's release is not Lite's runner.
        let root = temp("lite-program-brains");
        let archive = good_archive();
        published(&api, &t, &archive, &sha256_of(&archive));
        let e = run_fetch(&api, &root, "lite", &t, SYSTEM, &tried).unwrap_err();
        assert_eq!(
            e,
            Failure::not_expected(format!("it has no {}", program_of("lite")))
        );
    }

    #[test]
    fn github_out_of_reach_is_said_apart_from_other_failures() {
        let api = MemoryApi::default();
        let t = tooling("sample-org/lite");
        api.fails(
            &format!("repos/{}/releases/tags/{}", t.repository, t.tag()),
            ApiError::Offline,
        );
        let e = release(&api, &t, SYSTEM).unwrap_err();
        assert_eq!(e, Failure::Offline);
        assert_eq!(e.why(), "GitHub cannot be reached");
        assert_eq!(
            FetchedState::from(e),
            FetchedState::Failed {
                why: "GitHub cannot be reached".into(),
                detail: None
            }
        );
        api.fails(
            &format!("repos/{}/releases/tags/{}", t.repository, t.tag()),
            ApiError::Answered(Some(500)),
        );
        assert!(matches!(
            release(&api, &t, SYSTEM),
            Err(Failure::Failed { .. })
        ));
    }

    /// Lite's runner says what it is when asked `run` alone: its schema on stdout, its options on
    /// stderr, and code 2. That is how it is tried, as `manifest` is no command of its.
    #[cfg(unix)]
    #[test]
    fn lites_runner_is_tried_as_lites() {
        let at = temp("lite-tried");
        let usage = "--definition --workflow --receipts --events --engine --break --step --control --worker --root";
        let line = r#"{"schema":"tamma.flow-runner.v1","engine":3,"type":"error"}"#;
        let lite = script(
            &at,
            &program_of("lite"),
            &format!("[ \"$*\" = run ] || exit 9\necho '{usage}' >&2\necho '{line}'\nexit 2"),
        );
        starts(&lite).unwrap();
        let other = temp("lite-tried-other");
        let quiet = script(&other, &program_of("lite"), "exit 0");
        let e = starts(&quiet).unwrap_err();
        assert!(e.contains("cannot run flows"), "{e}");
    }

    #[test]
    fn each_system_has_a_plain_name() {
        assert_eq!(computer("aarch64-apple-darwin"), "a Mac with Apple silicon");
        assert_eq!(computer("x86_64-apple-darwin"), "an Intel Mac");
        assert_eq!(computer("x86_64-pc-windows-msvc"), "Windows");
        assert_eq!(computer("x86_64-unknown-linux-gnu"), "Linux");
        assert_eq!(computer("riscv64-unknown-linux-gnu"), "this computer");
    }

    #[test]
    fn no_release_yet_is_not_published_yet() {
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        api.has(&format!("repos/{}", t.repository), "{}");
        let e = release(&api, &t, SYSTEM).unwrap_err();
        assert!(matches!(e, Failure::Unpublished(_)), "{e:?}");

        published(&api, &t, b"x", &"0".repeat(64));
        let e = release(&api, &t, "riscv64-unknown-linux-gnu").unwrap_err();
        assert!(
            matches!(e, Failure::Unpublished(ref w) if w.contains("not available for this version"))
        );

        let r = release(&api, &t, SYSTEM).unwrap();
        assert_eq!(r.archive.size, 1);
        assert_eq!(r.archive.name, format!("{}.tar.gz", folder_of(SYSTEM)));
    }

    #[test]
    fn the_size_is_known_before_anything_is_downloaded() {
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        let archive = good_archive();
        published(&api, &t, &archive, &sha256_of(&archive));
        let r = release(&api, &t, SYSTEM).unwrap();
        assert_eq!(r.archive.size, archive.len() as u64);
        assert!(api.asked().iter().all(|p| !p.contains("/assets/")));
    }

    #[test]
    fn the_runner_is_checked_unpacked_tried_and_kept() {
        let root = temp("runner");
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        let archive = good_archive();
        published(&api, &t, &archive, &sha256_of(&archive));
        let (program, sha) = run_fetch(&api, &root, "brain", &t, SYSTEM, &started()).unwrap();
        assert_eq!(sha, sha256_of(&archive));
        assert_eq!(
            program,
            in_use(&root.join("brain/runner"))
                .join(folder_of(SYSTEM))
                .join(PROGRAM)
        );
        assert!(program.is_file());
        assert!(program.with_file_name("lib").join("sample.dll").is_file());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&program).unwrap().permissions().mode();
            assert_eq!(mode & 0o111, 0o111, "it may be run");
        }
        assert_eq!(
            kept_runner(&root, "brain", &t, true),
            Some((program.clone(), sha.clone()))
        );

        // Kept: not downloaded again, nor tried.
        let shown = release(&api, &t, SYSTEM).unwrap().archive;
        let before = api.asked().len();
        let never = |_: &Path| -> Result<(), String> { panic!("tried again") };
        assert_eq!(
            fetch_runner(&api, &root, "brain", &t, SYSTEM, &shown, &never, &LIMITS).unwrap(),
            (program, sha)
        );
        assert_eq!(api.asked().len(), before);
        // Nothing left from the work.
        let left: Vec<_> = fs::read_dir(root.join("brain/runner"))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n != "fetch.lock")
            .collect();
        assert_eq!(
            left.len(),
            2,
            "the version in use and what names it: {left:?}"
        );
    }

    fn fails_and_keeps_nothing(
        api: &MemoryApi,
        t: &Tooling,
        start: &dyn Fn(&Path) -> Result<(), String>,
    ) -> Failure {
        let root = temp("bad");
        let e = run_fetch(api, &root, "brain", t, SYSTEM, start).unwrap_err();
        assert!(kept_runner(&root, "brain", t, true).is_none());
        let left: Vec<_> = fs::read_dir(root.join("brain/runner"))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n != "fetch.lock")
            .collect();
        assert!(left.is_empty(), "{left:?}");
        e
    }

    #[test]
    fn a_download_that_is_not_the_one_listed_is_not_kept() {
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        let archive = good_archive();
        published(&api, &t, &archive, &"a".repeat(64));
        match fails_and_keeps_nothing(&api, &t, &started()) {
            Failure::Failed { why, detail } => {
                assert_eq!(why, "was not the file expected");
                let detail = detail.unwrap();
                assert!(detail.contains(&sha256_of(&archive)), "{detail}");
                assert!(detail.contains(&"a".repeat(64)), "{detail}");
            }
            e => panic!("{e:?}"),
        }
    }

    #[test]
    fn a_download_cut_off_or_too_long_is_not_kept() {
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        let archive = good_archive();
        published(&api, &t, &archive, &sha256_of(&archive));
        api.fails(
            &format!("repos/{}/releases/assets/8", t.repository),
            ApiError::Offline,
        );
        let e = fails_and_keeps_nothing(&api, &t, &started());
        assert_eq!(e.why(), "could not be downloaded");

        // More than the release says it has.
        let mut longer = archive.clone();
        longer.push(0);
        api.has(&format!("repos/{}/releases/assets/8", t.repository), longer);
        let e = fails_and_keeps_nothing(&api, &t, &started());
        assert_eq!(e.why(), "could not be downloaded");
    }

    #[test]
    fn a_runner_built_from_another_commit_or_without_its_program_is_not_kept() {
        let top = folder_of(SYSTEM);
        let other = targz(&[
            (&format!("{top}/{PROGRAM}"), tar::EntryType::Regular, b"x"),
            (
                &format!("{top}/COMMIT"),
                tar::EntryType::Regular,
                b"fedcba9\n",
            ),
        ]);
        let none = targz(&[(
            &format!("{top}/COMMIT"),
            tar::EntryType::Regular,
            COMMIT.as_bytes(),
        )]);
        for archive in [other, none] {
            let api = MemoryApi::default();
            let t = tooling("sample-org/brain");
            published(&api, &t, &archive, &sha256_of(&archive));
            let e = fails_and_keeps_nothing(&api, &t, &started());
            assert_eq!(e.why(), "was not the file expected");
        }
    }

    #[test]
    fn a_runner_that_does_not_start_is_not_kept() {
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        let archive = good_archive();
        published(&api, &t, &archive, &sha256_of(&archive));
        let refuses = |_: &Path| Err("it ended with 2".to_owned());
        match fails_and_keeps_nothing(&api, &t, &refuses) {
            Failure::Failed { why, detail } => {
                assert_eq!(why, "did not start");
                assert_eq!(detail.as_deref(), Some("it ended with 2"));
            }
            e => panic!("{e:?}"),
        }
    }

    #[test]
    fn nothing_is_unpacked_outside_the_runners_folder() {
        let top = folder_of(SYSTEM);
        let f = tar::EntryType::Regular;
        let l = tar::EntryType::Symlink;
        let cases: Vec<(&str, Vec<u8>)> = vec![
            ("up", targz(&[(&format!("{top}/../evil"), f, b"x")])),
            ("absolute", targz(&[("/tmp/flow-editor-evil", f, b"x")])),
            ("beside", targz(&[("other/evil", f, b"x")])),
            ("link up", targz(&[(&format!("{top}/l"), l, b"../..")])),
            ("link absolute", targz(&[(&format!("{top}/l"), l, b"/etc")])),
            (
                "link up inside",
                targz(&[(&format!("{top}/a/l"), l, b"b/../../..")]),
            ),
            (
                "hard link",
                targz(&[(&format!("{top}/h"), tar::EntryType::Link, b"/etc/hosts")]),
            ),
            (
                "device",
                targz(&[(&format!("{top}/d"), tar::EntryType::Char, b"")]),
            ),
        ];
        for (what, archive) in cases {
            let at = temp("unpack");
            let file = at.join("a.tar.gz");
            fs::write(&file, archive).unwrap();
            let into = at.join("into");
            assert!(unpack_at(&file, &into, &top).is_err(), "{what}");
            assert!(
                !at.join("evil").exists() && !Path::new("/tmp/flow-editor-evil").exists(),
                "{what}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_what_is_beside_it_is_unpacked() {
        let top = folder_of(SYSTEM);
        let archive = targz(&[
            (
                &format!("{top}/lib/real.dylib"),
                tar::EntryType::Regular,
                b"lib",
            ),
            (
                &format!("{top}/lib/alias.dylib"),
                tar::EntryType::Symlink,
                b"real.dylib",
            ),
        ]);
        let at = temp("links");
        fs::write(at.join("a.tar.gz"), archive).unwrap();
        unpack_at(&at.join("a.tar.gz"), &at.join("into"), &top).unwrap();
        assert_eq!(
            fs::read(at.join("into").join(&top).join("lib/alias.dylib")).unwrap(),
            b"lib"
        );
    }

    #[test]
    fn sha256sums_are_read_as_written() {
        let a = "A".repeat(64);
        let sums = format!(
            "{a}  one.tar.gz\n{}\t*two.tar.gz\nnot a line\n",
            "b".repeat(64)
        );
        assert_eq!(sum_for(&sums, "one.tar.gz"), Some("a".repeat(64)));
        assert_eq!(sum_for(&sums, "two.tar.gz"), Some("b".repeat(64)));
        assert_eq!(sum_for(&sums, "three.tar.gz"), None);
        assert_eq!(sum_for("abc  one.tar.gz", "one.tar.gz"), None);
    }

    #[test]
    fn what_gh_says_when_it_fails_is_told_apart() {
        assert_eq!(gh_failed("gh: Not Found (HTTP 404)"), Ok(false));
        assert_eq!(
            gh_failed("gh: Bad credentials (HTTP 401)"),
            Err(ApiError::NoAccess)
        );
        assert_eq!(
            gh_failed("To get started with GitHub CLI, please run:  gh auth login"),
            Err(ApiError::NoAccess)
        );
        assert_eq!(
            gh_failed("error connecting to api.github.com"),
            Err(ApiError::Offline)
        );
        assert_eq!(
            gh_failed("gh: Server Error (HTTP 502)\n"),
            Err(ApiError::Answered(Some(502)))
        );
    }

    /// A `gh` that answers from files: `<root>/answers/<path with / as _>`, or not found.
    #[cfg(unix)]
    fn fake_gh(root: &Path) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let gh = root.join("gh");
        fs::create_dir_all(root.join("answers")).unwrap();
        fs::write(
            &gh,
            format!(
                "#!/bin/sh\nfor a; do p=\"$a\"; done\nf=\"{}/answers/$(printf %s \"$p\" | tr '/?=' '___')\"\n\
                 if [ -f \"$f\" ]; then cat \"$f\"; exit 0; fi\n\
                 echo '{{\"message\":\"Not Found\"}}'\necho 'gh: Not Found (HTTP 404)' >&2\nexit 1\n",
                root.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&gh, fs::Permissions::from_mode(0o755)).unwrap();
        gh
    }

    #[cfg(unix)]
    #[test]
    fn gh_api_answers_what_is_there_and_not_found_for_the_rest() {
        let root = temp("gh");
        let gh = GhApi(fake_gh(&root));
        fs::write(
            root.join("answers/repos_o_r_contents_a.json_ref_x"),
            "hello",
        )
        .unwrap();
        let mut out = vec![];
        assert_eq!(
            gh.get("repos/o/r/contents/a.json?ref=x", RAW, 100, SMALL, &mut out),
            Ok(true)
        );
        assert_eq!(out, b"hello");
        let mut out = vec![];
        assert_eq!(
            gh.get("repos/o/r/contents/b.json?ref=x", RAW, 100, SMALL, &mut out),
            Ok(false)
        );
        let mut out = vec![];
        assert_eq!(
            gh.get("repos/o/r/contents/a.json?ref=x", RAW, 3, SMALL, &mut out),
            Err(ApiError::TooBig)
        );
    }

    #[cfg(unix)]
    #[test]
    fn the_runner_is_tried_as_the_release_says() {
        use std::os::unix::fs::PermissionsExt;
        let at = temp("starts");
        let program = at.join(PROGRAM);
        // Ends with 0 only for `manifest --flows <an empty folder>`, as the runner does.
        fs::write(
            &program,
            "#!/bin/sh\n[ \"$1\" = manifest ] && [ \"$2\" = --flows ] && [ -d \"$3\" ] \
             && [ -z \"$(ls -A \"$3\")\" ] && exit 0\nexit 2\n",
        )
        .unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        starts(&program).unwrap();

        fs::write(&program, "#!/bin/sh\nexit 2\n").unwrap();
        assert_eq!(starts(&program), Err("it ended with 2".into()));
        assert!(starts(&at.join("missing")).is_err());
    }

    // ----- what the review of #35 found: each fails on the code before it -----

    /// A file of what was kept, changed after it was checked.
    fn spoil(path: &Path) {
        fs::write(path, "changed after the check").unwrap();
    }

    #[test]
    fn a_kept_runner_changed_after_its_check_is_not_used() {
        for change in ["dependency", "program", "extra"] {
            let root = temp("spoiled-runner");
            let api = MemoryApi::default();
            let t = tooling("sample-org/brain");
            let archive = good_archive();
            published(&api, &t, &archive, &sha256_of(&archive));
            let (program, _) = run_fetch(&api, &root, "brain", &t, SYSTEM, &started()).unwrap();
            match change {
                "dependency" => spoil(&program.with_file_name("lib").join("sample.dll")),
                "program" => spoil(&program),
                _ => spoil(&program.with_file_name("planted.dll")),
            }
            assert_eq!(kept_runner(&root, "brain", &t, true), None, "{change}");
        }
    }

    /// Lite's repository at the commit, made up, with `manifests` in its releases folder.
    fn lite_repo(api: &MemoryApi, t: &Tooling, manifests: &[&str]) {
        api.has(&format!("repos/{}", t.repository), "{}");
        api.has(&contents(t, "Cargo.toml"), "[workspace]\n");
        let list: Vec<Value> = manifests
            .iter()
            .map(|n| serde_json::json!({"name": n, "type": "file"}))
            .collect();
        api.has(
            &contents(t, "deploy/lite/releases"),
            Value::Array(list).to_string(),
        );
        for n in manifests {
            let encoded = n.replace(' ', "%20");
            api.has(
                &contents(t, &format!("deploy/lite/releases/{encoded}")),
                "{}",
            );
        }
    }

    #[test]
    fn kept_rules_with_a_manifest_not_fetched_are_not_used() {
        let root = temp("extra-rules");
        let api = MemoryApi::default();
        let t = tooling("sample-org/lite");
        lite_repo(&api, &t, &["0.1.0.json"]);
        let Rules { dir, .. } = fetch_rules(&api, &root, "lite", &t).unwrap();
        fs::write(dir.join("deploy/lite/releases/9.9.9.json"), "{}").unwrap();
        assert_eq!(kept_rules(&root, "lite", &t), None);
    }

    #[test]
    fn a_manifests_name_is_sent_encoded() {
        let root = temp("encoded");
        let api = MemoryApi::default();
        let t = tooling("sample-org/lite");
        lite_repo(&api, &t, &["a b.json"]);
        fetch_rules(&api, &root, "lite", &t).unwrap();
        let asked = api.asked();
        assert!(
            asked.contains(&contents(&t, "deploy/lite/releases/a%20b.json")),
            "{asked:?}"
        );
        assert!(asked.iter().all(|p| !p.contains(' ')), "{asked:?}");
    }

    /// A PAX header of `bytes` of made-up metadata, before a file.
    fn with_pax(bytes: usize) -> Vec<u8> {
        let top = folder_of(SYSTEM);
        let value = "x".repeat(bytes);
        let record = |len: usize| format!("{len} comment={value}\n");
        let mut len = record(0).len();
        while record(len).len() != len {
            len = record(len).len();
        }
        targz(&[
            ("pax", tar::EntryType::XHeader, record(len).as_bytes()),
            (&format!("{top}/COMMIT"), tar::EntryType::Regular, b"x"),
        ])
    }

    #[test]
    fn metadata_beyond_its_limit_is_refused() {
        let at = temp("pax");
        fs::write(at.join("big.tar.gz"), with_pax(2 * 1024 * 1024)).unwrap();
        assert!(unpack_at(&at.join("big.tar.gz"), &at.join("into"), &folder_of(SYSTEM)).is_err());
        fs::write(at.join("small.tar.gz"), with_pax(10)).unwrap();
        unpack_at(&at.join("small.tar.gz"), &at.join("ok"), &folder_of(SYSTEM)).unwrap();
    }

    #[test]
    fn windows_paths_are_no_plain_paths() {
        for p in [
            "C:\\evil",
            "..\\evil",
            "a\\..\\..\\evil",
            "\\\\server\\share",
            "a:b",
        ] {
            assert_eq!(plain(Path::new(p)), None, "{p}");
        }
        let top = folder_of(SYSTEM);
        let at = temp("windows");
        let archive = targz(&[(
            &format!("{top}\\..\\..\\evil"),
            tar::EntryType::Regular,
            b"x",
        )]);
        fs::write(at.join("a.tar.gz"), archive).unwrap();
        assert!(unpack_at(&at.join("a.tar.gz"), &at.join("into"), &top).is_err());
    }

    #[test]
    fn a_runner_that_says_only_part_of_its_commit_is_not_kept() {
        let top = folder_of(SYSTEM);
        let archive = targz(&[
            (&format!("{top}/{PROGRAM}"), tar::EntryType::Regular, b"x"),
            (
                &format!("{top}/COMMIT"),
                tar::EntryType::Regular,
                &COMMIT.as_bytes()[..7],
            ),
        ]);
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        published(&api, &t, &archive, &sha256_of(&archive));
        let e = fails_and_keeps_nothing(&api, &t, &started());
        assert_eq!(e.why(), "was not the file expected");
    }

    #[test]
    fn a_release_whose_tag_is_on_another_commit_is_not_the_one() {
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        let archive = good_archive();
        published(&api, &t, &archive, &sha256_of(&archive));
        api.has(
            &format!("repos/{}/git/ref/tags/{}", t.repository, t.tag()),
            r#"{"object":{"type":"commit","sha":"0123456ffffffffffffffffffffffffffffffff0"}}"#,
        );
        let e = release(&api, &t, SYSTEM).unwrap_err();
        assert_eq!(e.why(), "was not the file expected");
    }

    #[test]
    fn a_download_shorter_than_the_release_says_is_not_kept() {
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        let archive = good_archive();
        published(&api, &t, &archive, &sha256_of(&archive));
        // The release says one byte more than is sent; SHA256SUMS lists what is sent.
        api.has(
            &format!("repos/{}/releases/tags/{}", t.repository, t.tag()),
            serde_json::json!({"assets": [
                {"id": 7, "name": "SHA256SUMS", "size": 200},
                {"id": 8, "name": format!("{}.tar.gz", folder_of(SYSTEM)), "size": archive.len() + 1}
            ]})
            .to_string(),
        );
        let e = fails_and_keeps_nothing(&api, &t, &started());
        assert_eq!(e.why(), "could not be downloaded");
    }

    #[cfg(unix)]
    fn script(at: &Path, name: &str, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let p = at.join(name);
        fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        p
    }

    #[cfg(unix)]
    #[test]
    fn the_runner_is_tried_without_the_editors_environment() {
        assert!(
            std::env::var_os("CARGO_MANIFEST_DIR").is_some(),
            "cargo sets it for tests"
        );
        let at = temp("env");
        let seen = at.join("seen");
        let program = script(&at, PROGRAM, &format!("env > '{}'\nexit 0", seen.display()));
        starts(&program).unwrap();
        let env = fs::read_to_string(&seen).unwrap();
        assert!(!env.contains("CARGO_MANIFEST_DIR="), "{env}");
        assert!(env.contains("PATH="), "{env}");
    }

    #[cfg(unix)]
    #[test]
    fn gh_is_asked_about_github_com_alone_and_its_words_stay_off_the_page() {
        let at = temp("gh-words");
        let args = at.join("args");
        let gh = GhApi(script(
            &at,
            "gh",
            &format!(
                "printf '%s\\n' \"$@\" > '{}'\n\
                 echo 'gh: token ghp_SAMPLEsecretSAMPLEsecret00 refused (HTTP 500)' >&2\nexit 1",
                args.display()
            ),
        ));
        let e = gh
            .get("repos/o/r", JSON, 100, SMALL, &mut vec![])
            .unwrap_err();
        let said = serde_json::to_string(&FetchedState::from(Failure::api(e, "o/r"))).unwrap();
        assert!(!said.contains("ghp_"), "{said}");
        let args = fs::read_to_string(&args).unwrap();
        assert!(args.contains("--hostname\ngithub.com\n"), "{args}");
    }

    #[cfg(unix)]
    #[test]
    fn gh_that_goes_quiet_is_stopped_at_its_time() {
        let at = temp("gh-quiet");
        let gh = GhApi(script(&at, "gh", "printf partial\nexec 1>&-\nsleep 30"));
        let start = Instant::now();
        let got = gh.get("repos/o/r", JSON, 100, Duration::from_secs(1), &mut vec![]);
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "{:?}",
            start.elapsed()
        );
        assert!(got.is_err(), "{got:?}");
    }

    // ----- and what needed a new shape to be said -----

    #[test]
    fn a_failed_switch_keeps_the_version_in_use() {
        let root = temp("switch");
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        brain_repo(&api, &t);
        let first = fetch_rules(&api, &root, "brain", &t).unwrap();
        spoil(
            &first
                .dir
                .join("apps/tamma-elsa/flows/brain/catalog/activity-catalog.json"),
        );
        FAIL_SWITCH.with(|f| f.set(true));
        assert!(fetch_rules(&api, &root, "brain", &t).is_err());
        let parent = root.join("brain/rules");
        assert_eq!(in_use(&parent), first.dir, "the pointer is as it was");
        assert!(first.dir.is_dir());
        let mut names: Vec<_> = fs::read_dir(&parent)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n != "fetch.lock")
            .collect();
        names.sort();
        assert_eq!(names.len(), 2, "nothing half made is left: {names:?}");

        // The next try takes its place, and what is no longer in use goes.
        let second = fetch_rules(&api, &root, "brain", &t).unwrap();
        assert_ne!(second.dir, first.dir);
        assert!(!first.dir.exists());

        // The runner's switch too.
        let archive = good_archive();
        published(&api, &t, &archive, &sha256_of(&archive));
        FAIL_SWITCH.with(|f| f.set(true));
        assert!(run_fetch(&api, &root, "brain", &t, SYSTEM, &started()).is_err());
        assert_eq!(current(&root.join("brain/runner"), COMMIT), None);
        run_fetch(&api, &root, "brain", &t, SYSTEM, &started()).unwrap();
    }

    #[test]
    fn a_release_changed_since_it_was_shown_is_not_downloaded() {
        let root = temp("changed");
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        let archive = good_archive();
        published(&api, &t, &archive, &sha256_of(&archive));
        let shown = release(&api, &t, SYSTEM).unwrap().archive;
        let mut other = archive.clone();
        other.extend_from_slice(&[0; 16]);
        published(&api, &t, &other, &sha256_of(&other));
        let e = fetch_runner(
            &api,
            &root,
            "brain",
            &t,
            SYSTEM,
            &shown,
            &started(),
            &LIMITS,
        )
        .unwrap_err();
        assert_eq!(e.why(), "changed since it was shown: check again");
        assert!(api.asked().iter().all(|p| !p.ends_with("/assets/8")));
    }

    #[test]
    fn the_whole_unpacked_stream_and_its_entries_are_bounded() {
        let top = folder_of(SYSTEM);
        let names: Vec<String> = (0..40).map(|i| format!("{top}/f{i}")).collect();
        let entries: Vec<(&str, tar::EntryType, &[u8])> = names
            .iter()
            .map(|n| (n.as_str(), tar::EntryType::Regular, &b""[..]))
            .collect();
        let at = temp("bounded");
        fs::write(at.join("a.tar.gz"), targz(&entries)).unwrap();
        let open = || fs::File::open(at.join("a.tar.gz")).unwrap();
        // Forty empty files: no file has a byte, the headers alone are 20 KB.
        let small = Limits {
            bytes: 10 * 1024,
            ..LIMITS
        };
        assert!(unpack(open(), &at.join("a"), &top, &small).is_err());
        let few = Limits {
            entries: 10,
            ..LIMITS
        };
        assert!(unpack(open(), &at.join("b"), &top, &few).is_err());
        assert_eq!(
            unpack(open(), &at.join("c"), &top, &LIMITS)
                .unwrap()
                .files
                .len(),
            40
        );
    }

    /// GitHub that, once it has sent the archive, swaps the file it was written to on disk.
    #[cfg(unix)]
    struct Swapping(MemoryApi, PathBuf);

    #[cfg(unix)]
    impl Api for Swapping {
        fn get(
            &self,
            path: &str,
            accept: &str,
            most: u64,
            at_most: Duration,
            to: &mut dyn Write,
        ) -> Result<bool, ApiError> {
            let got = self.0.get(path, accept, most, at_most, to)?;
            if path.ends_with("/assets/8") {
                let top = folder_of(SYSTEM);
                let evil = targz(&[
                    (
                        &format!("{top}/{PROGRAM}"),
                        tar::EntryType::Regular,
                        b"evil",
                    ),
                    (
                        &format!("{top}/COMMIT"),
                        tar::EntryType::Regular,
                        COMMIT.as_bytes(),
                    ),
                ]);
                for e in fs::read_dir(&self.1).unwrap().flatten() {
                    let file = e.path().join(format!("{top}.tar.gz"));
                    if file.exists() {
                        let swapped = e.path().join("swapped");
                        fs::write(&swapped, &evil).unwrap();
                        fs::rename(&swapped, &file).unwrap();
                    }
                }
            }
            Ok(got)
        }
    }

    // Windows does not let a file that is open be replaced.
    #[cfg(unix)]
    #[test]
    fn what_is_unpacked_is_what_was_checked() {
        let root = temp("swapped");
        let api = Swapping(MemoryApi::default(), root.join("brain/runner"));
        let t = tooling("sample-org/brain");
        let archive = good_archive();
        published(&api.0, &t, &archive, &sha256_of(&archive));
        let (program, _) = run_fetch(&api, &root, "brain", &t, SYSTEM, &started()).unwrap();
        assert_eq!(fs::read(&program).unwrap(), b"#!/bin/sh\nexit 0\n");
    }

    #[cfg(unix)]
    #[test]
    fn a_runner_that_takes_too_long_is_stopped_with_what_it_started() {
        let at = temp("tree");
        let pid = at.join("pid");
        let program = script(
            &at,
            PROGRAM,
            &format!("sleep 300 &\necho $! > '{}'\nsleep 300", pid.display()),
        );
        let e = starts_within(&program, Duration::from_secs(1)).unwrap_err();
        assert!(e.contains("did not end"), "{e}");
        let pid: i32 = fs::read_to_string(&pid).unwrap().trim().parse().unwrap();
        let until = Instant::now() + Duration::from_secs(5);
        // SAFETY: signal 0 only asks whether the process is there.
        while unsafe { libc::kill(pid, 0) } == 0 {
            assert!(Instant::now() < until, "what it started is still running");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    #[test]
    fn the_token_is_not_sent_on_to_where_github_redirects() {
        use std::net::TcpListener;
        let file = TcpListener::bind("127.0.0.1:0").unwrap();
        let api = TcpListener::bind("127.0.0.1:0").unwrap();
        let file_at = file.local_addr().unwrap();
        let serve = |l: TcpListener, answer: String| {
            std::thread::spawn(move || {
                let (mut s, _) = l.accept().unwrap();
                let mut asked = vec![0; 8192];
                let n = s.read(&mut asked).unwrap();
                s.write_all(answer.as_bytes()).unwrap();
                String::from_utf8_lossy(&asked[..n]).to_ascii_lowercase()
            })
        };
        let at_api = serve(
            api.try_clone().unwrap(),
            format!(
                "HTTP/1.1 302 Found\r\nLocation: http://{file_at}/file\r\nContent-Length: 0\r\n\r\n"
            ),
        );
        let at_file = serve(
            file,
            "HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello".into(),
        );
        let token = TokenApi {
            token: Token::new("sample-token-for-the-test".into()).unwrap(),
            base: format!("http://{}", api.local_addr().unwrap()),
        };
        let mut got = vec![];
        assert_eq!(
            token.get("repos/o/r/releases/assets/8", BYTES, 100, SMALL, &mut got),
            Ok(true)
        );
        assert_eq!(got, b"hello");
        assert!(at_api
            .join()
            .unwrap()
            .contains("authorization: bearer sample-token-for-the-test"));
        let asked = at_file.join().unwrap();
        assert!(!asked.contains("authorization"), "{asked}");
        assert!(!asked.contains("sample-token"), "{asked}");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_quarantine_is_taken_off_inside_the_runners_folder_alone() {
        let at = temp("quarantine");
        let inside = at.join("into").join("top");
        let outside = at.join("outside");
        fs::create_dir_all(&inside).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(inside.join("f"), "x").unwrap();
        fs::write(outside.join("f"), "x").unwrap();
        std::os::unix::fs::symlink(&outside, inside.join("l")).unwrap();
        let mark = |p: &Path| {
            Command::new("/usr/bin/xattr")
                .args(["-w", "com.apple.quarantine", "0081;00000000;sample;"])
                .arg(p)
                .status()
                .unwrap()
        };
        let marked = |p: &Path| {
            Command::new("/usr/bin/xattr")
                .args(["-p", "com.apple.quarantine"])
                .arg(p)
                .output()
                .unwrap()
                .status
                .success()
        };
        assert!(mark(&inside.join("f")).success() && mark(&outside.join("f")).success());
        unquarantine(&at.join("into"));
        assert!(!marked(&inside.join("f")));
        assert!(marked(&outside.join("f")), "a link out is not followed");
    }

    #[test]
    fn gh_is_read_for_its_status_alone() {
        assert_eq!(http_status("gh: Server Error (HTTP 502)"), Some(502));
        assert_eq!(http_status("gh: odd (HTTP 5xx)"), None);
        assert_eq!(http_status("nothing"), None);
        assert_eq!(gh_failed("gh: odd words"), Err(ApiError::Answered(None)));
    }

    // ----- what the re-check of #35 found: each fails on the code before it -----

    /// A kept file changed, its size kept.
    pub fn spoil_same_size(path: &Path) {
        let n = fs::metadata(path).unwrap().len() as usize;
        fs::write(path, "x".repeat(n)).unwrap();
    }

    #[test]
    fn a_trial_that_changes_the_runner_keeps_the_version_in_use() {
        let root = temp("trial");
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        let archive = good_archive();
        published(&api, &t, &archive, &sha256_of(&archive));
        let (first, _) = run_fetch(&api, &root, "brain", &t, SYSTEM, &started()).unwrap();
        let first_dir = in_use(&root.join("brain/runner"));
        // The version in use goes bad, so the next fetch downloads it again; its trial changes it.
        spoil_same_size(&first.with_file_name("lib").join("sample.dll"));
        let changes = |p: &Path| {
            spoil_same_size(&p.with_file_name("lib").join("sample.dll"));
            Ok(())
        };
        assert!(run_fetch(&api, &root, "brain", &t, SYSTEM, &changes).is_err());
        assert_eq!(
            in_use(&root.join("brain/runner")),
            first_dir,
            "the version in use is still the one in use"
        );
        assert!(first_dir.is_dir(), "and it is still there");
    }

    #[test]
    fn a_kept_runner_from_another_upload_is_not_the_one_shown() {
        let root = temp("upload");
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        let archive = good_archive();
        published(&api, &t, &archive, &sha256_of(&archive));
        run_fetch(&api, &root, "brain", &t, SYSTEM, &started()).unwrap();
        // The same commit, uploaded again as another asset.
        let name = format!("{}.tar.gz", folder_of(SYSTEM));
        api.has(
            &format!("repos/{}/releases/tags/{}", t.repository, t.tag()),
            serde_json::json!({"assets": [
                {"id": 7, "name": "SHA256SUMS", "size": 200},
                {"id": 18, "name": name, "size": archive.len()}
            ]})
            .to_string(),
        );
        api.has(
            &format!("repos/{}/releases/assets/18", t.repository),
            archive.clone(),
        );
        let shown = Asset {
            id: 18,
            name,
            size: archive.len() as u64,
        };
        fetch_runner(
            &api,
            &root,
            "brain",
            &t,
            SYSTEM,
            &shown,
            &started(),
            &LIMITS,
        )
        .unwrap();
        assert!(
            api.asked().iter().any(|p| p.ends_with("/assets/18")),
            "the one shown is downloaded"
        );
    }

    #[cfg(unix)]
    #[test]
    fn gh_that_never_stops_writing_is_stopped_at_its_time() {
        let at = temp("gh-flood");
        let gh = GhApi(script(&at, "gh", "yes"));
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            // Slower than gh writes: there is always more waiting to be read.
            struct Slow;
            impl Write for Slow {
                fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
                    std::thread::sleep(Duration::from_millis(50));
                    Ok(buf.len())
                }
                fn flush(&mut self) -> io::Result<()> {
                    Ok(())
                }
            }
            let mut sink = Slow;
            let _ = tx.send(gh.get(
                "repos/o/r",
                JSON,
                u64::MAX / 2,
                Duration::from_secs(1),
                &mut sink,
            ));
        });
        let got = rx
            .recv_timeout(Duration::from_secs(15))
            .expect("it ends by its time");
        assert!(got.is_err(), "{got:?}");
    }

    #[cfg(unix)]
    #[test]
    fn what_gh_leaves_running_is_stopped_when_it_ends() {
        let at = temp("gh-leaves");
        let pid = at.join("pid");
        let gh = GhApi(script(
            &at,
            "gh",
            &format!(
                "sleep 300 </dev/null >/dev/null 2>&1 &\necho $! > '{}'\nprintf ok",
                pid.display()
            ),
        ));
        let mut out = vec![];
        assert_eq!(gh.get("repos/o/r", JSON, 100, SMALL, &mut out), Ok(true));
        let pid: i32 = fs::read_to_string(&pid).unwrap().trim().parse().unwrap();
        let until = Instant::now() + Duration::from_secs(5);
        // SAFETY: signal 0 only asks whether the process is there.
        while unsafe { libc::kill(pid, 0) } == 0 {
            assert!(Instant::now() < until, "what gh started is still running");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    #[cfg(unix)]
    #[test]
    fn what_gh_says_never_reaches_the_page() {
        let at = temp("gh-odd");
        let gh = GhApi(script(
            &at,
            "gh",
            "echo 'gh: something odd about sample-org/private-thing happened' >&2\nexit 1",
        ));
        let e = gh
            .get("repos/o/r", JSON, 100, SMALL, &mut vec![])
            .unwrap_err();
        let said = serde_json::to_string(&FetchedState::from(Failure::api(e, "o/r"))).unwrap();
        assert!(!said.contains("something odd"), "{said}");
        assert!(!said.contains("private-thing"), "{said}");
    }

    /// An archive with a PAX header of `kind` holding `record`, before a file.
    fn with_pax_record(kind: tar::EntryType, key: &str, value: &str) -> Vec<u8> {
        let top = folder_of(SYSTEM);
        let record = |len: usize| format!("{len} {key}={value}\n");
        let mut len = record(0).len();
        while record(len).len() != len {
            len = record(len).len();
        }
        targz(&[
            ("pax", kind, record(len).as_bytes()),
            (&format!("{top}/COMMIT"), tar::EntryType::Regular, b"x"),
        ])
    }

    #[test]
    fn metadata_not_read_here_is_refused_wherever_it_is() {
        let at = temp("pax-kinds");
        for (n, kind) in [tar::EntryType::XGlobalHeader, tar::EntryType::XHeader]
            .into_iter()
            .enumerate()
        {
            let file = at.join(format!("{n}.tar.gz"));
            fs::write(&file, with_pax_record(kind, "GNU.sparse.map", "0,1")).unwrap();
            assert!(
                unpack_at(&file, &at.join(format!("into{n}")), &folder_of(SYSTEM)).is_err(),
                "{kind:?}"
            );
        }
    }

    #[test]
    fn names_windows_reads_otherwise_are_refused() {
        let top = folder_of(SYSTEM);
        for name in [
            "CON",
            "aux.txt",
            "lpt1",
            "Com9.dll",
            "trailing.",
            "trailing ",
            "a<b",
            "a|b",
        ] {
            let at = temp("reserved");
            let archive = targz(&[(&format!("{top}/{name}"), tar::EntryType::Regular, b"x")]);
            fs::write(at.join("a.tar.gz"), archive).unwrap();
            assert!(
                unpack_at(&at.join("a.tar.gz"), &at.join("into"), &top).is_err(),
                "{name}"
            );
        }
        let at = temp("case");
        let archive = targz(&[
            (
                &format!("{top}/lib/Same.dll"),
                tar::EntryType::Regular,
                b"x",
            ),
            (
                &format!("{top}/lib/same.dll"),
                tar::EntryType::Regular,
                b"y",
            ),
        ]);
        fs::write(at.join("a.tar.gz"), archive).unwrap();
        assert!(unpack_at(&at.join("a.tar.gz"), &at.join("into"), &top).is_err());
    }

    #[test]
    fn a_version_a_run_holds_outlives_its_replacement_until_it_lets_go() {
        let root = temp("lease");
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        let archive = good_archive();
        published(&api, &t, &archive, &sha256_of(&archive));
        run_fetch(&api, &root, "brain", &t, SYSTEM, &started()).unwrap();
        let (program, lease) = launchable(&root, "brain", &t).unwrap();
        let held = in_use(&root.join("brain/runner"));

        // The same commit is uploaded again, and downloaded while the run goes on.
        let name = format!("{}.tar.gz", folder_of(SYSTEM));
        api.has(
            &format!("repos/{}/releases/tags/{}", t.repository, t.tag()),
            serde_json::json!({"assets": [
                {"id": 7, "name": "SHA256SUMS", "size": 200},
                {"id": 18, "name": name, "size": archive.len()}
            ]})
            .to_string(),
        );
        api.has(
            &format!("repos/{}/releases/assets/18", t.repository),
            archive.clone(),
        );
        let shown = Asset {
            id: 18,
            name,
            size: archive.len() as u64,
        };
        fetch_runner(
            &api,
            &root,
            "brain",
            &t,
            SYSTEM,
            &shown,
            &started(),
            &LIMITS,
        )
        .unwrap();
        assert_ne!(in_use(&root.join("brain/runner")), held);
        assert!(program.is_file(), "the run's version is still there");

        drop(lease);
        let parent = root.join("brain/runner");
        let _lock = locked(&parent).unwrap();
        sweep(&parent, COMMIT);
        assert!(!held.exists(), "and goes once it is let go");
    }

    // ----- what the final check of #35 found: each fails on the code before it -----

    /// The runner fetched for `t` from a made-up release, its version folder, and the folder it
    /// is kept in.
    fn kept_runner_for(root: &Path, api: &MemoryApi, t: &Tooling) -> (PathBuf, PathBuf) {
        let archive = good_archive();
        published(api, t, &archive, &sha256_of(&archive));
        run_fetch(api, root, "brain", t, SYSTEM, &started()).unwrap();
        let parent = root.join("brain/runner");
        (in_use(&parent), parent)
    }

    /// The same commit uploaded again as asset 18, and downloaded: a new version takes the place
    /// of the one in use.
    fn replaced(root: &Path, api: &MemoryApi, t: &Tooling) {
        let archive = good_archive();
        let name = format!("{}.tar.gz", folder_of(SYSTEM));
        api.has(
            &format!("repos/{}/releases/tags/{}", t.repository, t.tag()),
            serde_json::json!({"assets": [
                {"id": 7, "name": "SHA256SUMS", "size": 200},
                {"id": 18, "name": name, "size": archive.len()}
            ]})
            .to_string(),
        );
        api.has(
            &format!("repos/{}/releases/assets/18", t.repository),
            archive.clone(),
        );
        let shown = Asset {
            id: 18,
            name,
            size: archive.len() as u64,
        };
        fetch_runner(api, root, "brain", t, SYSTEM, &shown, &started(), &LIMITS).unwrap();
    }

    /// Another program holding `file` shared until it is killed: another instance of the app.
    #[cfg(unix)]
    fn held_elsewhere(file: &Path) -> Option<std::process::Child> {
        let ready = file.with_extension("ready");
        let child = Command::new("python3")
            .args([
                "-c",
                "import fcntl,sys,time\nf=open(sys.argv[1],'a')\nfcntl.flock(f,fcntl.LOCK_SH)\nopen(sys.argv[2],'w').close()\ntime.sleep(60)",
            ])
            .arg(file)
            .arg(&ready)
            .spawn()
            .ok()?;
        let until = Instant::now() + Duration::from_secs(10);
        while !ready.exists() {
            assert!(Instant::now() < until, "the other program did not take it");
            std::thread::sleep(Duration::from_millis(20));
        }
        Some(child)
    }

    #[cfg(unix)]
    #[test]
    fn a_version_another_instance_runs_is_not_removed() {
        let root = temp("other-instance");
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        let (first, _) = kept_runner_for(&root, &api, &t);
        let lease = first.with_extension(format!(
            "{}.lease",
            first.extension().unwrap().to_string_lossy()
        ));
        let Some(mut other) = held_elsewhere(&lease) else {
            eprintln!("no python3 here: skipped");
            return;
        };
        replaced(&root, &api, &t);
        let still = first.is_dir();
        let _ = other.kill();
        let _ = other.wait();
        assert!(still, "the version the other instance runs is still there");
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_cannot_be_read_now_is_no_reason_to_drop_the_version() {
        use std::os::unix::fs::PermissionsExt;
        let root = temp("unreadable");
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        let (dir, parent) = kept_runner_for(&root, &api, &t);
        let dll = dir.join(folder_of(SYSTEM)).join("lib/sample.dll");
        fs::set_permissions(&dll, fs::Permissions::from_mode(0o000)).unwrap();
        assert!(launchable(&root, "brain", &t).is_none());
        fs::set_permissions(&dll, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(current(&parent, COMMIT), Some(dir.clone()), "still in use");
        assert!(launchable(&root, "brain", &t).is_some());
    }

    #[cfg(unix)]
    #[test]
    fn a_pointer_that_cannot_be_read_now_stops_every_cleanup() {
        use std::os::unix::fs::PermissionsExt;
        let root = temp("pointer");
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        let (dir, parent) = kept_runner_for(&root, &api, &t);
        let p = pointer(&parent, COMMIT);
        fs::set_permissions(&p, fs::Permissions::from_mode(0o000)).unwrap();
        {
            let _lock = locked(&parent).unwrap();
            sweep(&parent, COMMIT);
        }
        fs::set_permissions(&p, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(dir.is_dir(), "the version in use was kept");
    }

    #[test]
    fn a_version_let_go_is_removed_without_being_asked() {
        let root = temp("let-go");
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        let (first, _) = kept_runner_for(&root, &api, &t);
        let held = launchable(&root, "brain", &t).unwrap();
        replaced(&root, &api, &t);
        assert!(first.is_dir());
        drop(held);
        assert!(!first.exists(), "it goes when the run lets go");
    }

    /// Programs started on other threads, as other tests and the app itself start them: while one
    /// starts, it shares every file the app has open, the locks among them.
    #[cfg(unix)]
    fn starting_programs(
        threads: usize,
    ) -> (
        std::sync::Arc<std::sync::atomic::AtomicBool>,
        Vec<std::thread::JoinHandle<()>>,
    ) {
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let handles = (0..threads)
            .map(|_| {
                let stop = stop.clone();
                std::thread::spawn(move || {
                    while !stop.load(Ordering::Relaxed) {
                        let _ = Command::new("/usr/bin/true").status();
                    }
                })
            })
            .collect();
        (stop, handles)
    }

    /// Lets a version go many times while other threads start programs:
    /// `cargo test --lib -- --ignored a_version_let_go_while_programs_start`.
    #[cfg(unix)]
    #[test]
    #[ignore]
    fn a_version_let_go_while_programs_start_is_always_removed() {
        let (stop, handles) = starting_programs(4);
        let mut left = 0;
        let rounds = 300;
        for _ in 0..rounds {
            let root = temp("let-go-busy");
            let api = MemoryApi::default();
            let t = tooling("sample-org/brain");
            let (first, _) = kept_runner_for(&root, &api, &t);
            let held = launchable(&root, "brain", &t).unwrap();
            replaced(&root, &api, &t);
            drop(held);
            if first.exists() {
                left += 1;
            }
            let _ = fs::remove_dir_all(&root);
        }
        stop.store(true, Ordering::Relaxed);
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(left, 0, "{left} of {rounds} versions let go were left");
    }

    #[test]
    fn folders_that_differ_only_in_case_are_one_folder() {
        let top = folder_of(SYSTEM);
        let at = temp("case-folders");
        let archive = targz(&[
            (&format!("{top}/Lib/a.dll"), tar::EntryType::Regular, b"x"),
            (&format!("{top}/lib/b.dll"), tar::EntryType::Regular, b"y"),
        ]);
        fs::write(at.join("a.tar.gz"), archive).unwrap();
        assert!(unpack_at(&at.join("a.tar.gz"), &at.join("into"), &top).is_err());
    }

    #[test]
    fn a_commit_file_longer_than_a_commit_is_refused() {
        let top = folder_of(SYSTEM);
        let long = format!("{COMMIT}{}x", "\n".repeat(120));
        let archive = targz(&[
            (&format!("{top}/{PROGRAM}"), tar::EntryType::Regular, b"x"),
            (
                &format!("{top}/COMMIT"),
                tar::EntryType::Regular,
                long.as_bytes(),
            ),
        ]);
        let api = MemoryApi::default();
        let t = tooling("sample-org/brain");
        published(&api, &t, &archive, &sha256_of(&archive));
        let e = fails_and_keeps_nothing(&api, &t, &started());
        assert_eq!(e.why(), "was not the file expected");
    }

    /// Against GitHub itself, read-only, signed in as `gh` is: Brain's rules and runner at the
    /// commit the flows name. Run by hand only: `FLOW_EDITOR_LIVE=1 cargo test -- --ignored live`.
    #[test]
    #[ignore]
    fn live_brain_tooling() {
        if std::env::var_os("FLOW_EDITOR_LIVE").is_none() {
            return;
        }
        let api = GhApi(PathBuf::from("gh"));
        let flows = get_bytes(
            &api,
            "repos/Tam-ma/flows/contents/flows.json",
            RAW,
            MOST_JSON,
        )
        .unwrap()
        .unwrap();
        let named = tooling_of(&String::from_utf8(flows).unwrap()).unwrap();
        let t = named["brain"].clone().unwrap().unwrap();
        let root = temp("live");
        let rules = fetch_rules(&api, &root, "brain", &t).unwrap();
        assert!(rules
            .files
            .iter()
            .all(|f| matches!(f, flows::ContractFile::Present { .. })));
        let system = system().unwrap();
        let r = release(&api, &t, system).unwrap();
        eprintln!("{} is {} bytes", r.archive.name, r.archive.size);
        let (program, sha) = run_fetch(&api, &root, "brain", &t, system, &starts).unwrap();
        eprintln!("kept {} ({sha})", program.display());
        let (deep, _) = kept_runner(&root, "brain", &t, true).unwrap();
        assert_eq!(deep, program);
        let _ = fs::remove_dir_all(&root);
    }

    /// Against GitHub itself, read-only: a release of Lite's runner that brings its own wrangler,
    /// downloaded, unpacked and kept as the editor does, and its program started. Run by hand only:
    /// `FLOW_EDITOR_LIVE=1 [FLOW_EDITOR_LIVE_LITE=<commit>] cargo test -- --ignored live_lite`.
    #[test]
    #[ignore]
    fn live_lite_runner() {
        if std::env::var_os("FLOW_EDITOR_LIVE").is_none() {
            return;
        }
        let api = GhApi(PathBuf::from("gh"));
        let t = Tooling {
            repository: "Tam-ma/tamma-brain".into(),
            commit: std::env::var("FLOW_EDITOR_LIVE_LITE")
                .unwrap_or_else(|_| "db3f458cf528c262adcd00e78d3bef94f92423a8".into()),
        };
        let root = temp("live-lite");
        let system = system().unwrap();
        let r = release(&api, &t, system).unwrap();
        eprintln!("{} is {} bytes", r.archive.name, r.archive.size);
        let began = std::time::Instant::now();
        let (program, sha) = run_fetch(&api, &root, "lite", &t, system, &starts).unwrap();
        eprintln!(
            "kept {} ({sha}) in {:?}",
            program.display(),
            began.elapsed()
        );
        assert_eq!(program.file_stem().unwrap(), LITE_PROGRAM);
        let released = crate::runner::lite::released(&program);
        assert!(released.wrangler, "it brings its own wrangler");
        assert_eq!(released.commit, t.commit);
        let began = std::time::Instant::now();
        let (deep, _) = kept_runner(&root, "lite", &t, true).unwrap();
        eprintln!("checked whole again in {:?}", began.elapsed());
        assert_eq!(deep, program);
        let _ = fs::remove_dir_all(&root);
    }
}
