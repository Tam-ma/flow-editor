//! Publishing, from the files in a checkout to a pull request. GitHub is a folder with bare
//! repositories here, and `gh` and the flows repository's check are the stand-ins in `publish/`:
//! nothing leaves this computer.

#[path = "publish/merge.rs"]
mod merge;
#[path = "publish/review.rs"]
mod review;
#[path = "publish/world.rs"]
mod world;

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};
use tamma_flow_editor_lib::flows::ErrorKind;
use tamma_flow_editor_lib::publish::{
    review::Answers,
    tools::{Finder, Need, Tool},
    Chosen, Contents, Fate, Publisher, Request, Settled, Setup, State, Target,
};
use world::*;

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
    assert_eq!(plan.author, "Some One <1+someone@users.noreply.github.com>");
    assert_eq!(plan.branch, BRANCH);
    assert_eq!(plan.title, "lite/sample-pack@1.1.0: a better card");
    assert!(plan
        .body
        .starts_with("The card says more.\n\nIt is longer too.\n"));
    // GitHub opens it for a branch, so the text says which commit was reviewed.
    let reviewed = format!("is of commit `{}`. It does not cover later", plan.commit);
    assert!(plan.body.contains(&reviewed), "{}", plan.body);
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
    assert!(w
        .publisher
        .confirm(job, plan.ask + 1, Answers::default())
        .is_err());
    w.publisher
        .confirm(job, plan.ask, Answers::default())
        .unwrap();
    let state = w.until(job, |s| {
        matches!(s, State::Opened { .. } | State::Failed { .. })
    });
    let State::Opened {
        pull,
        already,
        contents,
        unnoted,
    } = state
    else {
        panic!("{state:?}");
    };
    assert_eq!((pull.number, already), (7, false));
    assert_eq!((contents, unnoted), (Contents::Reviewed, None));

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
fn tells_the_check_the_name_of_the_branch_when_it_takes_one() {
    let w = World::new("branch-option");
    w.push("tools/knows-branch", "x");
    let (_, state) = w.fails();
    let State::Failed { report, .. } = state else {
        panic!();
    };
    assert_eq!(
        report.unwrap().problems,
        [format!("{BRANCH} was looked at, on purpose")]
    );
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
    w.publisher
        .confirm(job, plan.ask, Answers::default())
        .unwrap();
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
    w.publisher
        .confirm(job, plan.ask, Answers::default())
        .unwrap();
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
    assert!(w
        .publisher
        .confirm(job, plan.ask, Answers::default())
        .is_err());
    w.publisher
        .confirm(job, again.ask, Answers::default())
        .unwrap();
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
    assert!(w
        .publisher
        .confirm(job, plan.ask, Answers::default())
        .is_err());
    assert_eq!(w.branches(), "main");
}

#[test]
fn takes_its_branch_back_when_no_pull_request_comes_of_it() {
    let w = World::new("refused");
    fs::write(w.gh("refuses"), "").unwrap();
    let State::Failed { message, fate, .. } = w.confirmed() else {
        panic!();
    };
    assert!(message.contains("Validation Failed"), "{message}");
    assert_eq!(fate, Fate::NotOpened);
    assert_eq!(w.branches(), "main");

    // Nobody knows whether there is one: the branch stays, and the person is told.
    let w = World::new("unknown");
    let job = w.start();
    let State::Confirm { plan } = w.rest(job) else {
        panic!();
    };
    fs::write(w.gh("refuses"), "").unwrap();
    fs::write(w.gh("no-answer"), "").unwrap();
    w.publisher
        .confirm(job, plan.ask, Answers::default())
        .unwrap();
    let state = w.until(job, |s| matches!(s, State::Failed { .. }));
    let State::Failed { message, fate, .. } = state else {
        panic!();
    };
    assert!(message.contains(BRANCH), "{message}");
    assert_eq!(fate, Fate::Unknown);
    assert!(w.branches().contains(BRANCH));

    // The answer was lost on the way, and the pull request is there.
    let w = World::new("lost");
    let job = w.start();
    let State::Confirm { plan } = w.rest(job) else {
        panic!();
    };
    fs::write(w.gh("loses-answer"), "").unwrap();
    w.publisher
        .confirm(job, plan.ask, Answers::default())
        .unwrap();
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
        matches!(&state, State::Opened { pull, already: true, .. } if pull.number == 5),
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
    assert_eq!(w.branches(), "main");
    // The commit is theirs now, by the address of their account.
    assert_eq!(
        again.author,
        "Some One <2+another@users.noreply.github.com>"
    );
    assert_ne!(again.commit, plan.commit);
    assert!(again.body.contains(&again.commit) && !again.body.contains(&plan.commit));
    // The yes was for the other account, also when it comes twice.
    assert!(w
        .publisher
        .confirm(job, plan.ask, Answers::default())
        .is_err());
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

/// How many pull requests the app asked GitHub for.
fn posts(w: &World) -> usize {
    let calls = fs::read_to_string(w.gh("calls")).unwrap();
    calls.matches("POST").count()
}

#[test]
fn clears_up_what_a_failure_left_and_opens_nothing_from_a_note() {
    let w = World::new("left");
    w.noted(&w.publisher);
    // No pull request, and the branch cannot be taken back.
    fs::write(w.gh("refuses"), "").unwrap();
    w.hook("update", "case $3 in 0000000*) exit 1;; esac");
    let (job, plan) = w.asked();
    assert!(w.publisher.unfinished().is_empty());
    let State::Failed { message, fate, .. } = w.yes(job, &plan) else {
        panic!();
    };
    assert!(message.contains(BRANCH), "{message}");
    // The branch is there, so the one that was asked for may still come.
    assert_eq!(fate, Fate::Unknown);
    let left = w.publisher.unfinished();
    assert_eq!(left.len(), 1);
    assert_eq!(
        (&*left[0].branch, &*left[0].commit, &left[0].files),
        (BRANCH, &*plan.commit, &plan.files)
    );
    // The next editor finds it too. GitHub has no pull request of it, so the branch goes, and
    // nothing is opened, though GitHub would do it now.
    let next = Publisher::default();
    w.noted(&next);
    assert_eq!(next.unfinished(), left);
    fs::remove_file(w.gh("refuses")).unwrap();
    fs::remove_file(w.dir.join("hub/Tam-ma/flows.git/hooks/update")).unwrap();
    let w = World {
        publisher: next,
        dir: w.dir.clone(),
        python: w.python.clone(),
    };
    let before = posts(&w);
    let settled = |w: &World, commit: &str| w.rest(w.publisher.finish(w.setup(), commit).unwrap());
    let how = |how| State::Settled { how };
    assert_eq!(settled(&w, &plan.commit), how(Settled::TakenBack));
    assert_eq!((posts(&w), &*w.branches()), (before, "main"));
    assert!(w.publisher.unfinished().is_empty() && w.publisher.merges().is_empty());
    // Once more, as from a window that has not looked since.
    assert_eq!(settled(&w, &plan.commit), how(Settled::Already));

    // Its pull request is there already, and this editor does not know: it follows it.
    let w = World::new("finish-there");
    w.noted(&w.publisher);
    fs::write(w.gh("refuses"), "").unwrap();
    w.hub(&["config", "receive.denyDeletes", "true"]);
    assert!(matches!(w.confirmed(), State::Failed { .. }));
    let [plan] = &w.publisher.unfinished()[..] else {
        panic!();
    };
    let there = json!([{ "number": 7, "html_url": "https://github.com/Tam-ma/flows/pull/7", "head": { "sha": plan.commit } }]);
    fs::write(w.gh("pulls"), there.to_string()).unwrap();
    // Another account is signed in by now: the pull request is still known as the first one's.
    fs::write(w.gh("login"), "\"another\"").unwrap();
    let state = settled(&w, &plan.commit);
    assert!(
        matches!(
            state,
            State::Opened {
                already: true,
                contents: Contents::Reviewed,
                ..
            }
        ),
        "{state:?}"
    );
    assert_eq!(w.publisher.merges().len(), 1);

    // Only the branch that was pushed is removed.
    let w = World::new("finish-moved");
    w.noted(&w.publisher);
    fs::write(w.gh("refuses"), "").unwrap();
    fs::write(w.gh("no-answer"), "").unwrap();
    let (job, plan) = w.asked();
    assert!(matches!(w.yes(job, &plan), State::Failed { .. }));
    assert_eq!(w.publisher.unfinished().len(), 1);
    fs::remove_file(w.gh("no-answer")).unwrap();
    w.hub(&["branch", "-f", BRANCH, "main"]);
    let State::Failed { message, fate, .. } = settled(&w, &plan.commit) else {
        panic!();
    };
    assert!(message.contains("omebody changed the branch"), "{message}");
    assert_eq!(fate, Fate::NotOpened);
    assert!(w.branches().contains(BRANCH));
    assert!(w.publisher.unfinished().is_empty());
}

/// Waits until the stand-in for `gh` stands still, as `pause` asks of it.
fn paused(w: &World) {
    let end = Instant::now() + Duration::from_secs(30);
    while !w.gh("paused").exists() {
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn one_editor_at_a_time_writes_to_github() {
    let w = World::new("two-editors");
    w.noted(&w.publisher);
    let (job, plan) = w.asked();
    fs::write(w.gh("pause"), "POST").unwrap();
    w.publisher
        .confirm(job, plan.ask, Answers::default())
        .unwrap();
    paused(&w);
    // The branch is there, and the pull request is being opened. Another editor finds the note,
    // and must not take the branch away.
    let other = World {
        publisher: Publisher::default(),
        dir: w.dir.clone(),
        python: w.python.clone(),
    };
    other.noted(&other.publisher);
    assert_eq!(other.publisher.unfinished().len(), 1);
    let finish = || other.publisher.finish(other.setup(), &plan.commit).unwrap();
    let State::Failed { message, fate, .. } = other.rest(finish()) else {
        panic!();
    };
    assert_eq!(fate, Fate::Busy);
    assert!(message.contains("another editor window"), "{message}");
    assert!(w.branches().contains(BRANCH));
    // A publish of its own waits for its turn too, before anything is sent or noted.
    let elsewhere = "lite/other-pack/1.0.0.json";
    w.put("checkout", elsewhere, &text("other-pack", "1.0.0", "fine"));
    let mut request = other.request();
    request.flows = vec![other.chosen(elsewhere, "New.")];
    let second = other.publisher.start(other.setup(), request).unwrap();
    let asked = other.plan(second);
    let State::Failed { fate, .. } = other.yes(second, &asked) else {
        panic!();
    };
    assert_eq!(fate, Fate::Busy);
    assert!(!w.branches().contains("other-pack"));
    assert_eq!(other.publisher.unfinished().len(), 1);

    fs::remove_file(w.gh("pause")).unwrap();
    let state = w.rest(job);
    assert!(matches!(state, State::Opened { .. }), "{state:?}");
    // It let go, and what the other one still shows is done.
    let how = Settled::Already;
    assert_eq!(other.rest(finish()), State::Settled { how });
    assert!(w.branches().contains(BRANCH));
    assert_eq!(posts(&w), 1);
    // The folder is this test's own, and goes once.
    other.publisher.stop(Duration::from_secs(10));
    w.publisher.stop(Duration::from_secs(10));
}

#[test]
fn ends_in_time_when_the_editor_quits_and_says_so_the_next_time() {
    let w = World::new("quit");
    w.noted(&w.publisher);
    w.hook("post-receive", "sleep 60");
    let (job, plan) = w.asked();
    w.publisher
        .confirm(job, plan.ask, Answers::default())
        .unwrap();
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
        changes: vec![],
    };
    let setup = Setup {
        target: Target::github(),
        finder,
        flows,
        network: Duration::from_secs(120),
        auth: Default::default(),
    };
    let request = Request {
        summary: "a made-up change".into(),
        agent: std::env::var("AGENT").ok(),
        reference: vec![],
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
