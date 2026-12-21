//! The flows checkout's `flows.json`: which folder holds each source's flows.

use crate::flows::{no_link, read_small, ErrorKind, HostError};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

pub const FILE: &str = "flows.json";

/// The `layout_version` this editor reads.
const VERSION: u64 = 1;

/// The folders of `flows.json` this editor knows.
const FOLDERS: [&str; 4] = ["shared", "local", "brain", "lite"];

/// A flows checkout: its root, canonical, and the folder of each source's flows under it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Layout {
    pub root: PathBuf,
    folders: BTreeMap<&'static str, PathBuf>,
}

fn refuse(root: &Path, why: impl std::fmt::Display) -> HostError {
    HostError::new(
        ErrorKind::NotACheckout,
        format!("{} is not a flows folder: {why}", root.display()),
    )
}

impl Layout {
    /// The flows checkout at `folder`, read from its `flows.json` as it is now.
    pub fn open(folder: &Path) -> Result<Layout, HostError> {
        let root = fs::canonicalize(folder)
            .ok()
            .filter(|p| p.is_dir())
            .ok_or_else(|| {
                HostError::new(
                    ErrorKind::NotACheckout,
                    format!("{} is not a folder", folder.display()),
                )
            })?;
        let file = root.join(FILE);
        if fs::symlink_metadata(&file).is_err() {
            return Err(refuse(&root, "it has no flows.json"));
        }
        let text = no_link(&root, &file)
            .and_then(|f| read_small(&f, Path::new(FILE)))
            .map_err(|e| refuse(&root, e))?;
        let json: Value = serde_json::from_str(&text)
            .map_err(|e| refuse(&root, format!("its flows.json is not JSON ({e})")))?;
        Ok(Layout {
            folders: folders(&root, &json)?,
            root,
        })
    }

    /// A source's folder under the root, when `flows.json` names one.
    pub fn folder(&self, name: &str) -> Option<(&'static str, &Path)> {
        self.folders
            .get_key_value(name)
            .map(|(k, p)| (*k, p.as_path()))
    }

    /// Every folder `flows.json` names that this editor knows.
    pub fn folders(&self) -> impl Iterator<Item = (&'static str, &Path)> {
        self.folders.iter().map(|(k, p)| (*k, p.as_path()))
    }
}

fn folders(root: &Path, json: &Value) -> Result<BTreeMap<&'static str, PathBuf>, HostError> {
    let version = json.get("layout_version").unwrap_or(&Value::Null);
    if version.as_u64() != Some(VERSION) {
        let says = if version.is_null() {
            "none".to_owned()
        } else {
            version.to_string()
        };
        return Err(HostError::new(
            ErrorKind::NotACheckout,
            format!(
                "{} has a flows.json this editor cannot read: its layout_version is {says}, and \
                 the editor knows {VERSION}. If it is newer, update the editor",
                root.display()
            ),
        ));
    }
    let sources = json
        .get("sources")
        .and_then(Value::as_object)
        .ok_or_else(|| refuse(root, "its flows.json names no sources"))?;
    let mut out = BTreeMap::new();
    for name in FOLDERS {
        let Some(source) = sources.get(name) else {
            continue;
        };
        let path = source
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| refuse(root, format!("its flows.json names no folder for {name}")))?;
        out.insert(name, inner(name, path)?);
    }
    // One folder under another would list a flow twice, and give it two owners.
    let lower = |p: &Path| PathBuf::from(p.to_string_lossy().to_lowercase());
    for (a, pa) in &out {
        for (b, pb) in &out {
            if a != b && lower(pa).starts_with(lower(pb)) {
                return Err(refuse(
                    root,
                    format!("its flows.json puts {a} and {b} in the same folder"),
                ));
            }
        }
    }
    Ok(out)
}

/// The path of a source's folder: names under the root and nothing else, on every system.
fn inner(source: &str, path: &str) -> Result<PathBuf, HostError> {
    if path.split('/').all(is_folder_name) {
        return Ok(path.split('/').collect());
    }
    Err(HostError::new(
        ErrorKind::Outside,
        format!("flows.json puts {source} in {path:?}, which is not a folder inside the flows folder"),
    ))
}

fn is_folder_name(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with(['.', '-'])
        && !s.ends_with('.')
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
        && !reserved(s)
}

/// A name Windows keeps for a device, with any extension.
fn reserved(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || ((stem.starts_with("com") || stem.starts_with("lpt"))
            && stem.len() == 4
            && stem.ends_with(|c: char| c.is_ascii_digit()))
}

/// A flow id: lower-case words joined by single `.`, `_` or `-`, and a folder every system takes.
pub fn is_flow_id(s: &str) -> bool {
    s.split(['.', '_', '-']).all(|word| {
        !word.is_empty()
            && word
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
    }) && !reserved(s)
}

/// An id of a Desktop flow. Its schema's own pattern, `^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$`, also
/// takes `--` and a `-` at the end of a word. One with no dot, which Desktop does not load, is still
/// read, so that the editor can say so.
pub fn is_desktop_id(s: &str) -> bool {
    let of_schema = s.contains('.')
        && s.split('.').all(|word| {
            word.starts_with(|c: char| c.is_ascii_lowercase())
                && word
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        })
        && !reserved(s);
    of_schema || is_flow_id(s)
}

/// A flow id of a folder of the flows checkout: Desktop's are in `local` and `shared`.
pub fn is_id_in(folder: &str, id: &str) -> bool {
    match folder {
        "local" | "shared" => is_desktop_id(id),
        _ => is_flow_id(id),
    }
}
