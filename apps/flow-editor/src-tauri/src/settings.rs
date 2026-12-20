//! The app's settings, as JSON in the app config folder:
//!
//! - `flows`: the flows checkout;
//! - `checkouts`: each source's product checkout. Before there was a flows checkout, Desktop's
//!   was the one its flows were in; it is kept as it is;
//! - `runners`: the program that runs a source's flows, when the owner picked one;
//! - `panels`: which side panels are open;
//! - `mode`: light, dark, or as the system.

use serde::Deserialize;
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

/// Puts a checkout in the settings: the flows checkout, or a source's product checkout.
pub fn set_checkout(settings: &mut Value, what: &str, root: &str) {
    if what == "flows" {
        settings["flows"] = json!(root);
        return;
    }
    if !settings["checkouts"].is_object() {
        settings["checkouts"] = json!({});
    }
    settings["checkouts"][what] = json!(root);
}

/// Which side panels are open.
#[derive(Debug, Clone, Copy, serde::Serialize, serde::Deserialize)]
pub struct Panels {
    pub sidebar: bool,
    pub inspector: bool,
}

/// Keeps the panels in the settings in `dir`, next to whatever else is there.
pub fn save_panels(dir: &Path, panels: Panels) -> io::Result<()> {
    let mut s = load(dir)?;
    s["panels"] = serde_json::to_value(panels).map_err(io::Error::other)?;
    save(dir, &s)
}

/// The colours of the window.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Light,
    Dark,
    #[default]
    System,
}

/// The mode in the settings; as the system when none was chosen, or it is not one.
pub fn mode(settings: &Value) -> Mode {
    Mode::deserialize(&settings["mode"]).unwrap_or_default()
}

/// Keeps the mode in the settings in `dir`, next to whatever else is there.
pub fn save_mode(dir: &Path, mode: Mode) -> io::Result<()> {
    let mut s = load(dir)?;
    s["mode"] = serde_json::to_value(mode).map_err(io::Error::other)?;
    save(dir, &s)
}

/// Keeps the program the owner picked to run a source's flows, or forgets it.
pub fn set_runner(dir: &Path, source: &str, program: Option<&str>) -> io::Result<()> {
    let mut s = load(dir)?;
    if !s["runners"].is_object() {
        s["runners"] = json!({});
    }
    match program {
        Some(p) => s["runners"][source] = json!(p),
        None => {
            s["runners"].as_object_mut().map(|r| r.remove(source));
        }
    }
    save(dir, &s)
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
    fn keeps_the_mode_and_is_as_the_system_without_one() {
        let d = dir("mode");
        assert_eq!(mode(&load(&d).unwrap()), Mode::System);
        save(&d, &json!({ "checkouts": { "desktop": "/x" } })).unwrap();
        save_mode(&d, Mode::Dark).unwrap();
        let s = load(&d).unwrap();
        assert_eq!(
            s,
            json!({ "checkouts": { "desktop": "/x" }, "mode": "dark" })
        );
        assert_eq!(mode(&s), Mode::Dark);
        for wrong in [json!("blue"), json!(7), json!(null)] {
            assert_eq!(mode(&json!({ "mode": wrong })), Mode::System);
        }
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn keeps_the_panels_next_to_the_checkouts() {
        let d = dir("panels");
        save(&d, &json!({ "checkouts": { "desktop": "/x" } })).unwrap();
        save_panels(
            &d,
            Panels {
                sidebar: false,
                inspector: true,
            },
        )
        .unwrap();
        assert_eq!(
            load(&d).unwrap(),
            json!({
                "checkouts": { "desktop": "/x" },
                "panels": { "sidebar": false, "inspector": true }
            })
        );
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn keeps_the_flows_checkout_next_to_the_products() {
        let mut s = json!({ "checkouts": { "desktop": "/x" }, "panels": {} });
        set_checkout(&mut s, "flows", "/flows");
        set_checkout(&mut s, "lite", "/y");
        assert_eq!(
            s,
            json!({
                "flows": "/flows",
                "checkouts": { "desktop": "/x", "lite": "/y" },
                "panels": {}
            })
        );
        let mut s = json!({ "checkouts": null });
        set_checkout(&mut s, "desktop", "/x");
        assert_eq!(s, json!({ "checkouts": { "desktop": "/x" } }));
    }

    #[test]
    fn keeps_and_forgets_the_runner_the_owner_picked() {
        let d = dir("runner");
        set_runner(&d, "desktop", Some("/bin/tamma")).unwrap();
        let s = load(&d).unwrap();
        assert_eq!(s["runners"], json!({ "desktop": "/bin/tamma" }));
        assert_eq!(s["checkouts"], json!({}));
        set_runner(&d, "desktop", None).unwrap();
        assert_eq!(load(&d).unwrap()["runners"], json!({}));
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
