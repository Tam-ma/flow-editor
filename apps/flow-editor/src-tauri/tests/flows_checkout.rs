//! The flows checkout: its `flows.json`, which folder a source uses, and what is published.

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use tamma_flow_editor_lib::flows::{self, ErrorKind, HostError, WriteMode};
use tamma_flow_editor_lib::layout::Layout;
use tamma_flow_editor_lib::place::{self, Kind, Opened, Place};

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

/// The CLI has the same cases: a layout one of them takes, the other takes too.
#[test]
fn reads_a_layout_as_the_command_line_does() {
    let file = [
        "..",
        "..",
        "..",
        "packages",
        "core",
        "fixtures",
        "flows-layouts.json",
    ]
    .iter()
    .fold(PathBuf::from(env!("CARGO_MANIFEST_DIR")), |p, s| p.join(s));
    let shared: Value = serde_json::from_str(&fs::read_to_string(file).unwrap()).unwrap();
    for case in shared["cases"].as_array().unwrap() {
        let t = TempDir::new();
        let read = Layout::open(&flows_checkout(&t, &case["json"]));
        let Some(folders) = case["folders"].as_object() else {
            assert!(read.is_err(), "{}", case["name"]);
            continue;
        };
        let read = read.unwrap_or_else(|e| panic!("{}: {e}", case["name"]));
        let named: serde_json::Map<_, _> = read
            .folders()
            .map(|(name, path)| {
                let parts: Vec<_> = path.iter().map(|s| s.to_str().unwrap()).collect();
                (name.to_owned(), json!(parts.join("/")))
            })
            .collect();
        assert_eq!(&named, folders, "{}", case["name"]);
    }
    for path in shared["refused_paths"].as_array().unwrap() {
        let t = TempDir::new();
        let l = json!({ "layout_version": 1, "sources": { "lite": { "path": path } } });
        assert!(Layout::open(&flows_checkout(&t, &l)).is_err(), "{path}");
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
        "//server/share",
        "\\\\?\\UNC\\server\\share",
        "\\\\.\\C:\\lite",
        "/etc/../lite",
        "C:/",
        "lite/..",
        "~/lite",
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
    put(&root.join("shared/sample.common/1.0.0.json"), "shared");
    put(&root.join("local/sample.note/1.0.0.json"), "local");
    put(&root.join("lite/sample-pack/1.0.0.json"), "lite");
    let p = place::of("desktop", Some(&root), None).unwrap();
    let listed = p.list().unwrap();
    let got: Vec<_> = listed
        .flows
        .iter()
        .map(|f| (f.id.as_str(), f.folder.as_deref().unwrap()))
        .collect();
    assert_eq!(got, [("sample.common", "shared"), ("sample.note", "local")]);
    assert!(listed.problems.is_empty());
    assert_eq!(p.read("sample.common", "1.0.0").unwrap(), "shared");

    // A new version goes next to the others of its flow; a new flow where the page says.
    p.write("sample.common", "1.1.0", "{}", WriteMode::Create, None)
        .unwrap();
    assert!(root.join("shared/sample.common/1.1.0.json").is_file());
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

/// Desktop's schema takes `--` and a `-` at the end of a word; no other source does.
#[test]
fn desktop_ids_follow_its_own_pattern() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    let p = place::of("desktop", Some(&root), None).unwrap();
    for id in ["sample.foo--bar", "sample.foo-", "a-.b-"] {
        p.write(id, "1.0.0", "{}", WriteMode::Create, None).unwrap();
        assert_eq!(p.read(id, "1.0.0").unwrap(), "{}", "{id}");
        let e = lite(&root)
            .write(id, "1.0.0", "{}", WriteMode::Create, None)
            .unwrap_err();
        assert_eq!(e.kind, ErrorKind::Invalid, "{id}");
    }
    let listed = p.list().unwrap();
    let ids: Vec<_> = listed.flows.iter().map(|f| f.id.as_str()).collect();
    assert_eq!(ids, ["a-.b-", "sample.foo-", "sample.foo--bar"]);
    assert!(listed.problems.is_empty(), "{:?}", listed.problems);
    for id in [
        "sample..foo",
        "-a.b",
        "a.-b",
        "a.b.",
        "A.b",
        "con.x-",
        "a/b.c",
    ] {
        let e = p
            .write(id, "1.0.0", "{}", WriteMode::Create, None)
            .unwrap_err();
        assert_eq!(e.kind, ErrorKind::Invalid, "{id}");
    }
}

#[test]
fn desktop_names_what_is_out_of_place_in_its_folders() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("local/sample.note/1.0.0.json"), "local");
    put(&root.join("local/sample.note/1.0.json"), "local");
    put(&root.join("local/sample.note/notes.txt"), "local");
    // A folder by a version's way of naming: Desktop reads it as one, and cannot.
    fs::create_dir_all(root.join("local/sample.note/extra.json")).unwrap();
    put(&root.join("local/stray.json"), "local");
    put(&root.join("shared/Not An Id/1.0.0.json"), "shared");
    put(&root.join("shared/README.md"), "shared");
    put(&root.join("local/.hidden"), "local");
    put(&root.join("local/sample.note/.hidden"), "local");
    let listed = place::of("desktop", Some(&root), None)
        .unwrap()
        .list()
        .unwrap();
    assert_eq!(listed.flows.len(), 1);
    let passed = "isn't a flow: Desktop passes over it, but `tamma flow check` refuses it until \
                  it is removed or moved";
    assert_eq!(
        listed.problems,
        [
            "local/sample.note/1.0.json isn't a version of sample.note: Desktop turns the flow \
             sample.note off until it is removed or moved"
                .to_owned(),
            "local/sample.note/extra.json isn't a version of sample.note: Desktop turns the flow \
             sample.note off until it is removed or moved"
                .to_owned(),
            format!("local/sample.note/notes.txt {passed}"),
            format!("local/stray.json {passed}"),
            "shared/Not An Id isn't a flow id: Desktop loads nothing in it, and `tamma flow check` \
             refuses it until it is renamed or moved"
                .to_owned(),
            format!("shared/README.md {passed}"),
        ]
    );
}

#[test]
#[cfg(unix)]
fn desktop_reads_a_version_by_a_link_that_the_editor_does_not_follow() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("local/sample.note/1.0.0.json"), "local");
    std::os::unix::fs::symlink(
        root.join("local/sample.note/1.0.0.json"),
        root.join("local/sample.note/1.1.0.json"),
    )
    .unwrap();
    let listed = place::of("desktop", Some(&root), None)
        .unwrap()
        .list()
        .unwrap();
    assert_eq!(
        listed.problems,
        [
            "local/sample.note/1.1.0.json is a link: Desktop reads it as a version of sample.note, \
             but the editor follows no link, so it shows none until it is a file"
        ]
    );
}

#[test]
fn a_shared_id_is_used_in_no_other_folder() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("shared/sample.common/1.0.0.json"), "shared");
    put(&root.join("lite/sample-pack/1.0.0.json"), "lite");
    let p = lite(&root);
    let e = p
        .write("sample.common", "1.0.0", "{}", WriteMode::Create, None)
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
    put(&root.join("local/sample.common/2.0.0.json"), "local");
    let listed = desktop.list().unwrap();
    assert_eq!(listed.flows.len(), 1);
    assert_eq!(listed.flows[0].folder.as_deref(), Some("local"));
    assert_eq!(listed.problems.len(), 1);
    assert!(listed.problems[0].contains("sample.common"));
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
        // Desktop's `tamma flow check` refuses any file beside its flows, and says so.
        let named: Vec<_> = listed
            .problems
            .iter()
            .map(|p| p.split(' ').next())
            .collect();
        let expected: &[Option<&str>] = if source == "desktop" {
            &[Some("shared/README.md")]
        } else {
            &[]
        };
        assert_eq!(named, expected, "{source}");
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
    put(&flows.join("shared/sample.common/1.0.0.json"), "{}");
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

#[test]
fn a_tamma_brain_without_packs_is_normal() {
    let t = TempDir::new();
    let product = t.0.join("tamma-brain");
    let core = product.join("crates").join("tamma-brain-core");
    put(&core.join("Cargo.toml"), "[package]");
    flows::open_checkout("lite", &product).unwrap();
    let empty = flows_checkout(&t, &layout());
    for root in [None, Some(empty.as_path())] {
        let listed = place::of("lite", root, Some(&product))
            .and_then(|p| p.list())
            .unwrap();
        assert!(listed.flows.is_empty() && listed.problems.is_empty());
    }
    put(&empty.join("lite/sample-pack/1.0.0.json"), "{}");
    let p = place::of("lite", Some(&empty), Some(&product)).unwrap();
    assert_eq!(p.kind, Kind::Flows);
    assert_eq!(p.read("sample-pack", "1.0.0").unwrap(), "{}");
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
    // Replaced only with the text it has, as the page read it.
    let base = p.read("sample-pack", "1.1.0").unwrap();
    let replace = WriteMode::Replace;
    p.write_over(
        "sample-pack",
        "1.1.0",
        "newer",
        replace,
        None,
        None,
        Some(&base),
    )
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
    let base = p.read("sample-pack", "1.0.0").unwrap();
    let unchecked = WriteMode::ReplaceUnchecked;
    p.write_over(
        "sample-pack",
        "1.0.0",
        "x",
        unchecked,
        None,
        None,
        Some(&base),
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
    // In the editor's own words, whatever git says on this system.
    unknown(&root, "cannot be read with git");

    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("lite/sample-pack/1.0.0.json"), "old");
    git(&root, &["init", "-q"]);
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-q", "-m", "x"]);
    unknown(&root, "git cannot read what is published");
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

#[test]
fn writes_nothing_aside_through_a_link() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("lite/sample-pack/1.0.0.json"), "old");
    let outside = t.0.join("outside");
    fs::create_dir_all(&outside).unwrap();
    link_dir(&outside, &root.join(".flow-editor"));
    for (version, mode) in [
        ("1.0.0", WriteMode::ReplaceUnchecked),
        ("1.1.0", WriteMode::Create),
    ] {
        let e = lite(&root).write("sample-pack", version, "new", mode, None);
        assert_eq!(kind(e), ErrorKind::Outside);
    }
    assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
    let kept = fs::read_to_string(root.join("lite/sample-pack/1.0.0.json")).unwrap();
    assert_eq!(kept, "old");
}

/// tamma-brain's check of the folder stops at any of these.
#[test]
fn names_what_should_not_be_in_the_folder_of_lites_packs() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    for name in [
        "lite/sample-pack/1.0.0.json",
        "lite/sample-pack/.hidden",
        "lite/sample-pack/next.json",
        // Finder and Explorer make these, and nobody can keep them away.
        "lite/sample-pack/.DS_Store",
        "lite/sample-pack/._1.0.0.json",
        "lite/sample-pack/Thumbs.db",
        "lite/sample-pack/Desktop.ini",
        "lite/other-pack/thumbs.db/1.0.0.json",
        "lite/sample-pack/old/1.0.0.json",
        "lite/Other/1.0.0.json",
        "lite/loose.JSON",
        // These are nothing to it.
        "lite/README.md",
        "lite/.hidden/x.txt",
        // Nor is another source's folder held to this: Desktop's check passes over a hidden
        // file, which Lite's refuses.
        "local/sample.one/.notes",
        // What Desktop's own check refuses, it names in its own words.
        "local/sample.one/notes.txt",
    ] {
        put(&root.join(name), "{}");
    }
    fs::create_dir_all(t.0.join("outside")).unwrap();
    link_dir(&t.0.join("outside"), &root.join("lite").join("a-link"));
    link_dir(
        &t.0.join("outside"),
        &root.join("lite").join("sample-pack").join("inner"),
    );
    let listed = lite(&root).list().unwrap();
    assert_eq!(listed.flows.len(), 1);
    let problems = listed.problems;
    let named: Vec<&str> = problems
        .iter()
        .map(|p| p.split_once(' ').unwrap().0)
        .collect();
    assert_eq!(
        named,
        [
            "lite/Other",
            "lite/a-link",
            "lite/loose.JSON",
            "lite/other-pack/thumbs.db",
            "lite/sample-pack/.hidden",
            "lite/sample-pack/inner",
            "lite/sample-pack/next.json",
            "lite/sample-pack/old",
        ],
        "{problems:?}"
    );
    let p = place::of("desktop", Some(&root), None).unwrap();
    assert_eq!(
        p.list().unwrap().problems,
        ["local/sample.one/notes.txt isn't a flow: Desktop passes over it, but `tamma flow check` \
          refuses it until it is removed or moved"]
    );
}

/// A stray file is no pack: the old folder is still the one with the packs.
#[test]
fn a_stray_file_does_not_hide_the_old_packs() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("lite/sample-pack/.DS_Store"), "x");
    let brain = t.0.join("tamma-brain");
    put(
        &brain.join("crates/tamma-brain-core/packs/sample-pack/pack-1.0.0.json"),
        "{}",
    );
    let p = place::of("lite", Some(&root), Some(&brain)).unwrap();
    assert_eq!(p.kind, Kind::Old);
    assert!(p.list().unwrap().problems.is_empty());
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

/// A folder of `flows.json` that is reached through a link, at any depth.
#[test]
fn refuses_a_source_folder_below_a_link() {
    let t = TempDir::new();
    let mut l = layout();
    l["sources"]["lite"]["path"] = json!("tiers/lite");
    let root = flows_checkout(&t, &l);
    let outside = t.0.join("outside");
    put(&outside.join("lite/sample-pack/1.0.0.json"), "secret");
    link_dir(&outside, &root.join("tiers"));
    let e = place::of("lite", Some(&root), None).and_then(|p| p.list());
    assert_eq!(kind(e), ErrorKind::Outside);
    // Nor when the folder it leads to has no flows yet, so there is something to write.
    fs::remove_dir_all(outside.join("lite")).unwrap();
    let written = place::of("lite", Some(&root), None)
        .and_then(|p| p.write("sample-new", "1.0.0", "x", WriteMode::Create, None));
    assert_eq!(kind(written), ErrorKind::Outside);
    assert!(fs::read_dir(&outside).unwrap().next().is_none());
}

// --- the file a flow was opened from ------------------------------------------------------------

#[test]
fn knows_when_a_flow_is_not_in_the_file_it_was_opened_from() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("lite/sample-pack/1.0.0.json"), "mine");
    let p = lite(&root);
    let file = p.list().unwrap().flows[0].versions[0].file.clone();
    let opened = Opened {
        checkout: root.to_string_lossy().into_owned(),
        id: "sample-pack".into(),
        version: "1.0.0".into(),
        file,
    };
    p.still_has(&opened, None).unwrap();

    // Another folder of the same checkout, with a file of the same id and version.
    let mut l = layout();
    l["sources"]["lite"]["path"] = json!("next");
    put(&root.join("flows.json"), &l.to_string());
    put(&root.join("next/sample-pack/1.0.0.json"), "theirs");
    let e = lite(&root).still_has(&opened, None).unwrap_err();
    assert_eq!(e.kind, ErrorKind::CheckoutChanged);
    assert!(e.message.contains("next/sample-pack"), "{e}");
    assert!(e.message.contains("lite/sample-pack"), "{e}");

    let other = Opened {
        checkout: "/elsewhere".into(),
        ..opened
    };
    let e = p.still_has(&other, None).unwrap_err();
    assert_eq!(e.kind, ErrorKind::CheckoutChanged);
    assert!(e.message.contains("/elsewhere"), "{e}");
}

// --- the published text -------------------------------------------------------------------------

/// A checkout with two published versions: one changed since, one no longer there.
fn published_twice(t: &TempDir) -> PathBuf {
    let root = flows_checkout(t, &layout());
    let dir = root.join("lite/sample-pack");
    put(&dir.join("1.0.0.json"), "first\r\n");
    put(&dir.join("1.1.0.json"), "second\n");
    put(&root.join("lite/sample-gone/1.0.0.json"), "gone\n");
    publish(&root);
    put(&dir.join("1.0.0.json"), "changed here\n");
    fs::remove_file(dir.join("1.1.0.json")).unwrap();
    fs::remove_dir_all(root.join("lite/sample-gone")).unwrap();
    root
}

#[test]
fn reads_the_published_text_and_not_the_file() {
    let t = TempDir::new();
    let root = published_twice(&t);
    let p = lite(&root);
    let listed = p.list().unwrap();
    let at = listed.published.revision.expect("the revision listed");
    let read = |id: &str, v: &str| p.read_published(id, v, &at);
    assert_eq!(read("sample-pack", "1.0.0").unwrap(), "first\r\n");
    assert_eq!(read("sample-pack", "1.1.0").unwrap(), "second\n");
    assert_eq!(kind(read("sample-pack", "2.0.0")), ErrorKind::Missing);
    assert_eq!(kind(read("../sample-pack", "1.0.0")), ErrorKind::Invalid);

    // A flow that is only on origin/main is known, with no version here.
    let gone = listed.flows.iter().find(|f| f.id == "sample-gone").unwrap();
    assert!(gone.versions.is_empty());
    assert_eq!(gone.ahead, ["1.0.0"]);
    assert_eq!(gone.folder.as_deref(), Some("lite"));
    assert_eq!(read("sample-gone", "1.0.0").unwrap(), "gone\n");

    // The revision that was listed is the one read, also after a fetch.
    put(&root.join("lite/sample-pack/1.0.0.json"), "rewritten\n");
    publish(&root);
    assert_eq!(read("sample-pack", "1.0.0").unwrap(), "first\r\n");
    for bad in ["HEAD", "", "--help", "refs/remotes/origin/main", "00"] {
        let e = p.read_published("sample-pack", "1.0.0", bad);
        assert_eq!(kind(e), ErrorKind::Invalid, "{bad}");
    }
}

#[test]
fn refuses_published_text_over_the_limit() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    let big = " ".repeat(4 * 1024 * 1024 + 1);
    put(&root.join("lite/sample-pack/1.0.0.json"), &big);
    publish(&root);
    let p = lite(&root);
    let at = p.list().unwrap().published.revision.unwrap();
    let e = p.read_published("sample-pack", "1.0.0", &at).unwrap_err();
    assert!(e.message.contains("4 MiB"), "{e}");
}

// --- Lite's old folder --------------------------------------------------------------------------

#[test]
fn opens_the_pre_releases_of_lites_old_packs() {
    let t = TempDir::new();
    let product = t.0.join("tamma-brain");
    let core = product.join("crates").join("tamma-brain-core");
    let pack = core.join("packs").join("sample-pack");
    put(&pack.join("pack.json"), "{\"version\": \"1.0.0-rc.1\"}");
    for v in ["2.0.0", "2.0.0-rc.10", "2.0.0-rc.9", "2.0.0-beta"] {
        put(&pack.join(format!("pack-{v}.json")), v);
    }
    // No version of Lite's: told, and not listed as one that cannot be opened.
    put(&pack.join("pack-2.0.0-rc.01.json"), "{}");
    put(&pack.join("pack-next.json"), "{}");
    let p = place::of("lite", None, Some(&product)).unwrap();
    let listed = p.list().unwrap();
    let versions: Vec<_> = listed.flows[0]
        .versions
        .iter()
        .map(|v| v.version.as_str())
        .collect();
    let want = [
        "1.0.0-rc.1",
        "2.0.0-beta",
        "2.0.0-rc.9",
        "2.0.0-rc.10",
        "2.0.0",
    ];
    assert_eq!(versions, want);
    for v in versions {
        p.read("sample-pack", v).unwrap();
        p.path("sample-pack", v, None).unwrap();
    }
    assert_eq!(listed.problems.len(), 2, "{:?}", listed.problems);
    assert!(listed.problems.iter().any(|p| p.contains("pack-next.json")));
    p.write("sample-pack", "2.1.0-rc.1", "x", WriteMode::Create, None)
        .unwrap();
    assert!(pack.join("pack-2.1.0-rc.1.json").is_file());
    for bad in [
        "2.0.0-",
        "2.0.0-rc..1",
        "2.0.0-rc/1",
        "2.0.0+1",
        "2.0.0-rc.01",
    ] {
        let e = p.write("sample-pack", bad, "x", WriteMode::Create, None);
        assert_eq!(kind(e), ErrorKind::Invalid, "{bad}");
    }

    // The flows checkout takes releases only.
    let root = flows_checkout(&t, &layout());
    let e = lite(&root).write("sample-pack", "2.0.0-rc.1", "x", WriteMode::Create, None);
    assert_eq!(kind(e), ErrorKind::Invalid);
}

/// The first packs say their version only inside, also when the checkout no longer has them.
#[test]
fn knows_the_published_version_of_lites_first_pack() {
    let t = TempDir::new();
    let product = t.0.join("tamma-brain");
    let pack = product.join("crates/tamma-brain-core/packs/sample-pack");
    put(&pack.join("pack.json"), "{\"version\": \"1.0.0\"}");
    put(&pack.join("pack-1.1.0.json"), "{}");
    publish(&product);
    fs::remove_file(pack.join("pack.json")).unwrap();
    let p = place::of("lite", None, Some(&product)).unwrap();
    let listed = p.list().unwrap();
    assert_eq!(listed.flows[0].ahead, ["1.0.0"]);
    let at = listed.published.revision.unwrap();
    let text = p.read_published("sample-pack", "1.0.0", &at).unwrap();
    assert!(text.contains("1.0.0"));
    let e = p.write("sample-pack", "1.0.0", "x", WriteMode::Create, None);
    assert_eq!(kind(e), ErrorKind::Published);
}

// --- git ----------------------------------------------------------------------------------------

/// The checkout's own git config is whatever its author wrote: nothing it names is run.
#[test]
fn runs_no_program_the_checkout_names() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("lite/sample-pack/1.0.0.json"), "old\n");
    put(&root.join(".gitattributes"), "*.json diff=x filter=x\n");
    publish(&root);
    put(&root.join("lite/sample-pack/1.1.0.json"), "new\n");
    let marker = t.0.join("ran");
    let run = format!("echo ran >> '{}'", plain(&marker).replace('\\', "/"));
    let hooks = t.0.join("hooks");
    for hook in ["post-index-change", "reference-transaction", "pre-auto-gc"] {
        let path = hooks.join(hook);
        put(&path, &format!("#!/bin/sh\n{run}\n"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
    let shell = format!("sh -c \"{run}\"");
    let alias = format!("!{run}");
    let hooks = plain(&hooks).replace('\\', "/");
    for (key, value) in [
        ("core.fsmonitor", shell.as_str()),
        ("core.hooksPath", &hooks),
        ("core.pager", &shell),
        ("pager.ls-tree", &shell),
        ("pager.cat-file", &shell),
        ("pager.rev-parse", &shell),
        ("core.sshCommand", &shell),
        ("core.askPass", &shell),
        ("credential.helper", &alias),
        ("diff.x.textconv", &shell),
        ("diff.x.command", &shell),
        ("diff.external", &shell),
        ("filter.x.smudge", &shell),
        ("filter.x.clean", &shell),
        ("filter.x.required", "true"),
        ("alias.ls-tree", &alias),
        ("alias.cat-file", &alias),
        ("alias.rev-parse", &alias),
    ] {
        git(&root, &["config", key, value]);
    }
    // They do run when git is left to it.
    let _ = Command::new("git")
        .args(["status"])
        .current_dir(plain(&root))
        .output();
    assert!(marker.exists(), "the config names programs git runs");
    fs::remove_file(&marker).unwrap();

    let p = lite(&root);
    let listed = p.list().unwrap();
    assert_eq!(listed.published.why, None);
    let at = listed.published.revision.unwrap();
    assert_eq!(
        p.read_published("sample-pack", "1.0.0", &at).unwrap(),
        "old\n"
    );
    // Replaced only with the text it has, as the page read it.
    let base = p.read("sample-pack", "1.1.0").unwrap();
    let replace = WriteMode::Replace;
    p.write_over(
        "sample-pack",
        "1.1.0",
        "newer",
        replace,
        None,
        None,
        Some(&base),
    )
    .unwrap();
    assert!(!marker.exists(), "a program of the checkout ran");
}

/// A partial clone lacks files, and git would fetch them, with what the checkout's config says.
#[test]
fn fetches_nothing_a_partial_clone_lacks() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("lite/sample-pack/1.0.0.json"), "not here\n");
    publish(&root);
    let marker = t.0.join("ran");
    let sh = t.0.join("remote.sh");
    let to = plain(&marker).replace('\\', "/");
    put(&sh, &format!("echo ran >> '{to}'\n"));
    let url = format!("ext::sh {}", plain(&sh).replace('\\', "/"));
    for (key, value) in [
        ("core.repositoryFormatVersion", "1"),
        ("extensions.partialClone", "origin"),
        ("remote.origin.promisor", "true"),
        ("remote.origin.url", &url),
        ("protocol.ext.allow", "always"),
        ("protocol.allow", "always"),
    ] {
        git(&root, &["config", key, value]);
    }
    let out = Command::new("git")
        .args(["rev-parse", "HEAD:lite/sample-pack/1.0.0.json"])
        .current_dir(plain(&root))
        .output()
        .unwrap();
    let blob = String::from_utf8(out.stdout).unwrap();
    let (dir, rest) = blob.trim().split_at(2);
    let object = root.join(".git/objects").join(dir).join(rest);
    let mut perms = fs::metadata(&object).unwrap().permissions();
    #[allow(clippy::permissions_set_readonly_false)]
    perms.set_readonly(false);
    fs::set_permissions(&object, perms).unwrap();
    fs::remove_file(&object).unwrap();
    let show = ["cat-file", "blob", "HEAD:lite/sample-pack/1.0.0.json"];
    let _ = Command::new("git")
        .args(show)
        .current_dir(plain(&root))
        .output();
    assert!(marker.exists(), "git fetches what is missing");
    fs::remove_file(&marker).unwrap();

    let p = lite(&root);
    let at = p.list().unwrap().published.revision.unwrap();
    assert!(p.read_published("sample-pack", "1.0.0", &at).is_err());
    assert!(!marker.exists(), "something was fetched");
}

/// Run again by the test below, with no git to be found.
#[test]
fn without_git_child() {
    let Some(root) = std::env::var_os("FLOW_EDITOR_TEST_NO_GIT") else {
        return;
    };
    unknown(Path::new(&root), "git is not installed");
}

#[test]
fn published_is_unknown_without_git() {
    let t = TempDir::new();
    let root = flows_checkout(&t, &layout());
    put(&root.join("lite/sample-pack/1.0.0.json"), "old");
    publish(&root);
    let empty = t.0.join("empty");
    fs::create_dir_all(&empty).unwrap();
    let out = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "without_git_child", "--nocapture"])
        .env("FLOW_EDITOR_TEST_NO_GIT", &root)
        .env("PATH", plain(&empty))
        .output()
        .unwrap();
    let said = String::from_utf8_lossy(&out.stdout);
    assert!(out.status.success(), "{said}");
    assert!(said.contains("1 passed"), "{said}");
}
