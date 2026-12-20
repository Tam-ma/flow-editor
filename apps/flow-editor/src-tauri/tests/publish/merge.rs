//! After the pull request is open: the app merges it by itself, once all that was agreed to still
//! holds. `gh` is the stand-in, which merges in the folder that GitHub is here.

use crate::world::*;
use serde_json::{json, Value};
use std::fs;
use std::time::{Duration, Instant};
use tamma_flow_editor_lib::publish::merge::{Follow, Merge, Passed, Stage};
use tamma_flow_editor_lib::publish::{Publisher, Setup, State};

fn follow(w: &World) -> Follow {
    let Setup {
        target,
        finder,
        network,
        ..
    } = w.setup();
    Follow {
        target,
        finder,
        network,
        every: Duration::from_millis(30),
    }
}

fn until(p: &Publisher, good: impl Fn(&Merge) -> bool) -> Merge {
    let end = Instant::now() + Duration::from_secs(60);
    loop {
        let all = p.merges();
        if let Some(m) = all.iter().find(|m| good(m)) {
            return m.clone();
        }
        assert!(Instant::now() < end, "{all:?}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn waits(p: &Publisher, for_: &str) -> Merge {
    until(
        p,
        |m| matches!(&m.stage, Stage::Waiting { why: Some(why), .. } if why.contains(for_)),
    )
}

fn stops(p: &Publisher, for_: &str) -> Merge {
    until(
        p,
        |m| matches!(&m.stage, Stage::Stopped { why, .. } if why.contains(for_)),
    )
}

fn check(name: &str, conclusion: Option<&str>) -> Value {
    let status = if conclusion.is_some() {
        "COMPLETED"
    } else {
        "IN_PROGRESS"
    };
    json!({ "__typename": "CheckRun", "name": name, "status": status, "conclusion": conclusion,
            "detailsUrl": "https://github.com/Tam-ma/flows/actions/runs/1",
            "checkSuite": { "app": { "databaseId": 15368 } } })
}

/// What GitHub says of the checks, at each commit or at any.
fn checks(w: &World, at: &str, all: Value) {
    let next = w.gh("checks.next");
    fs::write(&next, json!({ at: all }).to_string()).unwrap();
    fs::rename(next, w.gh("checks")).unwrap();
}

fn pull(w: &World, says: Value) {
    let next = w.gh("pull.next");
    fs::write(&next, says.to_string()).unwrap();
    fs::rename(next, w.gh("pull")).unwrap();
}

fn calls(w: &World, word: &str) -> usize {
    let all = fs::read_to_string(w.gh("calls")).unwrap();
    all.lines().filter(|l| l.contains(word)).count()
}

/// Some more looks at GitHub.
fn looks(w: &World) {
    let before = calls(w, "pullRequest(number");
    let end = Instant::now() + Duration::from_secs(30);
    while calls(w, "pullRequest(number") < before + 3 {
        assert!(Instant::now() < end, "it looks no more");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn opened(name: &str) -> World {
    let w = World::new(name);
    w.noted(&w.publisher);
    let state = w.confirmed();
    assert!(matches!(state, State::Opened { .. }), "{state:?}");
    w
}

const PASSED: Option<&str> = Some("SUCCESS");

#[test]
fn merges_the_reviewed_files_once_every_check_has_passed() {
    let w = opened("merges");
    let tip = w.hub(&["rev-parse", BRANCH]);
    w.publisher.follow(follow(&w));
    // No check yet is no pass, and neither is one that main does not ask for.
    let m = waits(&w.publisher, "have not started");
    assert_eq!((m.pull, &m.commit, &*m.account), (7, &tip, "someone"));
    checks(&w, "*", json!([check("other", PASSED)]));
    waits(&w.publisher, "ok");
    checks(&w, "*", json!([check("ok", PASSED), check("other", None)]));
    let m = waits(&w.publisher, "other");
    let Stage::Waiting {
        checks: shown,
        blocked,
        ..
    } = &m.stage
    else {
        panic!()
    };
    assert_eq!(
        shown.iter().map(|c| c.passed).collect::<Vec<_>>(),
        [Passed::Yes, Passed::NotYet]
    );
    assert!(!blocked);
    looks(&w);
    assert_eq!(calls(&w, "/merge"), 0);

    checks(
        &w,
        "*",
        json!([check("ok", PASSED), check("other", Some("SKIPPED"))]),
    );
    let m = until(&w.publisher, |m| matches!(m.stage, Stage::Merged { .. }));
    let Stage::Merged { commit } = &m.stage else {
        panic!()
    };
    assert_eq!(*commit, w.hub(&["rev-parse", "main"]));
    assert_eq!(w.hub(&["rev-parse", "main^2"]), tip);
    let [call] = &fs::read_to_string(w.gh("calls"))
        .unwrap()
        .lines()
        .filter(|l| l.contains("/merge"))
        .map(str::to_owned)
        .collect::<Vec<_>>()[..]
    else {
        panic!()
    };
    assert!(
        call.contains(&format!("sha={tip}")) && call.contains("merge_method=merge"),
        "{call}"
    );
    assert!(!call.contains("--admin") && !call.contains("--auto"));
    // Nothing more is asked of it, and it can be forgotten.
    w.publisher.forget_merge(7).unwrap();
    assert!(w.publisher.merges().is_empty());
}

#[test]
fn stops_at_a_failed_check_and_goes_on_when_told() {
    let w = opened("check-fails");
    checks(&w, "*", json!([check("ok", Some("FAILURE"))]));
    w.publisher.follow(follow(&w));
    let m = stops(&w.publisher, "ok");
    assert!(matches!(m.stage, Stage::Stopped { again: true, .. }));
    checks(&w, "*", json!([check("ok", PASSED)]));
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(
        w.hub(&["rev-parse", "main"]),
        w.hub(&["rev-parse", &format!("{BRANCH}^")])
    );
    w.publisher.resume_merge(7).unwrap();
    until(&w.publisher, |m| matches!(m.stage, Stage::Merged { .. }));
}

#[test]
fn never_merges_what_it_did_not_send() {
    let w = opened("head-changed");
    checks(&w, "*", json!([check("ok", PASSED)]));
    // Somebody adds to the branch.
    let other = w.hub(&[
        "commit-tree",
        "-p",
        BRANCH,
        "-m",
        "more",
        &format!("{BRANCH}^{{tree}}"),
    ]);
    w.hub(&["update-ref", &format!("refs/heads/{BRANCH}"), &other]);
    w.publisher.follow(follow(&w));
    let m = stops(&w.publisher, "somebody");
    assert!(matches!(m.stage, Stage::Stopped { again: false, .. }));
    assert_eq!(calls(&w, "/merge"), 0);
    assert!(w.publisher.resume_merge(7).is_err());
}

#[test]
fn takes_in_main_when_it_moved_and_waits_for_the_checks_of_that() {
    let w = opened("main-moved");
    let tip = w.hub(&["rev-parse", BRANCH]);
    w.push("README.md", "more");
    let main = w.hub(&["rev-parse", "main"]);
    checks(&w, &tip, json!([check("ok", PASSED)]));
    w.publisher.follow(follow(&w));
    let m = until(&w.publisher, |m| m.commit != tip);
    assert_eq!(m.updates, 1);
    waits(&w.publisher, "have not started");
    // A merge of main, over what was there: nothing is sent by force.
    assert_eq!(w.hub(&["rev-parse", BRANCH]), m.commit);
    assert_eq!(w.hub(&["rev-parse", &format!("{BRANCH}^1")]), tip);
    assert_eq!(w.hub(&["rev-parse", &format!("{BRANCH}^2")]), main);
    assert_eq!(
        w.hub(&["diff", "--name-status", "main", BRANCH]),
        format!("A\t{FILE}")
    );
    let by = w.hub(&["log", "-1", "--format=%ae %ce", BRANCH]);
    assert_eq!(
        by,
        "1+someone@users.noreply.github.com 1+someone@users.noreply.github.com"
    );
    looks(&w);
    assert_eq!(calls(&w, "/merge"), 0);
    checks(&w, &m.commit, json!([check("ok", PASSED)]));
    until(&w.publisher, |m| matches!(m.stage, Stage::Merged { .. }));
    assert!(w.hub(&["show", "main:README.md"]).contains("more"));
}

#[test]
fn asks_for_a_new_review_when_main_changed_what_it_was_about() {
    // The version before it; the same version; and a newer one.
    for (version, says) in [
        ("1.0.1", "review"),
        ("1.1.0", "already"),
        ("1.2.0", "newer"),
    ] {
        let w = opened(&format!("main-changed-{version}"));
        checks(&w, "*", json!([check("ok", PASSED)]));
        w.push(
            &format!("lite/sample-pack/{version}.json"),
            &text("sample-pack", version, "theirs"),
        );
        w.publisher.follow(follow(&w));
        let m = stops(&w.publisher, says);
        assert!(
            matches!(m.stage, Stage::Stopped { again: false, .. }),
            "{m:?}"
        );
        assert_eq!((m.updates, calls(&w, "/merge")), (0, 0));
    }
}

#[test]
fn takes_in_main_only_so_many_times() {
    let w = opened("rounds");
    w.publisher.follow(follow(&w));
    for n in 1.. {
        w.push("README.md", &format!("more {n}"));
        let m = until(&w.publisher, |m| {
            m.updates == n || matches!(m.stage, Stage::Stopped { .. })
        });
        if let Stage::Stopped { why, again, .. } = &m.stage {
            assert!(why.contains("keeps changing") && *again, "{why}");
            assert_eq!(m.updates, 5);
            break;
        }
        assert!(n < 7);
    }
}

#[test]
fn the_person_can_stop_it_and_it_stays_stopped() {
    let w = opened("stopped");
    w.publisher.follow(follow(&w));
    waits(&w.publisher, "have not started");
    w.publisher.stop_merge(7).unwrap();
    stops(&w.publisher, "You stopped it");
    checks(&w, "*", json!([check("ok", PASSED)]));
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(calls(&w, "/merge"), 0);
    // Also in the next editor.
    let next = Publisher::default();
    w.noted(&next);
    next.follow(follow(&w));
    stops(&next, "You stopped it");
    next.resume_merge(7).unwrap();
    until(&next, |m| matches!(m.stage, Stage::Merged { .. }));
    assert!(next.stop_merge(7).is_err(), "it is merged");
}

#[test]
fn goes_on_in_the_next_editor_from_a_note_without_any_flow_text() {
    let w = opened("next-editor");
    // It has looked once, and knows that the branch has main's newest.
    w.publisher.follow(follow(&w));
    waits(&w.publisher, "have not started");
    w.publisher.stop(Duration::from_secs(10));
    let dir = w.dir.join("data/merges");
    let files: Vec<_> = fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .map(|e| e.path())
        .collect();
    let [note] = &files[..] else {
        panic!("{files:?}")
    };
    let text = fs::read_to_string(note).unwrap();
    assert!(
        !text.contains("fine") && !text.contains("The card"),
        "{text}"
    );
    checks(&w, "*", json!([check("ok", PASSED)]));
    // What it says is not taken on trust: these are not the files that were reviewed.
    let mut other: Value = serde_json::from_str(&text).unwrap();
    other["files"][0]["sha256"] = json!("0".repeat(64));
    fs::write(note, other.to_string()).unwrap();
    let next = Publisher::default();
    w.noted(&next);
    next.follow(follow(&w));
    stops(&next, "review");
    assert_eq!(calls(&w, "/merge"), 0);
    next.stop(Duration::from_secs(10));

    fs::write(note, text).unwrap();
    let next = Publisher::default();
    w.noted(&next);
    next.follow(follow(&w));
    until(&next, |m| matches!(m.stage, Stage::Merged { .. }));
}

#[test]
fn says_what_holds_it_and_gets_round_nothing() {
    let w = opened("held");
    checks(&w, "*", json!([check("ok", PASSED)]));
    let held = |says: Value, why: &str| {
        pull(&w, says);
        let m = waits(&w.publisher, why);
        assert!(
            matches!(m.stage, Stage::Waiting { blocked: true, .. }),
            "{m:?}"
        );
    };
    pull(&w, json!({ "isDraft": true }));
    w.publisher.follow(follow(&w));
    held(json!({ "isDraft": true }), "draft");
    held(
        json!({ "reviewDecision": "CHANGES_REQUESTED", "mergeStateStatus": "BLOCKED" }),
        "changes",
    );
    held(
        json!({ "reviewDecision": "REVIEW_REQUIRED", "mergeStateStatus": "BLOCKED" }),
        "approval",
    );
    held(
        json!({ "reviewThreads": { "nodes": [{ "isResolved": false }] }, "mergeStateStatus": "BLOCKED" }),
        "conversation",
    );
    held(json!({ "mergeStateStatus": "BLOCKED" }), "rule");
    // Another account than the one that said yes.
    fs::write(w.gh("login"), "\"other\"").unwrap();
    held(json!({}), "other");
    // What main asks for cannot be read, or is nothing, or a queue merges. At no moment is nothing
    // in its way, or it would be merged, and rightly.
    fs::write(w.gh("rules"), "no").unwrap();
    fs::remove_file(w.gh("login")).unwrap();
    for (rules, why) in [
        ("no", "cannot be read"),
        ("[]", "asks for no check"),
        (
            r#"[{"type":"merge_queue"},{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"ok"}]}}]"#,
            "queue",
        ),
    ] {
        fs::write(w.gh("rules.next"), rules).unwrap();
        fs::rename(w.gh("rules.next"), w.gh("rules")).unwrap();
        waits(&w.publisher, why);
    }
    looks(&w);
    assert_eq!(calls(&w, "/merge"), 0);
    // A check of the right name that another app made is not the one main asks for.
    let mut other = check("ok", PASSED);
    other["checkSuite"]["app"]["databaseId"] = json!(1);
    checks(&w, "*", json!([other]));
    looks(&w);
    fs::remove_file(w.gh("rules")).unwrap();
    waits(&w.publisher, "has not started");
    // Closed is the end of it.
    pull(&w, json!({ "state": "CLOSED" }));
    stops(&w.publisher, "closed");
    assert_eq!(calls(&w, "/merge"), 0);
}

#[test]
fn knows_that_it_was_merged_when_the_answer_got_lost() {
    let w = opened("merge-lost");
    checks(&w, "*", json!([check("ok", PASSED)]));
    fs::write(w.gh("loses-merge"), "").unwrap();
    w.publisher.follow(follow(&w));
    until(&w.publisher, |m| matches!(m.stage, Stage::Merged { .. }));
    assert_eq!(calls(&w, "/merge"), 1);
    // A refusal is told in GitHub's words.
    let w = opened("merge-refused");
    checks(&w, "*", json!([check("ok", PASSED)]));
    fs::write(w.gh("refuses-merge"), "").unwrap();
    w.publisher.follow(follow(&w));
    stops(&w.publisher, "Repository rule violations");
}
