//! Running flows: each source's own runner, started by the host and followed by the page.
//!
//! The host decides what runs. The program is the one built in the source's product checkout, or
//! one the owner picked in a dialog; the arguments are made here, and there is no shell. The page
//! gives a definition's text and names a project or a recording the owner picked in a dialog,
//! never a path. A sandbox run gets a new, empty folder the host makes: the page cannot name one.

#[cfg(unix)]
pub(crate) mod leftover;
pub(crate) mod lite;
pub mod process;
pub(crate) mod tools;
pub(crate) mod tree;

use crate::flows::{folder_inside, no_link, ErrorKind, HostError};
use crate::github::{Ask, Launch, Shown};
use crate::{io, text};
use process::{Limits, Output, Process, Spec, LIMITS};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Mode {
    DryRun,
    Sandbox,
    Replay,
}

impl Mode {
    /// As every runner's command has it.
    fn name(self) -> &'static str {
        match self {
            Mode::DryRun => "dry-run",
            Mode::Sandbox => "sandbox",
            Mode::Replay => "replay",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OrderName {
    Resume,
    Step,
    Pause,
    Abort,
    Breakpoints,
}

/// What a source's runner can do: the Run panel hides the rest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Supports {
    modes: BTreeMap<Mode, ModeSupports>,
    engine: bool,
    validate: bool,
}

/// What it takes in one kind of run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeSupports {
    orders: Vec<OrderName>,
    project: bool,
    stand_ins: Option<StandIns>,
    versions: bool,
    script: bool,
}

/// How a runner takes results that stand in for its own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StandIns {
    every_visit: bool,
    each_visit: bool,
    normal_visit: bool,
    answers: bool,
    whole: bool,
    /// The option that names their file.
    #[serde(skip)]
    option: &'static str,
}

/// Where a runner's program comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    /// The owner picked it.
    Picked,
    /// The release the flows name, which the editor got.
    Release,
    /// It is built in the source's checkout.
    Checkout,
}

/// The program that runs the flows, as the owner sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Program {
    path: String,
    from: Origin,
    /// What it calls itself.
    version: String,
    /// What else it runs with, and where that was found.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    uses: Vec<Used>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Used {
    name: &'static str,
    path: String,
}

/// Something a runner does not start without.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Need {
    /// What is wrong, plainly.
    what: String,
    /// The paths and versions behind it, which the page shows only when asked.
    #[serde(skip_serializing_if = "Option::is_none")]
    details: Option<String>,
    /// The commands that bring it, and the folder they are for.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    commands: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dir: Option<String>,
}

impl Need {
    fn of(what: String) -> Need {
        Need {
            what,
            details: None,
            commands: vec![],
            dir: None,
        }
    }
}

/// Whether a source's flows can be run here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Status {
    Ready {
        /// It only acts out a run.
        simulated: bool,
        supports: Supports,
        #[serde(skip_serializing_if = "Option::is_none")]
        program: Option<Program>,
        /// What an older release of Lite's runner gets before its first run on this computer.
        #[serde(skip_serializing_if = "Option::is_none")]
        tools: Option<Box<tools::Need>>,
    },
    /// There is no runner (yet).
    Missing {
        why: String,
        /// What is behind it, which the page shows only when asked.
        #[serde(skip_serializing_if = "Option::is_none")]
        details: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        issue: Option<&'static str>,
        /// The program the owner picked, when that is what is wrong.
        #[serde(skip_serializing_if = "Option::is_none")]
        picked: Option<String>,
        /// What is used once the program picked is let go of.
        #[serde(skip_serializing_if = "Option::is_none")]
        instead: Option<Origin>,
        /// Where the runner that is missing was to come from. A release is none a person can
        /// build or install, so the page only offers to get it, or to try again.
        #[serde(skip_serializing_if = "Option::is_none")]
        from: Option<Origin>,
        /// What is not there, of a runner the editor knows how to start.
        #[serde(skip_serializing_if = "Option::is_none")]
        needs: Option<Vec<Need>>,
        /// The release to download, as the page shows it and asks for it.
        #[serde(skip_serializing_if = "Option::is_none")]
        get: Option<Box<Shown>>,
    },
    /// There is one, and it does not run on this system.
    Unavailable { why: String },
}

impl Status {
    /// Why no run can start, with all that is missing.
    fn refusal(self) -> HostError {
        let why = match self {
            Status::Missing { why, needs, .. } => {
                let needs = needs.into_iter().flatten().map(|n| n.what);
                std::iter::once(why)
                    .chain(needs)
                    .collect::<Vec<_>>()
                    .join(" ")
            }
            Status::Unavailable { why } => why,
            Status::Ready { .. } => String::new(),
        };
        HostError::new(ErrorKind::NoRunner, why)
    }
}

/// A source's runner, found: the program, the arguments and variables that come before a run's
/// own, and how it speaks.
#[derive(Debug)]
struct Found {
    program: PathBuf,
    first: Vec<OsString>,
    env: Vec<(OsString, OsString)>,
    /// None for one that only acts out a run.
    real: Option<Program>,
    supports: Supports,
    line: OrderLine,
    limits: Limits,
    /// What Lite's runs with; None for one that takes Desktop's arguments.
    lite: Option<lite::Place>,
    /// What holds its release until the run ends, when it is one.
    lease: Option<crate::github::tools::Lease>,
}

/// An order as the line this runner reads on its stdin.
type OrderLine = fn(&Order) -> Result<String, HostError>;

const DESKTOP_ISSUE: &str = "Tam-ma/tamma-desktop#963";

/// A checkout's own program: the newest one of that name built in it, or in `target_dir`, the
/// `CARGO_TARGET_DIR` cargo builds in when it is set. It is reached through no link and is a
/// program, or it is not used. No reason when it is only not built.
fn built(
    checkout: &Path,
    target_dir: Option<OsString>,
    name: &str,
) -> Result<PathBuf, Option<String>> {
    let (root, target) = match target_dir.filter(|d| !d.is_empty()) {
        Some(dir) => {
            let dir = checkout.join(dir);
            let real = fs::canonicalize(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
            (real, PathBuf::new())
        }
        None => (checkout.to_owned(), PathBuf::from("target")),
    };
    let mut newest: Option<(SystemTime, PathBuf)> = None;
    let mut wrong = None;
    for profile in ["release", "debug"] {
        let found = folder_inside(&root, &target.join(profile), false).and_then(|dir| {
            let file = dir.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
            fs::symlink_metadata(&file).map_err(|e| crate::flows::io_error(e, &file))?;
            let file = no_link(&root, &file)?;
            let built = is_program(&file)?;
            Ok((built, file))
        });
        match found {
            Ok(one) => newest = newest.max(Some(one)),
            Err(e) if e.kind == ErrorKind::Missing => {}
            Err(e) => wrong = Some(e.message),
        }
    }
    newest.map(|(_, file)| file).ok_or(wrong)
}

fn desktop_program(checkout: &Path, target_dir: Option<OsString>) -> Result<PathBuf, String> {
    built(checkout, target_dir, "tamma").map_err(|why| {
        why.unwrap_or_else(|| {
            "The checkout's `tamma` is not built. Run `cargo build -p tamma-cli` in it, or choose the program.".into()
        })
    })
}

/// When a file that can be run was last changed; refused when it is something else.
fn is_program(file: &Path) -> Result<SystemTime, HostError> {
    let about = fs::metadata(file).map_err(|e| crate::flows::io_error(e, file))?;
    #[cfg(unix)]
    let runs = std::os::unix::fs::PermissionsExt::mode(&about.permissions()) & 0o111 != 0;
    #[cfg(not(unix))]
    let runs = file
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("exe"));
    if about.is_file() && runs {
        return about.modified().map_err(io);
    }
    Err(HostError::new(
        ErrorKind::Invalid,
        format!("{} is not a program", file.display()),
    ))
}

/// What a program answered: its lines, what it wrote beside them, and its exit code.
struct Asked {
    out: Vec<String>,
    err: Vec<String>,
    code: Option<i32>,
}

/// Starts a program that says something about itself and ends. The answer is waited for, but not
/// for ever.
fn ask(
    program: &Path,
    args: &[&str],
    env: Vec<(OsString, OsString)>,
    at_most: Duration,
) -> Result<Asked, String> {
    let spec = Spec {
        program: program.into(),
        args: args.iter().map(Into::into).collect(),
        dir: std::env::temp_dir(),
        env,
        input: None,
    };
    let limits = process::Limits {
        total: 64 * 1024,
        ..LIMITS
    };
    let name = program.display();
    let p = Process::start(spec, limits, |_| ())
        .map_err(|e| format!("{name} could not be started: {e}"))?;
    let until = Instant::now() + at_most;
    let (mut out, mut err) = (vec![], vec![]);
    while Instant::now() < until {
        for o in p.read(Duration::from_millis(100)) {
            match o {
                Output::Line { text } => out.push(text),
                Output::Stderr { text } => err.push(text),
                Output::Exit { code } => return Ok(Asked { out, err, code }),
                _ => {}
            }
        }
    }
    Err(format!("{name} does not say its version."))
}

/// What the program says its version is, when it has the `flow` command: how a runner is told from
/// a `tamma` of before there was one.
fn ask_version(program: &Path, at_most: Duration) -> Result<String, String> {
    let Asked { out, code, .. } = ask(program, &["flow", "--version"], vec![], at_most)?;
    if code != Some(0) {
        return Err(format!("{} cannot run flows yet.", program.display()));
    }
    let first = out.into_iter().next().unwrap_or_default();
    Ok(first.chars().take(100).collect())
}

fn desktop_supports() -> Supports {
    use OrderName::*;
    let each = |mode| {
        let dry = mode == Mode::DryRun;
        let takes = ModeSupports {
            orders: vec![Resume, Step, Pause, Abort, Breakpoints],
            project: dry,
            stand_ins: dry.then_some(StandIns {
                every_visit: true,
                each_visit: false,
                normal_visit: false,
                answers: false,
                whole: true,
                option: "--results",
            }),
            versions: false,
            script: false,
        };
        (mode, takes)
    };
    Supports {
        modes: [Mode::DryRun, Mode::Sandbox, Mode::Replay].map(each).into(),
        engine: true,
        validate: false,
    }
}

/// Desktop reads each order as a JSON object, of the form it has confirmed.
fn desktop_line(order: &Order) -> Result<String, HostError> {
    use serde_json::json;
    let line = match order {
        Order::Resume => json!({ "control": "resume" }),
        Order::Step => json!({ "control": "step" }),
        Order::Pause => json!({ "control": "pause" }),
        Order::Abort => json!({ "control": "abort" }),
        Order::Breakpoints { stages } => {
            for s in stages {
                sendable(s)?;
            }
            json!({ "control": "breakpoints", "stageIds": stages })
        }
    };
    Ok(line.to_string())
}

/// The simulated runner of `packages/runner`, in a development build whose environment asks for
/// it with `FLOW_EDITOR_SIMULATED_RUNNER=1`. The host of a released app cannot start it.
#[cfg(debug_assertions)]
fn simulated(source: &str) -> Option<Found> {
    let asked = std::env::var_os("FLOW_EDITOR_SIMULATED_RUNNER");
    simulates(source, asked.as_deref()).then(simulated_desktop)
}

/// Only for a source with no runner of its own here: one that has it never falls back to this.
#[cfg(debug_assertions)]
fn simulates(source: &str, asked: Option<&std::ffi::OsStr>) -> bool {
    source == "desktop" && asked.is_some_and(|v| v == "1")
}

#[cfg(debug_assertions)]
fn simulated_desktop() -> Found {
    const STEP: &str = "SIMULATED_STEP_MS";
    let script = ["..", "..", "..", "packages", "runner", "bin"]
        .iter()
        .fold(PathBuf::from(env!("CARGO_MANIFEST_DIR")), |p, s| p.join(s))
        .join("simulated-runner.ts");
    Found {
        program: "node".into(),
        first: vec![script.into()],
        env: std::env::var_os(STEP)
            .map(|ms| (STEP.into(), ms))
            .into_iter()
            .collect(),
        real: None,
        supports: desktop_supports(),
        line: desktop_line,
        limits: LIMITS,
        lite: None,
        lease: None,
    }
}

#[cfg(not(debug_assertions))]
fn simulated(_source: &str) -> Option<Found> {
    None
}

/// What the page asks to run.
#[derive(Debug, Deserialize)]
pub struct Request {
    source: String,
    mode: Mode,
    definition: String,
    /// Which of the definition's flows, where it holds several: a playbook of Lite's pack.
    workflow: Option<String>,
    engine: Option<u32>,
    #[serde(default)]
    breakpoints: Vec<String>,
    #[serde(default)]
    step: bool,
    /// The pick that is the project of a dry run.
    project: Option<String>,
    /// The pick that is the recording to replay.
    recording: Option<String>,
    /// A second version for the same run: no runner the host starts has that yet.
    against: Option<String>,
    /// The results that stand in for steps' own, as the file this runner takes.
    #[serde(rename = "standIns")]
    stand_ins: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Order {
    Resume,
    Step,
    Pause,
    Abort,
    Breakpoints { stages: Vec<String> },
}

/// Where the folders of runs that may be left are noted, beside `marks`.
fn left_notes(marks: &Path) -> PathBuf {
    marks.with_file_name("run-folders")
}

/// How the name of each run's folder starts.
const RUN_FOLDER: &str = "tamma-flow-editor-run-";

/// Whether the folder is one this app makes for a run.
fn is_run_folder(dir: &Path) -> bool {
    dir.parent() == Some(&std::env::temp_dir())
        && dir
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with(RUN_FOLDER))
}

/// The files of one run, removed with it.
pub(crate) struct Files {
    pub(crate) dir: PathBuf,
    /// Where Lite's runner keeps what it started, which clears itself away after it.
    temp: Option<PathBuf>,
    /// A run's turn, until it is over.
    turn: Option<lite::Turn>,
    /// The note that says the folder is there, kept until it is gone.
    note: Option<PathBuf>,
    /// What holds the runner's release, let go once the rest is.
    lease: Option<crate::github::tools::Lease>,
}

/// A run's folder that may be left: by an editor that crashed, or one that could not remove it
/// yet. The next editor to start removes it once that editor is gone.
#[derive(Serialize, Deserialize)]
struct Left {
    editor: u32,
    folder: PathBuf,
}

/// How long a run's folder is tried to be removed for: Windows may hold a file of a process that
/// has just ended, or a virus scanner one that was just written, for a while longer.
const REMOVE_FOR: Duration = Duration::from_secs(3);

/// Removes each run's folder noted in `notes` whose editor is gone, and its note; one that cannot
/// be removed yet stays noted. This editor's own notes are of one that had its number before.
pub(crate) fn sweep_left(notes: &Path) {
    for entry in fs::read_dir(notes).into_iter().flatten().flatten() {
        let note = entry.path();
        let said = fs::read(&note)
            .ok()
            .and_then(|b| serde_json::from_slice::<Left>(&b).ok());
        if let Some(left) = said {
            if left.editor != std::process::id() && is_running(left.editor) {
                continue;
            }
            if is_run_folder(&left.folder) {
                if let Err(e) = fs::remove_dir_all(&left.folder) {
                    if left.folder.exists() {
                        eprintln!(
                            "a run's folder, {}, is still there: {e}",
                            left.folder.display()
                        );
                        continue;
                    }
                }
            }
        }
        let _ = fs::remove_file(&note);
    }
}

/// Whether a process with that number is running.
#[cfg(unix)]
fn is_running(pid: u32) -> bool {
    let Ok(pid) = libc::pid_t::try_from(pid) else {
        return false;
    };
    // SAFETY: signal 0 sends nothing; it only asks whether there is such a process.
    pid > 0
        && (unsafe { libc::kill(pid, 0) } == 0
            || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM))
}

#[cfg(windows)]
fn is_running(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    // SAFETY: the handle is checked, read once and closed.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code = 0u32;
        let got = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        got != 0 && code == STILL_ACTIVE as u32
    }
}

impl Files {
    /// A new folder only this user can open. It fails when the folder exists.
    pub(crate) fn new() -> std::io::Result<Files> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let dir = std::env::temp_dir().join(format!(
            "{RUN_FOLDER}{}-{now:x}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        make_private(&dir)?;
        Ok(Files {
            dir,
            temp: None,
            turn: None,
            note: None,
            lease: None,
        })
    }

    /// Notes the folder in `notes` until it is removed, for the next editor to remove it if this
    /// one cannot, or crashes first.
    pub(crate) fn note_in(&mut self, notes: &Path) -> std::io::Result<()> {
        fs::create_dir_all(notes)?;
        let name = self.dir.file_name().unwrap_or_default().to_string_lossy();
        let note = notes.join(format!("{name}.json"));
        let left = Left {
            editor: std::process::id(),
            folder: self.dir.clone(),
        };
        fs::write(&note, serde_json::to_vec(&left)?)?;
        self.note = Some(note);
        Ok(())
    }

    fn write(&self, name: &str, text: &str) -> std::io::Result<PathBuf> {
        let path = self.dir.join(name);
        fs::write(&path, text)?;
        Ok(path)
    }
}

pub(crate) fn make_private(dir: &Path) -> std::io::Result<()> {
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut b = fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
    b.create(dir)
}

impl Drop for Files {
    fn drop(&mut self) {
        if let Some(temp) = &self.temp {
            if !lite::settle(temp) {
                eprintln!(
                    "Lite's gateway had not cleared itself away from {}",
                    temp.display()
                );
            }
        }
        let until = Instant::now() + REMOVE_FOR;
        let gone = loop {
            match fs::remove_dir_all(&self.dir) {
                Ok(()) => break Ok(()),
                Err(_) if !self.dir.exists() => break Ok(()),
                Err(e) if Instant::now() > until => break Err(e),
                Err(_) => std::thread::sleep(Duration::from_millis(50)),
            }
        };
        match (gone, &self.note) {
            (Ok(()), Some(note)) => {
                let _ = fs::remove_file(note);
            }
            (Ok(()), None) => {}
            (Err(e), note) => eprintln!(
                "a run's folder, {}, could not be removed: {e}.{}",
                self.dir.display(),
                if note.is_some() {
                    " It is noted, and removed when the editor starts again."
                } else {
                    ""
                }
            ),
        }
    }
}

/// Something the owner picked in a dialog: the page only has its id.
#[derive(Clone)]
enum Pick {
    Project(PathBuf),
    /// The text as it was when picked: what the page compares with is what is replayed.
    Recording(Arc<str>),
}

/// The picks kept: the newest ones.
const PICKS: usize = 8;
/// The largest recording read.
const RECORDING_LIMIT: u64 = 64 * 1024 * 1024;

/// The one place for a run.
enum Place {
    /// Taken: the run may still be stopped before there is one.
    Reserved,
    Going {
        process: Arc<Process>,
        line: OrderLine,
        /// What to note, and where, once Lite's gateway has started.
        first: Option<(lite::Noter, String)>,
    },
}

/// The run going, if any, and what the owner picked for the next.
#[derive(Default)]
pub struct Runner {
    active: Mutex<Option<(u32, Place)>>,
    picks: Mutex<VecDeque<(String, Pick)>>,
    next: AtomicU32,
    /// The programs the owner picked, by source.
    programs: Mutex<HashMap<String, PathBuf>>,
    /// Where the Node that came with the editor is, if it came with one.
    node: Mutex<Option<PathBuf>>,
    /// Where the release the flows name is: GitHub's tooling. None in a test, where they name none.
    releases: Mutex<Option<Releases>>,
    /// An older release's tools, while they are got.
    tools: Mutex<Option<tools::Getting>>,
    /// npm's folder, in place of the one of the home folder: for a test.
    npm_cache: Mutex<Option<PathBuf>>,
    /// What each program said its version is when asked that way, while its files stay the same.
    versions: Mutex<HashMap<(Asks, PathBuf), Version>>,
    /// Where each run is noted for the next editor, once it is known.
    #[cfg_attr(not(unix), allow(dead_code))]
    marks: Mutex<Option<PathBuf>>,
    /// Stops what a dead editor left. No run starts before it is done: its gateway may still be
    /// installing what another needs.
    sweep: Mutex<Option<std::thread::JoinHandle<()>>>,
}

/// A version, and when each file it depends on was last changed.
type Version = (Vec<SystemTime>, String);

/// Where a source's release is found, for each [`Ask`].
pub type Releases = Arc<dyn Fn(&str, Ask) -> Launch + Send + Sync>;

/// Whether `program` speaks as Lite's runner: how a release of it is tried before it is kept.
pub(crate) fn lite_speaks(program: &Path, at_most: Duration) -> Result<(), String> {
    lite::ask_version(program, at_most).map(drop)
}

/// How a program is asked for its version.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Asks {
    Desktop,
    Lite,
    /// The program of a folder that also needs its `npx`.
    Node,
}

/// How long a program has to say its version. The first start of one just built may be checked by
/// the system first.
const ANSWER: Duration = Duration::from_secs(15);

impl Runner {
    /// The programs kept in the settings become the ones in use.
    pub fn adopt(&self, settings: &serde_json::Value) {
        let kept = settings["runners"].as_object().into_iter().flatten();
        *self.programs.lock().unwrap() = kept
            .filter_map(|(source, p)| Some((source.clone(), p.as_str()?.into())))
            .collect();
    }

    /// Notes each run in `marks` from now on, and stops those a dead editor left there; then
    /// removes the folders of runs that were left, by it or by one that could not remove them yet.
    pub fn watch(&self, marks: PathBuf) {
        let dir = marks.clone();
        let sweep = move || {
            #[cfg(unix)]
            leftover::stop_leftovers(&dir, is_run_folder, leftover::BY_ITSELF);
            sweep_left(&left_notes(&dir));
        };
        *self.sweep.lock().unwrap() = Some(std::thread::spawn(sweep));
        *self.marks.lock().unwrap() = Some(marks);
    }

    /// Waits until what a dead editor left is stopped.
    fn swept(&self) {
        if let Some(sweep) = self.sweep.lock().unwrap().take() {
            let _ = sweep.join();
        }
    }

    /// The version of a program that is what it is asked as, or why it is not.
    fn version(&self, asks: Asks, program: &Path) -> Result<String, String> {
        let changed = Self::stamp(asks, program)?;
        let key = (asks, program.to_owned());
        let known = self.versions.lock().unwrap().get(&key).cloned();
        if let Some((_, version)) = known.filter(|(at, _)| *at == changed) {
            return Ok(version);
        }
        let version = match asks {
            Asks::Desktop => ask_version(program, ANSWER),
            Asks::Lite => lite::ask_version(program, ANSWER),
            Asks::Node => lite::ask_node(program.parent().unwrap_or(program), ANSWER),
        }?;
        let mut versions = self.versions.lock().unwrap();
        versions.insert(key, (changed, version.clone()));
        Ok(version)
    }

    /// When the program, and for Node its npx, were last changed: a version known is known as long
    /// as they are not.
    fn stamp(asks: Asks, program: &Path) -> Result<Vec<SystemTime>, String> {
        let mut changed = vec![is_program(program).map_err(|e| e.message)?];
        if asks == Asks::Node {
            changed.push(lite::npx(program.parent().unwrap_or(program))?);
        }
        Ok(changed)
    }

    /// The version of a program already asked, unchanged since: found without running it.
    fn known_version(&self, asks: Asks, program: &Path) -> Option<String> {
        let changed = Self::stamp(asks, program).ok()?;
        let versions = self.versions.lock().unwrap();
        let (at, version) = versions.get(&(asks, program.to_owned()))?;
        (*at == changed).then(|| version.clone())
    }

    /// The source's runner, or why there is none.
    fn find(
        &self,
        source: &str,
        checkout: Result<PathBuf, HostError>,
        ask: Ask,
    ) -> Result<Found, Status> {
        if let Some(found) = simulated(source) {
            return Ok(found);
        }
        let missing =
            |why: String, issue: Option<&'static str>, picked: Option<&Path>| Status::Missing {
                why,
                details: None,
                issue,
                picked: picked.map(text),
                instead: picked.map(|_| Origin::Checkout),
                from: None,
                needs: None,
                get: None,
            };
        if source == "lite" {
            let var = |name: &str| std::env::var_os(name).map(PathBuf::from);
            let path = std::env::var_os("PATH");
            let places = if cfg!(windows) {
                let on_path = path.iter().flat_map(std::env::split_paths).collect();
                lite::windows_node_places(on_path, var)
            } else {
                lite::node_places(path.as_deref(), var("HOME").as_deref())
            };
            let target = std::env::var_os("CARGO_TARGET_DIR");
            return self.find_lite(ask, checkout, target, std::env::consts::OS, places);
        }
        if source != "desktop" {
            let why = format!("The editor cannot run {source} flows yet.");
            return Err(missing(why, None, None));
        }
        let picked = self.programs.lock().unwrap().get(source).cloned();
        let path = match &picked {
            Some(p) => p.clone(),
            None => checkout
                .map_err(|e| e.message)
                .and_then(|root| desktop_program(&root, std::env::var_os("CARGO_TARGET_DIR")))
                .map_err(|why| missing(why, Some(DESKTOP_ISSUE), None))?,
        };
        let version = self
            .version(Asks::Desktop, &path)
            .map_err(|why| missing(why, Some(DESKTOP_ISSUE), picked.as_deref()))?;
        Ok(Found {
            first: vec![],
            env: vec![],
            real: Some(Program {
                path: text(&path),
                from: if picked.is_some() {
                    Origin::Picked
                } else {
                    Origin::Checkout
                },
                version,
                uses: vec![],
            }),
            program: path,
            supports: desktop_supports(),
            line: desktop_line,
            limits: LIMITS,
            lite: None,
            lease: None,
        })
    }

    /// Lite's runner, with all it runs with; or all that is missing, at once. One the owner picked
    /// goes first, then the release the flows name, then a developer folder: a checkout. `ask` is
    /// how much is checked and asked of the release ([`Ask`]).
    fn find_lite(
        &self,
        ask: Ask,
        checkout: Result<PathBuf, HostError>,
        target_dir: Option<OsString>,
        os: &str,
        node_places: Vec<PathBuf>,
    ) -> Result<Found, Status> {
        if let Some(why) = lite::unavailable(os) {
            return Err(Status::Unavailable { why });
        }
        let picked = self.programs.lock().unwrap().get("lite").cloned();
        let releases = self.releases.lock().unwrap().clone();
        let release = |ask| {
            releases
                .as_ref()
                .map_or(Launch::NoneNamed, |r| r("lite", ask))
        };
        // What the flows name is only looked for when it is to be used.
        let launch = picked.is_none().then(|| release(ask));
        let named = match &launch {
            Some(launch) => !matches!(launch, Launch::NoneNamed),
            None => !matches!(release(Ask::Named), Launch::NoneNamed),
        };
        let instead = picked.as_ref().map(|_| match named {
            true => Origin::Release,
            false => Origin::Checkout,
        });
        let checkout = checkout.ok();
        // One the owner picked, else the release the flows name, else a developer folder.
        let from = match (&picked, named, &checkout) {
            (Some(_), _, _) => Origin::Picked,
            (None, false, Some(_)) => Origin::Checkout,
            (None, _, _) => Origin::Release,
        };
        let missing = |why: &str, details: Option<String>, needs, get| Status::Missing {
            why: why.into(),
            details,
            issue: None,
            picked: picked.as_deref().map(text),
            instead,
            from: Some(from),
            needs: Some(needs),
            get,
        };
        let (path, version, place, lease) = if from == Origin::Release {
            // Nothing to build or install: what getting it takes is said, and it can be tried
            // again.
            let says = |why: &str, details| Err(missing(why, details, vec![], None));
            let (program, lease) = match launch.unwrap_or(Launch::NoneNamed) {
                Launch::Kept { program, lease } => (program, lease),
                Launch::NoneNamed => {
                    return says(lite::NOT_AVAILABLE, Some(lite::NONE_NAMED.into()))
                }
                // Before the sign-in: no flows, so no version to run, and no checkout in its place.
                Launch::NoFlows => return says(lite::SIGN_IN_FOR_FLOWS, None),
                Launch::Unreadable { why, detail } => {
                    let said = match detail {
                        Some(detail) => format!("{why}: {detail}"),
                        None => why,
                    };
                    return says(lite::FLOWS_UNREADABLE, Some(lite::sentence(&said)));
                }
                Launch::NotKept => return says(lite::NOT_KEPT, None),
                Launch::Get(shown) => {
                    return Err(missing(lite::GET_ONCE, None, vec![], Some(Box::new(shown))))
                }
                Launch::Offline => return says(lite::INTERNET_ONCE, None),
                Launch::NotAvailable(why) => {
                    return says(lite::NOT_AVAILABLE, Some(lite::sentence(&why)))
                }
                Launch::Failed { why, detail } => {
                    let said = match detail {
                        Some(detail) => format!("{why}: {detail}"),
                        None => why,
                    };
                    return says(lite::COULD_NOT_GET, Some(lite::sentence(&said)));
                }
            };
            let kept = lite::released(&program);
            // A program is run only once every file of it is checked, and its version held while it
            // is: a status checks names and sizes alone, so one it has not asked yet is checked as
            // a start is.
            let asked = match self.known_version(Asks::Lite, &program) {
                Some(version) => Ok(version),
                None => {
                    let held = match (&lease, release(Ask::Start)) {
                        (Some(_), _) => None,
                        (None, Launch::Kept { program: p, lease }) if p == program => lease,
                        (None, _) => return says(lite::NOT_KEPT, None),
                    };
                    let asked = self.version(Asks::Lite, &program);
                    drop(held);
                    asked
                }
            };
            let version = match asked {
                Ok(version) => format!("{}, {version}", kept.short()),
                Err(why) => return says(lite::NOT_AVAILABLE, Some(why)),
            };
            // The Node that came with the editor, and no other: one of the computer's may be too
            // old, or none. A build for development has none, and uses the computer's.
            let node = match self.editor_node() {
                Some(Ok(node)) => node,
                Some(Err(need)) => {
                    return Err(missing(lite::NOT_AVAILABLE, None, vec![need], None))
                }
                None => lite::node(node_places, |dir| {
                    self.version(Asks::Node, &dir.join(lite::NODE_FILE))
                })
                .map_err(|need| {
                    missing("Lite's runner cannot start yet:", None, vec![need], None)
                })?,
            };
            let place = lite::Place {
                root: kept.root,
                worker: kept.worker,
                node,
                wrangler: kept.wrangler,
            };
            (program, version, place, lease)
        } else {
            let program = match (&picked, &checkout) {
                (None, Some(root)) => lite::program(root, target_dir),
                (picked, _) => Ok(picked.clone().unwrap_or_default()),
            };
            // The Worker beside the program it was built with, in its own checkout. A picked one
            // never takes the Worker of the checkout chosen for the flows: that may be of another
            // version of the runner.
            let root = match picked.as_deref() {
                Some(picked) => lite::checkout_of(picked),
                None => checkout.clone(),
            };
            let root = root.ok_or_else(|| {
                let what = "The program is in no tamma-brain checkout, which also has the Lite Worker it runs. Choose that checkout too.";
                Need::of(what.into())
            });
            let place = root.and_then(|root| Ok((lite::worker(&root)?, root)));
            let program = program.and_then(|p| match self.version(Asks::Lite, &p) {
                Ok(version) => Ok((p, version)),
                Err(why) => Err(Need::of(format!(
                    "{why} Update the tamma-brain checkout and build it again."
                ))),
            });
            // A developer folder runs with the computer's Node.
            let node = lite::node(node_places, |dir| {
                self.version(Asks::Node, &dir.join(lite::NODE_FILE))
            });
            match (program, place, node) {
                (Ok((path, version)), Ok((worker, root)), Ok(node)) => {
                    let place = lite::Place {
                        root,
                        worker,
                        node,
                        wrangler: false,
                    };
                    (path, version, place, None)
                }
                (p, w, n) => {
                    let needs = [p.err(), w.err(), n.err()];
                    let needs = needs.into_iter().flatten().collect();
                    return Err(missing(
                        "Lite's runner cannot start yet:",
                        None,
                        needs,
                        None,
                    ));
                }
            }
        };
        Ok(Found {
            first: vec![],
            env: vec![("PATH".into(), lite::path_with(&place.node))],
            real: Some(Program {
                path: text(&path),
                from,
                version,
                uses: place.uses(),
            }),
            program: path,
            supports: lite::supports(),
            line: lite::line,
            limits: lite::LITE_LIMITS,
            lite: Some(place),
            lease,
        })
    }

    /// The Node that came with the editor, checked, when it came with one.
    fn editor_node(&self) -> Option<Result<PathBuf, Need>> {
        let dir = self.node.lock().unwrap().clone()?;
        lite::editor_node(&dir, |node| self.version(Asks::Node, node))
    }

    /// Where the Node that came with the editor is: its folder in the editor's resources.
    pub fn node_at(&self, dir: PathBuf) {
        *self.node.lock().unwrap() = Some(dir);
    }

    /// Where the release the flows name is found from now on.
    pub fn releases_from(&self, releases: Releases) {
        *self.releases.lock().unwrap() = Some(releases);
    }

    fn keep(&self, pick: Pick) -> String {
        let id = format!("pick-{}", self.next.fetch_add(1, Ordering::Relaxed));
        let mut picks = self.picks.lock().unwrap();
        picks.push_back((id.clone(), pick));
        while picks.len() > PICKS {
            picks.pop_front();
        }
        id
    }

    fn picked(&self, id: Option<&str>, what: &str) -> Result<Pick, HostError> {
        let picks = self.picks.lock().unwrap();
        id.and_then(|id| picks.iter().find(|(k, _)| k == id))
            .map(|(_, p)| p.clone())
            .ok_or_else(|| HostError::new(ErrorKind::Invalid, format!("pick {what} first")))
    }

    /// Takes the place for a run, from one that was never started if need be: its page is gone, or
    /// has given it up.
    fn reserve(&self) -> Result<u32, HostError> {
        let mut active = self.active.lock().unwrap();
        if let Some((_, Place::Going { process, .. })) = &*active {
            if !process.is_over() {
                return Err(HostError::new(
                    ErrorKind::Busy,
                    "a run is still going: abort it first",
                ));
            }
        }
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        *active = Some((id, Place::Reserved));
        Ok(id)
    }

    /// Whether the run still has its place and was not started.
    fn is_reserved(&self, run: u32) -> Result<(), HostError> {
        match &*self.active.lock().unwrap() {
            Some((id, Place::Reserved)) if *id == run => Ok(()),
            _ => Err(stopped_before()),
        }
    }

    /// Starts the run in the place taken for it. The place is free again when it cannot.
    fn start(&self, run: u32, found: Found, request: Request) -> Result<(), HostError> {
        let started = self.start_reserved(run, found, request);
        if started.is_err() {
            let mut active = self.active.lock().unwrap();
            if matches!(&*active, Some((id, Place::Reserved)) if *id == run) {
                *active = None;
            }
        }
        started
    }

    fn start_reserved(&self, run: u32, found: Found, request: Request) -> Result<(), HostError> {
        self.swept();
        let mut files = Files::new().map_err(io)?;
        if let Some(marks) = &*self.marks.lock().unwrap() {
            if let Err(e) = files.note_in(&left_notes(marks)) {
                eprintln!("a run's folder could not be noted: {e}");
            }
        }
        let mut args = found.first;
        args.extend(self.arguments(&found.supports, found.lite.as_ref(), &request, &files)?);
        let mut env = found.env;
        let mut first = None;
        files.lease = found.lease;
        if let Some(place) = &found.lite {
            let temp = files.dir.join(lite::TEMP);
            make_private(&temp).map_err(io)?;
            env.extend(lite::run_env(&temp, cfg!(windows), |name| {
                std::env::var_os(name)
            }));
            files.temp = Some(temp);
            if let Some(marks) = &*self.marks.lock().unwrap() {
                let lock = marks.with_file_name("lite-runner.lock");
                let build = place.build(&found.program);
                let turn = lite::turn(&lock, &build, lite::PATIENCE)?;
                first = turn.noter().map(|noter| (noter, build));
                files.turn = Some(turn);
            }
        }
        let spec = Spec {
            program: found.program,
            args,
            dir: files.dir.clone(),
            env,
            input: None,
        };
        let name = spec.program.display().to_string();
        #[cfg(unix)]
        let marks = self.marks.lock().unwrap().clone();
        // Held from the last look to the start: who stops the run comes before, and it never
        // starts, or after, and finds the process.
        let mut active = self.active.lock().unwrap();
        if !matches!(&*active, Some((id, Place::Reserved)) if *id == run) {
            return Err(stopped_before());
        }
        let keep = |_pid: u32| {
            #[cfg(unix)]
            let mark = marks.and_then(|dir| leftover::mark(&dir, _pid, &files.dir));
            #[cfg(not(unix))]
            let mark = ();
            (files, mark)
        };
        let process = Process::start(spec, found.limits, keep)
            .map_err(|e| HostError::new(ErrorKind::Io, format!("could not start {name}: {e}")))?;
        let going = Place::Going {
            process: Arc::new(process),
            line: found.line,
            first,
        };
        *active = Some((run, going));
        Ok(())
    }

    /// The runner's arguments, with the files they name written.
    fn arguments(
        &self,
        supports: &Supports,
        lite: Option<&lite::Place>,
        request: &Request,
        files: &Files,
    ) -> Result<Vec<OsString>, HostError> {
        let invalid = |m: String| HostError::new(ErrorKind::Invalid, m);
        let Some(takes) = supports.modes.get(&request.mode) else {
            return Err(invalid("this runner does not have that kind of run".into()));
        };
        if request.against.is_some() && !takes.versions {
            return Err(invalid("this runner takes one version at a time".into()));
        }
        if request.stand_ins.is_some() && takes.stand_ins.is_none() {
            return Err(invalid(
                "this runner takes no stand-in results in that kind of run".into(),
            ));
        }
        let recording = || match self.picked(request.recording.as_deref(), "a recording")? {
            Pick::Recording(events) => Ok(events),
            Pick::Project(_) => Err(invalid("that is not a recording".into())),
        };
        if let Some(place) = lite {
            let recording = (request.mode == Mode::Replay).then(recording).transpose()?;
            return lite::arguments(place, request, recording, files);
        }
        let mut args: Vec<OsString> = vec!["flow".into(), request.mode.name().into()];
        let definition = files
            .write("definition.json", &request.definition)
            .map_err(io)?;
        args.extend(["--definition".into(), definition.into()]);
        match request.mode {
            Mode::DryRun if takes.project => {
                let Pick::Project(dir) = self.picked(request.project.as_deref(), "a project")?
                else {
                    return Err(invalid("that is not a project".into()));
                };
                if !dir.is_dir() {
                    return Err(invalid(format!("{} is not there any more", dir.display())));
                }
                args.extend(["--project".into(), dir.into()]);
            }
            Mode::DryRun => {}
            Mode::Sandbox => {
                let sandbox = files.dir.join("sandbox");
                make_private(&sandbox).map_err(io)?;
                args.extend(["--project".into(), sandbox.into()]);
            }
            Mode::Replay => {
                let events = files.write("recorded.jsonl", &recording()?).map_err(io)?;
                args.extend(["--events".into(), events.into()]);
            }
        }
        if let (Some(results), Some(takes)) = (&request.stand_ins, &takes.stand_ins) {
            let file = files.write("stand-ins.json", results).map_err(io)?;
            args.extend([takes.option.into(), file.into()]);
        }
        if let Some(n) = request.engine.filter(|_| supports.engine) {
            args.extend(["--engine".into(), n.to_string().into()]);
        }
        for stage in &request.breakpoints {
            args.push(format!("--break={}", sendable(stage)?).into());
        }
        if request.step {
            args.push("--step".into());
        }
        Ok(args)
    }

    fn active(&self, run: u32) -> Result<(Arc<Process>, OrderLine), HostError> {
        match &*self.active.lock().unwrap() {
            Some((id, Place::Going { process, line, .. })) if *id == run => {
                Ok((process.clone(), *line))
            }
            _ => Err(HostError::new(ErrorKind::Missing, "that run is over")),
        }
    }

    /// What came from the run, waiting a while for something.
    fn read(&self, run: u32, wait: Duration) -> Result<Vec<Output>, HostError> {
        let mut got = self.active(run)?.0.read(wait);
        let through = |o: &Output| matches!(o, Output::Line { text } if lite::started(text));
        if let Some((id, Place::Going { first, .. })) = &mut *self.active.lock().unwrap() {
            let at = got.iter().position(through);
            if let (true, Some(at)) = (*id == run && first.is_some(), at) {
                if let Some((noter, build)) = first.take() {
                    // Not noted, the next one is taken for the first again: it goes alone.
                    if let Err(e) = noter.note(&build) {
                        let text = format!(
                            "The editor could not note that this build of Lite's runner got through its first run, so the next run goes alone too: {e}"
                        );
                        got.insert(at + 1, Output::Note { text });
                    }
                }
            }
        }
        Ok(got)
    }

    /// Gives the runner an order; the line it got.
    fn order(&self, run: u32, order: Order) -> Result<String, HostError> {
        let (process, line) = self.active(run)?;
        let line = line(&order)?;
        match order {
            Order::Abort => process.abort(line.clone()),
            _ => process.order(line.clone()),
        }
        .map_err(io)?;
        Ok(line)
    }

    /// Stops the run, started or not, and waits for its end. One that is over, or was never there,
    /// is stopped.
    fn stop_run(&self, run: u32) -> Result<(), HostError> {
        let process = {
            let mut active = self.active.lock().unwrap();
            match &*active {
                Some((id, Place::Going { process, .. })) if *id == run => process.clone(),
                Some((id, Place::Reserved)) if *id == run => {
                    *active = None;
                    return Ok(());
                }
                _ => return Ok(()),
            }
        };
        if !process.stop() {
            return Err(HostError::new(
                ErrorKind::Busy,
                "the runner was told to stop and has not ended yet",
            ));
        }
        let mut active = self.active.lock().unwrap();
        if matches!(&*active, Some((id, _)) if *id == run) {
            *active = None;
        }
        Ok(())
    }

    /// Stops what is running, with all it started: the window closes or the app ends.
    pub fn stop(&self) {
        self.stop_tools();
        let run = self.active.lock().unwrap().as_ref().map(|(id, _)| *id);
        if let Some(run) = run {
            let _ = self.stop_run(run);
        }
    }
}

fn stopped_before() -> HostError {
    HostError::new(ErrorKind::Missing, "the run was stopped before it started")
}

/// A stage id that can be an argument and a word on the runner's stdin.
fn sendable(stage: &str) -> Result<&str, HostError> {
    let fits = !stage.is_empty()
        && stage.len() <= 256
        && !stage.starts_with('-')
        && !stage
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == ',');
    fits.then_some(stage).ok_or_else(|| {
        HostError::new(
            ErrorKind::Invalid,
            format!("a breakpoint cannot be set on {stage:?}"),
        )
    })
}

/// Runs what may take a while off the threads that answer the page.
async fn blocking<R: Runtime, T: Send + 'static>(
    app: AppHandle<R>,
    work: impl FnOnce(&Runner, &crate::Checkouts) -> Result<T, HostError> + Send + 'static,
) -> Result<T, HostError> {
    tauri::async_runtime::spawn_blocking(move || {
        work(&app.state::<Runner>(), &app.state::<crate::Checkouts>())
    })
    .await
    .map_err(io)?
}

#[tauri::command]
pub(crate) async fn runner_status<R: Runtime>(
    app: AppHandle<R>,
    source: String,
) -> Result<Status, HostError> {
    blocking(app, move |runner, checkouts| {
        Ok(
            match runner.find(&source, checkouts.product_checkout(&source), Ask::Status) {
                Ok(f) => Status::Ready {
                    simulated: f.real.is_none(),
                    tools: runner.tools_needed(&f).map(Box::new),
                    supports: f.supports,
                    program: f.real,
                },
                Err(status) => status,
            },
        )
    })
    .await
}

/// Asks for the program that runs a source's flows, and keeps it when it is one. The page gets to
/// know the path, and has no say in it. False when cancelled.
#[tauri::command]
pub(crate) async fn pick_runner<R: Runtime>(
    app: AppHandle<R>,
    source: String,
) -> Result<bool, HostError> {
    let (asks, name) = match source.as_str() {
        "desktop" => (Asks::Desktop, "tamma"),
        "lite" => (Asks::Lite, lite::PROGRAM),
        _ => {
            return Err(HostError::new(
                ErrorKind::Invalid,
                format!("the editor cannot run {source} flows yet"),
            ))
        }
    };
    let picked = app
        .dialog()
        .file()
        .set_title(format!("Choose the {name} program that runs the flows"))
        .blocking_pick_file();
    let Some(picked) = picked else {
        return Ok(false);
    };
    // The owner may well pick a link: what it leads to now is what is kept.
    let program = fs::canonicalize(picked.into_path().map_err(io)?).map_err(io)?;
    let dir = crate::config_dir(&app)?;
    blocking(app, move |runner, _| {
        runner
            .version(asks, &program)
            .map_err(|why| HostError::new(ErrorKind::NoRunner, why))?;
        crate::settings::set_runner(&dir, &source, Some(&text(&program))).map_err(io)?;
        runner.programs.lock().unwrap().insert(source, program);
        Ok(true)
    })
    .await
}

/// Goes back to the program of the checkout.
#[tauri::command]
pub(crate) fn forget_runner<R: Runtime>(
    app: AppHandle<R>,
    runner: State<Runner>,
    source: String,
) -> Result<(), HostError> {
    crate::settings::set_runner(&crate::config_dir(&app)?, &source, None).map_err(io)?;
    runner.programs.lock().unwrap().remove(&source);
    Ok(())
}

#[derive(Serialize)]
pub struct Picked {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<Arc<str>>,
}

/// The project of a dry run. The dialog blocks, so this runs off the main thread (async).
#[tauri::command]
pub(crate) async fn pick_project<R: Runtime>(
    app: AppHandle<R>,
    runner: State<'_, Runner>,
) -> Result<Option<Picked>, HostError> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Choose the project of the dry run")
        .blocking_pick_folder()
    else {
        return Ok(None);
    };
    let dir = picked.into_path().map_err(io)?;
    Ok(Some(Picked {
        path: text(&dir),
        id: Some(runner.keep(Pick::Project(dir))),
        text: None,
    }))
}

#[tauri::command]
pub(crate) async fn pick_recording<R: Runtime>(
    app: AppHandle<R>,
    runner: State<'_, Runner>,
) -> Result<Option<Picked>, HostError> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Choose a recorded run")
        .add_filter("Recorded run", &["jsonl", "ndjson", "json"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(io)?;
    let recorded = read_recording(&path)?;
    Ok(Some(Picked {
        id: Some(runner.keep(Pick::Recording(recorded.clone()))),
        path: text(&path),
        text: Some(recorded),
    }))
}

fn read_recording(path: &Path) -> Result<Arc<str>, HostError> {
    let size = fs::metadata(path).map_err(io)?.len();
    if size > RECORDING_LIMIT {
        return Err(HostError::new(
            ErrorKind::Invalid,
            format!(
                "{} is larger than {} MB",
                path.display(),
                RECORDING_LIMIT / (1024 * 1024)
            ),
        ));
    }
    Ok(fs::read_to_string(path).map_err(io)?.into())
}

/// Writes stand-in results where the owner chooses; the path, or none when cancelled.
#[tauri::command]
pub(crate) async fn save_stand_ins<R: Runtime>(
    app: AppHandle<R>,
    suggested_name: String,
    text: String,
) -> Result<Option<String>, HostError> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Save the stand-in results")
        .set_file_name(&suggested_name)
        .add_filter("Stand-in results", &["json"])
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(io)?;
    crate::flows::write_export(&path, &text).map_err(io)?;
    Ok(Some(crate::text(&path)))
}

/// A saved file of stand-in results.
#[tauri::command]
pub(crate) async fn open_stand_ins<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Option<Picked>, HostError> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Load stand-in results")
        .add_filter("Stand-in results", &["json"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(io)?;
    Ok(Some(Picked {
        id: None,
        text: Some(crate::flows::read_text(&path).map_err(io)?.into()),
        path: text(&path),
    }))
}

/// Takes the place for a run; its id. From here on `run_stop` ends whatever comes of it.
#[tauri::command]
pub(crate) fn run_reserve(runner: State<Runner>) -> Result<u32, HostError> {
    runner.reserve()
}

/// What a started run is, however the runner's status changes later.
#[derive(Debug, Serialize)]
pub struct Started {
    simulated: bool,
    supports: Supports,
}

#[tauri::command]
pub(crate) async fn run_start<R: Runtime>(
    app: AppHandle<R>,
    run: u32,
    request: Request,
) -> Result<Started, HostError> {
    blocking(app, move |runner, checkouts| {
        runner.is_reserved(run)?;
        let checkout = checkouts.product_checkout(&request.source);
        let found = runner
            .find(&request.source, checkout, Ask::Start)
            .map_err(|status| {
                let _ = runner.stop_run(run);
                status.refusal()
            })?;
        let started = Started {
            simulated: found.real.is_none(),
            supports: found.supports.clone(),
        };
        runner.start(run, found, request)?;
        Ok(started)
    })
    .await
}

/// What came from the run since the last call, waiting a while for something.
#[tauri::command]
pub(crate) async fn run_read<R: Runtime>(
    app: AppHandle<R>,
    run: u32,
) -> Result<Vec<Output>, HostError> {
    blocking(app, move |runner, _| {
        runner.read(run, Duration::from_secs(1))
    })
    .await
}

/// Gives an order; the line the runner got, once it has it.
#[tauri::command]
pub(crate) async fn run_order<R: Runtime>(
    app: AppHandle<R>,
    run: u32,
    order: Order,
) -> Result<String, HostError> {
    blocking(app, move |runner, _| runner.order(run, order)).await
}

/// Stops the run and all it started, also before it has started. Done once it has ended.
#[tauri::command]
pub(crate) async fn run_stop<R: Runtime>(app: AppHandle<R>, run: u32) -> Result<(), HostError> {
    blocking(app, move |runner, _| runner.stop_run(run)).await
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use serde_json::json;

    pub fn scratch(name: &str) -> PathBuf {
        let p =
            std::env::temp_dir().join(format!("flow-editor-runner-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    pub fn request(v: serde_json::Value) -> Request {
        let mut all = json!({ "source": "desktop", "definition": "{}" });
        for (k, x) in v.as_object().unwrap() {
            all[k] = x.clone();
        }
        serde_json::from_value(all).unwrap()
    }

    fn arguments(runner: &Runner, files: &Files, v: serde_json::Value) -> Result<String, String> {
        runner
            .arguments(&desktop_supports(), None, &request(v), files)
            .map(|a| {
                a.iter()
                    .map(|s| s.to_string_lossy().into_owned())
                    .collect::<Vec<_>>()
                    .join(" ")
                    .replace(&*files.dir.to_string_lossy(), "RUN")
                    .replace('\\', "/")
            })
            .map_err(|e| e.message)
    }

    const TAMMA: &str = if cfg!(windows) { "tamma.exe" } else { "tamma" };

    /// A program in the folder: this test program itself, which starts everywhere.
    fn put_program(dir: &Path) -> PathBuf {
        fs::create_dir_all(dir).unwrap();
        let file = dir.join(TAMMA);
        fs::copy(std::env::current_exe().unwrap(), &file).unwrap();
        file
    }

    fn missing(found: Result<Found, Status>) -> (String, Option<String>) {
        match found {
            Err(Status::Missing { why, picked, .. }) => (why, picked),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn the_checkouts_own_program_is_the_newest_one_built() {
        let dir = fs::canonicalize(scratch("built")).unwrap();
        assert!(desktop_program(&dir, None)
            .unwrap_err()
            .contains("cargo build"));
        let release = put_program(&dir.join("target").join("release"));
        assert_eq!(desktop_program(&dir, None).unwrap(), release);
        let later = SystemTime::now() + Duration::from_secs(60);
        let debug = put_program(&dir.join("target").join("debug"));
        let file = fs::File::options().write(true).open(&debug).unwrap();
        file.set_modified(later).unwrap();
        drop(file);
        assert_eq!(desktop_program(&dir, None).unwrap(), debug);

        // Where cargo was told to build, also below the checkout.
        let other = put_program(&dir.join("elsewhere").join("debug"));
        assert_eq!(
            desktop_program(&dir, Some("elsewhere".into())).unwrap(),
            other
        );
        let whole = dir.join("elsewhere").into_os_string();
        assert_eq!(desktop_program(&dir, Some(whole)).unwrap(), other);
        assert_eq!(desktop_program(&dir, Some("".into())).unwrap(), debug);
        assert!(desktop_program(&dir, Some("nowhere".into())).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_a_regular_file_that_can_be_run_is_a_program() {
        let dir = fs::canonicalize(scratch("odd")).unwrap();
        let debug = dir.join("target").join("debug");
        fs::create_dir_all(debug.join(TAMMA)).unwrap();
        let e = desktop_program(&dir, None).unwrap_err();
        assert!(e.contains("is not a program"), "{e}");
        fs::remove_dir(debug.join(TAMMA)).unwrap();
        #[cfg(unix)]
        {
            fs::write(debug.join(TAMMA), "#!/bin/sh\n").unwrap();
            let e = desktop_program(&dir, None).unwrap_err();
            assert!(e.contains("is not a program"), "{e}");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_program_is_reached_through_no_link() {
        use std::os::unix::fs::symlink;
        let dir = fs::canonicalize(scratch("links")).unwrap();
        let (checkout, outside) = (dir.join("checkout"), dir.join("outside"));
        let real = put_program(&outside.join("debug"));
        // The file, its folder, and the whole target folder.
        fs::create_dir_all(checkout.join("target/debug")).unwrap();
        symlink(&real, checkout.join("target/debug/tamma")).unwrap();
        assert!(desktop_program(&checkout, None).is_err());
        fs::remove_dir_all(checkout.join("target/debug")).unwrap();
        symlink(outside.join("debug"), checkout.join("target/debug")).unwrap();
        assert!(desktop_program(&checkout, None).is_err());
        fs::remove_dir_all(checkout.join("target")).unwrap();
        symlink(&outside, checkout.join("target")).unwrap();
        let e = desktop_program(&checkout, None).unwrap_err();
        assert!(e.contains("outside the checkout"), "{e}");
        let _ = fs::remove_dir_all(&dir);
    }

    /// A program that answers `flow --version` with the code, and counts how often it was asked.
    #[cfg(unix)]
    fn script(dir: &Path, code: i32) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        fs::create_dir_all(dir).unwrap();
        let file = dir.join("tamma");
        let text = format!(
            "#!/bin/sh\necho \"$@\" >> '{}'\necho tamma 1.2.3\nexit {code}\n",
            dir.join("asked").display()
        );
        fs::write(&file, text).unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        file
    }

    #[cfg(unix)]
    #[test]
    fn a_program_is_a_runner_when_it_says_its_flow_version() {
        let dir = fs::canonicalize(scratch("version")).unwrap();
        let runner = Runner::default();
        let old = script(&dir.join("old"), 2);
        let why = runner.version(Asks::Desktop, &old).unwrap_err();
        assert!(why.contains("cannot run flows yet"), "{why}");
        let new = script(&dir.join("new"), 0);
        for _ in 0..2 {
            assert_eq!(runner.version(Asks::Desktop, &new).unwrap(), "tamma 1.2.3");
        }
        let asked = fs::read_to_string(dir.join("new/asked")).unwrap();
        assert_eq!(asked, "flow --version\n", "it is asked once");

        // One the owner picked goes before the checkout's, and says so when it is gone.
        runner.adopt(&json!({ "runners": { "desktop": new, "lite": 7 } }));
        let found = runner
            .find("desktop", Ok(dir.clone()), Ask::Status)
            .unwrap();
        assert_eq!(found.program, new);
        assert_eq!(found.real.unwrap().from, Origin::Picked);
        fs::remove_file(&new).unwrap();
        let (_, picked) = missing(runner.find("desktop", Ok(dir.clone()), Ask::Status));
        assert_eq!(picked, Some(text(&new)));
        // Forgetting it goes back to the checkout's: Desktop's never comes with the editor.
        let gone = runner.find("desktop", Ok(dir.clone()), Ask::Status);
        assert!(
            matches!(
                gone,
                Err(Status::Missing {
                    instead: Some(Origin::Checkout),
                    ..
                })
            ),
            "{gone:?}"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_program_that_never_answers_is_not_waited_for() {
        let dir = scratch("silent");
        let file = script(&dir, 0);
        fs::write(&file, "#!/bin/sh\nsleep 60\n").unwrap();
        let asked = Instant::now();
        assert!(ask_version(&file, Duration::from_millis(300)).is_err());
        assert!(asked.elapsed() < Duration::from_secs(10));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(debug_assertions)]
    #[test]
    fn lites_runner_is_never_simulated_also_when_that_is_asked_for() {
        let asked = Some(std::ffi::OsStr::new("1"));
        assert!(simulates("desktop", asked));
        assert!(!simulates("desktop", None));
        assert!(!simulates("lite", asked));
    }

    #[test]
    fn a_source_without_a_runner_says_so() {
        for source in ["brain", "../x"] {
            let found = Runner::default().find(source, Ok("/".into()), Ask::Status);
            assert!(missing(found).0.contains("cannot run"), "{source}");
        }
    }

    /// Keeps the folder from being removed until the result is dropped, as a virus scanner or a
    /// process that has just ended may on Windows.
    fn hold(dir: &Path) -> impl Drop {
        struct Held(PathBuf, #[allow(dead_code)] Option<fs::File>);
        impl Drop for Held {
            fn drop(&mut self) {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(0o700));
                }
            }
        }
        let file = dir.join("held");
        fs::write(&file, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(dir, fs::Permissions::from_mode(0o500)).unwrap();
            Held(dir.into(), None)
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // Shared for reading only: it cannot be deleted while it is open.
            let open = fs::OpenOptions::new()
                .read(true)
                .share_mode(1)
                .open(&file)
                .unwrap();
            Held(dir.into(), Some(open))
        }
    }

    #[test]
    fn a_runs_folder_that_cannot_be_removed_yet_is_noted_and_removed_at_the_next_start() {
        let notes = scratch("left-notes");
        let mut files = Files::new().unwrap();
        files.note_in(&notes).unwrap();
        files.write("definition.json", "{}").unwrap();
        let dir = files.dir.clone();
        let held = hold(&dir);
        drop(files);
        assert!(dir.exists());
        assert_eq!(fs::read_dir(&notes).unwrap().count(), 1, "it is noted");
        // Still held: it stays noted.
        sweep_left(&notes);
        assert!(dir.exists());
        assert_eq!(fs::read_dir(&notes).unwrap().count(), 1);
        drop(held);
        sweep_left(&notes);
        assert!(!dir.exists());
        assert_eq!(fs::read_dir(&notes).unwrap().count(), 0);

        // An editor that crashed never drops its files: the note was there from the start.
        let mut files = Files::new().unwrap();
        files.note_in(&notes).unwrap();
        let dir = files.dir.clone();
        std::mem::forget(files);
        sweep_left(&notes);
        assert!(!dir.exists());
        assert_eq!(fs::read_dir(&notes).unwrap().count(), 0);

        // One that went as it should leaves no note.
        let mut files = Files::new().unwrap();
        files.note_in(&notes).unwrap();
        drop(files);
        assert_eq!(fs::read_dir(&notes).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&notes);
    }

    #[test]
    fn the_folder_of_another_editor_that_is_open_is_left_alone() {
        let notes = scratch("left-other");
        let mut other = if cfg!(windows) {
            std::process::Command::new("cmd")
                .args(["/c", "ping -n 30 127.0.0.1 >NUL"])
                .spawn()
                .unwrap()
        } else {
            std::process::Command::new("sleep")
                .arg("30")
                .spawn()
                .unwrap()
        };
        let mut files = Files::new().unwrap();
        files.note_in(&notes).unwrap();
        let dir = files.dir.clone();
        std::mem::forget(files);
        // As that editor noted it.
        let note = fs::read_dir(&notes)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let mut said: serde_json::Value =
            serde_json::from_slice(&fs::read(&note).unwrap()).unwrap();
        said["editor"] = other.id().into();
        fs::write(&note, said.to_string()).unwrap();
        sweep_left(&notes);
        assert!(dir.exists());
        other.kill().unwrap();
        other.wait().unwrap();
        sweep_left(&notes);
        assert!(!dir.exists());
        let _ = fs::remove_dir_all(&notes);
    }

    #[test]
    fn the_status_reads_as_the_page_has_it() {
        let program = Program {
            path: "/x/tamma".into(),
            from: Origin::Checkout,
            version: "tamma 1".into(),
            uses: vec![],
        };
        let orders = json!(["resume", "step", "pause", "abort", "breakpoints"]);
        let other = json!({
            "orders": orders, "project": false, "standIns": null, "versions": false, "script": false
        });
        assert_eq!(
            serde_json::to_value(Status::Ready {
                simulated: false,
                supports: desktop_supports(),
                program: Some(program),
                tools: None,
            })
            .unwrap(),
            json!({
                "state": "ready",
                "simulated": false,
                "program": { "path": "/x/tamma", "from": "checkout", "version": "tamma 1" },
                "supports": {
                    "modes": {
                        "dry-run": {
                            "orders": orders,
                            "project": true,
                            "standIns": {
                                "everyVisit": true, "eachVisit": false, "normalVisit": false,
                                "answers": false, "whole": true
                            },
                            "versions": false,
                            "script": false
                        },
                        "sandbox": other,
                        "replay": other
                    },
                    "engine": true,
                    "validate": false
                }
            })
        );
        // The editor's own runner, which a person cannot build: the page only offers to try again,
        // with why under Details.
        let missing = Status::Missing {
            why: "This version's runner isn't available.".into(),
            details: Some("Not available for this version on Windows.".into()),
            issue: None,
            picked: None,
            instead: None,
            from: Some(Origin::Release),
            needs: Some(vec![]),
            get: None,
        };
        assert_eq!(
            serde_json::to_value(missing).unwrap(),
            json!({
                "state": "missing",
                "why": "This version's runner isn't available.",
                "details": "Not available for this version on Windows.",
                "from": "release",
                "needs": []
            })
        );
        // One to download once: what the page shows, and asks for by.
        let get = Status::Missing {
            why: "This version's runner is downloaded once, then kept on this computer.".into(),
            details: None,
            issue: None,
            picked: None,
            instead: None,
            from: Some(Origin::Release),
            needs: Some(vec![]),
            get: Some(Box::new(crate::github::Shown {
                repository: "sample-org/lite".into(),
                commit: "0".repeat(40),
                asset: 8,
                size: 4_800_000,
            })),
        };
        let said = serde_json::to_value(get).unwrap();
        assert_eq!(
            said["get"],
            json!({
                "repository": "sample-org/lite",
                "commit": "0".repeat(40),
                "asset": 8,
                "size": 4_800_000
            })
        );
    }

    #[test]
    fn a_dry_run_needs_a_project_the_owner_picked() {
        let runner = Runner::default();
        let files = Files::new().unwrap();
        let dry = |project: &str| json!({ "mode": "dry-run", "project": project });
        assert!(arguments(&runner, &files, json!({ "mode": "dry-run" })).is_err());
        // A path is no pick.
        let project = scratch("project");
        assert!(arguments(&runner, &files, dry(&project.to_string_lossy())).is_err());
        let id = runner.keep(Pick::Project(project.clone()));
        let args = arguments(&runner, &files, dry(&id)).unwrap();
        assert_eq!(
            args,
            format!(
                "flow dry-run --definition RUN/definition.json --project {}",
                project.to_string_lossy().replace('\\', "/")
            )
        );
        let recording = runner.keep(Pick::Recording("".into()));
        assert!(arguments(&runner, &files, dry(&recording)).is_err());
        let _ = fs::remove_dir_all(&project);
        assert!(arguments(&runner, &files, dry(&id)).is_err());
    }

    #[test]
    fn a_sandbox_is_a_new_empty_folder_of_the_run() {
        let runner = Runner::default();
        let project = scratch("real");
        let id = runner.keep(Pick::Project(project.clone()));
        let files = Files::new().unwrap();
        let ask = json!({ "mode": "sandbox", "project": id, "sandbox": project });
        let args = arguments(&runner, &files, ask.clone()).unwrap();
        assert_eq!(
            args,
            "flow sandbox --definition RUN/definition.json --project RUN/sandbox"
        );
        let sandbox = files.dir.join("sandbox");
        assert_eq!(fs::read_dir(&sandbox).unwrap().count(), 0);
        // One that is already there is never used.
        assert!(arguments(&runner, &files, ask).is_err());
        drop(files);
        assert!(!sandbox.exists());
        let _ = fs::remove_dir_all(&project);
    }

    #[test]
    fn a_replay_gets_the_recording_as_it_was_picked() {
        let runner = Runner::default();
        let files = Files::new().unwrap();
        let id = runner.keep(Pick::Recording("{}\n".into()));
        let args = arguments(
            &runner,
            &files,
            json!({
                "mode": "replay", "recording": id, "engine": 2,
                "breakpoints": ["scan", "note"], "step": true
            }),
        )
        .unwrap();
        assert_eq!(
            args,
            "flow replay --definition RUN/definition.json --events RUN/recorded.jsonl --engine 2 --break=scan --break=note --step"
        );
        let kept = fs::read_to_string(files.dir.join("recorded.jsonl")).unwrap();
        assert_eq!(kept, "{}\n");
    }

    #[test]
    fn stand_in_results_go_only_to_a_run_that_takes_them() {
        let runner = Runner::default();
        let files = Files::new().unwrap();
        let project = scratch("stand-ins");
        let project_pick = runner.keep(Pick::Project(project.clone()));
        let results = "{\"scan\":{\"outcome\":\"failed\",\"output\":{}}}";
        let sandbox = json!({ "mode": "sandbox", "standIns": results });
        let refused = arguments(&runner, &files, sandbox).unwrap_err();
        assert!(refused.contains("stand-in"), "{refused}");
        let dry = json!({ "mode": "dry-run", "project": project_pick, "standIns": results });
        let args = arguments(&runner, &files, dry).unwrap();
        assert!(args.ends_with(" --results RUN/stand-ins.json"), "{args}");
        let kept = fs::read_to_string(files.dir.join("stand-ins.json")).unwrap();
        assert_eq!(kept, results);
        let _ = fs::remove_dir_all(&project);
    }

    #[test]
    fn a_second_version_is_not_dropped_in_silence() {
        let two = json!({ "mode": "sandbox", "against": "{}" });
        let files = Files::new().unwrap();
        let e = arguments(&Runner::default(), &files, two).unwrap_err();
        assert!(e.contains("one version"), "{e}");
    }

    #[test]
    fn only_known_orders_go_to_the_runner() {
        let order = |v| serde_json::from_value::<Order>(v);
        assert!(order(json!({ "type": "shell", "stages": [] })).is_err());
        let line = |v| desktop_line(&order(v).unwrap());
        for name in ["resume", "step", "pause", "abort"] {
            let want = format!("{{\"control\":\"{name}\"}}");
            assert_eq!(line(json!({ "type": name })).unwrap(), want);
        }
        let set = |stages: serde_json::Value| {
            let line = line(json!({ "type": "breakpoints", "stages": stages }));
            serde_json::from_str::<serde_json::Value>(&line.unwrap()).unwrap()
        };
        for stages in [json!(["a", "b"]), json!([])] {
            let want = json!({ "control": "breakpoints", "stageIds": stages });
            assert_eq!(set(stages), want);
        }
        for bad in ["a b", "a\nabort", "a,b", "", "--project=/"] {
            let v = json!({ "type": "breakpoints", "stages": [bad] });
            assert!(line(v).is_err(), "{bad:?}");
        }
    }

    fn nowhere() -> Found {
        Found {
            program: "/nowhere/tamma".into(),
            first: vec![],
            env: vec![],
            real: None,
            supports: desktop_supports(),
            line: desktop_line,
            limits: LIMITS,
            lite: None,
            lease: None,
        }
    }

    /// A run of this test program, which does `what`; its folder.
    fn going(runner: &Runner, what: &str) -> (u32, PathBuf) {
        let run = runner.reserve().unwrap();
        let files = Files::new().unwrap();
        let dir = files.dir.clone();
        let spec = process::tests::spec(what, &dir.join("beat"));
        let process = Arc::new(Process::start(spec, LIMITS, |_| files).unwrap());
        let line = desktop_line;
        let first = None;
        *runner.active.lock().unwrap() = Some((
            run,
            Place::Going {
                process,
                line,
                first,
            },
        ));
        (run, dir)
    }

    #[test]
    fn one_run_at_a_time_and_its_files_go_with_it() {
        let runner = Runner::default();
        let (run, dir) = going(&runner, "tree");
        assert_eq!(runner.reserve().unwrap_err().kind, ErrorKind::Busy);
        // Stopping another run does nothing to this one.
        runner.stop_run(run + 1).unwrap();
        assert!(dir.exists());
        assert!(runner.active(run).is_ok());
        runner.stop_run(run).unwrap();
        assert!(!dir.exists());
        assert!(runner.active(run).is_err());
        runner.stop_run(run).unwrap();

        // A start that fails leaves the place free.
        let run = runner.reserve().unwrap();
        let sandbox = || request(json!({ "mode": "sandbox" }));
        let e = runner.start(run, nowhere(), sandbox()).unwrap_err();
        assert!(e.message.contains("could not start"), "{e}");
        assert!(runner.active.lock().unwrap().is_none());
    }

    #[test]
    fn a_run_stopped_before_it_started_never_starts() {
        let runner = Runner::default();
        let sandbox = || request(json!({ "mode": "sandbox" }));
        let start = |run| runner.start(run, simulated_desktop(), sandbox());
        let stops: [fn(&Runner, u32); 3] = [
            |r, run| r.stop_run(run).unwrap(),
            // The page was loaded again.
            |r, _| r.stop(),
            // Another start took its place: nobody waits for this one any more.
            |r, _| assert!(r.reserve().is_ok()),
        ];
        for stop in stops {
            let run = runner.reserve().unwrap();
            stop(&runner, run);
            assert!(runner.is_reserved(run).is_err());
            let e = start(run).unwrap_err();
            assert!(e.message.contains("stopped before"), "{e}");
            assert!(runner.active(run).is_err());
        }
        // Nor does one nobody made a place for.
        assert!(start(999).is_err());
    }

    #[test]
    fn a_stop_that_comes_while_it_starts_stops_it() {
        let runner = Arc::new(Runner::default());
        for wait in [0, 1, 3, 10] {
            let run = runner.reserve().unwrap();
            let other = runner.clone();
            let starting = std::thread::spawn(move || {
                let sandbox = request(json!({ "mode": "sandbox" }));
                other.start(run, simulated_desktop(), sandbox)
            });
            std::thread::sleep(Duration::from_millis(wait));
            runner.stop_run(run).unwrap();
            let _ = starting.join().unwrap();
            assert!(runner.active(run).is_err(), "after {wait} ms");
            assert!(runner.active.lock().unwrap().is_none(), "after {wait} ms");
        }
    }

    #[test]
    fn an_order_is_given_once_the_runner_has_it() {
        let runner = Runner::default();
        let (run, _) = going(&runner, "echo");
        assert_eq!(
            runner.order(run, Order::Resume).unwrap(),
            "{\"control\":\"resume\"}"
        );
        let (run, _) = {
            runner.stop_run(run).unwrap();
            going(&runner, "say")
        };
        let (process, _) = runner.active(run).unwrap();
        let until = Instant::now() + Duration::from_secs(20);
        while !process.is_over() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(runner.order(run, Order::Resume).is_err());
    }

    /// The whole way with the simulated runner. Node is on every machine that builds the app.
    #[test]
    fn a_simulated_run_pauses_takes_orders_and_ends() {
        let runner = Runner::default();
        let sample = include_str!(
            "../../../../packages/source-desktop/fixtures/flows/sample.repos.list/1.0.0.json"
        );
        let mut ask = request(json!({ "mode": "sandbox", "breakpoints": ["note"] }));
        ask.definition = sample.into();
        let run = runner.reserve().unwrap();
        runner.start(run, simulated_desktop(), ask).unwrap();
        let (process, _) = runner.active(run).unwrap();
        let mut types = vec![];
        let mut paused = vec![];
        let until = std::time::Instant::now() + Duration::from_secs(60);
        loop {
            assert!(std::time::Instant::now() < until, "{types:?}");
            let got = process.read(Duration::from_millis(500));
            for o in &got {
                if let Output::Line { text } = o {
                    let e: serde_json::Value = serde_json::from_str(text).unwrap();
                    assert_eq!(e["simulated"], true);
                    types.push(e["type"].as_str().unwrap().to_owned());
                    if e["type"] == "stage.paused" {
                        paused.push(e["stageId"].as_str().unwrap().to_owned());
                        runner.order(run, Order::Resume).unwrap();
                    }
                }
            }
            if let Some(Output::Exit { code }) = got.last() {
                assert_eq!(*code, Some(0));
                break;
            }
        }
        assert_eq!(paused, ["note"]);
        assert_eq!(types.iter().filter(|t| *t == "stage.finished").count(), 3);
        assert_eq!(types.last().map(String::as_str), Some("run.finished"));
    }
}
