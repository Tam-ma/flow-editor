//! After the pull request is open: the app merges it by itself, once all that was agreed to still
//! holds. `gh` is the stand-in, which merges in the folder that GitHub is here.

use crate::world::*;
use serde_json::{json, Value};
use std::fs;
use std::time::{Duration, Instant};
use tamma_flow_editor_lib::publish::merge::{Follow, Merge, Passed, Stage};
use tamma_flow_editor_lib::publish::{Finish, Publisher, Setup, State};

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
        auth: None,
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
    assert_eq!(
        serde_json::to_value(&m).unwrap()["merged"],
        json!(w.hub(&["rev-parse", "main"]))
    );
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
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        // The note of what reviews found is beside them.
        .filter(|p| p.file_stem().unwrap() != "findings")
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
    other["kept"]["files"][0]["sha256"] = json!("0".repeat(64));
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
            r#"[{"type":"merge_queue"},{"type":"required_status_checks","ruleset_id":1,"parameters":{"strict_required_status_checks_policy":true,"required_status_checks":[{"context":"ok"}]}}]"#,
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

/// The note of the one merge.
fn note(w: &World) -> std::path::PathBuf {
    w.dir.join("data/merges/7.json")
}

fn rules(w: &World, strict: bool, check: Value) {
    let rules = json!([{ "type": "required_status_checks", "ruleset_id": 1, "parameters": {
        "strict_required_status_checks_policy": strict, "required_status_checks": [check] } }]);
    fs::write(w.gh("rules"), rules.to_string()).unwrap();
}

/// Has another editor look at it once, as if for the first time, and gives how it stood then.
fn look(w: &World, fresh: &[u8]) -> Merge {
    let before = calls(w, "pullRequest(number");
    fs::write(note(w), fresh).unwrap();
    let p = another(w);
    let end = Instant::now() + Duration::from_secs(30);
    while calls(w, "pullRequest(number") == before {
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(5));
    }
    let m = until(&p, |m| {
        !matches!(m.stage, Stage::Waiting { why: None, .. } | Stage::Merging)
    });
    p.stop(Duration::from_secs(10));
    m
}

/// Another editor on this computer, which goes on with the same notes.
fn another(w: &World) -> Publisher {
    let p = Publisher::default();
    w.noted(&p);
    p.follow(follow(w));
    p
}

#[test]
fn nothing_but_a_success_of_ok_itself_lets_it_through() {
    let w = opened("only-ok");
    let wrong = |conclusion: &str| check("ok", Some(conclusion));
    let mut theirs = check("ok", PASSED);
    theirs["checkSuite"]["app"]["databaseId"] = json!(1);
    let mut nobodys = check("ok", PASSED);
    nobodys["checkSuite"] = Value::Null;
    let status = json!({ "__typename": "StatusContext", "context": "ok", "state": "SUCCESS", "targetUrl": null });
    let all = [
        json!([wrong("SKIPPED")]),
        json!([wrong("NEUTRAL")]),
        json!([theirs, check("other", PASSED)]),
        json!([nobodys]),
        json!([status]),
        // One of two runs is not both.
        json!([check("ok", PASSED), wrong("SKIPPED")]),
        json!([check("OK", PASSED), check("ok ", PASSED)]),
    ];
    let fresh = fs::read(note(&w)).unwrap();
    // Whatever main's rules ask for.
    for (asked, some) in [
        (
            json!({ "context": "ok", "integration_id": 15368 }),
            all.len(),
        ),
        (json!({ "context": "ok" }), 3),
        (json!({ "context": "other" }), 3),
    ] {
        rules(&w, true, asked);
        for nodes in &all[..some] {
            checks(&w, "*", nodes.clone());
            let m = look(&w, &fresh);
            assert_eq!(calls(&w, "/merge"), 0, "{nodes}");
            assert!(!matches!(m.stage, Stage::Merged { .. }), "{nodes}");
        }
    }
    checks(
        &w,
        "*",
        json!([check("ok", PASSED), check("other", PASSED)]),
    );
    let m = look(&w, &fresh);
    assert!(matches!(m.stage, Stage::Merged { .. }), "{m:?}");
}

#[test]
fn merges_only_where_a_branch_must_have_mains_newest() {
    let w = opened("not-strict");
    checks(&w, "*", json!([check("ok", PASSED)]));
    let ok = json!({ "context": "ok", "integration_id": 15368 });
    rules(&w, false, ok.clone());
    w.publisher.follow(follow(&w));
    waits(&w.publisher, "newest");
    // Nor where the person can get round that, or nobody can say so.
    for ruleset in [
        json!({ "enforcement": "active", "current_user_can_bypass": "always" }),
        json!({ "enforcement": "active", "current_user_can_bypass": "pull_requests_only" }),
        json!({ "enforcement": "evaluate", "current_user_can_bypass": "never" }),
        json!({}),
    ] {
        fs::write(w.gh("ruleset"), ruleset.to_string()).unwrap();
        rules(&w, true, ok.clone());
        looks(&w);
        assert_eq!(calls(&w, "/merge"), 0, "{ruleset}");
    }
    fs::remove_file(w.gh("ruleset")).unwrap();
    until(&w.publisher, |m| matches!(m.stage, Stage::Merged { .. }));
}

#[test]
fn takes_in_a_main_that_moves_at_the_last_moment() {
    // After the first time the rules are read, and after the last.
    for after in [1, 2] {
        let w = opened(&format!("last-moment-{after}"));
        let tip = w.hub(&["rev-parse", BRANCH]);
        checks(&w, "*", json!([check("ok", PASSED)]));
        fs::write(w.gh("moves-main"), after.to_string()).unwrap();
        w.publisher.follow(follow(&w));
        let m = until(&w.publisher, |m| {
            !matches!(m.stage, Stage::Waiting { .. } | Stage::Merging)
        });
        assert!(matches!(m.stage, Stage::Merged { .. }), "{m:?}");
        assert_eq!(m.updates, 1);
        assert!(!w.gh("moves-main").exists());
        // What is merged has the main that moved.
        assert_eq!(w.hub(&["rev-parse", "main^2^1"]), tip);
        assert_eq!(w.hub(&["log", "-1", "--format=%s", "main^1"]), "theirs");
    }
}

#[test]
fn a_stop_in_one_editor_stops_the_other() {
    let w = opened("two-stop");
    let next = another(&w);
    w.publisher.follow(follow(&w));
    waits(&next, "have not started");
    // One of them is as far as the rules, and knows of no stop.
    fs::write(w.gh("pause"), "rules/branches").unwrap();
    checks(&w, "*", json!([check("ok", PASSED)]));
    let end = Instant::now() + Duration::from_secs(30);
    let _ = fs::remove_file(w.gh("paused"));
    while !w.gh("paused").exists() {
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(5));
    }
    // Whichever of the two it is: the other one is told.
    let idle = Publisher::default();
    w.noted(&idle);
    idle.stop_merge(7).unwrap();
    fs::remove_file(w.gh("pause")).unwrap();
    std::thread::sleep(Duration::from_millis(1500));
    for p in [&w.publisher, &next, &idle] {
        stops(p, "You stopped it");
    }
    assert_eq!(calls(&w, "/merge"), 0);
    // And goes on in both when one of them says so.
    next.resume_merge(7).unwrap();
    until(&w.publisher, |m| matches!(m.stage, Stage::Merged { .. }));
    until(&next, |m| matches!(m.stage, Stage::Merged { .. }));
    assert_eq!(calls(&w, "/merge"), 1);
}

#[test]
fn two_editors_do_everything_once() {
    let w = opened("two-editors");
    let next = another(&w);
    w.publisher.follow(follow(&w));
    waits(&next, "have not started");
    w.push("README.md", "more");
    let m = until(&next, |m| m.updates > 0);
    looks(&w);
    let now = until(&w.publisher, |_| true);
    assert_eq!((now.updates, &now.commit), (1, &m.commit));
    assert_eq!(w.hub(&["rev-parse", BRANCH]), m.commit);
    // Both would merge now, and are held right before.
    fs::write(w.gh("pause"), "rules/branches").unwrap();
    checks(&w, &m.commit, json!([check("ok", PASSED)]));
    let end = Instant::now() + Duration::from_secs(30);
    while !w.gh("paused").exists() {
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(5));
    }
    std::thread::sleep(Duration::from_millis(500));
    fs::remove_file(w.gh("pause")).unwrap();
    until(&next, |m| matches!(m.stage, Stage::Merged { .. }));
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(calls(&w, "/merge"), 1);
    // The one that goes on ends, and the other one takes over.
    let w = opened("two-editors-next");
    let first = another(&w);
    looks(&w);
    let next = another(&w);
    first.stop(Duration::from_secs(10));
    checks(&w, "*", json!([check("ok", PASSED)]));
    until(&next, |m| matches!(m.stage, Stage::Merged { .. }));
}

#[test]
fn merges_nothing_by_a_note_that_is_not_whole() {
    let w = opened("note-damaged");
    // It has looked once: the note has all there can be in it.
    w.publisher.follow(follow(&w));
    waits(&w.publisher, "have not started");
    w.publisher.stop(Duration::from_secs(10));
    let text = fs::read_to_string(note(&w)).unwrap();
    let whole: Value = serde_json::from_str(&text).unwrap();
    checks(&w, "*", json!([check("ok", PASSED)]));
    let mut bad = vec![
        ("no JSON".to_owned(), text[..text.len() / 2].to_owned()),
        ("empty".into(), String::new()),
        ("no format".into(), whole["kept"].to_string()),
        (
            "a key twice".into(),
            text.replacen("{", "{\"format\":1,", 1),
        ),
    ];
    let kept = |key: &str, value: Value| {
        let mut other = whole.clone();
        other["kept"][key] = value;
        (key.to_owned(), other.to_string())
    };
    let mut newer = whole.clone();
    newer["format"] = json!(2);
    bad.push(("a newer format".into(), newer.to_string()));
    let file = whole["kept"]["files"][0].clone();
    let before = whole["kept"]["before"][0].clone();
    bad.extend([
        kept("before", json!([])),
        kept("before", json!([before, before])),
        kept(
            "before",
            json!([{ "path": "lite/other/1.0.0.json", "sha256": file["sha256"] }]),
        ),
        kept("files", json!([])),
        kept("files", json!([file, file])),
        kept("files", json!([{ "path": FILE, "sha256": "0" }])),
        kept(
            "files",
            json!([{ "path": "../x/1.1.0.json", "sha256": file["sha256"] }]),
        ),
        kept("base", json!("main")),
        kept("next", json!(" ")),
        kept("commit", json!("HEAD")),
        kept("branch", json!("main")),
        kept("pull", json!(8)),
        kept("url", json!("https://example.invalid/")),
        kept("account", json!("")),
        kept("author", json!("Some One")),
        kept("block", json!("")),
        kept("more", json!("than this app knows")),
        kept("updates", json!(-1)),
    ]);
    for key in whole["kept"].as_object().unwrap().keys() {
        let mut other = whole.clone();
        other["kept"].as_object_mut().unwrap().remove(key);
        bad.push((format!("without {key}"), other.to_string()));
    }
    for (what, text) in bad {
        fs::write(note(&w), &text).unwrap();
        let next = another(&w);
        let all = next.merges();
        let [m] = &all[..] else {
            panic!("{what}: {all:?}")
        };
        assert!(
            matches!(&m.stage, Stage::Stopped { why, again: false } if why.contains("still open")),
            "{what}: {m:?}"
        );
        assert_eq!(m.pull, 7);
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(calls(&w, "/merge"), 0, "{what}");
        assert!(next.resume_merge(7).is_err());
        next.stop(Duration::from_secs(10));
        assert_eq!(
            fs::read_to_string(note(&w)).unwrap(),
            text,
            "it is left as it is"
        );
    }
    // It can be forgotten.
    let next = another(&w);
    next.forget_merge(7).unwrap();
    assert!(next.merges().is_empty() && !note(&w).exists());
}

#[test]
fn merges_nothing_of_a_source_that_is_on_hold_now() {
    let w = opened("held-source");
    let mut held: Value = serde_json::from_slice(&fs::read(note(&w)).unwrap()).unwrap();
    held["kept"]["folders"] = json!(["brain"]);
    held["kept"]["branch"] = json!("flow/brain-sample-pack-1.1.0");
    fs::write(note(&w), held.to_string()).unwrap();
    checks(&w, "*", json!([check("ok", PASSED)]));
    let _p = another(&w);
    let m = stops(&w.publisher, "on hold");
    assert!(matches!(m.stage, Stage::Stopped { again: true, .. }));
    assert_eq!(calls(&w, "/merge"), 0);
}

#[test]
fn keeps_the_first_note_until_the_next_one_is_there() {
    let w = World::new("no-note");
    w.noted(&w.publisher);
    let (job, plan) = w.asked();
    // Nothing can be written where this merge is to be noted.
    let note = w.dir.join("data/merges/7.json");
    fs::create_dir_all(note.join("in-the-way")).unwrap();
    let state = w.yes(job, &plan);
    let State::Failed { message, .. } = &state else {
        panic!("{state:?}")
    };
    assert!(
        message.contains("#7") && message.contains("is open"),
        "{message}"
    );
    assert_eq!(w.publisher.unfinished().len(), 1);
    // Once it can be, the publish is finished with the pull request that is there.
    fs::remove_dir_all(&note).unwrap();
    let there = json!([{ "number": 7, "html_url": "https://github.com/Tam-ma/flows/pull/7", "head": { "sha": plan.commit } }]);
    fs::write(w.gh("pulls"), there.to_string()).unwrap();
    let job = w
        .publisher
        .finish(w.setup(), &plan.commit, Finish::Open)
        .unwrap();
    let again = w.plan(job);
    assert!(matches!(
        w.yes(job, &again),
        State::Opened { already: true, .. }
    ));
    assert_eq!(w.publisher.merges().len(), 1);
    assert!(w.publisher.unfinished().is_empty());
}

#[test]
fn finds_every_stage_again_in_the_next_editor() {
    let w = opened("stages");
    let again = |w: &World, is: fn(&Stage) -> bool| {
        let here = w.publisher.merges();
        assert!(is(&here[0].stage), "{here:?}");
        let next = Publisher::default();
        w.noted(&next);
        assert_eq!(next.merges(), here);
    };
    again(&w, |s| matches!(s, Stage::Waiting { why: None, .. }));
    checks(&w, "*", json!([check("ok", None)]));
    w.publisher.follow(follow(&w));
    waits(&w.publisher, "waiting for ok");
    w.publisher.stop_merge(7).unwrap();
    again(&w, |s| matches!(s, Stage::Stopped { again: true, .. }));
    checks(&w, "*", json!([check("ok", PASSED)]));
    // The editor ends while GitHub is told.
    fs::write(w.gh("pause"), "/merge").unwrap();
    w.publisher.resume_merge(7).unwrap();
    until(&w.publisher, |m| m.stage == Stage::Merging);
    again(&w, |s| *s == Stage::Merging);
    assert!(w.publisher.stop_merge(7).is_err(), "it is too late");
    fs::remove_file(w.gh("pause")).unwrap();
    until(&w.publisher, |m| matches!(m.stage, Stage::Merged { .. }));
    again(&w, |s| matches!(s, Stage::Merged { .. }));
}

#[test]
fn merges_only_the_pull_request_that_it_opened() {
    let w = opened("not-ours");
    let body = w.opened()["body"].as_str().unwrap().to_owned();
    checks(&w, "*", json!([check("ok", PASSED)]));
    let fresh = fs::read(note(&w)).unwrap();
    let (text, block) = body.split_once("<!-- tamma-flow-review -->").unwrap();
    let mark = "<!-- tamma-flow-review -->";
    for says in [
        json!({ "author": { "login": "other" } }),
        json!({ "author": null }),
        json!({ "headRefName": "flow/lite-other-1.0.0" }),
        json!({ "isCrossRepository": true }),
        json!({ "headRepository": { "nameWithOwner": "other/flows" } }),
        json!({ "headRepository": null }),
        json!({ "body": null }),
        json!({ "body": text }),
        json!({ "body": body.replace("made-up-1", "made-up-2") }),
        json!({ "body": format!("{body}and more") }),
        json!({ "body": format!("{mark}{block}\n{body}") }),
    ] {
        pull(&w, says.clone());
        let m = look(&w, &fresh);
        assert!(
            matches!(&m.stage, Stage::Stopped { why, again: false } if why.contains("GitHub")),
            "{says}: {m:?}"
        );
        assert!(m.url.ends_with("/pull/7"));
        assert_eq!(calls(&w, "/merge"), 0, "{says}");
    }
    // A word in the text before the block is the person's to change, and GitHub ends lines its way.
    pull(
        &w,
        json!({ "body": format!("Typo fixed. {}", body.replace('\n', "\r\n")) }),
    );
    let m = look(&w, &fresh);
    assert!(matches!(m.stage, Stage::Merged { .. }), "{m:?}");
}

#[test]
fn takes_no_pull_request_for_its_own_that_somebody_else_opened() {
    for (key, value) in [
        ("author", json!("other")),
        ("from", json!("other/flows")),
        ("body", json!("Mine.")),
        ("body", Value::Null),
    ] {
        let w = World::new(&format!("adopts-{key}-{}", value.is_null()));
        w.noted(&w.publisher);
        let (job, plan) = w.asked();
        let there = |sha: &str| {
            let mut one = json!({ "number": 9, "html_url": "https://github.com/Tam-ma/flows/pull/9", "head": { "sha": sha } });
            one[key] = value.clone();
            fs::write(w.gh("pulls"), json!([one]).to_string()).unwrap();
        };
        // GitHub refuses ours, for there is one already.
        there(&plan.commit);
        fs::write(w.gh("refuses"), "").unwrap();
        let state = w.yes(job, &plan);
        let State::Failed { message, .. } = &state else {
            panic!("{key}: {state:?}")
        };
        assert!(
            message.contains("https://github.com/Tam-ma/flows/pull/9"),
            "{message}"
        );
        assert!(w.publisher.merges().is_empty());
        assert!(w.branches().contains(BRANCH), "theirs is on it");
    }
    // The same when an earlier publish is finished.
    let w = World::new("adopts-later");
    w.noted(&w.publisher);
    fs::write(w.gh("refuses"), "").unwrap();
    w.hub(&["config", "receive.denyDeletes", "true"]);
    assert!(matches!(w.confirmed(), State::Failed { .. }));
    let plan = w.publisher.unfinished().remove(0);
    let there = json!([{ "number": 9, "html_url": "https://github.com/Tam-ma/flows/pull/9", "author": "other", "head": { "sha": plan.commit } }]);
    fs::write(w.gh("pulls"), there.to_string()).unwrap();
    let job = w
        .publisher
        .finish(w.setup(), &plan.commit, Finish::Open)
        .unwrap();
    let State::Failed { message, .. } = w.rest(job) else {
        panic!()
    };
    assert!(message.contains("/pull/9"), "{message}");
    assert!(w.publisher.merges().is_empty());
}

#[test]
fn says_when_somebody_else_merged_other_files_and_not_that_it_is_published() {
    let w = opened("merged-by-another");
    // While the editor was closed, somebody put other files on the branch and merged it.
    let main = w.hub(&["rev-parse", "refs/heads/main"]);
    let other = w.hub(&[
        "commit-tree",
        "-p",
        BRANCH,
        "-m",
        "other files",
        &format!("{main}^{{tree}}"),
    ]);
    w.hub(&["update-ref", &format!("refs/heads/{BRANCH}"), &other]);
    let merged = w.hub(&[
        "commit-tree",
        "-p",
        &main,
        "-p",
        &other,
        "-m",
        "Merge pull request #7",
        &format!("{other}^{{tree}}"),
    ]);
    w.hub(&["update-ref", "refs/heads/main", &merged]);
    pull(
        &w,
        json!({ "state": "MERGED", "mergeCommit": { "oid": merged }, "headRefOid": other }),
    );
    w.publisher.follow(follow(&w));
    let m = until(&w.publisher, |m| {
        matches!(m.stage, Stage::Merged { .. } | Stage::Stopped { .. })
    });
    assert!(
        matches!(&m.stage, Stage::Stopped { why, again: false } if why.contains("somebody else")),
        "{m:?}"
    );
    assert_eq!(calls(&w, "/merge"), 0);
}

#[test]
fn is_not_published_when_it_was_merged_into_another_branch() {
    let w = opened("merged-elsewhere");
    // Somebody pointed the pull request at another branch, and merged it there as it was.
    let head = w.hub(&["rev-parse", BRANCH]);
    let main = w.hub(&["rev-parse", "refs/heads/main"]);
    let merged = w.hub(&[
        "commit-tree",
        "-p",
        &main,
        "-p",
        &head,
        "-m",
        "Merge pull request #7",
        &format!("{head}^{{tree}}"),
    ]);
    w.hub(&["update-ref", "refs/heads/other", &merged]);
    pull(
        &w,
        json!({ "state": "MERGED", "baseRefName": "other", "mergeCommit": { "oid": merged } }),
    );
    w.publisher.follow(follow(&w));
    let m = until(&w.publisher, |m| {
        matches!(m.stage, Stage::Merged { .. } | Stage::Stopped { .. })
    });
    assert!(
        matches!(&m.stage, Stage::Stopped { why, again: false } if why.contains("main")),
        "{m:?}"
    );
}

#[test]
fn is_not_published_when_its_own_merge_went_into_another_branch() {
    let w = opened("retargeted");
    // Somebody points it at another branch right before the app merges it: GitHub says yes.
    fs::write(w.gh("retargeted"), "").unwrap();
    checks(&w, "*", json!([check("ok", PASSED)]));
    w.publisher.follow(follow(&w));
    let m = until(&w.publisher, |m| {
        matches!(m.stage, Stage::Merged { .. } | Stage::Stopped { .. })
    });
    assert!(
        matches!(&m.stage, Stage::Stopped { why, again: false } if why.contains("not into main")),
        "{m:?}"
    );
    assert_eq!(calls(&w, "/merge"), 1);
}

/// Its record, damaged on this computer: all that is known of it is its number.
fn damaged(name: &str) -> World {
    let w = opened(name);
    fs::write(note(&w), "{ damaged").unwrap();
    let [m] = &w.publisher.merges()[..] else {
        panic!()
    };
    assert!(m.commit.is_empty() && m.pull == 7, "{m:?}");
    w
}

fn closes(w: &World) -> usize {
    calls(w, "state=closed")
}

#[test]
fn a_damaged_record_closes_its_open_pull_request_and_is_forgotten() {
    let w = damaged("damaged-open");
    assert_eq!(w.publisher.close_merge(&follow(&w), 7).unwrap(), None);
    assert_eq!(closes(&w), 1);
    assert!(w.publisher.merges().is_empty());
}

#[test]
fn a_damaged_record_of_a_closed_pull_request_is_only_forgotten() {
    let w = damaged("damaged-closed");
    pull(&w, json!({ "state": "CLOSED" }));
    assert_eq!(w.publisher.close_merge(&follow(&w), 7).unwrap(), None);
    assert_eq!(closes(&w), 0);
    assert!(w.publisher.merges().is_empty());
}

#[test]
fn a_damaged_record_of_a_merged_pull_request_says_what_became_of_it() {
    for (into, says) in [("main", "merged into main"), ("other", "not into main")] {
        let w = damaged(&format!("damaged-merged-{into}"));
        let head = w.hub(&["rev-parse", BRANCH]);
        let main = w.hub(&["rev-parse", "refs/heads/main"]);
        let tree = format!("{head}^{{tree}}");
        let merged = w.hub(&[
            "commit-tree",
            "-p",
            &main,
            "-p",
            &head,
            "-m",
            "Merge",
            &tree,
        ]);
        w.hub(&["update-ref", &format!("refs/heads/{into}"), &merged]);
        fs::write(w.gh("merged"), json!(merged).to_string()).unwrap();
        pull(&w, json!({ "baseRefName": into }));
        let said = w.publisher.close_merge(&follow(&w), 7).unwrap();
        assert!(
            said.as_deref().is_some_and(|s| s.contains(says)),
            "{said:?}"
        );
        // Nothing to close: the record stays until it is forgotten.
        assert_eq!(closes(&w), 0);
        assert_eq!(w.publisher.merges().len(), 1);
    }
}

#[test]
fn a_damaged_record_is_kept_when_its_pull_request_cannot_be_closed() {
    let w = damaged("damaged-refused");
    fs::write(w.gh("refuses-close"), "").unwrap();
    let e = w.publisher.close_merge(&follow(&w), 7).unwrap_err();
    assert!(e.message.contains("HTTP 422"), "{e}");
    assert_eq!(w.publisher.merges().len(), 1);
}

#[test]
fn a_damaged_record_closes_nothing_that_is_not_its_own() {
    let w = damaged("damaged-theirs");
    // Another account opened the pull request of that number.
    pull(&w, json!({ "author": { "login": "another" } }));
    let e = w.publisher.close_merge(&follow(&w), 7).unwrap_err();
    assert!(e.message.contains("another"), "{e}");
    assert_eq!(closes(&w), 0);
    assert_eq!(w.publisher.merges().len(), 1);
}

#[test]
fn closes_only_what_a_damaged_record_is_of() {
    let w = opened("whole-record");
    assert!(w.publisher.close_merge(&follow(&w), 7).is_err());
    assert_eq!(closes(&w), 0);
    assert_eq!(w.publisher.merges().len(), 1);
}
