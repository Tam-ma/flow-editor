//! Running flows: each source's own runner, started by the host and followed by the page.
//!
//! The host decides what runs. The program is fixed for each source and found in its product
//! checkout, the arguments are made here, and there is no shell. The page gives a definition's
//! text and names a project or a recording the owner picked in a dialog, never a path. A sandbox
//! run gets a new, empty folder the host makes: the page cannot name one.

pub mod process;
mod tree;

use crate::flows::{ErrorKind, HostError};
use crate::{io, text};
use process::{Output, Process, Spec, LIMITS};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Runtime, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Mode {
    DryRun,
    Sandbox,
    Replay,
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
    modes: Vec<Mode>,
    orders: Vec<OrderName>,
    project: bool,
    engine: bool,
    #[serde(rename = "standIns")]
    stand_ins: Option<StandIns>,
    validate: bool,
}

/// How a runner takes results that stand in for its own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StandIns {
    modes: Vec<Mode>,
    every_visit: bool,
    normal_visit: bool,
    /// The option that names their file.
    #[serde(skip)]
    option: &'static str,
}

/// Whether a source's flows can be run here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Status {
    Ready {
        /// It only acts out a run.
        simulated: bool,
        supports: Supports,
    },
    /// The checkout has no runner (yet).
    Missing {
        why: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        issue: Option<String>,
    },
    /// There is one, and it does not run on this system.
    #[allow(dead_code)] // Lite's, on Windows: its runner is not built in yet.
    Unavailable { why: String },
}

/// A source's runner, found: the program, and the arguments that come before a run's own.
#[derive(Debug)]
struct Found {
    program: PathBuf,
    first: Vec<OsString>,
    simulated: bool,
    supports: Supports,
}

const DESKTOP_ISSUE: &str = "Tam-ma/tamma-desktop#963";
/// The document the pull request with Desktop's runner adds: a checkout without it has no runner.
const DESKTOP_RUNNER_DOC: &str = "docs/spec/flow-runner-events.md";

/// Desktop's runner, the `flow` command of the checkout's own `tamma`.
fn desktop(checkout: &Path) -> Result<Found, Status> {
    let missing = |why: String| Status::Missing {
        why,
        issue: Some(DESKTOP_ISSUE.into()),
    };
    if !checkout.join(DESKTOP_RUNNER_DOC).is_file() {
        return Err(missing(
            "This Desktop checkout has no flow runner yet. Flows can be edited and checked, but not run.".into(),
        ));
    }
    let program = ["release", "debug"]
        .map(|profile| {
            checkout
                .join("target")
                .join(profile)
                .join(format!("tamma{}", std::env::consts::EXE_SUFFIX))
        })
        .into_iter()
        .filter_map(|p| Some((fs::metadata(&p).ok()?.modified().ok()?, p)))
        .max()
        .map(|(_, p)| p);
    match program {
        Some(program) => Ok(Found {
            program,
            first: vec![],
            simulated: false,
            supports: desktop_supports(),
        }),
        None => Err(missing(
            "This Desktop checkout has a flow runner that is not built. Run `cargo build -p tamma-cli` in it, then look again.".into(),
        )),
    }
}

fn desktop_supports() -> Supports {
    use OrderName::*;
    Supports {
        modes: vec![Mode::DryRun, Mode::Sandbox, Mode::Replay],
        orders: vec![Resume, Step, Abort, Breakpoints],
        project: true,
        engine: true,
        stand_ins: None,
        validate: false,
    }
}

/// The simulated runner of `packages/runner`, in a development build whose environment asks for
/// it with `FLOW_EDITOR_SIMULATED_RUNNER=1`. A released app has no way to it.
#[cfg(debug_assertions)]
fn simulated(source: &str) -> Option<Found> {
    if source != "desktop" || std::env::var_os("FLOW_EDITOR_SIMULATED_RUNNER")? != "1" {
        return None;
    }
    Some(simulated_desktop())
}

#[cfg(debug_assertions)]
fn simulated_desktop() -> Found {
    let script = ["..", "..", "..", "packages", "runner", "bin"]
        .iter()
        .fold(PathBuf::from(env!("CARGO_MANIFEST_DIR")), |p, s| p.join(s))
        .join("simulated-runner.ts");
    let mut supports = desktop_supports();
    supports.orders.push(OrderName::Pause);
    supports.stand_ins = Some(StandIns {
        modes: vec![Mode::DryRun, Mode::Sandbox],
        every_visit: true,
        normal_visit: true,
        option: "--stubs",
    });
    Found {
        program: "node".into(),
        first: vec![script.into()],
        simulated: true,
        supports,
    }
}

#[cfg(not(debug_assertions))]
fn simulated(_source: &str) -> Option<Found> {
    None
}

/// The source's runner, or why there is none.
fn find(source: &str, checkout: Result<PathBuf, HostError>) -> Result<Found, Status> {
    if let Some(found) = simulated(source) {
        return Ok(found);
    }
    match source {
        "desktop" => match checkout {
            Ok(root) => desktop(&root),
            Err(e) => Err(Status::Missing {
                why: e.message,
                issue: None,
            }),
        },
        _ => Err(Status::Missing {
            why: format!("The editor cannot run {source} flows yet."),
            issue: None,
        }),
    }
}

/// What the page asks to run.
#[derive(Debug, Deserialize)]
pub struct Request {
    source: String,
    mode: Mode,
    definition: String,
    engine: Option<u32>,
    #[serde(default)]
    breakpoints: Vec<String>,
    #[serde(default)]
    step: bool,
    /// The pick that is the project of a dry run.
    project: Option<String>,
    /// The pick that is the recording to replay.
    recording: Option<String>,
    /// The results that stand in for steps' own, as the file this runner takes.
    #[serde(rename = "standIns")]
    stand_ins: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Order {
    Resume,
    Step,
    Pause,
    Abort,
    Breakpoints { stages: Vec<String> },
}

/// The files of one run, removed with it.
struct Files {
    dir: PathBuf,
}

impl Files {
    /// A new folder only this user can open. It fails when the folder exists.
    fn new() -> std::io::Result<Files> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let dir = std::env::temp_dir().join(format!(
            "tamma-flow-editor-run-{}-{now:x}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        make_private(&dir)?;
        Ok(Files { dir })
    }

    fn write(&self, name: &str, text: &str) -> std::io::Result<PathBuf> {
        let path = self.dir.join(name);
        fs::write(&path, text)?;
        Ok(path)
    }
}

fn make_private(dir: &Path) -> std::io::Result<()> {
    let mut b = fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
    b.create(dir)
}

impl Drop for Files {
    fn drop(&mut self) {
        // Windows may hold a file of a process that has just ended for a moment longer.
        for _ in 0..20 {
            if fs::remove_dir_all(&self.dir).is_ok() || !self.dir.exists() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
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

struct Active {
    id: u32,
    process: Arc<Process>,
    source: String,
}

/// The run going, if any, and what the owner picked for the next.
#[derive(Default)]
pub struct Runner {
    active: Mutex<Option<Active>>,
    picks: Mutex<VecDeque<(String, Pick)>>,
    next: AtomicU32,
}

impl Runner {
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

    fn start(&self, found: Found, request: Request) -> Result<u32, HostError> {
        let mut active = self.active.lock().unwrap();
        if active.as_ref().is_some_and(|a| !a.process.is_over()) {
            return Err(HostError::new(
                ErrorKind::Busy,
                "a run is still going: abort it first",
            ));
        }
        let files = Files::new().map_err(io)?;
        let mut args = found.first;
        args.extend(self.arguments(&found.supports, &request, &files)?);
        let spec = Spec {
            program: found.program,
            args,
            dir: files.dir.clone(),
            env: vec![],
        };
        let name = spec.program.display().to_string();
        let process = Process::start(spec, LIMITS, files)
            .map_err(|e| HostError::new(ErrorKind::Io, format!("could not start {name}: {e}")))?;
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        *active = Some(Active {
            id,
            process: Arc::new(process),
            source: request.source,
        });
        Ok(id)
    }

    /// The runner's arguments, with the files they name written.
    fn arguments(
        &self,
        supports: &Supports,
        request: &Request,
        files: &Files,
    ) -> Result<Vec<OsString>, HostError> {
        let invalid = |m: String| HostError::new(ErrorKind::Invalid, m);
        if !supports.modes.contains(&request.mode) {
            return Err(invalid("this runner does not have that kind of run".into()));
        }
        let mut args: Vec<OsString> = vec!["flow".into()];
        let definition = files
            .write("definition.json", &request.definition)
            .map_err(io)?;
        args.push(
            match request.mode {
                Mode::DryRun => "dry-run",
                Mode::Sandbox => "sandbox",
                Mode::Replay => "replay",
            }
            .into(),
        );
        args.extend(["--definition".into(), definition.into()]);
        match request.mode {
            Mode::DryRun if supports.project => {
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
                let Pick::Recording(events) =
                    self.picked(request.recording.as_deref(), "a recording")?
                else {
                    return Err(invalid("that is not a recording".into()));
                };
                let events = files.write("recorded.jsonl", &events).map_err(io)?;
                args.extend(["--events".into(), events.into()]);
            }
        }
        if let Some(results) = &request.stand_ins {
            let takes = supports.stand_ins.as_ref();
            let Some(takes) = takes.filter(|s| s.modes.contains(&request.mode)) else {
                return Err(invalid(
                    "this runner takes no stand-in results in that kind of run".into(),
                ));
            };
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

    fn active(&self, run: u32) -> Result<(Arc<Process>, String), HostError> {
        let active = self.active.lock().unwrap();
        match active.as_ref().filter(|a| a.id == run) {
            Some(a) => Ok((a.process.clone(), a.source.clone())),
            None => Err(HostError::new(ErrorKind::Missing, "that run is over")),
        }
    }

    fn order(&self, run: u32, order: Order) -> Result<(), HostError> {
        let (process, source) = self.active(run)?;
        if let Order::Abort = order {
            process.abort();
            return Ok(());
        }
        process.order(order_line(&source, &order)?).map_err(io)
    }

    /// Stops what is running, with all it started: the window closes or the app ends.
    pub fn stop(&self) {
        if let Some(a) = self.active.lock().unwrap().take() {
            a.process.stop();
        }
    }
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

/// The only lines that go to a runner's stdin.
fn order_line(source: &str, order: &Order) -> Result<String, HostError> {
    Ok(match order {
        Order::Resume => "resume".into(),
        Order::Step => "step".into(),
        Order::Pause => "pause".into(),
        Order::Abort => "abort".into(),
        Order::Breakpoints { stages } => {
            let stages: Vec<&str> = stages
                .iter()
                .map(|s| sendable(s))
                .collect::<Result<_, _>>()?;
            let between = if source == "lite" { "," } else { " " };
            format!("breakpoints {}", stages.join(between))
                .trim_end()
                .into()
        }
    })
}

#[tauri::command]
pub(crate) fn runner_status(checkouts: State<crate::Checkouts>, source: String) -> Status {
    match find(&source, checkouts.product_checkout(&source)) {
        Ok(f) => Status::Ready {
            simulated: f.simulated,
            supports: f.supports,
        },
        Err(status) => status,
    }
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

/// Starts a run; its id.
#[tauri::command]
pub(crate) async fn run_start(
    checkouts: State<'_, crate::Checkouts>,
    runner: State<'_, Runner>,
    request: Request,
) -> Result<u32, HostError> {
    let found =
        find(&request.source, checkouts.product_checkout(&request.source)).map_err(|status| {
            let why = match status {
                Status::Missing { why, .. } | Status::Unavailable { why } => why,
                Status::Ready { .. } => String::new(),
            };
            HostError::new(ErrorKind::NoRunner, why)
        })?;
    runner.start(found, request)
}

/// What came from the run since the last call, waiting a while for something.
#[tauri::command]
pub(crate) async fn run_read(
    runner: State<'_, Runner>,
    run: u32,
) -> Result<Vec<Output>, HostError> {
    let (process, _) = runner.active(run)?;
    tauri::async_runtime::spawn_blocking(move || process.read(Duration::from_secs(1)))
        .await
        .map_err(io)
}

#[tauri::command]
pub(crate) fn run_order(runner: State<Runner>, run: u32, order: Order) -> Result<(), HostError> {
    runner.order(run, order)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn scratch(name: &str) -> PathBuf {
        let p =
            std::env::temp_dir().join(format!("flow-editor-runner-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    fn request(v: serde_json::Value) -> Request {
        let mut all = json!({ "source": "desktop", "definition": "{}" });
        for (k, x) in v.as_object().unwrap() {
            all[k] = x.clone();
        }
        serde_json::from_value(all).unwrap()
    }

    fn arguments(runner: &Runner, files: &Files, v: serde_json::Value) -> Result<String, String> {
        runner
            .arguments(&desktop_supports(), &request(v), files)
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

    #[test]
    fn a_checkout_without_the_runner_says_so_and_names_the_issue() {
        let dir = scratch("none");
        let Err(Status::Missing { why, issue }) = desktop(&dir) else {
            panic!("there is no runner");
        };
        assert!(why.contains("no flow runner yet"), "{why}");
        assert_eq!(issue.as_deref(), Some("Tam-ma/tamma-desktop#963"));
        // The checkout's `tamma` is there without its `flow` command: it is not taken for one.
        let tamma = dir
            .join("target/debug")
            .join(format!("tamma{}", std::env::consts::EXE_SUFFIX));
        fs::create_dir_all(tamma.parent().unwrap()).unwrap();
        fs::write(&tamma, "").unwrap();
        assert!(desktop(&dir).is_err());

        fs::create_dir_all(dir.join("docs/spec")).unwrap();
        fs::write(dir.join(DESKTOP_RUNNER_DOC), "").unwrap();
        assert_eq!(desktop(&dir).unwrap().program, tamma);
        fs::remove_file(&tamma).unwrap();
        let Err(Status::Missing { why, .. }) = desktop(&dir) else {
            panic!("it is not built");
        };
        assert!(why.contains("cargo build -p tamma-cli"), "{why}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_source_without_a_runner_says_so() {
        for source in ["lite", "brain", "../x"] {
            let found = find(source, Ok("/".into()));
            assert!(matches!(found, Err(Status::Missing { .. })), "{source}");
        }
    }

    #[test]
    fn the_status_reads_as_the_page_has_it() {
        assert_eq!(
            serde_json::to_value(Status::Ready {
                simulated: true,
                supports: desktop_supports()
            })
            .unwrap(),
            json!({
                "state": "ready",
                "simulated": true,
                "supports": {
                    "modes": ["dry-run", "sandbox", "replay"],
                    "orders": ["resume", "step", "abort", "breakpoints"],
                    "project": true, "engine": true, "standIns": null, "validate": false
                }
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
    fn stand_in_results_go_only_to_a_runner_that_takes_them() {
        let runner = Runner::default();
        let files = Files::new().unwrap();
        let ask = |mode: &str, recording: &str| {
            request(json!({ "mode": mode, "recording": recording, "standIns": "{\"steps\":{}}" }))
        };
        let supports = simulated_desktop().supports;
        let sandbox = ask("sandbox", "");
        let refused = runner.arguments(&desktop_supports(), &sandbox, &files);
        assert!(refused.unwrap_err().message.contains("stand-in"));
        let recording = runner.keep(Pick::Recording("".into()));
        assert!(runner
            .arguments(&supports, &ask("replay", &recording), &files)
            .is_err());
        let files = Files::new().unwrap();
        let args = runner.arguments(&supports, &sandbox, &files).unwrap();
        let file = files.dir.join("stand-ins.json");
        let at = args.iter().position(|a| a == "--stubs").unwrap();
        assert_eq!(args[at + 1], file.as_os_str());
        assert_eq!(fs::read_to_string(&file).unwrap(), "{\"steps\":{}}");
        assert_eq!(
            serde_json::to_value(&supports).unwrap()["standIns"],
            json!({ "modes": ["dry-run", "sandbox"], "everyVisit": true, "normalVisit": true })
        );
    }

    #[test]
    fn only_known_orders_go_to_the_runner() {
        let order = |v| serde_json::from_value::<Order>(v);
        assert!(order(json!({ "type": "shell", "stages": [] })).is_err());
        let line = |source: &str, v| order_line(source, &order(v).unwrap());
        assert_eq!(
            line("desktop", json!({ "type": "resume" })).unwrap(),
            "resume"
        );
        let two = json!({ "type": "breakpoints", "stages": ["a", "b"] });
        assert_eq!(line("desktop", two.clone()).unwrap(), "breakpoints a b");
        assert_eq!(line("lite", two).unwrap(), "breakpoints a,b");
        let none = json!({ "type": "breakpoints", "stages": [] });
        assert_eq!(line("desktop", none).unwrap(), "breakpoints");
        for bad in ["a b", "a\nabort", "a,b", "", "--project=/"] {
            let v = json!({ "type": "breakpoints", "stages": [bad] });
            assert!(line("desktop", v).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn one_run_at_a_time_and_its_files_go_with_it() {
        let runner = Runner::default();
        let start = |what: &str| {
            let files = Files::new().unwrap();
            let dir = files.dir.clone();
            let file = dir.join("beat");
            let p = Process::start(process::tests::spec(what, &file), LIMITS, files).unwrap();
            *runner.active.lock().unwrap() = Some(Active {
                id: 1,
                process: Arc::new(p),
                source: "desktop".into(),
            });
            dir
        };
        let found = || Found {
            program: "/nowhere/tamma".into(),
            first: vec![],
            simulated: false,
            supports: desktop_supports(),
        };
        let sandbox = || request(json!({ "mode": "sandbox" }));
        let dir = start("tree");
        assert_eq!(
            runner.start(found(), sandbox()).unwrap_err().kind,
            ErrorKind::Busy
        );
        assert!(dir.exists());
        runner.stop();
        assert!(!dir.exists());
        assert!(runner.active(1).is_err());
        let e = runner.start(found(), sandbox()).unwrap_err();
        assert!(e.message.contains("could not start"), "{e}");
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
        let run = runner.start(simulated_desktop(), ask).unwrap();
        let (process, _) = runner.active(run).unwrap();
        let mut types = vec![];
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
                        assert_eq!(e["stage"], "note");
                        runner.order(run, Order::Resume).unwrap();
                    }
                }
            }
            if let Some(Output::Exit { code }) = got.last() {
                assert_eq!(*code, Some(0));
                break;
            }
        }
        assert_eq!(types.iter().filter(|t| *t == "stage.finished").count(), 3);
        assert_eq!(types.last().map(String::as_str), Some("run.finished"));
    }
}
