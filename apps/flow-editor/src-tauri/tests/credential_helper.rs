//! The app's own program, started as git starts its credential helper: it answers with the token
//! for the flows repository on GitHub over https, and for nothing else, and never writes the
//! token anywhere but its answer. The program handles the helper's argument before any window is
//! made, so this runs without a display. The token comes from the environment, which only a debug
//! build reads (`github::copy::TEST_TOKEN`); a release build reads the keychain alone.

use std::io::Write;
use std::process::{Command, Stdio};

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
