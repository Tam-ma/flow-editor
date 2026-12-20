//! The Tauri host of the flow editor. It only does what the page cannot: pick folders and
//! files, read and write them, and keep each source's checkout path in the app config folder.
//! It spawns no processes.

pub mod flows;
pub mod settings;

use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[tauri::command]
fn list_flows(source: String, checkout: String) -> Result<Vec<flows::FlowEntry>, String> {
    flows::list_flows(&source, &PathBuf::from(checkout)).map_err(err)
}

#[tauri::command]
fn flow_path(source: String, checkout: String, id: String, version: String) -> Result<String, String> {
    flows::flow_path(&source, &PathBuf::from(checkout), &id, &version)
        .map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
fn read_file(path: String) -> Result<String, String> {
    flows::read_text(&PathBuf::from(path)).map_err(err)
}

#[tauri::command]
fn write_file(path: String, text: String) -> Result<(), String> {
    flows::write_text(&PathBuf::from(path), &text).map_err(err)
}

// The dialogs block until the owner answers, so these run off the main thread (async).

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Result<Option<String>, String> {
    let picked = app.dialog().file().set_title("Choose a checkout").blocking_pick_folder();
    picked
        .map(|p| p.into_path().map(|p| p.to_string_lossy().into_owned()).map_err(err))
        .transpose()
}

#[derive(Serialize)]
struct ImportedFile {
    name: String,
    text: String,
}

#[tauri::command]
async fn import_file(app: AppHandle) -> Result<Option<ImportedFile>, String> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Import a flow definition")
        .add_filter("Flow definition", &["json"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(err)?;
    let text = flows::read_text(&path).map_err(err)?;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    Ok(Some(ImportedFile { name, text }))
}

#[tauri::command]
async fn export_file(
    app: AppHandle,
    suggested_name: String,
    text: String,
) -> Result<Option<String>, String> {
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
    let path = picked.into_path().map_err(err)?;
    std::fs::write(&path, text).map_err(err)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

fn config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map_err(err)
}

#[tauri::command]
fn load_settings(app: AppHandle) -> Result<serde_json::Value, String> {
    settings::load(&config_dir(&app)?).map_err(err)
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: serde_json::Value) -> Result<(), String> {
    settings::save(&config_dir(&app)?, &settings).map_err(err)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            list_flows,
            flow_path,
            read_file,
            write_file,
            pick_folder,
            import_file,
            export_file,
            load_settings,
            save_settings
        ])
        .run(tauri::generate_context!())
        .expect("error while running the flow editor");
}
