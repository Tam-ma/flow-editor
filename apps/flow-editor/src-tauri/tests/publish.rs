//! Publishing, from the files in a checkout to a pull request. GitHub is a folder with bare
//! repositories here, and `gh` and the flows repository's check are the stand-ins in `publish/`:
//! nothing leaves this computer.

#[path = "publish/left.rs"]
mod left;
#[path = "publish/review.rs"]
mod review;
#[path = "../src/stand_in.rs"]
mod stand_in;
#[path = "publish/world.rs"]
mod world;

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tamma_flow_editor_lib::flows::ErrorKind;
use tamma_flow_editor_lib::publish::{
    review::Answers,
    tools::{Finder, Need, Tool},
    Chosen, Contents, Fate, Never, PublishAuth, Publisher, Request, Setup, State, Step, Target,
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
    let reviewed = format!("is of commit `{}`. It covers no other commit", plan.commit);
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
    assert_eq!((plan.others.len(), &plan.was), (0, &None));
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
        contents,
        stranger,
        unnoted,
    } = state
    else {
        panic!("{state:?}");
    };
    assert_eq!((pull.number, contents), (7, Contents::Reviewed));
    assert_eq!((stranger, unnoted), (false, None));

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
    let job = starts(&w.publisher, w.setup(), request).unwrap();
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
        ("ODDSTATUS", "did not run everything"),
        ("SILENT", "did not run everything"),
        ("NOTRELEASED", "did not run everything"),
        ("NOTMAIN", "did not run everything"),
        ("ODDNAME", "did not run everything"),
        ("ONEMORE", "more than what was fetched"),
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
fn a_product_whose_main_is_the_released_commit_is_checked_once() {
    let w = World::new("main-is-released");
    let product = w.dir.join("hub").join("Tam-ma").join("tamma-brain.git");
    git(&product, &["update-ref", "refs/heads/main", "main~1"]);
    let (_, plan) = w.asked();
    let [one] = &plan.checks[..] else {
        panic!("{:?}", plan.checks)
    };
    assert_eq!(
        (&*one.product, &one.commit),
        ("main", &git(&product, &["rev-parse", "main"]))
    );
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
    // One that does not even say what it takes is not run without the name.
    w.push("tools/no-help", "x");
    let (said, _) = w.fails();
    assert!(said.contains("does not say what it can do"), "{said}");
}

#[test]
fn settings_of_the_checkout_that_cannot_be_read_are_not_taken_for_none() {
    let w = World::new("broken-settings");
    let file = w.checkout().join(".git").join("config");
    let mut text = fs::read_to_string(&file).unwrap();
    text.push_str("[author\n");
    fs::write(&file, text).unwrap();
    let state = w.rest(w.start());
    let State::Failed { message, .. } = &state else {
        panic!("{state:?}")
    };
    assert!(message.contains("settings of git"), "{message}");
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
    assert!(again.body.contains(&again.commit) && !again.body.contains(&plan.commit));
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
    let e = starts(&w.publisher, w.setup(), w.request()).unwrap_err();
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

/// Says yes in a world where something goes wrong, and gives what the person is told. Nothing more
/// is asked or told after it, and the note is there: with why there is no pull request, when that is
/// known.
fn breaks_off(name: &str, never: Option<Never>, how: impl Fn(&World)) -> (String, World) {
    let w = World::new(name);
    w.noted(&w.publisher);
    how(&w);
    let State::Failed { message, fate, .. } = w.confirmed() else {
        panic!("{name}");
    };
    let ends = never.map_or(Fate::Unknown, |_| Fate::NoPull);
    assert_eq!(fate, ends, "{name}: {message}");
    let left = w.publisher.unfinished();
    assert_eq!(left.len(), 1, "{name}");
    assert_eq!(
        (left[0].branch.as_deref(), left[0].pull, &left[0].broken),
        (Some(BRANCH), None, &None)
    );
    // What is known of it stays known.
    assert_eq!(left[0].never, never, "{name}: {message}");
    (message, w)
}

/// What git may say of a branch that nobody can tell its commit from.
fn unclear() -> [String; 6] {
    let (one, other) = ("d".repeat(40), "e".repeat(40));
    [
        format!("{}\tTO\n", "d".repeat(39)),
        "a made-up complaint\n".into(),
        format!("{one} TO\n"),
        format!("{one}\tTO\n{other}\tTO\n"),
        format!("{one}\tTO\n{other}\n"),
        // The end of the line is missing.
        format!("{one}\trefs/heads/flow\n"),
    ]
}

#[test]
fn a_branch_that_git_says_nothing_clear_of_is_not_taken_for_there_or_not_there() {
    let w = World::new("unclear-branch");
    let unclear_in = |state: State| {
        let State::Failed { message, .. } = &state else {
            panic!("{state:?}");
        };
        assert!(message.contains("does not say clearly"), "{message}");
    };
    for says in unclear() {
        fs::write(w.gh("ls-remote-says"), says).unwrap();
        unclear_in(w.rest(w.start_with(w.watched())));
    }
    // And right before it would be sent.
    fs::remove_file(w.gh("ls-remote-says")).unwrap();
    let job = w.start_with(w.watched());
    let plan = w.plan(job);
    fs::write(w.gh("ls-remote-says"), &unclear()[0]).unwrap();
    unclear_in(w.yes(job, &plan));
    assert_eq!(w.branches(), "main");
    assert!(w.publisher.unfinished().is_empty());
}

#[test]
fn a_branch_that_nobody_can_read_after_the_push_is_neither_changed_nor_removed() {
    for (n, says) in unclear().iter().enumerate() {
        let w = World::new(&format!("unclear-{n}"));
        fs::write(w.gh("later"), says).unwrap();
        // It is there from the push on.
        let hook = "cp ../../../gh/later ../../../gh/ls-remote-says";
        w.hook("post-receive", hook);
        let job = w.start_with(w.watched());
        let plan = w.plan(job);
        let State::Failed { message, .. } = w.yes(job, &plan) else {
            panic!("{says:?}");
        };
        assert!(message.contains("does not say clearly"), "{message}");
        let left = w.publisher.unfinished();
        assert_eq!((left.len(), left[0].changed), (1, false), "{says:?}");
        assert_eq!(left[0].never, Some(Never::Unasked));
        assert!(!w.gh("opened").exists() && w.branches().contains(BRANCH));
    }
}

#[test]
fn whatever_goes_wrong_after_the_push_leaves_the_branch_and_the_note() {
    let (unasked, refused) = (Some(Never::Unasked), Some(Never::Refused));
    // The account cannot be read any more, or is another one: GitHub is told nothing.
    let hook = |script: &'static str| move |w: &World| w.hook("post-receive", script);
    let (_, w) = breaks_off(
        "signed-out",
        unasked,
        hook("echo x > ../../../gh/signed-out"),
    );
    assert!(!w.gh("opened").exists() && w.branches().contains(BRANCH));
    let (said, w) = breaks_off(
        "switched",
        unasked,
        hook("echo '\"another\"' > ../../../gh/login"),
    );
    assert!(said.contains("another is signed in"), "{said}");
    assert!(!w.gh("opened").exists() && w.branches().contains(BRANCH));

    // Somebody changed the branch, or removed it.
    let (said, w) = breaks_off(
        "changed",
        unasked,
        hook(&*format!("git update-ref refs/heads/{BRANCH} main").leak()),
    );
    assert!(said.contains("somebody changed the branch"), "{said}");
    assert!(!w.gh("opened").exists());
    assert_eq!(w.hub(&["rev-parse", BRANCH]), w.hub(&["rev-parse", "main"]));
    // That is kept, also for the next editor: what is on it now is not this publish's to remove.
    let changed = |w: &World| w.publisher.unfinished()[0].changed;
    assert!(changed(&w) && changed(&w.restarted()));
    let (said, w) = breaks_off(
        "removed",
        unasked,
        hook(&*format!("git update-ref -d refs/heads/{BRANCH}").leak()),
    );
    assert!(said.contains("somebody removed the branch"), "{said}");
    assert!(!changed(&w) && !w.gh("opened").exists());

    // GitHub said no, or its answer was lost or names none: it is not asked again.
    let file = |name: &'static str| move |w: &World| fs::write(w.gh(name), "").unwrap();
    let (said, w) = breaks_off("refused", refused, file("refuses"));
    assert!(said.contains("Validation Failed"), "{said}");
    assert_eq!((posts(&w), w.branches().contains(BRANCH)), (1, true));
    let (_, w) = breaks_off("lost", None, |w| {
        fs::write(w.gh("refuses"), "connection reset").unwrap()
    });
    assert_eq!((posts(&w), w.branches().contains(BRANCH)), (1, true));
    let (_, w) = breaks_off("server", None, |w| {
        fs::write(w.gh("refuses"), "gh: Bad Gateway (HTTP 502)").unwrap()
    });
    assert_eq!(posts(&w), 1);
    // A refusal of something else beside it says nothing of this request.
    for (name, says) in [
        ("unrelated", "warning: no telemetry (HTTP 404)"),
        (
            "conflicting",
            "gh: Bad Gateway (HTTP 502)\ngh: Validation Failed (HTTP 422)",
        ),
        ("one-line", "gh: HTTP/1.1 502 Bad Gateway (HTTP 422)"),
    ] {
        let (_, w) = breaks_off(name, None, |w| fs::write(w.gh("refuses"), says).unwrap());
        assert_eq!(posts(&w), 1);
    }
    // Nor does an answer that says two things.
    let (_, w) = breaks_off("twice", None, |w| {
        file("refuses")(w);
        fs::write(w.gh("says"), r#"{"status":"502","status":"422"}"#).unwrap();
    });
    assert_eq!(posts(&w), 1);
    for (name, number) in [("no-number", json!(null)), ("zero", json!(0))] {
        let answer = json!({ "number": number }).to_string();
        let (_, w) = breaks_off(name, None, |w| fs::write(w.gh("opens"), &answer).unwrap());
        assert_eq!(posts(&w), 1);
    }

    // GitHub refuses the branch.
    let (said, w) = breaks_off("no-branch", unasked, |w| w.hook("pre-receive", "exit 1"));
    assert!(!changed(&w));
    assert!(said.contains("could not be sent"), "{said}");
    assert_eq!((posts(&w), &*w.branches()), (0, "main"));
}

#[test]
fn asks_and_tells_nothing_more_once_the_pull_request_is_open() {
    let w = World::new("last-call");
    w.noted(&w.publisher);
    let job = w.start_with(w.watched());
    let plan = w.plan(job);
    assert!(matches!(w.yes(job, &plan), State::Opened { .. }));
    let calls = w.calls();
    let pushes = calls.iter().filter(|c| c.contains("\"push\"")).count();
    assert_eq!((posts(&w), pushes), (1, 1));
    assert!(calls.last().unwrap().contains("POST"), "{calls:?}");
    // Nor when the editor starts again.
    let next = w.restarted();
    std::thread::sleep(Duration::from_millis(300));
    assert!(next.publisher.unfinished().is_empty() && !next.publisher.is_busy());
    assert_eq!(w.calls(), calls);
}

#[test]
fn finds_the_pull_request_that_is_there_and_never_pushes_over_a_branch() {
    let w = World::new("there");
    w.hub(&["branch", BRANCH, "main"]);
    // It is there: that is said, and nothing is sent.
    let refused = || {
        let state = w.rest(w.start());
        assert!(
            matches!(&state, State::Exists { branch, pull: None } if branch == BRANCH),
            "{state:?}"
        );
    };
    refused();
    let pull = |head: &str| {
        let pull = json!([{ "number": 5, "html_url": "https://github.com/Tam-ma/flows/pull/5", "head": { "sha": head } }]);
        fs::write(w.gh("pulls"), pull.to_string()).unwrap();
    };
    // It has this version's name, and nothing in it.
    let main = w.hub(&["rev-parse", "main"]);
    pull(&main);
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
    // The same files, from whoever it is, and without a word of a review.
    let tip = push("main", "fine", false);
    pull(&main);
    refused();
    pull(&tip);
    let state = w.rest(w.start());
    assert!(
        matches!(&state, State::Exists { pull: Some(pull), .. } if pull.number == 5),
        "{state:?}"
    );
    assert_eq!(w.hub(&["rev-parse", BRANCH]), tip);
    assert!(!w.gh("opened").exists());
}

/// An answer that ends before the last pull request, or leaves one out, is not taken for all.
fn no_part_is_taken_for_all(w: &World, job: &str, whole: Value) {
    w.publisher.cancel(job).unwrap();
    w.until(job, |s| matches!(s, State::Cancelled));
    let at = "/data/repository/open";
    for (part, odd) in [
        (
            "pageInfo",
            json!({ "hasNextPage": true, "endCursor": null }),
        ),
        (
            "pageInfo",
            json!({ "hasNextPage": true, "endCursor": "same" }),
        ),
        ("pageInfo", Value::Null),
        ("nodes", json!([null])),
    ] {
        let mut cut = whole.clone();
        cut.pointer_mut(at).unwrap()[part] = odd;
        fs::write(w.gh("graphql"), cut.to_string()).unwrap();
        let State::Failed {
            step,
            message: said,
            fate,
            ..
        } = w.rest(w.start())
        else {
            panic!("{cut}");
        };
        assert!(said.contains("what else is open"), "{said}");
        // The review was done: it is not what failed.
        assert_eq!((step, fate), (Step::Prepare, Fate::NotOpened));
    }
    // It is the same step when nobody reviewed it.
    let mut request = w.request();
    request.agent = None;
    let job = starts(&w.publisher, w.setup(), request).unwrap();
    let state = w.rest(job);
    let prepares = matches!(
        &state,
        State::Failed {
            step: Step::Prepare,
            ..
        }
    );
    assert!(prepares, "{state:?}");
    fs::write(w.gh("graphql"), whole.to_string()).unwrap();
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
            // Nobody can tell what these have.
            node(7, Value::Null),
            node(8, json!({ "nodes": null, "pageInfo": { "hasNextPage": false } })),
            node(9, json!({ "nodes": [null], "pageInfo": { "hasNextPage": false } })),
            node(10, json!({ "nodes": [{ "path": "README.md" }, {}],
                "pageInfo": { "hasNextPage": false } })),
            node(11, json!({ "nodes": [null, { "path": FILE }],
                "pageInfo": { "hasNextPage": false } })),
            node(12, files(&[], false)),
        ] } } } });
    fs::write(w.gh("graphql"), reply.to_string()).unwrap();
    w.hub(&["branch", "flow/lite-other-pack-1.0.0", "main"]);
    // Its name only ends as that of the branch does.
    let ends_so = format!("refs/a/refs/heads/{BRANCH}");
    w.hub(&["update-ref", &ends_so, "main"]);
    let (job, plan) = w.asked();
    let others: Vec<_> = plan.others.iter().map(|o| (o.number, o.sure)).collect();
    let unsure = [6, 7, 8, 9, 10].map(|n| (n, false));
    assert_eq!(others, [&[(4, true)], &unsure[..], &[(11, true)]].concat());
    no_part_is_taken_for_all(&w, job, reply);
    let (job, plan) = w.asked();
    // It is a warning only: on another branch, as when another flow was the first in it, they stop
    // nothing.
    assert!(matches!(w.yes(job, &plan), State::Opened { .. }));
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
    let job = starts(&w.publisher, setup, w.request()).unwrap();
    let State::Failed { message, .. } = w.rest(job) else {
        panic!();
    };
    assert!(message.contains("git would"), "{message}");
    assert_eq!(w.branches(), "main");
}

#[test]
fn ends_when_another_account_is_signed_in_by_the_yes() {
    let w = World::new("switched-early");
    w.noted(&w.publisher);
    let (job, plan) = w.asked();
    fs::write(w.gh("login"), "\"another\"").unwrap();
    let State::Failed {
        step,
        message,
        fate,
        ..
    } = w.yes(job, &plan)
    else {
        panic!();
    };
    assert!(message.contains("another is signed in"), "{message}");
    // Nothing was sent, so there is no note, and sending it is not what failed.
    assert_eq!(step, Step::Prepare);
    assert_eq!((fate, &*w.branches()), (Fate::NotOpened, "main"));
    assert!(w.publisher.unfinished().is_empty());
}

#[test]
fn another_account_with_the_same_name_is_another_one() {
    let w = World::new("same-name");
    let (job, plan) = w.asked();
    fs::write(w.gh("number"), "7").unwrap();
    let State::Failed { message, fate, .. } = w.yes(job, &plan) else {
        panic!();
    };
    assert!(
        message.contains("another account with the name someone"),
        "{message}"
    );
    assert_eq!((fate, &*w.branches()), (Fate::NotOpened, "main"));
    // And when it is another one only by the time that GitHub opens it.
    fs::remove_file(w.gh("number")).unwrap();
    let state =
        switched_at_the_last_look(&w, w.setup(), || fs::write(w.gh("number"), "7").unwrap());
    let stranger = matches!(&state, State::Opened { stranger: true, .. });
    assert!(stranger, "{state:?}");
    assert!(w.publisher.unfinished()[0].stranger);
}

#[test]
fn leaves_a_branch_alone_that_somebody_made_meanwhile() {
    let w = World::new("raced");
    w.noted(&w.publisher);
    let (job, plan) = w.asked();
    w.hub(&["branch", BRANCH, "main"]);
    let state = w.yes(job, &plan);
    assert!(
        matches!(&state, State::Exists { branch, pull: None } if branch == BRANCH),
        "{state:?}"
    );
    assert_eq!(w.hub(&["rev-parse", BRANCH]), w.hub(&["rev-parse", "main"]));
    assert!(!w.gh("opened").exists() && w.publisher.unfinished().is_empty());
}

#[test]
fn a_push_without_an_answer_is_left_as_it_is() {
    let w = World::new("unclear");
    w.noted(&w.publisher);
    // The branch is there when this runs, and git waits for it.
    w.hook("post-receive", "sleep 60");
    let mut setup = w.setup();
    setup.network = Duration::from_secs(8);
    let job = w.start_with(setup);
    let plan = w.plan(job);
    let state = w.yes(job, &plan);
    let none = matches!(&state, State::Failed { fate, .. } if *fate == Fate::NoPull);
    assert!(none, "{state:?}");
    assert_eq!((posts(&w), w.publisher.unfinished().len()), (0, 1));
}

/// Says yes, and has another account signed in while the branch is looked up for the last time.
fn switched_at_the_last_look(w: &World, mut setup: Setup, switch: impl Fn()) -> State {
    setup.finder.given = w.watched().finder.given;
    let job = w.start_with(setup);
    let plan = w.plan(job);
    w.hook("post-receive", "printf ls-remote > ../../../gh/pause");
    w.publisher
        .confirm(job, plan.ask, Answers::default())
        .unwrap();
    w.paused();
    switch();
    w.go_on("pause");
    w.rest(job)
}

#[test]
fn says_when_gh_opened_it_as_another_account() {
    let w = World::new("switched-late");
    let state = switched_at_the_last_look(&w, w.setup(), || {
        fs::write(w.gh("login"), "\"another\"").unwrap()
    });
    assert!(
        matches!(&state, State::Opened { pull, contents: Contents::Reviewed, stranger: true, .. }
            if pull.number == 7),
        "{state:?}"
    );
    assert_eq!(w.publisher.unfinished()[0].pull, Some(7));
}

/// GitHub as the app asks it with its own sign-in, for as long as the tests run: an account is who
/// has the token of its name. It opens a pull request with `status`, whatever is in its answer.
/// Notes every request.
fn own_sign_in(
    w: &World,
    who: Arc<Mutex<&'static str>>,
    status: u16,
) -> (Setup, Arc<Mutex<Vec<String>>>) {
    use std::io::Write;
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let api_base = format!("http://{}", listener.local_addr().unwrap());
    let asked = Arc::new(Mutex::new(vec![]));
    let (notes, dir) = (asked.clone(), w.dir.clone());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let got = stand_in::whole(&mut stream);
            let line = got.lines().next().unwrap().to_owned();
            let who = if got.contains("Bearer another") {
                "another"
            } else {
                "someone"
            };
            let account = json!({ "login": who, "id": if who == "someone" { 1 } else { 2 } });
            let none = json!({ "nodes": [], "pageInfo": { "hasNextPage": false } });
            let (status, body) = match &*line {
                "GET /user HTTP/1.1" => (200, account),
                "GET /repos/Tam-ma/flows HTTP/1.1" => (
                    200,
                    json!({ "full_name": "Tam-ma/flows", "permissions": { "push": true } }),
                ),
                "POST /graphql HTTP/1.1" => {
                    (200, json!({ "data": { "repository": { "open": none } } }))
                }
                "POST /repos/Tam-ma/flows/pulls HTTP/1.1" => {
                    let head = git(&dir.join("hub/Tam-ma/flows.git"), &["rev-parse", BRANCH]);
                    let head = json!({ "sha": head });
                    (
                        status,
                        json!({ "number": 7, "head": head, "user": account }),
                    )
                }
                _ => (200, json!([])),
            };
            let body = body.to_string();
            notes.lock().unwrap().push(line);
            let length = body.len();
            let head =
                format!("HTTP/1.1 {status} X\r\nContent-Length: {length}\r\nConnection: close");
            write!(stream, "{head}\r\n\r\n{body}").unwrap();
        }
    });
    let mut setup = w.setup();
    setup.auth = PublishAuth::AppToken {
        login: "someone".into(),
        token: Arc::new(move || {
            let token = who.lock().unwrap().to_string();
            Ok(tamma_flow_editor_lib::github::secret::Token::new(token).unwrap())
        }),
        api_base,
    };
    (setup, asked)
}

#[test]
fn opens_nothing_as_another_account_with_the_apps_own_sign_in() {
    let w = World::new("switched-token");
    let who = Arc::new(Mutex::new("someone"));
    let (setup, asked) = own_sign_in(&w, who.clone(), 201);
    let state = switched_at_the_last_look(&w, setup, || *who.lock().unwrap() = "another");
    let State::Failed { message, fate, .. } = &state else {
        panic!("{state:?}");
    };
    assert!(message.contains("another is signed in"), "{message}");
    assert_eq!(*fate, Fate::NoPull);
    let asked = asked.lock().unwrap();
    assert_eq!(asked.last().unwrap(), "GET /user HTTP/1.1");
    assert!(!asked.iter().any(|l| l.contains("/pulls")), "{asked:?}");
}

#[test]
fn a_publish_that_breaks_down_ends_and_leaves_its_note() {
    let w = World::new("breaks-down");
    let who = Arc::new(Mutex::new("someone"));
    let (setup, _) = own_sign_in(&w, who.clone(), 201);
    let state = switched_at_the_last_look(&w, setup, || {
        // The token can't be asked for any more: that panics in the middle of the publish.
        let who = who.clone();
        let _ = std::thread::spawn(move || {
            let _held = who.lock().unwrap();
            panic!("a made-up breakdown");
        })
        .join();
        for note in fs::read_dir(w.unfinished()).unwrap().flatten() {
            if note.path().extension().is_some_and(|x| x == "json") {
                fs::remove_file(note.path()).unwrap();
            }
        }
    });
    assert!(
        matches!(&state, State::Failed { fate, unnoted: None, .. } if *fate == Fate::Unknown),
        "{state:?}"
    );
    assert!(!w.publisher.is_busy());
    assert_eq!(w.publisher.unfinished().len(), 1);
}

#[test]
fn a_number_in_an_answer_that_went_wrong_is_no_pull_request() {
    // Each answer has the number, the reviewed commit and the account.
    for (status, ends) in [
        (201, None),
        (422, Some((Fate::NoPull, Some(Never::Refused)))),
        (502, Some((Fate::Unknown, None))),
    ] {
        let w = World::new(&format!("contradicts-{status}"));
        let (setup, asked) = own_sign_in(&w, Arc::new(Mutex::new("someone")), status);
        let job = w.start_with(setup);
        let plan = w.plan(job);
        let state = w.yes(job, &plan);
        let left = w.publisher.unfinished();
        match (&state, ends) {
            (State::Opened { contents, .. }, None) => {
                assert_eq!((*contents, left.len()), (Contents::Reviewed, 0));
            }
            (State::Failed { fate, .. }, Some(ends)) => {
                assert_eq!(((*fate, left[0].never), left[0].pull), (ends, None));
            }
            _ => panic!("{status}: {state:?}"),
        }
        // Who it is was asked right before, and there is only the one request after.
        let asked = asked.lock().unwrap();
        let [.., user, open] = &asked[..] else {
            panic!("{asked:?}")
        };
        assert_eq!(user, "GET /user HTTP/1.1");
        assert_eq!(open, "POST /repos/Tam-ma/flows/pulls HTTP/1.1");
    }
}

/// How many pull requests the app asked GitHub for.
fn posts(w: &World) -> usize {
    w.calls().iter().filter(|c| c.contains("POST")).count()
}

#[test]
fn one_editor_at_a_time_writes_to_github() {
    let w = World::new("two-editors");
    w.noted(&w.publisher);
    let job = w.start_with(w.watched());
    let plan = w.plan(job);
    fs::write(w.gh("pause"), "push").unwrap();
    w.publisher
        .confirm(job, plan.ask, Answers::default())
        .unwrap();
    w.paused();
    // The branch is being sent. Another editor finds the note, and cannot forget it now.
    let other = w.beside();
    let left = other.publisher.unfinished().remove(0);
    let mark = left.mark.as_deref().unwrap();
    let forget = || other.publisher.forget(left.place, &left.name, mark);
    assert!(forget().unwrap_err().message.contains("in use right now"));
    // A publish of its own waits for its turn too, before anything is sent or noted.
    let elsewhere = "lite/other-pack/1.0.0.json";
    w.put("checkout", elsewhere, &text("other-pack", "1.0.0", "fine"));
    let mut request = other.request();
    request.flows = vec![other.chosen(elsewhere, "New.")];
    let second = starts(&other.publisher, other.setup(), request).unwrap();
    let asked = other.plan(second);
    let State::Failed { fate, .. } = other.yes(second, &asked) else {
        panic!();
    };
    assert_eq!(fate, Fate::Busy);
    assert!(!w.branches().contains("other-pack"));
    assert_eq!(other.publisher.unfinished().len(), 1);

    w.go_on("pause");
    let state = w.rest(job);
    assert!(matches!(state, State::Opened { .. }), "{state:?}");
    // It let go, and what the other one still shows is gone: not by being forgotten.
    assert_eq!(forget().unwrap_err().kind, ErrorKind::Missing);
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
    assert_eq!(next.unfinished()[0].name, plan.commit);
}

#[test]
fn refuses_before_it_starts_what_it_must_not_publish() {
    let w = World::new("refuses");
    let refuse = |request: Request| starts(&w.publisher, w.setup(), request).unwrap_err();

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
    let job = starts(&w.publisher, setup, w.request()).unwrap();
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
    let job = starts(&w.publisher, setup, request).unwrap();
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
