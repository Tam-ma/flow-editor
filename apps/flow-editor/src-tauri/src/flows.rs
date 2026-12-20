//! The file work behind the commands: where each source keeps its definitions, listing them,
//! and reading and writing files. Paths are built with `std::path`, never by joining strings, so
//! they are right on Windows too.

use serde::Serialize;
use std::cmp::Ordering;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// One version of a flow: `<flows>/<id>/<version>.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FlowVersionFile {
    pub version: String,
    pub path: String,
}

/// A flow with every version kept, oldest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FlowEntry {
    pub id: String,
    pub versions: Vec<FlowVersionFile>,
}

/// Where a source keeps its definitions inside its checkout. Only Desktop has one yet.
pub fn flows_dir(source: &str, checkout: &Path) -> Option<PathBuf> {
    match source {
        "desktop" => Some(checkout.join("crates").join("tamma-workflows").join("flows")),
        _ => None,
    }
}

/// Files in the flows folder that are not definitions.
fn skipped(name: &str) -> bool {
    name.ends_with(".schema.json") || name.starts_with("flow-catalog")
}

fn semver(v: &str) -> Option<(u64, u64, u64)> {
    let mut it = v.split('.');
    let a = it.next()?.parse().ok()?;
    let b = it.next()?.parse().ok()?;
    let c = it.next()?.parse().ok()?;
    if it.next().is_some() {
        return None;
    }
    Some((a, b, c))
}

/// Semver order; anything that is not semver sorts after, by text.
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    match (semver(a), semver(b)) {
        (Some(x), Some(y)) => x.cmp(&y),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => a.cmp(b),
    }
}

/// The flows of a source in a checkout: one folder per id, one file per version. A missing
/// folder lists nothing.
pub fn list_flows(source: &str, checkout: &Path) -> io::Result<Vec<FlowEntry>> {
    let Some(dir) = flows_dir(source, checkout) else {
        return Ok(vec![]);
    };
    if !dir.is_dir() {
        return Ok(vec![]);
    }
    let mut flows = vec![];
    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let Some(id) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        let mut versions = vec![];
        for file in fs::read_dir(entry.path())? {
            let file = file?;
            if !file.file_type()?.is_file() {
                continue;
            }
            let Some(name) = file.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let Some(version) = name.strip_suffix(".json") else {
                continue;
            };
            if skipped(&name) {
                continue;
            }
            versions.push(FlowVersionFile {
                version: version.to_owned(),
                path: file.path().to_string_lossy().into_owned(),
            });
        }
        if versions.is_empty() {
            continue;
        }
        versions.sort_by(|a, b| compare_versions(&a.version, &b.version));
        flows.push(FlowEntry { id, versions });
    }
    flows.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(flows)
}

/// A flow id or version may name one folder or file, nothing more.
fn plain_segment(s: &str) -> bool {
    !s.is_empty()
        && s != "."
        && s != ".."
        && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "._-".contains(c))
}

/// Where a flow version lives in a checkout (the file may not exist yet).
pub fn flow_path(source: &str, checkout: &Path, id: &str, version: &str) -> Result<PathBuf, String> {
    let dir = flows_dir(source, checkout)
        .ok_or_else(|| format!("the {source} source has no flows folder yet"))?;
    if !plain_segment(id) {
        return Err(format!("\"{id}\" is not a flow id"));
    }
    if semver(version).is_none() {
        return Err(format!("\"{version}\" is not a version (major.minor.patch)"));
    }
    Ok(dir.join(id).join(format!("{version}.json")))
}

/// LF text written in a file's existing line endings: a CRLF file stays CRLF.
pub fn keep_line_endings(existing: Option<&str>, text: &str) -> String {
    match existing {
        Some(old) if old.contains("\r\n") => text.replace("\r\n", "\n").replace('\n', "\r\n"),
        _ => text.to_owned(),
    }
}

fn require_json(path: &Path) -> io::Result<()> {
    if path.extension().and_then(|e| e.to_str()) == Some("json") {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{} is not a .json file", path.display()),
        ))
    }
}

pub fn read_text(path: &Path) -> io::Result<String> {
    require_json(path)?;
    fs::read_to_string(path)
}

/// Writes a definition, keeping an existing file's line endings, and creating its folder.
pub fn write_text(path: &Path, text: &str) -> io::Result<()> {
    require_json(path)?;
    let existing = fs::read_to_string(path).ok();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, keep_line_endings(existing.as_deref(), text))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};

    static NEXT: AtomicUsize = AtomicUsize::new(0);

    /// A fresh folder under the system temp folder, removed when dropped.
    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let n = NEXT.fetch_add(1, AtomicOrdering::SeqCst);
            let p = std::env::temp_dir()
                .join(format!("flow-editor-test-{}-{n}", std::process::id()));
            let _ = fs::remove_dir_all(&p);
            fs::create_dir_all(&p).unwrap();
            TempDir(p)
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

    #[test]
    fn lists_desktop_flows_by_id_with_versions_in_order() {
        let t = TempDir::new();
        let flows = flows_dir("desktop", &t.0).unwrap();
        put(&flows.join("project.a").join("1.10.0.json"), "{}");
        put(&flows.join("project.a").join("1.2.0.json"), "{}");
        put(&flows.join("project.a").join("1.0.0.json"), "{}");
        put(&flows.join("project.a").join("notes.txt"), "x");
        put(&flows.join("project.b").join("2.0.0.json"), "{}");
        put(&flows.join("project.b").join("flow.schema.json"), "{}");
        put(&flows.join("flow-catalog.v1.json"), "{}");
        put(&flows.join("shared.schema.json"), "{}");
        fs::create_dir_all(flows.join("project.empty")).unwrap();

        let list = list_flows("desktop", &t.0).unwrap();
        let ids: Vec<_> = list.iter().map(|f| f.id.as_str()).collect();
        assert_eq!(ids, ["project.a", "project.b"]);
        let versions: Vec<_> = list[0].versions.iter().map(|v| v.version.as_str()).collect();
        assert_eq!(versions, ["1.0.0", "1.2.0", "1.10.0"]);
        assert_eq!(
            PathBuf::from(&list[1].versions[0].path),
            flows.join("project.b").join("2.0.0.json")
        );
    }

    #[test]
    fn lists_nothing_without_a_flows_folder_or_for_other_sources() {
        let t = TempDir::new();
        assert!(list_flows("desktop", &t.0).unwrap().is_empty());
        assert!(list_flows("lite", &t.0).unwrap().is_empty());
    }

    #[test]
    fn names_a_flow_version_file_and_refuses_paths_in_ids() {
        let t = TempDir::new();
        let p = flow_path("desktop", &t.0, "project.x", "1.0.0").unwrap();
        assert_eq!(
            p,
            t.0.join("crates")
                .join("tamma-workflows")
                .join("flows")
                .join("project.x")
                .join("1.0.0.json")
        );
        assert!(flow_path("desktop", &t.0, "../etc", "1.0.0").is_err());
        assert!(flow_path("desktop", &t.0, "a/b", "1.0.0").is_err());
        assert!(flow_path("desktop", &t.0, "project.x", "1.0").is_err());
        assert!(flow_path("brain", &t.0, "project.x", "1.0.0").is_err());
    }

    /// A checkout: the folder with the Desktop workflows crate in it.
    fn checkout(t: &TempDir) -> PathBuf {
        let root = t.0.join("tamma-desktop");
        fs::create_dir_all(root.join("crates").join("tamma-workflows")).unwrap();
        root
    }

    fn flows_of(root: &Path) -> PathBuf {
        flows_dir("desktop", root).unwrap()
    }

    #[test]
    fn opens_a_checkout_only_where_the_workflows_crate_is() {
        let t = TempDir::new();
        let root = checkout(&t);
        let opened = open_checkout("desktop", &root).unwrap();
        assert_eq!(opened, fs::canonicalize(&root).unwrap());
        let e = open_checkout("desktop", &t.0).unwrap_err();
        assert_eq!(e.kind, ErrorKind::NotACheckout);
        let e = open_checkout("desktop", &t.0.join("nowhere")).unwrap_err();
        assert_eq!(e.kind, ErrorKind::NotACheckout);
        assert_eq!(open_checkout("lite", &root).unwrap_err().kind, ErrorKind::NotACheckout);
    }

    #[test]
    fn writes_exactly_the_text_given() {
        let t = TempDir::new();
        let root = open_checkout("desktop", &checkout(&t)).unwrap();
        let text = "\u{feff}{\r\n  \"a\": \"x\\r\\n\"\n}\r\n";
        write_flow("desktop", &root, "project.x", "1.0.0", text, WriteMode::Create).unwrap();
        let p = flows_of(&root).join("project.x").join("1.0.0.json");
        assert_eq!(fs::read_to_string(&p).unwrap(), text);
        write_flow("desktop", &root, "project.x", "1.0.0", "{}\n", WriteMode::Replace).unwrap();
        assert_eq!(fs::read_to_string(&p).unwrap(), "{}\n");
        // The replacement leaves no temporary file behind.
        let names: Vec<_> = fs::read_dir(p.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, ["1.0.0.json"]);
    }

    #[test]
    fn creates_missing_folders_inside_the_checkout() {
        let t = TempDir::new();
        let root = open_checkout("desktop", &checkout(&t)).unwrap();
        assert!(!flows_of(&root).exists());
        let p = write_flow("desktop", &root, "project.n", "1.0.0", "{}\n", WriteMode::Create)
            .unwrap();
        assert_eq!(p, flows_of(&root).join("project.n").join("1.0.0.json"));
        assert_eq!(read_flow("desktop", &root, "project.n", "1.0.0").unwrap(), "{}\n");
    }

    #[test]
    fn create_never_replaces_a_file() {
        let t = TempDir::new();
        let root = open_checkout("desktop", &checkout(&t)).unwrap();
        put(&flows_of(&root).join("project.x").join("1.0.0.json"), "old");
        let e = write_flow("desktop", &root, "project.x", "1.0.0", "new", WriteMode::Create)
            .unwrap_err();
        assert_eq!(e.kind, ErrorKind::Exists);
        assert_eq!(
            fs::read_to_string(flows_of(&root).join("project.x").join("1.0.0.json")).unwrap(),
            "old"
        );
    }

    #[test]
    fn refuses_ids_and_versions_that_leave_the_folder() {
        let t = TempDir::new();
        let root = open_checkout("desktop", &checkout(&t)).unwrap();
        for (id, version) in [
            ("..", "1.0.0"),
            ("../../outside", "1.0.0"),
            ("a/b", "1.0.0"),
            ("a\\b", "1.0.0"),
            ("project.x", "../1.0.0"),
            ("project.x", "1.0"),
        ] {
            let e = write_flow("desktop", &root, id, version, "{}", WriteMode::Create).unwrap_err();
            assert_eq!(e.kind, ErrorKind::Invalid, "{id} {version}");
            let e = read_flow("desktop", &root, id, version).unwrap_err();
            assert_eq!(e.kind, ErrorKind::Invalid, "{id} {version}");
        }
        assert!(!t.0.join("outside").exists());
    }

    #[test]
    fn tells_a_missing_flow_from_other_read_errors() {
        let t = TempDir::new();
        let root = open_checkout("desktop", &checkout(&t)).unwrap();
        let e = read_flow("desktop", &root, "project.x", "1.0.0").unwrap_err();
        assert_eq!(e.kind, ErrorKind::Missing);
        // A folder where the file should be is not "missing".
        fs::create_dir_all(flows_of(&root).join("project.x").join("2.0.0.json")).unwrap();
        let e = read_flow("desktop", &root, "project.x", "2.0.0").unwrap_err();
        assert_eq!(e.kind, ErrorKind::Io);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlinks_that_leave_the_checkout() {
        use std::os::unix::fs::symlink;
        let t = TempDir::new();
        let root = open_checkout("desktop", &checkout(&t)).unwrap();
        let outside = t.0.join("outside");
        fs::create_dir_all(&outside).unwrap();

        // The flows folder itself is a link out.
        symlink(&outside, flows_of(&root)).unwrap();
        let e = write_flow("desktop", &root, "project.x", "1.0.0", "{}", WriteMode::Create)
            .unwrap_err();
        assert_eq!(e.kind, ErrorKind::Outside);
        assert!(fs::read_dir(&outside).unwrap().next().is_none());
        fs::remove_file(flows_of(&root)).unwrap();

        // A flow's folder is a link out.
        fs::create_dir_all(flows_of(&root)).unwrap();
        symlink(&outside, flows_of(&root).join("project.x")).unwrap();
        let e = write_flow("desktop", &root, "project.x", "1.0.0", "{}", WriteMode::Create)
            .unwrap_err();
        assert_eq!(e.kind, ErrorKind::Outside);
        assert!(fs::read_dir(&outside).unwrap().next().is_none());

        // A definition file is a link to a file outside.
        let secret = outside.join("secret.json");
        fs::write(&secret, "keep").unwrap();
        fs::create_dir_all(flows_of(&root).join("project.y")).unwrap();
        symlink(&secret, flows_of(&root).join("project.y").join("1.0.0.json")).unwrap();
        let e = write_flow("desktop", &root, "project.y", "1.0.0", "{}", WriteMode::Replace)
            .unwrap_err();
        assert_eq!(e.kind, ErrorKind::Outside);
        assert_eq!(fs::read_to_string(&secret).unwrap(), "keep");
        let e = read_flow("desktop", &root, "project.y", "1.0.0").unwrap_err();
        assert_eq!(e.kind, ErrorKind::Outside);
    }

    #[cfg(windows)]
    #[test]
    fn refuses_junctions_that_leave_the_checkout() {
        let t = TempDir::new();
        let root = open_checkout("desktop", &checkout(&t)).unwrap();
        let outside = t.0.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::create_dir_all(flows_of(&root)).unwrap();
        let link = flows_of(&root).join("project.x");
        // A junction needs no privilege, unlike a symlink; only the test makes one.
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .output()
            .unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        let e = write_flow("desktop", &root, "project.x", "1.0.0", "{}", WriteMode::Create)
            .unwrap_err();
        assert_eq!(e.kind, ErrorKind::Outside);
        assert!(fs::read_dir(&outside).unwrap().next().is_none());
        let e = read_flow("desktop", &root, "project.x", "1.0.0").unwrap_err();
        assert_eq!(e.kind, ErrorKind::Outside);
    }

    #[test]
    fn imports_and_exports_json_files_only() {
        let t = TempDir::new();
        assert!(read_text(&t.0.join("x.sh")).is_err());
        assert!(write_export(&t.0.join("x.txt"), "x").is_err());
        write_export(&t.0.join("x.json"), "x").unwrap();
        assert_eq!(read_text(&t.0.join("x.json")).unwrap(), "x");
    }

    #[test]
    fn orders_versions_as_semver() {
        assert_eq!(compare_versions("1.2.0", "1.10.0"), Ordering::Less);
        assert_eq!(compare_versions("2.0.0", "1.99.99"), Ordering::Greater);
        assert_eq!(compare_versions("1.0.0", "draft"), Ordering::Less);
    }
}
