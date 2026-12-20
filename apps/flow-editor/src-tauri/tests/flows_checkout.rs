//! The flows checkout: its `flows.json`, which folder a source uses, and what is published.

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use tamma_flow_editor_lib::flows::{ErrorKind, HostError, WriteMode};
use tamma_flow_editor_lib::layout::Layout;
use tamma_flow_editor_lib::place::{self, Kind, Place};

static NEXT: AtomicUsize = AtomicUsize::new(0);

/// A fresh folder under the system temp folder, removed when dropped.
struct TempDir(PathBuf);
impl TempDir {
    fn new() -> Self {
        let n = NEXT.fetch_add(1, Ordering::SeqCst);
        let p = std::env::temp_dir().join(format!("flow-editor-place-{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        TempDir(fs::canonicalize(p).unwrap())
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn put(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn layout() -> Value {
    json!({
        "layout_version": 1,
        "sources": {
            "shared": { "path": "shared", "tooling": null },
            "local": { "path": "local", "tooling": null },
            "brain": { "path": "brain", "tooling": { "repository": "x/y", "released": "0" } },
            "lite": { "path": "lite", "tooling": { "repository": "x/z", "released": "0" } }
        },
        "channels": ["staging"]
    })
}

fn flows_checkout(t: &TempDir, layout: &Value) -> PathBuf {
    let root = t.0.join("flows");
    put(&root.join("flows.json"), &layout.to_string());
    root
}

fn desktop_checkout(t: &TempDir) -> PathBuf {
    let root = t.0.join("tamma-desktop");
    fs::create_dir_all(root.join("crates").join("tamma-workflows")).unwrap();
    root
}

fn old_flow(root: &Path, id: &str, version: &str) -> PathBuf {
    let dir = root.join("crates").join("tamma-workflows").join("flows");
    dir.join(id).join(format!("{version}.json"))
}

/// A path as programs other than Rust ones take it.
fn plain(p: &Path) -> String {
    p.to_string_lossy().trim_start_matches(r"\\?\").to_owned()
}

fn git(root: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@example.invalid"])
        .args(["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false"])
        .args(args)
        .current_dir(plain(root))
        .output()
        .unwrap();
    let said = String::from_utf8_lossy(&out.stderr);
    assert!(out.status.success(), "git {args:?}: {said}");
}

/// Commits what is there as the checkout's `origin/main`.
fn publish(root: &Path) {
    if !root.join(".git").exists() {
        git(root, &["init", "-q"]);
    }
    git(root, &["add", "-A"]);
    git(root, &["commit", "-q", "--allow-empty", "-m", "x"]);
    git(root, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
}

fn lite(root: &Path) -> Place {
    place::of("lite", Some(root), None).unwrap()
}

fn kind<T: std::fmt::Debug>(r: Result<T, HostError>) -> ErrorKind {
    r.unwrap_err().kind
}

#[test]
fn knows_a_flows_checkout_by_its_flows_json() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    let open = Layout::open(&root).unwrap();
    assert_eq!(open.root, fs::canonicalize(&root).unwrap());
    let e = Layout::open(&t.0).unwrap_err();
    assert_eq!(e.kind, ErrorKind::NotACheckout);
    assert!(e.message.contains("flows.json"), "{e}");
    assert_eq!(
        kind(Layout::open(&t.0.join("nowhere"))),
        ErrorKind::NotACheckout
    );
}

#[test]
fn refuses_a_layout_version_it_does_not_know() {
    for (version, says) in [
        (json!(2), "2"),
        (json!(0), "0"),
        (json!("1"), "\"1\""),
        (json!(1.5), "1.5"),
        (Value::Null, "none"),
    ] {
        let t = TempDir::new();
        let mut l = layout();
        l["layout_version"] = version;
        let e = Layout::open(&flows_checkout(&t, &l)).unwrap_err();
        assert_eq!(e.kind, ErrorKind::NotACheckout);
        assert!(e.message.contains("layout_version"), "{e}");
        assert!(e.message.contains(says), "{e}");
        assert!(e.message.contains("update the editor"), "{e}");
    }
}

#[test]
fn refuses_a_flows_json_that_is_not_a_layout() {
    for text in [
        "",
        "[]",
        "{\"layout_version\": 1}",
        "{\"layout_version\": 1, \"sources\": []}",
    ] {
        let t = TempDir::new();
        let root = t.0.join("flows");
        put(&root.join("flows.json"), text);
        let e = Layout::open(&root).unwrap_err();
        assert_eq!(e.kind, ErrorKind::NotACheckout, "{text}");
    }
}

#[test]
fn refuses_folders_that_leave_the_checkout() {
    for path in [
        "",
        ".",
        "..",
        "../lite",
        "lite/../../x",
        "/lite",
        "/",
        "lite//x",
        "lite/",
        "C:\\lite",
        "C:lite",
        "c:/lite",
        "\\\\server\\share",
        "a\\b",
        ".git",
        "lite/.hidden",
        "lite.",
        "nul",
        "lite/con.txt",
        ":(glob)*",
        "lite\u{0}",
    ] {
        let t = TempDir::new();
        let mut l = layout();
        l["sources"]["lite"]["path"] = json!(path);
        let e = Layout::open(&flows_checkout(&t, &l)).unwrap_err();
        assert_eq!(e.kind, ErrorKind::Outside, "{path:?}: {e}");
        assert!(e.message.contains("lite"), "{e}");
    }
    // A folder that is not text at all.
    let t = TempDir::new();
    let mut l = layout();
    l["sources"]["lite"]["path"] = json!(7);
    assert!(Layout::open(&flows_checkout(&t, &l)).is_err());
}

#[test]
fn refuses_two_sources_in_one_folder() {
    for (a, b) in [
        ("lite", "lite"),
        ("flows", "flows/lite"),
        ("flows", "Flows/lite"),
    ] {
        let t = TempDir::new();
        let mut l = layout();
        l["sources"]["shared"]["path"] = json!(a);
        l["sources"]["lite"]["path"] = json!(b);
        let e = Layout::open(&flows_checkout(&t, &l)).unwrap_err();
        assert_eq!(e.kind, ErrorKind::NotACheckout, "{a} {b}: {e}");
    }
}

#[test]
fn reads_and_writes_in_the_folder_flows_json_names() {
    let t = TempDir::new();
    let mut l = layout();
    l["sources"]["lite"]["path"] = json!("tiers/Lite_1");
    let root = flows_checkout(&t, &l);
    let p = lite(&root);
    assert_eq!(p.kind, Kind::Flows);
    p.write("sample-pack", "1.0.0", "{}\n", WriteMode::Create, None)
        .unwrap();
    let file = root.join("tiers").join("Lite_1").join("sample-pack");
    assert_eq!(fs::read_to_string(file.join("1.0.0.json")).unwrap(), "{}\n");
    assert_eq!(p.read("sample-pack", "1.0.0").unwrap(), "{}\n");
    let listed = p.list().unwrap();
    assert_eq!(listed.flows.len(), 1);
    assert_eq!(listed.flows[0].id, "sample-pack");
    assert_eq!(listed.flows[0].folder.as_deref(), Some("lite"));
    assert_eq!(
        listed.flows[0].versions[0].file,
        "tiers/Lite_1/sample-pack/1.0.0.json"
    );
}

#[test]
fn lists_only_files_of_the_layout() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    let dir = root.join("lite");
    for name in [
        "sample-pack/1.10.0.json",
        "sample-pack/1.9.0.json",
        "sample-pack/01.0.0.json",
        "sample-pack/+1.0.0.json",
        "sample-pack/1.0.json",
        "sample-pack/notes.json",
        "Sample/1.0.0.json",
        "-x/1.0.0.json",
        "README.md",
    ] {
        put(&dir.join(name), "{}");
    }
    let listed = lite(&root).list().unwrap();
    let ids: Vec<_> = listed.flows.iter().map(|f| f.id.as_str()).collect();
    assert_eq!(ids, ["sample-pack"]);
    let versions: Vec<_> = listed.flows[0]
        .versions
        .iter()
        .map(|v| v.version.as_str())
        .collect();
    assert_eq!(versions, ["1.9.0", "1.10.0"]);
}

#[test]
fn desktop_has_its_local_and_the_shared_flows_each_once() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("shared/sample.greet/1.0.0.json"), "shared");
    put(&root.join("local/sample.note/1.0.0.json"), "local");
    put(&root.join("lite/sample-pack/1.0.0.json"), "lite");
    let p = place::of("desktop", Some(&root), None).unwrap();
    let listed = p.list().unwrap();
    let got: Vec<_> = listed
        .flows
        .iter()
        .map(|f| (f.id.as_str(), f.folder.as_deref().unwrap()))
        .collect();
    assert_eq!(got, [("sample.greet", "shared"), ("sample.note", "local")]);
    assert!(listed.problems.is_empty());
    assert_eq!(p.read("sample.greet", "1.0.0").unwrap(), "shared");

    // A new version goes next to the others of its flow; a new flow where the page says.
    p.write("sample.greet", "1.1.0", "{}", WriteMode::Create, None)
        .unwrap();
    assert!(root.join("shared/sample.greet/1.1.0.json").is_file());
    p.write("sample.new", "1.0.0", "{}", WriteMode::Create, None)
        .unwrap();
    assert!(root.join("local/sample.new/1.0.0.json").is_file());
    p.write(
        "sample.all",
        "1.0.0",
        "{}",
        WriteMode::Create,
        Some("shared"),
    )
    .unwrap();
    assert!(root.join("shared/sample.all/1.0.0.json").is_file());
    let e = p
        .write("sample.x", "1.0.0", "{}", WriteMode::Create, Some("lite"))
        .unwrap_err();
    assert_eq!(e.kind, ErrorKind::Invalid);
    let e = p
        .write(
            "sample.note",
            "1.1.0",
            "{}",
            WriteMode::Create,
            Some("shared"),
        )
        .unwrap_err();
    assert_eq!(e.kind, ErrorKind::Invalid, "{e}");
}

#[test]
fn a_shared_id_is_used_in_no_other_folder() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("shared/sample.greet/1.0.0.json"), "shared");
    put(&root.join("lite/sample-pack/1.0.0.json"), "lite");
    let p = lite(&root);
    let e = p
        .write("sample.greet", "1.0.0", "{}", WriteMode::Create, None)
        .unwrap_err();
    assert_eq!(e.kind, ErrorKind::Invalid);
    assert!(e.message.contains("shared"), "{e}");
    let desktop = place::of("desktop", Some(&root), None).unwrap();
    let e = desktop
        .write(
            "sample-pack",
            "1.0.0",
            "{}",
            WriteMode::Create,
            Some("shared"),
        )
        .unwrap_err();
    assert_eq!(e.kind, ErrorKind::Invalid);

    // One that is in both anyway is listed once, with the problem named.
    put(&root.join("local/sample.greet/2.0.0.json"), "local");
    let listed = desktop.list().unwrap();
    assert_eq!(listed.flows.len(), 1);
    assert_eq!(listed.flows[0].folder.as_deref(), Some("local"));
    assert_eq!(listed.problems.len(), 1);
    assert!(listed.problems[0].contains("sample.greet"));
}

#[test]
fn refuses_ids_no_file_system_or_layout_takes() {
    let t = TempDir::new();
    let p = lite(&flows_checkout(&t, &layout()));
    for (id, version) in [
        ("..", "1.0.0"),
        ("a/b", "1.0.0"),
        ("a\\b", "1.0.0"),
        ("C:x", "1.0.0"),
        ("-a", "1.0.0"),
        ("a-", "1.0.0"),
        ("a..b", "1.0.0"),
        ("a.", "1.0.0"),
        (".a", "1.0.0"),
        ("A", "1.0.0"),
        ("con", "1.0.0"),
        ("nul.x", "1.0.0"),
        ("com1", "1.0.0"),
        ("a", "1.0"),
        ("a", "01.0.0"),
        ("a", "+1.0.0"),
        ("a", "../1.0.0"),
        ("a", "1.0.0.json"),
    ] {
        let e = p
            .write(id, version, "{}", WriteMode::Create, None)
            .unwrap_err();
        assert_eq!(e.kind, ErrorKind::Invalid, "{id} {version}");
    }
    assert!(!p.root.join("lite").exists());
}

#[test]
fn refuses_files_over_the_limit() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    let big = " ".repeat(4 * 1024 * 1024 + 1);
    put(&root.join("lite/sample-pack/1.0.0.json"), &big);
    let p = lite(&root);
    let e = p.read("sample-pack", "1.0.0").unwrap_err();
    assert!(e.message.contains("4 MiB"), "{e}");
    let e = p
        .write("sample-pack", "1.1.0", &big, WriteMode::Create, None)
        .unwrap_err();
    assert!(e.message.contains("4 MiB"), "{e}");
}

#[test]
fn an_empty_or_missing_folder_is_no_error() {
    let t = TempDir::new();
    let mut l = layout();
    l["sources"].as_object_mut().unwrap().remove("brain");
    let root = flows_checkout(&t, &l);
    put(&root.join("shared").join("README.md"), "x");
    publish(&root);
    for source in ["desktop", "lite", "brain"] {
        let listed = place::of(source, Some(&root), None)
            .unwrap()
            .list()
            .unwrap();
        assert!(listed.flows.is_empty(), "{source}");
        assert!(listed.problems.is_empty(), "{source}");
        assert!(listed.published.known, "{source}");
    }
    let brain = place::of("brain", Some(&root), None).unwrap();
    let e = brain.write("a", "1.0.0", "{}", WriteMode::Create, None);
    assert_eq!(kind(e), ErrorKind::Missing);
}

// --- which folder a source uses --------------------------------------------------------------

#[test]
fn uses_the_old_folder_only_while_the_flows_checkout_has_none() {
    let t = TempDir::new();
    let flows = flows_checkout(&t, &layout());
    let product = desktop_checkout(&t);
    let of = |f: Option<&Path>, p: Option<&Path>| place::of("desktop", f, p);

    assert_eq!(kind(of(None, None)), ErrorKind::NotACheckout);
    // Neither has a flow: the flows checkout, once there is one.
    assert_eq!(of(None, Some(&product)).unwrap().kind, Kind::Old);
    assert_eq!(of(Some(&flows), None).unwrap().kind, Kind::Flows);
    assert_eq!(of(Some(&flows), Some(&product)).unwrap().kind, Kind::Flows);

    put(&old_flow(&product, "sample.note", "1.0.0"), "old");
    put(&flows.join("lite/sample-pack/1.0.0.json"), "{}");
    let p = of(Some(&flows), Some(&product)).unwrap();
    assert_eq!(p.kind, Kind::Old);
    assert_eq!(p.root, product);
    assert_eq!(p.read("sample.note", "1.0.0").unwrap(), "old");
    let listed = p.list().unwrap();
    assert_eq!(listed.place.kind, Kind::Old);
    assert_eq!(listed.place.checkout, product.to_string_lossy());
    assert_eq!(listed.place.folders, ["crates/tamma-workflows/flows"]);
    assert_eq!(listed.flows[0].folder, None);

    // One flow of either Desktop folder, and the old one is left alone.
    put(&flows.join("shared/sample.greet/1.0.0.json"), "{}");
    let p = of(Some(&flows), Some(&product)).unwrap();
    assert_eq!(p.kind, Kind::Flows);
    assert_eq!(p.list().unwrap().flows.len(), 1);
}

#[test]
fn a_flows_checkout_that_cannot_be_used_is_not_passed_over() {
    let t = TempDir::new();
    let mut l = layout();
    l["layout_version"] = json!(2);
    let flows = flows_checkout(&t, &l);
    let product = desktop_checkout(&t);
    put(&old_flow(&product, "sample.note", "1.0.0"), "old");
    let e = place::of("desktop", Some(&flows), Some(&product)).unwrap_err();
    assert!(e.message.contains("layout_version"), "{e}");
}

#[test]
fn keeps_lites_old_packs_working() {
    let t = TempDir::new();
    let product = t.0.join("tamma-brain");
    let packs = product
        .join("crates")
        .join("tamma-brain-core")
        .join("packs");
    put(
        &packs.join("sample-pack").join("pack.json"),
        "{\"version\": \"1.0.0\"}",
    );
    put(&packs.join("sample-pack").join("pack-1.1.0.json"), "{}");
    put(&packs.join("sample-pack").join("notes.json"), "{}");
    let p = place::of("lite", None, Some(&product)).unwrap();
    assert_eq!(p.kind, Kind::Old);
    let listed = p.list().unwrap();
    let files: Vec<_> = listed.flows[0]
        .versions
        .iter()
        .map(|v| (v.version.as_str(), v.file.rsplit('/').next().unwrap()))
        .collect();
    assert_eq!(
        files,
        [("1.0.0", "pack.json"), ("1.1.0", "pack-1.1.0.json")]
    );
    assert!(p.read("sample-pack", "1.0.0").unwrap().contains("1.0.0"));
    p.write("sample-pack", "1.2.0", "{}", WriteMode::Create, None)
        .unwrap();
    assert!(packs.join("sample-pack/pack-1.2.0.json").is_file());
    let e = p
        .write("sample-pack", "1.0.0", "{}", WriteMode::Create, None)
        .unwrap_err();
    assert_eq!(e.kind, ErrorKind::Exists);
}

// --- published ---------------------------------------------------------------------------------

#[test]
fn a_published_version_cannot_be_written() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("lite/sample-pack/1.0.0.json"), "old");
    publish(&root);
    put(&root.join("lite/sample-pack/1.1.0.json"), "new");
    let p = lite(&root);

    let listed = p.list().unwrap();
    assert_eq!(listed.published.why, None);
    let state: Vec<_> = listed.flows[0]
        .versions
        .iter()
        .map(|v| (v.version.as_str(), v.published))
        .collect();
    assert_eq!(state, [("1.0.0", Some(true)), ("1.1.0", Some(false))]);

    for mode in [
        WriteMode::Create,
        WriteMode::Replace,
        WriteMode::ReplaceUnchecked,
    ] {
        let e = p
            .write("sample-pack", "1.0.0", "x", mode, None)
            .unwrap_err();
        assert_eq!(e.kind, ErrorKind::Published, "{mode:?}: {e}");
    }
    assert_eq!(p.read("sample-pack", "1.0.0").unwrap(), "old");
    p.write("sample-pack", "1.1.0", "newer", WriteMode::Replace, None)
        .unwrap();

    // Still published when the working tree does not have it: the branch is behind.
    fs::remove_file(root.join("lite/sample-pack/1.0.0.json")).unwrap();
    let e = p
        .write("sample-pack", "1.0.0", "x", WriteMode::Create, None)
        .unwrap_err();
    assert_eq!(e.kind, ErrorKind::Published);
    assert_eq!(p.list().unwrap().flows[0].ahead, ["1.0.0"]);
}

#[test]
fn published_in_an_old_folder_is_read_the_same_way() {
    let t = TempDir::new();
    let product = desktop_checkout(&t);
    put(&old_flow(&product, "sample.note", "1.0.0"), "old");
    publish(&product);
    let p = place::of("desktop", None, Some(&product)).unwrap();
    assert_eq!(p.list().unwrap().flows[0].versions[0].published, Some(true));
    let e = p
        .write("sample.note", "1.0.0", "x", WriteMode::Replace, None)
        .unwrap_err();
    assert_eq!(e.kind, ErrorKind::Published);
}

/// What the page hears, and what a save does, when nobody can say what is published.
fn unknown(root: &Path, says: &str) {
    let p = lite(root);
    let listed = p.list().unwrap();
    let why = listed.published.why.expect("published state is unknown");
    assert!(why.contains(says), "{why}");
    assert_eq!(listed.flows[0].versions[0].published, None);
    let e = p
        .write("sample-pack", "1.0.0", "x", WriteMode::Replace, None)
        .unwrap_err();
    assert_eq!(e.kind, ErrorKind::PublishedUnknown);
    assert!(e.message.contains(says), "{e}");
    assert_eq!(p.read("sample-pack", "1.0.0").unwrap(), "old");
    // The owner was told, and says so.
    p.write(
        "sample-pack",
        "1.0.0",
        "x",
        WriteMode::ReplaceUnchecked,
        None,
    )
    .unwrap();
    // A new file replaces nothing here.
    p.write("sample-pack", "1.1.0", "x", WriteMode::Create, None)
        .unwrap();
}

#[test]
fn published_is_unknown_outside_git_and_without_origin_main() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("lite/sample-pack/1.0.0.json"), "old");
    unknown(&root, "git");

    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("lite/sample-pack/1.0.0.json"), "old");
    git(&root, &["init", "-q"]);
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-q", "-m", "x"]);
    unknown(&root, "origin/main");
}

/// The origin/main of some other repository around the folder says nothing about these flows.
#[test]
fn published_is_unknown_for_a_folder_inside_another_repository() {
    let t = TempDir::new();
    put(&t.0.join("README.md"), "x");
    publish(&t.0);
    let root = flows_checkout(&t, &layout());
    put(&root.join("lite/sample-pack/1.0.0.json"), "old");
    unknown(&root, "inside another repository");
}

// --- links ---------------------------------------------------------------------------------------

/// A link to a folder: a symlink, or on Windows a junction, which needs no privilege.
fn link_dir(to: &Path, link: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(to, link).unwrap();
    #[cfg(windows)]
    {
        let made = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .args([plain(link), plain(to)])
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&made.stderr);
        assert!(made.status.success(), "{said}");
    }
}

#[test]
fn refuses_links_out_of_the_flows_checkout() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    let outside = t.0.join("outside");
    put(&outside.join("sample-pack").join("1.0.0.json"), "secret");
    link_dir(&outside, &root.join("lite"));
    let e = place::of("lite", Some(&root), None).and_then(|p| p.list());
    assert_eq!(kind(e), ErrorKind::Outside);
    let p = place::of("desktop", Some(&root), None).unwrap();
    assert_eq!(p.kind, Kind::Flows);

    // A flow's own folder.
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    fs::create_dir_all(root.join("lite")).unwrap();
    let outside = t.0.join("outside");
    put(&outside.join("1.0.0.json"), "secret");
    link_dir(&outside, &root.join("lite").join("sample-pack"));
    let p = lite(&root);
    assert!(p.list().unwrap().flows.is_empty());
    assert_eq!(kind(p.read("sample-pack", "1.0.0")), ErrorKind::Outside);
    let e = p.write("sample-pack", "2.0.0", "x", WriteMode::Create, None);
    assert_eq!(kind(e), ErrorKind::Outside);
    assert!(!outside.join("2.0.0.json").exists());
}

/// git knows the file by its real path, so one reached through a link would look unpublished.
#[test]
fn refuses_links_to_another_place_in_the_checkout() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("shared/sample-pack/1.0.0.json"), "shared");
    publish(&root);
    fs::create_dir_all(root.join("lite")).unwrap();
    link_dir(
        &root.join("shared").join("sample-pack"),
        &root.join("lite").join("sample-pack"),
    );
    let e = lite(&root).write(
        "sample-pack",
        "1.0.0",
        "x",
        WriteMode::ReplaceUnchecked,
        None,
    );
    assert!(e.is_err());
    let shared = fs::read_to_string(root.join("shared/sample-pack/1.0.0.json")).unwrap();
    assert_eq!(shared, "shared");
}

#[cfg(unix)]
#[test]
fn refuses_a_flows_json_that_links_out() {
    let t = TempDir::new();
    let root = t.0.join("flows");
    fs::create_dir_all(&root).unwrap();
    put(&t.0.join("real.json"), &layout().to_string());
    std::os::unix::fs::symlink(t.0.join("real.json"), root.join("flows.json")).unwrap();
    assert!(Layout::open(&root).is_err());
}
