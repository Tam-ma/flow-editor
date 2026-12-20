//! Publishing, from the files in a checkout to a pull request. GitHub is a folder with bare
//! repositories here, and `gh` and the flows repository's check are the stand-ins in `publish/`:
//! nothing leaves this computer.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
#[cfg(unix)]
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tamma_flow_editor_lib::flows::ErrorKind;
use tamma_flow_editor_lib::publish::{
    tools::{Finder, Need, Tool},
    Chosen, Finish, Plan, Publisher, Request, Setup, State, Target,
};

struct World {
    dir: PathBuf,
    publisher: Publisher,
    python: Tool,
}

impl Drop for World {
    fn drop(&mut self) {
        self.publisher.stop(Duration::from_secs(10));
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn git(dir: &Path, args: &[&str]) -> String {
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
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap().trim().to_owned()
}

fn text(id: &str, version: &str, says: &str) -> String {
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

#[cfg(unix)]
fn hook_ran() -> bool {
    std::env::temp_dir()
        .join(format!(
            "flow-editor-publish-config-{}/hook-ran",
            std::process::id()
        ))
        .exists()
}

const BRANCH: &str = "flow/lite-sample-pack-1.1.0";
const FILE: &str = "lite/sample-pack/1.1.0.json";

impl World {
    /// The flows repository with one published pack, its checkout with the next version of it,
    /// and a checkout of the product.
    fn new(name: &str) -> World {
        Self::with(name, "fine")
    }

    fn with(name: &str, says: &str) -> World {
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
        w.put("seed", "tools/check.py", include_str!("publish/check.py"));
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
        w
    }

    fn put(&self, repo: &str, file: &str, text: &str) {
        let path = self.dir.join(repo).join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn checkout(&self) -> PathBuf {
        self.dir.join("checkout")
    }

    fn gh(&self, file: &str) -> PathBuf {
        self.dir.join("gh").join(file)
    }

    fn hub(&self, args: &[&str]) -> String {
        git(&self.dir.join("hub/Tam-ma/flows.git"), args)
    }

    fn branches(&self) -> String {
        self.hub(&["for-each-ref", "--format=%(refname:short)"])
    }

    /// Everything of the person's checkout that a publish must leave alone.
    fn mine(&self) -> Vec<String> {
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

    fn setup(&self) -> Setup {
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/publish/fake_gh.py");
        let mut gh = self.python.clone();
        gh.first.extend([script.into(), self.gh("").into()]);
        let mut finder = Finder::system();
        finder.given = HashMap::from([
            (Need::Gh, gh),
            (Need::Python, self.python.clone()),
            // The stand-ins need none of these.
            (Need::Node, self.python.clone()),
            (Need::Cargo, self.python.clone()),
        ]);
        Setup {
            target: Target::at(self.dir.join("hub").to_str().unwrap()),
            finder,
            flows: self.checkout(),
            network: Duration::from_secs(60),
        }
    }

    fn chosen(&self, file: &str, note: &str) -> Chosen {
        let parts: Vec<&str> = file.split('/').collect();
        Chosen {
            file: file.into(),
            id: parts[1].into(),
            version: parts[2].trim_end_matches(".json").into(),
            text: fs::read_to_string(self.checkout().join(file)).unwrap(),
            note: note.into(),
        }
    }

    fn request(&self) -> Request {
        Request {
            summary: "a better card".into(),
            flows: vec![self.chosen(FILE, "The card says more.\n\nIt is longer too.")],
        }
    }

    fn start(&self) -> u32 {
        self.publisher.start(self.setup(), self.request()).unwrap()
    }

    /// Waits until there is nothing left for the job to do by itself.
    fn rest(&self, job: u32) -> State {
        self.until(job, |s| !matches!(s, State::Working { .. }))
    }

    fn until(&self, job: u32, good: impl Fn(&State) -> bool) -> State {
        let end = Instant::now() + Duration::from_secs(60);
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
    fn asked(&self) -> (u32, Plan) {
        let job = self.start();
        (job, self.plan(job))
    }

    fn plan(&self, job: u32) -> Plan {
        match self.rest(job) {
            State::Confirm { plan } => plan,
            other => panic!("{other:?}"),
        }
    }

    /// Says yes, and waits for the end or another question.
    fn yes(&self, job: u32, plan: &Plan) -> State {
        self.publisher.confirm(job, plan.ask).unwrap();
        self.until(job, |s| match s {
            State::Working { .. } => false,
            State::Confirm { plan: p } => p.ask != plan.ask,
            _ => true,
        })
    }

    /// Publishes as far as the question, and says yes.
    fn confirmed(&self) -> State {
        let (job, plan) = self.asked();
        self.yes(job, &plan)
    }

    /// A program GitHub runs when it gets a push, as `hub` has it.
    fn hook(&self, name: &str, script: &str) {
        let file = self.dir.join("hub/Tam-ma/flows.git/hooks").join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, format!("#!/bin/sh\n{script}\n")).unwrap();
        #[cfg(unix)]
        fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    }

    /// Keeps a note of what is under way from now on, as the app does.
    fn noted(&self, publisher: &Publisher) {
        publisher.watch(self.dir.join("data"));
    }

    fn fails(&self) -> (String, State) {
        let state = self.rest(self.start());
        let State::Failed { message, .. } = &state else {
            panic!("{state:?}");
        };
        assert_eq!(self.branches(), "main");
        assert!(!self.gh("opened").exists());
        (message.clone(), state)
    }

    fn opened(&self) -> Value {
        serde_json::from_str(&fs::read_to_string(self.gh("opened")).unwrap()).unwrap()
    }
}

#[test]
fn opens_a_pull_request_with_the_chosen_file_and_leaves_the_checkout_alone() {
    let w = World::new("opens");
    let before = w.mine();
    let job = w.start();
    let state = w.rest(job);
    let State::Confirm { plan } = &state else {
        panic!("{state:?}");
    };
    assert_eq!(
        (&*plan.account, &*plan.repository),
        ("someone", "Tam-ma/flows")
    );
    assert_eq!(plan.author, "Some One <some.one@example.invalid>");
    assert_eq!(plan.branch, BRANCH);
    assert_eq!(plan.title, "lite/sample-pack@1.1.0: a better card");
    assert!(plan
        .body
        .starts_with("The card says more.\n\nIt is longer too.\n"));
    assert_eq!(plan.files, [FILE]);
    let checked: Vec<_> = plan
        .checks
        .iter()
        .map(|c| (&*c.product, &*c.commit))
        .collect();
    let of = |rev: &str| {
        git(
            &w.dir.join("hub/Tam-ma/tamma-brain.git"),
            &["rev-parse", rev],
        )
    };
    assert_eq!(
        checked,
        [("released", &*of("main^")), ("main", &*of("main"))]
    );
    assert_eq!(
        (plan.others.len(), plan.pushed, &plan.was),
        (0, false, &None)
    );
    // Nothing is sent before the person has said yes, and to this very commit.
    assert_eq!(w.branches(), "main");
    assert!(w.publisher.confirm(job, plan.ask + 1).is_err());
    w.publisher.confirm(job, plan.ask).unwrap();
    let state = w.until(job, |s| {
        matches!(s, State::Opened { .. } | State::Failed { .. })
    });
    let State::Opened { pull, already } = state else {
        panic!("{state:?}");
    };
    assert_eq!((pull.number, already), (7, false));

    assert_eq!(w.hub(&["rev-parse", BRANCH]), plan.commit);
    let changed = w.hub(&["diff", "--name-status", "main", BRANCH]);
    assert_eq!(changed, format!("A\t{FILE}"));
    let there = w.hub(&["show", &format!("{BRANCH}:{FILE}")]);
    assert_eq!(there, text("sample-pack", "1.1.0", "fine").trim());
    let by = w.hub(&["log", "-1", "--format=%an <%ae>|%s", BRANCH]);
    assert_eq!(by, format!("{}|{}", plan.author, plan.title));
    let by = w.hub(&["log", "-1", "--format=%cn <%ce>", BRANCH]);
    assert_eq!(by, plan.author);
    // The person's own settings sent nothing elsewhere, and ran nothing.
    let elsewhere = git(&w.dir.join("elsewhere.git"), &["branch", "--list"]);
    assert_eq!(elsewhere, "* main");
    #[cfg(unix)]
    assert!(!hook_ran());
    assert_eq!(
        w.opened(),
        json!({ "title": plan.title, "body": plan.body, "head": BRANCH, "base": "main" })
    );
    assert_eq!(w.mine(), before);
    assert!(!plan.folder.exists(), "the folder of the job is gone");
}

#[test]
fn puts_several_flows_in_one_pull_request_named_for_the_first() {
    let w = World::new("several");
    let other = "lite/other-pack/1.0.0.json";
    w.put("checkout", other, &text("other-pack", "1.0.0", "fine"));
    let mut request = w.request();
    request.flows.push(w.chosen(other, "Calls the new card."));
    let job = w.publisher.start(w.setup(), request).unwrap();
    let State::Confirm { plan } = w.rest(job) else {
        panic!();
    };
    assert_eq!(plan.branch, BRANCH);
    assert!(plan.title.starts_with("lite/sample-pack@1.1.0: "));
    assert_eq!(plan.files, [FILE, other]);
    let at = |s: &str| {
        plan.body
            .find(s)
            .unwrap_or_else(|| panic!("{s}: {}", plan.body))
    };
    assert_eq!(at("The card says more."), 0);
    assert!(at(FILE) < at(other) && at(other) < at("Calls the new card."));
}

#[test]
fn stops_at_what_the_check_says_and_names_it() {
    for (says, message) in [
        ("REFUSE", "the check found 1 problem"),
        ("PRODUCT", "failed"),
        ("PARTIAL", "did not run everything"),
        ("EXTRA", "extra.txt"),
        ("OTHERCOMMIT", "another commit"),
    ] {
        let w = World::with(&format!("check-{says}"), says);
        let (said, state) = w.fails();
        assert!(said.contains(message), "{says}: {said}");
        let State::Failed { report, log, .. } = state else {
            panic!();
        };
        let report = report.unwrap_or_default();
        assert!(!log.is_empty() || says == "EXTRA");
        let shown = format!("{report:?} {log:?}");
        assert!(!shown.contains("hunter2"), "{shown}");
        if says == "REFUSE" {
            assert_eq!(report.problems, [format!("{FILE}: refused, on purpose")]);
        }
        if says == "PRODUCT" {
            assert_eq!(report.checks[0].status, "failed");
        }
    }
}

#[test]
fn refuses_a_version_that_main_has_or_gets_meanwhile() {
    let w = World::new("published");
    let publish = |says: &str| {
        w.put("seed", FILE, &text("sample-pack", "1.1.0", says));
        git(&w.dir.join("seed"), &["add", "-A"]);
        git(&w.dir.join("seed"), &["commit", "-q", "-m", "another"]);
        git(
            &w.dir.join("seed"),
            &["push", "-q", "../hub/Tam-ma/flows.git", "main"],
        );
    };
    let job = w.start();
    let State::Confirm { plan } = w.rest(job) else {
        panic!();
    };
    publish("theirs");
    w.publisher.confirm(job, plan.ask).unwrap();
    let state = w.until(job, |s| {
        matches!(s, State::Failed { .. } | State::Opened { .. })
    });
    let State::Failed { message, .. } = state else {
        panic!("{state:?}");
    };
    assert!(message.contains("is already on main"), "{message}");
    assert_eq!(w.branches(), "main");
    // The checkout has not fetched, and does not know.
    assert!(w.fails().0.contains("is already on main"));
}

#[test]
fn checks_and_asks_again_when_main_moved() {
    let w = World::new("moved");
    let job = w.start();
    let State::Confirm { plan } = w.rest(job) else {
        panic!();
    };
    let seed = w.dir.join("seed");
    w.put("seed", "README.md", "more");
    git(&seed, &["add", "-A"]);
    git(&seed, &["commit", "-q", "-m", "more"]);
    git(&seed, &["push", "-q", "../hub/Tam-ma/flows.git", "main"]);
    w.publisher.confirm(job, plan.ask).unwrap();
    let state = w.until(
        job,
        |s| matches!(s, State::Confirm { plan: p } if p.commit != plan.commit),
    );
    let State::Confirm { plan: again } = state else {
        panic!();
    };
    assert!(again.moved && !plan.moved);
    assert_eq!(w.branches(), "main");
    // The old yes was for another commit.
    assert!(w.publisher.confirm(job, plan.ask).is_err());
    w.publisher.confirm(job, again.ask).unwrap();
    w.until(job, |s| matches!(s, State::Opened { .. }));
    assert_eq!(
        w.hub(&["rev-parse", &format!("{BRANCH}^")]),
        w.hub(&["rev-parse", "main"])
    );
}

#[test]
fn a_cancel_stops_everything_and_leaves_nothing() {
    let w = World::with("cancel", "SLOW");
    let before = w.mine();
    let job = w.start();
    // The check has started something of its own.
    let state = w.until(
        job,
        |s| matches!(s, State::Working { said: Some(said), .. } if said.contains("checks of lite")),
    );
    assert!(
        !serde_json::to_string(&state).unwrap().contains("TOKEN"),
        "{state:?}"
    );
    let e = w.publisher.start(w.setup(), w.request()).unwrap_err();
    assert_eq!(e.kind, ErrorKind::Busy);
    let start = Instant::now();
    w.publisher.cancel(job).unwrap();
    w.until(job, |s| matches!(s, State::Cancelled));
    assert!(start.elapsed() < Duration::from_secs(20));
    assert_eq!((w.branches(), w.mine()), ("main".into(), before));
    // The next may start at once.
    w.put("checkout", FILE, &text("sample-pack", "1.1.0", "fine"));
    let job = w.start();
    let State::Confirm { plan } = w.rest(job) else {
        panic!();
    };
    w.publisher.cancel(job).unwrap();
    w.until(job, |s| matches!(s, State::Cancelled));
    assert!(!plan.folder.exists());
    assert!(w.publisher.confirm(job, plan.ask).is_err());
    assert_eq!(w.branches(), "main");
}

#[test]
fn takes_its_branch_back_when_no_pull_request_comes_of_it() {
    let w = World::new("refused");
    fs::write(w.gh("refuses"), "").unwrap();
    let State::Failed { message, .. } = w.confirmed() else {
        panic!();
    };
    assert!(message.contains("Validation Failed"), "{message}");
    assert_eq!(w.branches(), "main");

    // Nobody knows whether there is one: the branch stays, and the person is told.
    let w = World::new("unknown");
    let job = w.start();
    let State::Confirm { plan } = w.rest(job) else {
        panic!();
    };
    fs::write(w.gh("refuses"), "").unwrap();
    fs::write(w.gh("no-answer"), "").unwrap();
    w.publisher.confirm(job, plan.ask).unwrap();
    let state = w.until(job, |s| matches!(s, State::Failed { .. }));
    let State::Failed { message, .. } = state else {
        panic!();
    };
    assert!(message.contains(BRANCH), "{message}");
    assert!(w.branches().contains(BRANCH));

    // The answer was lost on the way, and the pull request is there.
    let w = World::new("lost");
    let job = w.start();
    let State::Confirm { plan } = w.rest(job) else {
        panic!();
    };
    fs::write(w.gh("loses-answer"), "").unwrap();
    w.publisher.confirm(job, plan.ask).unwrap();
    let state = w.until(job, |s| {
        !matches!(s, State::Working { .. } | State::Confirm { .. })
    });
    assert!(
        matches!(&state, State::Opened { pull, .. } if pull.number == 7),
        "{state:?}"
    );
}

#[test]
fn finds_the_pull_request_that_is_there_and_never_pushes_over_a_branch() {
    let w = World::new("there");
    w.hub(&["branch", BRANCH, "main"]);
    let State::Failed { message, .. } = w.rest(w.start()) else {
        panic!();
    };
    assert!(message.contains(BRANCH), "{message}");
    let pull = |head: &str| {
        let pull = json!([{ "number": 5, "html_url": "https://github.com/Tam-ma/flows/pull/5", "head": { "sha": head } }]);
        fs::write(w.gh("pulls"), pull.to_string()).unwrap();
    };
    // It has this version's name, and nothing in it.
    let main = w.hub(&["rev-parse", "main"]);
    pull(&main);
    let refused = || {
        let State::Failed { message, .. } = w.rest(w.start()) else {
            panic!();
        };
        assert!(message.contains("#5"), "{message}");
    };
    refused();
    // Somebody else's work under the name: another text, and then one more file.
    let seed = w.dir.join("seed");
    let push = |from: &str, says: &str, more: bool| -> String {
        git(&seed, &["checkout", "-q", "-B", "theirs", from]);
        w.put("seed", FILE, &text("sample-pack", "1.1.0", says));
        if more {
            w.put("seed", "lite/other-pack/1.0.0.json", "{}");
        }
        git(&seed, &["add", "-A"]);
        git(&seed, &["commit", "-q", "-m", "theirs"]);
        let to = format!("+theirs:refs/heads/{BRANCH}");
        git(&seed, &["push", "-q", "../hub/Tam-ma/flows.git", &to]);
        git(&seed, &["rev-parse", "HEAD"])
    };
    pull(&push("main", "theirs", false));
    refused();
    pull(&push("main", "fine", true));
    refused();
    // This very publish, from before.
    let tip = push("main", "fine", false);
    pull(&main);
    refused();
    pull(&tip);
    let state = w.rest(w.start());
    assert!(
        matches!(&state, State::Opened { pull, already: true } if pull.number == 5),
        "{state:?}"
    );
    assert_eq!(w.hub(&["rev-parse", BRANCH]), tip);
    assert!(!w.gh("opened").exists());
}

#[test]
fn shows_the_open_pull_requests_with_the_same_files() {
    let w = World::new("others");
    let files = |paths: &[&str], more: bool| {
        let nodes: Vec<_> = paths.iter().map(|p| json!({ "path": p })).collect();
        json!({ "nodes": nodes, "pageInfo": { "hasNextPage": more } })
    };
    let node = |n: u32, files: Value| json!({ "number": n, "url": "u", "title": format!("number {n}"), "files": files });
    let reply = json!({ "data": { "repository": { "open": {
        "pageInfo": { "hasNextPage": false, "endCursor": null },
        "nodes": [
            node(3, files(&["lite/other-pack/1.0.0.json"], false)),
            node(4, files(&["lite/other-pack/1.0.0.json", FILE], false)),
            node(6, files(&["README.md"], true)),
        ] } } } });
    fs::write(w.gh("graphql"), reply.to_string()).unwrap();
    let (_, plan) = w.asked();
    let others: Vec<_> = plan.others.iter().map(|o| (o.number, o.sure)).collect();
    assert_eq!(others, [(4, true), (6, false)]);
}

#[test]
fn publishes_the_very_text_that_was_confirmed_and_checked() {
    // The check looked at something else than the file it was given.
    let w = World::with("other-bytes", "OTHERBYTES");
    let (said, _) = w.fails();
    assert!(said.contains("other contents"), "{said}");
    // Line ends and what is not ASCII are kept.
    let w = World::new("bytes");
    let odd = "{\"id\":\"sample-pack\",\r\n \"title\":\"\u{fc}\u{1f4a1}\"}";
    w.put("checkout", FILE, odd);
    assert!(matches!(w.confirmed(), State::Opened { .. }));
    let out = Command::new("git")
        .args(["show", &format!("{BRANCH}:{FILE}")])
        .current_dir(w.dir.join("hub/Tam-ma/flows.git"))
        .output()
        .unwrap();
    assert_eq!(out.stdout, odd.as_bytes());
}

#[test]
fn sends_nothing_when_git_would_send_it_elsewhere() {
    let w = World::new("elsewhere");
    let mut setup = w.setup();
    let program = Finder::system()
        .find(&[Need::Git], &|_, _| Some("git version 2.50.0".into()))
        .unwrap()
        .get(Need::Git)
        .program
        .clone();
    let hub = w.dir.join("hub").to_str().unwrap().to_owned();
    let to = w.dir.join("elsewhere.git").to_str().unwrap().to_owned();
    let rule = format!("url.{to}.pushInsteadOf={hub}/Tam-ma/flows.git");
    setup.finder.given.insert(
        Need::Git,
        Tool {
            program,
            first: vec!["-c".into(), rule.into()],
        },
    );
    let job = w.publisher.start(setup, w.request()).unwrap();
    let State::Failed { message, .. } = w.rest(job) else {
        panic!();
    };
    assert!(message.contains("git would"), "{message}");
    assert_eq!(w.branches(), "main");
}

#[test]
fn asks_anew_when_another_account_is_signed_in() {
    let w = World::new("switched");
    let (job, plan) = w.asked();
    fs::write(w.gh("login"), "\"another\"").unwrap();
    let State::Confirm { plan: again } = w.yes(job, &plan) else {
        panic!();
    };
    assert_eq!(
        (&*again.account, again.was.as_deref(), again.pushed),
        ("another", Some("someone"), false)
    );
    assert_eq!((w.branches(), &again.commit), ("main".into(), &plan.commit));
    // The yes was for the other account, also when it comes twice.
    assert!(w.publisher.confirm(job, plan.ask).is_err());
    assert!(matches!(w.yes(job, &again), State::Opened { .. }));

    // Once more between the push and the pull request.
    for yes in [true, false] {
        let w = World::new(&format!("switched-late-{yes}"));
        w.hook("post-receive", "echo '\"another\"' > ../../../gh/login");
        let (job, plan) = w.asked();
        let State::Confirm { plan: again } = w.yes(job, &plan) else {
            panic!();
        };
        assert_eq!((&*again.account, again.pushed), ("another", true));
        assert!(!w.gh("opened").exists());
        assert!(w.branches().contains(BRANCH));
        if yes {
            assert!(matches!(w.yes(job, &again), State::Opened { .. }));
        } else {
            w.publisher.cancel(job).unwrap();
            w.until(job, |s| matches!(s, State::Cancelled));
            assert_eq!(w.branches(), "main");
            assert!(!w.gh("opened").exists());
        }
    }
}

#[test]
fn leaves_a_branch_alone_that_somebody_made_meanwhile() {
    let w = World::new("raced");
    fs::write(w.gh("refuses"), "").unwrap();
    let (job, plan) = w.asked();
    w.hub(&["branch", BRANCH, "main"]);
    let state = w.yes(job, &plan);
    let State::Failed { message, .. } = &state else {
        panic!("{state:?}");
    };
    assert!(message.contains(BRANCH), "{message}");
    assert_eq!(w.hub(&["rev-parse", BRANCH]), w.hub(&["rev-parse", "main"]));
    assert!(!w.gh("opened").exists());
}

#[test]
fn asks_github_when_it_is_not_clear_whether_a_push_arrived() {
    let w = World::new("unclear");
    w.noted(&w.publisher);
    // The branch is there when this runs, and git waits for it.
    w.hook("post-receive", "sleep 60");
    let (job, plan) = {
        let mut setup = w.setup();
        setup.network = Duration::from_secs(8);
        let job = w.publisher.start(setup, w.request()).unwrap();
        (job, w.plan(job))
    };
    let state = w.yes(job, &plan);
    assert!(matches!(state, State::Opened { .. }), "{state:?}");
    assert!(w.publisher.unfinished().is_empty());
}

#[test]
fn offers_to_finish_what_a_failure_left() {
    let w = World::new("left");
    w.noted(&w.publisher);
    // No pull request, and the branch cannot be taken back.
    fs::write(w.gh("refuses"), "").unwrap();
    w.hook("update", "case $3 in 0000000*) exit 1;; esac");
    let (job, plan) = w.asked();
    assert!(w.publisher.unfinished().is_empty());
    let State::Failed { message, .. } = w.yes(job, &plan) else {
        panic!();
    };
    assert!(message.contains(BRANCH), "{message}");
    let left = w.publisher.unfinished();
    assert_eq!(left.len(), 1);
    assert_eq!(
        (&*left[0].branch, &*left[0].commit, &left[0].files),
        (BRANCH, &*plan.commit, &plan.files)
    );
    // The next editor finds it too, and can open the pull request after another yes.
    let next = Publisher::default();
    w.noted(&next);
    assert_eq!(next.unfinished(), left);
    fs::remove_file(w.gh("refuses")).unwrap();
    fs::remove_file(w.gh("opened")).unwrap();
    let w = World {
        publisher: next,
        dir: w.dir.clone(),
        python: w.python.clone(),
    };
    let job = w
        .publisher
        .finish(w.setup(), &plan.commit, Finish::Open)
        .unwrap();
    let again = w.plan(job);
    assert_eq!(
        (again.pushed, &again.title, &again.body, &again.commit),
        (true, &plan.title, &plan.body, &plan.commit)
    );
    assert!(!w.gh("opened").exists());
    assert!(matches!(w.yes(job, &again), State::Opened { .. }));
    assert_eq!(w.opened()["body"], json!(plan.body));
    assert!(w.publisher.unfinished().is_empty());

    // Or the branch is removed: only the one that was pushed.
    for moved in [false, true] {
        let w = World::new(&format!("remove-{moved}"));
        w.noted(&w.publisher);
        fs::write(w.gh("refuses"), "").unwrap();
        fs::write(w.gh("no-answer"), "").unwrap();
        let (job, plan) = w.asked();
        assert!(matches!(w.yes(job, &plan), State::Failed { .. }));
        assert_eq!(w.publisher.unfinished().len(), 1);
        fs::remove_file(w.gh("no-answer")).unwrap();
        if moved {
            w.hub(&["branch", "-f", BRANCH, "main"]);
        }
        let job = w
            .publisher
            .finish(w.setup(), &plan.commit, Finish::Remove)
            .unwrap();
        let state = w.rest(job);
        assert_eq!(w.branches().contains(BRANCH), moved);
        assert_eq!(matches!(state, State::Cancelled), !moved, "{state:?}");
        assert!(w.publisher.unfinished().is_empty());
    }
    assert!(w
        .publisher
        .finish(w.setup(), &plan.commit, Finish::Open)
        .is_err());
}

#[test]
fn ends_in_time_when_the_editor_quits_and_says_so_the_next_time() {
    let w = World::new("quit");
    w.noted(&w.publisher);
    w.hook("post-receive", "sleep 60");
    let (job, plan) = w.asked();
    w.publisher.confirm(job, plan.ask).unwrap();
    let end = Instant::now() + Duration::from_secs(30);
    while !w.branches().contains(BRANCH) {
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(50));
    }
    let start = Instant::now();
    w.publisher.stop(Duration::from_secs(1));
    assert!(start.elapsed() < Duration::from_secs(15));
    assert!(!plan.folder.exists(), "its folder is gone");
    let next = Publisher::default();
    w.noted(&next);
    assert_eq!(next.unfinished()[0].commit, plan.commit);
}

#[test]
fn refuses_before_it_starts_what_it_must_not_publish() {
    let w = World::new("refuses");
    let refuse = |request: Request| w.publisher.start(w.setup(), request).unwrap_err();

    let mut r = w.request();
    r.flows[0].text.push(' ');
    let e = refuse(r);
    assert_eq!(e.kind, ErrorKind::Invalid);
    assert!(e.message.contains("is not what was checked"), "{e}");

    for (file, id, version) in [
        ("lite/sample-pack/../../flows.json", "sample-pack", "1.1.0"),
        ("flows.json", "sample-pack", "1.1.0"),
        ("brain/sample-pack/1.1.0.json", "sample-pack", "1.1.0"),
        (FILE, "other", "1.1.0"),
        (FILE, "sample-pack", "1.2.0"),
    ] {
        let mut r = w.request();
        (r.flows[0].file, r.flows[0].id, r.flows[0].version) =
            (file.into(), id.into(), version.into());
        refuse(r);
    }
    let mut r = w.request();
    r.flows[0].note = " \n".into();
    assert!(refuse(r).message.contains("changelog"));
    for summary in ["", "two\nlines"] {
        let mut r = w.request();
        r.summary = summary.into();
        refuse(r);
    }
    let mut r = w.request();
    r.flows.push(w.chosen(FILE, "twice"));
    refuse(r);
    let mut r = w.request();
    r.flows.clear();
    refuse(r);

    // One flow of a source on hold holds them all.
    for folder in ["brain", "shared", "local"] {
        let held = format!("{folder}/sample-flow/1.0.0.json");
        w.put("checkout", &held, &text("sample-flow", "1.0.0", "fine"));
        let mut r = w.request();
        r.flows.push(w.chosen(&held, "new"));
        let e = refuse(r);
        assert!(e.message.contains("on hold"), "{e}");
    }
    assert!(!w.gh("calls").exists());
}

#[test]
fn says_what_is_missing_before_anything_else() {
    let w = World::new("missing");
    let mut setup = w.setup();
    setup.finder.given.remove(&Need::Gh);
    setup.finder.given.remove(&Need::Cargo);
    setup.finder.dirs.clear();
    let job = w.publisher.start(setup, w.request()).unwrap();
    let State::Failed { missing, .. } = w.rest(job) else {
        panic!();
    };
    let names: Vec<_> = missing.iter().map(|m| m.name).collect();
    assert_eq!(
        names,
        ["git 2.32 or newer", "GitHub CLI (gh)", "Rust (cargo)"]
    );
}

#[test]
fn publishes_only_to_the_flows_repository_and_only_signed_in() {
    let w = World::new("account");
    fs::write(w.gh("signed-out"), "").unwrap();
    assert!(w.fails().0.contains("gh auth login"));
    fs::remove_file(w.gh("signed-out")).unwrap();

    let repo = |name: &str, push: bool| {
        fs::write(
            w.gh("repo"),
            json!({ "name": name, "push": push }).to_string(),
        )
        .unwrap();
    };
    repo("Tam-ma/flows", false);
    assert!(w.fails().0.contains("someone"), "who may not push");
    repo("someone/flows", true);
    assert!(w.fails().0.contains("someone/flows"));
    fs::remove_file(w.gh("repo")).unwrap();

    let origin = |url: &str| git(&w.checkout(), &["remote", "set-url", "origin", url]);
    origin("https://someone:hunter2@example.invalid/someone/flows.git");
    let (said, _) = w.fails();
    assert!(said.contains("example.invalid/someone/flows"), "{said}");
    assert!(!said.contains("hunter2"), "{said}");
    // A sign-in in the right address is nobody's business.
    origin("https://someone:hunter2@github.com/Tam-ma/flows.git");
    let state = w.rest(w.start());
    assert!(matches!(&state, State::Confirm { .. }), "{state:?}");
    assert!(!format!("{state:?}").contains("hunter2"));
    w.publisher.stop(Duration::from_secs(10));
    // Where git is told to send another address does not matter: the address is the app's own.
    origin("git@github.com:Tam-ma/flows.git");
    let job = w.start();
    assert!(matches!(w.rest(job), State::Confirm { .. }));
}

#[test]
fn asks_what_became_of_a_version() {
    use tamma_flow_editor_lib::publish::progress::{ask, deploy, Deploy};
    let w = World::new("progress");
    let finder = w.setup().finder;
    let reply = json!({ "data": { "repository": { "pullRequests": { "nodes": [] } } } });
    fs::write(w.gh("graphql"), reply.to_string()).unwrap();
    let said = ask(&finder, "lite", "sample-pack", "1.1.0", FILE).unwrap();
    assert_eq!(said, json!({ "pullRequests": { "nodes": [] } }));
    let calls = fs::read_to_string(w.gh("calls")).unwrap();
    assert!(calls.contains(&format!("branch={BRANCH}")), "{calls}");
    assert!(calls.contains(&format!("path={FILE}")), "{calls}");
    for (folder, id, version, file) in [
        ("other", "sample-pack", "1.1.0", FILE),
        ("lite", "../x", "1.1.0", FILE),
        ("lite", "sample-pack", "1.1", FILE),
        ("lite", "sample-pack", "1.1.0", "lite/other-pack/1.1.0.json"),
        ("lite", "sample-pack", "1.1.0", "../sample-pack/1.1.0.json"),
    ] {
        assert!(ask(&finder, folder, id, version, file).is_err());
    }
    fs::write(w.gh("graphql"), "{\"data\":{\"repository\":null}}").unwrap();
    assert!(ask(&finder, "lite", "sample-pack", "1.1.0", FILE).is_err());

    let commit = "0a".repeat(20);
    assert!(deploy(&finder, "main", None).is_err());
    assert_eq!(deploy(&finder, &commit, None).unwrap(), Deploy::default());
    let run = |status: &str| {
        // The newest is the one that was started last: an old one may be run again.
        let of = |id: u32, attempt: u32, at: &str| {
            json!({ "id": id, "run_attempt": attempt, "run_started_at": at, "status": status,
                    "conclusion": null, "html_url": "u" })
        };
        let runs = [
            of(4, 1, "2026-12-20T10:00:00Z"),
            of(3, 2, "2026-12-20T11:00:00Z"),
        ];
        fs::write(w.gh("runs"), json!({ "workflow_runs": runs }).to_string()).unwrap();
        runs[1].clone()
    };
    // Its report comes at the end, and not always.
    fs::write(w.gh("report"), "{\"a\":1}").unwrap();
    let want = Deploy {
        run: Some(run("in_progress")),
        report: None,
    };
    assert_eq!(deploy(&finder, &commit, None).unwrap(), want);
    let run = run("completed");
    let got = deploy(&finder, &commit, None).unwrap();
    assert_eq!(
        (got.run.as_ref(), got.report.as_deref()),
        (Some(&run), Some("{\"a\":1}"))
    );
    // A report that is known is not asked for again, and that of another attempt is.
    let downloads = || {
        let calls = fs::read_to_string(w.gh("calls")).unwrap();
        calls.matches("download").count()
    };
    let before = downloads();
    assert_eq!(deploy(&finder, &commit, Some("3/2")).unwrap().report, None);
    assert_eq!(downloads(), before);
    assert!(deploy(&finder, &commit, Some("3/1"))
        .unwrap()
        .report
        .is_some());
    fs::remove_file(w.gh("report")).unwrap();
    assert_eq!(deploy(&finder, &commit, None).unwrap().report, None);
}

/// The real GitHub, as the person signed in, up to the question and no further: that is all
/// reading. `FLOWS` is a checkout of the flows repository with a made-up draft at `FILE`, and
/// `OUT` gets the plan. With `STANDIN`, the made-up check runs in place of the repository's own.
#[test]
#[ignore = "reads from GitHub as the person signed in"]
fn asks_the_real_repository_and_sends_nothing() {
    let var = |name: &str| std::env::var(name).unwrap();
    let w = World::new("real");
    // The settings the other tests put in the way: `gh` would look for its sign-in there.
    std::env::remove_var("XDG_CONFIG_HOME");
    let mut finder = Finder::system();
    if std::env::var("STANDIN").is_ok() {
        let mut python = w.python.clone();
        let here = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/publish/instead.py");
        python.first.push(here.into());
        finder.given = HashMap::from([(Need::Python, python), (Need::Cargo, w.python.clone())]);
    }
    let flows = PathBuf::from(var("FLOWS"));
    let file = var("FILE");
    let parts: Vec<&str> = file.split('/').collect();
    let chosen = Chosen {
        file: file.clone(),
        id: parts[1].into(),
        version: parts[2].trim_end_matches(".json").into(),
        text: fs::read_to_string(flows.join(&file)).unwrap(),
        note: "A made-up note.".into(),
    };
    let setup = Setup {
        target: Target::github(),
        finder,
        flows,
        network: Duration::from_secs(120),
    };
    let request = Request {
        summary: "a made-up change".into(),
        flows: vec![chosen],
    };
    let begun = Instant::now();
    let job = w.publisher.start(setup, request).unwrap();
    let mut last = String::new();
    let state = loop {
        let now = w.publisher.read(job).unwrap();
        let State::Working { step, .. } = &now else {
            break now;
        };
        let step = format!("{step:?}");
        if step != last {
            println!("{:>6.1}s {step}", begun.elapsed().as_secs_f32());
            last = step;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    println!("{:>6.1}s rests", begun.elapsed().as_secs_f32());
    let out = Path::new(&var("OUT")).join("plan.json");
    fs::write(out, serde_json::to_string_pretty(&state).unwrap()).unwrap();
    w.publisher.cancel(job).unwrap();
    assert!(matches!(state, State::Confirm { .. }), "see the plan");
    w.until(job, |s| matches!(s, State::Cancelled));
}
