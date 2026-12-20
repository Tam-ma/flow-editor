//! The app's settings: each source's checkout path, as JSON in the app config folder.

use serde_json::{json, Value};
use std::fs;
use std::io;
use std::path::Path;

const FILE: &str = "settings.json";

/// The settings kept in `dir`; empty settings when there are none yet or the file is unreadable
/// JSON (the owner chooses the checkout again).
pub fn load(dir: &Path) -> io::Result<Value> {
    match fs::read_to_string(dir.join(FILE)) {
        Ok(text) => Ok(serde_json::from_str::<Value>(&text)
            .ok()
            .filter(Value::is_object)
            .unwrap_or_else(empty)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(empty()),
        Err(e) => Err(e),
    }
}

pub fn save(dir: &Path, settings: &Value) -> io::Result<()> {
    if !settings.is_object() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "settings are a JSON object",
        ));
    }
    fs::create_dir_all(dir)?;
    let text = serde_json::to_string_pretty(settings).map_err(io::Error::other)?;
    fs::write(dir.join(FILE), format!("{text}\n"))
}

fn empty() -> Value {
    json!({ "checkouts": {} })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!(
            "flow-editor-settings-{}-{name}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&p);
        p
    }

    #[test]
    fn starts_empty_and_keeps_what_is_saved() {
        let d = dir("roundtrip");
        assert_eq!(load(&d).unwrap(), json!({ "checkouts": {} }));
        let s = json!({ "checkouts": { "desktop": "C:\\src\\tamma-desktop" } });
        save(&d, &s).unwrap();
        assert_eq!(load(&d).unwrap(), s);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn reads_a_broken_file_as_empty_and_refuses_non_objects() {
        let d = dir("broken");
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join(FILE), "{not json").unwrap();
        assert_eq!(load(&d).unwrap(), json!({ "checkouts": {} }));
        assert!(save(&d, &json!([1])).is_err());
        let _ = fs::remove_dir_all(&d);
    }
}
