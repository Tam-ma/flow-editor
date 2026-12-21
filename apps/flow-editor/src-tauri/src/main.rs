// No console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Started by git as its credential helper for the copy of the flows (or a specific product
    // repository during publish): answers it and ends.
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some(tamma_flow_editor_lib::github::copy::HELPER_ARG) {
        let rest: Vec<&str> = args.iter().skip(1).map(String::as_str).collect();
        std::process::exit(tamma_flow_editor_lib::github::helper_args(&rest));
    }
    tamma_flow_editor_lib::run()
}
