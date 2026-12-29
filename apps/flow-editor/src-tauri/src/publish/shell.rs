//! Runs the programs of a publish, one at a time, each to its end or until the publish is
//! cancelled.

use super::tools::{Finder, Need, Tool, Tools, ENVIRONMENT};
use super::{Failure, Fate, PublishAuth};
use crate::flows::{ErrorKind, HostError};
use crate::runner::process::{Limits, Output, Process, Spec, LIMITS};
use crate::runner::Files;
use std::ffi::{OsStr, OsString};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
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
        let fate = match e.kind {
            ErrorKind::Held => Fate::Held,
            _ => Fate::default(),
        };
        let message = e.message;
        Failure {
            message,
            fate,
            ..Failure::default()
        }
        .into()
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
    /// The editor ends: nothing is started any more, not even to clean up.
    over: bool,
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
            if now.late && !now.over {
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

    /// Stops it wherever it is, for good.
    pub fn abort(&self) {
        self.0.lock().unwrap().over = true;
        self.ask();
    }

    pub fn asked(&self) -> bool {
        self.0.lock().unwrap().asked
    }

    /// Whether it cannot be stopped any more, for something may be sent.
    pub fn is_late(&self) -> bool {
        self.0.lock().unwrap().late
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
    /// Why it is not known to have read all that it was given on stdin, when it is not.
    pub unread: Option<String>,
}

impl Said {
    /// It ended well, with all it was given: what it says after a part of that is of the part only.
    pub fn ok(&self) -> bool {
        self.code == Some(0) && self.unread.is_none()
    }

    /// The line that says why it failed.
    pub fn why(&self) -> String {
        if let (Some(0), Some(unread)) = (self.code, &self.unread) {
            return format!("it did not read all that it was given ({unread})");
        }
        let said = |start: &[&str]| {
            self.err
                .iter()
                .find(|l| start.iter().any(|s| l.starts_with(s)))
        };
        said(&["fatal: ", "error: ", "gh: ", " ! "])
            .or_else(|| self.err.iter().find(|l| !l.trim().is_empty()))
            .map_or_else(|| "it does not say why".to_owned(), |l| l.trim().to_owned())
    }
}

/// The lines kept of what a program writes for a person.
pub const KEPT: usize = 60;

const PROGRAM: Limits = Limits {
    // The answer of an API is one line.
    line: 8 * 1024 * 1024,
    waiting_bytes: 16 * 1024 * 1024,
    ..LIMITS
};

pub struct Shell {
    pub files: Files,
    /// How long one thing over the network may take.
    pub network: Duration,
    /// Where each process is noted for the next editor, should this one crash.
    pub marks: Option<PathBuf>,
    pub stop: Arc<Stop>,
    pub tools: Tools,
    /// The protocols git may use.
    pub protocol: &'static str,
    /// How git and GitHub API calls authenticate.
    pub auth: PublishAuth,
}

pub struct Run<'a> {
    pub dir: &'a Path,
    pub env: Vec<(OsString, OsString)>,
    pub at_most: Duration,
    /// Is told each line the program writes for a person.
    pub line: &'a dyn Fn(&str),
    /// How much it may write, in bytes: for a person or a program.
    pub most: usize,
    /// What it reads on stdin. It is in no file.
    pub input: Option<&'a [u8]>,
}

impl Default for Run<'_> {
    fn default() -> Self {
        Run {
            dir: Path::new("."),
            env: vec![],
            at_most: SHORT,
            line: &|_| {},
            most: 64 * 1024 * 1024,
            input: None,
        }
    }
}

pub const SHORT: Duration = Duration::from_secs(60);
/// For what goes over the network.
pub const LONG: Duration = Duration::from_secs(10 * 60);

/// What git is told in every repository of a publish: no hook, no filter, no signature, nothing
/// that changes a file, and no other address than the one it is given.
const SETTINGS: [(&str, &str); 13] = [
    ("core.autocrlf", "false"),
    ("core.fsmonitor", "false"),
    ("core.excludesFile", ""),
    ("core.attributesFile", ""),
    ("core.longpaths", "true"),
    ("commit.gpgSign", "false"),
    ("push.gpgSign", "false"),
    ("push.followTags", "false"),
    ("gc.auto", "0"),
    ("maintenance.auto", "false"),
    ("http.followRedirects", "false"),
    ("init.templateDir", ""),
    // The one Windows brings knows the certificates this computer trusts.
    #[cfg(windows)]
    ("http.sslBackend", "schannel"),
    #[cfg(not(windows))]
    ("advice.detachedHead", "false"),
];

fn pair(name: &str, value: impl Into<OsString>) -> (OsString, OsString) {
    (name.into(), value.into())
}

/// What comes before the words of every git.
const FIRST: [&str; 2] = ["--no-pager", "--literal-pathspecs"];

impl Shell {
    /// A folder of its own, and the programs needed, or all that are missing.
    pub fn open(
        finder: &Finder,
        needs: &[Need],
        protocol: &'static str,
        network: Duration,
        marks: Option<PathBuf>,
        stop: Arc<Stop>,
    ) -> Result<Shell, End> {
        let mut shell = Shell {
            files: Files::new().map_err(|e| format!("no temporary folder could be made: {e}"))?,
            network,
            marks,
            stop,
            tools: Tools::none(finder),
            protocol,
            auth: PublishAuth::DefaultGh,
        };
        let found = finder.find(needs, &|tool, args| shell.answer(tool, args));
        if shell.stop.asked() {
            return Err(End::Cancelled);
        }
        shell.tools = found.map_err(|missing| Failure {
            message: "some programs that publishing needs are missing".into(),
            missing,
            ..Failure::default()
        })?;
        Ok(shell)
    }

    /// Sets how git and GitHub API calls authenticate for this shell.
    pub fn with_auth(mut self, auth: PublishAuth) -> Self {
        self.auth = auth;
        self
    }

    pub fn run(&self, tool: &Tool, args: &[&OsStr], run: &Run) -> Result<Said, End> {
        let name = tool.program.display().to_string();
        let mut env: Vec<(OsString, OsString)> = ENVIRONMENT
            .iter()
            .filter_map(|n| Some((n.into(), std::env::var_os(n)?)))
            .collect();
        env.push(("PATH".into(), self.tools.path.clone()));
        env.extend(run.env.iter().cloned());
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
            input: run.input.map(<[u8]>::to_vec),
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

    /// What a program answers to a short question, when it does.
    pub fn answer(&self, tool: &Tool, args: &[&str]) -> Option<String> {
        let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
        let run = Run {
            dir: &self.files.dir,
            ..Run::default()
        };
        let said = self.run(tool, &args, &run).ok()?;
        said.ok().then_some(said.out)
    }

    fn follow(&self, process: &Process, name: &str, run: &Run) -> Result<Said, End> {
        let until = Instant::now() + run.at_most;
        let (mut said, mut wrote) = (Said::default(), 0);
        loop {
            if self.stop.asked() {
                process.stop();
                return Err(End::Cancelled);
            }
            for o in process.read(Duration::from_millis(100)) {
                if let Output::Line { text } | Output::Stderr { text } = &o {
                    wrote += text.len() + 1;
                    if wrote > run.most {
                        process.stop();
                        return Err(format!("{name} wrote more than was expected").into());
                    }
                }
                match o {
                    Output::Line { text } => {
                        said.out.push_str(&text);
                        said.out.push('\n');
                    }
                    Output::Stderr { text } => {
                        // Kept and shown without any sign-in.
                        let text = hidden(&text);
                        (run.line)(&text);
                        said.err.push(text);
                        if said.err.len() > KEPT {
                            said.err.remove(0);
                        }
                    }
                    Output::Exit { code } => {
                        said.code = code;
                        said.unread = process.input_taken().err().map(|e| e.to_string());
                        return Ok(said);
                    }
                    Output::Cut { .. } | Output::Note { .. } => {
                        process.stop();
                        return Err(format!(
                            "{name} wrote more than was expected, or not all of it could be read"
                        )
                        .into());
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

    /// The environment that gives git, and every git that what it runs starts, the settings of a
    /// publish and no others: none of the computer's, and none of the person's.
    pub fn settings(&self, protocols: &str, more: &[(&str, &str)]) -> Vec<(OsString, OsString)> {
        let hooks = self.files.dir.join("no-hooks");
        // An empty file: git reads it instead of the person's own.
        let none = self.files.dir.join("no-settings");
        let mut env = vec![
            pair("GIT_CONFIG_NOSYSTEM", "1"),
            pair("GIT_CONFIG_GLOBAL", none),
            pair("GIT_ATTR_NOSYSTEM", "1"),
            pair("GIT_NO_REPLACE_OBJECTS", "1"),
            pair("GIT_TERMINAL_PROMPT", "0"),
            pair("GCM_INTERACTIVE", "never"),
            pair("GIT_ALLOW_PROTOCOL", protocols),
        ];
        let all = SETTINGS.iter().chain(more);
        let mut count = 0;
        for (key, value) in all {
            env.push(pair(&format!("GIT_CONFIG_KEY_{count}"), *key));
            env.push(pair(&format!("GIT_CONFIG_VALUE_{count}"), *value));
            count += 1;
        }
        env.push(pair(&format!("GIT_CONFIG_KEY_{count}"), "core.hooksPath"));
        env.push(pair(&format!("GIT_CONFIG_VALUE_{count}"), hooks));
        env.push(pair("GIT_CONFIG_COUNT", (count + 1).to_string()));
        env
    }

    /// Runs git in `dir`, a repository of the publish, over this publish's protocol alone.
    pub fn git(&self, dir: &Path, args: &[&str], at_most: Duration) -> Result<Said, End> {
        self.git_with(dir, args, at_most, &[])
    }

    pub fn git_with(
        &self,
        dir: &Path,
        args: &[&str],
        at_most: Duration,
        more: &[(&str, &str)],
    ) -> Result<Said, End> {
        let mut env = self.settings(self.protocol, more);
        env.push(pair("LC_ALL", "C"));
        let args: Vec<&OsStr> = FIRST.iter().chain(args).map(OsStr::new).collect();
        self.run(
            self.tools.get(Need::Git),
            &args,
            &Run {
                dir,
                env,
                at_most,
                ..Run::default()
            },
        )
    }

    /// Reads a setting in the person's own checkout, as their git has it. No sign-in in an address
    /// leaves this.
    pub fn theirs(&self, dir: &Path, args: &[&str]) -> Result<Said, End> {
        let args: Vec<&OsStr> = FIRST
            .iter()
            .chain(&[
                "-c",
                "core.fsmonitor=false",
                "-c",
                "user.useConfigOnly=true",
            ])
            .chain(args)
            .map(OsStr::new)
            .collect();
        let env = vec![
            pair("GIT_TERMINAL_PROMPT", "0"),
            pair("GIT_OPTIONAL_LOCKS", "0"),
            pair("GIT_NO_LAZY_FETCH", "1"),
            pair("GIT_ALLOW_PROTOCOL", "none"),
            pair("LC_ALL", "C"),
        ];
        let mut said = self.run(
            self.tools.get(Need::Git),
            &args,
            &Run {
                dir,
                env,
                at_most: SHORT,
                ..Run::default()
            },
        )?;
        said.out = hidden(&said.out);
        Ok(said)
    }

    /// Runs a git that only reads and writes objects here: it gets `input`, and gives its answer
    /// byte for byte.
    pub fn bytes(
        &self,
        dir: &Path,
        args: &[&str],
        more: &[(&str, &str)],
        input: &[u8],
    ) -> Result<Vec<u8>, End> {
        if self.stop.asked() {
            return Err(End::Cancelled);
        }
        let tool = self.tools.get(Need::Git);
        let mut cmd = Command::new(&tool.program);
        let kept = crate::runner::process::ENVIRONMENT.iter();
        cmd.args(&tool.first)
            .args(FIRST)
            .args(args)
            .current_dir(dir)
            .env_clear()
            .envs(kept.filter_map(|n| Some((n, std::env::var_os(n)?))))
            .envs(self.settings("none", &[]))
            .envs(more.iter().copied())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("git does not start: {e}"))?;
        // Each of these reads all it gets before it writes.
        let sent = child.stdin.take().map(|mut to| to.write_all(input));
        let out = child.wait_with_output().map_err(|e| e.to_string())?;
        if !out.status.success() || !matches!(sent, Some(Ok(()))) {
            let why = hidden(String::from_utf8_lossy(&out.stderr).trim());
            return Err(format!("git {}: {why}", args[0]).into());
        }
        Ok(out.stdout)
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
        self.gh_with(args, None, at_most)
    }

    /// The same, with what it reads on its standard input.
    pub fn gh_with(
        &self,
        args: &[&str],
        input: Option<&[u8]>,
        at_most: Duration,
    ) -> Result<Said, End> {
        let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
        let env = vec![
            pair("GH_PROMPT_DISABLED", "1"),
            pair("GH_NO_UPDATE_NOTIFIER", "1"),
            pair("NO_COLOR", "1"),
        ];
        self.run(
            self.tools.get(Need::Gh),
            &args,
            &Run {
                dir: &self.files.dir,
                env,
                at_most,
                input,
                ..Run::default()
            },
        )
    }
}

/// A text without what may be a sign-in in its addresses: what stands before the `@` of the host,
/// and what comes after a `?` or a `#`. Nothing is left of one that may end its host either way.
pub fn hidden(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find("://") {
        let (before, after) = rest.split_at(at + 3);
        out.push_str(before);
        let word = after
            .find(|c: char| c.is_whitespace() || c == '\'' || c == '"')
            .unwrap_or(after.len());
        let host = after[..word].find(['/', '?', '#']).unwrap_or(word);
        let more = &after[host..word];
        if !more.starts_with('/') && more.contains('@') {
            // The host, or a part of a sign-in that has a `?` or `#` in it: nobody can say.
            out.push('…');
            rest = &after[word..];
            continue;
        }
        rest = after[..host].rfind('@').map_or(after, |i| &after[i + 1..]);
        let end = rest
            .find(|c: char| c.is_whitespace() || "'\"<>".contains(c))
            .unwrap_or(rest.len());
        if let Some(q) = rest[..end].find(['?', '#']) {
            out.push_str(&rest[..=q]);
            out.push('…');
            rest = &rest[end..];
        }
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
            (
                "at https://c.d/e?key=x&y, then https://f@g/h",
                "at https://c.d/e?… then https://g/h",
            ),
            // An address without a path: its host ends where the rest begins.
            ("https://c.d?key=private", "https://c.d?…"),
            ("https://c.d#token=private", "https://c.d#…"),
            ("https://c.d/e#token=x?y@z end", "https://c.d/e#… end"),
            ("https://user:pw@c.d", "https://c.d"),
            ("https://user:pw@c.d?key=x", "https://c.d?…"),
            ("https://user:pw@c.d#key=x", "https://c.d#…"),
            // With an `@` after that, what stands before it may be a host or a part of a sign-in.
            (
                "https://example.invalid?email=a@b.invalid&key=private",
                "https://…",
            ),
            ("https://c.d#for=a@b&token=private", "https://…"),
            ("https://token?x@c.d/e", "https://…"),
            ("https://user:1234#x@c.d/e", "https://…"),
            ("https://user:p?a<b@c.d/e", "https://…"),
            ("https://user:p@q?r@c.d/e", "https://…"),
            (
                "https://a.b?x=c@d, 'https://e:f@g.h#i' https://j.k/l https://m@n.o?p",
                "https://… 'https://g.h#…' https://j.k/l https://n.o?…",
            ),
        ] {
            assert_eq!(hidden(text), want);
        }
    }

    #[test]
    fn a_program_that_read_only_a_part_did_not_end_well() {
        let mut said = Said {
            code: Some(0),
            ..Said::default()
        };
        assert!(said.ok());
        said.unread = Some("broken pipe".into());
        assert!(!said.ok());
        assert!(said.why().contains("did not read all"), "{}", said.why());
        // One that failed says itself why.
        said.code = Some(1);
        said.err = vec!["gh: Validation Failed (HTTP 422)".into()];
        assert_eq!(said.why(), said.err[0]);
    }

    #[test]
    fn nothing_stops_once_it_is_too_late_and_the_other_way_round() {
        let stop = Stop::default();
        assert!(stop.too_late().is_ok());
        assert!(!stop.ask() && !stop.asked());
        // The end of the editor is the end of it all.
        stop.abort();
        assert!(stop.asked());
        let stop = Stop::default();
        assert!(stop.ask());
        assert!(matches!(stop.too_late(), Err(End::Cancelled)));
    }
}
