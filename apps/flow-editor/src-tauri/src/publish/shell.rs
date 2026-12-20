//! Runs the programs of a publish, one at a time, each to its end or until the publish is
//! cancelled.

use super::tools::{Need, Tool, Tools, ENVIRONMENT};
use super::Failure;
use crate::flows::HostError;
use crate::runner::process::{Limits, Output, Process, Spec, LIMITS};
use crate::runner::Files;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// How a publish ends early.
#[derive(Debug)]
pub enum End {
    Cancelled,
    Failed(Box<Failure>),
}

impl<S: Into<String>> From<S> for End {
    fn from(message: S) -> Self {
        End::Failed(Box::new(Failure {
            message: message.into(),
            ..Failure::default()
        }))
    }
}

impl From<HostError> for End {
    fn from(e: HostError) -> Self {
        e.message.into()
    }
}

impl From<Failure> for End {
    fn from(f: Failure) -> Self {
        End::Failed(Box::new(f))
    }
}

#[derive(Default)]
struct Now {
    asked: bool,
    /// What was begun must be brought to its end: the branch is being sent.
    late: bool,
    process: Option<Arc<Process>>,
}

/// Stops what is running, and everything after it.
#[derive(Default)]
pub struct Stop(Mutex<Now>);

impl Stop {
    /// Whether it is stopped: not once the branch is being sent.
    pub fn ask(&self) -> bool {
        let process = {
            let mut now = self.0.lock().unwrap();
            if now.late {
                return false;
            }
            now.asked = true;
            now.process.take()
        };
        if let Some(p) = process {
            p.stop();
        }
        true
    }

    pub fn asked(&self) -> bool {
        self.0.lock().unwrap().asked
    }

    /// From here on it cannot be stopped; refused when it was already.
    pub fn too_late(&self) -> Result<(), End> {
        let mut now = self.0.lock().unwrap();
        if now.asked {
            return Err(End::Cancelled);
        }
        now.late = true;
        Ok(())
    }
}

/// What a program wrote, and how it ended.
#[derive(Debug, Default)]
pub struct Said {
    /// None when it was stopped.
    pub code: Option<i32>,
    pub out: String,
    /// The last lines it wrote for a person.
    pub err: Vec<String>,
}

impl Said {
    pub fn ok(&self) -> bool {
        self.code == Some(0)
    }

    /// The line that says why it failed.
    pub fn why(&self) -> String {
        let said = |start: &[&str]| {
            self.err
                .iter()
                .find(|l| start.iter().any(|s| l.starts_with(s)))
        };
        said(&["fatal: ", "error: ", "gh: ", " ! "])
            .or_else(|| self.err.iter().find(|l| !l.trim().is_empty()))
            .map_or_else(|| "it does not say why".to_owned(), |l| hidden(l.trim()))
    }
}

/// The lines kept of what a program writes for a person.
const KEPT: usize = 60;

const PROGRAM: Limits = Limits {
    // The answer of an API is one line.
    line: 8 * 1024 * 1024,
    waiting_bytes: 16 * 1024 * 1024,
    ..LIMITS
};

pub struct Shell {
    pub files: Files,
    /// Where each process is noted for the next editor, should this one crash.
    pub marks: Option<PathBuf>,
    pub stop: Arc<Stop>,
    pub tools: Tools,
    /// The protocols git may use.
    pub protocol: &'static str,
}

pub struct Run<'a> {
    pub dir: &'a Path,
    pub env: &'a [(&'a str, &'a OsStr)],
    pub at_most: Duration,
    /// Is told each line the program writes for a person.
    pub line: &'a dyn Fn(&str),
}

pub const SHORT: Duration = Duration::from_secs(60);
/// For what goes over the network.
pub const LONG: Duration = Duration::from_secs(10 * 60);

impl Shell {
    pub fn run(&self, tool: &Tool, args: &[&OsStr], run: &Run) -> Result<Said, End> {
        let name = tool.program.display().to_string();
        let mut env: Vec<(OsString, OsString)> = ENVIRONMENT
            .iter()
            .filter_map(|n| Some((n.into(), std::env::var_os(n)?)))
            .collect();
        env.push(("PATH".into(), self.tools.path.clone()));
        env.extend(run.env.iter().map(|(k, v)| (k.into(), v.into())));
        let spec = Spec {
            program: tool.program.clone(),
            args: tool
                .first
                .iter()
                .map(OsString::as_os_str)
                .chain(args.iter().copied())
                .map(OsStr::to_owned)
                .collect(),
            dir: run.dir.to_owned(),
            env,
        };
        let process = {
            // Held until the process is there to be stopped.
            let mut now = self.stop.0.lock().unwrap();
            if now.asked {
                return Err(End::Cancelled);
            }
            let keep = |_pid: u32| {
                #[cfg(unix)]
                return self
                    .marks
                    .as_ref()
                    .and_then(|dir| crate::runner::leftover::mark(dir, _pid, &self.files.dir));
            };
            let process = Process::start(spec, PROGRAM, keep)
                .map_err(|e| format!("{name} could not be started: {e}"))?;
            let process = Arc::new(process);
            now.process = Some(process.clone());
            process
        };
        let said = self.follow(&process, &name, run);
        self.stop.0.lock().unwrap().process = None;
        said
    }

    fn follow(&self, process: &Process, name: &str, run: &Run) -> Result<Said, End> {
        let until = Instant::now() + run.at_most;
        let mut said = Said::default();
        loop {
            if self.stop.asked() {
                process.stop();
                return Err(End::Cancelled);
            }
            for o in process.read(Duration::from_millis(100)) {
                match o {
                    Output::Line { text } => {
                        said.out.push_str(&text);
                        said.out.push('\n');
                    }
                    Output::Stderr { text } => {
                        (run.line)(&text);
                        said.err.push(text);
                        if said.err.len() > KEPT {
                            said.err.remove(0);
                        }
                    }
                    Output::Exit { code } => {
                        said.code = code;
                        return Ok(said);
                    }
                    Output::Cut { .. } | Output::Note { .. } => {
                        return Err(format!("{name} wrote more than was expected").into())
                    }
                }
            }
            if Instant::now() > until {
                process.stop();
                let minutes = run.at_most.as_secs() / 60;
                return Err(format!("{name} did not end in {minutes} minutes").into());
            }
        }
    }

    /// Runs git in `dir`: with no hook, no filter and no question, and over `protocol` alone,
    /// whatever the person's settings say.
    pub fn git(&self, dir: &Path, args: &[&str], at_most: Duration) -> Result<Said, End> {
        let hooks = self.files.dir.join("no-hooks");
        let hooks = format!("core.hooksPath={}", hooks.display());
        let mut all = vec!["--no-pager", "--literal-pathspecs", "-c", &hooks];
        for set in [
            "core.autocrlf=false",
            "core.fsmonitor=false",
            "core.excludesFile=",
            "core.attributesFile=",
            "commit.gpgSign=false",
            "push.gpgSign=false",
            "push.followTags=false",
            "gc.auto=0",
            "maintenance.auto=false",
        ] {
            all.extend(["-c", set]);
        }
        all.extend(args);
        let all: Vec<&OsStr> = all.iter().map(OsStr::new).collect();
        let env = [
            ("GIT_TERMINAL_PROMPT", "0"),
            ("GCM_INTERACTIVE", "never"),
            ("GIT_ALLOW_PROTOCOL", self.protocol),
            ("LC_ALL", "C"),
        ]
        .map(|(k, v)| (k, OsStr::new(v)));
        self.run(
            self.tools.get(Need::Git),
            &all,
            &Run {
                dir,
                env: &env,
                at_most,
                line: &|_| {},
            },
        )
    }

    /// What git answers, or the failure in words that start with `what`.
    pub fn asked(&self, dir: &Path, what: &str, args: &[&str]) -> Result<String, End> {
        let said = self.git(dir, args, SHORT)?;
        if said.ok() {
            Ok(said.out.trim_end().to_owned())
        } else {
            Err(format!("{what}: {}", said.why()).into())
        }
    }

    /// Asks GitHub as the person who is signed in to `gh`. The app never sees the token.
    pub fn gh(&self, args: &[&str], at_most: Duration) -> Result<Said, End> {
        let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
        let env = [
            ("GH_PROMPT_DISABLED", "1"),
            ("GH_NO_UPDATE_NOTIFIER", "1"),
            ("NO_COLOR", "1"),
        ]
        .map(|(k, v)| (k, OsStr::new(v)));
        self.run(
            self.tools.get(Need::Gh),
            &args,
            &Run {
                dir: &self.files.dir,
                env: &env,
                at_most,
                line: &|_| {},
            },
        )
    }
}

/// A text without what stands before the `@` of an address: it may be a password.
pub fn hidden(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find("://") {
        let (before, after) = rest.split_at(at + 3);
        out.push_str(before);
        let host = after
            .find(|c: char| c == '/' || c.is_whitespace() || c == '\'' || c == '"')
            .unwrap_or(after.len());
        rest = after[..host].rfind('@').map_or(after, |i| &after[i + 1..]);
    }
    out + rest
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shows_no_password_of_an_address() {
        for (text, want) in [
            ("no address", "no address"),
            ("https://a:b@c.d/e@f", "https://c.d/e@f"),
            (
                "fatal: 'https://token@c.d/e' and ssh://git@c.d/x",
                "fatal: 'https://c.d/e' and ssh://c.d/x",
            ),
            ("git@github.com:a/b", "git@github.com:a/b"),
        ] {
            assert_eq!(hidden(text), want);
        }
    }

    #[test]
    fn nothing_stops_once_it_is_too_late_and_the_other_way_round() {
        let stop = Stop::default();
        assert!(stop.too_late().is_ok());
        assert!(!stop.ask() && !stop.asked());
        let stop = Stop::default();
        assert!(stop.ask());
        assert!(matches!(stop.too_late(), Err(End::Cancelled)));
    }
}
