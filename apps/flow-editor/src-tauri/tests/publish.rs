//! Publishing, from the files in a checkout to a pull request. GitHub is a folder with bare
//! repositories here, and `gh` and the flows repository's check are the stand-ins in `publish/`:
//! nothing leaves this computer.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};
use tamma_flow_editor_lib::flows::ErrorKind;
use tamma_flow_editor_lib::publish::{
    tools::{Finder, Need, Tool},
    Chosen, Publisher, Request, Setup, State, Target,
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
        let layout = json!({ "layout_version": 1, "sources": {
            "shared": { "path": "shared", "tooling": null },
            "local": { "path": "local", "tooling": null },
            "brain": { "path": "brain", "tooling": { "repository": "Tam-ma/tamma", "released": "0" } },
            "lite": { "path": "lite", "tooling": { "repository": "Tam-ma/tamma-brain", "released": "0" } },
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
        let clone = |repo: &str, to: &str| {
            let from = hub.join(repo);
            git(&w.dir, &["clone", "-q", from.to_str().unwrap(), to]);
        };
        clone("flows.git", "checkout");
        clone("tamma-brain.git", "product");
        let checkout = w.checkout();
        git(&checkout, &["config", "user.name", "Some One"]);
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
            products: HashMap::from([("lite".into(), self.dir.join("product"))]),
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

    /// Publishes as far as the question, and says yes.
    fn confirmed(&self) -> State {
        let job = self.start();
        let State::Confirm { plan } = self.rest(job) else {
            panic!("{:?}", self.publisher.read(job));
        };
        self.publisher.confirm(job, &plan.commit).unwrap();
        self.until(job, |s| {
            !matches!(s, State::Working { .. } | State::Confirm { .. })
        })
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
    assert_eq!(plan.checks.len(), 1);
    // Nothing is sent before the person has said yes, and to this very commit.
    assert_eq!(w.branches(), "main");
    assert!(w.publisher.confirm(job, &"0".repeat(40)).is_err());
    w.publisher.confirm(job, &plan.commit).unwrap();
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
    ] {
        let w = World::with(&format!("check-{says}"), says);
        let (said, state) = w.fails();
        assert!(said.contains(message), "{says}: {said}");
        let State::Failed { report, .. } = state else {
            panic!();
        };
        let report = report.unwrap_or_default();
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
    w.publisher.confirm(job, &plan.commit).unwrap();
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
    w.publisher.confirm(job, &plan.commit).unwrap();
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
    assert!(w.publisher.confirm(job, &plan.commit).is_err());
    w.publisher.confirm(job, &again.commit).unwrap();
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
    assert!(w.publisher.confirm(job, &plan.commit).is_err());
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
    w.publisher.confirm(job, &plan.commit).unwrap();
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
    w.publisher.confirm(job, &plan.commit).unwrap();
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
    let pull = json!([{ "number": 5, "html_url": "https://github.com/Tam-ma/flows/pull/5", "state": "open" }]);
    fs::write(w.gh("pulls"), pull.to_string()).unwrap();
    let state = w.rest(w.start());
    assert!(
        matches!(&state, State::Opened { pull, already: true } if pull.number == 5),
        "{state:?}"
    );
    assert_eq!(w.hub(&["rev-parse", BRANCH]), w.hub(&["rev-parse", "main"]));
    assert!(!w.gh("opened").exists());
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
    let held = "brain/sample-flow/1.0.0.json";
    w.put("checkout", held, &text("sample-flow", "1.0.0", "fine"));
    let mut r = w.request();
    r.flows.push(w.chosen(held, "new"));
    let e = refuse(r);
    assert!(e.message.contains("on hold"), "{e}");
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
    assert_eq!(names, ["git", "GitHub CLI (gh)", "Rust (cargo)"]);

    let mut setup = w.setup();
    setup.products.clear();
    let job = w.publisher.start(setup, w.request()).unwrap();
    let State::Failed { message, .. } = w.rest(job) else {
        panic!();
    };
    assert!(message.contains("Tam-ma/tamma-brain"), "{message}");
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
    let said = ask(&finder, "lite", "sample-pack", "1.1.0").unwrap();
    assert_eq!(said, json!({ "pullRequests": { "nodes": [] } }));
    let calls = fs::read_to_string(w.gh("calls")).unwrap();
    assert!(calls.contains(&format!("branch={BRANCH}")), "{calls}");
    for (folder, id, version) in [
        ("other", "sample-pack", "1.1.0"),
        ("lite", "../x", "1.1.0"),
        ("lite", "sample-pack", "1.1"),
    ] {
        assert!(ask(&finder, folder, id, version).is_err());
    }
    fs::write(w.gh("graphql"), "{\"data\":{\"repository\":null}}").unwrap();
    assert!(ask(&finder, "lite", "sample-pack", "1.1.0").is_err());

    let commit = "0a".repeat(20);
    assert!(deploy(&finder, "main").is_err());
    assert_eq!(deploy(&finder, &commit).unwrap(), Deploy::default());
    let run = |status: &str| {
        let run = json!({ "id": 3, "status": status, "conclusion": null, "html_url": "u" });
        fs::write(w.gh("runs"), json!({ "workflow_runs": [run] }).to_string()).unwrap();
        run
    };
    // Its report comes at the end, and not always.
    fs::write(w.gh("report"), "{\"a\":1}").unwrap();
    let want = Deploy {
        run: Some(run("in_progress")),
        report: None,
    };
    assert_eq!(deploy(&finder, &commit).unwrap(), want);
    let run = run("completed");
    let got = deploy(&finder, &commit).unwrap();
    assert_eq!(
        (got.run.as_ref(), got.report.as_deref()),
        (Some(&run), Some("{\"a\":1}"))
    );
    fs::remove_file(w.gh("report")).unwrap();
    assert_eq!(deploy(&finder, &commit).unwrap().report, None);
}
