// The app's own commands, each allowed by a permission the capability lists: a command left out
// of capabilities/default.json cannot be called from the page.
const COMMANDS: &[&str] = &[
    "app_ready",
    "load_settings",
    "check_checkout",
    "set_checkout",
    "save_panels",
    "save_mode",
    "read_contract",
    "list_flows",
    "flow_path",
    "read_flow",
    "read_published",
    "write_flow",
    "pick_folder",
    "import_file",
    "export_file",
    "runner_status",
    "pick_project",
    "pick_recording",
    "save_stand_ins",
    "open_stand_ins",
    "run_start",
    "run_read",
    "run_order",
    "run_stop",
    "run_reserve",
    "pick_runner",
    "forget_runner",
    "github_status",
    "github_sign_in_with_gh",
    "github_start_sign_in",
    "github_sign_out",
    "github_check",
    "github_update",
    "github_tools",
    "github_check_tools",
    "github_get_runner",
    "tools_start",
    "tools_read",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run the tauri build script")
}
