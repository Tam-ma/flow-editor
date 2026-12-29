//! A flows repository, its checkout and a stand-in for GitHub, all in one temporary folder.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(unix)]
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tamma_flow_editor_lib::flows::HostError;
use tamma_flow_editor_lib::publish::{
    review::Answers,
    tools::{Finder, Need, Tool},
    Chosen, Plan, Publisher, Request, Setup, State, Target,
};

/// Starts a publish under a number of its own, as the window makes one, and gives that.
pub fn starts(
    publisher: &Publisher,
    setup: Setup,
    request: Request,
) -> Result<&'static str, HostError> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let id: &str = Box::leak(NEXT.fetch_add(1, Ordering::Relaxed).to_string().into());
    let turn = publisher.turn();
    publisher.start(id, turn, setup, request).map(|()| id)
}

/// What `work` gives, which it has to within a time: what waits for a pipe waits for good.
pub fn soon<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> T {
    let (tell, told) = std::sync::mpsc::channel();
    std::thread::spawn(move || tell.send(work()));
    told.recv_timeout(Duration::from_secs(20)).unwrap()
}

/// The note of a publish that says this, as the app writes it.
pub fn summed(kept: Value) -> Value {
    json!({ "format": 1, "sha256": sha256(kept.to_string().as_bytes()), "kept": kept })
}

pub fn sha256(text: &[u8]) -> String {
    use sha2::Digest;
    let hash = sha2::Sha256::digest(text);
    hash.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(unix)]
pub fn pipe(at: &Path) {
    let made = Command::new("mkfifo").arg(at).status();
    assert!(made.unwrap().success());
}

pub struct World {
    pub dir: PathBuf,
    pub publisher: Publisher,
    pub python: Tool,
}

impl Drop for World {
    fn drop(&mut self) {
        self.publisher.stop(Duration::from_secs(10));
        let forbidden = fs::read_to_string(self.gh("forbidden"));
        let _ = fs::remove_dir_all(&self.dir);
        if !std::thread::panicking() {
            assert!(forbidden.is_err(), "{forbidden:?}");
        }
    }
}

pub fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false"])
        .args([
            "-c",
            "user.name=Seed",
            "-c",
            "user.email=seed@example.invalid",
        ])
        .args(args)
        .current_dir(dir)
        .env_remove("XDG_CONFIG_HOME")
        .env("BY_THE_TEST", "1")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap().trim().to_owned()
}

pub fn text(id: &str, version: &str, says: &str) -> String {
    format!("{{\"id\":\"{id}\",\"version\":\"{version}\",\"title\":\"{says}\"}}\n")
}

/// The person's own git settings, which the worlds here share: each adds one that sends its pushes
/// somewhere else. None of them may count in a publish. Windows has no folder of its own for them.
#[cfg(unix)]
fn poison(world: &Path) {
    use std::os::unix::fs::PermissionsExt;
    static SETTINGS: Mutex<String> = Mutex::new(String::new());
    let dir =
        std::env::temp_dir().join(format!("flow-editor-publish-config-{}", std::process::id()));
    let mut settings = SETTINGS.lock().unwrap();
    if settings.is_empty() {
        fs::create_dir_all(dir.join("git")).unwrap();
        fs::create_dir_all(dir.join("hooks")).unwrap();
        // Says in the folder it runs in, and beside it, that it ran.
        let hook = dir.join("hooks/post-checkout");
        let ran = dir.join("hook-ran");
        fs::write(&hook, format!("#!/bin/sh\necho x >> '{}'\n", ran.display())).unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        settings.push_str(&format!(
            "[core]\n\thooksPath = {}\n[author]\n\tname = Nobody Asked\n",
            dir.join("hooks").display()
        ));
        std::env::set_var("XDG_CONFIG_HOME", &dir);
    }
    let hub = world.join("hub/Tam-ma/flows.git");
    settings.push_str(&format!(
        "[url \"{}\"]\n\tpushInsteadOf = {}\n",
        world.join("elsewhere.git").display(),
        hub.display()
    ));
    let next = dir.join("git/next");
    fs::write(&next, &*settings).unwrap();
    fs::rename(next, dir.join("git/config")).unwrap();
}

/// Where the person's Codex keeps its files, when they said so.
pub static OWN: std::sync::OnceLock<Option<std::ffi::OsString>> = std::sync::OnceLock::new();

/// Where Codex keeps its own files, for all worlds here: not where the person's are.
pub fn codex_home() -> PathBuf {
    static MADE: std::sync::Once = std::sync::Once::new();
    let dir =
        std::env::temp_dir().join(format!("flow-editor-publish-codex-{}", std::process::id()));
    MADE.call_once(|| {
        let _ = OWN.set(std::env::var_os("CODEX_HOME"));
        fs::create_dir_all(&dir).unwrap();
        std::env::set_var("CODEX_HOME", &dir);
    });
    dir
}

#[cfg(unix)]
pub fn hook_ran() -> bool {
    std::env::temp_dir()
        .join(format!(
            "flow-editor-publish-config-{}/hook-ran",
            std::process::id()
        ))
        .exists()
}

/// What GitHub refuses and notes when it is not a test that does it: all but a new branch.
const REFUSES: &str = r#"[ -n "$BY_THE_TEST" ] && exit 0
case "$1 $2" in "refs/heads/flow/"*" 0000000000000000000000000000000000000000") exit 0 ;; esac
echo "git: $*" >> ../../../gh/forbidden
exit 1"#;

/// Git, which notes in `calls` what it is asked for over the network, next to what `gh` is.
const GIT: &str = r#"
import json, os, subprocess, sys, time
from pathlib import Path
home, git, args = Path(sys.argv[1]), sys.argv[2], sys.argv[3:]
if any(a in ("push", "fetch", "ls-remote") for a in args):
    with (home / "calls").open("a", encoding="utf-8") as f:
        f.write(json.dumps(["git", *args]) + "\n")
    while (home / "pause").exists() and (home / "pause").read_text("utf-8").strip() in args:
        (home / "paused").touch()
        time.sleep(0.01)
    # Somebody else sends the very same just before.
    if "push" in args and (home / "twice").exists():
        subprocess.run([git, *args], capture_output=True)
    # It works, and what git says of it arrives otherwise.
    if "push" in args and (home / "push-says").exists():
        subprocess.run([git, *args], capture_output=True)
        sys.stdout.write((home / "push-says").read_text("utf-8").replace("TO", args[-1]))
        sys.exit(0)
# The time of every commit.
if (home / "date").exists():
    date = (home / "date").read_text("utf-8")
    os.environ.update(GIT_AUTHOR_DATE=date, GIT_COMMITTER_DATE=date)
sys.exit(subprocess.run([git, *args]).returncode)
"#;

pub const BRANCH: &str = "flow/lite-sample-pack-1.1.0";
pub const FILE: &str = "lite/sample-pack/1.1.0.json";

impl World {
    /// The flows repository with one published pack, its checkout with the next version of it,
    /// and a checkout of the product.
    pub fn new(name: &str) -> World {
        Self::with(name, "fine")
    }

    pub fn with(name: &str, says: &str) -> World {
        let dir =
            std::env::temp_dir().join(format!("flow-editor-publish-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("gh")).unwrap();
        let dir = fs::canonicalize(&dir).unwrap();
        #[cfg(windows)]
        let dir = PathBuf::from(dir.to_string_lossy().trim_start_matches(r"\\?\"));
        let ask = |t: &Tool, args: &[&str]| {
            let out = Command::new(&t.program)
                .args(&t.first)
                .args(args)
                .output()
                .ok()?;
            out.status
                .success()
                .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
        };
        let found = Finder::system().find(&[Need::Python], &ask);
        #[cfg(unix)]
        poison(&dir);
        codex_home();
        let w = World {
            python: found
                .expect("the tests need Python")
                .get(Need::Python)
                .clone(),
            dir,
            publisher: Publisher::default(),
        };
        let seed = w.dir.join("seed");
        fs::create_dir_all(seed.join("tools")).unwrap();
        git(&w.dir, &["init", "-q", "-b", "main", "seed"]);
        // A commit of the product, for its released version and the next.
        w.put("seed", "README.md", "a product");
        git(&seed, &["add", "-A"]);
        git(&seed, &["commit", "-q", "-m", "released"]);
        let released = git(&seed, &["rev-parse", "HEAD"]);
        let layout = json!({ "layout_version": 1, "sources": {
            "shared": { "path": "shared", "tooling": null },
            "local": { "path": "local", "tooling": null },
            "brain": { "path": "brain", "tooling": { "repository": "Tam-ma/tamma", "released": released } },
            "lite": { "path": "lite", "tooling": { "repository": "Tam-ma/tamma-brain", "released": released } },
        }});
        w.put("seed", "flows.json", &layout.to_string());
        w.put("seed", ".gitignore", ".flow-editor/\n");
        w.put("seed", ".gitattributes", "* -text\n");
        w.put("seed", "tools/check.py", include_str!("check.py"));
        w.put(
            "seed",
            "lite/sample-pack/1.0.0.json",
            &text("sample-pack", "1.0.0", "first"),
        );
        git(&seed, &["add", "-A"]);
        git(&seed, &["commit", "-q", "-m", "first"]);
        let hub = w.dir.join("hub").join("Tam-ma");
        fs::create_dir_all(&hub).unwrap();
        for repo in ["flows.git", "tamma-brain.git"] {
            git(&hub, &["clone", "-q", "--bare", "../../seed", repo]);
        }
        w.hook("update", REFUSES);
        git(&w.dir, &["clone", "-q", "--bare", "seed", "elsewhere.git"]);
        let from = hub.join("flows.git");
        git(&w.dir, &["clone", "-q", from.to_str().unwrap(), "checkout"]);
        let checkout = w.checkout();
        git(&checkout, &["config", "user.name", "Some One"]);
        git(&checkout, &["config", "author.name", "Some One"]);
        git(
            &checkout,
            &["config", "user.email", "some.one@example.invalid"],
        );
        w.put("checkout", FILE, &text("sample-pack", "1.1.0", says));
        // The person's own work, on a branch of their own.
        git(&checkout, &["checkout", "-q", "-b", "mine"]);
        w.put("checkout", "staged.txt", "staged");
        git(&checkout, &["add", "staged.txt"]);
        w.put("checkout", ".gitignore", ".flow-editor/\nchanged\n");
        // Nothing is published without a place for its note.
        w.noted(&w.publisher);
        w
    }

    pub fn put(&self, repo: &str, file: &str, text: &str) {
        let path = self.dir.join(repo).join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    pub fn checkout(&self) -> PathBuf {
        self.dir.join("checkout")
    }

    pub fn gh(&self, file: &str) -> PathBuf {
        self.dir.join("gh").join(file)
    }

    pub fn hub(&self, args: &[&str]) -> String {
        git(&self.dir.join("hub/Tam-ma/flows.git"), args)
    }

    /// Somebody else's commit on main.
    pub fn push(&self, file: &str, text: &str) {
        let seed = self.dir.join("seed");
        self.put("seed", file, text);
        let main = "+refs/heads/main:refs/remotes/hub/main";
        git(&seed, &["fetch", "-q", "../hub/Tam-ma/flows.git", main]);
        git(&seed, &["reset", "-q", "--soft", "refs/remotes/hub/main"]);
        git(&seed, &["add", "-A"]);
        git(&seed, &["commit", "-q", "-m", file]);
        git(&seed, &["push", "-q", "../hub/Tam-ma/flows.git", "main"]);
    }

    pub fn branches(&self) -> String {
        self.hub(&["for-each-ref", "--format=%(refname:short)"])
    }

    /// Everything of the person's checkout that a publish must leave alone.
    pub fn mine(&self) -> Vec<String> {
        let c = self.checkout();
        [
            vec!["rev-parse", "HEAD"],
            vec!["symbolic-ref", "HEAD"],
            vec!["for-each-ref"],
            vec!["status", "--porcelain=v2", "--untracked-files=all"],
            vec!["ls-files", "-s"],
            vec!["config", "--local", "--list"],
        ]
        .iter()
        .map(|args| git(&c, args))
        .collect()
    }

    pub fn setup(&self) -> Setup {
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/publish/fake_gh.py");
        let mut gh = self.python.clone();
        gh.first.extend([script.into(), self.gh("").into()]);
        let mut finder = Finder::system();
        let agent = |kind: &str| {
            let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/publish/fake_agent.py");
            let mut tool = self.python.clone();
            tool.first
                .extend([script.into(), self.gh("").into(), kind.into()]);
            tool
        };
        finder.given = HashMap::from([
            (Need::Gh, gh),
            (Need::Python, self.python.clone()),
            // The stand-ins need none of these.
            (Need::Node, self.python.clone()),
            (Need::Cargo, self.python.clone()),
            // No test may ask the real ones.
            (Need::Claude, agent("claude")),
            (Need::Codex, agent("codex")),
        ]);
        Setup {
            target: Target::at(self.dir.join("hub").to_str().unwrap()),
            finder,
            flows: self.checkout(),
            network: Duration::from_secs(60),
            auth: Default::default(),
        }
    }

    /// The same, with every call of git over the network noted as well.
    pub fn watched(&self) -> Setup {
        let mut setup = self.setup();
        let real = Finder::system()
            .find(&[Need::Git], &|_, _| Some("git version 2.50.0".into()))
            .unwrap();
        let mut git = self.python.clone();
        let program = real.get(Need::Git).program.clone();
        git.first
            .extend(["-c".into(), GIT.into(), self.gh("").into(), program.into()]);
        setup.finder.given.insert(Need::Git, git);
        setup
    }

    pub fn chosen(&self, file: &str, note: &str) -> Chosen {
        let parts: Vec<&str> = file.split('/').collect();
        Chosen {
            file: file.into(),
            id: parts[1].into(),
            version: parts[2].trim_end_matches(".json").into(),
            text: fs::read_to_string(self.checkout().join(file)).unwrap(),
            note: note.into(),
            changes: vec![],
        }
    }

    pub fn request(&self) -> Request {
        Request {
            summary: "a better card".into(),
            flows: vec![self.chosen(FILE, "The card says more.\n\nIt is longer too.")],
            agent: Some("claude".into()),
            reference: vec![],
        }
    }

    pub fn start(&self) -> &'static str {
        self.start_with(self.setup())
    }

    /// Another publish may ask GitHub again.
    pub fn start_with(&self, setup: Setup) -> &'static str {
        let _ = fs::remove_file(self.gh("opened"));
        starts(&self.publisher, setup, self.request()).unwrap()
    }

    /// Waits until there is nothing left for the job to do by itself.
    pub fn rest(&self, job: &str) -> State {
        self.until(job, |s| !matches!(s, State::Working { .. }))
    }

    pub fn until(&self, job: &str, good: impl Fn(&State) -> bool) -> State {
        self.within(Duration::from_secs(60), job, good)
    }

    pub fn within(&self, at_most: Duration, job: &str, good: impl Fn(&State) -> bool) -> State {
        let end = Instant::now() + at_most;
        loop {
            let now = self.publisher.read(job).unwrap();
            if good(&now) {
                return now;
            }
            assert!(Instant::now() < end, "{now:?}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Publishes as far as the question.
    pub fn asked(&self) -> (&'static str, Plan) {
        let job = self.start();
        (job, self.plan(job))
    }

    /// The question after the one with this number.
    pub fn next(&self, job: &str, ask: u32) -> Plan {
        let new = |s: &State| matches!(s, State::Confirm { plan } if plan.ask != ask);
        match self.until(job, |s| new(s) || matches!(s, State::Failed { .. })) {
            State::Confirm { plan } => *plan,
            other => panic!("{other:?}"),
        }
    }

    pub fn plan(&self, job: &str) -> Plan {
        match self.rest(job) {
            State::Confirm { plan } => *plan,
            other => panic!("{other:?}"),
        }
    }

    /// Says yes, and waits for the end or another question.
    pub fn yes(&self, job: &str, plan: &Plan) -> State {
        self.publisher
            .confirm(job, plan.ask, Answers::default())
            .unwrap();
        self.until(job, |s| match s {
            State::Working { .. } => false,
            State::Confirm { plan: p } => p.ask != plan.ask,
            _ => true,
        })
    }

    /// Publishes as far as the question, and says yes.
    pub fn confirmed(&self) -> State {
        let (job, plan) = self.asked();
        self.yes(job, &plan)
    }

    /// A program GitHub runs when it gets a push, as `hub` has it.
    pub fn hook(&self, name: &str, script: &str) {
        let file = self.dir.join("hub/Tam-ma/flows.git/hooks").join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, format!("#!/bin/sh\n{script}\n")).unwrap();
        #[cfg(unix)]
        fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    }

    /// Keeps a note of what is under way from now on, as the app does.
    pub fn noted(&self, publisher: &Publisher) {
        publisher.watch(self.dir.join("data"));
    }

    /// The folder of the notes, part by part: Windows shows a path with its own sign between them.
    pub fn unfinished(&self) -> PathBuf {
        self.dir.join("data").join("unfinished")
    }

    /// The note of a publish that was left.
    pub fn left(&self, commit: &str) -> PathBuf {
        self.unfinished().join(format!("{commit}.json"))
    }

    /// Another editor on the same computer, with what is on the disk.
    pub fn beside(&self) -> World {
        let next = World {
            publisher: Publisher::default(),
            dir: self.dir.clone(),
            python: self.python.clone(),
        };
        next.noted(&next.publisher);
        next
    }

    /// The editor starts again.
    pub fn restarted(&self) -> World {
        self.publisher.stop(Duration::from_secs(10));
        self.beside()
    }

    /// Waits until a stand-in stands still, as `pause` asks of it.
    pub fn paused(&self) {
        let end = Instant::now() + Duration::from_secs(30);
        while !self.gh("paused").exists() {
            assert!(Instant::now() < end);
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// Each call of `gh`, and of git when it is watched.
    pub fn calls(&self) -> Vec<String> {
        let all = fs::read_to_string(self.gh("calls")).unwrap_or_default();
        all.lines().map(str::to_owned).collect()
    }

    pub fn fails(&self) -> (String, State) {
        let state = self.rest(self.start());
        let State::Failed { message, .. } = &state else {
            panic!("{state:?}");
        };
        assert_eq!(self.branches(), "main");
        assert!(!self.gh("opened").exists());
        (message.clone(), state)
    }

    pub fn opened(&self) -> Value {
        serde_json::from_str(&fs::read_to_string(self.gh("opened")).unwrap()).unwrap()
    }
}
