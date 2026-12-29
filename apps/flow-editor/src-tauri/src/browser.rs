//! Shows a page in the system's own browser, without a shell and without any other program.

use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// How long to wait for a word that it failed: what goes on longer has the page open.
const PATIENCE: Duration = Duration::from_secs(3);

/// Opens an address that the app has made or checked itself.
pub fn open(url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let (program, first): (_, &[&str]) = ("open", &[]);
    #[cfg(target_os = "windows")]
    let (program, first): (_, &[&str]) = ("rundll32", &["url.dll,FileProtocolHandler"]);
    #[cfg(all(unix, not(target_os = "macos")))]
    let (program, first): (_, &[&str]) = ("xdg-open", &[]);
    open_with(program, first, url)
}

fn open_with(program: &str, first: &[&str], url: &str) -> Result<(), String> {
    let failed = || format!("the browser could not be opened: open the address yourself, {url}");
    let mut child = Command::new(program)
        .args(first)
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| failed())?;
    let until = Instant::now() + PATIENCE;
    while Instant::now() < until {
        match child.try_wait() {
            // Windows' program does not say by how it ends whether it worked.
            Ok(Some(end)) if end.success() || cfg!(windows) => return Ok(()),
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            _ => return Err(failed()),
        }
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn hands_the_address_over_and_says_when_that_fails() {
        let dir = std::env::temp_dir().join(format!("flow-editor-browser-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (got, url) = (dir.join("got"), "https://example.invalid/pull/7");
        let script = format!("printf %s \"$0\" > '{}'", got.display());
        open_with("/bin/sh", &["-c", &script], url).unwrap();
        assert_eq!(std::fs::read_to_string(&got).unwrap(), url);
        for (program, first) in [
            ("/bin/sh", &["-c", "exit 1"][..]),
            ("/no/such/program", &[]),
        ] {
            let why = open_with(program, first, url).unwrap_err();
            assert!(why.contains(url), "{why}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
