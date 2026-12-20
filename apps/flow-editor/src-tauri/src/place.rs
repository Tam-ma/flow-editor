//! Where a source's flows are: its folders in the flows checkout, or its old one in a product's.
//! Every read and write of a definition goes through here, and stays in those folders.

use crate::flows::{self, ErrorKind, HostError, WriteMode};
use crate::layout::{is_flow_id, Layout};
use crate::{legacy, published};
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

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
    /// On the checkout's origin/main; none when that is unknown.
    pub published: Option<bool>,
}

/// A flow with every version kept, oldest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FlowEntry {
    pub id: String,
    /// The folder of `flows.json` it is in; none in an old folder.
    pub folder: Option<String>,
    pub versions: Vec<FlowVersionFile>,
    /// Versions on origin/main that the checkout does not have.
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

/// A flow found in a folder: its version files, as version and file name.
struct Found {
    id: String,
    folder: usize,
    versions: Vec<(String, String)>,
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
                if self.kind == Kind::Flows && !is_flow_id(&id) {
                    continue;
                }
                let versions = self.versions_in(&entry.path())?;
                if !versions.is_empty() {
                    out.push(Found {
                        id,
                        folder,
                        versions,
                    });
                }
            }
        }
        out.sort_by(|a, b| a.id.cmp(&b.id).then(a.folder.cmp(&b.folder)));
        Ok(out)
    }

    fn versions_in(&self, dir: &Path) -> Result<Vec<(String, String)>, HostError> {
        let io = |e| flows::io_error(e, dir);
        let mut out = vec![];
        for file in fs::read_dir(dir).map_err(io)? {
            let file = file.map_err(io)?;
            if !file.file_type().map_err(io)?.is_file() {
                continue;
            }
            let Some(name) = file.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if let Some(version) = self.version_of(dir, &name) {
                out.push((version, name));
            }
        }
        out.sort_by(|a, b| flows::compare_versions(&a.0, &b.0));
        Ok(out)
    }

    /// The version a file of a flow's folder holds, by its name.
    fn version_of(&self, dir: &Path, name: &str) -> Option<String> {
        if self.kind == Kind::Old {
            return legacy::version_of(&self.source, dir, name);
        }
        name.strip_suffix(".json")
            .filter(|v| flows::semver(v).is_some())
            .map(str::to_owned)
    }

    fn file_name(&self, dir: &Path, version: &str) -> String {
        if self.kind == Kind::Old {
            return legacy::file_name(&self.source, dir, version);
        }
        format!("{version}.json")
    }

    /// What is on the checkout's origin/main, or why that is unknown.
    fn published(&self) -> Result<HashSet<String>, String> {
        let folders: Vec<&Path> = self.folders.iter().map(|f| f.path.as_path()).collect();
        published::files(&self.root, &folders)
    }

    pub fn list(&self) -> Result<Listing, HostError> {
        let published = self.published();
        let mut problems = vec![];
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
            let versions: Vec<FlowVersionFile> = found
                .versions
                .into_iter()
                .map(|(version, name)| {
                    let file = published::slashed(&dir.join(&name));
                    FlowVersionFile {
                        version,
                        path: text(&self.root.join(&dir).join(&name)),
                        published: published.as_ref().ok().map(|p| p.contains(&file)),
                        file,
                    }
                })
                .collect();
            let ahead = match &published {
                Ok(p) => self.ahead(p, &dir, &versions),
                Err(_) => vec![],
            };
            entries.push(FlowEntry {
                id: found.id,
                folder: folder.name.map(str::to_owned),
                versions,
                ahead,
            });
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
                known: published.is_ok(),
                why: published.err(),
            },
            flows: entries,
            problems,
        })
    }

    /// The versions on origin/main of the flow in `dir` that are not among `here`.
    fn ahead(
        &self,
        published: &HashSet<String>,
        dir: &Path,
        here: &[FlowVersionFile],
    ) -> Vec<String> {
        let prefix = format!("{}/", published::slashed(dir));
        let mut out: Vec<String> = published
            .iter()
            .filter(|f| !here.iter().any(|v| v.file == **f))
            .filter_map(|f| f.strip_prefix(&prefix))
            .filter_map(|name| self.version_of(&self.root.join(dir), name))
            .filter(|v| flows::semver(v).is_some())
            .collect();
        out.sort_by(|a, b| flows::compare_versions(a, b));
        out
    }

    /// Checks the id and version name one folder and one file.
    fn check_names(&self, id: &str, version: &str) -> Result<(), HostError> {
        let id_ok = match self.kind {
            Kind::Flows => is_flow_id(id),
            Kind::Old => flows::plain_segment(id),
        };
        if !id_ok {
            return Err(invalid(format!("\"{id}\" is not a flow id")));
        }
        if flows::semver(version).is_none() {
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
        Ok(FlowVersionFile {
            version: version.to_owned(),
            path: text(&self.root.join(&file)),
            published: self.published().ok().map(|p| p.contains(&slashed)),
            file: slashed,
        })
    }

    /// A flow version's text, exactly as stored.
    pub fn read(&self, id: &str, version: &str) -> Result<String, HostError> {
        flows::read_file(&self.root, &self.file(id, version, None)?)
    }

    /// Writes a flow version's text, byte for byte. A published version is never written; while
    /// it is unknown what is published, a file is replaced only when the owner, told so, asks.
    pub fn write(
        &self,
        id: &str,
        version: &str,
        text: &str,
        mode: WriteMode,
        folder: Option<&str>,
    ) -> Result<PathBuf, HostError> {
        let file = self.file(id, version, folder)?;
        match self.published() {
            Ok(p) if p.contains(&published::slashed(&file)) => {
                return Err(HostError::new(
                    ErrorKind::Published,
                    format!("{id} {version} is published: it never changes. Make a new version"),
                ));
            }
            Err(why) if mode == WriteMode::Replace => {
                return Err(HostError::new(
                    ErrorKind::PublishedUnknown,
                    format!("whether {id} {version} is published is unknown: {why}"),
                ));
            }
            _ => {}
        }
        flows::write_file(&self.root, &file, text, mode)
    }
}

/// A path as the page knows it.
fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}
