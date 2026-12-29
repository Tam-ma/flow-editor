//! The notes of publishes on this computer: when they are there, what they say, and that nothing
//! but forgetting is done with them.

use crate::world::*;
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use tamma_flow_editor_lib::flows::ErrorKind;
use tamma_flow_editor_lib::publish::{
    review::Answers, Broken, Busy, Contents, Fate, Left, Never, Place, Plan, Publisher, State,
    Version,
};

/// A publish that GitHub refused to open, and its note.
fn left(name: &str) -> (World, Left) {
    let w = World::new(name);
    w.noted(&w.publisher);
    fs::write(w.gh("refuses"), "").unwrap();
    assert!(matches!(w.confirmed(), State::Failed { .. }));
    fs::remove_file(w.gh("refuses")).unwrap();
    let note = w.publisher.unfinished().remove(0);
    (w, note)
}

fn forget(w: &World, shown: &Left) -> Result<(), tamma_flow_editor_lib::flows::HostError> {
    let mark = shown.mark.as_deref().unwrap_or_default();
    w.publisher.forget(shown.place, &shown.name, mark)
}

/// A version of Lite as a note has it.
fn lite(id: &str, version: &str) -> Value {
    json!({ "folder": "lite", "id": id, "version": version })
}

/// Publishes with GitHub saying what it opened.
fn opens(name: &str, says: Value) -> (World, Plan, State) {
    let w = World::new(name);
    w.noted(&w.publisher);
    fs::write(w.gh("opens"), says.to_string()).unwrap();
    let (job, plan) = w.asked();
    let state = w.yes(job, &plan);
    (w, plan, state)
}

#[test]
fn a_pull_request_with_what_was_reviewed_leaves_no_note() {
    let w = World::new("no-note");
    w.noted(&w.publisher);
    let (job, plan) = w.asked();
    // It is there before the branch is, and says nothing of the flow's text.
    let copy = w.dir.join("note-at-push");
    let file = w.left(&plan.commit);
    w.hook(
        "pre-receive",
        &format!("cp '{}' '{}'", file.display(), copy.display()),
    );
    assert!(!file.exists());
    assert!(matches!(w.yes(job, &plan), State::Opened { .. }));
    assert_eq!(
        fs::read_to_string(copy).unwrap(),
        summed(
            json!({ "publish": job, "branch": BRANCH, "versions": [lite("sample-pack", "1.1.0")],
                "commit": plan.commit, "never": null, "opened": null })
        )
        .to_string()
    );
    assert!(!file.exists() && w.publisher.unfinished().is_empty());
}

#[test]
fn a_pull_request_with_anything_else_is_a_warning_and_stays_noted() {
    let another = json!({ "login": "another", "id": 2 });
    for (name, says, want, account) in [
        (
            "other",
            json!({ "head": { "sha": "e".repeat(40) } }),
            Contents::Other,
            false,
        ),
        ("silent", json!({ "head": null }), Contents::Unknown, false),
        (
            "odd",
            json!({ "head": { "sha": "main" } }),
            Contents::Unknown,
            false,
        ),
        // Nothing but its number, and an address that is none.
        (
            "bare",
            json!({ "head": null, "user": null, "html_url": null }),
            Contents::Unknown,
            true,
        ),
        // That GitHub names nobody does not say that it was the one who said yes.
        (
            "nameless",
            json!({ "user": null }),
            Contents::Reviewed,
            true,
        ),
        (
            "half-named",
            json!({ "user": { "id": 1 } }),
            Contents::Reviewed,
            true,
        ),
        // The name alone can be another account's by now.
        (
            "numberless",
            json!({ "user": { "login": "someone" } }),
            Contents::Reviewed,
            true,
        ),
        (
            "other-number",
            json!({ "user": { "login": "someone", "id": 7 } }),
            Contents::Reviewed,
            true,
        ),
        (
            "elsewhere",
            json!({ "head": 1, "html_url": "https://example.invalid" }),
            Contents::Unknown,
            false,
        ),
        (
            "account",
            json!({ "user": another }),
            Contents::Reviewed,
            true,
        ),
        // Whose it is and what is in it are two things, and each of them is said.
        (
            "account-and-other",
            json!({ "user": another, "head": { "sha": "e".repeat(40) } }),
            Contents::Other,
            true,
        ),
        (
            "account-and-silent",
            json!({ "user": another, "head": null }),
            Contents::Unknown,
            true,
        ),
    ] {
        let (w, plan, state) = opens(&format!("opens-{name}"), says);
        assert!(
            matches!(&state, State::Opened { pull, contents, stranger, unnoted: None }
                if pull.number == 7 && *contents == want && *stranger == account
                    && pull.url == "https://github.com/Tam-ma/flows/pull/7"),
            "{state:?}"
        );
        // Also in the next editor, and there is nothing more asked of GitHub.
        let calls = w.calls();
        let next = w.restarted();
        let [note] = &next.publisher.unfinished()[..] else {
            panic!("{name}")
        };
        assert_eq!((&*note.name, note.pull), (&*plan.commit, Some(7)));
        assert_eq!((note.contents, &note.broken), (Some(want), &None));
        assert_eq!((note.stranger, note.never), (account, None));
        assert_eq!(w.calls(), calls);
    }
}

#[test]
fn what_was_found_is_done_with_only_when_it_is_what_was_opened() {
    use tamma_flow_editor_lib::publish::review::Kept;
    for (name, says, stays) in [
        ("same", json!({}), 0),
        ("other", json!({ "head": { "sha": "e".repeat(40) } }), 1),
        ("silent", json!({ "head": null }), 1),
    ] {
        let w = World::new(&format!("found-{name}"));
        w.noted(&w.publisher);
        fs::write(w.gh("opens"), says.to_string()).unwrap();
        let answer = json!({ "files": [FILE], "findings": [{ "file": FILE, "pointer": "/title",
            "severity": "must_fix", "message": "It says nothing.", "change": "Say it." }] });
        fs::write(w.gh("answer"), answer.to_string()).unwrap();
        let (job, plan) = w.asked();
        let reason = "It is meant so.".into();
        let kept = vec![Kept { finding: 0, reason }];
        w.publisher
            .confirm(job, plan.ask, Answers { kept })
            .unwrap();
        assert!(matches!(w.rest(job), State::Opened { .. }));
        assert_eq!(w.publisher.open_points().len(), stays, "{name}");
    }
}

#[cfg(unix)]
#[test]
fn nothing_is_sent_when_it_cannot_be_noted_first() {
    use std::os::unix::fs::PermissionsExt;
    let w = World::new("no-room");
    let (job, plan) = w.asked();
    let dir = w.unfinished();
    fs::write(dir.join("sending.lock"), "").unwrap();
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o500)).unwrap();
    let state = w.yes(job, &plan);
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
    let State::Failed { message, fate, .. } = state else {
        panic!();
    };
    assert!(message.contains("nothing was sent"), "{message}");
    assert_eq!((fate, &*w.branches()), (Fate::NotOpened, "main"));
}

#[test]
fn a_version_with_a_note_is_not_published_again_before_it_is_forgotten() {
    let (w, note) = left("again");
    // The branch may be gone from GitHub by now: the note counts all the same.
    w.hub(&["branch", "-D", BRANCH]);
    let start = |w: &World| starts(&w.publisher, w.setup(), w.request());
    let calls = w.calls();
    let e = start(&w).unwrap_err();
    assert_eq!(e.kind, ErrorKind::Held);
    assert!(e.message.contains("was started before"), "{e}");
    let w = w.restarted();
    assert_eq!(start(&w).unwrap_err().kind, ErrorKind::Held);
    assert_eq!(w.calls(), calls);
    // Another version is not held by it.
    w.put("checkout", OTHER, &text("other-pack", "1.0.0", "fine"));
    fs::remove_file(w.gh("opened")).unwrap();
    let job = publishes(&w, &[OTHER]).unwrap();
    let plan = w.plan(job);
    assert!(matches!(w.yes(job, &plan), State::Opened { .. }));

    forget(&w, &note).unwrap();
    assert!(matches!(w.confirmed(), State::Opened { .. }));
}

#[test]
fn a_note_that_came_after_the_question_holds_the_yes() {
    let w = World::new("noted-meanwhile");
    w.noted(&w.publisher);
    let (job, plan) = w.asked();
    // Another editor sent the same version meanwhile, and its branch is gone again.
    let theirs = "d".repeat(40);
    // It is named for another one of its versions.
    let other = "flow/lite-other-pack-1.0.0";
    let versions = [lite("other-pack", "1.0.0"), lite("sample-pack", "1.1.0")];
    let note = summed(
        json!({ "publish": "x", "branch": other, "versions": versions,
        "commit": theirs, "never": null, "opened": null }),
    );
    fs::write(w.left(&theirs), note.to_string()).unwrap();
    let State::Failed { message, fate, .. } = w.yes(job, &plan) else {
        panic!();
    };
    assert!(message.contains("was started before"), "{message}");
    // It is told apart from every other end, as the one at the start is.
    assert_eq!((fate, &*w.branches()), (Fate::Held, "main"));
    assert_eq!(w.publisher.unfinished().len(), 1);
}

const OTHER: &str = "lite/other-pack/1.0.0.json";

/// Asks to publish these files, the first of which names the pull request.
fn publishes(
    w: &World,
    files: &[&str],
) -> Result<&'static str, tamma_flow_editor_lib::flows::HostError> {
    let mut request = w.request();
    request.flows = files.iter().map(|f| w.chosen(f, "New.")).collect();
    starts(&w.publisher, w.setup(), request)
}

#[test]
fn a_note_names_every_version_and_holds_each_of_them() {
    let w = World::new("names-every-version");
    w.put("checkout", OTHER, &text("other-pack", "1.0.0", "fine"));
    fs::write(w.gh("refuses"), "").unwrap();
    let job = publishes(&w, &[FILE, OTHER]).unwrap();
    let plan = w.plan(job);
    assert!(matches!(w.yes(job, &plan), State::Failed { .. }));
    let note = w.publisher.unfinished().remove(0);
    let names = |v: &Version| format!("{}/{}@{}", v.folder, v.id, v.version);
    let named: Vec<_> = note.versions.iter().map(names).collect();
    assert_eq!(named, ["lite/sample-pack@1.1.0", "lite/other-pack@1.0.0"]);
    // The branch is named for the first, and gone from GitHub.
    w.hub(&["branch", "-D", BRANCH]);
    let calls = w.calls();
    for files in [&[OTHER][..], &[FILE], &[OTHER, FILE]] {
        let e = publishes(&w, files).unwrap_err();
        assert_eq!(e.kind, ErrorKind::Held, "{files:?}");
    }
    // They are the same versions when the source's folder is another one.
    let mut layout: Value =
        serde_json::from_str(&fs::read_to_string(w.checkout().join("flows.json")).unwrap())
            .unwrap();
    layout["sources"]["lite"]["path"] = json!("products/lite");
    w.put("checkout", "flows.json", &layout.to_string());
    for file in [FILE, OTHER] {
        let mut request = w.request();
        request.flows = vec![w.chosen(file, "New.")];
        let chosen = &mut request.flows[0];
        chosen.file = format!("products/{file}");
        w.put("checkout", &chosen.file, &chosen.text);
        let e = starts(&w.publisher, w.setup(), request).unwrap_err();
        assert_eq!(e.kind, ErrorKind::Held, "{file}: {e}");
    }
    assert_eq!(w.calls(), calls);
}

#[test]
fn a_version_with_a_note_does_not_go_along_with_another() {
    let (w, _) = left("goes-along");
    w.hub(&["branch", "-D", BRANCH]);
    w.put("checkout", OTHER, &text("other-pack", "1.0.0", "fine"));
    let e = publishes(&w, &[OTHER, FILE]).unwrap_err();
    assert_eq!(e.kind, ErrorKind::Held);
    assert!(e.message.contains("was started before"), "{e}");
}

const UNREAD: &str = "A note can't be read right now. Try again.";
const NO_NOTE: &str = "Something in the app's folder has the name of a note, or of a folder of \
                       notes, and can't be read as one. Nothing is published before it is set \
                       aside.";

#[test]
fn nothing_is_published_while_a_note_or_their_folder_cannot_be_read() {
    let w = World::new("unread");
    let dir = w.unfinished();
    // What is there cannot be read as a file, or as a folder, by anybody.
    let note = || {
        let _ = fs::remove_file(&dir);
        fs::create_dir_all(w.left(&"d".repeat(40))).unwrap();
    };
    let folder = || {
        fs::remove_dir_all(&dir).unwrap();
        fs::write(&dir, "").unwrap();
    };
    for cannot in [&note as &dyn Fn(), &folder] {
        cannot();
        let e = starts(&w.publisher, w.setup(), w.request()).unwrap_err();
        assert_eq!((e.kind, &*e.message), (ErrorKind::Io, NO_NOTE));
        let shown = w.publisher.unfinished().remove(0);
        assert_eq!((shown.broken, shown.mark), (Some(Broken::NoNote), None));
    }
    assert!(w.calls().is_empty());
    // Nor after the yes.
    fs::remove_file(&dir).unwrap();
    let (job, plan) = w.asked();
    note();
    let State::Failed { message, fate, .. } = w.yes(job, &plan) else {
        panic!();
    };
    assert_eq!((&*message, fate), (NO_NOTE, Fate::NotOpened));
    assert_eq!(w.branches(), "main");
}

#[test]
fn what_can_never_be_a_note_is_only_set_aside_by_the_person() {
    let w = World::new("no-note-at-all");
    let file = w.left(&"d".repeat(40));
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    let large = || fs::write(&file, vec![b' '; 4 * 1024 * 1024 + 1]).unwrap();
    // Nobody writes to it, so whoever opens it to read waits for good.
    #[cfg(unix)]
    let pipe = || pipe(&file);
    let folder = || {
        fs::create_dir(&file).unwrap();
        fs::write(file.join("theirs"), "kept").unwrap();
    };
    // What was set aside before is not written over.
    let aside = |n: usize| file.with_extension(format!("set-aside-{n}"));
    fs::write(aside(1), "earlier").unwrap();
    for (i, odd) in [
        &large as &dyn Fn(),
        &folder,
        #[cfg(unix)]
        &pipe,
    ]
    .into_iter()
    .enumerate()
    {
        odd();
        let (data, setup, request) = (w.dir.join("data"), w.setup(), w.request());
        let (shown, no, kept, after) = soon(move || {
            let editor = Publisher::default();
            editor.watch(data);
            let shown = editor.unfinished().remove(0);
            let no = starts(&editor, setup, request).unwrap_err();
            let kept = editor.forget(shown.place, &shown.name, "").unwrap_err();
            editor.set_aside(Place::Unfinished, &shown.id).unwrap();
            (shown, no, kept, editor.unfinished())
        });
        assert_eq!((shown.broken, shown.mark), (Some(Broken::NoNote), None));
        // The window can say where it is.
        assert_eq!(shown.path, Some(file.display().to_string()));
        assert_eq!((no.kind, &*no.message), (ErrorKind::Io, NO_NOTE));
        assert_eq!(kept.kind, ErrorKind::Io);
        // It has another name now, and nothing holds a publish any more.
        assert!(after.is_empty() && !file.exists() && aside(i + 2).exists());
    }
    assert_eq!(fs::read(aside(1)).unwrap(), b"earlier");
    assert_eq!(fs::metadata(aside(2)).unwrap().len(), 4 * 1024 * 1024 + 1);
    assert_eq!(fs::read(aside(3).join("theirs")).unwrap(), b"kept");
    w.noted(&w.publisher);
    assert!(matches!(w.confirmed(), State::Opened { .. }));
}

#[test]
fn only_what_can_never_be_a_note_is_set_aside() {
    let (w, note) = left("set-aside");
    let file = w.left(&note.name);
    // A note, a damaged one, and one that is gone.
    for text in [fs::read_to_string(&file).unwrap(), "{ damaged".into()] {
        fs::write(&file, &text).unwrap();
        assert!(w.publisher.set_aside(Place::Unfinished, &note.id).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), text);
    }
    fs::remove_file(&file).unwrap();
    assert!(w.publisher.set_aside(Place::Unfinished, &note.id).is_err());
    assert!(w
        .publisher
        .set_aside(Place::Unfinished, "../merges/findings")
        .is_err());
    fs::create_dir(&file).unwrap();
    // Not while another editor writes to GitHub.
    let lock = fs::File::create(file.with_file_name("sending.lock")).unwrap();
    lock.lock().unwrap();
    assert!(w.publisher.set_aside(Place::Unfinished, &note.id).is_err());
    assert!(file.exists());
    lock.unlock().unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let dir = file.parent().unwrap();
        let allow = |mode| fs::set_permissions(dir, fs::Permissions::from_mode(mode)).unwrap();
        allow(0o500);
        let done = w.publisher.set_aside(Place::Unfinished, &note.id);
        allow(0o700);
        let e = done.unwrap_err();
        assert_eq!(e.kind, ErrorKind::Io);
        assert!(e.message.contains("could not be renamed"), "{e}");
        assert!(file.exists());
    }
}

#[test]
fn nothing_is_published_without_a_place_for_its_note() {
    let w = World::new("no-place");
    let refused = |p: &Publisher| {
        let e = starts(p, w.setup(), w.request()).unwrap_err();
        assert_eq!(e.kind, ErrorKind::Io);
        assert!(e.message.contains("can't be found or made"), "{e}");
    };
    // The app's folder was not found, and then it cannot be made.
    refused(&Publisher::default());
    let next = Publisher::default();
    fs::write(w.dir.join("no-folder"), "").unwrap();
    next.watch(w.dir.join("no-folder/data"));
    refused(&next);
    assert!(w.calls().is_empty());
}

#[test]
fn a_note_is_forgotten_on_this_computer_only_and_only_as_it_was_shown() {
    let (w, note) = left("forget");
    let file = w.left(&note.name);
    let whole = fs::read(&file).unwrap();
    let calls = w.calls();
    // It is shown as damaged, and can be read by the time the person says so.
    fs::write(&file, "{ damaged").unwrap();
    let damaged = w.publisher.unfinished().remove(0);
    assert_eq!(damaged.broken, Some(Broken::Damaged));
    assert_eq!((&damaged.branch, damaged.pull), (&None, None));
    fs::write(&file, &whole).unwrap();
    let e = forget(&w, &damaged).unwrap_err();
    assert!(e.message.contains("look again"), "{e}");
    assert_eq!(fs::read(&file).unwrap(), whole);
    // A damaged one can go too. Gone already, it is not this that forgot it.
    fs::write(&file, "{ damaged").unwrap();
    forget(&w, &damaged).unwrap();
    assert!(!file.exists() && w.publisher.unfinished().is_empty());
    assert_eq!(forget(&w, &damaged).unwrap_err().kind, ErrorKind::Missing);
    // One that can be read is forgotten in the same way, and GitHub was neither asked nor told.
    fs::write(&file, &whole).unwrap();
    forget(&w, &note).unwrap();
    assert!(!file.exists());
    assert_eq!(w.calls(), calls);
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
        &format!("../elsewhere/{}", note.name),
        full.to_str().unwrap(),
    ] {
        for place in [Place::Unfinished, Place::Publishes, Place::Merges] {
            assert!(w.publisher.forget(place, name, mark).is_err());
            assert!(theirs.exists(), "{name}");
        }
    }
}

#[test]
fn a_note_that_says_something_else_is_damaged_and_holds_every_publish() {
    let (w, note) = left("damaged");
    let file = w.left(&note.name);
    let whole: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    let with = |key: &str, value: Value| {
        let mut other = whole.clone();
        other["kept"][key] = value;
        summed(other["kept"].take()).to_string()
    };
    let own = lite("sample-pack", "1.1.0");
    let opened = |pull: u32, contents: &str| json!({ "pull": pull, "contents": contents, "stranger": false });
    // Without the refusal, only what is said of the pull request can be wrong.
    let alone = |opened: Value| {
        let mut other = whole.clone();
        other["kept"]["never"] = Value::Null;
        other["kept"]["opened"] = opened;
        summed(other["kept"].take()).to_string()
    };
    // One with a second version, which nothing but the hash holds together with the rest.
    let both = json!([own, lite("other-pack", "1.0.0")]);
    let two = with("versions", both);
    let less = |change: &dyn Fn(&mut Value)| {
        let mut note: Value = serde_json::from_str(&two).unwrap();
        change(&mut note);
        note.to_string()
    };
    fs::write(&file, &two).unwrap();
    assert_eq!(w.publisher.unfinished()[0].versions.len(), 2);
    fs::write(&file, alone(opened(7, "other"))).unwrap();
    assert_eq!(w.publisher.unfinished()[0].pull, Some(7));
    assert_eq!(whole["kept"]["never"], "refused");
    for bad in [
        String::new(),
        // Refused and opened.
        with("opened", opened(7, "other")),
        whole["kept"].to_string(),
        with("branch", json!("main")),
        // Not named for its first version, or a version twice.
        with("branch", json!("flow/lite-other-pack-1.0.0")),
        with("versions", json!([lite("other-pack", "1.0.0"), own])),
        with("versions", json!([own, own])),
        with("versions", json!([own, lite("other-pack", "1.0.0"), own])),
        with("versions", json!([])),
        with("versions", json!([own, lite("../x", "1.0.0")])),
        with("versions", json!([own, lite("other-pack", "1")])),
        with(
            "versions",
            json!([own, { "folder": "more", "id": "other-pack", "version": "1.0.0" }]),
        ),
        with("commit", json!("e".repeat(40))),
        with("publish", json!("")),
        with("publish", json!("x".repeat(65))),
        with("publish", Value::Null),
        alone(opened(0, "other")),
        alone(opened(7, "reviewed")),
        // GitHub was asked, so the branch was as it should be; and it is only said when it is so.
        with("changed", json!(true)),
        with("changed", json!(false)),
        with("more", json!(1)),
        two.replace("1.0.0", "1.0.1"),
        less(&|note| note["kept"]["versions"].as_array_mut().unwrap().truncate(1)),
        less(&|note| drop(note.as_object_mut().unwrap().remove("sha256"))),
    ] {
        fs::write(&file, &bad).unwrap();
        let shown = w.publisher.unfinished().remove(0);
        assert_eq!(shown.broken, Some(Broken::Damaged), "{bad}");
        assert_eq!((shown.branch, shown.pull), (None, None));
    }
    // It names no version, so it may be of any: also of one with a branch of its own.
    w.put("checkout", OTHER, &text("other-pack", "1.0.0", "fine"));
    let calls = w.calls();
    for files in [&[FILE][..], &[OTHER]] {
        let e = publishes(&w, files).unwrap_err();
        assert_eq!(e.kind, ErrorKind::Io);
        assert!(e.message.contains("is damaged"), "{e}");
    }
    assert_eq!(w.calls(), calls);
    let shown = w.publisher.unfinished().remove(0);
    forget(&w, &shown).unwrap();
    publishes(&w, &[OTHER]).unwrap();
}

#[cfg(unix)]
#[test]
fn a_note_that_cannot_be_read_now_is_not_damaged_and_stays() {
    use std::os::unix::fs::PermissionsExt;
    let (w, note) = left("cannot-read");
    let file = w.left(&note.name);
    let allow = |mode| fs::set_permissions(&file, fs::Permissions::from_mode(mode)).unwrap();
    allow(0o000);
    let shown = w.publisher.unfinished().remove(0);
    assert_eq!((shown.broken, &shown.mark), (Some(Broken::Unread), &None));
    assert_eq!(shown.path, Some(file.display().to_string()));
    assert_eq!(forget(&w, &shown).unwrap_err().kind, ErrorKind::Io);
    // It may be read again, so it is not set aside either.
    assert!(w.publisher.set_aside(Place::Unfinished, &note.id).is_err());
    assert!(file.exists());
    allow(0o600);
    assert_eq!(w.publisher.unfinished(), std::slice::from_ref(&note));
    // Nor is their folder in the way of one when it cannot be read now.
    let dir = w.unfinished();
    let allow = |mode| fs::set_permissions(&dir, fs::Permissions::from_mode(mode)).unwrap();
    allow(0o300);
    let shown = w.publisher.unfinished().remove(0);
    let e = starts(&w.publisher, w.setup(), w.request()).unwrap_err();
    let aside = w.publisher.set_aside(Place::Unfinished, "");
    allow(0o700);
    assert_eq!((shown.broken, &*shown.id), (Some(Broken::Unread), ""));
    assert_eq!(shown.path, Some(dir.display().to_string()));
    assert_eq!((e.kind, &*e.message), (ErrorKind::Io, UNREAD));
    assert!(aside.is_err());
    assert_eq!(w.publisher.unfinished(), [note]);
}

#[cfg(unix)]
#[test]
fn says_when_it_could_not_be_noted_that_github_refused() {
    use std::os::unix::fs::PermissionsExt;
    let w = World::new("refused-unnoted");
    let dir = w.unfinished();
    fs::write(w.gh("refuses"), "").unwrap();
    let (job, plan) = w.asked();
    // The note is there before the branch is, and nothing can be written after that.
    w.hook("post-receive", &format!("chmod 500 '{}'", dir.display()));
    let state = w.yes(job, &plan);
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
    let State::Failed { fate, unnoted, .. } = state else {
        panic!("{state:?}");
    };
    assert_eq!(fate, Fate::NoPull);
    // It was not written, which is not in doubt.
    assert!(unnoted.is_some_and(|u| !u.unsure));
    // So the note says less than is known. It is told by its commit.
    let note = w.publisher.unfinished().remove(0);
    assert_eq!((note.never, &note.name), (None, &plan.commit));
    // Else there is nothing to say.
    let (_, note) = left("refused-noted");
    assert_eq!(note.never, Some(Never::Refused));
}

#[cfg(unix)]
#[test]
fn says_when_a_note_could_not_be_removed() {
    use std::os::unix::fs::PermissionsExt;
    let (w, note) = left("cannot-remove");
    let dir = w.unfinished();
    let allow = |mode| fs::set_permissions(&dir, fs::Permissions::from_mode(mode)).unwrap();
    allow(0o500);
    let done = forget(&w, &note);
    allow(0o700);
    let e = done.unwrap_err();
    assert_eq!(e.kind, ErrorKind::Io);
    assert!(e.message.contains("could not be forgotten"), "{e}");
    assert_eq!(w.publisher.unfinished(), [note]);
}

/// What an earlier version of the app left: a publish that it sent, a pull request that it goes on
/// with, and one of each that is damaged.
fn as_before(w: &World) -> [(PathBuf, String); 4] {
    let data = w.dir.join("data");
    let commit = "a".repeat(40);
    // Only what is read of them: the rest of their form is that version's own business.
    let sent = json!({ "format": 1, "kept": { "branch": BRANCH, "commit": commit, "title": "x" } });
    let open = json!({ "format": 1, "kept": { "pull": 7, "branch": BRANCH, "stage": "merging" } });
    let all = [
        (format!("publishes/{commit}.json"), sent.to_string()),
        (format!("publishes/{}.json", "b".repeat(40)), "{ x".into()),
        ("merges/7.json".into(), open.to_string()),
        ("merges/12.json".into(), "{ x".into()),
    ];
    all.map(|(name, text)| {
        let file = data.join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, &text).unwrap();
        (file, text)
    })
}

#[test]
fn what_an_earlier_version_left_is_only_listed() {
    let w = World::new("earlier");
    let files = as_before(&w);
    let same = || {
        for (file, text) in &files {
            assert_eq!(fs::read_to_string(file).unwrap(), *text);
        }
    };
    w.noted(&w.publisher);
    std::thread::sleep(std::time::Duration::from_millis(300));
    let shown: Vec<_> = w.publisher.unfinished();
    let says: Vec<_> = shown
        .iter()
        .map(|l| (l.place, l.branch.as_deref(), l.pull))
        .collect();
    assert_eq!(
        says,
        [
            (Place::Publishes, None, None),
            (Place::Publishes, Some(BRANCH), None),
            (Place::Merges, None, Some(12)),
            (Place::Merges, Some(BRANCH), Some(7)),
        ]
    );
    assert!(w.calls().is_empty());
    same();
    // They hold no publish, and one leaves them as they are; also after a restart.
    let job = w.start_with(w.watched());
    let plan = w.plan(job);
    assert!(matches!(w.yes(job, &plan), State::Opened { .. }));
    let calls = w.calls();
    assert!(calls.last().unwrap().contains("POST"), "{calls:?}");
    let w = w.restarted();
    std::thread::sleep(std::time::Duration::from_millis(300));
    assert_eq!(w.publisher.unfinished(), shown);
    assert_eq!(w.calls(), calls);
    same();

    // The earlier version is open: it may be at any of them.
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(w.dir.join("data/merges/merges.lock"))
        .unwrap();
    lock.lock().unwrap();
    for note in &shown {
        let e = forget(&w, note).unwrap_err();
        assert_eq!(e.kind, ErrorKind::Busy);
        assert!(e.message.contains("close it"), "{e}");
    }
    same();
    lock.unlock().unwrap();
    // One that it changed since is not the one that was shown.
    fs::write(&files[2].0, "{ y").unwrap();
    assert!(forget(&w, &shown[3]).is_err());
    fs::write(&files[2].0, &files[2].1).unwrap();
    for note in &shown {
        forget(&w, note).unwrap();
    }
    assert!(w.publisher.unfinished().is_empty());
    assert!(files.iter().all(|(file, _)| !file.exists()));
    assert_eq!(w.calls(), calls);
}

#[test]
fn a_note_of_an_earlier_version_can_be_forgotten_whatever_its_size() {
    let w = World::new("earlier-large");
    w.noted(&w.publisher);
    let dir = w.dir.join("data").join("publishes");
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join(format!("{}.json", "a".repeat(40)));
    let mut text = vec![b' '; 4 * 1024 * 1024 + 1];
    fs::write(&file, &text).unwrap();
    let note = w.publisher.unfinished().remove(0);
    assert_eq!((note.broken, &note.branch), (None, &None));
    // The earlier version is open.
    let locks = w.dir.join("data").join("merges");
    fs::create_dir_all(&locks).unwrap();
    let lock = fs::File::create(locks.join("merges.lock")).unwrap();
    lock.lock().unwrap();
    assert_eq!(forget(&w, &note).unwrap_err().kind, ErrorKind::Busy);
    lock.unlock().unwrap();
    // A change at its very end is seen.
    *text.last_mut().unwrap() = b'x';
    fs::write(&file, &text).unwrap();
    let e = forget(&w, &note).unwrap_err();
    assert!(e.message.contains("look again"), "{e}");
    forget(&w, &w.publisher.unfinished()[0]).unwrap();
    assert!(!file.exists() && w.publisher.unfinished().is_empty());
}

#[test]
fn a_note_says_while_another_editor_may_be_at_it() {
    let w = World::new("at-it");
    fs::write(w.gh("refuses"), "connection reset").unwrap();
    let job = w.start_with(w.watched());
    let plan = w.plan(job);
    fs::write(w.gh("pause"), "push").unwrap();
    // Somebody only reads the notes at the very moment of the yes: that holds up nothing for good.
    let dir = w.unfinished();
    let lock = || {
        let mut how = fs::File::options();
        let file = how.create(true).truncate(false).read(true).write(true);
        file.open(dir.join("sending.lock")).unwrap()
    };
    let reads = lock();
    reads.lock_shared().unwrap();
    w.publisher
        .confirm(job, plan.ask, Answers::default())
        .unwrap();
    std::thread::sleep(std::time::Duration::from_millis(300));
    reads.unlock().unwrap();
    w.paused();
    // An earlier one, of which it is known how it ended, is not what goes on now.
    let known = "d".repeat(40);
    let note = summed(
        json!({ "publish": "x", "branch": "flow/lite-other-pack-1.0.0",
        "versions": [lite("other-pack", "1.0.0")], "commit": known, "never": "refused",
        "opened": null }),
    );
    fs::write(w.left(&known), note.to_string()).unwrap();
    let other = w.beside();
    let busy = || {
        let all = other.publisher.unfinished();
        let of = |name: &str| all.iter().find(|l| l.name == name).unwrap().busy;
        (of(&plan.commit), of(&known))
    };
    // Looking does not let the publish go wrong, however often.
    for _ in 0..20 {
        assert_eq!(busy(), (Some(Busy::InUse), None));
    }
    w.go_on("pause");
    let state = w.rest(job);
    assert!(
        matches!(&state, State::Failed { fate, .. } if *fate == Fate::Unknown),
        "{state:?}"
    );
    // Waited for: a process another test starts meanwhile may hold the lock for a moment.
    let over = || {
        (0..200).any(|_| {
            std::thread::sleep(std::time::Duration::from_millis(10));
            busy() == (None, None)
        })
    };
    assert!(over());
    // Another one that only looks at the same time is not taken for a publish.
    reads.lock_shared().unwrap();
    assert!(over());
    // Then a note that is missing is gone, and not while somebody may be writing one over.
    assert!(other.publisher.listed().sure);
    reads.unlock().unwrap();
    reads.lock().unwrap();
    assert!(!other.publisher.listed().sure);
    reads.unlock().unwrap();
    other.publisher.stop(std::time::Duration::from_secs(10));
    w.publisher.stop(std::time::Duration::from_secs(10));
}

#[test]
fn a_look_at_the_notes_is_no_miss_when_nobody_can_say_who_publishes() {
    let w = World::new("first-look");
    let first = w.beside();
    let lock = w.unfinished().join("sending.lock");
    assert!(!lock.exists());
    // The very first look already has the lock, so that the very first publish waits for it.
    assert!(first.publisher.unfinished().is_empty());
    assert!(lock.is_file());
    let name = "d".repeat(40);
    let note = summed(
        json!({ "publish": "x", "branch": "flow/lite-other-pack-1.0.0",
        "versions": [lite("other-pack", "1.0.0")], "commit": name, "never": null,
        "opened": null }),
    );
    fs::write(w.left(&name), note.to_string()).unwrap();
    // It cannot be opened, by anybody. That is no other editor, and is said as what it is.
    fs::remove_file(&lock).unwrap();
    fs::create_dir(&lock).unwrap();
    let shown = first.publisher.unfinished().remove(0);
    assert_eq!(shown.busy, Some(Busy::Unknown));
    assert_eq!(shown.path, Some(lock.display().to_string()));
}

#[cfg(unix)]
#[test]
fn a_pipe_in_place_of_a_lock_holds_up_no_look_and_no_write() {
    let w = World::new("pipe");
    let [(sent, _), _, _, _] = as_before(&w);
    let dir = w.unfinished();
    let lock = dir.join("sending.lock");
    let (job, plan) = w.asked();
    let name = "d".repeat(40);
    let note = summed(
        json!({ "publish": "x", "branch": "flow/lite-other-pack-1.0.0",
        "versions": [lite("other-pack", "1.0.0")], "commit": name, "never": null,
        "opened": null }),
    );
    fs::write(w.left(&name), note.to_string()).unwrap();
    let elsewhere = w.dir.join("elsewhere");
    let link = || std::os::unix::fs::symlink(&elsewhere, &lock).unwrap();
    let pipes = || pipe(&lock);
    for odd in [&pipes as &dyn Fn(), &link] {
        let _ = fs::remove_file(&lock);
        odd();
        let (other, setup, request) = (w.beside(), w.setup(), w.request());
        let (shown, no, kept) = soon(move || {
            let shown = other.publisher.unfinished().remove(0);
            let no = starts(&other.publisher, setup, request).unwrap_err();
            let kept = forget(&other, &shown).unwrap_err();
            // It is a part of the same folder, which is not to be removed yet.
            std::mem::forget(other);
            (shown, no, kept)
        });
        assert_eq!(shown.busy, Some(Busy::Unknown));
        assert_eq!(no.kind, ErrorKind::Io);
        for e in [no, kept] {
            assert!(e.message.contains("sending.lock"), "{e}");
            assert!(e.message.contains("can't be used"), "{e}");
            assert!(!e.message.contains("another editor"), "{e}");
        }
        // Nor is anything made where a link leads.
        assert!(!elsewhere.exists());
    }
    // Nor after the yes, which is no other editor's doing either.
    let State::Failed { message, fate, .. } = w.yes(job, &plan) else {
        panic!();
    };
    assert!(message.contains("can't be used"), "{message}");
    assert_eq!((fate, &*w.branches()), (Fate::NotOpened, "main"));
    // The locks of an earlier version are opened in the same way.
    fs::remove_file(&lock).unwrap();
    for name in ["notes.lock", "merges.lock"] {
        let lock = w.dir.join("data/merges").join(name);
        let _ = fs::remove_file(&lock);
        pipe(&lock);
        let other = w.beside();
        let e = soon(move || {
            let all = other.publisher.unfinished();
            let shown = all.iter().find(|l| l.place == Place::Publishes);
            let e = forget(&other, shown.unwrap()).unwrap_err();
            std::mem::forget(other);
            e
        });
        assert!(e.message.contains(name), "{e}");
        assert!(sent.exists());
        fs::remove_file(&lock).unwrap();
    }
}

#[test]
fn a_yes_reaches_only_the_publish_whose_changes_were_shown() {
    let w = World::new("which-one");
    w.noted(&w.publisher);
    let (first, shown) = w.asked();
    w.publisher.cancel(first).unwrap();
    w.until(first, |s| matches!(s, State::Cancelled));
    let (second, plan) = w.asked();
    // Both are at their first question, so only the number of the publish tells them apart.
    assert_eq!((shown.ask, plan.ask), (1, 1));
    let missing =
        |e: tamma_flow_editor_lib::flows::HostError| assert_eq!(e.kind, ErrorKind::Missing);
    let no = Answers::default();
    missing(w.publisher.confirm(first, 1, no).unwrap_err());
    missing(w.publisher.review(first, 1, "claude").unwrap_err());
    // A cancel says the same once more, and is not one of the publish that is there now.
    w.publisher.cancel(first).unwrap();
    missing(w.publisher.read(first).unwrap_err());
    // One that the host refused was never started: nothing answers to its number.
    let e = w
        .publisher
        .start("99", w.publisher.turn(), w.setup(), w.request())
        .unwrap_err();
    assert_eq!(e.kind, ErrorKind::Busy);
    missing(w.publisher.read("99").unwrap_err());
    assert!(matches!(
        w.publisher.read(second),
        Ok(State::Confirm { .. })
    ));
    assert_eq!(w.branches(), "main");
    assert!(matches!(w.yes(second, &plan), State::Opened { .. }));
}

#[test]
fn a_start_that_comes_after_its_cancel_starts_nothing() {
    let w = World::new("cancel-first");
    let start = |id: &str| {
        w.publisher
            .start(id, w.publisher.turn(), w.setup(), w.request())
    };
    // The host knows nothing of it yet, or refused it.
    w.publisher.cancel("late").unwrap();
    assert_eq!(start("late").unwrap_err().kind, ErrorKind::Invalid);
    let kind = |id: &str| w.publisher.read(id).unwrap_err().kind;
    assert_eq!(kind("late"), ErrorKind::Missing);
    assert!(!w.publisher.is_busy() && w.calls().is_empty());
    // Another one is not held up by that, nor cancelled by the cancel of one that is not there.
    start("next").unwrap();
    let plan = w.plan("next");
    w.publisher.cancel("nobody").unwrap();
    assert!(matches!(
        w.publisher.read("next"),
        Ok(State::Confirm { .. })
    ));
    assert!(matches!(w.yes("next", &plan), State::Opened { .. }));
}

/// The same steps are gone through with the stand-in that the window is tested with.
#[test]
fn answers_to_the_number_of_a_publish_as_the_stand_in_of_the_window_does() {
    let steps: Vec<[String; 3]> = serde_json::from_str(include_str!("numbers.json")).unwrap();
    let w = World::new("numbers");
    for (i, [what, id, want]) in steps.iter().enumerate() {
        let one = &w.publisher;
        let said = match &**what {
            "start" => one.start(id, one.turn(), w.setup(), w.request()),
            "cancel" => one.cancel(id),
            "ask" => {
                w.plan(id);
                Ok(())
            }
            "end" => {
                let goes = |s: &State| matches!(s, State::Working { .. } | State::Confirm { .. });
                w.until(id, |s| !goes(s));
                Ok(())
            }
            "yes" => one.confirm(id, 1, Answers::default()),
            "read" => one.read(id).map(|_| ()),
            _ => panic!("{what}"),
        };
        let said = said.map_or_else(|e| serde_json::to_value(e.kind).unwrap(), |()| json!("ok"));
        assert_eq!(said, **want, "{i}: {what} {id}");
    }
}

#[test]
fn the_number_of_a_publish_is_only_compared_and_has_to_be_one() {
    let w = World::new("number");
    let start = |id: &str| {
        w.publisher
            .start(id, w.publisher.turn(), w.setup(), w.request())
    };
    for bad in [String::new(), "x".repeat(65)] {
        assert_eq!(start(&bad).unwrap_err().kind, ErrorKind::Invalid);
        assert_eq!(w.publisher.read(&bad).unwrap_err().kind, ErrorKind::Missing);
    }
    start("../any thing").unwrap();
    assert!(w.publisher.read("../any thing").is_ok());
}

#[test]
fn an_answer_that_says_a_thing_twice_is_not_read() {
    for part in ["number", "commit", "account"] {
        let w = World::new(&format!("twice-{part}"));
        w.noted(&w.publisher);
        let (job, plan) = w.asked();
        let twice = |is: &str, one: String, other: &str| {
            if is == part {
                format!("{other}, {one}")
            } else {
                one
            }
        };
        // The last one of each is as it should be.
        let says = format!(
            "{{ {}, \"head\": {{ {} }}, \"user\": {{ {} }} }}",
            twice("number", "\"number\": 7".into(), "\"number\": 8"),
            twice(
                "commit",
                format!("\"sha\": \"{}\"", plan.commit),
                &format!("\"sha\": \"{}\"", "e".repeat(40)),
            ),
            twice(
                "account",
                "\"login\": \"someone\"".into(),
                "\"login\": \"another\""
            ),
        );
        fs::write(w.gh("says"), says).unwrap();
        let state = w.yes(job, &plan);
        assert!(
            matches!(&state, State::Failed { fate, .. } if *fate == Fate::Unknown),
            "{part}: {state:?}"
        );
        let [note] = &w.publisher.unfinished()[..] else {
            panic!("{part}")
        };
        assert_eq!(
            (&*note.name, note.pull, note.never),
            (&*plan.commit, None, None)
        );
    }
}

#[test]
fn whatever_ends_as_a_note_does_and_is_none_holds_every_publish() {
    let w = World::new("odd-names");
    let dir = w.unfinished();
    fs::create_dir_all(&dir).unwrap();
    // What the app itself puts there is none of them.
    let commit = "d".repeat(40);
    for own in [
        "sending.lock".into(),
        format!("{commit}.set-aside-1"),
        format!(".{commit}.json.1-0.next"),
    ] {
        fs::write(dir.join(own), "").unwrap();
    }
    w.noted(&w.publisher);
    assert!(w.publisher.unfinished().is_empty());
    // Files beside that folder, which no name from the window leads to.
    let outside = w.dir.join("data/outside.json");
    fs::write(&outside, "theirs").unwrap();

    let mut odd: Vec<std::ffi::OsString> = vec![
        "notes.json".into(),
        ".json".into(),
        format!("{}.json", "E".repeat(40)).into(),
        format!("{commit} 2.json").into(),
    ];
    for name in &odd {
        fs::write(dir.join(name), "kept").unwrap();
    }
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStringExt;
        for name in [format!("{commit}.json"), "link.json".into()] {
            std::os::unix::fs::symlink(w.dir.join("nowhere"), dir.join(&name)).unwrap();
            odd.push(name.into());
        }
        // One to a file that could be read is not the app's either.
        let name = format!("{}.json", "c".repeat(40));
        std::os::unix::fs::symlink(&outside, dir.join(&name)).unwrap();
        odd.push(name.into());
        // Some file systems take no such name.
        let name = std::ffi::OsString::from_vec(b"a\xffb.json".to_vec());
        if fs::write(dir.join(&name), "kept").is_ok() {
            odd.push(name);
        }
    }
    let calls = w.calls();
    for left in (0..odd.len()).rev() {
        let shown = w.publisher.unfinished();
        assert_eq!(shown.len(), left + 1, "{shown:?}");
        assert!(shown.iter().all(|l| l.broken == Some(Broken::NoNote)));
        let e = starts(&w.publisher, w.setup(), w.request()).unwrap_err();
        assert_eq!((e.kind, &*e.message), (ErrorKind::Io, NO_NOTE));
        // The window is told where each one is, and can say it.
        serde_json::to_value(&shown).unwrap();
        assert!(shown[0].path.as_ref().unwrap().contains("unfinished"));
        let full = outside.with_extension("");
        for name in [
            "../outside",
            full.to_str().unwrap(),
            "sending",
            "notes/../notes",
            "x",
        ] {
            assert!(
                w.publisher.set_aside(Place::Unfinished, name).is_err(),
                "{name}"
            );
        }
        w.publisher
            .set_aside(Place::Unfinished, &shown[0].id)
            .unwrap();
    }
    assert!(w.publisher.unfinished().is_empty());
    assert_eq!(fs::read(&outside).unwrap(), b"theirs");
    // Each is there still, under another name.
    let names = fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name());
    let aside = names.filter(|n| n.to_string_lossy().contains(".set-aside-"));
    assert_eq!(aside.count(), odd.len() + 1);
    assert_eq!(w.calls(), calls);
    assert!(matches!(w.confirmed(), State::Opened { .. }));
}

#[cfg(unix)]
#[test]
fn what_took_the_place_of_a_note_is_set_aside_and_not_forgotten() {
    for (place, dir, name) in [
        (Place::Unfinished, "unfinished", "d".repeat(40)),
        (Place::Publishes, "publishes", "d".repeat(40)),
        (Place::Merges, "merges", "7".into()),
    ] {
        for link in [true, false] {
            let w = World::new(&format!("in-place-{dir}-{link}"));
            let dir = w.dir.join("data").join(dir);
            fs::create_dir_all(&dir).unwrap();
            let file = dir.join(format!("{name}.json"));
            fs::write(&file, "{ damaged").unwrap();
            let shown = w.publisher.unfinished().remove(0);
            assert!(shown.mark.is_some(), "{shown:?}");
            // Something else has its name now: a link to the same words, or a folder.
            let theirs = w.dir.join("theirs");
            fs::rename(&file, &theirs).unwrap();
            if link {
                std::os::unix::fs::symlink(&theirs, &file).unwrap();
            } else {
                fs::create_dir(&file).unwrap();
            }
            let e = forget(&w, &shown).unwrap_err();
            assert!(e.message.contains("could not be forgotten"), "{e}");
            assert!(fs::symlink_metadata(&file).is_ok(), "{place:?}");
            // It never becomes a note, so it can be set aside, and holds every publish until then.
            let shown = w.publisher.unfinished();
            assert_eq!(shown.len(), 1, "{shown:?}");
            assert_eq!(shown[0].broken, Some(Broken::NoNote), "{place:?} {link}");
            assert_eq!(shown[0].mark, None);
            let e = starts(&w.publisher, w.setup(), w.request()).unwrap_err();
            assert_eq!((e.kind, &*e.message), (ErrorKind::Io, NO_NOTE));
            w.publisher.set_aside(place, &shown[0].id).unwrap();
            assert!(w.publisher.unfinished().is_empty());
            let aside = file.with_extension("set-aside-1");
            assert_eq!(aside.is_symlink(), link);
            assert_eq!(fs::read(&theirs).unwrap(), b"{ damaged");
        }
    }
}

#[test]
fn a_note_with_its_name_in_another_spelling_holds_every_publish_and_is_not_written_over() {
    for (i, end) in ["JSON", "Json", "j\u{17f}on"].into_iter().enumerate() {
        let (w, note) = left(&format!("spelled-{i}"));
        let file = w.left(&note.name);
        let odd = file.with_file_name(format!("{}.{end}", note.name));
        let text = fs::read(&file).unwrap();
        fs::rename(&file, &odd).unwrap();
        let shown = w.publisher.unfinished();
        assert_eq!(shown.len(), 1, "{shown:?}");
        assert_eq!(shown[0].broken, Some(Broken::NoNote), "{end}");
        let e = starts(&w.publisher, w.setup(), w.request()).unwrap_err();
        assert_eq!((e.kind, &*e.message), (ErrorKind::Io, NO_NOTE));
        // Its usual name may lead to it, and does not forget it.
        assert!(forget(&w, &note).is_err());
        assert_eq!(fs::read(&odd).unwrap(), text);
        w.publisher
            .set_aside(Place::Unfinished, &shown[0].id)
            .unwrap();
        assert!(w.publisher.unfinished().is_empty() && !odd.exists());
        assert_eq!(fs::read(file.with_extension("set-aside-1")).unwrap(), text);
    }
}

#[test]
fn a_note_that_got_another_spelling_during_a_publish_is_not_written_over() {
    let w = World::new("spelled-late");
    fs::write(w.gh("refuses"), "").unwrap();
    // The branch is sent when this runs.
    let (from, to) = (w.unfinished(), w.dir.join("note-at-push"));
    w.hook(
        "post-receive",
        &format!(
            "cd '{}' && for f in *.json; do mv \"$f\" \"${{f%.json}}.JSON\"; cp \"${{f%.json}}.JSON\" '{}'; done",
            from.display(),
            to.display()
        ),
    );
    let (job, plan) = w.asked();
    let State::Failed { unnoted, .. } = w.yes(job, &plan) else {
        panic!()
    };
    // What GitHub said could not be noted, which is said.
    assert_eq!(unnoted.map(|u| u.why).as_deref(), Some(NO_NOTE));
    let odd = from.join(format!("{}.JSON", plan.commit));
    assert_eq!(fs::read(odd).unwrap(), fs::read(to).unwrap());
    assert_eq!(fs::read_dir(from).unwrap().count(), 2, "it and the lock");
}

#[test]
fn a_note_that_was_changed_during_a_publish_is_neither_written_over_nor_removed() {
    const CHANGED: &str = "the note was changed since it was written, so it stays as it is";
    // What GitHub answers: no, a pull request with something else in it, and one that is as it
    // should be. And the branch was there already.
    for case in ["refuses", "opens", "good", "twice"] {
        let w = World::new(&format!("changed-note-{case}"));
        let dir = w.unfinished();
        let says = json!({ "head": { "sha": "e".repeat(40) } }).to_string();
        match case {
            "opens" => fs::write(w.gh(case), says).unwrap(),
            "good" => {}
            _ => fs::write(w.gh(case), "").unwrap(),
        }
        // The branch is sent when this runs.
        let hook = match case {
            "twice" => "pre-receive",
            _ => "post-receive",
        };
        let change = "for f in *.json; do printf changed > \"$f\"; done";
        w.hook(hook, &format!("cd '{}' && {change}", dir.display()));
        let (job, plan) = w.asked();
        let why = match w.yes(job, &plan) {
            State::Failed { unnoted, .. } if case == "refuses" => unnoted.map(|u| u.why),
            State::Opened { unnoted, .. } => unnoted.map(|u| u.why),
            State::Failed { message, .. } => Some(message),
            state => panic!("{case}: {state:?}"),
        };
        assert!(why.unwrap_or_default().contains(CHANGED), "{case}");
        assert_eq!(fs::read(w.left(&plan.commit)).unwrap(), b"changed");
        assert_eq!(fs::read_dir(dir).unwrap().count(), 2, "it and the lock");
    }
}

#[test]
fn a_note_that_an_earlier_version_writes_while_it_is_forgotten_is_never_lost() {
    for wait in [1, 5, 20, 40] {
        let w = World::new(&format!("written-meanwhile-{wait}"));
        w.noted(&w.publisher);
        let dir = w.dir.join("data").join("publishes");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join(format!("{}.json", "a".repeat(40)));
        // It takes a while to compare.
        fs::write(&file, vec![b' '; 4 * 1024 * 1024]).unwrap();
        let shown = w.publisher.unfinished().remove(0);
        let next = dir.join("next");
        fs::write(&next, "newer").unwrap();
        let there = file.clone();
        // Such a version writes with no lock that this one could wait for.
        let writes = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(wait));
            fs::rename(next, there).unwrap();
        });
        let _ = forget(&w, &shown);
        writes.join().unwrap();
        assert_eq!(fs::read(&file).ok().as_deref(), Some(&b"newer"[..]));
        assert_eq!(w.publisher.unfinished().len(), 1, "{wait}");
    }
}

#[test]
fn a_note_that_was_held_when_the_editor_crashed_is_found_again() {
    for (place, dir, name) in [
        (Place::Unfinished, "unfinished", "d".repeat(40)),
        (Place::Publishes, "publishes", "d".repeat(40)),
        (Place::Merges, "merges", "7".into()),
    ] {
        let w = World::new(&format!("held-{dir}"));
        let dir = w.dir.join("data").join(dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join(format!("{name}.json"));
        let held = dir.join(format!(".{name}.json.999-0.held"));
        fs::write(&held, "{ damaged").unwrap();
        // Somebody may be at it: it is not called gone.
        let locks = match place {
            Place::Unfinished => w.unfinished().join("sending.lock"),
            _ => w.dir.join("data/merges/merges.lock"),
        };
        fs::create_dir_all(locks.parent().unwrap()).unwrap();
        let lock = fs::File::create(locks).unwrap();
        lock.lock().unwrap();
        let shown = w.publisher.unfinished();
        assert_eq!(shown.len(), 1, "{place:?}");
        assert_eq!(
            (shown[0].place, shown[0].broken),
            (place, Some(Broken::Unread))
        );
        // It is known by its own name, and found by that of its file.
        assert_eq!(shown[0].name, name);
        assert_eq!(shown[0].path, Some(held.display().to_string()));
        assert!(held.exists());
        lock.unlock().unwrap();
        // It is back, and is forgotten like any other.
        let shown = w.publisher.unfinished();
        assert_eq!((shown.len(), &shown[0].name), (1, &name));
        assert!(shown[0].mark.is_some() && !held.exists());
        // One of the same name was written since: neither is written over.
        fs::write(&held, "{ older").unwrap();
        let shown = w.publisher.unfinished();
        assert_eq!(shown.len(), 2, "{shown:?}");
        let odd = shown.iter().find(|l| l.broken == Some(Broken::NoNote));
        w.publisher.set_aside(place, &odd.unwrap().id).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"{ damaged");
        let aside = held.with_extension("set-aside-1");
        assert_eq!(fs::read(aside).unwrap(), b"{ older");
        // The very same twice is only one.
        fs::write(&held, "{ damaged").unwrap();
        let shown = w.publisher.unfinished();
        assert!(shown.len() == 1 && !held.exists(), "{shown:?}");
        forget(&w, &shown[0]).unwrap();
        assert!(w.publisher.unfinished().is_empty());
    }
}

/// A publish whose request GitHub never answers, and what `meanwhile` does while that is on its way.
fn unanswered(name: &str, meanwhile: impl Fn(&World, &str, &Plan)) -> (World, Plan, State) {
    let w = World::new(name);
    w.noted(&w.publisher);
    fs::write(w.gh("refuses"), "connection reset").unwrap();
    let (job, plan) = w.asked();
    fs::write(w.gh("pause"), "POST").unwrap();
    w.publisher
        .confirm(job, plan.ask, Answers::default())
        .unwrap();
    w.paused();
    meanwhile(&w, job, &plan);
    let _ = fs::remove_file(w.gh("pause"));
    let state = w.rest(job);
    (w, plan, state)
}

/// Whether the next editor still refuses the same version.
fn is_held(w: &World) -> bool {
    let next = w.restarted();
    starts(&next.publisher, next.setup(), next.request()).is_err()
}

#[test]
fn a_note_that_went_away_before_an_answer_was_lost_is_written_again() {
    let (w, plan, state) = unanswered("gone-unanswered", |w, _, plan| {
        fs::remove_file(w.left(&plan.commit)).unwrap();
    });
    let State::Failed { fate, unnoted, .. } = state else {
        panic!("{state:?}")
    };
    assert_eq!((fate, unnoted), (Fate::Unknown, None));
    let note = w.publisher.unfinished().remove(0);
    assert_eq!((&note.name, note.never), (&plan.commit, None));
    assert!(is_held(&w));
}

#[test]
fn a_note_that_was_replaced_before_an_answer_was_lost_stays_and_is_told_of() {
    let (w, plan, state) = unanswered("replaced-unanswered", |w, _, plan| {
        let next = w.unfinished().join("next");
        fs::write(&next, "changed").unwrap();
        fs::rename(next, w.left(&plan.commit)).unwrap();
    });
    let State::Failed { fate, unnoted, .. } = state else {
        panic!("{state:?}")
    };
    assert_eq!(fate, Fate::Unknown);
    let unnoted = unnoted.expect("it is told");
    let why = unnoted.why;
    assert!(why.contains("was changed since it was written"), "{why}");
    assert!(!unnoted.unread);
    assert_eq!(fs::read(w.left(&plan.commit)).unwrap(), b"changed");
}

#[cfg(unix)]
#[test]
fn says_when_a_note_is_gone_and_cannot_be_written_again() {
    use std::os::unix::fs::PermissionsExt;
    let allow = |w: &World, mode| {
        fs::set_permissions(w.unfinished(), fs::Permissions::from_mode(mode)).unwrap();
    };
    let (w, _, state) = unanswered("gone-for-good", |w, _, plan| {
        fs::remove_file(w.left(&plan.commit)).unwrap();
        allow(w, 0o500);
    });
    allow(&w, 0o700);
    let State::Failed {
        fate,
        unnoted,
        branch,
        ..
    } = state
    else {
        panic!("{state:?}")
    };
    assert_eq!(fate, Fate::Unknown);
    assert!(unnoted.is_some_and(|u| !u.unsure && !u.unread));
    // It is all that leads to GitHub then.
    assert!(w.publisher.unfinished().is_empty());
    assert_eq!(branch.as_deref(), Some(BRANCH));
}

#[cfg(unix)]
#[test]
fn a_note_that_cannot_be_read_at_the_end_is_not_called_changed_or_gone() {
    use std::os::unix::fs::PermissionsExt;
    let mode = |file: &std::path::Path, mode| {
        fs::set_permissions(file, fs::Permissions::from_mode(mode)).unwrap();
    };
    for what in ["the note", "their folder"] {
        let of = |w: &World, plan: &Plan| match what {
            "the note" => w.left(&plan.commit),
            _ => w.unfinished(),
        };
        let name = format!("unread-at-the-end-{}", what.len());
        let (w, plan, state) = unanswered(&name, |w, _, plan| mode(&of(w, plan), 0o300));
        mode(&of(&w, &plan), 0o700);
        let State::Failed { fate, unnoted, .. } = state else {
            panic!("{state:?}")
        };
        assert_eq!(fate, Fate::Unknown);
        assert!(unnoted.is_some_and(|u| u.unread), "{what}");
        assert_eq!(w.publisher.unfinished().len(), 1);
    }
}

#[test]
fn a_publish_that_is_stopped_on_its_way_to_github_leaves_its_note() {
    let (w, _, state) = unanswered("stopped-on-its-way", |w, _, plan| {
        fs::remove_file(w.left(&plan.commit)).unwrap();
        // As at the end of the editor, when it takes too long.
        w.publisher.stop(std::time::Duration::from_millis(50));
    });
    // The branch is on GitHub, so it did not leave nothing behind.
    assert!(
        matches!(&state, State::Failed { fate, unnoted: None, .. } if *fate == Fate::Unknown),
        "{state:?}"
    );
    assert_eq!(w.publisher.unfinished().len(), 1);
    assert!(is_held(&w));
}

#[test]
fn a_note_of_an_earlier_version_in_another_spelling_holds_every_publish() {
    for (place, dir, name) in [
        (Place::Publishes, "publishes", "a".repeat(40)),
        (Place::Merges, "merges", "7".into()),
    ] {
        let w = World::new(&format!("spelled-{dir}"));
        let dir = w.dir.join("data").join(dir);
        fs::create_dir_all(&dir).unwrap();
        let odd = dir.join(format!("{name}.JSON"));
        fs::write(&odd, "theirs").unwrap();
        // What is no note there in any spelling is none.
        fs::write(dir.join("findings.JSON"), "theirs").unwrap();
        let shown = w.publisher.unfinished();
        assert_eq!(shown.len(), 1, "{shown:?}");
        assert_eq!(
            (shown[0].place, shown[0].broken),
            (place, Some(Broken::NoNote))
        );
        let e = starts(&w.publisher, w.setup(), w.request()).unwrap_err();
        assert_eq!((e.kind, &*e.message), (ErrorKind::Io, NO_NOTE));
        // Such a version is open, and may be at it.
        let locks = w.dir.join("data").join("merges");
        fs::create_dir_all(&locks).unwrap();
        let lock = fs::File::create(locks.join("merges.lock")).unwrap();
        lock.lock().unwrap();
        let e = w.publisher.set_aside(place, &shown[0].id).unwrap_err();
        assert_eq!(e.kind, ErrorKind::Busy);
        lock.unlock().unwrap();
        w.publisher.set_aside(place, &shown[0].id).unwrap();
        assert_eq!(
            fs::read(dir.join(format!("{name}.set-aside-1"))).unwrap(),
            b"theirs"
        );
        assert!(matches!(w.confirmed(), State::Opened { .. }));
    }
}

/// Some file systems take no name that is no text, and then there are no two that look alike.
#[cfg(unix)]
#[test]
fn of_two_names_that_look_alike_only_the_one_that_was_chosen_is_set_aside() {
    use std::os::unix::ffi::OsStrExt;
    let w = World::new("alike");
    let dir = w.unfinished();
    fs::create_dir_all(&dir).unwrap();
    let text = dir.join(r"a\xFFb.json");
    let odd = dir.join(std::ffi::OsStr::from_bytes(b"a\xffb.json"));
    fs::write(&text, "text").unwrap();
    if fs::write(&odd, "odd").is_err() {
        return;
    }
    w.noted(&w.publisher);
    let shown = w.publisher.unfinished();
    assert_eq!(shown[0].name, shown[1].name);
    let hex = |name: &[u8]| -> String { name.iter().map(|b| format!("{b:02x}")).collect() };
    w.publisher
        .set_aside(Place::Unfinished, &hex(b"a\xffb.json"))
        .unwrap();
    assert!(text.exists() && !odd.exists());
    // The name that is shown is not what it is known by.
    assert!(w
        .publisher
        .set_aside(Place::Unfinished, &shown[0].name)
        .is_err());
    w.publisher
        .set_aside(Place::Unfinished, &hex(br"a\xFFb.json"))
        .unwrap();
    assert!(w.publisher.unfinished().is_empty());
}

#[test]
fn a_name_as_long_as_can_be_is_set_aside_under_a_short_one() {
    let w = World::new("long-name");
    w.noted(&w.publisher);
    let dir = w.unfinished();
    fs::create_dir_all(&dir).unwrap();
    // Taken already, and not written over.
    fs::write(dir.join("long-name.set-aside-1"), "earlier").unwrap();
    let file = dir.join(format!("{}.json", "x".repeat(250)));
    fs::write(&file, "theirs").unwrap();
    assert!(starts(&w.publisher, w.setup(), w.request()).is_err());
    let shown = w.publisher.unfinished().remove(0);
    w.publisher.set_aside(Place::Unfinished, &shown.id).unwrap();
    assert!(!file.exists());
    let there = |n: usize| fs::read(dir.join(format!("long-name.set-aside-{n}"))).unwrap();
    assert_eq!((&*there(1), &*there(2)), (&b"earlier"[..], &b"theirs"[..]));
    assert!(matches!(w.confirmed(), State::Opened { .. }));
}

#[cfg(unix)]
#[test]
fn a_folder_of_notes_that_leads_nowhere_is_not_an_empty_one() {
    let w = World::new("nowhere");
    fs::create_dir_all(w.dir.join("data")).unwrap();
    let dir = w.unfinished();
    std::os::unix::fs::symlink(w.dir.join("nowhere"), &dir).unwrap();
    w.noted(&w.publisher);
    let shown = w.publisher.unfinished();
    assert_eq!(shown[0].broken, Some(Broken::NoNote));
    let e = starts(&w.publisher, w.setup(), w.request()).unwrap_err();
    assert_eq!((e.kind, &*e.message), (ErrorKind::Io, NO_NOTE));
    // The link is set aside, and nothing is made where it leads.
    w.publisher.set_aside(Place::Unfinished, "").unwrap();
    assert!(dir.with_extension("set-aside-1").is_symlink());
    assert!(matches!(w.confirmed(), State::Opened { .. }));
    assert!(!w.dir.join("nowhere").exists());
}

#[test]
fn what_is_in_the_way_of_a_folder_of_notes_is_set_aside_by_the_person() {
    for (i, (place, name)) in [
        (Place::Unfinished, "unfinished"),
        (Place::Publishes, "publishes"),
        (Place::Merges, "merges"),
    ]
    .into_iter()
    .enumerate()
    {
        let w = World::new(&format!("in-the-way-{i}"));
        w.noted(&w.publisher);
        let data = w.dir.join("data");
        let dir = data.join(name);
        fs::create_dir_all(&data).unwrap();
        fs::write(&dir, "theirs").unwrap();
        // What was set aside before is not written over.
        let aside = |n: usize| data.join(format!("{name}.set-aside-{n}"));
        fs::write(aside(1), "earlier").unwrap();
        let shown = w.publisher.unfinished();
        assert_eq!(shown.len(), 1, "{shown:?}");
        let what = (shown[0].place, &*shown[0].id, shown[0].broken);
        assert_eq!(what, (place, "", Some(Broken::NoNote)));
        assert_eq!(shown[0].path, Some(dir.display().to_string()));
        // It blocks until it was set aside, by nobody but the person.
        for _ in 0..2 {
            let e = starts(&w.publisher, w.setup(), w.request()).unwrap_err();
            assert_eq!((e.kind, &*e.message), (ErrorKind::Io, NO_NOTE));
        }
        assert!(w.calls().is_empty() && dir.is_file());
        w.publisher.set_aside(place, "").unwrap();
        let there = |n: usize| fs::read_to_string(aside(n)).unwrap();
        assert_eq!((&*there(1), &*there(2)), ("earlier", "theirs"));
        assert!(w.publisher.unfinished().is_empty());
        assert!(matches!(w.confirmed(), State::Opened { .. }), "{name}");
        // A folder that is one is in the way of nothing. This version has no use for the last one.
        assert_eq!(dir.is_dir(), place != Place::Merges);
        let e = w.publisher.set_aside(place, "").unwrap_err();
        assert_eq!(e.kind, ErrorKind::Invalid);
        assert!(!aside(3).exists());
    }
}

#[test]
fn two_publishes_of_one_commit_are_told_apart() {
    let a = World::new("one-commit");
    a.noted(&a.publisher);
    let b = a.beside();
    // The same files, author, message and parent, in the same second.
    fs::write(a.gh("date"), "2026-01-02T03:04:05Z").unwrap();
    let first = a.start_with(a.watched());
    let plan = a.plan(first);
    let second = b.start_with(b.watched());
    assert_eq!(b.plan(second).commit, plan.commit);
    // Both end without a word of GitHub's, so that their notes say the same but for the number.
    fs::write(a.gh("refuses"), "connection reset").unwrap();
    a.yes(first, &plan);
    let [mine] = &a.publisher.unfinished()[..] else {
        panic!()
    };
    assert_eq!(mine.publish.as_deref(), Some(first));
    // The other one neither goes on over that note, nor removes it.
    let state = b.yes(second, &plan);
    assert!(
        matches!(&state, State::Failed { fate, .. } if *fate == Fate::Held),
        "{state:?}"
    );
    assert_eq!(a.publisher.unfinished(), std::slice::from_ref(mine));
    // Once it is forgotten there may be a note of that very name again, of another publish.
    forget(&a, mine).unwrap();
    a.hub(&["branch", "-D", BRANCH]);
    let third = b.start_with(b.watched());
    let again = b.plan(third);
    assert_eq!(again.commit, plan.commit);
    b.yes(third, &again);
    let [theirs] = &a.publisher.unfinished()[..] else {
        panic!()
    };
    assert_eq!((&theirs.name, theirs.never), (&mine.name, mine.never));
    assert_eq!(theirs.publish.as_deref(), Some(third));
    // What was shown of the first does not forget it.
    let e = forget(&a, mine).unwrap_err();
    assert!(e.message.contains("look again"), "{e}");
    assert_eq!(a.publisher.unfinished(), std::slice::from_ref(theirs));
    std::mem::forget(b);
}

#[test]
fn a_branch_that_somebody_else_made_of_the_same_commit_is_not_taken_for_its_own() {
    let w = World::new("same-branch");
    // Git finds the very commit there already, and is content.
    fs::write(w.gh("twice"), "").unwrap();
    let job = w.start_with(w.watched());
    let plan = w.plan(job);
    let state = w.yes(job, &plan);
    assert!(
        matches!(&state, State::Exists { pull: None, .. }),
        "{state:?}"
    );
    // Its note would say that the branch may be left from this publish.
    assert!(w.publisher.unfinished().is_empty());
    assert_eq!(w.hub(&["rev-parse", BRANCH]), plan.commit);
    assert!(!w.gh("opened").exists());
}

#[test]
fn a_push_that_git_says_nothing_clear_of_leaves_its_note() {
    for (i, says) in [
        "",
        "To GitHub\nDone\n",
        // Half a line, of each kind.
        "=\tTO",
        "*\tTO\n",
        "=\t",
        // Or without all of its end.
        "=\tTO\t[",
        "*\tTO\t[",
        "=\tTO\t[up to",
        "*\tTO\t[new branch",
        // Another branch, whose name begins alike.
        "=\tTO-1\t[up to date]\nDone\n",
        "*\tTO-1\t[new branch]\nDone\n",
        // Both cannot be.
        "*\tTO\t[new branch]\n=\tTO\t[up to date]\nDone\n",
        "=\tTO\t[up to date]\n=\tTO\t[up to date]\nDone\n",
        "=\tTO\t[up to date]\n!\tTO\t[rejected]\nDone\n",
    ]
    .into_iter()
    .enumerate()
    {
        let w = World::new(&format!("push-says-{i}"));
        fs::write(w.gh("push-says"), says).unwrap();
        let job = w.start_with(w.watched());
        let plan = w.plan(job);
        let state = w.yes(job, &plan);
        assert!(
            matches!(
                &state,
                State::Failed {
                    fate: Fate::NoPull,
                    ..
                }
            ),
            "{says:?}: {state:?}"
        );
        assert_eq!(w.hub(&["rev-parse", BRANCH]), plan.commit);
        let [note] = &w.publisher.unfinished()[..] else {
            panic!("{says:?}")
        };
        assert_eq!(
            (&*note.name, note.never),
            (&*plan.commit, Some(Never::Unasked))
        );
        assert!(!w.gh("opened").exists());
    }
}

#[cfg(unix)]
#[test]
fn a_link_is_no_folder_of_notes_wherever_it_leads() {
    use std::os::unix::fs::symlink;
    let a = World::new("linked-folders");
    let publishes = a.dir.join("data").join("publishes");
    let job = a.start_with(a.watched());
    let plan = a.plan(job);
    a.hook("post-receive", "printf ls-remote > ../../../gh/pause");
    a.publisher
        .confirm(job, plan.ask, Answers::default())
        .unwrap();
    a.paused();
    // The branch is sent, and the folder of earlier versions leads to the notes of this one.
    fs::remove_dir_all(&publishes).unwrap();
    symlink(a.unfinished(), &publishes).unwrap();
    let b = a.beside();
    let shown = b.publisher.unfinished();
    let [note, link] = &shown[..] else {
        panic!("{shown:?}")
    };
    assert_eq!(
        (note.place, note.busy),
        (Place::Unfinished, Some(Busy::InUse))
    );
    let what = (link.place, &*link.id, link.broken);
    assert_eq!(what, (Place::Publishes, "", Some(Broken::NoNote)));
    // The note of the publish that goes on is not forgotten by the other name.
    let mark = sha256(&fs::read(a.left(&plan.commit)).unwrap());
    let forgets = b.publisher.forget(Place::Publishes, &plan.commit, &mark);
    assert!(forgets.is_err());
    assert!(a.left(&plan.commit).exists());
    let e = starts(&b.publisher, b.setup(), b.request()).unwrap_err();
    assert_eq!((e.kind, &*e.message), (ErrorKind::Io, NO_NOTE));
    a.go_on("pause");
    assert!(matches!(a.rest(job), State::Opened { .. }));
    b.publisher.set_aside(Place::Publishes, "").unwrap();
    assert!(b.publisher.unfinished().is_empty());
    std::mem::forget(b);
}

#[cfg(unix)]
#[test]
fn nothing_is_done_where_a_link_in_place_of_a_folder_of_notes_leads() {
    use std::os::unix::fs::symlink;
    for name in ["unfinished", "publishes", "merges"] {
        let w = World::new(&format!("linked-{name}"));
        let theirs = w.dir.join("theirs");
        fs::create_dir_all(&theirs).unwrap();
        // It looks like something that a crash left half written.
        let old = fs::File::create(theirs.join(".x.json.1-0.next")).unwrap();
        let hours = std::time::SystemTime::now() - std::time::Duration::from_secs(7200);
        old.set_modified(hours).unwrap();
        let names = || {
            let all = fs::read_dir(&theirs).unwrap();
            let mut all: Vec<_> = all.map(|e| e.unwrap().file_name()).collect();
            all.sort();
            all
        };
        // And like a note, in a spelling with which it would be set aside.
        let odd = ["a".repeat(40), "7".into()].map(|n| format!("{n}.JSON"));
        for name in &odd {
            fs::write(theirs.join(name), "theirs").unwrap();
        }
        let before = names();
        let (job, plan) = w.asked();
        let dir = w.dir.join("data").join(name);
        fs::rename(&dir, w.dir.join(name)).unwrap_or_default();
        symlink(&theirs, &dir).unwrap();
        // As at a start of the app.
        let next = w.beside();
        let shown = next.publisher.unfinished();
        std::mem::forget(next);
        assert_eq!(shown.len(), 1, "{shown:?}");
        assert_eq!(shown[0].broken, Some(Broken::NoNote), "{name}");
        // The note of a publish is not written there.
        assert!(matches!(w.yes(job, &plan), State::Failed { .. }), "{name}");
        assert_eq!(names(), before, "{name}");
        assert_eq!(w.branches(), "main", "{name}");
        // Only the link is set aside.
        w.publisher.stop(std::time::Duration::from_secs(10));
        let place = shown[0].place;
        for name in &odd {
            let id: String = name.bytes().map(|b| format!("{b:02x}")).collect();
            assert!(w.publisher.set_aside(place, &id).is_err());
        }
        assert_eq!(names(), before, "{name}");
        w.publisher.set_aside(place, "").unwrap();
        assert!(dir.with_extension("set-aside-1").is_symlink());
        assert_eq!(names(), before, "{name}");
        assert!(matches!(w.confirmed(), State::Opened { .. }), "{name}");
    }
}

#[test]
fn what_a_crash_left_half_written_goes_and_no_record_does() {
    let w = World::new("half-written");
    let data = w.dir.join("data");
    let long_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(7200);
    let put = |dir: &str, name: &str| {
        let file = data.join(dir).join(name);
        fs::create_dir_all(data.join(dir)).unwrap();
        fs::write(&file, name).unwrap();
        let open = fs::File::options().write(true).open(&file).unwrap();
        open.set_modified(long_ago).unwrap();
        file
    };
    let commit = format!("{}.json", "d".repeat(40));
    let mut half = vec![];
    let mut whole = vec![];
    for (dir, names) in [
        ("unfinished", &[&*commit, "sending.lock"][..]),
        ("publishes", &[&commit, "account", "agent"]),
    ] {
        for name in names {
            half.push(put(dir, &format!(".{name}.1-0.next")));
            whole.push(put(dir, name));
        }
    }
    // Another editor may be writing this one right now.
    let new = data.join("unfinished").join(".x.json.2-0.next");
    fs::write(&new, "").unwrap();
    w.noted(&w.publisher);
    assert!(half.iter().all(|f| !f.exists()), "{half:?}");
    assert!(whole.iter().all(|f| f.exists()), "{whole:?}");
    assert!(new.exists());
}

#[test]
fn a_new_note_is_kept_where_an_earlier_version_does_not_look() {
    let (w, _) = left("apart");
    let publishes = w.dir.join("data").join("publishes");
    let all = fs::read_dir(publishes).unwrap().flatten();
    let names: Vec<_> = all.map(|e| e.file_name()).collect();
    assert!(
        names
            .iter()
            .all(|n| !n.to_string_lossy().ends_with(".json")),
        "{names:?}"
    );
    // It makes no folder for merges, for this version has none.
    assert!(!w.dir.join("data").join("merges").exists());
}

#[test]
fn a_page_that_is_loaded_again_is_told_of_a_publish_that_goes_on() {
    let (w, plan, state) = unanswered("loaded-again", |w, _, plan| {
        w.publisher.abandon();
        // It is on its way to GitHub, so it goes on without a page.
        let shown = w.publisher.listed();
        assert!(shown.busy);
        assert_eq!(shown.notes.len(), 1, "{shown:?}");
        assert_eq!(shown.notes[0].name, plan.commit);
    });
    assert!(
        matches!(&state, State::Failed { fate, .. } if *fate == Fate::Unknown),
        "{state:?}"
    );
    while w.publisher.is_busy() {
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    let left = w.publisher.listed();
    assert!(!left.busy);
    assert_eq!((left.notes.len(), &left.notes[0].name), (1, &plan.commit));
    assert!(starts(&w.publisher, w.setup(), w.request()).is_err());
}

#[cfg(unix)]
#[test]
fn a_large_note_of_an_earlier_version_holds_up_no_publish_and_no_list() {
    use std::time::Duration;
    let w = World::new("large-earlier");
    let other = w.beside();
    let (job, plan) = other.asked();
    let dir = w.dir.join("data").join("publishes");
    fs::create_dir_all(&dir).unwrap();
    // It takes no room on the disk, and longer to read than anybody waits.
    let large = fs::File::create(dir.join(format!("{}.json", "d".repeat(40)))).unwrap();
    large.set_len(1 << 40).unwrap();
    std::thread::scope(|all| {
        let earlier = all.spawn(|| w.publisher.earlier());
        std::thread::sleep(Duration::from_millis(300));
        // Whatever fails below, the reading ends.
        let ends = Ends(&large);
        let (done, ended) = std::sync::mpsc::channel();
        let (publisher, note) = (&w.publisher, w.left(&"a".repeat(40)));
        all.spawn(move || {
            fs::create_dir_all(note.parent().unwrap()).unwrap();
            fs::write(&note, "{ damaged").unwrap();
            let shown = publisher.listed().notes;
            fs::remove_file(&note).unwrap();
            done.send(shown).unwrap();
        });
        // What holds every publish is shown, with the large one as it is.
        let shown = ended.recv_timeout(Duration::from_secs(20)).unwrap();
        assert_eq!(shown.len(), 1, "{shown:?}");
        assert_eq!(shown[0].broken, Some(Broken::Damaged));
        let state = other.yes(job, &plan);
        assert!(matches!(state, State::Opened { .. }), "{state:?}");
        assert!(!earlier.is_finished());
        drop(ends);
        assert_eq!(earlier.join().unwrap().unwrap().len(), 1);
    });
}

/// Makes a large file an empty one at the end, so that nobody goes on reading it.
#[cfg(unix)]
struct Ends<'a>(&'a fs::File);

#[cfg(unix)]
impl Drop for Ends<'_> {
    fn drop(&mut self) {
        self.0.set_len(0).unwrap();
    }
}

#[cfg(unix)]
#[test]
fn earlier_notes_are_read_for_one_page_at_a_time_and_then_for_the_last_that_asked() {
    use std::time::Duration;
    let w = World::new("one-list");
    let dir = w.dir.join("data").join("publishes");
    fs::create_dir_all(&dir).unwrap();
    let large = fs::File::create(dir.join(format!("{}.json", "d".repeat(40)))).unwrap();
    large.set_len(1 << 40).unwrap();
    std::thread::scope(|all| {
        let ends = Ends(&large);
        // The first takes long, and the others come while it does.
        let [first, second, third] = [(); 3].map(|()| {
            let list = all.spawn(|| w.publisher.earlier().map(|l| l.len()));
            std::thread::sleep(Duration::from_millis(500));
            list
        });
        // One that was overtaken doesn't wait for it.
        assert!(second.is_finished());
        assert_eq!(second.join().unwrap().unwrap_err().kind, ErrorKind::Busy);
        assert!(!first.is_finished() && !third.is_finished());
        drop(ends);
        assert_eq!(first.join().unwrap().unwrap(), 1);
        assert_eq!(third.join().unwrap().unwrap(), 1);
    });
}

#[cfg(unix)]
#[test]
fn two_large_notes_of_one_name_are_not_read_to_answer_a_publish() {
    use std::time::Duration;
    for place in ["publishes", "merges", "unfinished"] {
        let w = World::new(&format!("large-held-{place}"));
        let (job, plan) = w.asked();
        let dir = w.dir.join("data").join(place);
        fs::create_dir_all(&dir).unwrap();
        let name = match place {
            "merges" => "7".into(),
            _ => "d".repeat(40),
        };
        let names = [format!("{name}.json"), format!(".{name}.json.999-0.held")];
        let large = names.each_ref().map(|name| {
            let file = fs::File::create(dir.join(name)).unwrap();
            file.set_len(1 << 40).unwrap();
            file
        });
        std::thread::scope(|all| {
            let (done, ended) = std::sync::mpsc::channel::<()>();
            let late = all.spawn(move || {
                let late = ended.recv_timeout(Duration::from_secs(50)).is_err();
                large.iter().for_each(|file| file.set_len(0).unwrap());
                late
            });
            let state = w.yes(job, &plan);
            // Nor does a list keep others from publishing while it looks at those of this version.
            if place == "unfinished" {
                assert_eq!(w.publisher.listed().notes.len(), 2);
            }
            done.send(()).ok();
            assert!(!late.join().unwrap(), "{place}: they were read");
            let State::Failed { message, fate, .. } = state else {
                panic!("{place}: {state:?}");
            };
            assert_eq!(fate, Fate::NotOpened);
            assert!(message.contains("Nothing is published before"), "{message}");
        });
        // Neither is gone.
        assert!(names.iter().all(|name| dir.join(name).exists()));
    }
}
