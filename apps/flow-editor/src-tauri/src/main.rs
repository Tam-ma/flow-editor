// No console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Started by git as its credential helper for the copy of the flows: answers it and ends.
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some(tamma_flow_editor_lib::github::copy::HELPER_ARG) {
        std::process::exit(tamma_flow_editor_lib::github::helper(
            args.get(1).map(String::as_str),
        ));
    }
    tamma_flow_editor_lib::run()
}
