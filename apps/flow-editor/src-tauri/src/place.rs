//! Where a source's flows are: its folders in the flows checkout, or its old one in a product's.
//! Every read and write of a definition goes through here, and stays in those folders.

use crate::flows::{self, ErrorKind, HostError, WriteMode};
use crate::layout::{is_desktop_id, is_flow_id, Layout};
use crate::{legacy, published};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashSet};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

/// The folders of the flows checkout a source's flows are in. The first takes a new flow, when
/// the page names none.
fn folders_of(source: &str) -> &'static [&'static str] {
    match source {
        "desktop" => &["local", "shared"],
        "lite" => &["lite"],
        "brain" => &["brain"],
        _ => &[],
    }
}

/// The folder whose ids no other folder uses: any flow may call one of its flows.
const SHARED: &str = "shared";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    /// The flows checkout.
    Flows,
    /// The folder in the product's own checkout ([`legacy`]).
    Old,
}

/// The folder of one kind of flow: `<path>/<id>/<version>.json`.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Folder {
    /// Its name in `flows.json`; none for an old folder.
    name: Option<&'static str>,
    path: PathBuf,
}

/// Where a source's flows are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    source: String,
    /// The checkout, canonical: nothing outside it is read or written.
    pub root: PathBuf,
    pub kind: Kind,
    folders: Vec<Folder>,
    /// The flows checkout's other folders, whose ids a new flow must not take.
    others: Vec<Folder>,
}

/// One version of a flow.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FlowVersionFile {
    pub version: String,
    pub path: String,
    /// The path from the checkout's root, with `/`.
    pub file: String,
    /// On the checkout's origin/main, whatever text it has there; none when that is unknown.
    pub published: Option<bool>,
}

/// A flow with every version kept, oldest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FlowEntry {
    pub id: String,
    /// The folder of `flows.json` it is in; none in an old folder.
    pub folder: Option<String>,
    pub versions: Vec<FlowVersionFile>,
    /// Versions on origin/main that the checkout does not have; when it has none, all of them.
    pub ahead: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PlaceInfo {
    /// The root, as a write names it.
    pub checkout: String,
    pub kind: Kind,
    /// The folders the flows are in, from the root, with `/`. The first takes a new flow.
    pub folders: Vec<String>,
    /// Their names in `flows.json`, in the same order; none for an old folder.
    pub names: Vec<String>,
}

/// Whether it is known what is published, and if not, why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Published {
    pub known: bool,
    pub why: Option<String>,
    /// The commit that says what is published; its texts are read there.
    pub revision: Option<String>,
}

/// The file a flow was opened from, or that a new one was to be made as: what the page may write.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Opened {
    /// The checkout's root, as [`PlaceInfo`] names it.
    pub checkout: String,
    pub id: String,
    pub version: String,
    /// The path from the root, as [`FlowVersionFile`] has it.
    pub file: String,
}

/// A flow's folder as the page read it, and counted a version's place from.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Seen {
    /// The commit that said what is published; none when nobody could.
    pub revision: Option<String>,
    pub files: Vec<SeenFile>,
}

/// A version file in it, by its path from the root, with `/`. One without a text only has to be
/// there: the page used the published one, or could not read it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct SeenFile {
    pub file: String,
    pub text: Option<String>,
}

/// What is on origin/main.
struct OnMain {
    revision: String,
    files: HashSet<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Listing {
    pub place: PlaceInfo,
    pub published: Published,
    pub flows: Vec<FlowEntry>,
    /// What is wrong with the checkout itself.
    pub problems: Vec<String>,
}

/// Where `source`'s flows are, given the flows checkout and the source's product checkout: the
/// flows checkout, unless it has none for this source yet and the old folder does.
pub fn of(source: &str, flows: Option<&Path>, product: Option<&Path>) -> Result<Place, HostError> {
    let old = |root: &Path| -> Result<Option<Place>, HostError> {
        let Some(path) = legacy::folder(source) else {
            return Ok(None);
        };
        Ok(Some(Place {
            source: source.to_owned(),
            root: fs::canonicalize(root).map_err(|e| flows::io_error(e, root))?,
            kind: Kind::Old,
            folders: vec![Folder { name: None, path }],
            others: vec![],
        }))
    };
    let old = || product.map(old).transpose().map(Option::flatten);
    let Some(flows) = flows else {
        return old()?.ok_or_else(|| {
            HostError::new(ErrorKind::NotACheckout, "choose the flows checkout first")
        });
    };
    let place = in_flows(source, &Layout::open(flows)?);
    if place.scan()?.is_empty() {
        if let Some(old) = old()? {
            if !old.scan()?.is_empty() {
                return Ok(old);
            }
        }
    }
    Ok(place)
}

fn in_flows(source: &str, layout: &Layout) -> Place {
    let folder = |(name, path): (&'static str, &Path)| Folder {
        name: Some(name),
        path: path.to_owned(),
    };
    let mine = folders_of(source);
    Place {
        source: source.to_owned(),
        root: layout.root.clone(),
        kind: Kind::Flows,
        folders: mine
            .iter()
            .filter_map(|n| layout.folder(n))
            .map(folder)
            .collect(),
        others: layout
            .folders()
            .filter(|(n, _)| !mine.contains(n))
            .map(folder)
            .collect(),
    }
}

/// The names in a folder, and what each is; a link is one, whatever it leads to.
fn entries(dir: &Path) -> Result<Vec<(OsString, fs::FileType)>, HostError> {
    fs::read_dir(dir)
        .and_then(|all| {
            all.map(|e| e.and_then(|e| Ok((e.file_name(), e.file_type()?))))
                .collect()
        })
        .map_err(|e| flows::io_error(e, dir))
}

/// A file that Finder or Explorer makes by itself, and tamma-brain skips among the packs. A folder
/// of such a name is none, nor is a link.
fn is_file_managers(name: &str, kind: fs::FileType) -> bool {
    let name = name.to_ascii_lowercase();
    kind.is_file()
        && (name.starts_with("._")
            || [".ds_store", "thumbs.db", "desktop.ini"].contains(&name.as_str()))
}

/// Why something in a folder of flows is not in its place, as Desktop tells it.
enum Stray {
    /// Desktop's loader does not look at it.
    Passed,
    /// A folder whose name is no flow id.
    NoId,
    /// A `.json` entry of a flow's folder whose name is no version, or that is a folder: its loader
    /// reads it anyway.
    NoVersion(String),
    /// A version's file that is a link: Desktop reads what it leads to, the editor follows none.
    Link(String),
}

/// A flow found in a folder: its version files, as version and file name.
struct Found {
    id: String,
    folder: usize,
    versions: Vec<(String, String)>,
    /// Files named as versions that are none.
    odd: Vec<String>,
}

fn invalid(message: String) -> HostError {
    HostError::new(ErrorKind::Invalid, message)
}

impl Place {
    /// Every flow of the folders, by id and then folder. A folder that is not there has none.
    fn scan(&self) -> Result<Vec<Found>, HostError> {
        let mut out = vec![];
        for (folder, f) in self.folders.iter().enumerate() {
            let dir = match flows::folder_inside(&self.root, &f.path, false) {
                Ok(dir) => dir,
                Err(e) if e.kind == ErrorKind::Missing => continue,
                Err(e) => return Err(e),
            };
            let io = |e| flows::io_error(e, &dir);
            for entry in fs::read_dir(&dir).map_err(io)? {
                let entry = entry.map_err(io)?;
                // Not a link either: those are not followed.
                if !entry.file_type().map_err(io)?.is_dir() {
                    continue;
                }
                let Some(id) = entry.file_name().to_str().map(str::to_owned) else {
                    continue;
                };
                if self.kind == Kind::Flows && !self.is_id(&id) {
                    continue;
                }
                let (versions, odd) = self.versions_in(&entry.path())?;
                if !versions.is_empty() || !odd.is_empty() {
                    out.push(Found {
                        id,
                        folder,
                        versions,
                        odd,
                    });
                }
            }
        }
        out.sort_by(|a, b| a.id.cmp(&b.id).then(a.folder.cmp(&b.folder)));
        Ok(out)
    }

    /// What is in Lite's or Desktop's folders of the flows checkout and should not be, by name. A
    /// link, or another file among the packs, and `tamma-brain-flows --packs` checks none of them;
    /// `tamma flow check` refuses a folder with another file in it.
    fn strays(&self) -> Result<Vec<String>, HostError> {
        let mut out = vec![];
        let what = match (self.kind, self.source.as_str()) {
            (Kind::Flows, "lite") => "pack",
            (Kind::Flows, "desktop") => "flow",
            _ => return Ok(out),
        };
        for folder in &self.folders {
            let dir = match flows::folder_inside(&self.root, &folder.path, false) {
                Ok(dir) => dir,
                Err(e) if e.kind == ErrorKind::Missing => continue,
                Err(e) => return Err(e),
            };
            let desktop = what == "flow";
            let mut stray = |name: &Path, why: Stray| {
                let shown = published::slashed(&folder.path.join(name));
                out.push(match why {
                    _ if !desktop => format!(
                        "{shown} is out of place: this folder holds only <{what} id>/<version>.json \
                         files, and no links"
                    ),
                    Stray::Passed => format!(
                        "{shown} isn't a flow: Desktop passes over it, but `tamma flow check` \
                         refuses it until it is removed or moved"
                    ),
                    Stray::NoId => format!(
                        "{shown} isn't a flow id: Desktop loads nothing in it, and `tamma flow \
                         check` refuses it until it is renamed or moved"
                    ),
                    Stray::NoVersion(id) => format!(
                        "{shown} isn't a version of {id}: Desktop turns the flow {id} off until it \
                         is removed or moved"
                    ),
                    Stray::Link(id) => format!(
                        "{shown} is a link: Desktop reads it as a version of {id}, but the editor \
                         follows no link, so it shows none until it is a file"
                    ),
                });
            };
            // Desktop's check passes over only what starts with a dot; tamma-brain's, the files
            // that file managers leave, and a hidden folder beside the packs.
            let skipped = |name: &str, kind: fs::FileType, top: bool| {
                if desktop {
                    name.starts_with('.')
                } else {
                    is_file_managers(name, kind) || (top && kind.is_dir() && name.starts_with('.'))
                }
            };
            for (name, kind) in entries(&dir)? {
                let (path, shown) = (Path::new(&name), name.to_string_lossy());
                if skipped(&shown, kind, true) {
                    continue;
                }
                if kind.is_dir() {
                    if !self.is_id(&shown) {
                        stray(path, Stray::NoId);
                        continue;
                    }
                    for (inner, kind) in entries(&dir.join(path))? {
                        let name = inner.to_string_lossy();
                        if skipped(&name, kind, false) {
                            continue;
                        }
                        let json = name.strip_suffix(".json");
                        let named = json.is_some_and(|v| self.is_version(v));
                        if named && kind.is_file() {
                            continue;
                        }
                        // Desktop's loader reads every .json of a flow's folder as a version of it,
                        // a folder too, which it cannot; a link it follows.
                        let why = if !desktop || json.is_none() {
                            Stray::Passed
                        } else if named && kind.is_symlink() {
                            Stray::Link(shown.to_string())
                        } else {
                            Stray::NoVersion(shown.to_string())
                        };
                        stray(&path.join(&inner), why);
                    }
                } else if desktop
                    || kind.is_symlink()
                    || shown.to_ascii_lowercase().ends_with(".json")
                {
                    stray(path, Stray::Passed);
                }
            }
        }
        out.sort();
        Ok(out)
    }

    /// The version files of a flow's folder, and those whose version is none.
    #[allow(clippy::type_complexity)]
    fn versions_in(&self, dir: &Path) -> Result<(Vec<(String, String)>, Vec<String>), HostError> {
        let io = |e| flows::io_error(e, dir);
        let (mut out, mut odd) = (vec![], vec![]);
        for file in fs::read_dir(dir).map_err(io)? {
            let file = file.map_err(io)?;
            if !file.file_type().map_err(io)?.is_file() {
                continue;
            }
            let Some(name) = file.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let path = file.path();
            match self.version_of(&name, &|| flows::read_small(&path, &path).ok()) {
                Some(v) if self.is_version(&v) => out.push((v, name)),
                Some(_) if self.kind == Kind::Old => odd.push(name),
                _ => {}
            }
        }
        out.sort_by(|a, b| flows::compare_versions(&a.0, &b.0));
        odd.sort();
        Ok((out, odd))
    }

    /// The version a file of a flow's folder holds, by its name, or else by its text.
    fn version_of(&self, name: &str, read: &dyn Fn() -> Option<String>) -> Option<String> {
        match self.kind {
            Kind::Old => legacy::version_of(&self.source, name, read),
            Kind::Flows => name.strip_suffix(".json").map(str::to_owned),
        }
    }

    fn is_version(&self, version: &str) -> bool {
        match self.kind {
            Kind::Old => legacy::is_version(&self.source, version),
            Kind::Flows => flows::semver(version).is_some(),
        }
    }

    fn is_id(&self, id: &str) -> bool {
        match self.kind {
            Kind::Flows if self.source == "desktop" => is_desktop_id(id),
            Kind::Flows => is_flow_id(id),
            Kind::Old => flows::plain_segment(id),
        }
    }

    fn file_name(&self, dir: &Path, version: &str) -> String {
        if self.kind == Kind::Old {
            return legacy::file_name(&self.source, dir, version);
        }
        format!("{version}.json")
    }

    /// What is on the checkout's origin/main, or why that is unknown.
    fn on_main(&self) -> Result<OnMain, String> {
        let folders: Vec<&Path> = self.folders.iter().map(|f| f.path.as_path()).collect();
        let revision = published::revision(&self.root)?;
        let files = published::files(&self.root, &revision, &folders)?;
        Ok(OnMain { revision, files })
    }

    /// The published versions of the flow in `dir`, each with its file.
    fn published_in(&self, main: &OnMain, dir: &Path) -> Vec<(String, String)> {
        let prefix = format!("{}/", published::slashed(dir));
        main.files
            .iter()
            .filter_map(|file| {
                let name = file.strip_prefix(&prefix).filter(|n| !n.contains('/'))?;
                let read = || published::text(&self.root, &main.revision, file).ok();
                Some((self.version_of(name, &read)?, file.clone()))
            })
            .filter(|(version, _)| self.is_version(version))
            .collect()
    }

    fn has_published(&self, main: &OnMain, version: &str, file: &Path) -> bool {
        let dir = file.parent().unwrap_or(file);
        Self::is_published(
            &self.published_in(main, dir),
            version,
            &published::slashed(file),
        )
    }

    /// Whether a version is published: its file is, or another that holds it ([`legacy`]).
    fn is_published(published: &[(String, String)], version: &str, file: &str) -> bool {
        published.iter().any(|(v, f)| v == version || f == file)
    }

    pub fn list(&self) -> Result<Listing, HostError> {
        let main = self.on_main();
        let mut problems = self.strays()?;
        let mut entries: Vec<FlowEntry> = vec![];
        for found in self.scan()? {
            let folder = &self.folders[found.folder];
            if entries.last().is_some_and(|e| e.id == found.id) {
                problems.push(format!(
                    "{} is in more than one folder; a shared flow's id is used nowhere else. The one \
                     in {} is left out here",
                    found.id,
                    published::slashed(&folder.path),
                ));
                continue;
            }
            let dir = folder.path.join(&found.id);
            problems.extend(found.odd.iter().map(|name| {
                format!(
                    "{} is left out: its name has no version this editor reads",
                    published::slashed(&dir.join(name))
                )
            }));
            if found.versions.is_empty() {
                continue;
            }
            let on = main.as_ref().ok().map(|m| self.published_in(m, &dir));
            let versions: Vec<FlowVersionFile> = found
                .versions
                .into_iter()
                .map(|(version, name)| {
                    let file = published::slashed(&dir.join(&name));
                    FlowVersionFile {
                        path: text(&self.root.join(&dir).join(&name)),
                        published: on
                            .as_ref()
                            .map(|on| Self::is_published(on, &version, &file)),
                        version,
                        file,
                    }
                })
                .collect();
            let ahead = Self::ahead(on.unwrap_or_default(), &versions);
            entries.push(FlowEntry {
                id: found.id,
                folder: folder.name.map(str::to_owned),
                versions,
                ahead,
            });
        }
        if let Ok(main) = &main {
            self.add_only_published(main, &mut entries);
        }
        Ok(Listing {
            place: PlaceInfo {
                checkout: text(&self.root),
                kind: self.kind,
                folders: self
                    .folders
                    .iter()
                    .map(|f| published::slashed(&f.path))
                    .collect(),
                names: self
                    .folders
                    .iter()
                    .filter_map(|f| f.name.map(str::to_owned))
                    .collect(),
            },
            published: Published {
                known: main.is_ok(),
                revision: main.as_ref().ok().map(|m| m.revision.clone()),
                why: main.err(),
            },
            flows: entries,
            problems,
        })
    }

    /// The published versions that are not among `here`, oldest first.
    fn ahead(published: Vec<(String, String)>, here: &[FlowVersionFile]) -> Vec<String> {
        let mut out: Vec<String> = published
            .into_iter()
            .map(|(version, _)| version)
            .filter(|version| !here.iter().any(|v| v.version == *version))
            .collect();
        out.sort_by(|a, b| flows::compare_versions(a, b));
        out
    }

    /// Adds the flows that are on origin/main and not in the checkout, with no version here.
    fn add_only_published(&self, main: &OnMain, entries: &mut Vec<FlowEntry>) {
        for folder in &self.folders {
            let prefix = format!("{}/", published::slashed(&folder.path));
            let ids: BTreeSet<&str> = main
                .files
                .iter()
                .filter_map(|f| Some(f.strip_prefix(&prefix)?.split_once('/')?.0))
                .filter(|id| self.is_id(id))
                .collect();
            for id in ids {
                if entries.iter().any(|e| e.id == id) {
                    continue;
                }
                let ahead = Self::ahead(self.published_in(main, &folder.path.join(id)), &[]);
                if !ahead.is_empty() {
                    entries.push(FlowEntry {
                        id: id.to_owned(),
                        folder: folder.name.map(str::to_owned),
                        versions: vec![],
                        ahead,
                    });
                }
            }
        }
        entries.sort_by(|a, b| a.id.cmp(&b.id));
    }

    /// Checks the id and version name one folder and one file.
    fn check_names(&self, id: &str, version: &str) -> Result<(), HostError> {
        if !self.is_id(id) {
            return Err(invalid(format!("\"{id}\" is not a flow id")));
        }
        if !self.is_version(version) {
            return Err(invalid(format!(
                "\"{version}\" is not a version (major.minor.patch)"
            )));
        }
        Ok(())
    }

    /// Whether the folder has something of this id, whatever it is.
    fn has(&self, folder: &Folder, id: &str) -> bool {
        fs::symlink_metadata(self.root.join(&folder.path).join(id)).is_ok()
    }

    /// The folder of a flow: the one it is in, or for a new flow the one asked for.
    fn folder_for(&self, id: &str, asked: Option<&str>) -> Result<&Folder, HostError> {
        let wanted = match asked {
            Some(name) => Some(
                self.folders
                    .iter()
                    .find(|f| f.name == Some(name))
                    .ok_or_else(|| invalid(format!("{} flows are not in {name}", self.source)))?,
            ),
            None => None,
        };
        if let Some(there) = self.folders.iter().find(|f| self.has(f, id)) {
            if wanted.is_some_and(|w| w != there) {
                return Err(invalid(format!(
                    "{id} is already a flow in {}: its versions stay there",
                    published::slashed(&there.path)
                )));
            }
            return Ok(there);
        }
        let folder = wanted.or(self.folders.first()).ok_or_else(|| {
            HostError::new(
                ErrorKind::Missing,
                format!("flows.json names no folder for {} flows", self.source),
            )
        })?;
        let clash = self
            .others
            .iter()
            .filter(|o| folder.name == Some(SHARED) || o.name == Some(SHARED))
            .find(|o| self.has(o, id));
        match clash {
            Some(o) => Err(invalid(format!(
                "{id} is already a flow in {}, and a shared flow's id is used nowhere else",
                published::slashed(&o.path)
            ))),
            None => Ok(folder),
        }
    }

    /// Where a flow version is, or would be, from the root. Touches nothing.
    fn file(&self, id: &str, version: &str, folder: Option<&str>) -> Result<PathBuf, HostError> {
        self.check_names(id, version)?;
        let dir = self.folder_for(id, folder)?.path.join(id);
        let name = self.file_name(&self.root.join(&dir), version);
        Ok(dir.join(name))
    }

    /// Where a flow version lives (the file may not exist yet).
    pub fn path(
        &self,
        id: &str,
        version: &str,
        folder: Option<&str>,
    ) -> Result<FlowVersionFile, HostError> {
        let file = self.file(id, version, folder)?;
        let slashed = published::slashed(&file);
        let main = self.on_main().ok();
        Ok(FlowVersionFile {
            version: version.to_owned(),
            path: text(&self.root.join(&file)),
            published: main.map(|m| self.has_published(&m, version, &file)),
            file: slashed,
        })
    }

    /// A flow version's text, exactly as stored.
    pub fn read(&self, id: &str, version: &str) -> Result<String, HostError> {
        flows::read_file(&self.root, &self.file(id, version, None)?)
    }

    /// A published version's text at `revision`, the commit a listing named.
    pub fn read_published(
        &self,
        id: &str,
        version: &str,
        revision: &str,
    ) -> Result<String, HostError> {
        self.check_names(id, version)?;
        if !published::is_revision(revision) {
            return Err(invalid(format!("\"{revision}\" is not a commit")));
        }
        let unknown = |why: String| {
            HostError::new(
                ErrorKind::PublishedUnknown,
                format!("the published {id} {version} cannot be read: {why}"),
            )
        };
        // In the folder the flow is in here, or else in the one it was published in.
        let here = self.folders.iter().find(|f| self.has(f, id));
        let dirs: Vec<PathBuf> = match here {
            Some(f) => vec![f.path.join(id)],
            None => self.folders.iter().map(|f| f.path.join(id)).collect(),
        };
        for dir in dirs {
            let main = OnMain {
                files: published::files(&self.root, revision, &[&dir]).map_err(unknown)?,
                revision: revision.to_owned(),
            };
            let found = self.published_in(&main, &dir);
            if let Some((_, file)) = found.iter().find(|(v, _)| v == version) {
                return published::text(&self.root, revision, file).map_err(unknown);
            }
        }
        Err(HostError::new(
            ErrorKind::Missing,
            format!("{id} {version} is not published"),
        ))
    }

    /// Refuses when `opened` is in another checkout now, or is another file of it: `flows.json`
    /// may have changed since. `folder` is the one a new flow was to be made in.
    pub fn still_has(&self, opened: &Opened, folder: Option<&str>) -> Result<(), HostError> {
        let changed = |message: String| HostError::new(ErrorKind::CheckoutChanged, message);
        if text(&self.root) != opened.checkout {
            return Err(changed(format!(
                "the flows are now in {}, and this was opened from {}",
                self.root.display(),
                opened.checkout
            )));
        }
        let now = self
            .file(&opened.id, &opened.version, folder)
            .map_err(|e| changed(e.message))?;
        let now = published::slashed(&now);
        if now != opened.file {
            return Err(changed(format!(
                "{} {} is now {now}, and this was opened as {}",
                opened.id, opened.version, opened.file
            )));
        }
        Ok(())
    }

    /// Refuses to write a version that is published. While it is unknown what is published, a
    /// file is replaced only when the owner, told so, asks.
    fn may_write(&self, main: &Result<OnMain, String>, w: &Writing) -> Result<(), HostError> {
        let Writing { id, version, .. } = w;
        match main {
            Ok(m) if self.has_published(m, version, &w.file) => Err(HostError::new(
                ErrorKind::Published,
                format!("{id} {version} is published: it never changes. Make a new version"),
            )),
            Err(why) if w.mode == WriteMode::Replace => Err(HostError::new(
                ErrorKind::PublishedUnknown,
                format!("whether {id} {version} is published is unknown: {why}"),
            )),
            _ => Ok(()),
        }
    }

    /// Writes a flow version's text, byte for byte, when [`Self::may_write`] lets it. That is
    /// asked again just before the file changes, for a fetch may have come in between. With
    /// `seen`, it is refused unless the flow's folder is still as it was then. A file is replaced
    /// only while it has the text `base`, which the page read just before: nothing else is ever
    /// written over. All of that is asked under the lock of the writes, right before the file
    /// takes its place.
    #[allow(clippy::too_many_arguments)]
    pub fn write_over(
        &self,
        id: &str,
        version: &str,
        text: &str,
        mode: WriteMode,
        folder: Option<&str>,
        seen: Option<&Seen>,
        base: Option<&str>,
    ) -> Result<FlowVersionFile, HostError> {
        self.write_while(id, version, text, mode, folder, seen, base, &|| {})
    }

    /// The same for a new file, which has no text to replace.
    pub fn write(
        &self,
        id: &str,
        version: &str,
        text: &str,
        mode: WriteMode,
        folder: Option<&str>,
    ) -> Result<FlowVersionFile, HostError> {
        self.write_while(id, version, text, mode, folder, None, None, &|| {})
    }

    /// Refuses when the flow's folder is not as it was `seen`. The file that is `replaced` must have
    /// been read: what is written over is only ever the text that was seen.
    fn is_as_seen(&self, id: &str, seen: &Seen, replaced: Option<&str>) -> Result<(), HostError> {
        let dir = match self.folders.iter().find(|f| self.has(f, id)) {
            Some(f) => f.path.join(id),
            None => PathBuf::new(),
        };
        let now = if dir.as_os_str().is_empty() {
            vec![]
        } else {
            self.versions_in(&flows::folder_inside(&self.root, &dir, false)?)?
                .0
        };
        let same = |(_, name): &(String, String)| {
            let path = dir.join(name);
            let file = published::slashed(&path);
            let was = seen.files.iter().find(|f| f.file == file);
            was.is_some_and(|f| match &f.text {
                Some(text) => flows::read_file(&self.root, &path).is_ok_and(|t| t == *text),
                None => replaced != Some(&*file),
            })
        };
        if now.len() == seen.files.len()
            && now.iter().all(same)
            && published::revision(&self.root).ok() == seen.revision
        {
            return Ok(());
        }
        Err(HostError::new(
            ErrorKind::FolderChanged,
            format!("the files of {id} changed while it was saved"),
        ))
    }

    /// `meanwhile` is for the tests: it runs between the first question and the last.
    #[allow(clippy::too_many_arguments)]
    fn write_while(
        &self,
        id: &str,
        version: &str,
        text: &str,
        mode: WriteMode,
        folder: Option<&str>,
        seen: Option<&Seen>,
        base: Option<&str>,
        meanwhile: &dyn Fn(),
    ) -> Result<FlowVersionFile, HostError> {
        // One at a time: what one write finds in the folder stays true until it has written. Across
        // editors too: see `flows::write_file`.
        static WRITING: Mutex<()> = Mutex::new(());
        let _one = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
        let w = Writing {
            id,
            version,
            file: self.file(id, version, folder)?,
            mode,
        };
        let first = self.on_main();
        self.may_write(&first, &w)?;
        let replaced = (mode != WriteMode::Create).then(|| published::slashed(&w.file));
        let path = flows::write_file(&self.root, &w.file, text, mode, &|| {
            meanwhile();
            seen.map_or(Ok(()), |s| self.is_as_seen(id, s, replaced.as_deref()))?;
            let now = published::revision(&self.root).ok();
            if now.is_none() || now.as_ref() != first.as_ref().ok().map(|m| &m.revision) {
                self.may_write(&self.on_main(), &w)?;
            }
            // Last: what is replaced has the very text that was read.
            if replaced.is_none() {
                return Ok(());
            }
            let Some(base) = base else {
                return Err(HostError::new(
                    ErrorKind::Invalid,
                    format!("{id} {version} is replaced only while it has the text that was read"),
                ));
            };
            if flows::read_file(&self.root, &w.file).ok().as_deref() != Some(base) {
                return Err(HostError::new(
                    ErrorKind::FolderChanged,
                    format!("{id} {version} changed while it was saved"),
                ));
            }
            Ok(())
        })?;
        Ok(FlowVersionFile {
            version: version.to_owned(),
            path: self::text(&path),
            file: published::slashed(&w.file),
            published: first.is_ok().then_some(false),
        })
    }
}

/// What is being written.
struct Writing<'a> {
    id: &'a str,
    version: &'a str,
    /// From the root.
    file: PathBuf,
    mode: WriteMode,
}

/// A path as the page knows it.
fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    /// A git checkout with one pack that is not published, in a folder removed when dropped.
    struct Checkout(PathBuf);
    impl Checkout {
        fn new(name: &str) -> Self {
            let root =
                std::env::temp_dir().join(format!("flow-editor-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(root.join("lite").join("sample-pack")).unwrap();
            let c = Checkout(fs::canonicalize(&root).unwrap());
            let layout = r#"{"layout_version": 1, "sources": {"lite": {"path": "lite"}}}"#;
            fs::write(c.0.join("flows.json"), layout).unwrap();
            c.git(&["init", "-q"]);
            c.git(&["add", "flows.json"]);
            c.git(&["commit", "-q", "-m", "x"]);
            c.fetch();
            fs::write(c.pack("1.0.0"), "theirs").unwrap();
            c.commit();
            c
        }
        fn pack(&self, version: &str) -> PathBuf {
            let dir = self.0.join("lite").join("sample-pack");
            dir.join(format!("{version}.json"))
        }
        fn git(&self, args: &[&str]) -> String {
            let out = Command::new("git")
                .args(["-c", "user.name=t", "-c", "user.email=t@example.invalid"])
                .args(["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false"])
                .args(args)
                .current_dir(self.0.to_string_lossy().trim_start_matches(r"\\?\"))
                .output()
                .unwrap();
            let said = String::from_utf8_lossy(&out.stderr);
            assert!(out.status.success(), "git {args:?}: {said}");
            String::from_utf8(out.stdout).unwrap()
        }
        fn commit(&self) {
            self.git(&["add", "-A"]);
            self.git(&["commit", "-q", "-m", "x"]);
        }
        fn fetch(&self) {
            self.git(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
        }
        /// The files of the pack's folder.
        fn names(&self) -> Vec<String> {
            let mut names: Vec<_> = fs::read_dir(self.0.join("lite").join("sample-pack"))
                .unwrap()
                .map(|e| e.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        }
        /// What git says is not committed.
        fn status(&self) -> String {
            self.git(&["status", "--porcelain", "--untracked-files=all"])
        }
        fn temporary(&self) -> usize {
            let left = fs::read_dir(self.0.join(".flow-editor")).unwrap();
            // Besides what keeps git out of it, and the lock of the writes.
            let kept = |e: &fs::DirEntry| {
                ![".gitignore", "write.lock"].contains(&&*e.file_name().to_string_lossy())
            };
            left.filter(|e| kept(e.as_ref().unwrap())).count()
        }
        fn write(
            &self,
            version: &str,
            mode: WriteMode,
            meanwhile: &dyn Fn(),
        ) -> Result<FlowVersionFile, HostError> {
            self.write_as_read(version, mode, None, meanwhile)
        }
        fn write_as_read(
            &self,
            version: &str,
            mode: WriteMode,
            seen: Option<&Seen>,
            meanwhile: &dyn Fn(),
        ) -> Result<FlowVersionFile, HostError> {
            // What it replaces is what is there now, as the page reads it just before.
            let base = fs::read_to_string(self.pack(version)).ok();
            let base = base.filter(|_| mode != WriteMode::Create);
            self.write_over(version, mode, seen, base.as_deref(), meanwhile)
        }
        fn write_over(
            &self,
            version: &str,
            mode: WriteMode,
            seen: Option<&Seen>,
            base: Option<&str>,
            meanwhile: &dyn Fn(),
        ) -> Result<FlowVersionFile, HostError> {
            let place = of("lite", Some(&self.0), None).unwrap();
            let file = "sample-pack";
            place.write_while(file, version, "mine", mode, None, seen, base, meanwhile)
        }
        /// The pack's folder as the page read it, with the text of each file that is not published.
        fn seen(&self) -> Seen {
            let file = |name: String| SeenFile {
                text: (name != "1.0.0.json")
                    .then(|| fs::read_to_string(self.pack(&name[..name.len() - 5])).unwrap()),
                file: format!("lite/sample-pack/{name}"),
            };
            Seen {
                revision: published::revision(&self.0).ok(),
                files: self.names().into_iter().map(file).collect(),
            }
        }
    }
    impl Drop for Checkout {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// origin/main moves after the question whether the version is published, and before the file
    /// is replaced: the file stays, and so does nothing else.
    #[test]
    fn asks_again_just_before_it_replaces_a_file() {
        let c = Checkout::new("recheck");
        // Nothing came in between.
        c.write("1.1.0", WriteMode::Create, &|| {}).unwrap();
        let e = c
            .write("1.0.0", WriteMode::Replace, &|| c.fetch())
            .unwrap_err();
        assert_eq!(e.kind, ErrorKind::Published, "{e}");
        assert_eq!(fs::read_to_string(c.pack("1.0.0")).unwrap(), "theirs");
        // Nor is a file left behind.
        assert_eq!(c.names(), ["1.0.0.json", "1.1.0.json"]);

        // The same for a file that is made.
        c.commit();
        fs::remove_file(c.pack("1.1.0")).unwrap();
        let e = c
            .write("1.1.0", WriteMode::Create, &|| c.fetch())
            .unwrap_err();
        assert_eq!(e.kind, ErrorKind::Published, "{e}");
        assert_eq!(c.names(), ["1.0.0.json"]);

        // Or when git stops answering in between.
        let gone = || {
            c.git(&["update-ref", "-d", "refs/remotes/origin/main"]);
        };
        fs::write(c.pack("1.2.0"), "theirs").unwrap();
        let e = c.write("1.2.0", WriteMode::Replace, &gone).unwrap_err();
        assert_eq!(e.kind, ErrorKind::PublishedUnknown, "{e}");
        assert_eq!(c.temporary(), 0);
    }

    /// The page counted a new version among the files it read: one that came in since, at whatever
    /// moment, makes the count wrong, and nothing is written.
    #[test]
    fn writes_only_into_a_folder_that_is_as_it_was_read() {
        let c = Checkout::new("seen");
        fs::write(c.pack("1.1.0"), "draft").unwrap();
        let seen = c.seen();
        let refused = |meanwhile: &dyn Fn(), version: &str, mode| {
            let e = c.write_as_read(version, mode, Some(&seen), meanwhile);
            assert_eq!(e.unwrap_err().kind, ErrorKind::FolderChanged);
            assert_eq!(c.temporary(), 0);
        };
        let theirs = || fs::write(c.pack("1.1.1"), "theirs").unwrap();
        refused(&theirs, "1.2.0", WriteMode::Create);
        assert_eq!(c.names(), ["1.0.0.json", "1.1.0.json", "1.1.1.json"]);
        refused(&|| {}, "1.1.0", WriteMode::Replace);
        fs::remove_file(c.pack("1.1.1")).unwrap();

        // Another text of a file that was read, or no file.
        let changed = || fs::write(c.pack("1.1.0"), "other").unwrap();
        refused(&changed, "1.1.0", WriteMode::Replace);
        assert_eq!(fs::read_to_string(c.pack("1.1.0")).unwrap(), "other");
        let gone = || fs::remove_file(c.pack("1.1.0")).unwrap();
        refused(&gone, "1.2.0", WriteMode::Create);

        // Or something else was published.
        fs::write(c.pack("1.1.0"), "draft").unwrap();
        c.git(&["commit", "-q", "--allow-empty", "-m", "x"]);
        refused(&|| c.fetch(), "1.2.0", WriteMode::Create);

        let seen = c.seen();
        c.write_as_read("1.2.0", WriteMode::Create, Some(&seen), &|| {})
            .unwrap();
        assert_eq!(c.names(), ["1.0.0.json", "1.1.0.json", "1.2.0.json"]);
    }

    /// A text that was not read is no text that is the same: the file it is of is not replaced.
    #[test]
    fn replaces_only_a_file_whose_text_was_read() {
        let c = Checkout::new("unread");
        fs::write(c.pack("1.1.0"), "draft").unwrap();
        let mut seen = c.seen();
        for f in &mut seen.files {
            if f.file.ends_with("1.1.0.json") {
                f.text = None;
            }
        }
        let changed = || fs::write(c.pack("1.1.0"), "other").unwrap();
        let e = c.write_as_read("1.1.0", WriteMode::Replace, Some(&seen), &changed);
        assert_eq!(e.unwrap_err().kind, ErrorKind::FolderChanged);
        assert_eq!(fs::read_to_string(c.pack("1.1.0")).unwrap(), "other");
    }

    /// What is replaced is only ever the text that was read just before, whatever else was read:
    /// that is asked under the lock, right before the file takes its place.
    #[test]
    fn replaces_a_file_only_while_it_has_the_text_that_was_read_last() {
        let c = Checkout::new("base");
        fs::write(c.pack("1.1.0"), "draft").unwrap();
        let now = || fs::read_to_string(c.pack("1.1.0")).unwrap();
        for mode in [WriteMode::Replace, WriteMode::ReplaceUnchecked] {
            let changed = || fs::write(c.pack("1.1.0"), "other").unwrap();
            let e = c.write_over("1.1.0", mode, None, Some("draft"), &changed);
            assert_eq!(e.unwrap_err().kind, ErrorKind::FolderChanged);
            assert_eq!(now(), "other");
            // Nor is anything replaced that was not read.
            assert!(c.write_over("1.1.0", mode, None, None, &|| {}).is_err());
            assert_eq!(now(), "other");
            fs::write(c.pack("1.1.0"), "draft").unwrap();
        }
        c.write_over("1.1.0", WriteMode::Replace, None, Some("draft"), &|| {})
            .unwrap();
        assert_eq!(now(), "mine");
    }

    /// Another editor's save waits for this one's to end, from the last question to the file in
    /// its place: what one finds stays true until it has written.
    #[test]
    fn saves_one_at_a_time_also_across_editors() {
        let c = Checkout::new("across");
        fs::write(c.pack("1.1.0"), "draft").unwrap();
        let aside = c.0.join(".flow-editor");
        fs::create_dir_all(&aside).unwrap();
        let held = fs::File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(aside.join("write.lock"))
            .unwrap();
        held.lock().unwrap();
        let seen = c.seen();
        std::thread::scope(|s| {
            let writing =
                s.spawn(|| c.write_as_read("1.1.0", WriteMode::Replace, Some(&seen), &|| {}));
            // Long enough for a save of its own, which this is not.
            let until = std::time::Instant::now() + std::time::Duration::from_secs(3);
            while !writing.is_finished() && std::time::Instant::now() < until {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            assert!(!writing.is_finished(), "it did not wait");
            assert_eq!(fs::read_to_string(c.pack("1.1.0")).unwrap(), "draft");
            held.unlock().unwrap();
            writing.join().unwrap().unwrap();
        });
        assert_eq!(fs::read_to_string(c.pack("1.1.0")).unwrap(), "mine");
    }

    /// Anything but a version in a pack's folder fails every later check of the packs.
    #[test]
    fn writes_aside_where_no_check_looks_and_git_adds_nothing() {
        let c = Checkout::new("aside");
        for (version, mode) in [("1.0.0", WriteMode::Replace), ("1.1.0", WriteMode::Create)] {
            let (names, status) = (c.names(), c.status());
            let same = || {
                assert_eq!(c.temporary(), 1);
                assert_eq!(c.names(), names, "{version}");
                assert_eq!(c.status(), status, "{version}");
            };
            c.write(version, mode, &same).unwrap();
            assert_eq!(fs::read_to_string(c.pack(version)).unwrap(), "mine");
        }
        assert_eq!(c.names(), ["1.0.0.json", "1.1.0.json"]);
        assert_eq!(c.temporary(), 0);
        c.git(&["add", "-A"]);
        assert!(!c.status().contains(".flow-editor"), "{}", c.status());
    }

    /// Whatever `.flow-editor` says already, also when git was told to take everything in it.
    #[test]
    fn git_adds_nothing_of_a_save_whatever_was_in_the_folder_for_it() {
        for (n, there) in ["", "# mine\n", "*\n!*\n", "!*.tmp\n"].iter().enumerate() {
            let c = Checkout::new(&format!("ignore-{n}"));
            let aside = c.0.join(".flow-editor");
            fs::create_dir(&aside).unwrap();
            fs::write(aside.join(".gitignore"), there).unwrap();
            let add = || {
                assert_eq!(c.temporary(), 1);
                c.git(&["add", "-A"]);
                let staged = c.git(&["diff", "--cached", "--name-only"]);
                assert!(!staged.contains(".flow-editor"), "{there:?}: {staged}");
            };
            c.write("1.1.0", WriteMode::Create, &add).unwrap();
            assert_eq!(c.temporary(), 0);
        }
        // Nor is anything written when it cannot be made sure of.
        let c = Checkout::new("ignore-folder");
        fs::create_dir_all(c.0.join(".flow-editor/.gitignore/x")).unwrap();
        assert!(c.write("1.1.0", WriteMode::Create, &|| {}).is_err());
        assert_eq!((c.names(), c.temporary()), (vec!["1.0.0.json".into()], 0));
    }

    #[test]
    fn a_save_deletes_no_file_it_did_not_make() {
        let c = Checkout::new("theirs");
        let aside = c.0.join(".flow-editor");
        fs::create_dir(&aside).unwrap();
        // The names that earlier editors gave.
        let pid = std::process::id();
        let theirs: Vec<_> = (0..64)
            .map(|n| aside.join(format!("{pid}-{n}.tmp")))
            .collect();
        for file in &theirs {
            fs::write(file, "theirs").unwrap();
        }
        c.write("1.0.0", WriteMode::Replace, &|| {}).unwrap();
        for file in &theirs {
            assert_eq!(fs::read_to_string(file).unwrap(), "theirs");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_save_lets_nobody_else_read_more_than_before() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
        let c = Checkout::new("modes");
        let (file, aside) = (c.pack("1.0.0"), c.0.join(".flow-editor"));
        let set =
            |p: &Path, mode| fs::set_permissions(p, fs::Permissions::from_mode(mode)).unwrap();
        // One that was made with a wider mode before.
        fs::create_dir(&aside).unwrap();
        set(&aside, 0o755);
        let private = || {
            assert_eq!(mode(&aside), 0o700);
            for e in fs::read_dir(&aside).unwrap() {
                let path = e.unwrap().path();
                if path.file_name().unwrap() != ".gitignore" {
                    assert_eq!(mode(&path), 0o600, "{}", path.display());
                }
            }
        };
        for kept in [0o600, 0o640, 0o664] {
            set(&file, kept);
            c.write("1.0.0", WriteMode::Replace, &private).unwrap();
            assert_eq!(mode(&file), kept);
        }
        // A new one is as any program makes it here.
        fs::write(c.0.join("usual"), "").unwrap();
        c.write("1.1.0", WriteMode::Create, &private).unwrap();
        assert_eq!(mode(&c.pack("1.1.0")), mode(&c.0.join("usual")));
    }

    #[test]
    fn a_failed_write_leaves_nothing_in_the_folder() {
        let c = Checkout::new("failed");
        // A folder took the file's place, so the last step fails.
        let file = c.pack("1.0.0");
        let blocked = || {
            fs::remove_file(&file).unwrap();
            fs::create_dir_all(file.join("x")).unwrap();
        };
        assert!(c.write("1.0.0", WriteMode::Replace, &blocked).is_err());
        assert_eq!((c.names(), c.temporary()), (vec!["1.0.0.json".into()], 0));
        assert!(file.join("x").is_dir());

        // Another program made the file first: it stays.
        let theirs = || fs::write(c.pack("1.1.0"), "theirs").unwrap();
        let e = c.write("1.1.0", WriteMode::Create, &theirs).unwrap_err();
        assert_eq!(e.kind, ErrorKind::Exists, "{e}");
        assert_eq!(fs::read_to_string(c.pack("1.1.0")).unwrap(), "theirs");
        assert_eq!(c.temporary(), 0);

        // A refused new pack leaves no folder of its own either.
        let place = of("lite", Some(&c.0), None).unwrap();
        fs::create_dir_all(c.0.join("lite").join("other-pack")).unwrap();
        fs::write(c.0.join("lite/other-pack/1.0.0.json"), "theirs").unwrap();
        c.commit();
        fs::remove_dir_all(c.0.join("lite").join("other-pack")).unwrap();
        let fetch = || c.fetch();
        let create = WriteMode::Create;
        let e = place.write_while("other-pack", "1.0.0", "x", create, None, None, None, &fetch);
        assert_eq!(e.unwrap_err().kind, ErrorKind::Published);
        assert!(!c.0.join("lite").join("other-pack").exists());
    }

    #[test]
    fn a_crash_in_the_middle_leaves_nothing_in_the_folder() {
        let c = Checkout::new("crash");
        for (version, mode) in [("1.0.0", WriteMode::Replace), ("1.1.0", WriteMode::Create)] {
            let status = c.status();
            let crash = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let _ = c.write(version, mode, &|| panic!("a crash, on purpose"));
            }));
            assert!(crash.is_err());
            assert_eq!(c.names(), ["1.0.0.json"]);
            assert_eq!(c.status(), status);
        }
        // What it left is in nobody's way.
        c.write("1.0.0", WriteMode::Replace, &|| {}).unwrap();
        assert_eq!(fs::read_to_string(c.pack("1.0.0")).unwrap(), "mine");
    }
}
