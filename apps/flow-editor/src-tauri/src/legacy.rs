//! The folders where each product's repository kept its flows before they had their own. A source
//! uses its old folder only while the flows checkout has no flows for it. When every source's
//! flows have moved, this file goes, with the places that name it.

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

/// The version a file in a flow's old folder holds; none for a file that is not a definition.
pub fn version_of(source: &str, dir: &Path, name: &str) -> Option<String> {
    let stem = name.strip_suffix(".json")?;
    if source != "lite" {
        let other = name.ends_with(".schema.json") || name.starts_with("flow-catalog");
        return (!other).then(|| stem.to_owned());
    }
    if stem == "pack" {
        // The first packs carry their version only inside.
        let file = dir.join(name);
        let text = crate::flows::read_small(&file, &file).ok()?;
        let json: Value = serde_json::from_str(&text).ok()?;
        return Some(json.get("version")?.as_str()?.to_owned());
    }
    Some(stem.strip_prefix("pack-")?.to_owned())
}

/// The name of the file a version has, or would get, in a flow's old folder.
pub fn file_name(source: &str, dir: &Path, version: &str) -> String {
    if source != "lite" {
        return format!("{version}.json");
    }
    let first = fs::symlink_metadata(dir.join("pack.json")).is_ok()
        && version_of(source, dir, "pack.json").as_deref() == Some(version);
    if first {
        "pack.json".to_owned()
    } else {
        format!("pack-{version}.json")
    }
}
