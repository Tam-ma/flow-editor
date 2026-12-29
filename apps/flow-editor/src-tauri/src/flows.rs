//! The file work behind the commands: reading and writing definitions inside a checkout, and a
//! product checkout's contract files. Paths are built with `std::path`, never by joining strings,
//! so they are right on Windows too. Which folder a definition is in is for `place` to say.

use serde::Serialize;
use std::cmp::Ordering;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// A version's number, when it is written as semver writes it.
fn number(part: &str) -> Option<u64> {
    let written = part.bytes().all(|b| b.is_ascii_digit());
    let padded = part.len() > 1 && part.starts_with('0');
    (written && !padded).then(|| part.parse().ok()).flatten()
}

/// `major.minor.patch`, each a number written as semver writes it.
pub fn semver(v: &str) -> Option<(u64, u64, u64)> {
    let mut it = v.split('.');
    let parsed = (
        number(it.next()?)?,
        number(it.next()?)?,
        number(it.next()?)?,
    );
    it.next().is_none().then_some(parsed)
}

/// [`semver`], or one with a pre-release (`2.0.0-rc.1`), as Lite's versions may have.
pub fn semver_or_pre(v: &str) -> Option<((u64, u64, u64), &str)> {
    let Some((core, pre)) = v.split_once('-') else {
        return semver(v).map(|core| (core, ""));
    };
    let valid = |id: &str| {
        !id.is_empty()
            && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            && (!id.bytes().all(|b| b.is_ascii_digit()) || number(id).is_some())
    };
    pre.split('.')
        .all(valid)
        .then(|| semver(core).map(|core| (core, pre)))
        .flatten()
}

/// Semver order, a pre-release before its release; anything that is not semver sorts after, by
/// text.
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    match (semver_or_pre(a), semver_or_pre(b)) {
        (Some((x, p)), Some((y, q))) => x.cmp(&y).then_with(|| match (p, q) {
            ("", "") => Ordering::Equal,
            ("", _) => Ordering::Greater,
            (_, "") => Ordering::Less,
            _ => compare_pre(p, q),
        }),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => a.cmp(b),
    }
}

/// Word by word: numbers by value and before text, and the shorter first when it starts the other.
fn compare_pre(a: &str, b: &str) -> Ordering {
    let (mut xs, mut ys) = (a.split('.'), b.split('.'));
    loop {
        let order = match (xs.next(), ys.next()) {
            (None, None) => return Ordering::Equal,
            (None, _) => Ordering::Less,
            (_, None) => Ordering::Greater,
            (Some(x), Some(y)) => match (number(x), number(y)) {
                (Some(x), Some(y)) => x.cmp(&y),
                (Some(_), None) => Ordering::Less,
                (None, Some(_)) => Ordering::Greater,
                (None, None) => x.cmp(y),
            },
        };
        if order != Ordering::Equal {
            return order;
        }
    }
}

/// A flow id or version may name one folder or file, nothing more.
pub fn plain_segment(s: &str) -> bool {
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
    /// The version is on the checkout's origin/main: it never changes.
    Published,
    /// Nobody can say whether the version is published, so it is not replaced unasked.
    PublishedUnknown,
    /// The flow's folder is not as the page read it: its versions have to be counted again.
    FolderChanged,
    /// The path leads outside the folder, or through a link (a symlink or junction).
    Outside,
    /// A run is still going.
    Busy,
    /// A note of an earlier publish has the version.
    Held,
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

pub fn io_error(e: io::Error, path: &Path) -> HostError {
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
        "lite" => Some(["crates", "tamma-brain-core"]),
        "brain" => Some(["apps", "tamma-elsa"]),
        _ => None,
    }
}

/// The root of a product checkout, canonical, when `folder` is one of the source's repository:
/// nothing outside it is read.
pub fn open_checkout(source: &str, folder: &Path) -> Result<PathBuf, HostError> {
    let Some(marker) = marker(source) else {
        return Err(HostError::new(
            ErrorKind::NotACheckout,
            format!("{source} is no source"),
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
                "{} is not the right folder: it has no {} folder",
                root.display(),
                marker.join("/")
            ),
        ));
    }
    Ok(root)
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
            format!("{} leads outside the folder", path.display()),
        ))
    }
}

/// [`inside`], and reached through no link, not even one to another place in the checkout: git
/// knows a file by its real path only, so a published one would pass for new. `root` is canonical
/// and `path` is made from it. A name in another case than the folder has is refused too.
pub fn no_link(root: &Path, path: &Path) -> Result<PathBuf, HostError> {
    let real = inside(root, path)?;
    if real == path {
        return Ok(real);
    }
    Err(HostError::new(
        ErrorKind::Outside,
        format!(
            "{} is a link, or is named {} in the folder",
            path.display(),
            real.display()
        ),
    ))
}

/// A folder under the root, walked down one folder at a time through no link ([`no_link`]). A
/// missing one is created when `create`.
pub fn folder_inside(root: &Path, folder: &Path, create: bool) -> Result<PathBuf, HostError> {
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
        dir = no_link(root, &next)?;
        if !dir.is_dir() {
            return Err(HostError::new(
                ErrorKind::Io,
                format!("{} is not a folder", next.display()),
            ));
        }
    }
    Ok(dir)
}

/// A definition's text, exactly as stored. `file` is relative to the root (canonical).
pub fn read_file(root: &Path, file: &Path) -> Result<String, HostError> {
    let (dir, name) = split(file)?;
    let path = folder_inside(root, dir, false)?.join(name);
    fs::symlink_metadata(&path).map_err(|e| io_error(e, &path))?;
    read_small(&no_link(root, &path)?, &path)
}

/// A relative path as its folder and its file's name.
fn split(file: &Path) -> Result<(&Path, &std::ffi::OsStr), HostError> {
    file.parent().zip(file.file_name()).ok_or_else(|| {
        HostError::new(
            ErrorKind::Invalid,
            format!("{} names no file", file.display()),
        )
    })
}

/// Where Lite's checkout keeps the manifest of each gateway it released: `<version>.json`.
const LITE_RELEASES: [&str; 3] = ["deploy", "lite", "releases"];

/// The most release manifests read.
const MOST_RELEASES: usize = 1000;

/// The contract files of a source in its product checkout, by the name the page knows each by:
/// its definition schemas, its action catalog, and what says which engine a release has. The page
/// cannot ask for any other.
fn contract_files(source: &str, root: &Path) -> Result<Vec<(String, PathBuf)>, HostError> {
    let at = |path: &str| (path.to_owned(), path.split('/').collect::<PathBuf>());
    match source {
        "desktop" => Ok([
            "shared-flow.schema.json",
            "flow-definition.v2.schema.json",
            "flow-catalog.v1.json",
        ]
        .map(|name| {
            (
                name.to_owned(),
                at("crates/tamma-workflows/flows").1.join(name),
            )
        })
        .into()),
        "lite" => {
            let mut files = vec![
                at("schemas/flows/v1/lite-pack.schema.json"),
                at("schemas/flows/v1/lite-catalog.json"),
                at("crates/tamma-brain-core/Cargo.toml"),
                at("Cargo.toml"),
            ];
            let releases: PathBuf = LITE_RELEASES.iter().collect();
            let dir = match folder_inside(root, &releases, false) {
                Ok(dir) => dir,
                Err(e) if e.kind == ErrorKind::Missing => return Ok(files),
                Err(e) => return Err(e),
            };
            let mut names = vec![];
            for entry in fs::read_dir(&dir).map_err(|e| io_error(e, &dir))? {
                let name = entry.map_err(|e| io_error(e, &dir))?.file_name();
                names.extend(
                    name.to_str()
                        .filter(|n| n.ends_with(".json"))
                        .map(str::to_owned),
                );
            }
            if names.len() > MOST_RELEASES {
                return Err(HostError::new(
                    ErrorKind::Io,
                    format!("{} has more than {MOST_RELEASES} manifests", dir.display()),
                ));
            }
            names.sort();
            files.extend(
                names
                    .into_iter()
                    .map(|n| (format!("{}/{n}", LITE_RELEASES.join("/")), releases.join(n))),
            );
            Ok(files)
        }
        "brain" => Ok(vec![
            at("apps/tamma-elsa/flows/brain/schema/brain-flow.schema.json"),
            at("apps/tamma-elsa/flows/brain/catalog/activity-catalog.json"),
        ]),
        _ => Err(HostError::new(
            ErrorKind::NotACheckout,
            format!("{source} is no source"),
        )),
    }
}

/// The contract files of a source by their place in its repository: each by the name
/// [`read_contract`] gives it and its path, in the order it reads them, and the folder whose
/// `.json` files are all contract files too, named by their paths, if the source has one. `None`
/// for what is no source.
#[allow(clippy::type_complexity)]
pub fn contract_places(
    source: &str,
) -> Option<(Vec<(&'static str, &'static str)>, Option<&'static str>)> {
    match source {
        "desktop" => Some((
            vec![
                (
                    "shared-flow.schema.json",
                    "crates/tamma-workflows/flows/shared-flow.schema.json",
                ),
                (
                    "flow-definition.v2.schema.json",
                    "crates/tamma-workflows/flows/flow-definition.v2.schema.json",
                ),
                (
                    "flow-catalog.v1.json",
                    "crates/tamma-workflows/flows/flow-catalog.v1.json",
                ),
            ],
            None,
        )),
        "lite" => Some((
            [
                "schemas/flows/v1/lite-pack.schema.json",
                "schemas/flows/v1/lite-catalog.json",
                "crates/tamma-brain-core/Cargo.toml",
                "Cargo.toml",
            ]
            .map(|p| (p, p))
            .into(),
            Some("deploy/lite/releases"),
        )),
        "brain" => Some((
            [
                "apps/tamma-elsa/flows/brain/schema/brain-flow.schema.json",
                "apps/tamma-elsa/flows/brain/catalog/activity-catalog.json",
            ]
            .map(|p| (p, p))
            .into(),
            None,
        )),
        _ => None,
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

/// The source's contract files, read-only, and only from inside the checkout.
pub fn read_contract(source: &str, root: &Path) -> Result<Vec<ContractFile>, HostError> {
    let root = fs::canonicalize(root).map_err(|e| io_error(e, root))?;
    Ok(contract_files(source, &root)?
        .into_iter()
        .map(|(name, path)| match read_if_there(&root, &path) {
            Ok(Some(text)) => ContractFile::Present { name, text },
            Ok(None) => ContractFile::Missing { name },
            Err(e) => ContractFile::Unreadable {
                name,
                message: e.message,
            },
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

/// The most a file read here may hold, and a definition written: what a flow store takes.
pub const LIMIT: u64 = 4 * 1024 * 1024;

/// The text of a regular file of at most [`LIMIT`]. Anything else (a folder, a pipe, a
/// device) is refused before it is opened: opening or reading one may never end.
pub fn read_small(file: &Path, name: &Path) -> Result<String, HostError> {
    String::from_utf8(read_bytes(file, name, LIMIT)?).map_err(|_| refuse(name, "is not UTF-8 text"))
}

fn refuse(name: &Path, why: &str) -> HostError {
    HostError::new(ErrorKind::Io, format!("{} {why}", name.display()))
}

/// The same, whatever is in it, of at most `limit` bytes when there is a limit.
pub fn read_bytes(
    file: &Path,
    name: &Path,
    limit: impl Into<Option<u64>>,
) -> Result<Vec<u8>, HostError> {
    use std::io::Read;
    if !fs::metadata(file).map_err(|e| io_error(e, file))?.is_file() {
        return Err(refuse(name, "is not a file"));
    }
    let most = limit.into().unwrap_or(u64::MAX);
    let mut bytes = vec![];
    fs::File::open(file)
        .and_then(|f| f.take(most.saturating_add(1)).read_to_end(&mut bytes))
        .map_err(|e| io_error(e, file))?;
    if bytes.len() as u64 > most {
        return Err(refuse(name, "is larger than 4 MiB"));
    }
    Ok(bytes)
}

/// How a write treats a file that is already there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WriteMode {
    /// A new file: refused when one exists.
    Create,
    /// The file, replaced whole (written aside, then moved over it), or created. Refused when
    /// it is published, or when nobody can say.
    Replace,
    /// The same, when nobody can say whether it is published and the owner, told so, goes ahead.
    ReplaceUnchecked,
}

/// The folder of the checkout that a file is written in before it is moved to its place. No source
/// folder can be it, for none starts with a dot; being in the checkout, it is on the same disk.
const ASIDE: &str = ".flow-editor";

/// All that its `.gitignore` says: git is to see nothing of it, nor of what a crash leaves in it.
const IGNORE_ALL: &str = "*\n";

/// The lock of the writes into a checkout, in [`ASIDE`].
const LOCK: &str = "write.lock";

/// It is held for as long as this is there.
struct Locked(fs::File);
impl Drop for Locked {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

/// A file in [`ASIDE`], removed when dropped. Only this user can read it.
struct Aside(PathBuf);
impl Aside {
    fn write(root: &Path, text: &str) -> Result<Self, HostError> {
        let dir = folder_inside(root, Path::new(ASIDE), true)?;
        mode::set(&dir, mode::PRIVATE_FOLDER);
        let ignore = dir.join(".gitignore");
        let ignored = || {
            fs::symlink_metadata(&ignore).is_ok_and(|m| m.is_file())
                && read_small(&ignore, &ignore).is_ok_and(|t| t == IGNORE_ALL)
        };
        // What is there may be anything: an empty one would let git take the drafts.
        if !ignored() {
            let new = Aside::put(&dir, IGNORE_ALL)?;
            fs::rename(&new.0, &ignore).map_err(|e| io_error(e, &ignore))?;
            if !ignored() {
                return Err(HostError::new(
                    ErrorKind::Io,
                    format!("{} does not stay as it was written", ignore.display()),
                ));
            }
        }
        Aside::put(&dir, text)
    }

    /// Held by whoever writes into the checkout, also in another editor, for a moment. The system
    /// lets go of it when the editor ends in any way.
    fn lock(root: &Path) -> Result<Locked, HostError> {
        let dir = folder_inside(root, Path::new(ASIDE), false)?;
        let path = dir.join(LOCK);
        let mut how = fs::File::options();
        how.create(true).truncate(false).write(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut how, 0o600);
        let file = how.open(&path).map_err(|e| io_error(e, &path))?;
        // Made before with another mode, it is only ever made narrower.
        mode::set(&path, 0o600);
        let until = std::time::Instant::now() + std::time::Duration::from_secs(20);
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(Locked(file)),
                Err(fs::TryLockError::WouldBlock) if std::time::Instant::now() < until => {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                Err(fs::TryLockError::WouldBlock) => {
                    return Err(HostError::new(
                        ErrorKind::Io,
                        "another editor is saving in this checkout, and does not end: try again",
                    ))
                }
                Err(fs::TryLockError::Error(e)) => return Err(io_error(e, &path)),
            }
        }
    }

    /// A file of its own, under a name that nothing else has or can foresee.
    fn put(dir: &Path, text: &str) -> Result<Self, HostError> {
        use std::hash::{BuildHasher, RandomState};
        loop {
            let name = format!(
                "draft-{}-{:016x}.tmp",
                std::process::id(),
                RandomState::new().hash_one(0)
            );
            let path = dir.join(name);
            match write_new(&path, text) {
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(io_error(e, &path)),
                Ok(()) => return Ok(Aside(path)),
            }
        }
    }

    /// Gives it the mode of the file it replaces, or the one any new file gets here.
    fn take_mode(&self, file: &Path) {
        if let Some(mode) = mode::of(file).or_else(|| mode::usual(&self.0.with_extension("new"))) {
            mode::set(&self.0, mode);
        }
    }
}
impl Drop for Aside {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

#[cfg(unix)]
mod mode {
    use std::fs::{self, Permissions};
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;

    pub const PRIVATE_FOLDER: u32 = 0o700;

    pub fn of(path: &Path) -> Option<u32> {
        let meta = fs::symlink_metadata(path).ok()?;
        Some(meta.permissions().mode() & 0o777)
    }

    /// It fails only where the disk has no modes, or the folder is another user's. Nothing is
    /// then wider than it was: a draft is made private to begin with.
    pub fn set(path: &Path, mode: u32) {
        if of(path) != Some(mode) {
            let _ = fs::set_permissions(path, Permissions::from_mode(mode));
        }
    }

    /// What a new file gets, found by making one: asking for the umask would change it.
    pub fn usual(probe: &Path) -> Option<u32> {
        let file = fs::File::create_new(probe).ok()?;
        let mode = of(probe);
        drop(file);
        let _ = fs::remove_file(probe);
        mode
    }
}
#[cfg(not(unix))]
mod mode {
    use std::path::Path;

    pub const PRIVATE_FOLDER: u32 = 0;
    pub fn of(_: &Path) -> Option<u32> {
        None
    }
    pub fn set(_: &Path, _: u32) {}
    pub fn usual(_: &Path) -> Option<u32> {
        None
    }
}

type Step<'a> = &'a dyn Fn(&Path, &Path) -> io::Result<()>;

/// Moves `from` to `to`, in one step, and never in place of another file. On some disks
/// `from` stays too.
pub(crate) fn rename_new(from: &Path, to: &Path) -> io::Result<()> {
    move_new(from, to, &rename_exclusive, &|from, to| {
        fs::hard_link(from, to)
    })
}

/// By `rename`, or on a disk that has no such rename by `link`, which leaves `from`. Never by
/// writing to `to`: a crash would leave half of it there, as a version.
fn move_new(from: &Path, to: &Path, rename: Step, link: Step) -> io::Result<()> {
    match rename(from, to) {
        Err(e) if has_no_such_rename(&e) => {}
        done => return done,
    }
    link(from, to).map_err(|e| match e.kind() {
        io::ErrorKind::AlreadyExists => e,
        kind => io::Error::new(
            kind,
            format!(
                "this disk has no way to put a new file in place whole, and half a version must \
                 never be there. Keep the checkout on another disk ({e})"
            ),
        ),
    })
}

fn has_no_such_rename(e: &io::Error) -> bool {
    #[cfg(unix)]
    if let Some(code) = e.raw_os_error() {
        return [libc::ENOSYS, libc::EINVAL, libc::ENOTSUP, libc::EOPNOTSUPP].contains(&code);
    }
    e.kind() == io::ErrorKind::Unsupported
}

#[cfg(unix)]
fn rename_exclusive(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    let c = |p: &Path| std::ffi::CString::new(p.as_os_str().as_bytes()).map_err(io::Error::from);
    let (from, to) = (c(from)?, c(to)?);
    // SAFETY: both are strings that end in a zero byte and outlive the call.
    #[cfg(target_os = "macos")]
    let done = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) };
    #[cfg(target_os = "linux")]
    // By number: not every C library has the function. SAFETY: as above.
    let done = unsafe {
        libc::syscall(
            libc::SYS_renameat2,
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if done == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(windows)]
fn rename_exclusive(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
    let wide = |p: &Path| -> Vec<u16> { p.as_os_str().encode_wide().chain([0]).collect() };
    let (from, to) = (wide(from), wide(to));
    // Neither MOVEFILE_REPLACE_EXISTING nor MOVEFILE_COPY_ALLOWED, which would write in place.
    // SAFETY: both are strings that end in a zero and outlive the call.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

/// Writes a definition's text, byte for byte, making its folders. `relative` is the file from the
/// root (canonical). `last` is asked just before the file is made or replaced, and its refusal
/// leaves everything as it was. The text is written elsewhere first ([`ASIDE`]): whatever else is
/// in the definition's folder fails the checks of it. Returns the file's path.
pub fn write_file(
    root: &Path,
    relative: &Path,
    text: &str,
    mode: WriteMode,
    last: &dyn Fn() -> Result<(), HostError>,
) -> Result<PathBuf, HostError> {
    let (dir, name) = split(relative)?;
    if text.len() as u64 > LIMIT {
        return Err(HostError::new(
            ErrorKind::Invalid,
            format!("{} would be larger than 4 MiB", relative.display()),
        ));
    }
    match folder_inside(root, dir, false) {
        Ok(dir) => may_be_written(root, &dir.join(name), mode)?,
        Err(e) if e.kind == ErrorKind::Missing => {}
        Err(e) => return Err(e),
    }
    let aside = Aside::write(root, text)?;
    // From the last question to the file in its place, no other editor writes in this checkout:
    // what that question found stays true until this is written.
    let _one = Aside::lock(root)?;
    last()?;
    let file = folder_inside(root, dir, true)?.join(name);
    aside.take_mode(&file);
    match mode {
        WriteMode::Create => rename_new(&aside.0, &file).map_err(|e| {
            if e.kind() == io::ErrorKind::AlreadyExists {
                exists(&file)
            } else {
                io_error(e, &file)
            }
        })?,
        WriteMode::Replace | WriteMode::ReplaceUnchecked => {
            fs::rename(&aside.0, &file).map_err(|e| io_error(e, &file))?;
        }
    }
    Ok(file)
}

fn exists(file: &Path) -> HostError {
    HostError::new(
        ErrorKind::Exists,
        format!("{} already exists", file.display()),
    )
}

/// Refuses what is at `file`, if anything, when it is not a file that `mode` replaces.
fn may_be_written(root: &Path, file: &Path, mode: WriteMode) -> Result<(), HostError> {
    match fs::symlink_metadata(file) {
        Ok(_) if mode == WriteMode::Create => Err(exists(file)),
        Ok(meta) => {
            no_link(root, file)?;
            if meta.is_file() {
                return Ok(());
            }
            Err(HostError::new(
                ErrorKind::Io,
                format!("{} is not a file", file.display()),
            ))
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(io_error(e, file)),
    }
}

/// Creates `path` (never replacing a file) with `text`, flushed to disk, for this user alone;
/// removed again if the write fails.
fn write_new(path: &Path, text: &str) -> io::Result<()> {
    use std::io::Write;
    let mut new = fs::OpenOptions::new();
    new.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut new, 0o600);
    let mut f = new.open(path)?;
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
    use crate::place::{self, Place};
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

    /// Desktop's old folder, in a checkout that git does not know: these tests are about files.
    fn place(source: &str, root: &Path) -> Result<Place, HostError> {
        place::of(source, None, Some(root))
    }

    fn read_flow(source: &str, root: &Path, id: &str, version: &str) -> Result<String, HostError> {
        place(source, root)?.read(id, version)
    }

    fn write_flow(
        source: &str,
        root: &Path,
        id: &str,
        version: &str,
        text: &str,
        mode: WriteMode,
    ) -> Result<PathBuf, HostError> {
        let place = place(source, root)?;
        // What it replaces is what is there now, as the page reads it just before.
        let base = match mode {
            WriteMode::Create => None,
            _ => place.read(id, version).ok(),
        };
        let written = place.write_over(id, version, text, mode, None, None, base.as_deref())?;
        Ok(PathBuf::from(written.path))
    }

    #[test]
    fn lists_desktop_flows_by_id_with_versions_in_order() {
        let t = TempDir::new();
        let flows = flows_of(&t.0);
        put(&flows.join("project.a").join("1.10.0.json"), "{}");
        put(&flows.join("project.a").join("1.2.0.json"), "{}");
        put(&flows.join("project.a").join("1.0.0.json"), "{}");
        put(&flows.join("project.a").join("notes.txt"), "x");
        put(&flows.join("project.b").join("2.0.0.json"), "{}");
        put(&flows.join("project.b").join("flow.schema.json"), "{}");
        put(&flows.join("flow-catalog.v1.json"), "{}");
        put(&flows.join("shared.schema.json"), "{}");
        fs::create_dir_all(flows.join("project.empty")).unwrap();

        let list = place("desktop", &t.0).unwrap().list().unwrap().flows;
        let ids: Vec<_> = list.iter().map(|f| f.id.as_str()).collect();
        assert_eq!(ids, ["project.a", "project.b"]);
        let versions: Vec<_> = list[0]
            .versions
            .iter()
            .map(|v| v.version.as_str())
            .collect();
        assert_eq!(versions, ["1.0.0", "1.2.0", "1.10.0"]);
        assert_eq!(
            list[1].versions[0].file,
            "crates/tamma-workflows/flows/project.b/2.0.0.json"
        );
    }

    #[test]
    fn lists_nothing_without_a_flows_folder() {
        let t = TempDir::new();
        let list = place("desktop", &t.0).unwrap().list().unwrap();
        assert!(list.flows.is_empty());
        // Brain never had a folder in its product's checkout.
        assert!(place("brain", &t.0).is_err());
    }

    /// A checkout: the folder with the Desktop workflows crate in it.
    fn checkout(t: &TempDir) -> PathBuf {
        let root = t.0.join("tamma-desktop");
        fs::create_dir_all(root.join("crates").join("tamma-workflows")).unwrap();
        root
    }

    fn flows_of(root: &Path) -> PathBuf {
        root.join("crates").join("tamma-workflows").join("flows")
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
        let e = open_checkout("brain", &root).unwrap_err();
        assert_eq!(e.kind, ErrorKind::NotACheckout);
        assert!(e.message.contains("apps/tamma-elsa"), "{e}");
        let tamma = t.0.join("tamma");
        fs::create_dir_all(tamma.join("apps").join("tamma-elsa")).unwrap();
        assert_eq!(
            open_checkout("brain", &tamma).unwrap(),
            fs::canonicalize(&tamma).unwrap()
        );
        assert_eq!(
            open_checkout("other", &tamma).unwrap_err().kind,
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
            WriteMode::ReplaceUnchecked,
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

    /// The disk's own ways to give a file a name only when nothing has it: the first that works.
    #[test]
    fn a_new_file_is_moved_whole_into_place_or_not_made() {
        let t = TempDir::new();
        let (from, to) = (t.0.join("from"), t.0.join("to"));
        let kind = |k: io::ErrorKind| move |_: &Path, _: &Path| -> io::Result<()> { Err(k.into()) };
        let cannot = kind(io::ErrorKind::Unsupported);
        let link = |a: &Path, b: &Path| fs::hard_link(a, b);

        fs::write(&from, "new").unwrap();
        rename_new(&from, &to).unwrap();
        assert!(!from.exists());
        assert_eq!(fs::read_to_string(&to).unwrap(), "new");
        fs::write(&from, "newer").unwrap();
        for e in [
            rename_new(&from, &to),
            move_new(&from, &to, &cannot, &link),
            move_new(&from, &to, &kind(io::ErrorKind::AlreadyExists), &cannot),
        ] {
            assert_eq!(e.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
            assert_eq!(fs::read_to_string(&to).unwrap(), "new");
        }

        fs::remove_file(&to).unwrap();
        let e = move_new(&from, &to, &cannot, &cannot).unwrap_err();
        assert!(e.to_string().contains("half"), "{e}");
        assert!(!to.exists());
        move_new(&from, &to, &cannot, &link).unwrap();
        assert_eq!(fs::read_to_string(&to).unwrap(), "newer");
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
            read_contract("other", &root).unwrap_err().kind,
            ErrorKind::NotACheckout
        );
    }

    #[test]
    fn reads_brains_schema_and_catalog() {
        let t = TempDir::new();
        let root = fs::canonicalize(&t.0).unwrap();
        let names = [
            "apps/tamma-elsa/flows/brain/schema/brain-flow.schema.json",
            "apps/tamma-elsa/flows/brain/catalog/activity-catalog.json",
        ];
        assert_eq!(read_contract("brain", &root).unwrap(), names.map(missing));
        for name in names {
            put(&name.split('/').fold(root.clone(), |p, s| p.join(s)), name);
        }
        // Nothing else of the checkout is read.
        put(&root.join("apps/tamma-elsa/flows/brain/other.json"), "{}");
        assert_eq!(
            read_contract("brain", &root).unwrap(),
            names.map(|name| ContractFile::Present {
                name: name.into(),
                text: name.into()
            })
        );
    }

    #[test]
    fn reads_lites_contract_with_each_release_there_is() {
        let t = TempDir::new();
        let root = fs::canonicalize(&t.0).unwrap();
        let names = || -> Vec<String> {
            let json = serde_json::to_value(read_contract("lite", &root).unwrap()).unwrap();
            let say = |f: &serde_json::Value| format!("{} {}", f["state"], f["name"]);
            let files = json.as_array().unwrap();
            files.iter().map(|f| say(f).replace('"', "")).collect()
        };
        assert_eq!(names()[0], "missing schemas/flows/v1/lite-pack.schema.json");
        assert_eq!(names().len(), 4);
        let releases = root.join("deploy").join("lite").join("releases");
        put(&releases.join("0.2.0.json"), "{}");
        put(&releases.join("0.1.0.json"), "{}");
        put(&releases.join("README.md"), "x");
        put(&root.join("Cargo.toml"), "x");
        assert_eq!(
            names()[2..],
            [
                "missing crates/tamma-brain-core/Cargo.toml",
                "present Cargo.toml",
                "present deploy/lite/releases/0.1.0.json",
                "present deploy/lite/releases/0.2.0.json"
            ]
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
        let limit = usize::try_from(LIMIT).unwrap();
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
        assert!(message.contains("outside the folder"), "{message}");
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
            WriteMode::ReplaceUnchecked,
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
        for no in ["1.0", "1.0.0.0", "01.0.0", "+1.0.0", "1.0.x", "", "1..0"] {
            assert_eq!(semver(no), None, "{no}");
        }
    }
}
