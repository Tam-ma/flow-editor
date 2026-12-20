//! The app's settings, as JSON in the app config folder:
//!
//! - `flows`: the flows checkout;
//! - `checkouts`: each source's product checkout. Before there was a flows checkout, Desktop's
//!   was the one its flows were in; it is kept as it is;
//! - `runners`: the program that runs a source's flows, when the owner picked one;
//! - `panels`: which side panels are open;
//! - `mode`: light, dark, or as the system;
//! - `github` and `github_login`: how the person signed in to GitHub, `gh` or `app`, once they
//!   agreed, and the account's name; neither when signed out. The token is never here: `gh` keeps its own, the app's is in the keychain.

use serde::Deserialize;
use serde_json::{json, Value};
use std::fs;
use std::io;
use std::io::Write;
use std::path::Path;
use std::sync::{Mutex, PoisonError};

const FILE: &str = "settings.json";
/// Held by who changes the settings, from reading them to having written them.
static WRITER: Mutex<()> = Mutex::new(());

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

/// Writes the file whole: next to the one there is, and then in its place, so that nobody ever
/// reads half of it and a write that fails leaves the old one. Only the holder of `WRITER` calls
/// this, so the new file has one name.
fn save(dir: &Path, settings: &Value) -> io::Result<()> {
    if !settings.is_object() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "settings are a JSON object",
        ));
    }
    fs::create_dir_all(dir)?;
    let text = serde_json::to_string_pretty(settings).map_err(io::Error::other)?;
    let next = dir.join(format!("{FILE}.next"));
    let written = fs::File::create(&next)
        .and_then(|mut file| {
            writeln!(file, "{text}")?;
            file.sync_all()
        })
        .and_then(|()| fs::rename(&next, dir.join(FILE)));
    if written.is_err() {
        let _ = fs::remove_file(&next);
    }
    written
}

/// Changes the settings in `dir`, one change at a time, next to whatever else is there; the
/// settings as they are then.
fn update(dir: &Path, change: impl FnOnce(&mut Value)) -> io::Result<Value> {
    let _writer = WRITER.lock().unwrap_or_else(PoisonError::into_inner);
    let mut s = load(dir)?;
    change(&mut s);
    save(dir, &s)?;
    Ok(s)
}

/// Keeps a checkout in the settings in `dir`: the flows checkout, or a source's product checkout.
/// The settings as they are then.
pub fn save_checkout(dir: &Path, what: &str, root: &str) -> io::Result<Value> {
    update(dir, |s| set_checkout(s, what, root))
}

fn set_checkout(settings: &mut Value, what: &str, root: &str) {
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
    let panels = serde_json::to_value(panels).map_err(io::Error::other)?;
    update(dir, |s| s["panels"] = panels).map(drop)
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
    let mode = serde_json::to_value(mode).map_err(io::Error::other)?;
    update(dir, |s| s["mode"] = mode).map(drop)
}

/// Keeps the program the owner picked to run a source's flows, or forgets it.
pub fn set_runner(dir: &Path, source: &str, program: Option<&str>) -> io::Result<()> {
    update(dir, |s| {
        if !s["runners"].is_object() {
            s["runners"] = json!({});
        }
        match program {
            Some(p) => s["runners"][source] = json!(p),
            None => {
                s["runners"].as_object_mut().map(|r| r.remove(source));
            }
        }
    })
    .map(drop)
}

/// How the person signed in to GitHub: through `gh`, or with the app's own sign-in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SignedIn {
    Gh,
    App,
}

/// The sign-in in the settings, with the account's name; none when signed out, or either is not
/// what it should be.
pub fn sign_in(settings: &Value) -> Option<(SignedIn, String)> {
    let via = SignedIn::deserialize(&settings["github"]).ok()?;
    let login = settings["github_login"]
        .as_str()
        .filter(|l| !l.is_empty())?;
    Some((via, login.to_owned()))
}

/// Keeps the sign-in and its account's name together, in one write; or forgets both.
pub fn save_sign_in(dir: &Path, sign_in: Option<(SignedIn, &str)>) -> io::Result<()> {
    update(dir, |s| match sign_in {
        Some((via, login)) => {
            s["github"] = json!(via);
            s["github_login"] = json!(login);
        }
        None => {
            if let Some(o) = s.as_object_mut() {
                o.remove("github");
                o.remove("github_login");
            }
        }
    })
    .map(drop)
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
    fn keeps_the_sign_in_and_forgets_it_on_sign_out() {
        let d = dir("github");
        assert_eq!(sign_in(&load(&d).unwrap()), None);
        save(&d, &json!({ "checkouts": {}, "mode": "dark" })).unwrap();
        save_sign_in(&d, Some((SignedIn::Gh, "sample-owner"))).unwrap();
        let s = load(&d).unwrap();
        assert_eq!(
            s,
            json!({ "checkouts": {}, "mode": "dark", "github": "gh", "github_login": "sample-owner" })
        );
        assert_eq!(sign_in(&s), Some((SignedIn::Gh, "sample-owner".into())));
        save_sign_in(&d, None).unwrap();
        assert_eq!(
            load(&d).unwrap(),
            json!({ "checkouts": {}, "mode": "dark" })
        );
        // One a person wrote that is not a sign-in, or has no name, is none.
        assert_eq!(
            sign_in(&json!({ "github": "token", "github_login": "x" })),
            None
        );
        assert_eq!(sign_in(&json!({ "github": "gh" })), None);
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
    fn loses_none_of_the_writes_made_at_once_and_is_whole_for_who_reads() {
        let d = dir("at-once");
        save(&d, &json!({ "checkouts": { "desktop": "/x" } })).unwrap();
        let done = std::sync::atomic::AtomicBool::new(false);
        std::thread::scope(|all| {
            let reader = all.spawn(|| {
                while !done.load(std::sync::atomic::Ordering::Relaxed) {
                    // A file that is cut off would be read as empty.
                    assert_eq!(load(&d).unwrap()["checkouts"]["desktop"], "/x");
                }
            });
            let writers: Vec<_> = (0..8)
                .map(|n| {
                    let d = &d;
                    all.spawn(move || {
                        for i in 0..25 {
                            set_runner(d, &format!("source-{n}-{i}"), Some("/bin/x")).unwrap();
                            save_mode(d, Mode::Dark).unwrap();
                        }
                    })
                })
                .collect();
            let failed = writers.into_iter().filter_map(|w| w.join().err()).count();
            done.store(true, std::sync::atomic::Ordering::Relaxed);
            assert_eq!(failed, 0);
            reader.join().unwrap();
        });
        let s = load(&d).unwrap();
        assert_eq!(s["runners"].as_object().unwrap().len(), 200);
        assert_eq!(mode(&s), Mode::Dark);
        let names: Vec<_> = fs::read_dir(&d)
            .unwrap()
            .map(|f| f.unwrap().file_name())
            .collect();
        assert_eq!(names, [FILE]);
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
