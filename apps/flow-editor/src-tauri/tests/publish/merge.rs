//! After the pull request is open: the app only looks at it, and says how it stands. People merge it
//! on GitHub. `gh` is the stand-in for that.

use crate::world::*;
use serde_json::{json, Value};
use std::fs;
use std::time::{Duration, Instant};
use tamma_flow_editor_lib::publish::merge::{Follow, Merge, Passed, Stage};
use tamma_flow_editor_lib::publish::review::Answers;
use tamma_flow_editor_lib::publish::{
    Contents, Fate, Plan, Publisher, Settled, Setup, Standing, State,
};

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

/// Somebody merges it on GitHub, as it is there.
fn merged_there(w: &World) -> String {
    let (main, head) = (w.hub(&["rev-parse", "main"]), w.hub(&["rev-parse", BRANCH]));
    let tree = w.hub(&["merge-tree", "--write-tree", "main", BRANCH]);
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
    w.hub(&["update-ref", "refs/heads/main", &merged]);
    let next = w.gh("merged.next");
    fs::write(&next, json!(merged).to_string()).unwrap();
    fs::rename(next, w.gh("merged")).unwrap();
    merged
}

/// Nothing was sent since the pull request was opened: no merge, and nothing on a branch.
fn sent_nothing(w: &World, main: &str, tip: &str) {
    assert_eq!(calls(w, "PUT"), 0);
    assert_eq!(calls(w, "/merge"), 0);
    assert_eq!(calls(w, "PATCH"), 0);
    assert_eq!(calls(w, "POST"), 1, "the one that opened it");
    assert_eq!(w.hub(&["rev-parse", "main"]), main);
    assert_eq!(w.hub(&["rev-parse", BRANCH]), tip);
}

#[test]
fn never_merges_and_says_how_it_stands() {
    let w = opened("never-merges");
    let (main, tip) = (w.hub(&["rev-parse", "main"]), w.hub(&["rev-parse", BRANCH]));
    w.publisher.follow(follow(&w));
    let m = waits(&w.publisher, "names no checks");
    assert_eq!((m.pull, &m.commit, &*m.account), (7, &tip, "someone"));
    checks(&w, "*", json!([check("ok", PASSED), check("other", None)]));
    let m = waits(&w.publisher, "waiting for other");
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
    checks(&w, "*", json!([check("ok", Some("FAILURE"))]));
    waits(&w.publisher, "did not pass: ok");
    // Everything is green, and nothing on GitHub holds it: it still waits for people.
    checks(
        &w,
        "*",
        json!([check("ok", PASSED), check("other", PASSED)]),
    );
    let m = waits(&w.publisher, "GitHub allows the merge");
    assert!(matches!(m.stage, Stage::Waiting { blocked: true, .. }));
    looks(&w);
    sent_nothing(&w, &main, &tip);

    let merged = merged_there(&w);
    let m = until(&w.publisher, |m| matches!(m.stage, Stage::Merged { .. }));
    assert_eq!(serde_json::to_value(&m).unwrap()["merged"], json!(merged));
    // Nothing more is asked of it, and it can be forgotten.
    w.publisher.forget_merge(7).unwrap();
    assert!(w.publisher.merges().is_empty());
}

#[test]
fn follows_a_branch_that_somebody_changed_and_looks_at_what_was_merged() {
    let w = opened("head-changed");
    checks(&w, "*", json!([check("ok", PASSED)]));
    // Somebody takes main into the branch, as GitHub's own button does.
    w.push("README.md", "more");
    let main = w.hub(&["rev-parse", "main"]);
    let tree = w.hub(&["merge-tree", "--write-tree", "main", BRANCH]);
    let other = w.hub(&[
        "commit-tree",
        "-p",
        BRANCH,
        "-p",
        &main,
        "-m",
        "Update",
        &tree,
    ]);
    w.hub(&["update-ref", &format!("refs/heads/{BRANCH}"), &other]);
    w.publisher.follow(follow(&w));
    let m = waits(&w.publisher, "was changed since it was reviewed");
    assert!(matches!(m.stage, Stage::Waiting { blocked: true, .. }));
    looks(&w);
    sent_nothing(&w, &main, &other);
    // The files are still those that were reviewed.
    merged_there(&w);
    until(&w.publisher, |m| matches!(m.stage, Stage::Merged { .. }));
}

#[test]
fn leaves_the_branch_alone_when_main_moves() {
    let w = opened("main-moved");
    let tip = w.hub(&["rev-parse", BRANCH]);
    w.push("README.md", "more");
    let main = w.hub(&["rev-parse", "main"]);
    checks(&w, &tip, json!([check("ok", PASSED)]));
    w.publisher.follow(follow(&w));
    let m = waits(&w.publisher, "GitHub allows the merge");
    assert_eq!((m.updates, &m.commit), (0, &tip));
    looks(&w);
    sent_nothing(&w, &main, &tip);
    pull(&w, json!({ "mergeStateStatus": "DIRTY" }));
    waits(&w.publisher, "conflicts with main");
}

#[test]
fn the_person_can_stop_watching_it_and_it_stays_stopped() {
    let w = opened("stopped");
    w.publisher.follow(follow(&w));
    waits(&w.publisher, "names no checks");
    w.publisher.stop_merge(7).unwrap();
    stops(&w.publisher, "You stopped watching it");
    merged_there(&w);
    std::thread::sleep(Duration::from_millis(200));
    stops(&w.publisher, "You stopped watching it");
    // Also in the next editor.
    let next = Publisher::default();
    w.noted(&next);
    next.follow(follow(&w));
    stops(&next, "You stopped watching it");
    next.resume_merge(7).unwrap();
    until(&next, |m| matches!(m.stage, Stage::Merged { .. }));
    assert!(next.stop_merge(7).is_err(), "it is merged");
}

#[test]
fn goes_on_in_the_next_editor_from_a_note_without_any_flow_text() {
    let w = opened("next-editor");
    // It has looked once, and knows that the branch has main's newest.
    w.publisher.follow(follow(&w));
    waits(&w.publisher, "names no checks");
    w.publisher.stop(Duration::from_secs(10));
    let dir = w.dir.join("data/pulls");
    let files: Vec<_> = fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    let [note] = &files[..] else {
        panic!("{files:?}")
    };
    let text = fs::read_to_string(note).unwrap();
    assert!(
        !text.contains("fine") && !text.contains("The card"),
        "{text}"
    );
    merged_there(&w);
    // What it says is not taken on trust: these are not the files that were reviewed.
    let mut other: Value = serde_json::from_str(&text).unwrap();
    other["kept"]["files"][0]["sha256"] = json!("0".repeat(64));
    fs::write(note, other.to_string()).unwrap();
    let next = Publisher::default();
    w.noted(&next);
    next.follow(follow(&w));
    stops(&next, "other contents");
    next.stop(Duration::from_secs(10));

    fs::write(note, text).unwrap();
    let next = Publisher::default();
    w.noted(&next);
    next.follow(follow(&w));
    until(&next, |m| matches!(m.stage, Stage::Merged { .. }));
}

#[test]
fn says_what_holds_it() {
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
        json!({ "reviewThreads": { "nodes": [{ "isResolved": false }], "pageInfo": { "hasNextPage": false } }, "mergeStateStatus": "BLOCKED" }),
        "conversation",
    );
    // Nothing says why: no people are named, and none are waited for.
    pull(&w, json!({ "mergeStateStatus": "BLOCKED" }));
    let m = waits(&w.publisher, "GitHub holds it back and doesn't say why");
    assert!(matches!(m.stage, Stage::Waiting { blocked: false, .. }));
    held(json!({ "mergeStateStatus": "BEHIND" }), "newest main");
    pull(&w, json!({ "mergeStateStatus": "UNKNOWN" }));
    let m = waits(&w.publisher, "has not said yet");
    assert!(matches!(m.stage, Stage::Waiting { blocked: false, .. }));
    // It conflicts, whether or not any check runs then.
    checks(&w, "*", json!([]));
    held(json!({ "mergeStateStatus": "DIRTY" }), "conflicts");
    // Half an answer is none, and is asked again.
    for half in [
        json!({ "state": "MERGED", "mergeCommit": null }),
        json!({ "state": "OPEN?" }),
    ] {
        pull(&w, half);
        let m = waits(&w.publisher, "does not say clearly");
        assert!(matches!(m.stage, Stage::Waiting { unknown: true, .. }));
        held(json!({ "isDraft": true }), "draft");
    }
    // Closed is the end of it.
    pull(&w, json!({ "state": "CLOSED" }));
    stops(&w.publisher, "closed");
    assert_eq!(calls(&w, "/merge"), 0);
}

/// The note of the one merge.
fn note(w: &World) -> std::path::PathBuf {
    w.dir.join("data/pulls/7.json")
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
    let m = until(&p, |m| !matches!(m.stage, Stage::Waiting { why: None, .. }));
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

/// A publish whose branch was sent, and whose pull request GitHub was told to open and names none
/// of: with what is noted.
fn left(name: &str) -> (World, Plan) {
    let w = World::new(name);
    w.noted(&w.publisher);
    fs::write(w.gh("refuses"), "").unwrap();
    assert!(matches!(w.confirmed(), State::Failed { .. }));
    fs::remove_file(w.gh("refuses")).unwrap();
    let plan = w.publisher.unfinished().remove(0);
    (w, plan)
}

/// Somebody puts another commit on the branch on GitHub.
fn changed_there(w: &World) -> String {
    let (tree, tip) = (
        w.hub(&["rev-parse", "main^{tree}"]),
        w.hub(&["rev-parse", BRANCH]),
    );
    let other = w.hub(&["commit-tree", "-p", &tip, "-m", "Other", &tree]);
    w.hub(&["update-ref", &format!("refs/heads/{BRANCH}"), &other]);
    other
}

/// The pull request of the branch, as GitHub lists it.
fn listed(w: &World, plan: &Plan, says: Value) {
    let mut one = json!({ "number": 9, "html_url": "https://github.com/Tam-ma/flows/pull/9",
        "head": { "sha": plan.commit }, "body": plan.body });
    for (key, value) in says.as_object().unwrap() {
        one[key] = value.clone();
    }
    fs::write(w.gh("pulls"), json!([one]).to_string()).unwrap();
}

#[test]
fn opens_nothing_for_a_branch_that_was_changed_while_it_asked() {
    let w = World::new("changed-while-asked");
    w.noted(&w.publisher);
    w.hook("post-receive", "echo '\"another\"' > ../../../gh/login");
    let (job, plan) = w.asked();
    let State::Confirm { plan: again } = w.yes(job, &plan) else {
        panic!()
    };
    let other = changed_there(&w);
    let State::Failed { message, fate, .. } = w.yes(job, &again) else {
        panic!()
    };
    assert!(message.contains("somebody changed the branch"), "{message}");
    assert_eq!(fate, Fate::NotOpened);
    assert_eq!(calls(&w, "POST"), 0, "nothing was opened");
    assert_eq!(w.hub(&["rev-parse", BRANCH]), other, "theirs is left");
    assert!(w.publisher.merges().is_empty() && w.publisher.unfinished().is_empty());
}

/// What the record says of the pull request's contents: when it was opened, and now.
fn facts(m: &Merge) -> (Option<&str>, Option<&str>) {
    (m.opened.as_deref(), m.head.as_deref())
}

#[test]
fn a_branch_changed_while_github_opens_it_is_no_success_and_stays_known() {
    let w = World::new("changed-while-opened");
    w.noted(&w.publisher);
    let found = json!({ "files": [FILE], "findings": [{ "file": FILE, "pointer": "/title",
        "severity": "must_fix", "message": "It says nothing.", "change": "Say more." }] });
    fs::write(w.gh("answer"), found.to_string()).unwrap();
    let (job, plan) = w.asked();
    fs::write(w.gh("pause"), "POST").unwrap();
    let kept: Answers =
        serde_json::from_value(json!({ "kept": [{ "finding": 0, "reason": "Meant." }] })).unwrap();
    w.publisher.confirm(job, plan.ask, kept).unwrap();
    // GitHub has the request, and has not opened anything yet.
    w.until(job, |_| w.gh("paused").exists());
    let other = changed_there(&w);
    fs::remove_file(w.gh("pause")).unwrap();
    let state = w.rest(job);
    let State::Opened { opened, now, .. } = &state else {
        panic!("{state:?}")
    };
    assert_eq!((*opened, *now), (Contents::Other, Contents::Other));
    // What was reviewed is not what was opened, so what was found is not done with.
    let findings = fs::read_to_string(w.dir.join("data/merges/findings.json")).unwrap();
    assert!(findings.contains("It says nothing."), "{findings}");
    // It is still said after a restart, and when the branch is back at what was reviewed.
    let w = w.restarted();
    assert_eq!(
        facts(&w.publisher.merges()[0]),
        (Some(&*other), Some(&*other))
    );
    w.hub(&["update-ref", &format!("refs/heads/{BRANCH}"), &plan.commit]);
    w.publisher.follow(follow(&w));
    let m = waits(&w.publisher, "names no checks");
    assert_eq!(facts(&m), (Some(&*other), Some(&*plan.commit)));
}

#[test]
fn does_not_know_what_was_opened_when_github_does_not_say() {
    let w = World::new("opened-at-none");
    w.noted(&w.publisher);
    let (job, plan) = w.asked();
    fs::write(w.gh("opens"), "{\"head\":null}").unwrap();
    let State::Opened { opened, now, .. } = w.yes(job, &plan) else {
        panic!()
    };
    assert_eq!((opened, now), (Contents::Unknown, Contents::Unknown));
    let w = w.restarted();
    assert_eq!(facts(&w.publisher.merges()[0]), (None, None));
}

#[test]
fn a_lost_answer_is_followed_by_what_github_has_and_never_removes_the_branch() {
    let (closed, merged) = (
        json!({ "state": "closed" }),
        json!({ "state": "closed", "merged_at": "2026-12-20T10:00:00Z" }),
    );
    for (name, says, is) in [
        ("closed", closed, Standing::Closed),
        ("merged", merged, Standing::Merged),
        ("open", json!({}), Standing::Open),
    ] {
        // At once, and only after a restart: GitHub names none before.
        for late in [false, true] {
            let w = World::new(&format!("lost-{name}-{late}"));
            w.noted(&w.publisher);
            let first = if late { Value::Null } else { says.clone() };
            fs::write(w.gh("loses-answer"), first.to_string()).unwrap();
            let (job, plan) = w.asked();
            let mut state = w.yes(job, &plan);
            let w = w.restarted();
            if late {
                let fate = Fate::Unknown;
                assert!(
                    matches!(&state, State::Failed { fate: f, .. } if *f == fate),
                    "{name}: {state:?}"
                );
                assert_eq!(w.publisher.unfinished()[0].attempted, Some(true));
                assert!(w.branches().contains(BRANCH), "{name}");
                listed(&w, &plan, json!({ "number": 7 }));
                let mut there: Value =
                    serde_json::from_str(&fs::read_to_string(w.gh("pulls")).unwrap()).unwrap();
                for (key, value) in says.as_object().unwrap() {
                    there[0][key] = value.clone();
                }
                fs::write(w.gh("pulls"), there.to_string()).unwrap();
                state = w.finished(&plan);
            }
            let State::Opened {
                pull,
                standing,
                opened,
                now,
                ..
            } = &state
            else {
                panic!("{name}: {state:?}")
            };
            assert_eq!((pull.number, *standing), (7, is));
            // What it was opened with is not known from what it has now.
            assert_eq!((*opened, *now), (Contents::Unknown, Contents::Reviewed));
            assert!(w.branches().contains(BRANCH), "{name}");
            assert_eq!(calls(&w, "POST"), 1);
            assert!(w.publisher.unfinished().is_empty());
            let m = &w.publisher.merges()[0];
            assert_eq!(facts(m), (None, Some(&*plan.commit)));
            let ended = matches!(&m.stage, Stage::Stopped { why, .. } if why.contains("closed"));
            assert_eq!(ended, is == Standing::Closed, "{m:?}");
        }
    }
}

#[test]
fn a_crash_after_github_was_told_leaves_the_branch_and_one_before_does_not() {
    let w = World::new("crash");
    w.noted(&w.publisher);
    let (job, plan) = w.asked();
    fs::write(w.gh("pause"), "POST").unwrap();
    w.publisher
        .confirm(job, plan.ask, Answers::default())
        .unwrap();
    w.until(job, |_| w.gh("paused").exists());
    // This is what a crash leaves: it was on the disk before GitHub was told.
    let note: Value = serde_json::from_slice(&fs::read(w.left(&plan.commit)).unwrap()).unwrap();
    assert_eq!(note["kept"]["attempted"], true);
    fs::remove_file(w.gh("pause")).unwrap();
    w.rest(job);

    // A note of an earlier version does not say it, and so it may have been.
    let (w, plan) = World::unasked("crash-old");
    let mut note: Value = serde_json::from_slice(&fs::read(w.left(&plan.commit)).unwrap()).unwrap();
    assert_eq!(note["kept"]["attempted"], false);
    note["kept"].as_object_mut().unwrap().remove("attempted");
    fs::write(w.left(&plan.commit), note.to_string()).unwrap();
    let State::Failed { fate, .. } = w.finished(&plan) else {
        panic!()
    };
    assert_eq!(fate, Fate::Unknown);
    assert!(w.branches().contains(BRANCH));
    assert_eq!(w.publisher.unfinished().len(), 1);
}

#[cfg(unix)]
#[test]
fn github_is_told_nothing_when_that_cannot_be_noted_first() {
    use std::os::unix::fs::PermissionsExt;
    let w = World::new("cannot-note");
    w.noted(&w.publisher);
    // The branch is there, and nothing more can be written.
    w.hook("post-receive", "chmod 500 ../../../data/unfinished");
    let state = w.confirmed();
    let dir = w.dir.join("data/unfinished");
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).unwrap();
    let State::Failed { fate, message, .. } = &state else {
        panic!("{state:?}")
    };
    assert_eq!((*fate, calls(&w, "POST")), (Fate::NotOpened, 0));
    // The branch is gone, and its note could not go: that is said too.
    assert!(
        message.contains("could not be removed from this computer"),
        "{message}"
    );
    assert_eq!(w.branches(), "main");
}

#[test]
fn an_earlier_publish_of_the_same_files_is_not_taken_for_this_one() {
    let (w, plan) = left("same-again");
    // Closed long ago, with the same review in its text, and of another commit.
    let other = "c".repeat(40);
    let body = plan.body.replace(&plan.commit, &other);
    listed(
        &w,
        &plan,
        json!({ "state": "closed", "head": { "sha": other }, "body": body }),
    );
    let State::Failed { fate, .. } = w.finished(&plan) else {
        panic!()
    };
    assert_eq!(fate, Fate::Unknown);
    assert_eq!(w.publisher.unfinished().len(), 1);
}

#[test]
fn never_removes_a_branch_that_has_a_pull_request() {
    let finish = |w: &World, plan: &Plan| {
        let before = calls(w, "POST");
        let state = w.finished(plan);
        assert_eq!(calls(w, "POST"), before, "none is ever opened");
        assert!(w.branches().contains(BRANCH));
        state
    };
    let unknown = |state: State| {
        let State::Failed { fate, pull, .. } = state else {
            panic!("{state:?}")
        };
        assert_eq!(fate, Fate::Unknown);
        pull.map(|p| p.number)
    };
    // Somebody opened one by hand, before GitHub was told anything: it is theirs.
    let (w, plan) = World::unasked("by-hand");
    listed(&w, &plan, json!({ "author": "other", "body": null }));
    let State::Failed { fate, pull, .. } = finish(&w, &plan) else {
        panic!()
    };
    assert_eq!((fate, pull.unwrap().number), (Fate::NotOpened, 9));
    assert!(w.publisher.unfinished().is_empty());

    // Somebody pointed it at another branch: the person looks at it.
    let (w, plan) = left("retargeted");
    listed(&w, &plan, json!({ "base": "next" }));
    assert_eq!(unknown(finish(&w, &plan)), Some(9));
    assert_eq!(w.publisher.unfinished().len(), 1);

    // GitHub cannot say, or leaves something out: the branch and its note stay.
    for says in [
        json!({ "author": null }),
        json!({ "from": null }),
        json!({ "body": null }),
    ] {
        listed(&w, &plan, says);
        assert_eq!(unknown(finish(&w, &plan)), Some(9));
    }
    for says in [
        json!({ "number": null }),
        json!({ "head": { "sha": null } }),
    ] {
        listed(&w, &plan, says);
        assert_eq!(unknown(finish(&w, &plan)), None);
    }
    fs::write(w.gh("no-answer"), "").unwrap();
    assert_eq!(unknown(finish(&w, &plan)), None);
    fs::remove_file(w.gh("no-answer")).unwrap();
    // Nor when nobody is signed in: there may be one.
    fs::write(w.gh("signed-out"), "").unwrap();
    assert_eq!(unknown(finish(&w, &plan)), None);
    fs::remove_file(w.gh("signed-out")).unwrap();
    assert_eq!(w.publisher.unfinished().len(), 1);
    // It is the app's own, opened just before a crash: it is not removed, and is followed.
    listed(&w, &plan, json!({ "number": 7 }));
    assert!(matches!(finish(&w, &plan), State::Opened { .. }));
    assert!(w.publisher.unfinished().is_empty());
    assert_eq!(w.publisher.merges().len(), 1);
}

#[test]
fn a_note_is_forgotten_on_this_computer_only_and_only_as_it_was_shown() {
    let (w, plan) = World::unasked("forget");
    let file = w.left(&plan.commit);
    let whole = fs::read(&file).unwrap();
    let before = calls(&w, "");
    let forget = |shown: &Plan| {
        let mark = shown.mark.as_deref().unwrap();
        w.publisher.forget(&shown.commit, mark)
    };
    // It is shown as damaged, and can be read by the time the person says so.
    fs::write(&file, "{ damaged").unwrap();
    let damaged = w.publisher.unfinished().remove(0);
    assert!(damaged.broken.is_some());
    fs::write(&file, &whole).unwrap();
    let e = forget(&damaged).unwrap_err();
    assert!(e.message.contains("look again"), "{e}");
    assert_eq!(fs::read(&file).unwrap(), whole);
    assert!(w.branches().contains(BRANCH));
    // Finishing does nothing to a damaged one.
    fs::write(&file, "{ damaged").unwrap();
    assert!(matches!(w.finished(&plan), State::Failed { .. }));
    assert_eq!(fs::read_to_string(&file).unwrap(), "{ damaged");
    // While another editor sends something, nothing is forgotten.
    let lock = fs::File::options()
        .write(true)
        .open(file.with_file_name("sending.lock"))
        .unwrap();
    lock.lock().unwrap();
    assert!(forget(&damaged)
        .unwrap_err()
        .message
        .contains("another editor"));
    lock.unlock().unwrap();
    forget(&damaged).unwrap();
    assert!(!file.exists() && w.publisher.unfinished().is_empty());
    // Gone already is as good.
    forget(&damaged).unwrap();
    // One that can be read is forgotten in the same way, and GitHub was neither asked nor told.
    fs::write(&file, &whole).unwrap();
    forget(&w.publisher.unfinished()[0]).unwrap();
    assert!(!file.exists());
    assert_eq!(calls(&w, ""), before);
    assert!(w.branches().contains(BRANCH));
    // A name that is no commit leads nowhere, not even to a file that is named like one.
    let outside = file.parent().unwrap().with_file_name("elsewhere");
    fs::create_dir(&outside).unwrap();
    let theirs = outside.join(file.file_name().unwrap());
    fs::write(&theirs, "{ damaged").unwrap();
    let mark = damaged.mark.as_deref().unwrap();
    let full = theirs.with_extension("");
    for name in [
        "../merges/findings",
        &format!("../elsewhere/{}", plan.commit),
        full.to_str().unwrap(),
    ] {
        w.publisher.forget(name, mark).unwrap();
        assert!(theirs.exists(), "{name}");
    }
}

#[test]
fn a_note_that_cannot_be_read_now_is_not_damaged_and_stays() {
    let (w, plan) = World::unasked("cannot-read");
    let file = w.left(&plan.commit);
    let away = file.with_extension("away");
    fs::rename(&file, &away).unwrap();
    // What is there cannot be read as a file, by anybody.
    fs::create_dir(&file).unwrap();
    let shown = w.publisher.unfinished().remove(0);
    assert!(shown.mark.is_none());
    assert!(shown.broken.unwrap().contains("cannot be read now"));
    assert!(w.publisher.forget(&plan.commit, "").is_err());
    let State::Failed { fate, .. } = w.finished(&plan) else {
        panic!()
    };
    assert_eq!(fate, Fate::Unknown);
    // And then it can.
    fs::remove_dir(&file).unwrap();
    fs::rename(&away, &file).unwrap();
    assert_eq!(w.publisher.unfinished(), [plan]);
    // The same of the record of a pull request.
    let w = opened("cannot-read-pull");
    fs::remove_file(note(&w)).unwrap();
    fs::create_dir(note(&w)).unwrap();
    let m = w.publisher.merges().remove(0);
    assert!(
        matches!(&m.stage, Stage::Waiting { unknown: true, .. }),
        "{m:?}"
    );
    assert!(w.publisher.forget_merge(7).is_err());
}

#[cfg(unix)]
#[test]
fn says_when_a_note_could_not_be_removed() {
    use std::os::unix::fs::PermissionsExt;
    let (w, plan) = World::unasked("cannot-remove");
    let dir = w.dir.join("data/unfinished");
    let allow = |mode| fs::set_permissions(&dir, fs::Permissions::from_mode(mode)).unwrap();
    allow(0o500);
    let done = w
        .publisher
        .forget(&plan.commit, plan.mark.as_deref().unwrap());
    allow(0o700);
    let io = tamma_flow_editor_lib::flows::ErrorKind::Io;
    assert_eq!(done.unwrap_err().kind, io);
    assert_eq!(w.publisher.unfinished(), [plan]);
    // The same of the record of a pull request.
    let w = opened("cannot-remove-pull");
    w.publisher.stop_merge(7).unwrap();
    let dir = w.dir.join("data/pulls");
    let allow = |mode| fs::set_permissions(&dir, fs::Permissions::from_mode(mode)).unwrap();
    allow(0o500);
    let done = w.publisher.forget_merge(7);
    allow(0o700);
    assert_eq!(done.unwrap_err().kind, io);
    assert_eq!(w.publisher.merges().len(), 1);
    w.publisher.forget_merge(7).unwrap();
    assert!(w.publisher.merges().is_empty());
}

#[test]
fn a_publish_that_is_done_does_not_come_back_as_unfinished() {
    // It ended between the record of its pull request and the removal of its note.
    let (w, plan) = left("both");
    let was = fs::read(w.left(&plan.commit)).unwrap();
    listed(&w, &plan, json!({ "number": 7 }));
    assert!(matches!(w.finished(&plan), State::Opened { .. }));
    fs::write(w.left(&plan.commit), was).unwrap();
    let w = w.restarted();
    assert!(w.publisher.unfinished().is_empty());
    // It goes on, so neither is forgotten.
    assert!(w.publisher.forget_merge(7).is_err());
    assert!(w.left(&plan.commit).exists());
    fs::write(
        w.gh("opened"),
        json!({ "head": BRANCH, "body": plan.body }).to_string(),
    )
    .unwrap();
    merged_there(&w);
    w.publisher.follow(follow(&w));
    until(&w.publisher, |m| matches!(m.stage, Stage::Merged { .. }));
    w.publisher.forget_merge(7).unwrap();
    assert!(w.publisher.merges().is_empty() && w.publisher.unfinished().is_empty());
    assert!(!w.left(&plan.commit).exists());
    // And once more is as good.
    w.publisher.forget_merge(7).unwrap();
}

#[test]
fn a_publish_that_is_finished_leaves_a_stop_of_another_editor() {
    let (w, plan) = left("finish-after-stop");
    listed(&w, &plan, json!({ "number": 7 }));
    let file = w.left(&plan.commit);
    let text = fs::read(&file).unwrap();
    let finish = || w.finished(&plan);
    finish();
    w.publisher.stop_merge(7).unwrap();
    // The other editor had not dropped its note yet: what became of it is known all the same.
    fs::write(&file, text).unwrap();
    assert!(w.publisher.unfinished().is_empty());
    let how = Settled::Already;
    assert_eq!(finish(), State::Settled { how });
    assert!(!file.exists());
    stops(&w.publisher, "You stopped watching it");
}

/// Puts the note where an earlier version of the app keeps it, and gives both places.
fn as_before(w: &World) -> (std::path::PathBuf, Vec<u8>) {
    let (old, text) = (w.dir.join("data/merges/7.json"), fs::read(note(w)).unwrap());
    fs::rename(note(w), &old).unwrap();
    (old, text)
}

#[test]
fn a_new_pull_request_is_noted_where_an_earlier_version_does_not_look() {
    let w = opened("new-folder");
    assert!(note(&w).exists());
    assert!(!w.dir.join("data/merges/7.json").exists());
}

#[test]
fn moves_the_notes_of_an_earlier_version_only_when_none_goes_on_with_them() {
    let w = opened("old-notes");
    let (old, text) = as_before(&w);
    let damaged = old.with_file_name("8.json");
    fs::write(&damaged, "{ damaged").unwrap();
    let findings = old.with_file_name("findings.json");
    fs::write(&findings, "theirs").unwrap();
    // An earlier version is open, and holds this for as long as it goes on with them.
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(old.with_file_name("merges.lock"))
        .unwrap();
    lock.lock().unwrap();
    let next = another(&w);
    std::thread::sleep(Duration::from_millis(300));
    assert!(next.merges().is_empty());
    assert_eq!(fs::read(&old).unwrap(), text);
    assert_eq!(calls(&w, "pullRequest(number"), 0);
    // It ends.
    lock.unlock().unwrap();
    waits(&next, "names no checks");
    let end = Instant::now() + Duration::from_secs(10);
    while old.exists() || damaged.exists() {
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(5));
    }
    // The damaged one is shown as that, and can be forgotten here.
    let all = next.merges();
    assert_eq!(all.iter().map(|m| m.pull).collect::<Vec<_>>(), [7, 8]);
    assert!(all[1].commit.is_empty());
    let there = fs::read_to_string(note(&w).with_file_name("8.json")).unwrap();
    assert_eq!(there, "{ damaged");
    next.forget_merge(8).unwrap();
    assert_eq!(fs::read_to_string(findings).unwrap(), "theirs");
}

/// What an earlier version of the app wrote of a stage.
fn old_stages() -> [Value; 5] {
    [
        json!({ "stage": "waiting", "why": "GitHub does not answer: connection reset",
                "blocked": false, "checks": [] }),
        json!({ "stage": "waiting", "why": "waiting for ok", "blocked": false,
                "checks": [{ "name": "ok", "passed": "not-yet", "url": null }] }),
        json!({ "stage": "merging" }),
        json!({ "stage": "stopped", "why": "You stopped it. The pull request is still open.",
                "again": true }),
        json!({ "stage": "stopped", "why": "it conflicts with main now: publish it again",
                "again": false }),
    ]
}

#[test]
fn a_moved_note_says_nothing_of_how_it_stands_before_github_is_asked() {
    let w = opened("old-stages");
    let new: Value = serde_json::from_slice(&fs::read(note(&w)).unwrap()).unwrap();
    // GitHub gives no answer that counts.
    fs::write(w.gh("errors"), "{\"errors\":[{\"message\":\"x\"}]}").unwrap();
    for stage in old_stages() {
        let mut old = new.clone();
        let kept = old["kept"].as_object_mut().unwrap();
        for key in ["stage", "why", "blocked", "checks", "opened", "head"] {
            kept.remove(key);
        }
        kept.extend(stage.as_object().unwrap().clone());
        fs::remove_file(note(&w)).unwrap();
        fs::write(w.dir.join("data/merges/7.json"), old.to_string()).unwrap();
        fs::write(w.gh("pause"), "pullRequest(number").unwrap();
        let _ = fs::remove_file(w.gh("paused"));
        let p = another(&w);
        let m = until(&p, |_| true);
        let unseen = |m: &Merge| matches!(&m.stage, Stage::Waiting { why: None, blocked: false, unknown: false, checks } if checks.is_empty());
        assert!(unseen(&m), "{stage}: {m:?}");
        assert_eq!(facts(&m), (None, None));
        fs::remove_file(w.gh("pause")).unwrap();
        let m = until(&p, |m| !unseen(m));
        assert!(
            matches!(&m.stage, Stage::Waiting { unknown: true, .. }),
            "{stage}: {m:?}"
        );
        p.stop(Duration::from_secs(10));
    }
}

#[test]
fn unfinished_notes_are_kept_where_an_earlier_version_does_not_look() {
    let (w, plan) = left("old-left");
    let old = |name: &str| w.dir.join("data/publishes").join(name);
    let name = format!("{}.json", plan.commit);
    // Going back to an earlier version: it finds nothing that it could finish, and merge.
    let json = |dir: &str| {
        let all = fs::read_dir(w.dir.join(dir))
            .into_iter()
            .flatten()
            .flatten();
        let names = all.map(|e| e.file_name().to_string_lossy().into_owned());
        names
            .filter(|n| n.ends_with(".json") && n != "findings.json")
            .collect::<Vec<_>>()
    };
    assert_eq!(json("data/unfinished"), [&*name]);
    assert!(json("data/publishes").is_empty() && json("data/merges").is_empty());

    // Coming from one, with a pull request and an unfinished publish of its own, and a damaged one.
    let mut was: Value = serde_json::from_slice(&fs::read(w.left(&plan.commit)).unwrap()).unwrap();
    was["kept"].as_object_mut().unwrap().remove("attempted");
    fs::remove_file(w.left(&plan.commit)).unwrap();
    fs::write(old(&name), was.to_string()).unwrap();
    let damaged = format!("{}.json", "d".repeat(40));
    fs::write(old(&damaged), "{ damaged").unwrap();
    let theirs = opened("old-left-pull");
    fs::copy(note(&theirs), w.dir.join("data/merges/7.json")).unwrap();
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(w.dir.join("data/merges/merges.lock"))
        .unwrap();
    lock.lock().unwrap();
    // It is open: nothing of its notes is touched.
    let next = another(&w);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(fs::read_to_string(old(&name)).unwrap(), was.to_string());
    assert!(next.unfinished().is_empty() && next.merges().is_empty());
    lock.unlock().unwrap();
    let end = Instant::now() + Duration::from_secs(20);
    while next.unfinished().len() < 2 || next.merges().is_empty() {
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(5));
    }
    next.stop(Duration::from_secs(10));
    assert!(json("data/publishes").is_empty() && json("data/merges").is_empty());
    let all = next.unfinished();
    assert_eq!(all.iter().filter(|p| p.broken.is_some()).count(), 1);
    let moved = all.iter().find(|p| p.commit == plan.commit).unwrap();
    assert_eq!(moved.attempted, None);

    // It broke off after the note was written here: the one here counts, and the other goes.
    fs::write(old(&name), "{ damaged").unwrap();
    let here = fs::read(w.left(&plan.commit)).unwrap();
    let next = another(&w);
    let end = Instant::now() + Duration::from_secs(20);
    while old(&name).exists() {
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(fs::read(w.left(&plan.commit)).unwrap(), here);
    next.stop(Duration::from_secs(10));
}

#[test]
fn a_move_that_broke_off_is_ended_and_keeps_the_newer_note() {
    // It was written here, and not yet removed there, and then the person stopped it here.
    let w = opened("broken-off");
    let was = fs::read(note(&w)).unwrap();
    let old = w.dir.join("data/merges/7.json");
    fs::write(&old, &was).unwrap();
    w.publisher.stop_merge(7).unwrap();
    let gone = |old: &std::path::Path| {
        let end = Instant::now() + Duration::from_secs(10);
        while old.exists() {
            assert!(Instant::now() < end);
            std::thread::sleep(Duration::from_millis(5));
        }
    };
    let next = another(&w);
    gone(&old);
    stops(&next, "You stopped watching it");
    next.stop(Duration::from_secs(10));
    // The one here is damaged, and the one there is whole: that one counts.
    fs::write(&old, &was).unwrap();
    fs::write(note(&w), "{ damaged").unwrap();
    let next = another(&w);
    gone(&old);
    waits(&next, "names no checks");
}

#[test]
fn a_part_of_an_answer_is_no_answer_and_the_next_whole_one_counts() {
    let w = opened("partial");
    checks(&w, "*", json!([check("ok", PASSED)]));
    let fresh = fs::read(note(&w)).unwrap();
    let head = w.hub(&["rev-parse", BRANCH]);
    let commits = |rollup: Value| json!({ "commits": { "nodes": [{ "commit": { "oid": head, "statusCheckRollup": rollup } }] } });
    let list = |nodes: Value| json!({ "contexts": { "nodes": nodes, "pageInfo": { "hasNextPage": false } } });
    let mut nameless = check("ok", PASSED);
    nameless.as_object_mut().unwrap().remove("name");
    for says in [
        json!({ "author": null }),
        json!({ "body": null }),
        json!({ "isDraft": null }),
        json!({ "headRefName": null }),
        json!({ "headRepository": null }),
        json!({ "isCrossRepository": null }),
        json!({ "baseRefName": null }),
        json!({ "headRefOid": null }),
        json!({ "mergeStateStatus": null }),
        json!({ "reviewThreads": null }),
        json!({ "reviewThreads": { "nodes": [{}], "pageInfo": { "hasNextPage": false } } }),
        json!({ "commits": null }),
        json!({ "state": "MERGED", "mergeCommit": { "oid": "main" } }),
        commits(json!({ "contexts": null })),
        commits(list(json!([nameless]))),
        // The newest commit is not the one that its branch is said to be at.
        json!({ "headRefOid": "c".repeat(40) }),
        // Together with what would end the watching, had it been a whole answer.
        json!({ "state": "CLOSED", "author": null }),
    ] {
        pull(&w, says.clone());
        let m = look(&w, &fresh);
        assert!(
            matches!(&m.stage, Stage::Waiting { unknown: true, .. }),
            "{says}: {m:?}"
        );
        assert_eq!(m.head, None);
    }
    // A key that is not there is not one that is null.
    for key in ["reviewDecision", "statusCheckRollup", "mergeCommit"] {
        pull(&w, json!({ "state": "CLOSED" }));
        fs::write(w.gh("without"), json!(key).to_string()).unwrap();
        let m = look(&w, &fresh);
        assert!(
            matches!(&m.stage, Stage::Waiting { unknown: true, .. }),
            "{key}: {m:?}"
        );
    }
    fs::remove_file(w.gh("without")).unwrap();
    // All of it is there, and GitHub says that something went wrong.
    pull(&w, json!({ "state": "CLOSED" }));
    fs::write(w.gh("errors"), "{\"errors\":[{\"message\":\"sample\"}]}").unwrap();
    let m = look(&w, &fresh);
    assert!(
        matches!(&m.stage, Stage::Waiting { unknown: true, .. }),
        "{m:?}"
    );
    // The very same record goes on with a whole answer.
    pull(&w, json!({}));
    fs::remove_file(w.gh("errors")).unwrap();
    w.publisher.follow(follow(&w));
    waits(&w.publisher, "GitHub allows the merge");
    merged_there(&w);
    until(&w.publisher, |m| matches!(m.stage, Stage::Merged { .. }));
}

#[test]
fn says_when_there_is_more_than_it_reads() {
    let w = opened("more-pages");
    let head = w.hub(&["rev-parse", BRANCH]);
    let more = json!({ "hasNextPage": true });
    checks(&w, "*", json!([check("ok", PASSED)]));
    let unknown = |why: &str| {
        let m = waits(&w.publisher, why);
        assert!(
            matches!(
                m.stage,
                Stage::Waiting {
                    unknown: true,
                    blocked: false,
                    ..
                }
            ),
            "{m:?}"
        );
    };
    pull(
        &w,
        json!({ "reviewThreads": { "nodes": [{ "isResolved": true }], "pageInfo": more } }),
    );
    w.publisher.follow(follow(&w));
    unknown("more conversations than this app reads");
    let contexts = json!({ "contexts": { "nodes": [check("ok", PASSED)], "pageInfo": more } });
    pull(
        &w,
        json!({ "commits": { "nodes": [{ "commit": { "oid": head, "statusCheckRollup": contexts } }] } }),
    );
    unknown("more checks than this app reads");
    // What it has read is enough for this.
    pull(
        &w,
        json!({ "reviewThreads": { "nodes": [{ "isResolved": false }], "pageInfo": more } }),
    );
    let m = waits(&w.publisher, "is not resolved yet");
    assert!(matches!(m.stage, Stage::Waiting { blocked: true, .. }));
}

#[test]
fn a_stop_counts_while_github_is_being_asked() {
    let w = opened("stop-while-asked");
    fs::write(w.gh("pause"), "pullRequest(number").unwrap();
    w.publisher.follow(follow(&w));
    let end = Instant::now() + Duration::from_secs(30);
    while !w.gh("paused").exists() {
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(5));
    }
    // In another editor, which knows nothing of the look.
    let idle = Publisher::default();
    w.noted(&idle);
    idle.stop_merge(7).unwrap();
    fs::remove_file(w.gh("pause")).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    stops(&w.publisher, "You stopped watching it");
}

#[test]
fn a_stop_in_one_editor_stops_the_other() {
    let w = opened("two-stop");
    let next = another(&w);
    w.publisher.follow(follow(&w));
    waits(&next, "names no checks");
    let idle = Publisher::default();
    w.noted(&idle);
    idle.stop_merge(7).unwrap();
    merged_there(&w);
    std::thread::sleep(Duration::from_millis(1500));
    for p in [&w.publisher, &next, &idle] {
        stops(p, "You stopped watching it");
    }
    // And goes on in both when one of them says so.
    next.resume_merge(7).unwrap();
    until(&w.publisher, |m| matches!(m.stage, Stage::Merged { .. }));
    until(&next, |m| matches!(m.stage, Stage::Merged { .. }));
}

#[test]
fn the_next_editor_takes_over_when_one_ends() {
    let w = opened("two-editors-next");
    let first = another(&w);
    looks(&w);
    let next = another(&w);
    first.stop(Duration::from_secs(10));
    merged_there(&w);
    until(&next, |m| matches!(m.stage, Stage::Merged { .. }));
}

#[test]
fn follows_nothing_by_a_note_that_is_not_whole() {
    let w = opened("note-damaged");
    // It has looked once: the note has all there can be in it.
    w.publisher.follow(follow(&w));
    waits(&w.publisher, "names no checks");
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
    let mut merged = kept("stage", json!("merged"));
    merged.1 = {
        let mut other = whole.clone();
        let kept = other["kept"].as_object_mut().unwrap();
        for key in ["why", "blocked", "checks"] {
            kept.remove(key);
        }
        kept.insert("stage".into(), json!("merged"));
        kept.insert("merged".into(), json!("main"));
        other.to_string()
    };
    bad.push(merged);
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
    // What it was opened with, and what it has now, may not be known.
    let keys = whole["kept"].as_object().unwrap().keys();
    for key in keys.filter(|k| !matches!(k.as_str(), "opened" | "head")) {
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
            matches!(&m.stage, Stage::Stopped { why, again: false } if why.contains("not known here")),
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
fn keeps_the_first_note_until_the_next_one_is_there() {
    let w = World::new("no-note");
    w.noted(&w.publisher);
    let (job, plan) = w.asked();
    // Nothing can be written where this merge is to be noted.
    let note = note(&w);
    fs::create_dir_all(note.join("in-the-way")).unwrap();
    let state = w.yes(job, &plan);
    let State::Opened {
        pull,
        unnoted: Some(why),
        ..
    } = &state
    else {
        panic!("{state:?}")
    };
    assert!(pull.number == 7 && !why.is_empty(), "{why}");
    assert_eq!(w.publisher.unfinished().len(), 1);
    // Once it can be, the publish is finished with the pull request that is there.
    fs::remove_dir_all(&note).unwrap();
    let there = json!([{ "number": 7, "html_url": "https://github.com/Tam-ma/flows/pull/7", "head": { "sha": plan.commit } }]);
    fs::write(w.gh("pulls"), there.to_string()).unwrap();
    assert!(matches!(
        w.rest(w.publisher.finish(w.setup(), &plan.commit).unwrap()),
        // What GitHub answered was noted, though the record could not be.
        State::Opened {
            opened: Contents::Reviewed,
            unnoted: None,
            ..
        }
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
    w.publisher.resume_merge(7).unwrap();
    merged_there(&w);
    until(&w.publisher, |m| matches!(m.stage, Stage::Merged { .. }));
    again(&w, |s| matches!(s, Stage::Merged { .. }));
}

#[test]
fn follows_only_the_pull_request_that_it_opened() {
    let w = opened("not-ours");
    let body = w.opened()["body"].as_str().unwrap().to_owned();
    checks(&w, "*", json!([check("ok", PASSED)]));
    let fresh = fs::read(note(&w)).unwrap();
    let (text, block) = body.split_once("<!-- tamma-flow-review -->").unwrap();
    let mark = "<!-- tamma-flow-review -->";
    for says in [
        json!({ "author": { "login": "other" } }),
        json!({ "headRefName": "flow/lite-other-1.0.0" }),
        json!({ "isCrossRepository": true }),
        json!({ "headRepository": { "nameWithOwner": "other/flows" } }),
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
    assert!(matches!(m.stage, Stage::Waiting { .. }), "{m:?}");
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
        let State::Failed {
            message,
            fate,
            pull,
            ..
        } = &state
        else {
            panic!("{key}: {state:?}")
        };
        assert_eq!(pull.as_ref().unwrap().number, 9);
        // Ours was asked for, and GitHub has not said what became of it.
        assert_eq!(*fate, Fate::Unknown, "{key}");
        assert!(
            message.contains("https://github.com/Tam-ma/flows/pull/9"),
            "{message}"
        );
        assert!(w.publisher.merges().is_empty());
        assert_eq!(w.publisher.unfinished().len(), 1);
        assert!(w.branches().contains(BRANCH), "theirs is on it");
        // The same when it is finished later.
        assert!(matches!(w.finished(&plan), State::Failed { .. }));
        assert!(w.publisher.merges().is_empty() && w.branches().contains(BRANCH));
    }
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
        matches!(&m.stage, Stage::Stopped { why, again: false } if why.contains("other contents")),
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
fn a_damaged_record_is_only_forgotten_whatever_github_has() {
    let w = opened("damaged");
    fs::write(note(&w), "{ damaged").unwrap();
    let before = calls(&w, "");
    w.publisher.forget_merge(7).unwrap();
    assert!(w.publisher.merges().is_empty() && !note(&w).exists());
    // GitHub was neither asked nor told.
    assert_eq!(calls(&w, ""), before);
    assert_eq!(calls(&w, "PATCH"), 0);
}
