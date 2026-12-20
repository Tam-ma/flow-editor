//! The Tauri host of the flow editor. It only does what the page cannot: pick folders and
//! files, read and write definitions, and keep each source's checkout path in the app config
//! folder. It spawns no processes.
//!
//! The host owns each source's checkout root: the page names a definition by source, id and
//! version, never by path, and every read and write stays inside the root (see `flows`).

pub mod flows;
pub mod settings;

use flows::{ErrorKind, HostError, WriteMode};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

/// Each source's checkout root, canonical, as `flows::open_checkout` returned it.
#[derive(Default)]
struct Checkouts(Mutex<HashMap<String, PathBuf>>);

impl Checkouts {
    fn root(&self, source: &str) -> Result<PathBuf, HostError> {
        self.0.lock().unwrap().get(source).cloned().ok_or_else(|| {
            HostError::new(
                ErrorKind::NotACheckout,
                format!("choose a {source} checkout first"),
            )
        })
    }
}

fn io(e: impl std::fmt::Display) -> HostError {
    HostError::new(ErrorKind::Io, e.to_string())
}

fn config_dir(app: &AppHandle) -> Result<PathBuf, HostError> {
    app.path().app_config_dir().map_err(io)
}

/// The settings, and each kept checkout that still is one becomes the source's root.
#[tauri::command]
fn load_settings(
    app: AppHandle,
    checkouts: State<Checkouts>,
) -> Result<serde_json::Value, HostError> {
    let s = settings::load(&config_dir(&app)?).map_err(io)?;
    let mut roots = checkouts.0.lock().unwrap();
    roots.clear();
    if let Some(map) = s.get("checkouts").and_then(|c| c.as_object()) {
        for (source, folder) in map {
            if let Some(Ok(root)) = folder
                .as_str()
                .map(|f| flows::open_checkout(source, Path::new(f)))
            {
                roots.insert(source.clone(), root);
            }
        }
    }
    Ok(s)
}

/// The folder as it would be kept as the source's checkout, if it is one. Changes nothing.
#[tauri::command]
fn check_checkout(source: String, folder: String) -> Result<String, HostError> {
    let root = flows::open_checkout(&source, Path::new(&folder))?;
    Ok(root.to_string_lossy().into_owned())
}

/// Makes `folder` the source's checkout, if it is one, and keeps it in the settings.
#[tauri::command]
fn set_checkout(
    app: AppHandle,
    checkouts: State<Checkouts>,
    source: String,
    folder: String,
) -> Result<serde_json::Value, HostError> {
    let root = flows::open_checkout(&source, Path::new(&folder))?;
    let dir = config_dir(&app)?;
    let mut s = settings::load(&dir).map_err(io)?;
    if !s["checkouts"].is_object() {
        s["checkouts"] = serde_json::json!({});
    }
    s["checkouts"][&source] = serde_json::Value::String(root.to_string_lossy().into_owned());
    settings::save(&dir, &s).map_err(io)?;
    checkouts.0.lock().unwrap().insert(source, root);
    Ok(s)
}

#[tauri::command]
fn list_flows(
    checkouts: State<Checkouts>,
    source: String,
) -> Result<Vec<flows::FlowEntry>, HostError> {
    flows::list_flows(&source, &checkouts.root(&source)?).map_err(io)
}

#[tauri::command]
fn flow_path(
    checkouts: State<Checkouts>,
    source: String,
    id: String,
    version: String,
) -> Result<String, HostError> {
    let p = flows::flow_path(&source, &checkouts.root(&source)?, &id, &version)?;
    Ok(p.to_string_lossy().into_owned())
}

#[tauri::command]
fn read_flow(
    checkouts: State<Checkouts>,
    source: String,
    id: String,
    version: String,
) -> Result<String, HostError> {
    flows::read_flow(&source, &checkouts.root(&source)?, &id, &version)
}

#[tauri::command]
fn write_flow(
    checkouts: State<Checkouts>,
    source: String,
    id: String,
    version: String,
    text: String,
    mode: WriteMode,
) -> Result<String, HostError> {
    let p = flows::write_flow(
        &source,
        &checkouts.root(&source)?,
        &id,
        &version,
        &text,
        mode,
    )?;
    Ok(p.to_string_lossy().into_owned())
}

// The dialogs block until the owner answers, so these run off the main thread (async).

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Result<Option<String>, HostError> {
    let picked = app
        .dialog()
        .file()
        .set_title("Choose a checkout")
        .blocking_pick_folder();
    picked
        .map(|p| {
            p.into_path()
                .map(|p| p.to_string_lossy().into_owned())
                .map_err(io)
        })
        .transpose()
}

#[derive(Serialize)]
struct ImportedFile {
    name: String,
    text: String,
}

#[tauri::command]
async fn import_file(app: AppHandle) -> Result<Option<ImportedFile>, HostError> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Import a flow definition")
        .add_filter("Flow definition", &["json"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(io)?;
    let text = flows::read_text(&path).map_err(io)?;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    Ok(Some(ImportedFile { name, text }))
}

/// Writes a definition where the owner chooses in the save dialog: the one write that may land
/// outside the checkout, and only where the owner picked.
#[tauri::command]
async fn export_file(
    app: AppHandle,
    suggested_name: String,
    text: String,
) -> Result<Option<String>, HostError> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Export the flow definition")
        .set_file_name(&suggested_name)
        .add_filter("Flow definition", &["json"])
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(io)?;
    flows::write_export(&path, &text).map_err(io)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Checkouts::default())
        .invoke_handler(tauri::generate_handler![
            load_settings,
            check_checkout,
            set_checkout,
            list_flows,
            flow_path,
            read_flow,
            write_flow,
            pick_folder,
            import_file,
            export_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running the flow editor");
}
