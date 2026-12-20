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
        "desktop" => Some(
            checkout
                .join("crates")
                .join("tamma-workflows")
                .join("flows"),
        ),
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
    // A flows folder that links outside the checkout lists nothing.
    if let (Ok(root), Ok(real)) = (fs::canonicalize(checkout), fs::canonicalize(&dir)) {
        if !real.starts_with(&root) {
            return Ok(vec![]);
        }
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
        && s.chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "._-".contains(c))
}

/// Why a host call failed, for the page to tell apart.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ErrorKind {
    /// The folder is not a checkout of the source's repository.
    NotACheckout,
    /// An id or version that is not one, or a file that is not `.json`.
    Invalid,
    /// The file (or its folder) does not exist.
    Missing,
    /// Creating a file that already exists.
    Exists,
    /// The source's checkout is no longer the one the page means.
    CheckoutChanged,
    /// The path leads outside the checkout (a symlink or junction).
    Outside,
    /// A run is still going.
    Busy,
    /// The source has no runner here.
    NoRunner,
    /// Any other file error.
    Io,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HostError {
    pub kind: ErrorKind,
    pub message: String,
}

impl HostError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        HostError {
            kind,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for HostError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

fn io_error(e: io::Error, path: &Path) -> HostError {
    let kind = if e.kind() == io::ErrorKind::NotFound {
        ErrorKind::Missing
    } else {
        ErrorKind::Io
    };
    HostError::new(kind, format!("{}: {e}", path.display()))
}

/// The folders under the checkout that make it one, per source.
fn marker(source: &str) -> Option<[&'static str; 2]> {
    match source {
        "desktop" => Some(["crates", "tamma-workflows"]),
        _ => None,
    }
}

/// The checkout's root, canonical, when `folder` is a checkout of the source's repository: the
/// root every read and write of the source's definitions stays inside.
pub fn open_checkout(source: &str, folder: &Path) -> Result<PathBuf, HostError> {
    let Some(marker) = marker(source) else {
        return Err(HostError::new(
            ErrorKind::NotACheckout,
            format!("the {source} source cannot be opened yet"),
        ));
    };
    let root = fs::canonicalize(folder).map_err(|_| {
        HostError::new(
            ErrorKind::NotACheckout,
            format!("{} is not a folder", folder.display()),
        )
    })?;
    if !marker.iter().fold(root.clone(), |p, s| p.join(s)).is_dir() {
        return Err(HostError::new(
            ErrorKind::NotACheckout,
            format!(
                "{} is not a checkout: it has no {} folder",
                root.display(),
                marker.join("/")
            ),
        ));
    }
    Ok(root)
}

/// Checks the id and version name one folder and one file.
fn check_names(id: &str, version: &str) -> Result<(), HostError> {
    if !plain_segment(id) {
        return Err(HostError::new(
            ErrorKind::Invalid,
            format!("\"{id}\" is not a flow id"),
        ));
    }
    if semver(version).is_none() {
        return Err(HostError::new(
            ErrorKind::Invalid,
            format!("\"{version}\" is not a version (major.minor.patch)"),
        ));
    }
    Ok(())
}

/// Where a flow version lives in a checkout (the file may not exist yet). Touches nothing.
pub fn flow_path(source: &str, root: &Path, id: &str, version: &str) -> Result<PathBuf, HostError> {
    let dir = flows_dir(source, root).ok_or_else(|| {
        HostError::new(
            ErrorKind::NotACheckout,
            format!("the {source} source has no flows folder yet"),
        )
    })?;
    check_names(id, version)?;
    Ok(dir.join(id).join(format!("{version}.json")))
}

/// `path`, which exists, resolved through every symlink and junction; refused unless it is
/// inside `root` (canonical).
fn inside(root: &Path, path: &Path) -> Result<PathBuf, HostError> {
    let real = fs::canonicalize(path).map_err(|e| io_error(e, path))?;
    if real.starts_with(root) {
        Ok(real)
    } else {
        Err(HostError::new(
            ErrorKind::Outside,
            format!("{} leads outside the checkout", path.display()),
        ))
    }
}

/// The folder of a flow's versions ([`folder_inside`]).
fn flow_folder(source: &str, root: &Path, id: &str, create: bool) -> Result<PathBuf, HostError> {
    let flows = flows_dir(source, Path::new("")).ok_or_else(|| {
        HostError::new(
            ErrorKind::NotACheckout,
            format!("the {source} source has no flows folder yet"),
        )
    })?;
    folder_inside(root, &flows.join(id), create)
}

/// A folder under the root, walked down one folder at a time: each one must resolve inside the
/// root, and a missing one is created (inside it) when `create`.
fn folder_inside(root: &Path, folder: &Path, create: bool) -> Result<PathBuf, HostError> {
    let mut dir = root.to_path_buf();
    for seg in folder {
        let next = dir.join(seg);
        match fs::symlink_metadata(&next) {
            Ok(_) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound && create => {
                fs::create_dir(&next).map_err(|e| io_error(e, &next))?;
            }
            Err(e) => return Err(io_error(e, &next)),
        }
        dir = inside(root, &next)?;
        if !dir.is_dir() {
            return Err(HostError::new(
                ErrorKind::Io,
                format!("{} is not a folder", next.display()),
            ));
        }
    }
    Ok(dir)
}

/// A flow version's text, exactly as stored.
pub fn read_flow(source: &str, root: &Path, id: &str, version: &str) -> Result<String, HostError> {
    check_names(id, version)?;
    let root = fs::canonicalize(root).map_err(|e| io_error(e, root))?;
    let file = flow_folder(source, &root, id, false)?.join(format!("{version}.json"));
    fs::symlink_metadata(&file).map_err(|e| io_error(e, &file))?;
    let real = inside(&root, &file)?;
    fs::read_to_string(&real).map_err(|e| io_error(e, &file))
}

/// The contract files a source publishes in its flows folder: its definition schemas and its
/// action catalog. The page cannot ask for any other name.
fn contract_files(source: &str) -> &'static [&'static str] {
    match source {
        "desktop" => &[
            "shared-flow.schema.json",
            "flow-definition.v2.schema.json",
            "flow-catalog.v1.json",
        ],
        _ => &[],
    }
}

/// A contract file as found in the checkout. One that is there but cannot be read is never
/// reported as missing: the page would then quietly use its own copy.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum ContractFile {
    Present { name: String, text: String },
    Missing { name: String },
    Unreadable { name: String, message: String },
}

/// The source's contract files, read-only, confined to the checkout as [`read_flow`] is.
pub fn read_contract(source: &str, root: &Path) -> Result<Vec<ContractFile>, HostError> {
    let flows = flows_dir(source, Path::new("")).ok_or_else(|| {
        HostError::new(
            ErrorKind::NotACheckout,
            format!("the {source} source has no flows folder yet"),
        )
    })?;
    let root = fs::canonicalize(root).map_err(|e| io_error(e, root))?;
    Ok(contract_files(source)
        .iter()
        .map(|&name| {
            let name = name.to_owned();
            match read_if_there(&root, &flows.join(&name)) {
                Ok(Some(text)) => ContractFile::Present { name, text },
                Ok(None) => ContractFile::Missing { name },
                Err(e) => ContractFile::Unreadable {
                    name,
                    message: e.message,
                },
            }
        })
        .collect())
}

/// A file under the root (`path` is relative to it), or `None` when it, or a folder on the way
/// to it, does not exist. A link that leads nowhere does exist, and is an error.
fn read_if_there(root: &Path, path: &Path) -> Result<Option<String>, HostError> {
    let mut at = root.to_path_buf();
    for seg in path {
        let next = at.join(seg);
        match fs::symlink_metadata(&next) {
            Ok(_) => at = inside(root, &next)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(io_error(e, &next)),
        }
    }
    read_small(&at, path).map(Some)
}

/// The most a contract file may hold. Desktop's are a few kilobytes.
const CONTRACT_LIMIT: u64 = 4 * 1024 * 1024;

/// The text of a regular file of at most [`CONTRACT_LIMIT`]. Anything else (a folder, a pipe, a
/// device) is refused before it is opened: opening or reading one may never end.
fn read_small(file: &Path, name: &Path) -> Result<String, HostError> {
    use std::io::Read;
    let refuse = |why: &str| HostError::new(ErrorKind::Io, format!("{} {why}", name.display()));
    if !fs::metadata(file).map_err(|e| io_error(e, file))?.is_file() {
        return Err(refuse("is not a file"));
    }
    let mut bytes = vec![];
    fs::File::open(file)
        .and_then(|f| f.take(CONTRACT_LIMIT + 1).read_to_end(&mut bytes))
        .map_err(|e| io_error(e, file))?;
    if bytes.len() as u64 > CONTRACT_LIMIT {
        return Err(refuse("is larger than 4 MiB"));
    }
    String::from_utf8(bytes).map_err(|_| refuse("is not UTF-8 text"))
}

/// How a write treats a file that is already there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WriteMode {
    /// A new file: refused when one exists.
    Create,
    /// The file, replaced whole (written aside, then renamed over it), or created.
    Replace,
}

/// Writes a flow version's text, byte for byte, inside the checkout. Returns its path.
pub fn write_flow(
    source: &str,
    root: &Path,
    id: &str,
    version: &str,
    text: &str,
    mode: WriteMode,
) -> Result<PathBuf, HostError> {
    check_names(id, version)?;
    let root = fs::canonicalize(root).map_err(|e| io_error(e, root))?;
    let dir = flow_folder(source, &root, id, true)?;
    let file = dir.join(format!("{version}.json"));
    match fs::symlink_metadata(&file) {
        Ok(_) if mode == WriteMode::Create => {
            return Err(HostError::new(
                ErrorKind::Exists,
                format!("{} already exists", file.display()),
            ));
        }
        Ok(meta) => {
            inside(&root, &file)?;
            if !meta.is_file() && !meta.file_type().is_symlink() {
                return Err(HostError::new(
                    ErrorKind::Io,
                    format!("{} is not a file", file.display()),
                ));
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(io_error(e, &file)),
    }
    match mode {
        WriteMode::Create => write_new(&file, text).map_err(|e| {
            if e.kind() == io::ErrorKind::AlreadyExists {
                HostError::new(
                    ErrorKind::Exists,
                    format!("{} already exists", file.display()),
                )
            } else {
                io_error(e, &file)
            }
        })?,
        WriteMode::Replace => {
            let temp = dir.join(format!(".{version}.json.{}.tmp", std::process::id()));
            let _ = fs::remove_file(&temp);
            write_new(&temp, text)
                .and_then(|()| fs::rename(&temp, &file))
                .map_err(|e| {
                    let _ = fs::remove_file(&temp);
                    io_error(e, &file)
                })?;
        }
    }
    Ok(file)
}

/// Creates `path` (never replacing a file) with `text`, flushed to disk; removed again if the
/// write fails.
fn write_new(path: &Path, text: &str) -> io::Result<()> {
    use std::io::Write;
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    let written = f.write_all(text.as_bytes()).and_then(|()| f.sync_all());
    if written.is_err() {
        drop(f);
        let _ = fs::remove_file(path);
    }
    written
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

/// A definition the owner picked to import.
pub fn read_text(path: &Path) -> io::Result<String> {
    require_json(path)?;
    fs::read_to_string(path)
}

/// A definition exported where the owner chose, byte for byte.
pub fn write_export(path: &Path, text: &str) -> io::Result<()> {
    require_json(path)?;
    fs::write(path, text)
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
            let p =
                std::env::temp_dir().join(format!("flow-editor-test-{}-{n}", std::process::id()));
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
        let versions: Vec<_> = list[0]
            .versions
            .iter()
            .map(|v| v.version.as_str())
            .collect();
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
        assert_eq!(
            open_checkout("lite", &root).unwrap_err().kind,
            ErrorKind::NotACheckout
        );
    }

    #[test]
    fn writes_exactly_the_text_given() {
        let t = TempDir::new();
        let root = open_checkout("desktop", &checkout(&t)).unwrap();
        let text = "\u{feff}{\r\n  \"a\": \"x\\r\\n\"\n}\r\n";
        write_flow(
            "desktop",
            &root,
            "project.x",
            "1.0.0",
            text,
            WriteMode::Create,
        )
        .unwrap();
        let p = flows_of(&root).join("project.x").join("1.0.0.json");
        assert_eq!(fs::read_to_string(&p).unwrap(), text);
        write_flow(
            "desktop",
            &root,
            "project.x",
            "1.0.0",
            "{}\n",
            WriteMode::Replace,
        )
        .unwrap();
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
        let p = write_flow(
            "desktop",
            &root,
            "project.n",
            "1.0.0",
            "{}\n",
            WriteMode::Create,
        )
        .unwrap();
        assert_eq!(p, flows_of(&root).join("project.n").join("1.0.0.json"));
        assert_eq!(
            read_flow("desktop", &root, "project.n", "1.0.0").unwrap(),
            "{}\n"
        );
    }

    #[test]
    fn create_never_replaces_a_file() {
        let t = TempDir::new();
        let root = open_checkout("desktop", &checkout(&t)).unwrap();
        put(&flows_of(&root).join("project.x").join("1.0.0.json"), "old");
        let e = write_flow(
            "desktop",
            &root,
            "project.x",
            "1.0.0",
            "new",
            WriteMode::Create,
        )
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

    fn contract(root: &Path) -> Vec<ContractFile> {
        read_contract("desktop", root).unwrap()
    }

    fn missing(name: &str) -> ContractFile {
        ContractFile::Missing { name: name.into() }
    }

    #[test]
    fn reads_the_contract_files_by_their_fixed_names() {
        let t = TempDir::new();
        let root = open_checkout("desktop", &checkout(&t)).unwrap();
        let none = [
            missing("shared-flow.schema.json"),
            missing("flow-definition.v2.schema.json"),
            missing("flow-catalog.v1.json"),
        ];
        // No flows folder at all, then one with other files in it.
        assert_eq!(contract(&root), none);
        put(&flows_of(&root).join("notes.json"), "{}");
        assert_eq!(contract(&root), none);

        let text = "\u{feff}{\r\n}\r\n";
        put(&flows_of(&root).join("flow-catalog.v1.json"), text);
        let files = contract(&root);
        assert_eq!(files[..2], none[..2]);
        assert_eq!(
            files[2],
            ContractFile::Present {
                name: "flow-catalog.v1.json".into(),
                text: text.into()
            }
        );
        assert_eq!(
            read_contract("lite", &root).unwrap_err().kind,
            ErrorKind::NotACheckout
        );
    }

    #[test]
    fn tells_an_unreadable_contract_file_from_a_missing_one() {
        let t = TempDir::new();
        let root = open_checkout("desktop", &checkout(&t)).unwrap();
        // A folder where a file should be, and a file that is not UTF-8.
        fs::create_dir_all(flows_of(&root).join("shared-flow.schema.json")).unwrap();
        fs::write(flows_of(&root).join("flow-catalog.v1.json"), [0xff, 0xfe]).unwrap();
        let files = contract(&root);
        assert!(matches!(&files[0], ContractFile::Unreadable { .. }));
        assert_eq!(files[1], missing("flow-definition.v2.schema.json"));
        assert!(matches!(&files[2], ContractFile::Unreadable { .. }));
        let json = serde_json::to_value(&files).unwrap();
        assert_eq!(json[0]["state"], "unreadable");
        assert_eq!(
            json[1],
            serde_json::json!({ "state": "missing", "name": "flow-definition.v2.schema.json" })
        );
        assert_eq!(json[2]["name"], "flow-catalog.v1.json");
        assert!(json[2]["message"].is_string());
    }

    #[test]
    fn refuses_contract_files_that_are_too_big_or_not_files() {
        let t = TempDir::new();
        let root = open_checkout("desktop", &checkout(&t)).unwrap();
        fs::create_dir_all(flows_of(&root).join("shared-flow.schema.json")).unwrap();
        let limit = usize::try_from(CONTRACT_LIMIT).unwrap();
        put(
            &flows_of(&root).join("flow-definition.v2.schema.json"),
            &" ".repeat(limit),
        );
        put(
            &flows_of(&root).join("flow-catalog.v1.json"),
            &" ".repeat(limit + 1),
        );
        let files = contract(&root);
        let ContractFile::Unreadable { message, .. } = &files[0] else {
            panic!("a folder was read");
        };
        assert!(message.contains("not a file"), "{message}");
        assert!(matches!(&files[1], ContractFile::Present { text, .. } if text.len() == limit));
        let ContractFile::Unreadable { message, .. } = &files[2] else {
            panic!("a file over the limit was read");
        };
        assert!(message.contains("larger than 4 MiB"), "{message}");
    }

    /// Reading a pipe would wait for ever.
    #[cfg(unix)]
    #[test]
    fn refuses_a_contract_file_that_is_a_pipe() {
        let t = TempDir::new();
        let root = open_checkout("desktop", &checkout(&t)).unwrap();
        fs::create_dir_all(flows_of(&root)).unwrap();
        let made = std::process::Command::new("mkfifo")
            .arg(flows_of(&root).join("flow-catalog.v1.json"))
            .status()
            .unwrap();
        assert!(made.success());
        let (send, receive) = std::sync::mpsc::channel();
        std::thread::spawn(move || send.send(contract(&root)));
        let files = receive
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("reading the pipe hangs");
        assert!(
            matches!(&files[2], ContractFile::Unreadable { message, .. } if message.contains("not a file")),
            "{files:?}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn refuses_contract_files_that_link_out_of_the_checkout() {
        use std::os::unix::fs::symlink;
        let t = TempDir::new();
        let root = open_checkout("desktop", &checkout(&t)).unwrap();
        let outside = t.0.join("outside");
        put(&outside.join("flow-catalog.v1.json"), "secret");
        fs::create_dir_all(flows_of(&root)).unwrap();
        symlink(
            outside.join("flow-catalog.v1.json"),
            flows_of(&root).join("flow-catalog.v1.json"),
        )
        .unwrap();
        symlink(
            root.join("nowhere.json"),
            flows_of(&root).join("shared-flow.schema.json"),
        )
        .unwrap();
        let files = contract(&root);
        let ContractFile::Unreadable { message, .. } = &files[2] else {
            panic!("{files:?}");
        };
        assert!(message.contains("outside the checkout"), "{message}");
        // A link to nothing is there, and broken.
        assert!(matches!(&files[0], ContractFile::Unreadable { .. }));

        // The flows folder itself links out.
        fs::remove_dir_all(flows_of(&root)).unwrap();
        symlink(&outside, flows_of(&root)).unwrap();
        for f in contract(&root) {
            assert!(matches!(&f, ContractFile::Unreadable { .. }), "{f:?}");
        }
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
        let e = write_flow(
            "desktop",
            &root,
            "project.x",
            "1.0.0",
            "{}",
            WriteMode::Create,
        )
        .unwrap_err();
        assert_eq!(e.kind, ErrorKind::Outside);
        assert!(fs::read_dir(&outside).unwrap().next().is_none());
        fs::remove_file(flows_of(&root)).unwrap();

        // A flow's folder is a link out.
        fs::create_dir_all(flows_of(&root)).unwrap();
        symlink(&outside, flows_of(&root).join("project.x")).unwrap();
        let e = write_flow(
            "desktop",
            &root,
            "project.x",
            "1.0.0",
            "{}",
            WriteMode::Create,
        )
        .unwrap_err();
        assert_eq!(e.kind, ErrorKind::Outside);
        assert!(fs::read_dir(&outside).unwrap().next().is_none());

        // A definition file is a link to a file outside.
        let secret = outside.join("secret.json");
        fs::write(&secret, "keep").unwrap();
        fs::create_dir_all(flows_of(&root).join("project.y")).unwrap();
        symlink(
            &secret,
            flows_of(&root).join("project.y").join("1.0.0.json"),
        )
        .unwrap();
        let e = write_flow(
            "desktop",
            &root,
            "project.y",
            "1.0.0",
            "{}",
            WriteMode::Replace,
        )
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
        assert!(
            made.status.success(),
            "{}",
            String::from_utf8_lossy(&made.stderr)
        );
        let e = write_flow(
            "desktop",
            &root,
            "project.x",
            "1.0.0",
            "{}",
            WriteMode::Create,
        )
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
