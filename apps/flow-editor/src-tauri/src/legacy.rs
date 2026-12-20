//! The folders where each product's repository kept its flows before they had their own. A source
//! uses its old folder only while the flows checkout has no flows for it. When every source's
//! flows have moved, this file goes, with the places that name it.

use crate::flows;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

/// A source's old folder in its product checkout.
pub fn folder(source: &str) -> Option<PathBuf> {
    match source {
        "desktop" => Some(["crates", "tamma-workflows", "flows"].iter().collect()),
        "lite" => Some(["crates", "tamma-brain-core", "packs"].iter().collect()),
        _ => None,
    }
}

/// The version a file in a flow's old folder holds, or means to (see [`is_version`]); none for a
/// file that is not a definition. `read` gives the file's text: the first packs carry their
/// version only inside.
pub fn version_of(source: &str, name: &str, read: &dyn Fn() -> Option<String>) -> Option<String> {
    let stem = name.strip_suffix(".json")?;
    if source != "lite" {
        let other = name.ends_with(".schema.json") || name.starts_with("flow-catalog");
        return (!other).then(|| stem.to_owned());
    }
    if stem == "pack" {
        let json: Value = serde_json::from_str(&read()?).ok()?;
        return Some(json.get("version")?.as_str()?.to_owned());
    }
    Some(stem.strip_prefix("pack-")?.to_owned())
}

/// Whether the source reads `version`: Lite takes pre-releases too.
pub fn is_version(source: &str, version: &str) -> bool {
    if source == "lite" {
        flows::semver_or_pre(version).is_some()
    } else {
        flows::semver(version).is_some()
    }
}

/// The name of the file a version has, or would get, in a flow's old folder.
pub fn file_name(source: &str, dir: &Path, version: &str) -> String {
    if source != "lite" {
        return format!("{version}.json");
    }
    let first = dir.join("pack.json");
    let read = || flows::read_small(&first, &first).ok();
    if fs::symlink_metadata(&first).is_ok()
        && version_of(source, "pack.json", &read).as_deref() == Some(version)
    {
        "pack.json".to_owned()
    } else {
        format!("pack-{version}.json")
    }
}
