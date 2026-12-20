//! Lite's runner, `tamma-brain-flows run` of a `tamma-brain` checkout: the real Lite Worker on a
//! gateway of its own, on this computer only.
//!
//! The program is not enough: it needs the built Worker, and Node for `npx wrangler`, which runs
//! it. An app opened from the Finder has none of the shell's PATH, so Node is looked for here, and
//! what is missing is said with the commands that build it. Nothing is built for the owner.

use super::process::{Limits, LIMITS};
use super::{
    ask, built, folder_inside, io, is_program, no_link, sendable, text, Asked, Files, Mode,
    ModeSupports, Need, Order, OrderName, Request, StandIns, Supports, Used,
};
use crate::flows::{ErrorKind, HostError};
use std::collections::BTreeSet;
use std::ffi::{OsStr, OsString};
use std::fs::{self, File, TryLockError};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

pub const PROGRAM: &str = "tamma-brain-flows";
const BUILD_PROGRAM: &str = "cargo build -p tamma-brain-flows";

const WORKER: &str = "crates/tamma-brain-lite-worker/build";
const BUILD_WORKER: [&str; 3] = [
    "cargo install worker-build --version 0.9.0 --locked",
    "rustup target add wasm32-unknown-unknown",
    "(cd crates/tamma-brain-lite-worker && worker-build --release)",
];

/// What this editor reads, and what it gives the program.
const SCHEMA: &str = "tamma.flow-runner.v1";
const OPTIONS: [&str; 10] = [
    "--definition",
    "--workflow",
    "--receipts",
    "--events",
    "--engine",
    "--break",
    "--step",
    "--control",
    "--worker",
    "--root",
];

/// The oldest Node that the runner's wrangler starts on.
const NODE: (u32, u32) = (22, 12);

/// An abort is taken at the next stage, so one that comes while the gateway starts waits for it.
/// The runner's own cleaning up is its last act, and takes a few seconds at most.
pub const LITE_LIMITS: Limits = Limits {
    grace: Duration::from_secs(10),
    end: Duration::from_secs(12),
    ..LIMITS
};

/// The systems Lite's runner works on. This alone decides it: the window is only told why not.
const SYSTEMS: [&str; 2] = ["macos", "linux"];

/// Why Lite's flows cannot be run on this system at all.
pub fn unavailable(os: &str) -> Option<String> {
    (!SYSTEMS.contains(&os)).then(|| {
        "Lite's runner works on macOS and Linux only. Everything else works here: editing, \
         checking and saving Lite's flows."
            .into()
    })
}

pub fn supports() -> Supports {
    use OrderName::*;
    let each = |mode| {
        let takes = ModeSupports {
            orders: vec![Resume, Step, Pause, Abort, Breakpoints],
            project: false,
            stand_ins: (mode == Mode::Sandbox).then_some(StandIns {
                every_visit: false,
                each_visit: true,
                normal_visit: false,
                answers: true,
                whole: false,
                option: "--receipts",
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

/// Its orders are plain words.
pub fn line(order: &Order) -> Result<String, HostError> {
    Ok(match order {
        Order::Resume => "resume".into(),
        Order::Step => "step".into(),
        Order::Pause => "pause".into(),
        Order::Abort => "abort".into(),
        Order::Breakpoints { stages } => {
            for s in stages {
                sendable(s)?;
            }
            format!("breakpoints {}", stages.join(",")).trim().into()
        }
    })
}

/// What a run of Lite's needs besides its program.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    /// The `tamma-brain` checkout, when the Worker is in one.
    pub root: PathBuf,
    pub worker: PathBuf,
    /// The folder with `node` and `npx`.
    pub node: PathBuf,
}

impl Place {
    pub fn uses(&self) -> Vec<Used> {
        [("Worker", &self.worker), ("Node", &self.node)]
            .map(|(name, path)| Used {
                name,
                path: text(path),
            })
            .into()
    }

    /// What it was built from, as far as it matters for its first run.
    pub fn build(&self, program: &Path) -> String {
        let when = |p: &Path| {
            let at = fs::metadata(p).and_then(|m| m.modified()).ok();
            let at = at.and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok());
            format!("{} {}", p.display(), at.map_or(0, |d| d.as_nanos()))
        };
        let parts = [program, &self.worker.join("index.js"), &self.node];
        parts.map(when).join("\n")
    }
}

/// The program built in the checkout.
pub fn program(checkout: &Path, target_dir: Option<OsString>) -> Result<PathBuf, Need> {
    built(checkout, target_dir, PROGRAM).map_err(|why| match why {
        Some(what) => Need::of(what),
        None => Need {
            what: format!("The runner, {PROGRAM}, is not built."),
            dir: Some(text(checkout)),
            commands: vec![BUILD_PROGRAM.into()],
        },
    })
}

/// The checkout a program was built in, when it is in one.
pub fn checkout_of(program: &Path) -> Option<PathBuf> {
    let in_one = |dir: &&Path| dir.join("crates/tamma-brain-lite-worker").is_dir();
    program.ancestors().skip(1).find(in_one).map(Into::into)
}

/// The Worker built in the checkout, reached through no link. Whether it is of the runner's version
/// and no older than its source is for the runner to say.
pub fn worker(root: &Path) -> Result<PathBuf, Need> {
    let find = || {
        let dir = folder_inside(root, Path::new(WORKER), false)?;
        for name in ["index.js", "package.json"] {
            let file = dir.join(name);
            fs::symlink_metadata(&file).map_err(|e| crate::flows::io_error(e, &file))?;
            no_link(root, &file)?;
        }
        Ok(dir)
    };
    find().map_err(|e: HostError| match e.kind {
        ErrorKind::Missing => Need {
            what: format!("The Lite Worker is not built: {WORKER} is missing."),
            dir: Some(text(root)),
            commands: BUILD_WORKER.map(Into::into).into(),
        },
        _ => Need::of(e.message),
    })
}

/// The version of a Lite runner, or why the program is none that this editor can use.
pub fn ask_version(program: &Path, at_most: Duration) -> Result<String, String> {
    let name = program.display();
    let Asked { out, err, .. } = ask(program, &["run"], vec![], at_most)?;
    let said = out
        .iter()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .find(|v| v["schema"].is_string())
        .ok_or_else(|| {
            format!("{name} cannot run flows: it is none of Lite's, or is from before Lite had a runner. Update the tamma-brain checkout and build it again.")
        })?;
    let schema = said["schema"].as_str().unwrap_or_default();
    if schema != SCHEMA {
        return Err(format!(
            "{name} writes {schema}, and this editor reads {SCHEMA}: one of the two is too old."
        ));
    }
    let usage = err.join("\n");
    let lacks: Vec<_> = OPTIONS.into_iter().filter(|o| !usage.contains(o)).collect();
    if !lacks.is_empty() {
        return Err(format!(
            "{name} has no {}, which this editor gives it: one of the two is too old.",
            lacks.join(", ")
        ));
    }
    Ok(format!("engine {}", said["engine"]))
}

/// Where Node may be: the folders of the PATH, then where its installers and version managers put
/// it, each manager's newest first. Their own stand-ins for `node` need a home folder, which the
/// runner does not give: what they stand for is used.
pub fn node_places(path: Option<&OsStr>, home: Option<&Path>) -> Vec<PathBuf> {
    let on_path = path.map(std::env::split_paths).into_iter().flatten();
    let mut all: Vec<PathBuf> = on_path.filter(|p| p.is_absolute()).collect();
    all.extend(["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"].map(Into::into));
    let managed = [
        (".nvm/versions/node", "bin"),
        (".volta/tools/image/node", "bin"),
        (".asdf/installs/nodejs", "bin"),
        (".local/share/mise/installs/node", "bin"),
        (".local/share/fnm/node-versions", "installation/bin"),
        (
            "Library/Application Support/fnm/node-versions",
            "installation/bin",
        ),
    ];
    for (dir, bin) in managed {
        let Some(home) = home else { continue };
        let mut versions: Vec<_> = fs::read_dir(home.join(dir))
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| Some((version(e.file_name().to_str()?)?, e.path().join(bin))))
            .collect();
        versions.sort();
        all.extend(versions.into_iter().rev().map(|(_, p)| p));
    }
    all.push("/usr/bin".into());
    let mut seen = BTreeSet::new();
    all.retain(|p| seen.insert(p.clone()));
    all
}

/// `v22.12.0`, or without the `v`.
fn version(s: &str) -> Option<(u32, u32, u32)> {
    let mut parts = s.trim().trim_start_matches('v').split('.');
    let mut next = || parts.next()?.parse().ok();
    Some((next()?, next()?, next()?))
}

/// The PATH of a run: Node's folder first, then the system's own. The shell the runner starts
/// takes everything else from those two.
pub fn path_with(node: &Path) -> OsString {
    let all = [node, Path::new("/usr/bin"), Path::new("/bin")];
    std::env::join_paths(all).unwrap_or_default()
}

/// When the `npx` beside a Node was last changed; or that there is none.
pub fn npx(dir: &Path) -> Result<SystemTime, String> {
    is_program(&dir.join("npx")).map_err(|_| format!("{} has no npx", dir.display()))
}

/// Whether Node in this folder can run wrangler, tried the way the runner starts it: with its PATH,
/// and with no home folder.
pub fn ask_node(dir: &Path, at_most: Duration) -> Result<String, String> {
    let env = || {
        vec![
            ("PATH".into(), path_with(dir)),
            ("HOME".into(), "/nonexistent".into()),
        ]
    };
    let says = |name: &str| {
        let file = dir.join(name);
        is_program(&file).map_err(|_| format!("{} has no {name}", dir.display()))?;
        let Asked { out, code, .. } = ask(&file, &["--version"], env(), at_most)?;
        let first = out.into_iter().next().unwrap_or_default();
        if code != Some(0) || version(&first).is_none() {
            return Err(format!("{} does not start", file.display()));
        }
        Ok(first)
    };
    let node = says("node")?;
    if version(&node).is_some_and(|(major, minor, _)| (major, minor) < NODE) {
        return Err(format!("{} has Node {node}", dir.display()));
    }
    says("npx")?;
    Ok(node)
}

/// The first place with a Node that will do.
pub fn node(
    places: Vec<PathBuf>,
    mut ask: impl FnMut(&Path) -> Result<String, String>,
) -> Result<PathBuf, Need> {
    let mut not = vec![];
    for dir in places {
        if !dir.join("node").exists() {
            continue;
        }
        match ask(&dir) {
            Ok(_) => return Ok(dir),
            Err(why) => not.push(why),
        }
    }
    let mut what = format!(
        "Node {}.{} or newer, with npx, was not found. The runner starts its gateway with it.",
        NODE.0, NODE.1
    );
    if !not.is_empty() {
        what = format!("{what} What is here will not do: {}.", not.join("; "));
    }
    Err(Need {
        commands: if cfg!(target_os = "macos") {
            vec!["brew install node".into()]
        } else {
            vec![]
        },
        ..Need::of(what)
    })
}

const NO_RECEIPTS: &str = r#"{"schema":"tamma.flow-receipts.v1","stages":{},"waits":{}}"#;

/// The runner's arguments, with the files they name written. The definition is always a file: how
/// a `pack@version` is looked up is not the same in every version of the runner.
pub fn arguments(
    place: &Place,
    request: &Request,
    recording: Option<Arc<str>>,
    files: &Files,
) -> Result<Vec<OsString>, HostError> {
    let invalid = |m: &str| HostError::new(ErrorKind::Invalid, m);
    let workflow = request.workflow.as_deref().filter(|w| !w.is_empty());
    let workflow = workflow.ok_or_else(|| invalid("say which playbook of the pack to run"))?;
    let mut args: Vec<OsString> = vec!["run".into(), request.mode.name().into()];
    let mut with = |name: &str, value: &OsStr| args.extend([name.into(), value.to_owned()]);
    let write = |name: &str, text: &str| files.write(name, text).map_err(io);
    let definition = write("definition.json", &request.definition)?;
    with("--definition", definition.as_os_str());
    with("--workflow", workflow.as_ref());
    with("--worker", place.worker.as_os_str());
    with("--root", place.root.as_os_str());
    if request.mode == Mode::Sandbox {
        // It asks for the file, also when there is nothing to say in it.
        let text = request.stand_ins.as_deref().unwrap_or(NO_RECEIPTS);
        with("--receipts", write("stand-ins.json", text)?.as_os_str());
    }
    if let Some(recording) = recording {
        with("--events", write("recorded.jsonl", &recording)?.as_os_str());
    }
    if let Some(n) = request.engine {
        with("--engine", n.to_string().as_ref());
    }
    for stage in &request.breakpoints {
        with("--break", sendable(stage)?.as_ref());
    }
    if request.step {
        args.push("--step".into());
    }
    // Without it, a run with no breakpoint reads no orders at all.
    args.push("--control".into());
    Ok(args)
}

/// What the runner makes its own folder in. It is in there until its gateway has stopped, also when
/// the runner itself was killed.
pub const TEMP: &str = "tmp";

/// Waits until no gateway of the runner is left, and not for ever. What clears it away kills what
/// does not stop within 5 s.
pub fn settle(temp: &Path) {
    for _ in 0..140 {
        let left = fs::read_dir(temp).into_iter().flatten().flatten();
        let ours = |e: fs::DirEntry| {
            let name = e.file_name();
            name.to_string_lossy().starts_with("tamma-flow-runner-")
        };
        if !left.into_iter().any(ours) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// A run's turn among those of every editor open. The first run after a build has to be alone: npx
/// may still have to install wrangler for it, and another run would start what is half written.
/// Later ones can go side by side.
#[derive(Debug)]
pub struct Turn {
    _held: File,
}

/// How long a turn is waited for: another run may just be ending.
pub const PATIENCE: Duration = Duration::from_secs(2);

pub fn turn(lock: &Path, build: &str, patience: Duration) -> Result<Turn, HostError> {
    if let Some(dir) = lock.parent() {
        fs::create_dir_all(dir).map_err(io)?;
    }
    let until = Instant::now() + patience;
    loop {
        match try_turn(lock, build) {
            Err(e) if e.kind == ErrorKind::Busy && Instant::now() < until => {
                std::thread::sleep(Duration::from_millis(50));
            }
            turn => return turn,
        }
    }
}

fn try_turn(lock: &Path, build: &str) -> Result<Turn, HostError> {
    let open = || {
        let mut options = File::options();
        options.read(true).write(true).create(true).truncate(false);
        options.open(lock).map_err(io)
    };
    let got = |locked: Result<(), TryLockError>, what: &str| match locked {
        Ok(()) => Ok(()),
        Err(TryLockError::Error(e)) => Err(io(e)),
        Err(TryLockError::WouldBlock) => Err(HostError::new(
            ErrorKind::Busy,
            format!("another editor is running a Lite flow, and {what}: try again when it is over"),
        )),
    };
    let held = open()?;
    got(held.try_lock_shared(), "it is the first since a build")?;
    if fs::read_to_string(lock).map_err(io)? == build {
        return Ok(Turn { _held: held });
    }
    drop(held);
    let held = open()?;
    got(
        held.try_lock(),
        "the first run since a build has to be alone",
    )?;
    Ok(Turn { _held: held })
}

/// Whether the line says that the gateway started: the first run after a build got through.
pub fn started(line: &str) -> bool {
    line.contains("\"type\":\"run.started\"")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runner::tests::{request, scratch};
    use serde_json::json;

    #[cfg(unix)]
    fn put_script(file: &Path, text: &str) {
        use std::os::unix::fs::PermissionsExt;
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, format!("#!/bin/sh\n{text}\n")).unwrap();
        fs::set_permissions(file, fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[cfg(unix)]
    const SOON: Duration = Duration::from_secs(15);

    #[test]
    fn windows_has_no_lite_runner_and_can_still_edit() {
        for os in ["macos", "linux"] {
            assert_eq!(unavailable(os), None);
        }
        let why = unavailable("windows").unwrap();
        assert!(why.contains("macOS and Linux only"), "{why}");
        assert!(why.contains("editing"), "{why}");
    }

    #[test]
    fn its_orders_are_words() {
        let line = |v| line(&serde_json::from_value(v).unwrap());
        for name in ["resume", "step", "pause", "abort"] {
            assert_eq!(line(json!({ "type": name })).unwrap(), name);
        }
        let set = |stages| line(json!({ "type": "breakpoints", "stages": stages }));
        assert_eq!(set(json!(["a", "b"])).unwrap(), "breakpoints a,b");
        assert_eq!(set(json!([])).unwrap(), "breakpoints");
        for bad in ["a b", "a\nabort", "a,b", "", "--step"] {
            assert!(set(json!([bad])).is_err(), "{bad:?}");
        }
    }

    fn place() -> Place {
        Place {
            root: "/co".into(),
            worker: "/co/worker".into(),
            node: "/node/bin".into(),
        }
    }

    fn arguments_of(
        v: serde_json::Value,
        recording: Option<&str>,
    ) -> Result<(String, Files), String> {
        let files = Files::new().unwrap();
        let ask = request(v);
        let args = arguments(&place(), &ask, recording.map(Into::into), &files);
        let args = args.map_err(|e| e.message)?;
        let words: Vec<_> = args.iter().map(|a| a.to_string_lossy()).collect();
        let line = words
            .join(" ")
            .replace(&*files.dir.to_string_lossy(), "RUN")
            .replace('\\', "/");
        Ok((line, files))
    }

    #[test]
    fn the_definition_is_always_a_file_and_the_playbook_is_named() {
        let dry = json!({ "source": "lite", "mode": "dry-run", "workflow": "paper-plane" });
        let (args, _) = arguments_of(dry, None).unwrap();
        assert_eq!(
            args,
            "run dry-run --definition RUN/definition.json --workflow paper-plane \
             --worker /co/worker --root /co --control"
        );
        for workflow in [json!(null), json!("")] {
            let ask = json!({ "source": "lite", "mode": "dry-run", "workflow": workflow });
            assert!(arguments_of(ask, None).is_err());
        }
    }

    #[test]
    fn a_sandbox_always_has_its_receipts_file() {
        let sandbox = |results: serde_json::Value| {
            let ask =
                json!({ "mode": "sandbox", "workflow": "p", "standIns": results, "step": true });
            let (args, files) = arguments_of(ask, None).unwrap();
            assert!(
                args.ends_with("--receipts RUN/stand-ins.json --step --control"),
                "{args}"
            );
            fs::read_to_string(files.dir.join("stand-ins.json")).unwrap()
        };
        assert_eq!(sandbox(json!("{\"x\":1}")), "{\"x\":1}");
        let none: serde_json::Value = serde_json::from_str(&sandbox(json!(null))).unwrap();
        assert_eq!(none["schema"], "tamma.flow-receipts.v1");
    }

    #[test]
    fn a_replay_gets_the_recording_the_engine_and_each_breakpoint() {
        let ask = json!({
            "mode": "replay", "workflow": "p", "engine": 2, "breakpoints": ["fold", "fly"]
        });
        let (args, files) = arguments_of(ask, Some("{}\n")).unwrap();
        assert!(
            args.ends_with(
                "--events RUN/recorded.jsonl --engine 2 --break fold --break fly --control"
            ),
            "{args}"
        );
        let kept = fs::read_to_string(files.dir.join("recorded.jsonl")).unwrap();
        assert_eq!(kept, "{}\n");
        let bad = json!({ "mode": "dry-run", "workflow": "p", "breakpoints": ["--root"] });
        assert!(arguments_of(bad, None).is_err());
    }

    #[test]
    fn what_is_not_built_is_named_with_the_commands_that_build_it() {
        let dir = fs::canonicalize(scratch("lite-needs")).unwrap();
        let need = program(&dir, None).unwrap_err();
        assert!(need.what.contains("tamma-brain-flows, is not built"));
        assert_eq!(need.commands, ["cargo build -p tamma-brain-flows"]);
        assert_eq!(need.dir, Some(text(&dir)));

        let need = worker(&dir).unwrap_err();
        assert!(need.what.contains("Worker is not built"), "{}", need.what);
        assert!(need
            .commands
            .last()
            .unwrap()
            .contains("worker-build --release"));
        let built = dir.join(WORKER);
        fs::create_dir_all(&built).unwrap();
        // A build that stopped half way.
        fs::write(built.join("index.js"), "").unwrap();
        assert!(!worker(&dir).unwrap_err().commands.is_empty());
        fs::write(built.join("package.json"), "{}").unwrap();
        assert_eq!(worker(&dir).unwrap(), built);

        let inside = dir.join("target/debug/tamma-brain-flows");
        assert_eq!(checkout_of(&inside), Some(dir.clone()));
        assert_eq!(checkout_of(Path::new("/nowhere/tamma-brain-flows")), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_worker_is_reached_through_no_link() {
        let dir = fs::canonicalize(scratch("lite-link")).unwrap();
        let (co, outside) = (dir.join("co"), dir.join("outside"));
        fs::create_dir_all(&outside).unwrap();
        for name in ["index.js", "package.json"] {
            fs::write(outside.join(name), "{}").unwrap();
        }
        let built = co.join(WORKER);
        fs::create_dir_all(built.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(&outside, &built).unwrap();
        let need = worker(&co).unwrap_err();
        assert!(need.what.contains("outside the checkout"), "{}", need.what);
        assert!(need.commands.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_program_is_lites_runner_when_it_speaks_as_one_and_has_every_option() {
        let dir = fs::canonicalize(scratch("lite-version")).unwrap();
        let says = |name: &str, schema: &str, options: &[&str]| {
            let file = dir.join(name);
            let usage = options.join(" ");
            let line = json!({ "schema": schema, "engine": 3, "type": "error" });
            put_script(&file, &format!("echo '{usage}' >&2\necho '{line}'\nexit 2"));
            ask_version(&file, SOON)
        };
        assert_eq!(says("good", SCHEMA, &OPTIONS).unwrap(), "engine 3");
        let newer = says("newer", "tamma.flow-runner.v2", &OPTIONS).unwrap_err();
        assert!(newer.contains("tamma.flow-runner.v2"), "{newer}");
        let lacks = says("lacks", SCHEMA, &OPTIONS[..8]).unwrap_err();
        assert!(lacks.contains("has no --worker, --root"), "{lacks}");
        put_script(&dir.join("old"), "echo usage >&2; exit 2");
        let old = ask_version(&dir.join("old"), SOON).unwrap_err();
        assert!(old.contains("before Lite had a runner"), "{old}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn node_is_looked_for_where_the_shell_of_an_app_has_no_path() {
        let home = scratch("lite-home");
        for v in ["v9.11.2", "v22.3.1", "v22.12.0", "system"] {
            fs::create_dir_all(home.join(".nvm/versions/node").join(v)).unwrap();
        }
        let places = node_places(Some(OsStr::new("/usr/bin:/bin")), Some(&home));
        let nvm: Vec<_> = places
            .iter()
            .filter_map(|p| p.strip_prefix(home.join(".nvm/versions/node")).ok())
            .collect();
        assert_eq!(
            nvm,
            ["v22.12.0/bin", "v22.3.1/bin", "v9.11.2/bin"].map(Path::new)
        );
        #[cfg(unix)]
        {
            assert_eq!(places[..2], ["/usr/bin", "/bin"].map(PathBuf::from));
            assert!(places.contains(&"/opt/homebrew/bin".into()));
            // A folder of no fixed place is none to run a program from.
            let odd = node_places(Some(OsStr::new("bin::/x:/x")), None);
            assert_eq!(odd[0], Path::new("/x"));
            assert_eq!(odd.iter().filter(|p| **p == Path::new("/x")).count(), 1);
        }
        let _ = fs::remove_dir_all(&home);
    }

    /// A folder with a Node of this version, and an `npx` that needs it, as the real one does.
    #[cfg(unix)]
    fn put_node(dir: &Path, version: &str) -> PathBuf {
        put_script(&dir.join("node"), &format!("echo v{version}"));
        let npx = dir.join("npx");
        put_script(&npx, "");
        fs::write(&npx, "#!/usr/bin/env node\n").unwrap();
        dir.into()
    }

    #[cfg(unix)]
    #[test]
    fn the_first_node_that_is_new_enough_and_has_npx_is_used() {
        let dir = scratch("lite-node");
        let old = put_node(&dir.join("old"), "18.20.1");
        let lone = put_node(&dir.join("lone"), "24.0.0");
        fs::remove_file(lone.join("npx")).unwrap();
        // As a version manager's stand-in, which finds its Node by the home folder.
        let shim = dir.join("shim");
        put_script(&shim.join("node"), "[ -d \"$HOME\" ] || exit 1\necho v24");
        put_script(&shim.join("npx"), "");
        let good = put_node(&dir.join("good"), "22.12.0");
        let ask = |d: &Path| ask_node(d, SOON);
        let places = vec![dir.join("none"), old, lone, shim];
        let found = node([places.clone(), vec![good.clone()]].concat(), ask);
        assert_eq!(found.unwrap(), good);
        let need = node(places, ask).unwrap_err();
        for says in ["22.12 or newer", "has Node v18.20.1", "lone has no npx"] {
            assert!(need.what.contains(says), "{}", need.what);
        }
        assert!(need.what.contains("shim/node does not start"));
        let _ = fs::remove_dir_all(&dir);
    }

    /// Long enough for a lock to be let go: a process another test starts has it until it runs.
    const A_MOMENT: Duration = Duration::from_millis(500);

    #[test]
    fn the_first_run_since_a_build_is_alone_and_later_ones_are_not() {
        let dir = scratch("lite-turn");
        let lock = dir.join("config").join("lite.lock");
        let first = turn(&lock, "build 1", A_MOMENT).unwrap();
        assert_eq!(
            turn(&lock, "build 1", A_MOMENT).unwrap_err().kind,
            ErrorKind::Busy
        );
        // It did not get as far as a gateway, so the next one is the first again.
        drop(first);
        let first = turn(&lock, "build 1", A_MOMENT).unwrap();
        assert!(turn(&lock, "build 1", A_MOMENT).is_err());
        drop(first);
        fs::write(&lock, "build 1").unwrap();
        let some = [(); 2].map(|()| turn(&lock, "build 1", A_MOMENT).unwrap());
        // Built again while those go on.
        let e = turn(&lock, "build 2", A_MOMENT).unwrap_err();
        assert!(e.message.contains("has to be alone"), "{e}");
        drop(some);
        assert!(turn(&lock, "build 2", A_MOMENT).is_ok());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_run_is_over_once_its_gateway_is_gone() {
        let dir = scratch("lite-settle");
        fs::create_dir_all(dir.join("node-compile-cache")).unwrap();
        let gateway = dir.join("tamma-flow-runner-x");
        fs::create_dir_all(&gateway).unwrap();
        let clears = {
            let gateway = gateway.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(300));
                fs::remove_dir_all(gateway).unwrap();
            })
        };
        settle(&dir);
        assert!(!gateway.exists());
        clears.join().unwrap();
        settle(&dir.join("none"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    use crate::runner::{process::Output, Found, Pick};
    use crate::runner::{Runner, Status};

    /// A `tamma-brain` checkout with a built Worker and a runner that is a script.
    #[cfg(unix)]
    fn put_checkout(dir: &Path, run: &str) -> PathBuf {
        let built = dir.join(WORKER);
        fs::create_dir_all(&built).unwrap();
        for name in ["index.js", "package.json"] {
            fs::write(built.join(name), "{}").unwrap();
        }
        let usage = OPTIONS.join(" ");
        let line = json!({ "schema": SCHEMA, "engine": 3, "type": "error" });
        let program = dir.join("target/debug").join(PROGRAM);
        put_script(
            &program,
            &format!("[ $# = 1 ] && {{ echo '{usage}' >&2; echo '{line}'; exit 2; }}\n{run}"),
        );
        program
    }

    #[cfg(unix)]
    fn missing(found: Result<Found, Status>) -> (String, Vec<Need>, Option<String>) {
        match found {
            Err(Status::Missing {
                why, needs, picked, ..
            }) => (why, needs.unwrap(), picked),
            other => panic!("{other:?}"),
        }
    }

    #[cfg(unix)]
    #[test]
    fn all_that_is_missing_is_said_at_once() {
        let dir = fs::canonicalize(scratch("lite-find")).unwrap();
        let (runner, co) = (Runner::default(), dir.join("co"));
        let no_checkout = || Err(HostError::new(ErrorKind::NotACheckout, "none"));
        let (why, needs, _) = missing(runner.find_lite(no_checkout(), None, "linux", vec![]));
        assert!(
            why.contains("tamma-brain") && needs.is_empty(),
            "{why} {needs:?}"
        );

        fs::create_dir_all(&co).unwrap();
        let (_, needs, _) = missing(runner.find_lite(Ok(co.clone()), None, "macos", vec![]));
        let of: Vec<_> = needs
            .iter()
            .map(|n| n.what.split(',').next().unwrap())
            .collect();
        assert_eq!(of[0], "The runner");
        assert!(of[1].contains("Worker"), "{of:?}");
        assert!(of[2].starts_with("Node 22.12"), "{of:?}");

        let program = put_checkout(&co, "exit 0");
        let node = put_node(&dir.join("node"), "22.12.0");
        let find = |runner: &Runner, co| runner.find_lite(co, None, "macos", vec![node.clone()]);
        let found = find(&runner, Ok(co.clone())).unwrap();
        let place = found.lite.unwrap();
        assert_eq!((found.program, &place.root), (program.clone(), &co));
        let real = found.real.unwrap();
        assert_eq!((real.picked, &*real.version), (false, "engine 3"));
        assert_eq!(
            real.uses.iter().map(|u| u.name).collect::<Vec<_>>(),
            ["Worker", "Node"]
        );

        // One the owner picked brings its own checkout's Worker.
        runner.adopt(&json!({ "runners": { "lite": program } }));
        let found = find(&runner, no_checkout()).unwrap();
        assert_eq!(found.lite.unwrap().root, co);
        assert!(found.real.unwrap().picked);
        let alone = dir.join("alone").join(PROGRAM);
        fs::create_dir_all(dir.join("alone")).unwrap();
        fs::copy(&program, &alone).unwrap();
        runner.adopt(&json!({ "runners": { "lite": alone } }));
        let (_, needs, picked) = missing(find(&runner, no_checkout()));
        assert!(needs[0].what.contains("in no tamma-brain checkout"));
        assert_eq!(picked, Some(text(&alone)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_node_whose_npx_went_away_will_not_do_any_more() {
        let dir = fs::canonicalize(scratch("lite-npx")).unwrap();
        let co = dir.join("co");
        put_checkout(&co, "exit 0");
        let one = put_node(&dir.join("one"), "22.12.0");
        let two = put_node(&dir.join("two"), "24.0.0");
        let runner = Runner::default();
        let find = |places: &[&PathBuf]| {
            let places = places.iter().map(|p| (*p).clone()).collect();
            runner.find_lite(Ok(co.clone()), None, "macos", places)
        };
        assert_eq!(find(&[&one, &two]).unwrap().lite.unwrap().node, one);
        fs::remove_file(one.join("npx")).unwrap();
        assert_eq!(find(&[&one, &two]).unwrap().lite.unwrap().node, two);
        let (_, needs, _) = missing(find(&[&one]));
        assert!(needs[0].what.contains("one has no npx"), "{needs:?}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_start_that_finds_something_gone_says_what() {
        let dir = fs::canonicalize(scratch("lite-gone")).unwrap();
        let co = dir.join("co");
        put_checkout(&co, "exit 0");
        let node = put_node(&dir.join("node"), "22.12.0");
        let runner = Runner::default();
        let find = || runner.find_lite(Ok(co.clone()), None, "macos", vec![node.clone()]);
        assert!(find().is_ok());
        fs::remove_file(co.join(WORKER).join("index.js")).unwrap();
        let e = find().unwrap_err().refusal();
        assert_eq!(e.kind, ErrorKind::NoRunner);
        assert!(e.message.contains("The Lite Worker is not built"), "{e}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn on_windows_it_is_unavailable_whatever_is_there() {
        let found = Runner::default().find_lite(Ok("/".into()), None, "windows", vec![]);
        assert!(
            matches!(found, Err(Status::Unavailable { .. })),
            "{found:?}"
        );
    }

    #[cfg(unix)]
    fn marks(runner: &Runner, dir: &Path) -> PathBuf {
        *runner.marks.lock().unwrap() = Some(dir.join("config/runs"));
        dir.join("config/lite-runner.lock")
    }

    /// Follows a run to its end, giving `orders` at its pauses in turn: its lines and its code.
    #[cfg(unix)]
    fn follow(
        runner: &Runner,
        run: u32,
        orders: &[Order],
    ) -> (Vec<serde_json::Value>, Option<i32>) {
        let mut orders = orders.iter();
        let mut lines = vec![];
        let until = Instant::now() + Duration::from_secs(150);
        loop {
            assert!(Instant::now() < until, "{lines:?}");
            for o in runner.read(run, Duration::from_millis(500)).unwrap() {
                match o {
                    Output::Line { text } => {
                        let e: serde_json::Value = serde_json::from_str(&text).unwrap();
                        if e["type"] == "stage.paused" {
                            runner
                                .order(run, orders.next().expect("a pause too many").clone())
                                .unwrap();
                        }
                        lines.push(e);
                    }
                    Output::Exit { code } => return (lines, code),
                    _ => {}
                }
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_run_gets_little_of_the_environment_and_a_temporary_folder_of_its_own() {
        let dir = fs::canonicalize(scratch("lite-env")).unwrap();
        // It names its variables, waits at a pause, and leaves something outside its own process
        // group that clears itself away, as the real one does.
        let program = put_checkout(
            &dir.join("co"),
            r#"names=$(env | cut -d= -f1 | sort | tr '\n' ' ')
echo "{\"type\":\"run.started\",\"names\":\"$names\",\"path\":\"$PATH\",\"temp\":\"$TMPDIR\"}"
echo '{"type":"stage.paused"}'
read -r order
echo "{\"order\":\"$order\"}"
mkdir "$TMPDIR/tamma-flow-runner-1"
perl -e 'setpgrp(0, 0); exit if fork; select(undef, undef, undef, 0.4); rmdir $ARGV[0]' \
  "$TMPDIR/tamma-flow-runner-1" >/dev/null 2>&1
exit 3"#,
        );
        let runner = Runner::default();
        let lock = marks(&runner, &dir);
        let node = put_node(&dir.join("node"), "22.12.0");
        let find = || {
            runner
                .find_lite(Ok(dir.join("co")), None, "macos", vec![node.clone()])
                .unwrap()
        };
        let began = Instant::now();
        let run = runner.reserve().unwrap();
        let dry = json!({ "source": "lite", "mode": "dry-run", "workflow": "p" });
        runner.start(run, find(), request(dry.clone())).unwrap();
        assert_eq!(fs::read_to_string(&lock).unwrap(), "", "not through yet");
        let (lines, code) = follow(&runner, run, &[Order::Abort]);
        assert_eq!((code, &lines[2]), (Some(3), &json!({ "order": "abort" })));
        for name in lines[0]["names"].as_str().unwrap().split_whitespace() {
            let known = ["HOME", "PATH", "PWD", "OLDPWD", "SHLVL", "TMPDIR", "_"];
            assert!(
                known.contains(&name) || name.starts_with("__CF"),
                "{name} is passed on"
            );
        }
        assert_eq!(
            lines[0]["path"],
            format!("{}:/usr/bin:/bin", node.display())
        );
        let temp = PathBuf::from(lines[0]["temp"].as_str().unwrap());
        assert!(temp.ends_with(TEMP));
        assert!(!temp.parent().unwrap().exists(), "its folder goes with it");
        let took = began.elapsed();
        assert!(
            took > Duration::from_millis(400),
            "it waits for what was left"
        );
        assert!(took < Duration::from_secs(5), "{took:?}");
        let build = fs::read_to_string(&lock).unwrap();
        assert!(build.contains(&*text(&program)), "{build}");

        // Another editor's first run holds this one off, and the place is free again.
        let other = fs::File::open(&lock).unwrap();
        other.lock().unwrap();
        let run = runner.reserve().unwrap();
        let e = runner.start(run, find(), request(dry)).unwrap_err();
        assert_eq!(e.kind, ErrorKind::Busy);
        assert!(runner.reserve().is_ok());
        let _ = fs::remove_dir_all(&dir);
    }

    /// The processes that have the folder in their environment or arguments: those of a run.
    #[cfg(target_os = "macos")]
    fn processes(of: &str) -> usize {
        let out = std::process::Command::new("ps")
            .args(["-axEww", "-o", "command"])
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        text.lines().filter(|l| l.contains(of)).count()
    }

    /// The real runner, on this Mac, with a made-up pack and the PATH an app opened from the
    /// Finder has:
    ///
    /// FLOW_EDITOR_LITE_CHECKOUT=<a built tamma-brain> [FLOW_EDITOR_LITE_TARGET=<where>] cargo test --lib real_lite -- --ignored --nocapture
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "needs a tamma-brain checkout with its runner and its Worker built"]
    fn the_real_lite_runner_runs_pauses_replays_and_leaves_nothing() {
        let co = std::env::var_os("FLOW_EDITOR_LITE_CHECKOUT").expect("a checkout");
        let co = fs::canonicalize(co).unwrap();
        let target = std::env::var_os("FLOW_EDITOR_LITE_TARGET");
        let dir = fs::canonicalize(scratch("lite-real")).unwrap();
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let pack = include_str!(
            "../../../../../packages/source-lite/fixtures/packs/sample-pack/pack-1.1.1.json"
        );
        let mine = format!("tamma-flow-editor-run-{}-", std::process::id());
        let begin = |ask: serde_json::Value, recording: Option<String>| {
            let runner = Runner::default();
            marks(&runner, &dir);
            let bare = OsStr::new("/usr/bin:/bin:/usr/sbin:/sbin");
            let bare = node_places(Some(bare), home.as_deref());
            let found = runner
                .find_lite(Ok(co.clone()), target.clone(), std::env::consts::OS, bare)
                .unwrap_or_else(|s| panic!("{s:?}"));
            let mut ask = request(ask);
            ask.workflow = Some("paper-plane".into());
            ask.definition = pack.into();
            ask.recording = recording.map(|r| runner.keep(Pick::Recording(r.into())));
            let run = runner.reserve().unwrap();
            runner.start(run, found, ask).unwrap();
            (runner, run)
        };
        let go = |what: &str, ask, recording, orders: &[Order]| {
            let began = Instant::now();
            let (runner, run) = begin(ask, recording);
            let (lines, code) = follow(&runner, run, orders);
            let ran: Vec<_> = lines
                .iter()
                .filter(|l| l["type"] == "stage.finished")
                .map(|l| format!("{} {}", l["stage_id"], l["outcome"]).replace('"', ""))
                .collect();
            eprintln!(
                "{what}: code {code:?} in {:.1} s: {}",
                began.elapsed().as_secs_f32(),
                ran.join(", ")
            );
            (lines, code, ran)
        };

        // The first since the build, alone. The others go side by side.
        let (dry, code, ran) = go("dry run", json!({ "mode": "dry-run" }), None, &[]);
        assert_eq!((code, ran.len()), (Some(0), 6));
        assert_eq!(dry.last().unwrap()["outcome"], "succeeded");
        assert_eq!(dry[0]["pack_version"], "sample-pack@1.1.1");
        let receipts = json!({
            "schema": "tamma.flow-receipts.v1",
            "stages": { "fly": [{ "outcome": "fail" }], "show": [{ "outcome": "needs_approval" }] },
            "waits": { "show": [{ "choice": "deny", "answer": "not yet" }] }
        });
        std::thread::scope(|s| {
            s.spawn(|| {
                let ask = json!({ "mode": "sandbox", "standIns": receipts.to_string() });
                let (lines, code, ran) = go("sandbox", ask, None, &[]);
                assert_eq!(code, Some(0));
                for did in [
                    "fly fail",
                    "smooth pass",
                    "show needs_approval",
                    "shelve pass",
                ] {
                    assert!(ran.iter().any(|r| r == did), "{did}: {ran:?}");
                }
                let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
                let replay = json!({ "mode": "replay" });
                let (lines, code, _) = go("replay", replay, Some(text), &[]);
                assert_eq!(code, Some(0));
                let last = lines.last().unwrap();
                assert_eq!(
                    (&last["type"], &last["differences"]),
                    (&json!("replay.finished"), &json!(0))
                );
            });
            s.spawn(|| {
                let ask = json!({ "mode": "dry-run", "breakpoints": ["fold"] });
                let orders = [Order::Step, Order::Abort];
                let (lines, code, ran) = go("breakpoint, step, abort", ask, None, &orders);
                assert_eq!(code, Some(3));
                let paused = lines.iter().filter(|l| l["type"] == "stage.paused");
                let paused: Vec<_> = paused.map(|l| (&l["stage_id"], &l["reason"])).collect();
                assert_eq!(
                    paused,
                    [
                        (&json!("fold"), &json!("breakpoint")),
                        (&json!("fly"), &json!("step"))
                    ]
                );
                assert_eq!(ran.last().unwrap(), "fly abort");
            });
            s.spawn(|| {
                let (runner, run) = begin(json!({ "mode": "dry-run" }), None);
                std::thread::sleep(Duration::from_millis(1500));
                let began = Instant::now();
                runner.order(run, Order::Abort).unwrap();
                let (lines, code) = follow(&runner, run, &[]);
                eprintln!(
                    "abort while it starts: code {code:?}, {} lines",
                    lines.len()
                );
                // On a busy computer the gateway starts too late to take it, and it is ended.
                assert!(
                    code == Some(3) || (code.is_none() && began.elapsed() >= LITE_LIMITS.grace)
                );
            });
        });
        assert_eq!(processes(&mine), 0);

        // The editor is killed while the gateway starts, which its runner does not see: the next
        // editor stops both.
        let (runner, run) = begin(json!({ "mode": "dry-run" }), None);
        std::thread::sleep(Duration::from_millis(1500));
        let there = processes(&mine);
        let began = Instant::now();
        super::super::leftover::as_if_killed(&dir.join("config/runs"));
        runner.watch(dir.join("config/runs"));
        runner.swept();
        let left = processes(&mine);
        eprintln!(
            "editor killed while it starts: {there} processes, then {left}, in {:.1} s",
            began.elapsed().as_secs_f32()
        );
        assert!(there > 2 && left == 0);
        runner.stop_run(run).unwrap();

        // Stopped by force at a pause: it is over once its gateway is gone too.
        let (runner, run) = begin(json!({ "mode": "dry-run", "step": true }), None);
        let paused = |o: &Output| matches!(o, Output::Line { text } if text.contains("paused"));
        while !runner
            .read(run, Duration::from_secs(1))
            .unwrap()
            .iter()
            .any(paused)
        {}
        let there = processes(&mine);
        let began = Instant::now();
        runner.stop_run(run).unwrap();
        let left = processes(&mine);
        eprintln!(
            "stopped at a pause: {there} processes, then {left}, in {:.1} s",
            began.elapsed().as_secs_f32()
        );
        assert!(there > 2 && left == 0);
        let folders = fs::read_dir(std::env::temp_dir()).unwrap().flatten();
        let folders = folders.filter(|e| e.file_name().to_string_lossy().starts_with(&mine));
        assert_eq!(folders.count(), 0);
        let _ = fs::remove_dir_all(&dir);
    }
}
