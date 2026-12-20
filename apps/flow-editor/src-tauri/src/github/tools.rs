//! Each source's rules and runner, at the version the flows name.
//!
//! `flows.json` in the app's copy names, for each source, the repository its tooling comes from
//! and the commit that was released (`sources.<source>.tooling`). From that commit:
//!
//! - **Rules**: the source's contract files ([`flows::contract_places`]), read from the
//!   repository at that commit and kept under `<data>/tooling/<source>/rules/<commit>/`, laid out
//!   as in the repository, so that [`flows::read_contract`] reads them there. The SHA-256 of each
//!   file is kept with them and checked whenever they are used.
//! - **Runner**: the release `flow-runner-<short commit>` of that repository, with one archive for
//!   each system and `SHA256SUMS`. Its size is known before it is downloaded, and it is downloaded
//!   only when asked. It is checked against `SHA256SUMS`, unpacked with nothing outside its folder,
//!   started once, and kept under `<data>/tooling/<source>/runner/<commit>/`.
//!
//! A source with no release yet is "not published yet", never a failure. A download that failed
//! leaves what was kept before as it was. GitHub is asked only through an [`Api`]: `gh`, or the
//! app's own token, which is never shown.

use super::copy::{staging, Lock};
use super::secret::Token;
use crate::flows;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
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
/// The most entries, and bytes, an archive may unpack to.
const MOST_ENTRIES: usize = 50_000;
const MOST_UNPACKED: u64 = 4 * 1024 * 1024 * 1024;
/// How long the runner may take to answer the first time it is started.
const START_AT_MOST: Duration = Duration::from_secs(120);

/// What is kept next to what was fetched, to check it by.
const KEPT: &str = "fetched.json";

/// The runner's program in its folder.
pub const PROGRAM: &str = if cfg!(windows) {
    "Tamma.FlowRunner.exe"
} else {
    "Tamma.FlowRunner"
};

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

/// Why GitHub's answer was not had.
#[derive(Debug, Clone, PartialEq)]
pub enum ApiError {
    Offline,
    NoAccess,
    TooBig,
    Other(String),
}

impl ApiError {
    fn said(&self, repository: &str) -> String {
        match self {
            ApiError::Offline => "GitHub cannot be reached".into(),
            ApiError::NoAccess => format!("this account cannot open {repository}"),
            ApiError::TooBig => "it was larger than it should be".into(),
            ApiError::Other(why) => why.clone(),
        }
    }
}

pub const JSON: &str = "application/vnd.github+json";
pub const RAW: &str = "application/vnd.github.raw+json";
pub const BYTES: &str = "application/octet-stream";

/// GitHub's API, as the signed-in account sees it.
pub trait Api: Send + Sync {
    /// Writes GitHub's answer to `GET https://api.github.com/<path>` to `to`: `false` when there
    /// is no such thing. An answer of more than `most` bytes, or one that takes longer than
    /// `at_most`, is an error. What was written is to be dropped unless this says `true`.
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

/// Copies at most `most` bytes, and fails on more.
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

/// GitHub's API with the app's own token. The token goes to api.github.com alone: a redirect,
/// as a release's file is answered with, is followed without it.
pub struct TokenApi(pub Token);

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
            .get(&format!("https://api.github.com/{path}"))
            .header("Accept", accept)
            .header("Authorization", &format!("Bearer {}", self.0.reveal()))
            .header("X-GitHub-Api-Version", "2022-11-28")
            .header("User-Agent", "tamma-flow-editor")
            .call()
            .map_err(|_| ApiError::Offline)?;
        match answer.status().as_u16() {
            200..=299 => {}
            404 => return Ok(false),
            401 | 403 => return Err(ApiError::NoAccess),
            s => return Err(ApiError::Other(format!("GitHub answered {s}"))),
        }
        copy_most(&mut answer.body_mut().with_config().reader(), most, to)?;
        Ok(true)
    }
}

/// GitHub's API through `gh api`, signed in as `gh` is.
pub struct GhApi(pub PathBuf);

/// What `gh api` wrote to say why it failed: `Ok(false)` when there is no such thing.
pub fn gh_failed(said: &str) -> Result<bool, ApiError> {
    if said.contains("(HTTP 404)") {
        return Ok(false);
    }
    if said.contains("(HTTP 401)")
        || said.contains("(HTTP 403)")
        || said.contains("gh auth login")
        || said.contains("not logged in")
    {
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
    let line = said.lines().map(str::trim).find(|l| !l.is_empty());
    Err(ApiError::Other(match line {
        Some(l) => format!("gh said: {}", l.chars().take(200).collect::<String>()),
        None => "gh failed and did not say why".into(),
    }))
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
        let mut child = Command::new(&self.0)
            .args(["api", "-H", &format!("Accept: {accept}"), path])
            .env("GH_PROMPT_DISABLED", "1")
            .env("GH_NO_UPDATE_NOTIFIER", "1")
            .env("NO_COLOR", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| ApiError::Other(format!("gh could not start: {e}")))?;
        let mut out = child.stdout.take().expect("piped");
        let mut err = child.stderr.take().expect("piped");
        let errs = std::thread::spawn(move || {
            let mut said = vec![];
            let _ = (&mut err).take(4096).read_to_end(&mut said);
            let _ = io::copy(&mut err, &mut io::sink());
            said
        });
        let (tx, rx) = mpsc::sync_channel::<Option<Vec<u8>>>(16);
        std::thread::spawn(move || loop {
            let mut buf = vec![0; 64 * 1024];
            match out.read(&mut buf) {
                Ok(0) | Err(_) => {
                    let _ = tx.send(None);
                    return;
                }
                Ok(k) => {
                    buf.truncate(k);
                    if tx.send(Some(buf)).is_err() {
                        return;
                    }
                }
            }
        });
        let until = Instant::now() + at_most;
        let mut n = 0u64;
        let read = loop {
            match rx.recv_timeout(until.saturating_duration_since(Instant::now())) {
                Ok(None) => break Ok(()),
                Ok(Some(b)) => {
                    n += b.len() as u64;
                    if n > most {
                        break Err(ApiError::TooBig);
                    }
                    if let Err(e) = to.write_all(&b) {
                        break Err(ApiError::Other(e.to_string()));
                    }
                }
                Err(_) => break Err(ApiError::Offline),
            }
        };
        if read.is_err() {
            let _ = child.kill();
        }
        drop(rx);
        let status = child.wait();
        let said = String::from_utf8_lossy(&errs.join().unwrap_or_default()).into_owned();
        read?;
        match status {
            Ok(s) if s.success() => Ok(true),
            _ => gh_failed(&said),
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
        Failure::failed(e.said(repository))
    }

    pub fn why(&self) -> &str {
        match self {
            Failure::Unpublished(why) | Failure::Failed { why, .. } => why,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Kept {
    repository: String,
    commit: String,
    #[serde(default)]
    files: Vec<KeptFile>,
    #[serde(default)]
    archive: Option<KeptArchive>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct KeptFile {
    path: String,
    sha256: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct KeptArchive {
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

/// A path in an archive or a repository, made of plain names only: never absolute, never `..`.
fn plain(path: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            Component::CurDir => {}
            Component::Normal(n) => {
                let s = n.to_str()?;
                if s.contains(':') || s.contains('\\') {
                    return None;
                }
                out.push(s);
            }
            _ => return None,
        }
    }
    Some(out)
}

fn read_kept(dir: &Path, t: &Tooling) -> Option<Kept> {
    let text = fs::read(dir.join(KEPT)).ok()?;
    let kept: Kept = serde_json::from_slice(&text).ok()?;
    (kept.repository == t.repository && kept.commit == t.commit).then_some(kept)
}

/// The folder each kind of tooling of a source is kept in.
fn kept_in(root: &Path, source: &str, what: &str) -> PathBuf {
    root.join(source).join(what)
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

/// The rules kept for `t`, checked file by file: their folder, and one SHA-256 for them all.
pub fn kept_rules(root: &Path, source: &str, t: &Tooling) -> Option<(PathBuf, String)> {
    let dir = kept_in(root, source, "rules").join(&t.commit);
    let kept = read_kept(&dir, t)?;
    for f in &kept.files {
        let rel = plain(Path::new(&f.path))?;
        let bytes = fs::read(dir.join(rel)).ok()?;
        if sha256_of(&bytes) != f.sha256 {
            return None;
        }
    }
    let sha = rules_sha(&kept);
    Some((dir, sha))
}

/// The runner kept for `t`: its program, and the SHA-256 of the archive it came from.
pub fn kept_runner(root: &Path, source: &str, t: &Tooling) -> Option<(PathBuf, String)> {
    let dir = kept_in(root, source, "runner").join(&t.commit);
    let archive = read_kept(&dir, t)?.archive?;
    let program = dir.join(plain(Path::new(&archive.program))?);
    fs::symlink_metadata(&program)
        .ok()?
        .is_file()
        .then_some((program, archive.sha256))
}

/// Moves `made` into `dir`, in place of what was there.
fn put_in_place(made: &Path, dir: &Path) -> io::Result<()> {
    if fs::symlink_metadata(dir).is_ok() {
        fs::remove_dir_all(dir)?;
    }
    if let Some(parent) = dir.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::rename(made, dir)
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

/// GitHub answers "not found" both for what is not there and for a repository the account cannot
/// open: this tells which.
fn can_open(api: &dyn Api, t: &Tooling) -> Result<(), Failure> {
    match get_bytes(api, &format!("repos/{}", t.repository), JSON, MOST_JSON) {
        Ok(Some(_)) => Ok(()),
        Ok(None) => Err(Failure::api(ApiError::NoAccess, &t.repository)),
        Err(e) => Err(Failure::api(e, &t.repository)),
    }
}

// ---------------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------------

/// Fetches `source`'s contract files at `t`'s commit, unless they are kept already: the folder
/// [`flows::read_contract`] reads them from, and one SHA-256 for them all. A file the commit does
/// not have is left out, and read as missing.
pub fn fetch_rules(
    api: &dyn Api,
    root: &Path,
    source: &str,
    t: &Tooling,
) -> Result<(PathBuf, String), Failure> {
    if let Some(kept) = kept_rules(root, source, t) {
        return Ok(kept);
    }
    let (files, listed) = flows::contract_places(source)
        .ok_or_else(|| Failure::failed(format!("{source} is no source")))?;
    let parent = kept_in(root, source, "rules");
    let _lock = locked(&parent)?;
    if let Some(kept) = kept_rules(root, source, t) {
        return Ok(kept);
    }
    can_open(api, t)?;
    let fail = |e| Failure::api(e, &t.repository);
    let mut paths: Vec<String> = files.iter().map(|&p| p.to_owned()).collect();
    if let Some(folder) = listed {
        let at = format!("repos/{}/contents/{folder}?ref={}", t.repository, t.commit);
        if let Some(bytes) = get_bytes(api, &at, JSON, MOST_JSON).map_err(fail)? {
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
            paths.extend(names.into_iter().map(|n| format!("{folder}/{n}")));
        }
    }
    let made = Scratch(staging(&parent));
    let mut kept = Kept {
        repository: t.repository.clone(),
        commit: t.commit.clone(),
        files: vec![],
        archive: None,
    };
    let io_fail = |e: io::Error| Failure::failed(e.to_string());
    for path in paths {
        let at = format!("repos/{}/contents/{path}?ref={}", t.repository, t.commit);
        let Some(bytes) = get_bytes(api, &at, RAW, MOST_FILE).map_err(fail)? else {
            continue;
        };
        let to = made.0.join(plain(Path::new(&path)).expect("a plain path"));
        fs::create_dir_all(to.parent().expect("in a folder")).map_err(io_fail)?;
        fs::write(&to, &bytes).map_err(io_fail)?;
        kept.files.push(KeptFile {
            sha256: sha256_of(&bytes),
            path,
        });
    }
    fs::create_dir_all(&made.0).map_err(io_fail)?;
    let text = serde_json::to_vec_pretty(&kept).expect("serializes");
    fs::write(made.0.join(KEPT), text).map_err(io_fail)?;
    let dir = parent.join(&t.commit);
    put_in_place(&made.0, &dir).map_err(io_fail)?;
    Ok((dir, rules_sha(&kept)))
}

// ---------------------------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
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

/// The release of `t`'s runner, for `system`: what it is, and how big, without downloading it.
pub fn release(api: &dyn Api, t: &Tooling, system: &str) -> Result<Release, Failure> {
    let at = format!("repos/{}/releases/tags/{}", t.repository, t.tag());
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
    match (asset(&name), asset("SHA256SUMS")) {
        (Some(archive), Some(sums)) => Ok(Release { archive, sums }),
        (None, _) => Err(Failure::Unpublished(format!(
            "release {} has none for this computer ({system})",
            t.tag()
        ))),
        (_, None) => Err(Failure::Unpublished(format!(
            "release {} has no SHA256SUMS",
            t.tag()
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

/// Writes to a file and counts its SHA-256 on the way.
struct Hashing {
    file: fs::File,
    sha: Sha256,
}

impl Write for Hashing {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.file.write(buf)?;
        self.sha.update(&buf[..n]);
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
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

/// Unpacks a `.tar.gz` into `into`, where everything must be in the folder `top`. Nothing is
/// written outside it: no absolute paths, no `..`, no hard links, and links only to what is next
/// to or below them.
pub fn unpack(archive: &Path, into: &Path, top: &str) -> Result<(), String> {
    let file = fs::File::open(archive).map_err(|e| e.to_string())?;
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(io::BufReader::new(file)));
    fs::create_dir_all(into).map_err(|e| e.to_string())?;
    let mut count = 0;
    let mut total = 0u64;
    let unreadable = |e: io::Error| format!("the archive could not be read: {e}");
    for entry in tar.entries().map_err(unreadable)? {
        let mut entry = entry.map_err(unreadable)?;
        count += 1;
        if count > MOST_ENTRIES {
            return Err(format!("the archive has more than {MOST_ENTRIES} files"));
        }
        let raw = entry.path().map_err(unreadable)?.into_owned();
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
        let dest = into.join(&rel);
        let kind = entry.header().entry_type();
        if kind.is_dir() {
            fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
        } else if kind.is_file() {
            total += entry.size();
            if total > MOST_UNPACKED {
                return Err("the archive unpacks to more than it should".into());
            }
            fs::create_dir_all(dest.parent().expect("in a folder")).map_err(|e| e.to_string())?;
            entry.unpack(&dest).map_err(|e| e.to_string())?;
        } else if kind.is_symlink() {
            let target = entry
                .link_name()
                .map_err(unreadable)?
                .ok_or("the archive has a link to nothing")?
                .into_owned();
            if !goes_down(&target) {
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
        } else if kind.is_pax_global_extensions() || kind.is_pax_local_extensions() {
            continue;
        } else {
            return Err(format!(
                "the archive has something that is not a file, folder or link: {}",
                raw.display()
            ));
        }
    }
    Ok(())
}

/// Takes away the mark macOS puts on what was downloaded, so that the runner starts without
/// asking: it is not signed. The downloads here do not make one; this is for any that did.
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
/// ends with 0.
pub fn starts(program: &Path) -> Result<(), String> {
    let empty = staging(&std::env::temp_dir());
    fs::create_dir_all(&empty).map_err(|e| e.to_string())?;
    let _gone = Scratch(empty.clone());
    let mut child = Command::new(program)
        .arg("manifest")
        .arg("--flows")
        .arg(&empty)
        .current_dir(program.parent().unwrap_or(Path::new(".")))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("it could not start: {e}"))?;
    let until = Instant::now() + START_AT_MOST;
    loop {
        match child.try_wait() {
            Ok(Some(s)) if s.success() => return Ok(()),
            Ok(Some(s)) => {
                return Err(match s.code() {
                    Some(code) => format!("it ended with {code}"),
                    None => "it was stopped".into(),
                })
            }
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "it did not end in {} seconds",
                    START_AT_MOST.as_secs()
                ));
            }
        }
    }
}

/// Downloads `source`'s runner for `system`, unless it is kept already: its program, and the
/// SHA-256 of its archive. `start` is how it is tried before it is kept ([`starts`]).
pub fn fetch_runner(
    api: &dyn Api,
    root: &Path,
    source: &str,
    t: &Tooling,
    system: &str,
    start: &dyn Fn(&Path) -> Result<(), String>,
) -> Result<(PathBuf, String), Failure> {
    if let Some(kept) = kept_runner(root, source, t) {
        return Ok(kept);
    }
    let parent = kept_in(root, source, "runner");
    let _lock = locked(&parent)?;
    if let Some(kept) = kept_runner(root, source, t) {
        return Ok(kept);
    }
    let rel = release(api, t, system)?;
    let not_downloaded = |e: ApiError| Failure::Failed {
        why: "could not be downloaded".into(),
        detail: Some(e.said(&t.repository)),
    };
    let sums = get_bytes(api, &asset_path(t, &rel.sums), BYTES, 64 * 1024)
        .map_err(not_downloaded)?
        .ok_or_else(|| not_downloaded(ApiError::Other("SHA256SUMS is not there".into())))?;
    let expected =
        sum_for(&String::from_utf8_lossy(&sums), &rel.archive.name).ok_or_else(|| {
            Failure::Failed {
                why: "was not the file expected".into(),
                detail: Some(format!("SHA256SUMS does not list {}", rel.archive.name)),
            }
        })?;

    let work = Scratch(staging(&parent));
    let io_fail = |e: io::Error| Failure::failed(e.to_string());
    fs::create_dir_all(&work.0).map_err(io_fail)?;
    let archive = work.0.join(&rel.archive.name);
    let mut to = Hashing {
        file: fs::File::create(&archive).map_err(io_fail)?,
        sha: Sha256::new(),
    };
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
    let got = hex(&to.sha.finalize());
    if got != expected {
        return Err(Failure::Failed {
            why: "was not the file expected".into(),
            detail: Some(format!("SHA-256 {got}, where SHA256SUMS says {expected}")),
        });
    }

    let top = folder_of(system);
    let unpacked = work.0.join("unpacked");
    unpack(&archive, &unpacked, &top).map_err(|why| Failure::Failed {
        why: "was not the file expected".into(),
        detail: Some(why),
    })?;
    let folder = unpacked.join(&top);
    let says = fs::read_to_string(folder.join("COMMIT")).unwrap_or_default();
    let says = says.trim();
    if says.len() < 7 || !t.commit.starts_with(says) {
        return Err(Failure::Failed {
            why: "was not the file expected".into(),
            detail: Some(format!(
                "it says it was built from {:?}, not {}",
                says.chars().take(64).collect::<String>(),
                t.commit
            )),
        });
    }
    let program = folder.join(PROGRAM);
    if !fs::symlink_metadata(&program).is_ok_and(|m| m.is_file()) {
        return Err(Failure::Failed {
            why: "was not the file expected".into(),
            detail: Some(format!("it has no {PROGRAM}")),
        });
    }
    unquarantine(&unpacked);
    start(&program).map_err(|why| Failure::Failed {
        why: "did not start".into(),
        detail: Some(why),
    })?;
    let kept = Kept {
        repository: t.repository.clone(),
        commit: t.commit.clone(),
        files: vec![],
        archive: Some(KeptArchive {
            name: rel.archive.name.clone(),
            sha256: got.clone(),
            size: rel.archive.size,
            program: format!("{top}/{PROGRAM}"),
        }),
    };
    fs::write(
        unpacked.join(KEPT),
        serde_json::to_vec_pretty(&kept).expect("serializes"),
    )
    .map_err(io_fail)?;
    let dir = parent.join(&t.commit);
    put_in_place(&unpacked, &dir).map_err(io_fail)?;
    Ok((dir.join(&top).join(PROGRAM), got))
}

fn asset_path(t: &Tooling, a: &Asset) -> String {
    format!("repos/{}/releases/assets/{}", t.repository, a.id)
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
    /// Kept on this computer and checked.
    Kept { sha256: String },
    /// Published, not downloaded yet: a runner, before a run needs it.
    Available { size: u64 },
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
        let (dir, sha) = fetch_rules(&api, &root, "brain", &t).unwrap();
        assert_eq!(dir, root.join("brain/rules").join(COMMIT));
        assert_eq!(sha.len(), 64);
        let read = flows::read_contract("brain", &dir).unwrap();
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
        assert_eq!(
            fetch_rules(&api, &root, "brain", &t).unwrap(),
            (dir.clone(), sha)
        );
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
        let (dir, _) = fetch_rules(&api, &root, "lite", &t).unwrap();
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
        let (old, _) = fetch_rules(&api, &root, "brain", &t).unwrap();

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
        let left: Vec<_> = fs::read_dir(root.join("brain/rules"))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n != "fetch.lock")
            .collect();
        assert_eq!(left, [COMMIT]);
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
            h.as_old_mut().name[..name.len()].copy_from_slice(name);
            h.set_entry_type(*kind);
            h.set_mode(if path.ends_with("FlowRunner") {
                0o755
            } else {
                0o644
            });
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
    }

    fn started() -> impl Fn(&Path) -> Result<(), String> {
        |p: &Path| {
            assert!(p.ends_with(PROGRAM));
            Ok(())
        }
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
        assert!(matches!(e, Failure::Unpublished(ref w) if w.contains("none for this computer")));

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
        let (program, sha) = fetch_runner(&api, &root, "brain", &t, SYSTEM, &started()).unwrap();
        assert_eq!(sha, sha256_of(&archive));
        assert_eq!(
            program,
            root.join("brain/runner")
                .join(COMMIT)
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
            kept_runner(&root, "brain", &t),
            Some((program.clone(), sha.clone()))
        );

        // Kept: not downloaded again, nor tried.
        let before = api.asked().len();
        let never = |_: &Path| -> Result<(), String> { panic!("tried again") };
        assert_eq!(
            fetch_runner(&api, &root, "brain", &t, SYSTEM, &never).unwrap(),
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
        assert_eq!(left, [COMMIT]);
    }

    fn fails_and_keeps_nothing(
        api: &MemoryApi,
        t: &Tooling,
        start: &dyn Fn(&Path) -> Result<(), String>,
    ) -> Failure {
        let root = temp("bad");
        let e = fetch_runner(api, &root, "brain", t, SYSTEM, start).unwrap_err();
        assert!(kept_runner(&root, "brain", t).is_none());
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
            assert!(unpack(&file, &into, &top).is_err(), "{what}");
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
        unpack(&at.join("a.tar.gz"), &at.join("into"), &top).unwrap();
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
            Err(ApiError::Other(
                "gh said: gh: Server Error (HTTP 502)".into()
            ))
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
            let (program, _) = fetch_runner(&api, &root, "brain", &t, SYSTEM, &started()).unwrap();
            match change {
                "dependency" => spoil(&program.with_file_name("lib").join("sample.dll")),
                "program" => spoil(&program),
                _ => spoil(&program.with_file_name("planted.dll")),
            }
            assert_eq!(kept_runner(&root, "brain", &t), None, "{change}");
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
        let (dir, _) = fetch_rules(&api, &root, "lite", &t).unwrap();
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
        assert!(unpack(&at.join("big.tar.gz"), &at.join("into"), &folder_of(SYSTEM)).is_err());
        fs::write(at.join("small.tar.gz"), with_pax(10)).unwrap();
        unpack(&at.join("small.tar.gz"), &at.join("ok"), &folder_of(SYSTEM)).unwrap();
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
        assert!(unpack(&at.join("a.tar.gz"), &at.join("into"), &top).is_err());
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
        let (dir, _) = fetch_rules(&api, &root, "brain", &t).unwrap();
        assert!(flows::read_contract("brain", &dir)
            .unwrap()
            .iter()
            .all(|f| matches!(f, flows::ContractFile::Present { .. })));
        let system = system().unwrap();
        let r = release(&api, &t, system).unwrap();
        eprintln!("{} is {} bytes", r.archive.name, r.archive.size);
        let (program, sha) = fetch_runner(&api, &root, "brain", &t, system, &starts).unwrap();
        eprintln!("kept {} ({sha})", program.display());
        let _ = fs::remove_dir_all(&root);
    }
}
