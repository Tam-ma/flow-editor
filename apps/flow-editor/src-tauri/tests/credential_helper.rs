//! The app's own program, started as git starts its credential helper: it answers with the token
//! for the flows repository on GitHub over https, and for nothing else, and never writes the
//! token anywhere but its answer. The program handles the helper's argument before any window is
//! made, so this runs without a display. The token comes from the environment, which only a debug
//! build reads (`github::copy::TEST_TOKEN`); a release build reads the keychain alone.
//!
//! So this file is built only in debug: a release build would read the real keychain.
#![cfg(debug_assertions)]

use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use tamma_flow_editor_lib::github::{self, copy};

const TOKEN: &str = "sample-helper-token";

/// What the program answers, what it writes for a person, and how it ends, for `op` and what git
/// writes to it.
fn helper(op: &str, asked: &str) -> (String, String, i32) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_tamma-flow-editor"))
        .args(["--flow-editor-git-credential", op])
        .env("FLOW_EDITOR_HELPER_TEST_TOKEN", TOKEN)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("the program starts");
    child
        .stdin
        .take()
        .unwrap()
        .write_all(asked.as_bytes())
        .unwrap();
    let out = child.wait_with_output().unwrap();
    (
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
        out.status.code().unwrap_or(-1),
    )
}

/// What git writes to a helper: one key=value a line, then an empty line.
fn asked(protocol: &str, host: &str, path: &str) -> String {
    format!("protocol={protocol}\nhost={host}\npath={path}\n\n")
}

/// The flows repository the program was built for.
fn flows() -> String {
    format!(
        "{}.git",
        option_env!("FLOW_EDITOR_FLOWS_REPOSITORY")
            .map(str::trim)
            .filter(|r| !r.is_empty())
            .unwrap_or("Tam-ma/flows")
    )
}

#[test]
fn it_answers_for_the_flows_repository() {
    let (out, err, code) = helper("get", &asked("https", "github.com", &flows()));
    assert_eq!(code, 0);
    assert_eq!(out, format!("username=x-access-token\npassword={TOKEN}\n"));
    assert!(!err.contains(TOKEN), "{err}");
}

#[test]
fn it_says_nothing_for_any_other_host_path_or_protocol() {
    for (protocol, host, path) in [
        ("https", "github.com", "Tam-ma/other.git".to_owned()),
        ("https", "github.com", "".to_owned()),
        ("https", "example.invalid", flows()),
        ("https", "github.com.example.invalid", flows()),
        ("http", "github.com", flows()),
        ("ssh", "github.com", flows()),
    ] {
        let (out, err, code) = helper("get", &asked(protocol, host, &path));
        assert_eq!(code, 0, "{protocol}://{host}/{path}");
        assert_eq!(out, "", "{protocol}://{host}/{path}");
        assert!(!err.contains(TOKEN), "{err}");
    }
    let (out, _, _) = helper("get", "protocol=https\nhost=github.com\n\n");
    assert_eq!(out, "", "no path: git was not told to say it");
}

#[test]
fn it_stores_and_erases_nothing() {
    for op in ["store", "erase"] {
        let given = format!(
            "{}username=x\npassword=sample-other\n\n",
            asked("https", "github.com", &flows()).trim_end_matches('\n')
        );
        let (out, err, code) = helper(op, &given);
        assert_eq!((out.as_str(), code), ("", 0), "{op}");
        assert!(!err.contains(TOKEN), "{err}");
    }
}

/// The program, copied to a folder whose name has a space and a quote in it, as a person's
/// account folder may.
fn program_in_an_awkward_place(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir()
        .join(format!("flow-editor-helper-{}-{tag}", std::process::id()))
        .join("flow editor's bin");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let from = PathBuf::from(env!("CARGO_BIN_EXE_tamma-flow-editor"));
    let to = dir.join(from.file_name().unwrap());
    std::fs::copy(&from, &to).unwrap();
    to
}

/// What real git hands over for `url`, given the settings the copy gives every git it runs, the
/// app's own helper among them, and none of this computer's.
fn git_fill(program: &std::path::Path, url: &str) -> (String, String, bool) {
    let helper = copy::app_helper(program);
    let settings = copy::credential_config(&github::url(), Some(&helper));
    let none = program.with_file_name("no-settings");
    std::fs::write(&none, "").unwrap();
    let mut git = Command::new("git");
    git.env_clear()
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", &none)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("LC_ALL", "C")
        .env(copy::TEST_TOKEN, TOKEN)
        .env("GIT_CONFIG_COUNT", settings.len().to_string());
    for name in ["PATH", "SystemRoot", "TEMP", "TMP", "HOME", "USERPROFILE"] {
        if let Some(v) = std::env::var_os(name) {
            git.env(name, v);
        }
    }
    for (n, (key, value)) in settings.iter().enumerate() {
        git.env(format!("GIT_CONFIG_KEY_{n}"), key)
            .env(format!("GIT_CONFIG_VALUE_{n}"), value);
    }
    let mut child = git
        .args(["credential", "fill"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("git starts");
    child
        .stdin
        .take()
        .unwrap()
        .write_all(format!("url={url}\n\n").as_bytes())
        .unwrap();
    let out = child.wait_with_output().unwrap();
    (
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
        out.status.success(),
    )
}

#[test]
fn real_git_with_the_copys_settings_gets_the_token_for_the_flows_repository_alone() {
    let program = program_in_an_awkward_place("flows");
    let flows = github::url();

    let (out, err, ok) = git_fill(&program, &flows);
    assert!(ok, "{err}");
    assert!(out.contains(&format!("password={TOKEN}\n")), "{out}");
    assert!(out.contains("username=x-access-token\n"), "{out}");
    assert!(!err.contains(TOKEN), "{err}");

    let other_path = flows.replace(".git", "-other.git");
    let other_host = flows.replace("github.com", "github.com.example.invalid");
    let http = flows.replace("https://", "http://");
    for url in [other_path, other_host, http] {
        let (out, err, ok) = git_fill(&program, &url);
        assert!(!ok, "{url}: git was handed a sign-in: {out}");
        assert!(!out.contains(TOKEN) && !err.contains(TOKEN), "{url}");
    }
    let _ = std::fs::remove_dir_all(program.parent().unwrap().parent().unwrap());
}

#[test]
fn real_git_with_scoped_product_repo_helper_answers_only_for_that_repo() {
    let program = program_in_an_awkward_place("product");
    let product = "https://github.com/Tam-ma/tamma-lite.git";
    let helper_cmd = copy::app_helper_for(&program, product).unwrap();
    let settings = copy::credential_config(product, Some(&helper_cmd));
    let none = program.with_file_name("no-settings-product");
    std::fs::write(&none, "").unwrap();

    let fill_for = |url: &str| {
        let mut git = Command::new("git");
        git.env_clear()
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", &none)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "never")
            .env("LC_ALL", "C")
            .env(copy::TEST_TOKEN, TOKEN)
            .env("GIT_CONFIG_COUNT", settings.len().to_string());
        for name in ["PATH", "SystemRoot", "TEMP", "TMP", "HOME", "USERPROFILE"] {
            if let Some(v) = std::env::var_os(name) {
                git.env(name, v);
            }
        }
        for (n, (key, value)) in settings.iter().enumerate() {
            git.env(format!("GIT_CONFIG_KEY_{n}"), key)
                .env(format!("GIT_CONFIG_VALUE_{n}"), value);
        }
        let mut child = git
            .args(["credential", "fill"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("git starts");
        child
            .stdin
            .take()
            .unwrap()
            .write_all(format!("url={url}\n\n").as_bytes())
            .unwrap();
        let out = child.wait_with_output().unwrap();
        (
            String::from_utf8_lossy(&out.stdout).into_owned(),
            String::from_utf8_lossy(&out.stderr).into_owned(),
            out.status.success(),
        )
    };

    let (out, err, ok) = fill_for(product);
    assert!(ok, "{err}");
    assert!(out.contains(&format!("password={TOKEN}\n")), "{out}");
    assert!(out.contains("username=x-access-token\n"), "{out}");
    assert!(!err.contains(TOKEN), "{err}");

    for other in [
        github::url(),
        "https://github.com/Tam-ma/other.git".to_owned(),
        "https://github.com.example.invalid/Tam-ma/tamma-lite.git".to_owned(),
        "http://github.com/Tam-ma/tamma-lite.git".to_owned(),
    ] {
        let (out, err, ok) = fill_for(&other);
        assert!(!ok, "{other}: git was handed a sign-in: {out}");
        assert!(!out.contains(TOKEN) && !err.contains(TOKEN), "{other}");
    }

    // Direct helper invocation with wildcard/invalid --repo must output nothing.
    for bad in ["Tam-ma/*", "Tam-ma/..", "a/b/c", "https://example.invalid/a/b"] {
        let mut child = Command::new(&program)
            .args(["--flow-editor-git-credential", "--repo", bad, "get"])
            .env(copy::TEST_TOKEN, TOKEN)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("starts");
        child
            .stdin
            .take()
            .unwrap()
            .write_all(asked("https", "github.com", "Tam-ma/tamma-lite.git").as_bytes())
            .unwrap();
        let out = child.wait_with_output().unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout), "", "{bad}");
    }

    let _ = std::fs::remove_dir_all(program.parent().unwrap().parent().unwrap());
}
