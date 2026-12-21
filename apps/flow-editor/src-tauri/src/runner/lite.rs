//! Lite's runner, `tamma-brain-flows run`: the real Lite Worker on a gateway of its own, on this
//! computer only. It is the release the flows name, which the editor downloads once and keeps
//! (GitHub's tooling, `crate::github`); with none named, a developer folder (a `tamma-brain`
//! checkout) is used, and the owner may pick another program.
//!
//! The program is not enough: it needs its Worker, and Node for wrangler, which runs it. A release
//! that brings its own wrangler (`wrangler/`) is given the editor's Node to run it on (`--node`);
//! an older one runs `npx wrangler`. The installers bring a Node of their own, so a run needs nothing
//! installed, and when the release cannot be had the page only says so and offers to get it or to
//! try again. A developer folder, and a build for development, use the computer's Node: an app
//! opened from the Finder has none of the shell's PATH, so Node is looked for here, and what is
//! missing there is said with the commands that bring it. Nothing is built or installed for the
//! owner.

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
/// Node's program, and the `npx` beside it, as their installers name them.
pub const NODE_FILE: &str = if cfg!(windows) { "node.exe" } else { "node" };
const NPX_FILE: &str = if cfg!(windows) { "npx.cmd" } else { "npx" };
/// The wrangler a release brings, in its folder.
pub const WRANGLER: &str = "wrangler/node_modules/wrangler/bin/wrangler.js";

/// What the page says when the release the flows name cannot be used, with why under Details, and
/// nothing to build or install.
pub const NOT_AVAILABLE: &str = "This version's runner isn't available.";
/// What it says of the release, when it is not on this computer yet: to download once.
pub const GET_ONCE: &str = "This version's runner is downloaded once, then kept on this computer.";
/// ... and when GitHub cannot be reached to get it.
pub const INTERNET_ONCE: &str =
    "Lite test runs need the internet once to get this version's runner.";
/// ... and when asking for it failed otherwise.
pub const COULD_NOT_GET: &str = "This version's runner could not be downloaded.";
/// Why a run does not start with a release that is not kept: a start asks GitHub nothing.
pub const NOT_KEPT: &str = "This version's runner is not on this computer: look again to get it.";
/// Why, when the flows name none.
pub const NONE_NAMED: &str = "The flows name no version of Lite's runner.";
/// Before the sign-in there are no flows, so no version of the runner to get.
pub const SIGN_IN_FOR_FLOWS: &str = "Sign in with GitHub to get the flows.";
/// The flows' flows.json cannot be read: what it names is not known.
pub const FLOWS_UNREADABLE: &str = "The flows' flows.json cannot be read.";

/// What was said, as a sentence of its own.
pub fn sentence(said: &str) -> String {
    let mut chars = said.trim().chars();
    let mut out: String = chars
        .next()
        .into_iter()
        .flat_map(char::to_uppercase)
        .collect();
    out.extend(chars);
    if !out.ends_with('.') {
        out.push('.');
    }
    out
}

/// What Lite's runner runs with that the installers bring: Node, and what an older release gets
/// before its first run (`tools::tools`).
#[derive(Debug, serde::Deserialize)]
pub struct Pin {
    pub node: NodePin,
}

#[derive(Debug, serde::Deserialize)]
pub struct NodePin {
    pub version: String,
}

/// The pin, as `scripts/lite-runner.ts` checks and writes it.
pub fn pin() -> Pin {
    serde_json::from_str(include_str!("../../../lite-runner.json"))
        .expect("lite-runner.json is a pin")
}

/// The parts of the Node that came with the editor, as `lite-bundle.json` lists them for the
/// fetch and the installers' checks too: those every system has, and those of each.
#[derive(serde::Deserialize)]
struct Parts {
    resources: Vec<String>,
    unix: Vec<String>,
    windows: Vec<String>,
}

/// The files of the editor's Node on this system, by their place in its folder.
pub fn node_parts() -> Vec<String> {
    let Parts {
        mut resources,
        unix,
        windows,
    } = serde_json::from_str(include_str!("../../../lite-bundle.json"))
        .expect("lite-bundle.json lists the parts");
    resources.extend(if cfg!(windows) { windows } else { unix });
    let in_node = |p: String| p.strip_prefix("node/").map(Into::into).unwrap_or(p);
    resources.into_iter().map(in_node).collect()
}

/// What is wrong with the Node that came with the editor, plainly, with the one thing to do.
pub const PART_MISSING: &str = "Part of the editor is missing.";
pub const PART_DOES_NOT_START: &str = "Part of the editor does not start.";

/// `what` is wrong with the editor's Node, as one of the lines above, and `details` the paths and
/// versions behind it.
pub fn again(what: &str, details: String) -> Need {
    Need {
        details: Some(details),
        ..Need::of(format!("{what} Install the editor again."))
    }
}

/// The Node that came with the editor, in `dir`, whole and starting (`ask` asks it its version).
/// None when it is not there, as in a build for development; a part missing is a broken install,
/// not such a build.
pub fn editor_node(
    dir: &Path,
    ask: impl Fn(&Path) -> Result<String, String>,
) -> Option<Result<PathBuf, Need>> {
    if !dir.exists() {
        return None;
    }
    for part in node_parts() {
        let file = dir.join(&part);
        if !file.is_file() {
            let details = format!("{} is missing.", file.display());
            return Some(Err(again(PART_MISSING, details)));
        }
    }
    if let Err(why) = ask(&dir.join(NODE_FILE)) {
        let node = pin().node.version;
        let details = format!("The Node {node} that came with the editor will not do: {why}.");
        return Some(Err(again(PART_DOES_NOT_START, details)));
    }
    Some(Ok(crate::published::plain(dir)))
}

/// A release of the runner as it is kept: the folder its program is in, which the runner takes for
/// its root, the Worker it starts, whether it brings wrangler, and its commit.
pub struct Released {
    pub root: PathBuf,
    pub worker: PathBuf,
    pub wrangler: bool,
    pub commit: String,
}

impl Released {
    /// Its commit, as a version is shown.
    pub fn short(&self) -> String {
        self.commit.chars().take(7).collect()
    }
}

/// The release that `program` is of, as GitHub's tooling keeps it, every file of it checked.
pub fn released(program: &Path) -> Released {
    let root = program.parent().unwrap_or(program).to_owned();
    let commit = fs::read_to_string(root.join("COMMIT")).unwrap_or_default();
    Released {
        worker: root.join("lite-worker"),
        wrangler: root.join(WRANGLER).is_file(),
        commit: commit.trim().to_owned(),
        root,
    }
}

/// The folder of workerd's package for `system` in `wrangler/node_modules/@cloudflare`, and its
/// program, as npm puts it there.
pub fn workerd_of(system: &str) -> Option<(&'static str, &'static str)> {
    Some(match system {
        "aarch64-apple-darwin" => ("workerd-darwin-arm64", "workerd"),
        "x86_64-apple-darwin" => ("workerd-darwin-64", "workerd"),
        "x86_64-pc-windows-msvc" => ("workerd-windows-64", "workerd.exe"),
        "x86_64-unknown-linux-gnu" => ("workerd-linux-64", "workerd"),
        _ => return None,
    })
}

/// Whether a release of Lite's runner for `system`, unpacked at `top`, is whole: its Worker, and
/// when it brings a `wrangler/`, the wrangler it names with its program and this system's
/// workerd. Says whether it brings one; or what it lacks.
pub fn release_layout(top: &Path, system: &str) -> Result<bool, String> {
    for file in ["lite-worker/index.js", "lite-worker/package.json"] {
        if !top.join(file).is_file() {
            return Err(format!("it has no {file}"));
        }
    }
    let dir = top.join("wrangler");
    if !dir.exists() {
        return Ok(false);
    }
    let read = |file: &str| -> Result<serde_json::Value, String> {
        let text = fs::read_to_string(dir.join(file))
            .map_err(|_| format!("its wrangler has no {file}"))?;
        serde_json::from_str(&text).map_err(|_| format!("its wrangler's {file} cannot be read"))
    };
    let named = read("package.json")?;
    let named = named
        .pointer("/dependencies/wrangler")
        .and_then(serde_json::Value::as_str)
        .map(|v| v.trim_start_matches(['^', '~', '=']).to_owned())
        .ok_or("its wrangler's package.json names no version of wrangler")?;
    let is = read("node_modules/wrangler/package.json")?;
    let is = is
        .get("version")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default();
    if is != named {
        return Err(format!("its wrangler is {is:?}, not the {named} it names"));
    }
    if !top.join(WRANGLER).is_file() {
        return Err("its wrangler has no bin/wrangler.js".into());
    }
    let (package, exe) = workerd_of(system).ok_or(format!("there is no workerd for {system}"))?;
    let workerd = format!("node_modules/@cloudflare/{package}/bin/{exe}");
    if !dir.join(&workerd).is_file() {
        return Err(format!(
            "its wrangler has no workerd for this computer ({workerd})"
        ));
    }
    Ok(true)
}

/// An abort is taken at the next stage, so one that comes while the gateway starts waits for it.
/// The runner's own cleaning up is its last act, and takes a few seconds at most.
pub const LITE_LIMITS: Limits = Limits {
    grace: Duration::from_secs(10),
    end: Duration::from_secs(12),
    ..LIMITS
};

/// The systems Lite's runner works on. This alone decides it: the window is only told why not.
const SYSTEMS: [&str; 3] = ["macos", "windows", "linux"];

/// Why Lite's flows cannot be run on this system at all.
pub fn unavailable(os: &str) -> Option<String> {
    (!SYSTEMS.contains(&os)).then(|| {
        "Lite's runner works on macOS, Windows and Linux only. Everything else works here: \
         editing, checking and saving Lite's flows."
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
    /// The runner brings its own wrangler, which it runs on this Node.
    pub wrangler: bool,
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
            details: None,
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
            details: None,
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
            format!("{name} cannot run flows: it is none of Lite's, or is from before Lite had a runner.")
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
        all.extend(newest_first(&home.join(dir), bin));
    }
    all.push("/usr/bin".into());
    once_each(all)
}

/// The same on Windows: the folders of the PATH that are whole paths, then where Node's installer,
/// nvm-windows, Volta, fnm and Scoop put it. `var` reads the environment.
pub fn windows_node_places(
    on_path: Vec<PathBuf>,
    var: impl Fn(&str) -> Option<PathBuf>,
) -> Vec<PathBuf> {
    let whole = |p: &PathBuf| {
        let s = p.to_string_lossy();
        let b = s.as_bytes();
        s.starts_with(r"\\")
            || (b.len() > 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\')
    };
    let mut all: Vec<PathBuf> = on_path.into_iter().filter(whole).collect();
    all.extend(var("ProgramFiles").map(|d| d.join("nodejs")));
    let nvm = var("NVM_HOME").or_else(|| var("APPDATA").map(|d| d.join("nvm")));
    let managed = [
        (nvm, ""),
        (
            var("LOCALAPPDATA").map(|d| d.join("Volta/tools/image/node")),
            "",
        ),
        (
            var("APPDATA").map(|d| d.join("fnm/node-versions")),
            "installation",
        ),
    ];
    for (dir, bin) in managed {
        all.extend(dir.map(|d| newest_first(&d, bin)).into_iter().flatten());
    }
    all.extend(var("USERPROFILE").map(|d| d.join("scoop/apps/nodejs/current")));
    once_each(all)
}

/// The folders of each version of Node in `dir`, the newest first.
fn newest_first(dir: &Path, bin: &str) -> Vec<PathBuf> {
    let mut versions: Vec<_> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let at = e.path();
            let at = if bin.is_empty() { at } else { at.join(bin) };
            Some((version(e.file_name().to_str()?)?, at))
        })
        .collect();
    versions.sort();
    versions.into_iter().rev().map(|(_, p)| p).collect()
}

fn once_each(mut all: Vec<PathBuf>) -> Vec<PathBuf> {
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
    if cfg!(windows) {
        let root = std::env::var_os("SYSTEMROOT").map(PathBuf::from);
        return windows_path(node, root.as_deref());
    }
    let all = [node, Path::new("/usr/bin"), Path::new("/bin")];
    std::env::join_paths(all).unwrap_or_default()
}

/// The PATH of a run on Windows: Node's folder, then the system's.
pub fn windows_path(node: &Path, system_root: Option<&Path>) -> OsString {
    let mut path = node.as_os_str().to_owned();
    if let Some(root) = system_root {
        for dir in [r"\System32", ""] {
            path.push(";");
            path.push(root);
            path.push(dir);
        }
    }
    path
}

/// What a run gets besides [`super::process::ENVIRONMENT`] and its PATH: a temporary folder of its
/// own, which the runner keeps what it starts in, and on Windows what `npx.cmd` needs to start.
/// `var` reads the editor's own environment.
pub fn run_env(
    temp: &Path,
    windows: bool,
    var: impl Fn(&str) -> Option<OsString>,
) -> Vec<(OsString, OsString)> {
    if !windows {
        return vec![("TMPDIR".into(), temp.into())];
    }
    let mut env: Vec<(OsString, OsString)> =
        vec![("TEMP".into(), temp.into()), ("TMP".into(), temp.into())];
    for name in ["COMSPEC", "PATHEXT", "WINDIR", "SYSTEMDRIVE"] {
        env.extend(var(name).map(|v| (name.into(), v)));
    }
    env
}

/// When the `npx` beside a Node was last changed; or that there is none.
pub fn npx(dir: &Path) -> Result<SystemTime, String> {
    let file = dir.join(NPX_FILE);
    let none = || format!("{} has no npx", dir.display());
    if cfg!(windows) {
        // A script for cmd.exe, which the runner finds by its ending.
        let about = fs::metadata(&file).map_err(|_| none())?;
        return about.modified().map_err(|_| none());
    }
    is_program(&file).map_err(|_| none())
}

/// Whether Node in this folder can run wrangler, tried the way the runner starts it: with its PATH,
/// and with no home folder.
pub fn ask_node(dir: &Path, at_most: Duration) -> Result<String, String> {
    let env = || {
        let mut env: Vec<(OsString, OsString)> = vec![("PATH".into(), path_with(dir))];
        if cfg!(windows) {
            // What npx.cmd and npm need to start, as a run has them.
            let var = |name: &str| std::env::var_os(name);
            env.extend(run_env(&std::env::temp_dir(), true, var));
            env.extend(var("APPDATA").map(|v| ("APPDATA".into(), v)));
        } else {
            env.push(("HOME".into(), "/nonexistent".into()));
        }
        env
    };
    let says = |name: &str| {
        let file = dir.join(name);
        let there = if name == NPX_FILE && cfg!(windows) {
            // A script for cmd.exe, which the runner finds by its ending.
            npx(dir).map(|_| ())
        } else {
            is_program(&file).map(|_| ()).map_err(|_| String::new())
        };
        there.map_err(|_| format!("{} has no {name}", dir.display()))?;
        let Asked { out, code, .. } = ask(&file, &["--version"], env(), at_most)?;
        let first = out.into_iter().next().unwrap_or_default();
        if code != Some(0) || version(&first).is_none() {
            return Err(format!("{} does not start", file.display()));
        }
        Ok(first)
    };
    let node = says(NODE_FILE)?;
    if version(&node).is_some_and(|(major, minor, _)| (major, minor) < NODE) {
        return Err(format!("{} has Node {node}", dir.display()));
    }
    // npx is tried as well, on Windows too: an npm that is broken has npx.cmd all the same.
    says(NPX_FILE)?;
    Ok(node)
}

/// The first place with a Node that will do.
pub fn node(
    places: Vec<PathBuf>,
    mut ask: impl FnMut(&Path) -> Result<String, String>,
) -> Result<PathBuf, Need> {
    let mut not = vec![];
    for dir in places {
        if !dir.join(NODE_FILE).exists() {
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
    let get = if cfg!(target_os = "macos") {
        Some("brew install node")
    } else if cfg!(windows) {
        Some("winget install OpenJS.NodeJS.LTS")
    } else {
        None
    };
    Err(Need {
        commands: get.into_iter().map(Into::into).collect(),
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
    if place.wrangler {
        with("--node", place.node.join(NODE_FILE).as_os_str());
    }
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

/// Waits until no gateway of the runner is left, and not for ever: whether none is. What clears it
/// away kills what does not stop within 5 s.
pub fn settle(temp: &Path) -> bool {
    for _ in 0..140 {
        let left = fs::read_dir(temp).into_iter().flatten().flatten();
        let ours = |e: fs::DirEntry| {
            let name = e.file_name();
            name.to_string_lossy().starts_with("tamma-flow-runner-")
        };
        if !left.into_iter().any(ours) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    false
}

/// A run's turn among those of every editor open. The first run after a build has to be alone: npx
/// may still have to install wrangler for it, and another run would start what is half written.
/// Later ones can go side by side.
#[derive(Debug)]
pub struct Turn {
    held: File,
    /// Whether it is the first run since the build, which goes alone.
    first: bool,
}

impl Turn {
    /// For the first run since a build: what notes the build once the run got through, so that
    /// later ones may go side by side. It writes through the turn's own file, as on Windows a lock
    /// keeps every other handle from writing to it, this editor's own too.
    pub fn noter(&self) -> Option<Noter> {
        self.first
            .then(|| self.held.try_clone().ok())
            .flatten()
            .map(Noter)
    }
}

/// The lock file of the first run since a build, as its turn holds it.
#[derive(Debug)]
pub struct Noter(File);

impl Noter {
    pub fn note(mut self, build: &str) -> std::io::Result<()> {
        use std::io::{Seek, SeekFrom, Write};
        self.0.set_len(0)?;
        self.0.seek(SeekFrom::Start(0))?;
        self.0.write_all(build.as_bytes())
    }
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
        return Ok(Turn { held, first: false });
    }
    drop(held);
    let held = open()?;
    got(
        held.try_lock(),
        "the first run since a build has to be alone",
    )?;
    Ok(Turn { held, first: true })
}

/// The Lite runs' lock, held alone: no run of any editor goes meanwhile. It is not waited for.
pub fn alone(lock: &Path) -> Result<File, HostError> {
    if let Some(dir) = lock.parent() {
        fs::create_dir_all(dir).map_err(io)?;
    }
    let mut options = File::options();
    options.read(true).write(true).create(true).truncate(false);
    let held = options.open(lock).map_err(io)?;
    match held.try_lock() {
        Ok(()) => Ok(held),
        Err(TryLockError::Error(e)) => Err(io(e)),
        Err(TryLockError::WouldBlock) => Err(HostError::new(
            ErrorKind::Busy,
            "another editor is running a Lite flow: try again when it is over",
        )),
    }
}

/// Whether the line says that the gateway started: the first run after a build got through.
pub fn started(line: &str) -> bool {
    line.contains("\"type\":\"run.started\"")
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::github::{Ask, Launch};
    use crate::runner::tests::{request, scratch};
    use serde_json::json;

    #[cfg(unix)]
    pub(crate) fn put_script(file: &Path, text: &str) {
        use std::os::unix::fs::PermissionsExt;
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, format!("#!/bin/sh\n{text}\n")).unwrap();
        fs::set_permissions(file, fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[cfg(unix)]
    const SOON: Duration = Duration::from_secs(15);

    #[test]
    fn lite_runs_on_macos_windows_and_linux_and_elsewhere_it_can_still_be_edited() {
        for os in ["macos", "linux", "windows"] {
            assert_eq!(unavailable(os), None);
        }
        let why = unavailable("freebsd").unwrap();
        assert!(why.contains("macOS, Windows and Linux only"), "{why}");
        assert!(why.contains("editing"), "{why}");
    }

    #[test]
    fn the_node_the_installers_bring_is_new_enough_for_the_runners_wrangler() {
        let node = pin().node.version;
        assert!(
            version(&node).is_some_and(|(major, minor, _)| (major, minor) >= NODE),
            "{node}"
        );
    }

    #[test]
    fn on_windows_node_is_looked_for_where_its_installers_put_it() {
        let dir = scratch("lite-windows-node");
        let (roaming, local) = (dir.join("Roaming"), dir.join("Local"));
        for v in ["v20.1.0", "v22.12.0", "settings.txt"] {
            fs::create_dir_all(roaming.join("nvm").join(v)).unwrap();
        }
        fs::create_dir_all(local.join("Volta/tools/image/node/22.12.0")).unwrap();
        fs::create_dir_all(roaming.join("fnm/node-versions/v24.0.0/installation")).unwrap();
        let var = |name: &str| match name {
            "ProgramFiles" => Some(PathBuf::from(r"C:\Program Files")),
            "APPDATA" => Some(roaming.clone()),
            "LOCALAPPDATA" => Some(local.clone()),
            "USERPROFILE" => Some(dir.join("me")),
            _ => None,
        };
        let on_path = [
            r"C:\tools\node",
            "relative",
            r"C:\tools\node",
            r"\\share\node",
        ];
        let places = windows_node_places(on_path.map(PathBuf::from).into(), var);
        assert_eq!(
            places,
            [
                PathBuf::from(r"C:\tools\node"),
                PathBuf::from(r"\\share\node"),
                PathBuf::from(r"C:\Program Files").join("nodejs"),
                roaming.join("nvm/v22.12.0"),
                roaming.join("nvm/v20.1.0"),
                local.join("Volta/tools/image/node/22.12.0"),
                roaming.join("fnm/node-versions/v24.0.0/installation"),
                dir.join("me/scoop/apps/nodejs/current"),
            ]
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_run_gets_a_temporary_folder_of_its_own_and_on_windows_what_npx_needs() {
        let var = |name: &str| Some(OsString::from(format!("<{name}>")));
        let temp = Path::new("RUN/tmp");
        assert_eq!(run_env(temp, false, var), [("TMPDIR".into(), temp.into())]);
        let names = |env: Vec<(OsString, OsString)>| {
            env.into_iter()
                .map(|(k, v)| format!("{}={}", k.to_string_lossy(), v.to_string_lossy()))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            names(run_env(temp, true, var)),
            [
                "TEMP=RUN/tmp",
                "TMP=RUN/tmp",
                "COMSPEC=<COMSPEC>",
                "PATHEXT=<PATHEXT>",
                "WINDIR=<WINDIR>",
                "SYSTEMDRIVE=<SYSTEMDRIVE>",
            ]
        );
        // What the editor does not have is not made up.
        assert_eq!(
            names(run_env(temp, true, |_| None)),
            ["TEMP=RUN/tmp", "TMP=RUN/tmp"]
        );
        assert_eq!(
            windows_path(Path::new(r"C:\node"), Some(Path::new(r"C:\Windows"))),
            OsString::from(r"C:\node;C:\Windows\System32;C:\Windows")
        );
        assert_eq!(
            windows_path(Path::new(r"C:\node"), None),
            OsString::from(r"C:\node")
        );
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
            wrangler: false,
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
    pub(crate) fn put_node(dir: &Path, version: &str) -> PathBuf {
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
    fn the_first_run_notes_its_build_through_its_own_turn_and_later_ones_share() {
        // On Windows a lock keeps every other handle from writing to the file, the editor's own too.
        let dir = scratch("lite-note");
        let lock = dir.join("config").join("lite.lock");
        let first = turn(&lock, "build 1", A_MOMENT).unwrap();
        first
            .noter()
            .expect("the first is alone")
            .note("build 1")
            .unwrap();
        drop(first);
        assert_eq!(fs::read_to_string(&lock).unwrap(), "build 1");
        let some = [(); 2].map(|()| turn(&lock, "build 1", A_MOMENT).unwrap());
        assert!(
            some.iter().all(|t| t.noter().is_none()),
            "the later ones note nothing"
        );
        drop(some);
        // A shorter build leaves nothing of the longer one.
        let first = turn(&lock, "2", A_MOMENT).unwrap();
        first.noter().unwrap().note("2").unwrap();
        drop(first);
        assert_eq!(fs::read_to_string(&lock).unwrap(), "2");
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

    use crate::runner::{process::Output, Found, Origin, Pick};
    use crate::runner::{Runner, Status};

    /// A runner that is a script: it answers as Lite's when asked, and otherwise does `run`.
    #[cfg(unix)]
    fn put_program(program: &Path, run: &str) {
        let usage = OPTIONS.join(" ");
        let line = json!({ "schema": SCHEMA, "engine": 3, "type": "error" });
        put_script(
            program,
            &format!("[ $# = 1 ] && {{ echo '{usage}' >&2; echo '{line}'; exit 2; }}\n{run}"),
        );
    }

    #[cfg(unix)]
    fn put_worker(built: &Path) {
        fs::create_dir_all(built).unwrap();
        for name in ["index.js", "package.json"] {
            fs::write(built.join(name), "{}").unwrap();
        }
    }

    /// A `tamma-brain` checkout with a built Worker and a runner that is a script.
    #[cfg(unix)]
    pub(crate) fn put_checkout(dir: &Path, run: &str) -> PathBuf {
        put_worker(&dir.join(WORKER));
        let program = dir.join("target/debug").join(PROGRAM);
        put_program(&program, run);
        program
    }

    /// Lite's runner of a release, as GitHub's tooling keeps it: its program, the Worker it
    /// starts and its COMMIT, and with `wrangler` the wrangler newer releases bring. Its program.
    #[cfg(unix)]
    pub(crate) fn put_release(dir: &Path, wrangler: bool, run: &str) -> PathBuf {
        let system = crate::github::tools::system().unwrap_or("x86_64-unknown-linux-gnu");
        let top = dir.join(crate::github::tools::folder_of(system));
        put_program(&top.join(PROGRAM), run);
        put_worker(&top.join("lite-worker"));
        fs::write(top.join("COMMIT"), format!("{RELEASED}\n")).unwrap();
        if wrangler {
            let (workerd, exe) = workerd_of(system).unwrap();
            let files = [
                (
                    "wrangler/package.json".to_owned(),
                    r#"{"dependencies":{"wrangler":"4.169.1"}}"#,
                ),
                (
                    "wrangler/node_modules/wrangler/package.json".to_owned(),
                    r#"{"name":"wrangler","version":"4.169.1"}"#,
                ),
                (WRANGLER.to_owned(), "// wrangler"),
                (
                    format!("wrangler/node_modules/@cloudflare/{workerd}/bin/{exe}"),
                    "workerd",
                ),
            ];
            for (path, text) in files {
                let file = top.join(path);
                fs::create_dir_all(file.parent().unwrap()).unwrap();
                fs::write(file, text).unwrap();
            }
        }
        top.join(PROGRAM)
    }

    /// The commit of the made-up release.
    const RELEASED: &str = "0123456789abcdef0123456789abcdef01234567";

    /// The Node the installers put in the editor's resources: Node, the npx beside it, npm's
    /// npx-cli.js and Node's licence.
    #[cfg(unix)]
    pub(crate) fn put_editor_node(dir: &Path) -> PathBuf {
        for part in node_parts() {
            let file = dir.join(part);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, "").unwrap();
        }
        put_node(dir, &pin().node.version)
    }

    /// What the flows name of Lite's runner, as GitHub's tooling would say it at each ask: `kept`,
    /// held for a start, or what `missing` says when it is not kept.
    #[cfg(unix)]
    pub(crate) fn releases(runner: &Runner, kept: Option<PathBuf>, missing: fn() -> Launch) {
        let at = move |ask: Ask| match (&kept, ask) {
            (_, Ask::Named) => Launch::NotKept,
            (Some(program), Ask::Status) => Launch::Kept {
                program: program.clone(),
                lease: None,
            },
            (Some(program), Ask::Start) => Launch::Kept {
                program: program.clone(),
                lease: Some(crate::github::tools::Lease::held(program.parent().unwrap())),
            },
            (None, Ask::Status) => missing(),
            (None, Ask::Start) => Launch::NotKept,
        };
        runner.releases_from(std::sync::Arc::new(move |source: &str, ask| {
            assert_eq!(source, "lite");
            at(ask)
        }));
    }

    #[cfg_attr(not(unix), allow(dead_code))]
    fn missing(found: Result<Found, Status>) -> (String, Vec<Need>, Option<String>) {
        match found {
            Err(Status::Missing {
                why, needs, picked, ..
            }) => (why, needs.unwrap(), picked),
            other => panic!("{other:?}"),
        }
    }

    /// Where the runner that is missing was to come from.
    #[cfg_attr(not(unix), allow(dead_code))]
    fn whence(found: &Result<Found, Status>) -> Option<Origin> {
        match found {
            Err(Status::Missing { from, .. }) => *from,
            other => panic!("{other:?}"),
        }
    }

    /// What the page says when the editor's own runner cannot be used: only that, a plain reason,
    /// and that it can be tried again. Nothing to build or install, and paths only in the details.
    /// The reasons, each with its details.
    #[cfg_attr(not(unix), allow(dead_code))]
    fn not_available(found: Result<Found, Status>) -> Vec<String> {
        assert_eq!(whence(&found), Some(Origin::Release), "{found:?}");
        let details = details(&found);
        let (why, needs, _) = missing(found);
        assert_eq!(why, "This version's runner isn't available.");
        for n in &needs {
            assert!(n.commands.is_empty() && n.dir.is_none(), "{n:?}");
            assert!(!n.what.contains('/') && !n.what.contains('\\'), "{n:?}");
            assert!(n.what.ends_with("Install the editor again."), "{n:?}");
        }
        let said = |n: Need| format!("{} {}", n.what, n.details.unwrap_or_default());
        needs.into_iter().map(said).chain(details).collect()
    }

    /// What the page shows under Details of a runner that is missing.
    #[cfg_attr(not(unix), allow(dead_code))]
    fn details(found: &Result<Found, Status>) -> Option<String> {
        match found {
            Err(Status::Missing { details, .. }) => details.clone(),
            other => panic!("{other:?}"),
        }
    }

    #[cfg(unix)]
    #[test]
    fn all_that_is_missing_is_said_at_once() {
        let dir = fs::canonicalize(scratch("lite-find")).unwrap();
        let (runner, co) = (Runner::default(), dir.join("co"));
        let no_checkout = || Err(HostError::new(ErrorKind::NotACheckout, "none"));
        // The flows name no version of the runner, and there is no developer folder.
        let said =
            not_available(runner.find_lite(Ask::Status, no_checkout(), None, "linux", vec![]));
        assert_eq!(said, ["The flows name no version of Lite's runner."]);

        // Only a developer folder is told what to build, and that it needs a Node of its own.
        fs::create_dir_all(&co).unwrap();
        let found = runner.find_lite(Ask::Status, Ok(co.clone()), None, "macos", vec![]);
        assert_eq!(whence(&found), Some(Origin::Checkout));
        let (_, needs, _) = missing(found);
        let of: Vec<_> = needs
            .iter()
            .map(|n| n.what.split(',').next().unwrap())
            .collect();
        assert_eq!(of[0], "The runner");
        assert!(of[1].contains("Worker"), "{of:?}");
        assert!(of[2].starts_with("Node 22.12"), "{of:?}");

        let program = put_checkout(&co, "exit 0");
        let node = put_node(&dir.join("node"), "22.12.0");
        let find = |runner: &Runner, co| {
            runner.find_lite(Ask::Status, co, None, "macos", vec![node.clone()])
        };
        let found = find(&runner, Ok(co.clone())).unwrap();
        let place = found.lite.unwrap();
        assert_eq!((found.program, &place.root), (program.clone(), &co));
        let real = found.real.unwrap();
        assert_eq!((real.from, &*real.version), (Origin::Checkout, "engine 3"));
        assert_eq!(
            real.uses.iter().map(|u| u.name).collect::<Vec<_>>(),
            ["Worker", "Node"]
        );

        // One the owner picked brings its own checkout's Worker.
        runner.adopt(&json!({ "runners": { "lite": program } }));
        let found = find(&runner, no_checkout()).unwrap();
        assert_eq!(found.lite.unwrap().root, co);
        assert_eq!(found.real.unwrap().from, Origin::Picked);
        let alone = dir.join("alone").join(PROGRAM);
        fs::create_dir_all(dir.join("alone")).unwrap();
        fs::copy(&program, &alone).unwrap();
        runner.adopt(&json!({ "runners": { "lite": alone } }));
        let (_, needs, picked) = missing(find(&runner, no_checkout()));
        assert!(needs[0].what.contains("in no tamma-brain checkout"));
        assert_eq!(picked, Some(text(&alone)));
        // Nor does it take the Worker of the checkout chosen for the flows: it may be of another
        // version of the runner.
        let (_, needs, _) = missing(find(&runner, Ok(co.clone())));
        assert!(
            needs[0].what.contains("in no tamma-brain checkout"),
            "{needs:?}"
        );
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
            runner.find_lite(Ask::Status, Ok(co.clone()), None, "macos", places)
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
        let find = || {
            runner.find_lite(
                Ask::Status,
                Ok(co.clone()),
                None,
                "macos",
                vec![node.clone()],
            )
        };
        assert!(find().is_ok());
        fs::remove_file(co.join(WORKER).join("index.js")).unwrap();
        let e = find().unwrap_err().refusal();
        assert_eq!(e.kind, ErrorKind::NoRunner);
        assert!(e.message.contains("The Lite Worker is not built"), "{e}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn the_runner_of_the_version_the_flows_name_is_used_unless_one_was_picked() {
        let dir = fs::canonicalize(scratch("lite-release")).unwrap();
        let program = put_release(&dir.join("kept"), false, "exit 0");
        let top = program.parent().unwrap().to_owned();
        let ours = put_editor_node(&dir.join("Resources/lite-runner/node"));
        let system = put_node(&dir.join("node"), "22.12.0");
        let runner = Runner::default();
        runner.node_at(ours.clone());
        releases(&runner, Some(program.clone()), || unreachable!());
        let no_checkout = || Err(HostError::new(ErrorKind::NotACheckout, "none"));
        let find = |co, places| runner.find_lite(Ask::Status, co, None, "macos", places);

        // No checkout is needed, and the checkout's own comes after it. Nor is a Node of the
        // computer's: the one that came with the editor is used, also when there is one.
        let co = dir.join("co");
        let built = put_checkout(&co, "exit 0");
        for (co, places) in [
            (no_checkout(), vec![]),
            (Ok(co.clone()), vec![system.clone()]),
        ] {
            let found = find(co, places).unwrap();
            assert_eq!(found.program, program);
            assert!(found.lease.is_none(), "only a start holds it");
            let place = found.lite.unwrap();
            assert_eq!(place.worker, top.join("lite-worker"));
            assert_eq!(place.root, top);
            assert_eq!(place.node, ours);
            assert!(!place.wrangler);
            assert_eq!(found.env, [("PATH".into(), path_with(&ours))]);
            let real = found.real.unwrap();
            assert_eq!(real.from, Origin::Release);
            assert_eq!(real.version, "0123456, engine 3");
            let node = real.uses.iter().find(|u| u.name == "Node").unwrap();
            assert_eq!(node.path, text(&ours));
        }
        // A start holds the version for the run.
        let found = runner
            .find_lite(Ask::Start, no_checkout(), None, "macos", vec![])
            .unwrap();
        assert!(found.lease.is_some());

        // A build for development has no Node of its own, and uses the computer's.
        let dev = Runner::default();
        dev.node_at(dir.join("nowhere"));
        releases(&dev, Some(program.clone()), || unreachable!());
        let found = dev.find_lite(
            Ask::Status,
            no_checkout(),
            None,
            "macos",
            vec![system.clone()],
        );
        assert_eq!(found.unwrap().lite.unwrap().node, system);
        let found = dev.find_lite(Ask::Status, no_checkout(), None, "macos", vec![]);
        assert_eq!(whence(&found), Some(Origin::Release));
        let (_, needs, _) = missing(found);
        assert!(needs[0].what.starts_with("Node 22.12"), "{needs:?}");

        // One the owner picked comes first, with its own checkout's Worker and the computer's Node.
        runner.adopt(&json!({ "runners": { "lite": built } }));
        let found = find(no_checkout(), vec![system.clone()]).unwrap();
        assert_eq!(found.lite.as_ref().unwrap().node, system);
        assert_eq!((&found.program, found.lite.unwrap().root), (&built, co));
        assert_eq!(found.real.unwrap().from, Origin::Picked);
        let found = find(no_checkout(), vec![]);
        assert_eq!(whence(&found), Some(Origin::Picked));
        let (_, needs, _) = missing(found);
        assert!(needs[0].what.starts_with("Node 22.12"), "{needs:?}");
        // When it is no runner, forgetting it goes back to the version the flows name.
        let alone = dir.join("alone").join(PROGRAM);
        put_script(&alone, "exit 0");
        runner.adopt(&json!({ "runners": { "lite": alone } }));
        let gone = find(no_checkout(), vec![system.clone()]);
        assert!(
            matches!(
                &gone,
                Err(Status::Missing {
                    instead: Some(Origin::Release),
                    ..
                })
            ),
            "{gone:?}"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_release_that_brings_wrangler_runs_it_with_the_editors_node() {
        let dir = fs::canonicalize(scratch("lite-wrangler")).unwrap();
        // Paths with spaces, as the app's own and the person's folders have them, each one
        // argument.
        let ours = put_editor_node(&dir.join("Tamma Flow Editor.app/lite-runner/node"));
        let args = |wrangler: bool| {
            let program = put_release(
                &dir.join(format!("app data/kept {wrangler}")),
                wrangler,
                "exit 0",
            );
            let runner = Runner::default();
            runner.node_at(ours.clone());
            releases(&runner, Some(program.clone()), || unreachable!());
            let found = runner
                .find_lite(
                    Ask::Status,
                    Err(HostError::new(ErrorKind::NotACheckout, "none")),
                    None,
                    "macos",
                    vec![],
                )
                .unwrap();
            let place = found.lite.clone().unwrap();
            assert_eq!(place.wrangler, wrangler);
            let files = Files::new().unwrap();
            let dry = json!({ "source": "lite", "mode": "dry-run", "workflow": "p" });
            let args = arguments(&place, &request(dry), None, &files).unwrap();
            let words: Vec<_> = args
                .iter()
                .map(|a| a.to_string_lossy().into_owned())
                .collect();
            (words, runner.tools_needed(&found).is_some())
        };
        // Its own wrangler, on the editor's Node: nothing to get first.
        let (words, tools) = args(true);
        let at = words.iter().position(|w| w == "--node").expect("--node");
        assert_eq!(words[at + 1], text(&ours.join(NODE_FILE)));
        assert!(words[at + 1].contains("Tamma Flow Editor.app"), "{words:?}");
        assert!(!tools);
        // An older release runs `npx wrangler`, which knows no `--node`.
        let (words, _) = args(false);
        assert!(!words.iter().any(|w| w == "--node"), "{words:?}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn without_flows_or_with_a_flows_json_that_cannot_be_read_no_checkout_is_used_in_its_place() {
        let dir = fs::canonicalize(scratch("lite-no-flows")).unwrap();
        let ours = put_editor_node(&dir.join("node"));
        let co = dir.join("co");
        put_checkout(&co, "exit 0");
        let find = |launch: fn() -> Launch| {
            let runner = Runner::default();
            runner.node_at(ours.clone());
            runner.releases_from(std::sync::Arc::new(move |_: &str, _| launch()));
            runner.find_lite(Ask::Status, Ok(co.clone()), None, "macos", vec![])
        };
        // A new install, before the sign-in: no flows, so no version of the runner either.
        let found = find(|| Launch::NoFlows);
        assert_eq!(whence(&found), Some(Origin::Release), "{found:?}");
        assert_eq!(details(&found), None);
        let (why, needs, _) = missing(found);
        assert_eq!(why, "Sign in with GitHub to get the flows.");
        assert!(needs.is_empty(), "{needs:?}");
        // A flows.json that cannot be read: said, with why under Details.
        let found = find(|| Launch::Unreadable {
            why: "there is no flows.json in the flows".into(),
            detail: None,
        });
        assert_eq!(whence(&found), Some(Origin::Release), "{found:?}");
        assert_eq!(
            details(&found).as_deref(),
            Some("There is no flows.json in the flows.")
        );
        let (why, needs, _) = missing(found);
        assert_eq!(why, "The flows' flows.json cannot be read.");
        assert!(needs.is_empty(), "{needs:?}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_kept_runner_is_run_only_once_every_file_of_it_is_checked_and_held() {
        let dir = fs::canonicalize(scratch("lite-unchecked")).unwrap();
        let ran = dir.join("ran");
        let program = put_release(&dir.join("kept"), true, "exit 0");
        let top = program.parent().unwrap().to_owned();
        // A program of the same size, changed on this computer: it notes each time it is run.
        let usage = OPTIONS.join(" ");
        let line = json!({ "schema": SCHEMA, "engine": 3, "type": "error" });
        put_script(
            &program,
            &format!(
                "touch '{}'\n[ $# = 1 ] && {{ echo '{usage}' >&2; echo '{line}'; exit 2; }}\nexit 0",
                ran.display()
            ),
        );
        let runner = Runner::default();
        runner.node_at(put_editor_node(&dir.join("node")));
        let no_checkout = || Err(HostError::new(ErrorKind::NotACheckout, "none"));
        // GitHub's tooling finds it by its names and sizes for a status; every file of it is
        // checked only for a start, which finds it changed.
        let p = program.clone();
        runner.releases_from(std::sync::Arc::new(move |_: &str, ask| match ask {
            Ask::Status => Launch::Kept {
                program: p.clone(),
                lease: None,
            },
            _ => Launch::NotKept,
        }));
        let found = runner.find_lite(Ask::Status, no_checkout(), None, "macos", vec![]);
        assert!(!ran.exists(), "it was run before it was checked");
        assert_eq!(whence(&found), Some(Origin::Release), "{found:?}");
        let (why, ..) = missing(found);
        assert_eq!(why, NOT_KEPT);

        // Checked whole, and held while it is asked its version; let go after.
        let (p, t) = (program.clone(), top.clone());
        runner.releases_from(std::sync::Arc::new(move |_: &str, ask| match ask {
            Ask::Status | Ask::Named => Launch::Kept {
                program: p.clone(),
                lease: None,
            },
            Ask::Start => Launch::Kept {
                program: p.clone(),
                lease: Some(crate::github::tools::Lease::held(&t)),
            },
        }));
        let found = runner.find_lite(Ask::Status, no_checkout(), None, "macos", vec![]);
        assert!(found.is_ok(), "{found:?}");
        assert!(ran.exists());
        assert!(!crate::github::tools::is_held(&top));
        // Its version is known now: the next status runs nothing.
        fs::remove_file(&ran).unwrap();
        runner
            .find_lite(Ask::Status, no_checkout(), None, "macos", vec![])
            .unwrap();
        assert!(!ran.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_runs_version_is_let_go_when_its_runner_crashes_or_the_editor_closes() {
        let dir = fs::canonicalize(scratch("lite-let-go")).unwrap();
        let ours = put_editor_node(&dir.join("node"));
        let held_until_gone = |run_text: &str, name: &str, close: bool| {
            let program = put_release(&dir.join(name), false, run_text);
            let top = program.parent().unwrap().to_owned();
            let runner = Runner::default();
            marks(&runner, &dir.join(name));
            runner.node_at(ours.clone());
            releases(&runner, Some(program), || unreachable!());
            let found = runner
                .find_lite(
                    Ask::Start,
                    Err(HostError::new(ErrorKind::NotACheckout, "none")),
                    None,
                    "macos",
                    vec![],
                )
                .unwrap();
            let run = runner.reserve().unwrap();
            let dry = json!({ "source": "lite", "mode": "dry-run", "workflow": "p" });
            runner.start(run, found, request(dry)).unwrap();
            if close {
                // As the editor does when it closes.
                runner.stop();
            }
            let until = Instant::now() + Duration::from_secs(30);
            while crate::github::tools::is_held(&top) {
                assert!(Instant::now() < until, "{name}: still held");
                std::thread::sleep(Duration::from_millis(20));
            }
        };
        held_until_gone("kill -9 $$", "crashed", false);
        held_until_gone("sleep 30", "closed", true);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn what_getting_the_version_the_flows_name_takes_is_said_plainly() {
        let dir = fs::canonicalize(scratch("lite-get")).unwrap();
        let ours = put_editor_node(&dir.join("node"));
        let co = dir.join("co");
        put_checkout(&co, "exit 0");
        let find = |missing: fn() -> Launch, ask: Ask| {
            let runner = Runner::default();
            runner.node_at(ours.clone());
            releases(&runner, None, missing);
            // A developer folder is not used in its place.
            runner.find_lite(ask, Ok(co.clone()), None, "macos", vec![])
        };
        let said = |found: Result<Found, Status>| {
            assert_eq!(whence(&found), Some(Origin::Release), "{found:?}");
            let details = details(&found);
            let (why, needs, _) = missing(found);
            assert!(needs.is_empty(), "{needs:?}");
            (why, details)
        };

        // Published: how big it is, to download once.
        let found = find(
            || {
                Launch::Get(crate::github::Shown {
                    repository: "sample-org/lite".into(),
                    commit: RELEASED.into(),
                    asset: 8,
                    size: 4_800_000,
                })
            },
            Ask::Status,
        );
        let Err(Status::Missing { get, .. }) = &found else {
            panic!("{found:?}");
        };
        assert_eq!(get.as_ref().map(|g| g.size), Some(4_800_000));
        assert_eq!(
            said(found),
            (
                "This version's runner is downloaded once, then kept on this computer.".into(),
                None
            )
        );

        // No internet, and nothing kept.
        assert_eq!(
            said(find(|| Launch::Offline, Ask::Status)),
            (
                "Lite test runs need the internet once to get this version's runner.".into(),
                None
            )
        );
        // No archive for this computer, as Lite's releases before Windows was built: no error.
        let found = find(
            || Launch::NotAvailable("not available for this version on Windows".into()),
            Ask::Status,
        );
        assert_eq!(
            said(found),
            (
                NOT_AVAILABLE.into(),
                Some("Not available for this version on Windows.".into())
            )
        );
        // Another failure: plainly, with GitHub's words under Details.
        let found = find(
            || Launch::Failed {
                why: "GitHub answered with an error".into(),
                detail: Some("GitHub answered 500".into()),
            },
            Ask::Status,
        );
        assert_eq!(
            said(found),
            (
                "This version's runner could not be downloaded.".into(),
                Some("GitHub answered with an error: GitHub answered 500.".into())
            )
        );
        // A start asks GitHub nothing: what is not kept is refused.
        let e = find(|| unreachable!(), Ask::Start).unwrap_err().refusal();
        assert_eq!(e.kind, ErrorKind::NoRunner);
        assert!(e.message.contains("not on this computer"), "{e}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn the_editors_node_that_is_not_whole_says_to_install_it_again() {
        let dir = fs::canonicalize(scratch("lite-node-broken")).unwrap();
        let program = put_release(&dir.join("kept"), false, "exit 0");
        let system = put_node(&dir.join("system"), "22.12.0");
        let needs = |node: &Path| {
            let runner = Runner::default();
            runner.node_at(node.into());
            releases(&runner, Some(program.clone()), || unreachable!());
            let found = runner.find_lite(
                Ask::Status,
                Ok(dir.clone()),
                None,
                "macos",
                vec![system.clone()],
            );
            not_available(found)
        };
        for (i, part) in node_parts().iter().enumerate() {
            let node = put_editor_node(&dir.join(format!("part-{i}")));
            fs::remove_file(node.join(part)).unwrap();
            let said = needs(&node);
            let name = Path::new(part).file_name().unwrap().to_string_lossy();
            assert!(said[0].contains(&*name), "{part}: {said:?}");
            assert!(said[0].contains("Install the editor again"), "{said:?}");
        }
        let node = put_editor_node(&dir.join("broken"));
        put_script(&node.join(NODE_FILE), "exit 1");
        let said = needs(&node);
        assert!(said[0].contains("does not start"), "{said:?}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_run_holds_its_version_until_it_ends() {
        let dir = fs::canonicalize(scratch("lite-lease")).unwrap();
        let program = put_release(
            &dir.join("kept"),
            false,
            "echo '{\"type\":\"stage.paused\"}'\nread -r order\nexit 0",
        );
        let top = program.parent().unwrap().to_owned();
        let runner = Runner::default();
        marks(&runner, &dir);
        runner.node_at(put_editor_node(&dir.join("node")));
        releases(&runner, Some(program), || unreachable!());
        let found = runner
            .find_lite(
                Ask::Start,
                Err(HostError::new(ErrorKind::NotACheckout, "none")),
                None,
                "macos",
                vec![],
            )
            .unwrap();
        let run = runner.reserve().unwrap();
        let dry = json!({ "source": "lite", "mode": "dry-run", "workflow": "p" });
        runner.start(run, found, request(dry)).unwrap();
        assert!(crate::github::tools::is_held(&top), "held while it runs");
        let (_, code) = follow(&runner, run, &[Order::Abort]);
        assert_eq!(code, Some(0));
        let until = Instant::now() + SOON;
        while crate::github::tools::is_held(&top) {
            assert!(Instant::now() < until, "still held");
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn on_another_system_it_is_unavailable_whatever_is_there() {
        let found =
            Runner::default().find_lite(Ask::Status, Ok("/".into()), None, "freebsd", vec![]);
        assert!(
            matches!(found, Err(Status::Unavailable { .. })),
            "{found:?}"
        );
    }

    /// Reads a run until `seen` says what it waits for has come: all that came, or, when the run
    /// ends or the time is up first, all that came until then.
    #[cfg_attr(not(any(unix, windows)), allow(dead_code))]
    fn until(
        runner: &Runner,
        run: u32,
        seen: impl Fn(&Output) -> bool,
        at_most: Duration,
    ) -> Result<Vec<Output>, Vec<Output>> {
        let end = Instant::now() + at_most;
        let mut all = vec![];
        while Instant::now() < end {
            let got = runner.read(run, Duration::from_millis(200)).unwrap();
            let found = got.iter().any(&seen);
            let over = got.iter().any(|o| matches!(o, Output::Exit { .. }));
            all.extend(got);
            if found {
                return Ok(all);
            }
            if over {
                return Err(all);
            }
        }
        Err(all)
    }

    #[cfg(unix)]
    #[test]
    fn a_run_that_ends_before_what_is_waited_for_is_not_waited_for_any_more() {
        let dir = fs::canonicalize(scratch("lite-until")).unwrap();
        put_checkout(&dir.join("co"), "echo '{\"type\":\"run.started\"}'; exit 1");
        let node = put_node(&dir.join("node"), "22.12.0");
        let runner = Runner::default();
        let found = runner.find_lite(Ask::Status, Ok(dir.join("co")), None, "macos", vec![node]);
        let run = runner.reserve().unwrap();
        let dry = json!({ "source": "lite", "mode": "dry-run", "workflow": "p" });
        runner.start(run, found.unwrap(), request(dry)).unwrap();
        let began = Instant::now();
        let paused = |o: &Output| matches!(o, Output::Line { text } if text.contains("paused"));
        let all = until(&runner, run, paused, Duration::from_secs(60)).unwrap_err();
        assert!(began.elapsed() < Duration::from_secs(30));
        assert!(
            matches!(all.last(), Some(Output::Exit { code: Some(1) })),
            "{all:?}"
        );
        assert!(all
            .iter()
            .any(|o| matches!(o, Output::Line { text } if text.contains("run.started"))));
        let _ = fs::remove_dir_all(&dir);
    }

    /// A folder with the Node of this computer, by a link to it or a copy, and an npx.cmd beside it
    /// that says `npx` or what it is told to.
    #[cfg(windows)]
    fn put_windows_node(dir: &Path, npx: &str) -> Option<PathBuf> {
        let path = std::env::var_os("PATH")?;
        let real = std::env::split_paths(&path)
            .map(|d| d.join(NODE_FILE))
            .find(|f| f.is_file())?;
        fs::create_dir_all(dir).unwrap();
        let node = dir.join(NODE_FILE);
        if fs::hard_link(&real, &node).is_err() {
            fs::copy(&real, &node).unwrap();
        }
        fs::write(dir.join(NPX_FILE), format!("@echo off\r\n{npx}\r\n")).unwrap();
        Some(dir.into())
    }

    #[cfg(windows)]
    #[test]
    fn on_windows_a_node_whose_npx_does_not_work_is_passed_over() {
        let dir = scratch("lite-windows-npx");
        let Some(broken) = put_windows_node(&dir.join("broken"), "exit /b 1") else {
            eprintln!("no Node on the PATH to try with");
            return;
        };
        let good = put_windows_node(&dir.join("good"), "echo 11.0.0").unwrap();
        let ask = |d: &Path| ask_node(d, Duration::from_secs(30));
        let found = node(vec![broken.clone(), good.clone()], ask).unwrap();
        assert_eq!(found, good);
        let need = node(vec![broken], ask).unwrap_err();
        assert!(need.what.contains("npx"), "{}", need.what);
        let _ = fs::remove_dir_all(&dir);
    }

    pub(crate) fn marks(runner: &Runner, dir: &Path) -> PathBuf {
        *runner.marks.lock().unwrap() = Some(dir.join("config/runs"));
        dir.join("config/lite-runner.lock")
    }

    /// Follows a run to its end, giving `orders` at its pauses in turn: its lines and its code.
    #[cfg_attr(not(unix), allow(dead_code))]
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
                .find_lite(
                    Ask::Status,
                    Ok(dir.join("co")),
                    None,
                    "macos",
                    vec![node.clone()],
                )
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

    /// Gets an older release's wrangler as the page does before its first run: starts getting it,
    /// and reads how far it has come until it is there. Whether it was needed.
    #[cfg(any(target_os = "macos", windows))]
    fn get_tools_first(runner: &Runner, found: &Found) -> bool {
        use crate::runner::tools::Progress;
        let Some(need) = runner.tools_needed(found) else {
            return false;
        };
        let began = Instant::now();
        runner.get_tools(found).unwrap();
        let (mut most, mut reads) = (0, 0);
        loop {
            match runner
                .read_tools(Duration::from_secs(1))
                .expect("being got")
            {
                Progress::Getting { done, .. } => (most, reads) = (most.max(done), reads + 1),
                Progress::Ready => break,
                Progress::Failed { details } => panic!("{details}"),
            }
        }
        eprintln!(
            "got the tools first: about {} MB said, {} MB unpacked seen over {reads} reads, in {:.0?}",
            need.bytes / 1_000_000,
            most / 1_000_000,
            began.elapsed()
        );
        assert!(runner.tools_needed(found).is_none());
        true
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

    /// The processes of a run on Windows: the runner, whose command line names files in the folder,
    /// and all it started, by who started whom. What it started has the folder only in its
    /// environment and its working folder, which Windows does not show another program. Each is
    /// known by its number and its start, as a number is used again.
    #[cfg(windows)]
    fn tree(of: &str) -> BTreeSet<(u64, String)> {
        let all = all_processes();
        let mut found: BTreeSet<(u64, String)> = all
            .iter()
            .filter(|p| p["CommandLine"].as_str().is_some_and(|c| c.contains(of)))
            .map(key)
            .collect();
        loop {
            let more: Vec<_> = all
                .iter()
                .filter(|p| {
                    let parent = p["ParentProcessId"].as_u64();
                    found.iter().any(|(pid, _)| Some(*pid) == parent)
                })
                .map(key)
                .filter(|k| !found.contains(k))
                .collect();
            if more.is_empty() {
                return found;
            }
            found.extend(more);
        }
    }

    #[cfg(windows)]
    fn key(p: &serde_json::Value) -> (u64, String) {
        let pid = p["ProcessId"].as_u64().unwrap_or_default();
        (pid, p["CreationDate"].to_string())
    }

    #[cfg(windows)]
    fn all_processes() -> Vec<serde_json::Value> {
        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command"])
            .arg(
                "Get-CimInstance Win32_Process | \
                 Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | \
                 ConvertTo-Json -Compress",
            )
            .output()
            .unwrap();
        serde_json::from_slice(&out.stdout).unwrap()
    }

    #[cfg(windows)]
    fn processes(of: &str) -> usize {
        tree(of).len()
    }

    /// The processes of a run now, to count later how many of them are still there.
    #[cfg(windows)]
    struct Seen(BTreeSet<(u64, String)>);

    #[cfg(windows)]
    impl Seen {
        fn of(of: &str) -> Seen {
            Seen(tree(of))
        }
        fn len(&self) -> usize {
            self.0.len()
        }
        fn left(&self) -> usize {
            let now: BTreeSet<_> = all_processes().iter().map(key).collect();
            self.0.intersection(&now).count()
        }
    }

    #[cfg(target_os = "macos")]
    struct Seen(String, usize);

    #[cfg(target_os = "macos")]
    impl Seen {
        fn of(of: &str) -> Seen {
            Seen(of.into(), processes(of))
        }
        fn len(&self) -> usize {
            self.1
        }
        fn left(&self) -> usize {
            processes(&self.0)
        }
    }

    /// The folders of this process's runs that are still there, a little after their end: a
    /// process that was stopped may hold its files for a moment.
    #[cfg(any(target_os = "macos", windows))]
    fn folders_left(mine: &str) -> usize {
        let count = || {
            let folders = fs::read_dir(std::env::temp_dir()).unwrap().flatten();
            folders
                .filter(|e| e.file_name().to_string_lossy().starts_with(mine))
                .count()
        };
        let until = Instant::now() + Duration::from_secs(5);
        while count() > 0 && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(100));
        }
        count()
    }

    /// The real runner, with a made-up pack and the PATH an app opened from the Finder has (on
    /// Windows, the PATH it has). Either a release's, unpacked as its archive is, which is how the
    /// editor brings it (CI takes the pinned one), or one built in a checkout:
    ///
    /// FLOW_EDITOR_LITE_RELEASE=<an unpacked release, with its Node in node/> [FLOW_EDITOR_LITE_WRANGLER=brings|gets] cargo test --lib real_lite -- --ignored --nocapture
    /// FLOW_EDITOR_LITE_CHECKOUT=<a built tamma-brain> [FLOW_EDITOR_LITE_TARGET=<where>] [FLOW_EDITOR_LITE_NODE=<Node's folder>] cargo test --lib real_lite -- --ignored --nocapture
    #[cfg(any(target_os = "macos", windows))]
    #[test]
    #[ignore = "needs Lite's runner: a release of it, or a tamma-brain checkout with it built"]
    fn the_real_lite_runner_runs_pauses_replays_and_leaves_nothing() {
        let var = |name: &str| std::env::var_os(name).map(PathBuf::from);
        let real = |p: PathBuf| crate::published::plain(&fs::canonicalize(p).unwrap());
        // A release unpacked as GitHub's tooling keeps it, with the Node the installers bring in
        // its folder `node`; or a developer folder.
        let release = var("FLOW_EDITOR_LITE_RELEASE").map(real);
        let co = var("FLOW_EDITOR_LITE_CHECKOUT").map(real);
        assert!(release.is_some() || co.is_some(), "a release or a checkout");
        let target = std::env::var_os("FLOW_EDITOR_LITE_TARGET");
        let dir = real(scratch("lite-real"));
        #[cfg(windows)]
        let mut places = {
            let path = std::env::var_os("PATH").unwrap_or_default();
            windows_node_places(std::env::split_paths(&path).collect(), var)
        };
        #[cfg(not(windows))]
        let mut places = {
            let bare = OsStr::new("/usr/bin:/bin:/usr/sbin:/sbin");
            node_places(Some(bare), var("HOME").as_deref())
        };
        places.extend(var("FLOW_EDITOR_LITE_NODE"));
        let pack = include_str!(
            "../../../../../packages/source-lite/fixtures/packs/sample-pack/pack-1.1.1.json"
        );
        let mine = format!("tamma-flow-editor-run-{}-", std::process::id());
        let first = std::sync::atomic::AtomicBool::new(true);
        let begin = |ask: serde_json::Value, recording: Option<String>| {
            let runner = Runner::default();
            marks(&runner, &dir);
            if let Some(top) = &release {
                runner.node_at(top.join("node"));
                let program = top.join(format!("{PROGRAM}{}", std::env::consts::EXE_SUFFIX));
                runner.releases_from(std::sync::Arc::new(move |_: &str, _| Launch::Kept {
                    program: program.clone(),
                    lease: None,
                }));
            }
            let co = co
                .clone()
                .ok_or(HostError::new(ErrorKind::NotACheckout, "none"));
            let found = runner
                .find_lite(
                    Ask::Start,
                    co,
                    target.clone(),
                    std::env::consts::OS,
                    places.clone(),
                )
                .unwrap_or_else(|s| panic!("{s:?}"));
            let from = found.real.as_ref().unwrap().from;
            assert_eq!(from == Origin::Release, release.is_some());
            // The Node that came with the editor, and no other. A release that brings its
            // wrangler runs it on that Node, with nothing for npm to get first; an older one's
            // wrangler is got first, as the page does, once. CI says which kind it runs, and on
            // its new machine an older one's first run needs them.
            if let Some(top) = &release {
                let place = found.lite.as_ref().unwrap();
                assert_eq!(place.node, top.join("node"));
                assert_eq!(place.wrangler, top.join(WRANGLER).is_file());
                let kind = std::env::var("FLOW_EDITOR_LITE_WRANGLER").ok();
                if let Some(kind) = &kind {
                    assert_eq!(place.wrangler, kind == "brings", "{kind}");
                }
                if place.wrangler {
                    assert!(runner.tools_needed(&found).is_none());
                } else {
                    let got = get_tools_first(&runner, &found);
                    let was_first = first.swap(false, std::sync::atomic::Ordering::SeqCst);
                    let new_machine = std::env::var_os("CI").is_some();
                    if was_first && new_machine && kind.as_deref() == Some("gets") {
                        assert!(
                            got,
                            "an older release's first run on a new machine gets them"
                        );
                    }
                }
            }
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
        assert_eq!((code, ran.len()), (Some(0), 6), "{dry:?}");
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
        // editor stops both. On Windows the system does that as the editor ends.
        #[cfg(unix)]
        {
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
        }

        // Stopped by force at a pause: it is over once its gateway is gone too.
        let (runner, run) = begin(json!({ "mode": "dry-run", "step": true }), None);
        let paused = |o: &Output| matches!(o, Output::Line { text } if text.contains("paused"));
        if let Err(all) = until(&runner, run, paused, Duration::from_secs(150)) {
            panic!("it never paused: {all:?}");
        }
        let seen = Seen::of(&mine);
        let there = seen.len();
        let began = Instant::now();
        runner.stop_run(run).unwrap();
        let left = seen.left();
        eprintln!(
            "stopped at a pause: {there} processes, then {left}, in {:.1} s",
            began.elapsed().as_secs_f32()
        );
        assert!(there > 2 && left == 0);
        drop(runner);
        assert_eq!(folders_left(&mine), 0);
        let _ = fs::remove_dir_all(&dir);
    }
}
