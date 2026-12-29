//! The Tauri host of the flow editor. It only does what the page cannot: pick folders and
//! files, read and write definitions, and keep the checkouts' paths in the app config folder. The
//! programs it starts are git, to read what is published (see `published`), the sources' own flow
//! runners (see `runner`), and what publishing needs (see `publish`).
//!
//! The host owns the checkouts' roots: the page names a definition by source, id and version,
//! never by path, and every read and write stays inside its folder (see `place` and `flows`).

mod browser;
pub mod flows;
pub mod github;
pub mod layout;
mod leave;
pub mod legacy;
pub mod place;
pub mod publish;
pub mod published;
pub mod release;
pub mod runner;
pub mod settings;
#[cfg(test)]
mod stand_in;
pub mod window;

use flows::{ErrorKind, HostError, WriteMode};
use layout::Layout;
use place::{FlowVersionFile, Opened, Place};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Builder, Manager, RunEvent, Runtime, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
struct Roots {
    /// The flows checkout as it was chosen. It is opened again for each use: one that can no
    /// longer be read says so, and is never passed over for an old folder.
    flows: Option<PathBuf>,
    /// Each source's product checkout, canonical, as `flows::open_checkout` returned it.
    products: HashMap<String, PathBuf>,
    /// The product checkouts kept in the settings that cannot be opened now, and why: never
    /// taken for ones that were not chosen.
    lost: HashMap<String, String>,
}

/// The checkouts in use.
#[derive(Default)]
struct Checkouts(Mutex<Roots>);

impl Checkouts {
    /// Whether any developer folder override (flows or any product folder, even if currently lost)
    /// is configured. When true, the editor is strictly in developer-folders mode and never falls
    /// back to the app's own GitHub copy or its fetched rules.
    pub(crate) fn has_developer_folders(&self) -> bool {
        let roots = self.0.lock().unwrap();
        roots.flows.is_some() || !roots.products.is_empty() || !roots.lost.is_empty()
    }

    /// The checkout of the source's own repository: its schema, catalog and runner, never its
    /// flows (but for `legacy`).
    fn product_checkout(&self, source: &str) -> Result<PathBuf, HostError> {
        let roots = self.0.lock().unwrap();
        if let Some(why) = roots.lost.get(source) {
            return Err(HostError::new(ErrorKind::Missing, why.clone()));
        }
        roots.products.get(source).cloned().ok_or_else(|| {
            HostError::new(
                ErrorKind::NotACheckout,
                format!("choose the {} folder first", display_name(source)),
            )
        })
    }

    /// The flows checkout chosen, if one is: its flows.json names each source's runner before the
    /// app's own copy does.
    fn flows(&self) -> Option<PathBuf> {
        self.0.lock().unwrap().flows.clone()
    }

    /// Where the source's flows are now, falling back to the app's own GitHub copy ONLY when no
    /// developer folder is configured.
    fn place_with(&self, source: &str, own_copy: Option<&Path>) -> Result<Place, HostError> {
        let (flows, product, dev) = {
            let roots = self.0.lock().unwrap();
            let dev = roots.flows.is_some() || !roots.products.is_empty() || !roots.lost.is_empty();
            (
                roots.flows.clone(),
                roots.products.get(source).cloned(),
                dev,
            )
        };
        let fallback = (!dev).then_some(own_copy).flatten();
        place::of(source, flows.as_deref().or(fallback), product.as_deref())
    }

    #[cfg(test)]
    fn place(&self, source: &str) -> Result<Place, HostError> {
        self.place_with(source, None)
    }

    /// The flows checkout, when it is still the one the page means. Falls back to the app's own
    /// GitHub copy ONLY when no developer folder is configured.
    fn for_publishing_with(
        &self,
        checkout: &str,
        own_copy: Option<&Path>,
    ) -> Result<PathBuf, HostError> {
        let roots = self.0.lock().unwrap();
        let dev = roots.flows.is_some() || !roots.products.is_empty() || !roots.lost.is_empty();
        let fallback = (!dev).then_some(own_copy).flatten();
        let flows = roots.flows.as_deref().or(fallback).ok_or_else(|| {
            HostError::new(ErrorKind::NotACheckout, "choose the flows checkout first")
        })?;
        let root = Layout::open(flows)?.root;
        if text(&root) != checkout {
            return Err(HostError::new(
                ErrorKind::CheckoutChanged,
                format!("the flows checkout is now {}", root.display()),
            ));
        }
        Ok(root)
    }

    /// The source's place, when it still has the file the page `opened`: the same checkout, and
    /// the same folder of it. The page only names what it means: the path written to is always
    /// made from the root kept here.
    fn bound_with(
        &self,
        source: &str,
        opened: &Opened,
        folder: Option<&str>,
        own_copy: Option<&Path>,
    ) -> Result<Place, HostError> {
        let place = self.place_with(source, own_copy)?;
        place.still_has(opened, folder)?;
        Ok(place)
    }

    #[cfg(test)]
    fn bound(
        &self,
        source: &str,
        opened: &Opened,
        folder: Option<&str>,
    ) -> Result<Place, HostError> {
        self.bound_with(source, opened, folder, None)
    }
}

/// A root as the page knows it.
fn text(root: &Path) -> String {
    root.to_string_lossy().into_owned()
}

/// The checkouts kept in the settings become the ones in use, each named in `settings` as the host
/// names it, which is how the page names it when it writes.
fn adopt(checkouts: &Checkouts, settings: &mut serde_json::Value) {
    let mut roots = Roots::default();
    if let Some(folder) = settings["flows"].as_str().map(PathBuf::from) {
        let root = Layout::open(&folder).map_or(folder, |l| l.root);
        settings["flows"] = serde_json::Value::String(text(&root));
        roots.flows = Some(root);
    }
    let kept = settings
        .get_mut("checkouts")
        .and_then(|c| c.as_object_mut());
    for (source, folder) in kept.into_iter().flatten() {
        let Some(path) = folder.as_str().filter(|f| !f.is_empty()).map(PathBuf::from) else {
            continue;
        };
        match flows::open_checkout(source, &path) {
            Ok(root) => {
                *folder = serde_json::Value::String(text(&root));
                roots.products.insert(source.clone(), root);
            }
            Err(e) => {
                let why = format!(
                    "The {} folder {} cannot be opened: {}",
                    display_name(source),
                    text(&path),
                    e.message
                );
                roots.lost.insert(source.clone(), why);
            }
        }
    }
    *checkouts.0.lock().unwrap() = roots;
}

fn io(e: impl std::fmt::Display) -> HostError {
    HostError::new(ErrorKind::Io, e.to_string())
}

fn config_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, HostError> {
    app.path().app_config_dir().map_err(io)
}

fn data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, HostError> {
    app.path().app_local_data_dir().map_err(io)
}

/// The settings and app-data folders the GitHub commands use.
fn github_dirs<R: Runtime>(
    app: &AppHandle<R>,
    github: &github::GitHub,
) -> Result<(PathBuf, PathBuf), HostError> {
    github
        .dirs(|| {
            Ok((
                config_dir(app).map_err(|e| e.message)?,
                data_dir(app).map_err(|e| e.message)?,
            ))
        })
        .map_err(io)
}

/// The sign-in and the app's copy of the flows, as the page shows them. No token is in it.
#[tauri::command(async)]
fn github_status<R: Runtime>(
    app: AppHandle<R>,
    github: State<'_, Arc<github::GitHub>>,
    refresh: Option<bool>,
) -> Result<github::Status, HostError> {
    if refresh.unwrap_or(false) {
        github.refresh_gh();
    }
    let (config, data) = github_dirs(&app, &github)?;
    Ok(github.status(&config, &data))
}

/// Cancels any device-code sign-in under way so it never persists credentials or account state.
#[tauri::command(async)]
fn github_cancel_sign_in(github: State<'_, Arc<github::GitHub>>) -> Result<(), HostError> {
    github.cancel_sign_in();
    Ok(())
}

/// Opens a validated GitHub device verification URL in the system browser.
#[tauri::command(async)]
fn github_open_verification(url: String) -> Result<(), HostError> {
    github::device::open_verification(&url).map_err(|e| HostError::new(ErrorKind::Invalid, e))
}

/// The person said yes to using the GitHub command-line tool's sign-in, of the account `login`
/// they were shown.
#[tauri::command(async)]
fn github_sign_in_with_gh<R: Runtime>(
    app: AppHandle<R>,
    github: State<'_, Arc<github::GitHub>>,
    login: String,
) -> Result<(), HostError> {
    let (config, _) = github_dirs(&app, &github)?;
    github.sign_in_with_gh(&config, &login).map_err(io)
}

/// Starts the app's own sign-in: the code to enter on GitHub, and the sign-in's number. How it
/// ends is in `github_status`, under that number: the page asks, no event is sent.
#[tauri::command(async)]
fn github_start_sign_in<R: Runtime>(
    app: AppHandle<R>,
    github: State<'_, Arc<github::GitHub>>,
) -> Result<github::SignInStarted, HostError> {
    let (config, _) = github_dirs(&app, &github)?;
    github::start_sign_in(github.inner().clone(), config).map_err(io)
}

#[tauri::command(async)]
fn github_sign_out<R: Runtime>(
    app: AppHandle<R>,
    github: State<'_, Arc<github::GitHub>>,
) -> Result<(), HostError> {
    let (config, _) = github_dirs(&app, &github)?;
    github.sign_out(&config).map_err(io)
}

/// Makes the copy, or asks GitHub for its changes.
#[tauri::command(async)]
fn github_check<R: Runtime>(
    app: AppHandle<R>,
    github: State<'_, Arc<github::GitHub>>,
) -> Result<(), HostError> {
    let (config, data) = github_dirs(&app, &github)?;
    github.check(&config, &data).map_err(io)
}

/// Takes the changes fetched last.
#[tauri::command(async)]
fn github_update<R: Runtime>(
    app: AppHandle<R>,
    github: State<'_, Arc<github::GitHub>>,
) -> Result<(), HostError> {
    let (_, data) = github_dirs(&app, &github)?;
    github.update(&data).map_err(io)
}

/// Each source's rules and runner, as kept on this computer. It asks GitHub nothing.
#[tauri::command(async)]
fn github_tools<R: Runtime>(
    app: AppHandle<R>,
    github: State<'_, Arc<github::GitHub>>,
) -> Result<Vec<github::tools::Fetched>, HostError> {
    let (_, data) = github_dirs(&app, &github)?;
    Ok(github.tools(&data))
}

/// Fetches each source's rules at the version the flows name, and finds out about its runner.
#[tauri::command(async)]
fn github_check_tools<R: Runtime>(
    app: AppHandle<R>,
    github: State<'_, Arc<github::GitHub>>,
) -> Result<Vec<github::tools::Fetched>, HostError> {
    let (config, data) = github_dirs(&app, &github)?;
    github.check_tools(&config, &data).map_err(io)
}

/// The flows folder used to resolve fetched runners: a developer flows folder if one was chosen,
/// or the app's own GitHub copy ONLY when no developer folder is configured at all.
fn flows_for_tooling(checkouts: &Checkouts, data: &Path) -> Option<PathBuf> {
    if checkouts.has_developer_folders() {
        checkouts.flows()
    } else {
        github::flows_of(data, None)
    }
}

/// Downloads `source`'s runner, when a run needs it: the one the page showed (`shown`).
#[tauri::command(async)]
fn github_get_runner<R: Runtime>(
    app: AppHandle<R>,
    github: State<'_, Arc<github::GitHub>>,
    checkouts: State<'_, Checkouts>,
    source: String,
    shown: github::Shown,
) -> Result<Vec<github::tools::Fetched>, HostError> {
    let (config, data) = github_dirs(&app, &github)?;
    // The flows the editor works from, as for the status and the launch.
    let flows = flows_for_tooling(&checkouts, &data);
    github
        .get_runner(&config, &data, flows.as_deref(), &source, &shown)
        .map_err(io)
}

/// How many bytes of `source`'s runner have come, while it is being downloaded; null otherwise.
#[tauri::command]
fn github_runner_progress(github: State<'_, Arc<github::GitHub>>, source: String) -> Option<u64> {
    github.runner_progress(&source)
}

/// The page is drawn and its settings are loaded. Writes the file `FLOW_EDITOR_READY_FILE` names,
/// when whoever started the app set it: the installer check in CI waits for that file.
#[tauri::command]
fn app_ready() -> Result<(), HostError> {
    match std::env::var_os("FLOW_EDITOR_READY_FILE") {
        Some(file) => std::fs::write(file, "ready\n").map_err(io),
        None => Ok(()),
    }
}

/// The settings, and the checkouts kept in them are the ones in use.
#[tauri::command]
fn load_settings<R: Runtime>(
    app: AppHandle<R>,
    checkouts: State<Checkouts>,
    runner: State<runner::Runner>,
) -> Result<serde_json::Value, HostError> {
    let mut s = settings::load(&config_dir(&app)?).map_err(io)?;
    adopt(&checkouts, &mut s);
    runner.adopt(&s);
    Ok(s)
}

/// What a folder is chosen as: the flows checkout, or a source's product checkout.
const FLOWS: &str = "flows";

fn open_as(what: &str, folder: &str) -> Result<PathBuf, HostError> {
    let folder = Path::new(folder);
    if what == FLOWS {
        Layout::open(folder).map(|l| l.root)
    } else {
        flows::open_checkout(what, folder)
    }
}

/// The folder as it would be kept as the flows checkout (`what` is `flows`) or as the product
/// checkout of the source `what`, if it is one. Changes nothing.
#[tauri::command]
fn check_checkout(what: String, folder: String) -> Result<String, HostError> {
    Ok(text(&open_as(&what, &folder)?))
}

/// Makes `folder` the flows checkout or a source's product checkout, if it is one, and keeps it in
/// the settings.
#[tauri::command]
fn set_checkout<R: Runtime>(
    app: AppHandle<R>,
    checkouts: State<Checkouts>,
    what: String,
    folder: String,
) -> Result<serde_json::Value, HostError> {
    let root = open_as(&what, &folder)?;
    let s = settings::save_checkout(&config_dir(&app)?, &what, &text(&root)).map_err(io)?;
    let mut roots = checkouts.0.lock().unwrap();
    if what == FLOWS {
        roots.flows = Some(root);
    } else {
        roots.lost.remove(&what);
        roots.products.insert(what, root);
    }
    Ok(s)
}

/// Keeps which side panels are open in the settings.
#[tauri::command]
fn save_panels<R: Runtime>(app: AppHandle<R>, panels: settings::Panels) -> Result<(), HostError> {
    settings::save_panels(&config_dir(&app)?, panels).map_err(io)
}

/// Keeps the colours chosen in the settings, and gives them to the window and its dialogs.
#[tauri::command]
fn save_mode<R: Runtime>(app: AppHandle<R>, mode: settings::Mode) -> Result<(), HostError> {
    // The window has them also when they cannot be kept, as the page does.
    window::follow(&app, mode).map_err(io)?;
    settings::save_mode(&config_dir(&app)?, mode).map_err(io)
}

/// The app's own copy of the flows repository when it has been cloned.
pub(crate) fn own_copy<R: Runtime>(app: &AppHandle<R>, github: &github::GitHub) -> Option<PathBuf> {
    let (_, data) = github_dirs(app, github).ok()?;
    let copy = github::copy::Copy::new(github::copy_dir(&data), github::url());
    copy.exists().then_some(copy.dir)
}

/// The source's contract files (schemas and catalog) by their fixed names, from its product
/// checkout, or from the rules fetched for the app's own copy ONLY when no developer folder is
/// configured. Reads only.
#[tauri::command(async)]
fn read_contract<R: Runtime>(
    app: AppHandle<R>,
    checkouts: State<Checkouts>,
    github: State<'_, Arc<github::GitHub>>,
    source: String,
) -> Result<Vec<flows::ContractFile>, HostError> {
    read_contract_for(&checkouts, &source, || {
        let (_, data) = github_dirs(&app, &github).ok()?;
        github.rules(&data, &source)
    })
}

fn read_contract_for(
    checkouts: &Checkouts,
    source: &str,
    github_rules: impl FnOnce() -> Option<Vec<flows::ContractFile>>,
) -> Result<Vec<flows::ContractFile>, HostError> {
    match checkouts.product_checkout(source) {
        Ok(root) => flows::read_contract(source, &root),
        Err(e) if e.kind == ErrorKind::NotACheckout && !checkouts.has_developer_folders() => {
            if let Some(files) = github_rules() {
                return Ok(files);
            }
            Err(e)
        }
        Err(e) => Err(e),
    }
}

// Those that ask git run off the main thread: it may have to wait for it.

/// The source's flows, where they are, and which versions are published.
#[tauri::command(async)]
fn list_flows<R: Runtime>(
    app: AppHandle<R>,
    checkouts: State<Checkouts>,
    github: State<'_, Arc<github::GitHub>>,
    source: String,
) -> Result<place::Listing, HostError> {
    let copy = own_copy(&app, &github);
    checkouts.place_with(&source, copy.as_deref())?.list()
}

/// Where a flow version is, or would be: in `folder` of `flows.json`, when the flow is new.
#[tauri::command(async)]
fn flow_path<R: Runtime>(
    app: AppHandle<R>,
    checkouts: State<Checkouts>,
    github: State<'_, Arc<github::GitHub>>,
    source: String,
    id: String,
    version: String,
    folder: Option<String>,
) -> Result<FlowVersionFile, HostError> {
    let copy = own_copy(&app, &github);
    checkouts
        .place_with(&source, copy.as_deref())?
        .path(&id, &version, folder.as_deref())
}

/// A flow version's text; refused when it is not `file` now, the one a listing named.
#[tauri::command(async)]
fn read_flow<R: Runtime>(
    app: AppHandle<R>,
    checkouts: State<Checkouts>,
    github: State<'_, Arc<github::GitHub>>,
    source: String,
    id: String,
    version: String,
    file: Option<String>,
) -> Result<String, HostError> {
    let copy = own_copy(&app, &github);
    let place = checkouts.place_with(&source, copy.as_deref())?;
    if let Some(file) = file {
        let opened = Opened {
            checkout: text(&place.root),
            id: id.clone(),
            version: version.clone(),
            file,
        };
        place.still_has(&opened, None)?;
    }
    place.read(&id, &version)
}

/// A published version's text, at the commit a listing named.
#[tauri::command(async)]
fn read_published<R: Runtime>(
    app: AppHandle<R>,
    checkouts: State<Checkouts>,
    github: State<'_, Arc<github::GitHub>>,
    source: String,
    id: String,
    version: String,
    revision: String,
) -> Result<String, HostError> {
    let copy = own_copy(&app, &github);
    checkouts
        .place_with(&source, copy.as_deref())?
        .read_published(&id, &version, &revision)
}

/// Writes a flow version next to `opened`, the file it was opened from, or over it; refused when
/// that is another file now, and when the version is published.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
fn write_flow<R: Runtime>(
    app: AppHandle<R>,
    checkouts: State<Checkouts>,
    github: State<'_, Arc<github::GitHub>>,
    source: String,
    opened: Opened,
    id: String,
    version: String,
    text: String,
    mode: WriteMode,
    folder: Option<String>,
    seen: Option<place::Seen>,
    base: Option<String>,
) -> Result<FlowVersionFile, HostError> {
    let copy = own_copy(&app, &github);
    let place = checkouts.bound_with(&source, &opened, folder.as_deref(), copy.as_deref())?;
    let (folder, seen, base) = (folder.as_deref(), seen.as_ref(), base.as_deref());
    place.write_over(&id, &version, &text, mode, folder, seen, base)
}

// The dialogs block until the owner answers, so these run off the main thread (async).

#[tauri::command]
async fn pick_folder<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, HostError> {
    let picked = app
        .dialog()
        .file()
        .set_title("Choose a folder")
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
async fn import_file<R: Runtime>(app: AppHandle<R>) -> Result<Option<ImportedFile>, HostError> {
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
async fn export_file<R: Runtime>(
    app: AppHandle<R>,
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

/// The app: its plugin, state and commands, on any runtime (the tests use Tauri's mock one).
pub fn app<R: Runtime>(builder: Builder<R>) -> Builder<R> {
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Checkouts::default())
        .manage(release::Pending::default())
        // The tests' own: a keychain in memory and folders of their own, never the owner's.
        .manage(Arc::new(if cfg!(test) {
            github::GitHub::for_tests()
        } else {
            github::GitHub::default()
        }))
        .manage(runner::Runner::default())
        // What a restart into a new version asks, too: whether a publish is under way.
        .manage(publish::Publisher::default())
        .manage(leave::Leaving::default())
        // A page that loads, again or anew, follows no run, and holds nothing for a restart.
        .on_page_load(|webview, load| {
            if load.event() == PageLoadEvent::Started {
                webview.state::<runner::Runner>().stop();
                webview.state::<publish::Publisher>().abandon();
                release::forget(webview.app_handle());
            } else if let Some(w) = webview.get_webview_window(webview.label()) {
                window::show(&w);
            }
        })
        .on_window_event(|window, event| {
            match event {
                WindowEvent::Destroyed => window.state::<runner::Runner>().stop(),
                // The system's, while the window goes by it.
                WindowEvent::ThemeChanged(_) => {
                    if let Some(w) = window.get_webview_window(window.label()) {
                        window::paint(&w);
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            app_ready,
            load_settings,
            check_checkout,
            set_checkout,
            save_panels,
            save_mode,
            read_contract,
            list_flows,
            flow_path,
            read_flow,
            read_published,
            write_flow,
            pick_folder,
            import_file,
            export_file,
            github_status,
            github_sign_in_with_gh,
            github_start_sign_in,
            github_cancel_sign_in,
            github_open_verification,
            github_sign_out,
            github_check,
            github_update,
            github_tools,
            github_check_tools,
            github_get_runner,
            github_runner_progress,
            runner::runner_status,
            runner::pick_project,
            runner::pick_recording,
            runner::save_stand_ins,
            runner::open_stand_ins,
            runner::pick_runner,
            runner::forget_runner,
            runner::run_reserve,
            runner::run_start,
            runner::run_read,
            runner::run_order,
            runner::run_stop,
            runner::tools::tools_start,
            runner::tools::tools_read,
            runner::tools::tools_stop,
            runner::tools::tools_epoch,
            publish::commands::publish_info,
            publish::commands::publish_turn,
            publish::commands::publish_start,
            publish::commands::publish_open_points,
            publish::commands::publish_unfinished,
            publish::commands::publish_earlier,
            publish::commands::publish_forget,
            publish::commands::publish_read,
            publish::commands::publish_confirm,
            publish::commands::publish_review,
            publish::commands::publish_agents,
            publish::commands::publish_cancel,
            publish::commands::publish_progress,
            publish::commands::publish_deploy,
            publish::commands::publish_open,
            release::release_version,
            release::release_installed,
            release::release_check,
            release::release_download,
            release::release_reserve,
            release::release_unreserve,
            release::release_restart,
            release::release_first_run,
            release::release_saw_first_run
        ])
}

/// The app's context: its config, assets and capabilities (generated once per crate).
fn context<R: Runtime>() -> tauri::Context<R> {
    tauri::generate_context!()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(leave::menu).on_menu_event(leave::chosen);
    let app = app(builder)
        .setup(|app| Ok(window::open(app)?))
        .build(context())
        .expect("error while starting the flow editor");
    if let Ok(dir) = app.path().app_local_data_dir() {
        app.state::<runner::Runner>().watch(dir.join("runs"));
        let publisher = app.state::<publish::Publisher>();
        publisher.watch(dir);
    }
    // The Node Lite's runner runs on, where an installer put it in the resources. A build for
    // development has none there, and uses the computer's.
    if let Ok(resources) = app.path().resource_dir() {
        let node = resources.join("lite-runner").join("node");
        app.state::<runner::Runner>().node_at(node);
    }
    // Lite's runner is the release the flows the editor works from name, as GitHub's tooling
    // keeps it: a developer flows checkout if chosen, or the app's own copy ONLY when no developer
    // folder is configured.
    let handle = app.handle().clone();
    app.state::<runner::Runner>()
        .releases_from(Arc::new(move |source: &str, ask: github::Ask| {
            let github = handle.state::<Arc<github::GitHub>>();
            let checkouts = handle.state::<Checkouts>();
            match github_dirs(&handle, &github) {
                Ok((config, data)) => {
                    let flows = flows_for_tooling(&checkouts, &data);
                    github.launch(&config, &data, flows.as_deref(), source, ask)
                }
                Err(e) => github::Launch::Failed {
                    why: e.message,
                    detail: None,
                },
            }
        }));
    app.run(|app, event| goes_on(app, &event));
}

/// What the app does when its window is about to be closed, and when it ends.
fn goes_on<R: Runtime>(app: &AppHandle<R>, event: &RunEvent) {
    leave::watch(app, event);
    if let RunEvent::Exit = event {
        app.state::<runner::Runner>().stop();
        // A pull request that is being opened is, or its branch would stay behind.
        app.state::<publish::Publisher>()
            .stop(std::time::Duration::from_secs(30));
    }
}

/// A source's name as the window shows it.
fn display_name(source: &str) -> String {
    let mut c = source.chars();
    c.next()
        .map(|f| f.to_uppercase().chain(c).collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod ipc_tests {
    //! What the page may call, through the app's real capability and command manifest.

    use super::*;
    use serde_json::{json, Value};
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{
        get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY,
    };
    use tauri::webview::InvokeRequest;
    use tauri::WebviewWindow;

    fn window() -> WebviewWindow<MockRuntime> {
        let app = app(mock_builder())
            .build(context())
            .expect("the app builds");
        tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("the main window opens")
    }

    fn invoke(w: &WebviewWindow<MockRuntime>, cmd: &str, body: Value) -> Result<Value, Value> {
        let url = if cfg!(windows) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        };
        get_ipc_response(
            w,
            InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: url.parse().unwrap(),
                body: InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.into(),
            },
        )
        .map(|b| b.deserialize::<Value>().unwrap())
    }

    #[test]
    fn the_page_may_call_the_app_commands() {
        let w = window();
        let dir = std::env::temp_dir().join(format!("flow-editor-ipc-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("crates").join("tamma-workflows")).unwrap();
        assert_eq!(invoke(&w, "app_ready", json!({})), Ok(Value::Null));
        let root = invoke(
            &w,
            "check_checkout",
            json!({ "what": "desktop", "folder": dir }),
        );
        assert_eq!(
            root,
            Ok(json!(std::fs::canonicalize(&dir)
                .unwrap()
                .to_string_lossy()))
        );
        // Allowed, and answered by the command itself: no checkout chosen in this window yet.
        for (cmd, body) in [
            ("list_flows", json!({ "source": "desktop" })),
            ("read_contract", json!({ "source": "desktop" })),
            (
                "read_flow",
                json!({ "source": "desktop", "id": "project.x", "version": "1.0.0" }),
            ),
            (
                "write_flow",
                json!({
                    "source": "desktop",
                    "opened": { "checkout": "/x", "id": "project.x", "version": "1.0.0", "file": "x" },
                    "id": "project.x", "version": "1.0.0", "text": "{}", "mode": "create"
                }),
            ),
            (
                "read_published",
                json!({ "source": "desktop", "id": "project.x", "version": "1.0.0", "revision": "0" }),
            ),
        ] {
            let e = invoke(&w, cmd, body).unwrap_err();
            assert_eq!(e["kind"], "not-a-checkout", "{cmd}: {e}");
        }
        assert_eq!(
            invoke(&w, "runner_status", json!({ "source": "desktop" })).unwrap()["state"],
            "missing"
        );
        // Allowed, and refused for what it is asked: no test writes the owner's settings.
        let e = invoke(&w, "save_mode", json!({ "mode": "blue" })).unwrap_err();
        assert!(e.to_string().contains("unknown variant"), "{e}");
        let run = json!({ "source": "desktop", "mode": "sandbox", "definition": "{}" });
        let order = json!({ "run": 1, "order": { "type": "resume" } });
        let reserved = invoke(&w, "run_reserve", json!({})).unwrap();
        for (cmd, body, kind) in [
            ("run_start", json!({ "run": 77, "request": run }), "missing"),
            (
                "run_start",
                json!({ "run": reserved, "request": run }),
                "no-runner",
            ),
            ("run_read", json!({ "run": 1 }), "missing"),
            ("run_order", order, "missing"),
            ("pick_runner", json!({ "source": "brain" }), "invalid"),
            // Lite's runner is the release the flows name: no other program is asked for.
            ("pick_runner", json!({ "source": "lite" }), "invalid"),
            // Only Lite's runner has tools to get before its first run.
            (
                "tools_start",
                json!({ "source": "desktop", "since": 0 }),
                "invalid",
            ),
            ("tools_epoch", json!({ "source": "desktop" }), "invalid"),
            ("tools_read", json!({ "source": "desktop" }), "invalid"),
            ("tools_stop", json!({ "source": "desktop" }), "invalid"),
        ] {
            let e = invoke(&w, cmd, body).unwrap_err();
            assert_eq!(e["kind"], kind, "{cmd}: {e}");
        }
        // Nothing is being got, so there is nothing to stop.
        let stopped = invoke(&w, "tools_stop", json!({ "source": "lite" }));
        assert_eq!(stopped, Ok(Value::Null));
        // A start carries the count of stops the page began under. One from before a stop, as Tauri
        // may run a queued start after a stop that came later, starts nothing and looks for nothing.
        let count = invoke(&w, "tools_epoch", json!({ "source": "lite" }));
        assert_eq!(count, Ok(json!(1)));
        let late = invoke(&w, "tools_start", json!({ "source": "lite", "since": 0 }));
        assert_eq!(late, Ok(Value::Null));
        // One from after it goes on, and finds no runner here.
        let now = json!({ "source": "lite", "since": 1 });
        assert!(invoke(&w, "tools_start", now).is_err());
        assert_eq!(invoke(&w, "run_stop", json!({ "run": 1 })), Ok(Value::Null));
        // None of these gets as far as a program.
        let info = invoke(&w, "publish_info", json!({})).unwrap();
        assert_eq!(info["repository"], "Tam-ma/flows");
        let mut holds = info["holds"].as_array().unwrap().iter();
        assert!(holds.any(|h| h["folder"] == "brain"), "{info}");
        let commit = "main";
        for (cmd, body, kind) in [
            (
                "publish_start",
                json!({ "job": "1", "turn": 0, "checkout": "/x", "request": { "summary": "x", "flows": [] } }),
                "not-a-checkout",
            ),
            ("publish_read", json!({ "job": "1" }), "missing"),
            (
                "publish_confirm",
                json!({ "job": "1", "ask": 1, "answers": { "kept": [], "skipped": null } }),
                "missing",
            ),
            (
                "publish_review",
                json!({ "job": "1", "ask": 1, "agent": "claude" }),
                "missing",
            ),
            ("publish_cancel", json!({ "job": "" }), "invalid"),
            (
                "publish_progress",
                json!({ "folder": "x", "id": "x", "version": "1.0.0", "file": "x/x/1.0.0.json" }),
                "invalid",
            ),
            (
                "publish_deploy",
                json!({ "commit": commit, "have": null }),
                "invalid",
            ),
        ] {
            let e = invoke(&w, cmd, body).unwrap_err();
            assert_eq!(e["kind"], kind, "{cmd}: {e}");
        }
        // There is no folder here, so nobody can say more.
        let none = json!({ "busy": false, "sure": false, "notes": [] });
        assert_eq!(invoke(&w, "publish_unfinished", json!({})), Ok(none));
        assert_eq!(invoke(&w, "publish_earlier", json!({})), Ok(json!([])));
        let body = json!({ "place": "unfinished", "name": "../x", "mark": "x" });
        let e = invoke(&w, "publish_forget", body).unwrap_err();
        assert_eq!(e["kind"], "invalid", "{e}");
        let e = invoke(&w, "publish_open", json!({ "page": { "branch": "main" } })).unwrap_err();
        assert_eq!(e["kind"], "invalid", "{e}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_publish_that_is_still_prepared_does_not_start_once_the_page_is_loaded_again() {
        let w = window();
        let dir = std::env::temp_dir().join(format!("flow-editor-reload-{}", std::process::id()));
        let pack = dir.join("flows").join("lite").join("sample-pack");
        std::fs::create_dir_all(&pack).unwrap();
        let layout = json!({ "layout_version": 1, "sources": { "lite": { "path": "lite" } } });
        std::fs::write(dir.join("flows").join("flows.json"), layout.to_string()).unwrap();
        std::fs::write(pack.join("1.0.0.json"), "{}").unwrap();
        w.state::<publish::Publisher>().watch(dir.join("data"));
        let flows = std::fs::canonicalize(dir.join("flows")).unwrap();
        let turn = || invoke(&w, "publish_turn", json!({})).unwrap();
        let start = |job: &str, turn: Value| {
            let flow = json!({ "file": "lite/sample-pack/1.0.0.json", "id": "sample-pack",
                "version": "1.0.0", "text": "{}", "note": "New.", "changes": [] });
            let request = json!({ "summary": "x", "flows": [flow], "reference": [] });
            let body = json!({ "job": job, "turn": turn, "checkout": text(&flows),
                "request": request });
            invoke(&w, "publish_start", body)
        };
        // The start needs the folders, and waits for them for as long as this has them.
        let (tell, told) = std::sync::mpsc::channel();
        let app = w.app_handle().clone();
        let root = flows.clone();
        let holds = std::thread::spawn(move || {
            let checkouts = app.state::<Checkouts>();
            let mut roots = checkouts.0.lock().unwrap();
            roots.flows = Some(root);
            tell.send(()).unwrap();
            std::thread::sleep(std::time::Duration::from_secs(1));
            app.state::<publish::Publisher>().abandon();
        });
        let before = turn();
        told.recv().unwrap();
        let e = start("one", before).unwrap_err();
        holds.join().unwrap();
        assert!(e.to_string().contains("loaded again"), "{e}");
        // Nor when the start itself is taken up only after that.
        let before = turn();
        w.state::<publish::Publisher>().abandon();
        assert_ne!(turn(), before);
        let e = start("two", before).unwrap_err();
        assert!(e.to_string().contains("loaded again"), "{e}");
        for job in ["one", "two"] {
            let e = invoke(&w, "publish_read", json!({ "job": job })).unwrap_err();
            assert_eq!(e["kind"], "missing", "{e}");
        }
        assert!(!w.state::<publish::Publisher>().is_busy());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_write_goes_only_to_the_checkout_it_was_opened_from() {
        let dir = std::env::temp_dir().join(format!("flow-editor-bound-{}", std::process::id()));
        let checkout = |name: &str| {
            let root = dir.join(name);
            std::fs::create_dir_all(root.join("crates").join("tamma-workflows")).unwrap();
            flows::open_checkout("desktop", &root).unwrap()
        };
        let (old, new) = (checkout("old"), checkout("new"));
        let checkouts = Checkouts::default();
        let is_now = |root: &Path| {
            let mut roots = checkouts.0.lock().unwrap();
            roots.products.insert("desktop".into(), root.to_owned());
        };
        is_now(&old);
        let from = |checkout: &Path| Opened {
            checkout: text(checkout),
            id: "project.x".into(),
            version: "1.0.0".into(),
            file: "crates/tamma-workflows/flows/project.x/1.0.0.json".into(),
        };
        let bound = checkouts.bound("desktop", &from(&old), None).unwrap();
        assert_eq!(bound.root, old);
        is_now(&new);
        let e = checkouts.bound("desktop", &from(&old), None).unwrap_err();
        assert_eq!(e.kind, ErrorKind::CheckoutChanged);
        assert!(e.message.contains(&text(&old)), "{e}");
        assert_eq!(
            serde_json::to_value(e.kind).unwrap(),
            json!("checkout-changed")
        );
        // Also when the flows moved to the flows checkout meanwhile.
        let flows = dir.join("flows");
        std::fs::create_dir_all(&flows).unwrap();
        let layout = json!({ "layout_version": 1, "sources": { "local": { "path": "local" } } });
        std::fs::write(flows.join("flows.json"), layout.to_string()).unwrap();
        checkouts.0.lock().unwrap().flows = Some(flows);
        let e = checkouts.bound("desktop", &from(&new), None).unwrap_err();
        assert_eq!(e.kind, ErrorKind::CheckoutChanged);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_settings_name_each_checkout_as_writes_must() {
        let dir = std::env::temp_dir().join(format!("flow-editor-names-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("crates").join("tamma-workflows")).unwrap();
        let checkouts = Checkouts::default();
        // Kept in another spelling than the host's own.
        let kept = dir.join("crates").join("..");
        let mut s = json!({ "checkouts": { "desktop": kept, "lite": "/nowhere" } });
        adopt(&checkouts, &mut s);
        let named = s["checkouts"]["desktop"].as_str().unwrap();
        assert_eq!(named, text(&checkouts.place("desktop").unwrap().root));
        assert_eq!(s["checkouts"]["lite"], "/nowhere");
        // The checkout from before there was a flows checkout is Desktop's product checkout now.
        assert!(checkouts.product_checkout("desktop").is_ok());
        // One kept that cannot be opened is not taken for one never chosen.
        let e = checkouts.product_checkout("lite").unwrap_err();
        assert_eq!(e.kind, ErrorKind::Missing);
        assert!(e.message.contains("/nowhere"), "{e}");
        let e = checkouts.product_checkout("brain").unwrap_err();
        assert_eq!(e.kind, ErrorKind::NotACheckout);

        // A flows checkout that is gone stays the one chosen, and says what is wrong.
        let mut s = json!({ "flows": dir.join("gone"), "checkouts": { "desktop": dir } });
        adopt(&checkouts, &mut s);
        let e = checkouts.place("desktop").unwrap_err();
        assert!(e.message.contains("gone"), "{e}");
        assert!(checkouts.product_checkout("desktop").is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_page_may_call_the_github_commands() {
        // The tests' app has a keychain in memory, no gh, and folders of its own: nothing here
        // reaches GitHub, the owner's keychain or the owner's settings.
        let w = window();
        let status = invoke(&w, "github_status", json!({})).unwrap();
        assert_eq!(status["account"], Value::Null, "{status}");
        for cmd in [
            "github_sign_in_with_gh",
            "github_start_sign_in",
            "github_check",
            "github_update",
            "github_check_tools",
            "github_get_runner",
        ] {
            let e = invoke(
                &w,
                cmd,
                json!({
                "login": "sample-owner",
                "source": "brain",
                "shown": { "repository": "sample-org/brain", "commit": "0", "asset": 1, "size": 1 }
            }),
            )
            .unwrap_err();
            assert!(!e.to_string().contains("not allowed"), "{cmd}: {e}");
        }
        assert_eq!(invoke(&w, "github_sign_out", json!({})), Ok(Value::Null));
        assert_eq!(
            invoke(&w, "github_cancel_sign_in", json!({})),
            Ok(Value::Null)
        );
        let bad = invoke(
            &w,
            "github_open_verification",
            json!({ "url": "https://example.invalid/login/device" }),
        )
        .unwrap_err();
        assert_eq!(bad["kind"], "invalid", "{bad}");
        assert_eq!(invoke(&w, "github_tools", json!({})), Ok(json!([])));
        // Nothing is being downloaded.
        let none = invoke(&w, "github_runner_progress", json!({ "source": "lite" }));
        assert_eq!(none, Ok(Value::Null));
    }

    #[test]
    fn own_copy_is_used_only_when_no_developer_folder_is_chosen() {
        let dir = std::env::temp_dir().join(format!("flow-editor-own-copy-{}", std::process::id()));
        let copy = dir.join("copy");
        let dev = dir.join("dev");
        let dev_desktop = dir.join("dev-desktop");
        let layout = json!({ "layout_version": 1, "sources": { "local": { "path": "local" } } });
        for root in [&copy, &dev] {
            std::fs::create_dir_all(root.join("local")).unwrap();
            std::fs::write(root.join("flows.json"), layout.to_string()).unwrap();
        }
        std::fs::create_dir_all(dev_desktop.join("crates/tamma-workflows/flows")).unwrap();

        // No developer folders: uses GitHub own copy and fetched rules.
        let checkouts = Checkouts::default();
        assert!(!checkouts.has_developer_folders());
        let p = checkouts.place_with("desktop", Some(&copy)).unwrap();
        assert_eq!(p.root, std::fs::canonicalize(&copy).unwrap());
        let fetched_rules = vec![flows::ContractFile::Missing {
            name: "flow-catalog.v1.json".into(),
        }];
        assert!(read_contract_for(&checkouts, "desktop", || Some(fetched_rules.clone())).is_ok());

        // Case 1: Desktop-only developer folder + populated GitHub copy -> MUST read Desktop's
        // legacy folder, NEVER fall back to GitHub copy for flows or publishing.
        let desktop_only = Checkouts::default();
        desktop_only.0.lock().unwrap().products.insert(
            "desktop".into(),
            flows::open_checkout("desktop", &dev_desktop).unwrap(),
        );
        assert!(desktop_only.has_developer_folders());
        let p = desktop_only.place_with("desktop", Some(&copy)).unwrap();
        assert_eq!(p.root, std::fs::canonicalize(&dev_desktop).unwrap());
        let copy_str = text(&std::fs::canonicalize(&copy).unwrap());
        assert_eq!(
            desktop_only
                .for_publishing_with(&copy_str, Some(&copy))
                .unwrap_err()
                .kind,
            ErrorKind::NotACheckout
        );

        // Case 2: Flows-only developer folder + populated GitHub copy -> MUST NOT silently apply
        // GitHub copy's fetched rules.
        let flows_only = Checkouts::default();
        flows_only.0.lock().unwrap().flows = Some(dev.clone());
        assert!(flows_only.has_developer_folders());
        let p = flows_only.place_with("desktop", Some(&copy)).unwrap();
        assert_eq!(p.root, std::fs::canonicalize(&dev).unwrap());
        assert_eq!(
            read_contract_for(&flows_only, "desktop", || Some(fetched_rules))
                .unwrap_err()
                .kind,
            ErrorKind::NotACheckout
        );

        // Case 3: Lite-only developer folder + populated GitHub copy -> MUST NOT fall back to the
        // GitHub copy's flows.json or fetched runner.
        let data = dir.join("app-data");
        let gh_copy = github::copy_dir(&data);
        std::fs::create_dir_all(&gh_copy).unwrap();
        std::fs::write(
            gh_copy.join("flows.json"),
            json!({
                "layout_version": 1,
                "sources": {
                    "lite": {
                        "path": "lite",
                        "tooling": {
                            "repository": "Tam-ma/tamma-lite",
                            "released": "0123456789abcdef0123456789abcdef01234567"
                        }
                    }
                }
            })
            .to_string(),
        )
        .unwrap();
        let dev_lite = dir.join("dev-lite");
        std::fs::create_dir_all(dev_lite.join("crates/tamma-brain-core/packs")).unwrap();
        let lite_only = Checkouts::default();
        lite_only.0.lock().unwrap().products.insert(
            "lite".into(),
            flows::open_checkout("lite", &dev_lite).unwrap(),
        );
        assert!(lite_only.has_developer_folders());
        assert_eq!(flows_for_tooling(&lite_only, &data), None);
        let gh = github::GitHub::for_tests();
        let config = dir.join("config");
        assert!(matches!(
            gh.launch(
                &config,
                &data,
                flows_for_tooling(&lite_only, &data).as_deref(),
                "lite",
                github::Ask::Named
            ),
            github::Launch::NoFlows
        ));
        // With no developer folders, the GitHub copy IS used for runner resolution.
        assert_eq!(flows_for_tooling(&checkouts, &data), Some(gh_copy));
        // With a developer flows folder, that flows folder IS used.
        assert_eq!(flows_for_tooling(&flows_only, &data), Some(dev));

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Closes the window of an app where a review found this, as its button does, once for each
    /// answer: what was asked, and whether the window is closed. All of it is done by the loop
    /// itself, for the stand-in of a window can't be used by two threads.
    fn closes(found: &[Point], answers: &[Option<bool>]) -> (Vec<String>, bool) {
        closes_while(found, answers, &[])
    }

    /// The same, and `late` is what a review finds, one of them while each question is there. The
    /// person says yes to those questions first.
    fn closes_while(
        found: &[Point],
        answers: &[Option<bool>],
        late: &[Point],
    ) -> (Vec<String>, bool) {
        // Without the app's icon, which a build for development puts in the Dock when its loop
        // starts: macOS lets only the first thread do that, and a test has another one.
        let mut plain = mock_context(noop_assets());
        *plain.config_mut() = context::<MockRuntime>().config().clone();
        let app = app(mock_builder()).build(plain).unwrap();
        tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        for (file, place, message) in found {
            app.state::<publish::Publisher>()
                .found(file, place, message);
        }
        let late = late.iter().map(|p| [p.0, p.1, p.2].map(str::to_owned));
        {
            let leaving = app.state::<leave::Leaving>();
            let mut stand_in = leaving.stand_in.lock().unwrap();
            stand_in.late = late.collect();
            stand_in.answers = stand_in.late.iter().map(|_| true).collect();
        }
        let out = Arc::new(Mutex::new((vec![], true)));
        let told = out.clone();
        let mut answers: std::collections::VecDeque<_> = answers.iter().copied().collect();
        let mut turns = 0;
        app.run_return(move |app, event| {
            goes_on(app, &event);
            if let RunEvent::Exit = event {
                // What a review finds now is not taken any more, unless nobody closed the window.
                let publisher = app.state::<publish::Publisher>();
                let had = publisher.open_points().len();
                publisher.found("late.json", "/title", "It came too late.");
                let more = publisher.open_points().len() - had;
                assert_eq!(more == 0, told.lock().unwrap().1);
            }
            let leaving = app.state::<leave::Leaving>();
            let mut stand_in = leaving.stand_in.lock().unwrap();
            told.lock().unwrap().0.clone_from(&stand_in.asked);
            if !matches!(event, RunEvent::MainEventsCleared) {
                return;
            }
            // Each turn does one thing that the window was asked for: the closing, and what the
            // answer asks for.
            turns += 1;
            if turns % 2 == 1 {
                return;
            }
            let window = app.get_webview_window("main").unwrap();
            match answers.pop_front() {
                Some(answer) => {
                    stand_in.answers.extend(answer);
                    window.close().unwrap();
                }
                None => {
                    told.lock().unwrap().1 = false;
                    window.destroy().unwrap();
                }
            }
        });
        let out = out.lock().unwrap().clone();
        out
    }

    /// A file, a place in it, and what must be fixed there.
    type Point<'a> = (&'a str, &'a str, &'a str);

    const POINT: Point = ("lite/sample-pack/1.1.0.json", "/title", "It says nothing.");

    #[test]
    fn says_what_is_not_remembered_before_the_window_is_closed() {
        let (asked, closed) = closes(&[POINT], &[Some(true)]);
        let [text] = &asked[..] else {
            panic!("{asked:?}")
        };
        assert!(text.contains("will not be remembered"), "{text}");
        let line = format!("{} {}: {}", POINT.0, POINT.1, POINT.2);
        assert!(text.contains(&line), "{text}");
        assert!(closed);
    }

    #[test]
    fn the_window_stays_when_the_person_goes_back_and_asks_the_next_time() {
        let (asked, closed) = closes(&[POINT], &[Some(false), Some(false)]);
        assert_eq!((asked.len(), closed), (2, false));
    }

    #[test]
    fn the_window_can_be_closed_after_the_person_went_back() {
        let (asked, closed) = closes(&[POINT], &[Some(false), Some(true)]);
        assert_eq!((asked.len(), closed), (2, true));
    }

    #[test]
    fn nobody_is_asked_twice_at_once() {
        let (asked, closed) = closes(&[POINT], &[None, None]);
        assert_eq!((asked.len(), closed), (1, false));
    }

    #[test]
    fn closes_without_a_word_when_nothing_is_open() {
        assert_eq!(closes(&[], &[None]), (vec![], true));
    }

    #[test]
    fn a_long_list_fits_in_the_question() {
        let many: Vec<_> = (0..12)
            .map(|n| format!("{n} {}", "x".repeat(600)))
            .collect();
        let found: Vec<_> = many.iter().map(|m| (POINT.0, "/title", &**m)).collect();
        let (asked, _) = closes(&found, &[Some(true)]);
        let lines: Vec<&str> = asked[0].lines().collect();
        assert_eq!(lines.len(), 2 + 8 + 1, "{asked:?}");
        assert!(lines.iter().all(|l| l.chars().count() <= 170), "{asked:?}");
        let rest = "The whole list is in the publish window.";
        assert_eq!(lines[10], format!("and 4 more, not shown here. {rest}"));
        // One that is cut off is not shown whole either.
        let (asked, _) = closes(&found[..1], &[Some(true)]);
        assert_eq!(asked[0].lines().last(), Some(rest));
        // And with all of it there, nothing is said of a rest.
        let (asked, _) = closes(&[POINT], &[Some(true)]);
        assert!(!asked[0].contains(rest), "{asked:?}");
    }

    #[test]
    fn two_points_in_the_same_words_are_both_said() {
        let other = (POINT.0, "/steps/0", POINT.2);
        let (asked, _) = closes(&[POINT, other], &[Some(true)]);
        assert_eq!(asked[0].matches(POINT.2).count(), 2, "{asked:?}");
        assert!(asked[0].contains("/steps/0"), "{asked:?}");
    }

    #[test]
    fn what_a_review_finds_while_the_person_is_asked_is_asked_too() {
        let late = (POINT.0, "/steps/0", POINT.2);
        for goes in [true, false] {
            let (asked, closed) = closes_while(&[POINT], &[Some(goes)], &[late]);
            // One question, and one more for what came during it.
            assert_eq!((asked.len(), closed), (2, goes), "{asked:?}");
            assert!(!asked[0].contains(late.1) && asked[1].contains(late.1));
        }
    }

    #[test]
    fn what_comes_late_counts_also_when_it_is_not_among_the_shown_ones() {
        let many: Vec<_> = (0..12).map(|n| format!("/steps/{n}")).collect();
        let found: Vec<_> = many.iter().map(|m| (POINT.0, &**m, POINT.2)).collect();
        let (asked, closed) = closes_while(&found, &[Some(true)], &[POINT]);
        assert_eq!((asked.len(), closed), (2, true));
        assert!(asked[0].contains("and 4 more") && asked[1].contains("and 5 more"));
    }

    #[test]
    fn the_page_asks_what_is_open() {
        let w = window();
        let open = || invoke(&w, "publish_open_points", json!({}));
        assert_eq!(open(), Ok(json!([])));
        let (file, place, message) = POINT;
        w.state::<publish::Publisher>().found(file, place, message);
        let point = json!({ "file": file, "place": place, "message": message });
        assert_eq!(open(), Ok(json!([point])));
    }

    #[test]
    fn the_page_may_call_nothing_else() {
        let w = window();
        for cmd in [
            "plugin:dialog|open",
            "plugin:event|listen",
            "plugin:window|close",
        ] {
            let e = invoke(&w, cmd, json!({})).unwrap_err();
            assert!(e.to_string().contains("not allowed"), "{cmd}: {e}");
        }
    }
}
