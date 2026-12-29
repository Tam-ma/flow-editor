//! One run of a program: its output in a bounded queue the page reads at its own pace, its
//! orders on stdin, and its end, which is the end of everything it started.

use super::tree::{self, Tree};
use serde::Serialize;
use std::collections::VecDeque;
use std::ffi::OsString;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// What comes back from a run, in order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Output {
    Line {
        text: String,
    },
    Stderr {
        text: String,
    },
    /// A line longer than is passed on, and how long it was.
    Cut {
        bytes: u64,
    },
    /// Something the host has to say.
    Note {
        text: String,
    },
    /// The last one. No code when the program was stopped.
    Exit {
        code: Option<i32>,
    },
}

impl Output {
    fn size(&self) -> usize {
        match self {
            Output::Line { text } | Output::Stderr { text } | Output::Note { text } => text.len(),
            _ => 0,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// The longest line passed on, in bytes.
    pub line: usize,
    /// How much may wait to be read. A program that writes more waits, as at any full pipe.
    pub waiting: usize,
    pub waiting_bytes: usize,
    /// How much a run may write at all before it is stopped.
    pub total: u64,
    /// How long an aborted program has to end by itself.
    pub grace: Duration,
    /// How long an order may take to be written, or the rest of the input once the program has
    /// ended. Longer is a program that does not read them.
    pub order: Duration,
    /// How long one that was stopped may take to be gone.
    pub end: Duration,
}

pub const LIMITS: Limits = Limits {
    line: 1024 * 1024,
    waiting: 4096,
    waiting_bytes: 8 * 1024 * 1024,
    total: 128 * 1024 * 1024,
    grace: Duration::from_secs(3),
    order: Duration::from_secs(5),
    end: Duration::from_secs(5),
};

/// All that a program gets of the editor's own environment: where programs are, and where the
/// person's and the temporary files go. What else is there, such as a token, stays here.
#[cfg(not(windows))]
pub(crate) const ENVIRONMENT: &[&str] = &["PATH", "HOME", "TMPDIR"];
#[cfg(windows)]
pub(crate) const ENVIRONMENT: &[&str] =
    &["PATH", "USERPROFILE", "LOCALAPPDATA", "TEMP", "SYSTEMROOT"];

/// What to start. The arguments go to the program as they are: there is no shell.
pub struct Spec {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub dir: PathBuf,
    /// Besides [`ENVIRONMENT`].
    pub env: Vec<(OsString, OsString)>,
    /// What it reads on stdin, to its end. Such a program takes no orders, and an exit code of 0
    /// does not say that it read all of it: [`Process::input_taken`] does.
    pub input: Option<Vec<u8>>,
}

#[derive(Default)]
struct Waiting {
    out: VecDeque<Output>,
    bytes: usize,
    total: u64,
    /// Nobody will read any more: what comes is dropped.
    shut: bool,
}

struct Queue {
    waiting: Mutex<Waiting>,
    changed: Condvar,
    limits: Limits,
}

impl Queue {
    fn is_full(&self, w: &Waiting) -> bool {
        w.out.len() >= self.limits.waiting || w.bytes >= self.limits.waiting_bytes
    }

    /// Adds one, once there is room for it.
    fn push(&self, o: Output) {
        let mut w = self.waiting.lock().unwrap();
        while self.is_full(&w) && !w.shut {
            w = self.changed.wait(w).unwrap();
        }
        if w.shut {
            return;
        }
        w.bytes += o.size();
        w.out.push_back(o);
        self.changed.notify_all();
    }

    /// Counts what was read from the program; whether it is still within the limit.
    fn count(&self, bytes: u64) -> bool {
        let mut w = self.waiting.lock().unwrap();
        w.total += bytes;
        w.total <= self.limits.total
    }

    fn take(&self, wait: Duration) -> Vec<Output> {
        let until = Instant::now() + wait;
        let mut w = self.waiting.lock().unwrap();
        while w.out.is_empty() {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return vec![];
            }
            w = self.changed.wait_timeout(w, left).unwrap().0;
        }
        w.bytes = 0;
        self.changed.notify_all();
        w.out.drain(..).collect()
    }

    fn shut(&self) {
        self.waiting.lock().unwrap().shut = true;
        self.changed.notify_all();
    }
}

/// Whether the run has ended, and those waiting for it.
#[derive(Default)]
struct Over(Mutex<bool>, Condvar);

impl Over {
    fn set(&self) {
        *self.0.lock().unwrap() = true;
        self.1.notify_all();
    }

    fn wait(&self, at_most: Duration) -> bool {
        let over = self.0.lock().unwrap();
        *self.1.wait_timeout_while(over, at_most, |o| !*o).unwrap().0
    }
}

/// A program running, or ended with output still to read.
pub struct Process {
    queue: Arc<Queue>,
    tree: Arc<Tree>,
    over: Arc<Over>,
    /// It was stopped by the host, so its exit code says nothing.
    stopped: Arc<AtomicBool>,
    orders: SyncSender<(String, SyncSender<io::Result<()>>)>,
    /// How the writing of its input ended; none when it was given none.
    input: Option<Mutex<Receiver<io::Result<()>>>>,
}

impl Process {
    /// Starts the program. What `keep` makes of its process id is dropped once the whole tree has
    /// ended: its files.
    pub fn start<K: Send + 'static>(
        spec: Spec,
        limits: Limits,
        keep: impl FnOnce(u32) -> K,
    ) -> io::Result<Process> {
        let mut command = Command::new(&spec.program);
        command
            .args(&spec.args)
            .current_dir(&spec.dir)
            .env_clear()
            .envs(
                ENVIRONMENT
                    .iter()
                    .filter_map(|name| Some((name, std::env::var_os(name)?))),
            )
            .envs(spec.env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let (mut child, tree) = tree::spawn(&mut command)?;
        let keep = keep(child.id());
        let (mut stdin, stdout, stderr) = (
            child.stdin.take(),
            child.stdout.take().expect("stdout is piped"),
            child.stderr.take().expect("stderr is piped"),
        );
        let tree = Arc::new(tree);
        let queue = Arc::new(Queue {
            waiting: Mutex::default(),
            changed: Condvar::new(),
            limits,
        });
        let over = Arc::new(Over::default());
        let stopped = Arc::new(AtomicBool::new(false));
        let (orders, ordered) = sync_channel::<(String, SyncSender<io::Result<()>>)>(64);

        let (wrote, input) = sync_channel(1);
        let input = spec.input.is_some().then(|| Mutex::new(input));
        // A program that does not read its stdin holds up this thread, not the page.
        std::thread::spawn(move || {
            if let Some(input) = spec.input {
                let Some(mut stdin) = stdin else {
                    return;
                };
                let written = stdin.write_all(&input).and_then(|()| stdin.flush());
                // Its end is a part of it: the program reads up to there.
                drop(stdin);
                let _ = wrote.send(written);
                return;
            }
            let Some(stdin) = &mut stdin else {
                return;
            };
            for (line, done) in ordered {
                let written = stdin
                    .write_all(format!("{line}\n").as_bytes())
                    .and_then(|()| stdin.flush());
                let failed = written.is_err();
                let _ = done.send(written);
                if failed {
                    return;
                }
            }
        });
        let reader = |from: Box<dyn Read + Send>, as_output: fn(String) -> Output| {
            let (queue, tree, stopped) = (queue.clone(), tree.clone(), stopped.clone());
            std::thread::spawn(move || {
                read_lines(BufReader::new(from), &queue, as_output, || {
                    if !stopped.swap(true, Ordering::SeqCst) {
                        queue.push(Output::Note {
                            text: format!(
                                "the runner wrote more than {} MB, so it was stopped",
                                queue.limits.total / (1024 * 1024)
                            ),
                        });
                    }
                    tree.kill();
                })
            })
        };
        let readers = [
            reader(Box::new(stdout), |text| Output::Line { text }),
            reader(Box::new(stderr), |text| Output::Stderr { text }),
        ];
        {
            let (queue, tree, over, stopped) =
                (queue.clone(), tree.clone(), over.clone(), stopped.clone());
            std::thread::spawn(move || {
                let status = tree.wait(&mut child);
                drop(keep);
                over.set();
                if !finish_reading(&readers, &queue) {
                    queue.push(Output::Note {
                        text: "what the runner wrote did not end with it, so a part may be missing"
                            .into(),
                    });
                }
                let code = match status {
                    Ok(s) if !stopped.load(Ordering::SeqCst) => s.code(),
                    _ => None,
                };
                queue.push(Output::Exit { code });
            });
        }
        Ok(Process {
            queue,
            tree,
            over,
            stopped,
            orders,
            input,
        })
    }

    /// What came since the last call, waiting up to `wait` for something.
    pub fn read(&self, wait: Duration) -> Vec<Output> {
        self.queue.take(wait)
    }

    pub fn is_over(&self) -> bool {
        self.over.wait(Duration::ZERO)
    }

    /// Whether all of its input was written and closed. It is asked once, after the program has
    /// ended, and waits for the answer: the end of the program may be known before it. An error is
    /// a program that did not take all of it, whatever its exit code says.
    pub fn input_taken(&self) -> io::Result<()> {
        let Some(input) = &self.input else {
            return Ok(());
        };
        let at_most = self.queue.limits.order;
        match input.lock().unwrap().recv_timeout(at_most) {
            Ok(written) => written,
            Err(_) => Err(io::Error::other("nobody can say how much of it was read")),
        }
    }

    /// Writes one line to the program's stdin, after those before it. Done once it is written.
    pub fn order(&self, line: String) -> io::Result<()> {
        let (done, written) = sync_channel(1);
        self.orders
            .try_send((line, done))
            .map_err(|_| io::Error::other("the runner takes no more orders"))?;
        match written.recv_timeout(self.queue.limits.order) {
            Ok(written) => written,
            Err(_) => Err(io::Error::other("the runner does not read its orders")),
        }
    }

    /// Gives the order to abort, and stops the program when it has not ended after the grace
    /// period, also when it never got the order.
    pub fn abort(&self, line: String) -> io::Result<()> {
        let (over, tree, stopped) = (self.over.clone(), self.tree.clone(), self.stopped.clone());
        let grace = self.queue.limits.grace;
        std::thread::spawn(move || {
            if !over.wait(grace) {
                stopped.store(true, Ordering::SeqCst);
                tree.kill();
            }
        });
        self.order(line)
    }

    /// Stops the whole tree now, and waits a moment for its end: whether it came.
    pub fn stop(&self) -> bool {
        self.stopped.store(true, Ordering::SeqCst);
        self.queue.shut();
        self.tree.kill();
        self.over.wait(self.queue.limits.end)
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.queue.shut();
        if !self.is_over() {
            self.stop();
        }
    }
}

/// How long a pipe may stay open and silent after the program and its tree have ended. Only a
/// process that left the tree can hold it.
const SILENCE: Duration = Duration::from_secs(2);

/// Waits until the readers have passed on all there is, and says whether they have.
fn finish_reading(readers: &[std::thread::JoinHandle<()>], queue: &Queue) -> bool {
    let mut silent = Duration::ZERO;
    let pause = Duration::from_millis(20);
    while readers.iter().any(|r| !r.is_finished()) && silent < SILENCE {
        std::thread::sleep(pause);
        let w = queue.waiting.lock().unwrap();
        // While the page has yet to make room, the readers wait for it and not for the pipe.
        silent = if queue.is_full(&w) && !w.shut {
            Duration::ZERO
        } else {
            silent + pause
        };
    }
    readers.iter().all(|r| r.is_finished())
}

/// Passes on each line, or that one was too long. Calls `flood` once it is too much in all.
fn read_lines(
    mut from: impl BufRead,
    queue: &Queue,
    as_output: fn(String) -> Output,
    flood: impl Fn(),
) {
    let mut line: Vec<u8> = vec![];
    let mut length = 0u64;
    let mut flooded = false;
    let pass_on = |line: &mut Vec<u8>, length: &mut u64| {
        if *length > queue.limits.line as u64 {
            queue.push(Output::Cut { bytes: *length });
        } else {
            let text = String::from_utf8_lossy(line);
            let text = text.trim_end_matches('\r');
            if !text.is_empty() {
                queue.push(as_output(text.to_owned()));
            }
        }
        line.clear();
        *length = 0;
    };
    loop {
        let (used, ends) = match from.fill_buf() {
            Ok([]) => break,
            Ok(buf) => {
                let end = buf.iter().position(|b| *b == b'\n');
                let part = &buf[..end.unwrap_or(buf.len())];
                length += part.len() as u64;
                if length <= queue.limits.line as u64 {
                    line.extend_from_slice(part);
                }
                (part.len() + usize::from(end.is_some()), end.is_some())
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => {
                // What came so far may be taken for all of it.
                queue.push(Output::Note {
                    text: format!("the rest of what the runner wrote could not be read: {e}"),
                });
                break;
            }
        };
        from.consume(used);
        if !flooded && !queue.count(used as u64) {
            flooded = true;
            flood();
        }
        if ends && !flooded {
            pass_on(&mut line, &mut length);
        }
    }
    if length > 0 && !flooded {
        pass_on(&mut line, &mut length);
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;

    /// The tests start this same test program again as the program to run: `child` below does
    /// what `CHILD` says, so they are the same on every system.
    const CHILD: &str = "FLOW_EDITOR_TEST_CHILD";
    const FILE: &str = "FLOW_EDITOR_TEST_FILE";

    pub fn spec(what: &str, file: &Path) -> Spec {
        Spec {
            program: std::env::current_exe().unwrap(),
            args: ["--exact", "runner::process::tests::child", "--nocapture"]
                .map(OsString::from)
                .into(),
            dir: std::env::temp_dir(),
            env: vec![(CHILD.into(), what.into()), (FILE.into(), file.into())],
            input: None,
        }
    }

    fn scratch(name: &str) -> PathBuf {
        let p =
            std::env::temp_dir().join(format!("flow-editor-process-{}-{name}", std::process::id()));
        let _ = fs::remove_file(&p);
        p
    }

    /// Writes to the file again and again, so that a test can tell whether it still runs.
    fn beat(file: &Path) -> ! {
        let mut n = 0u64;
        loop {
            n += 1;
            let _ = fs::write(file, n.to_string());
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn still_beats(file: &Path) -> bool {
        let before = fs::read_to_string(file);
        std::thread::sleep(Duration::from_millis(400));
        before.ok() != fs::read_to_string(file).ok()
    }

    /// Not a test by itself: what the started program does.
    #[test]
    fn child() {
        let Ok(what) = std::env::var(CHILD) else {
            return;
        };
        let file = PathBuf::from(std::env::var_os(FILE).unwrap_or_default());
        let say = |s: &str| {
            let mut out = io::stdout();
            let _ = writeln!(out, "{s}").and_then(|()| out.flush());
        };
        let grandchild = || {
            let s = spec("beat", &file);
            Command::new(s.program)
                .args(s.args)
                .envs(s.env)
                .stdin(Stdio::null())
                .spawn()
                .unwrap()
        };
        match what.as_str() {
            "beat" => beat(&file),
            "say" => {
                eprintln!("a warning");
                say("\nfirst");
                say("second");
                std::process::exit(7);
            }
            "tree" => {
                // Left behind on purpose: ending it is what the host is tested for.
                #[allow(clippy::zombie_processes)]
                let _child = grandchild();
                while !file.exists() {
                    std::thread::sleep(Duration::from_millis(10));
                }
                say("\nready");
                std::thread::sleep(Duration::from_secs(60));
            }
            "leave" => {
                let _child = grandchild();
                while !file.exists() {
                    std::thread::sleep(Duration::from_millis(10));
                }
                std::process::exit(0);
            }
            #[cfg(unix)]
            "left" => {
                use std::os::unix::process::CommandExt;
                // It has the output, and is in no group that ends with this one.
                #[allow(clippy::zombie_processes)]
                let child = Command::new("sleep")
                    .arg("60")
                    .process_group(0)
                    .spawn()
                    .unwrap();
                fs::write(&file, child.id().to_string()).unwrap();
                say("\nfine");
                std::process::exit(0);
            }
            "environment" => {
                say("");
                for (name, _) in std::env::vars_os() {
                    say(&format!("has {}", name.to_string_lossy()));
                }
                std::process::exit(0);
            }
            "deaf" => {
                // Closes its stdin and goes on.
                #[cfg(unix)]
                // SAFETY: nothing here reads stdin.
                unsafe {
                    libc::close(0);
                }
                say("\nready");
                std::thread::sleep(Duration::from_secs(60));
            }
            "part" | "whole" => {
                let mut start = [0; 100];
                io::stdin().read_exact(&mut start).unwrap();
                if what == "whole" {
                    io::copy(&mut io::stdin(), &mut io::sink()).unwrap();
                }
                say("\nfine");
                std::process::exit(0);
            }
            "echo" => {
                say("\nready");
                for line in io::stdin().lines() {
                    let line = line.unwrap();
                    say(&format!("got {line}"));
                    if line == "abort" {
                        std::process::exit(4);
                    }
                }
            }
            "long" => {
                say("");
                say(&"x".repeat(5000));
                say("after");
                std::process::exit(0);
            }
            "many" => {
                say("");
                for i in 0..20_000 {
                    println!("line {i}");
                }
                let _ = fs::write(&file, "done");
                std::process::exit(0);
            }
            other => panic!("no such child: {other}"),
        }
    }

    const SOON: Duration = Duration::from_secs(20);

    /// The event lines of the rest of the run, without what the test program itself prints.
    fn rest(p: &Process) -> Vec<Output> {
        let mut all = vec![];
        let until = Instant::now() + SOON;
        while !matches!(all.last(), Some(Output::Exit { .. })) {
            assert!(Instant::now() < until, "the run has not ended: {all:?}");
            all.extend(p.read(Duration::from_millis(200)));
        }
        all.retain(|o| !matches!(o, Output::Line { text } if text.starts_with("running ")));
        all
    }

    fn until_line(p: &Process, want: &str) {
        let until = Instant::now() + SOON;
        while Instant::now() < until {
            let got = p.read(Duration::from_millis(200));
            if got
                .iter()
                .any(|o| matches!(o, Output::Line { text } if text == want))
            {
                return;
            }
        }
        panic!("never said {want}");
    }

    fn line(text: &str) -> Output {
        Output::Line { text: text.into() }
    }

    #[test]
    fn passes_on_each_line_and_the_exit_code() {
        let p = Process::start(spec("say", Path::new("")), LIMITS, |_| ()).unwrap();
        let all = rest(&p);
        assert!(all.contains(&Output::Stderr {
            text: "a warning".into()
        }));
        let lines: Vec<_> = all
            .into_iter()
            .filter(|o| !matches!(o, Output::Stderr { .. }))
            .collect();
        assert_eq!(
            lines,
            [
                line("first"),
                line("second"),
                Output::Exit { code: Some(7) }
            ]
        );
    }

    #[test]
    fn an_exit_code_of_0_does_not_hide_that_the_input_was_not_read() {
        // The end of the program and that of the writing come in any order.
        for _ in 0..10 {
            for (what, taken) in [("part", false), ("whole", true)] {
                let mut spec = spec(what, Path::new(""));
                // More than any pipe holds.
                spec.input = Some(vec![b'x'; 1024 * 1024]);
                let p = Process::start(spec, LIMITS, |_| ()).unwrap();
                assert_eq!(rest(&p), [line("fine"), Output::Exit { code: Some(0) }]);
                assert_eq!(p.input_taken().is_ok(), taken, "{what}");
            }
        }
        // One that is given nothing leaves nothing.
        let p = Process::start(spec("say", Path::new("")), LIMITS, |_| ()).unwrap();
        rest(&p);
        assert!(p.input_taken().is_ok());
    }

    #[test]
    fn stopping_it_stops_what_it_started() {
        let file = scratch("tree");
        let p = Process::start(spec("tree", &file), LIMITS, |_| ()).unwrap();
        until_line(&p, "ready");
        assert!(still_beats(&file));
        assert!(p.stop());
        assert!(p.is_over());
        assert!(!still_beats(&file));
        let _ = fs::remove_file(&file);
    }

    #[test]
    fn dropping_it_stops_what_it_started() {
        let file = scratch("drop");
        let p = Process::start(spec("tree", &file), LIMITS, |_| ()).unwrap();
        until_line(&p, "ready");
        drop(p);
        assert!(!still_beats(&file));
        let _ = fs::remove_file(&file);
    }

    #[test]
    fn what_it_leaves_running_ends_with_it() {
        let file = scratch("leave");
        let p = Process::start(spec("leave", &file), LIMITS, |_| ()).unwrap();
        assert_eq!(rest(&p).last(), Some(&Output::Exit { code: Some(0) }));
        assert!(!still_beats(&file));
        let _ = fs::remove_file(&file);
    }

    #[cfg(unix)]
    #[test]
    fn says_when_the_output_did_not_end() {
        /// It is ended with the test, however that ends.
        struct Left(PathBuf);
        impl Drop for Left {
            fn drop(&mut self) {
                let pid = fs::read_to_string(&self.0)
                    .ok()
                    .and_then(|t| t.parse().ok());
                if let Some(pid) = pid {
                    // SAFETY: only sends a signal, to what this test started.
                    unsafe { libc::kill(pid, libc::SIGKILL) };
                }
                let _ = fs::remove_file(&self.0);
            }
        }
        let left = Left(scratch("left"));
        let p = Process::start(spec("left", &left.0), LIMITS, |_| ()).unwrap();
        let all = rest(&p);
        assert!(all.contains(&line("fine")), "{all:?}");
        let [.., Output::Note { text }, Output::Exit { .. }] = &all[..] else {
            panic!("{all:?}");
        };
        assert!(text.contains("did not end"), "{text}");
    }

    #[test]
    fn orders_arrive_in_turn_and_an_abort_lets_it_end_by_itself() {
        let p = Process::start(spec("echo", Path::new("")), LIMITS, |_| ()).unwrap();
        until_line(&p, "ready");
        p.order("breakpoints a".into()).unwrap();
        p.order("resume".into()).unwrap();
        p.abort("abort".into()).unwrap();
        assert_eq!(
            rest(&p),
            [
                line("got breakpoints a"),
                line("got resume"),
                line("got abort"),
                Output::Exit { code: Some(4) }
            ]
        );
    }

    #[test]
    fn an_abort_it_does_not_heed_stops_the_tree() {
        let file = scratch("heedless");
        let limits = Limits {
            grace: Duration::from_millis(200),
            ..LIMITS
        };
        let p = Process::start(spec("tree", &file), limits, |_| ()).unwrap();
        until_line(&p, "ready");
        p.abort("abort".into()).unwrap();
        assert_eq!(rest(&p).last(), Some(&Output::Exit { code: None }));
        assert!(!still_beats(&file));
        let _ = fs::remove_file(&file);
    }

    #[test]
    fn it_gets_a_few_variables_and_nothing_else_of_the_editors() {
        std::env::set_var("FLOW_EDITOR_MADE_UP_TOKEN", "not for a runner");
        let p = Process::start(spec("environment", Path::new("")), LIMITS, |_| ()).unwrap();
        let has: Vec<String> = rest(&p)
            .into_iter()
            .filter_map(|o| match o {
                Output::Line { text } => Some(text.strip_prefix("has ")?.to_uppercase()),
                _ => None,
            })
            .collect();
        assert!(has.contains(&"PATH".into()), "{has:?}");
        // macOS gives each process one of its own.
        let strange: Vec<_> = has
            .iter()
            .filter(|n| !ENVIRONMENT.contains(&n.as_str()) && *n != CHILD && *n != FILE)
            .filter(|n| *n != "__CF_USER_TEXT_ENCODING")
            .filter(|n| std::env::var_os(n).is_some())
            .collect();
        assert!(strange.is_empty(), "{strange:?}");
        assert!(!has.contains(&"FLOW_EDITOR_MADE_UP_TOKEN".into()));
    }

    #[test]
    fn an_order_after_its_end_is_not_taken_for_given() {
        let p = Process::start(spec("say", Path::new("")), LIMITS, |_| ()).unwrap();
        rest(&p);
        assert!(p.order("resume".into()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn an_order_it_cannot_get_fails_and_an_abort_still_stops_it() {
        let limits = Limits {
            grace: Duration::from_millis(200),
            ..LIMITS
        };
        let p = Process::start(spec("deaf", Path::new("")), limits, |_| ()).unwrap();
        until_line(&p, "ready");
        assert!(p.order("resume".into()).is_err());
        assert!(p.abort("abort".into()).is_err());
        assert_eq!(rest(&p).last(), Some(&Output::Exit { code: None }));
    }

    #[test]
    fn a_line_too_long_is_cut_and_the_next_is_whole() {
        let limits = Limits {
            line: 1000,
            ..LIMITS
        };
        let p = Process::start(spec("long", Path::new("")), limits, |_| ()).unwrap();
        assert_eq!(
            rest(&p),
            [
                Output::Cut { bytes: 5000 },
                line("after"),
                Output::Exit { code: Some(0) }
            ]
        );
    }

    #[test]
    fn what_cannot_be_read_to_its_end_is_not_taken_for_all_of_it() {
        struct Breaks(&'static [u8]);
        impl Read for Breaks {
            fn read(&mut self, to: &mut [u8]) -> io::Result<usize> {
                match self.0.read(to)? {
                    0 => Err(io::Error::other("made up")),
                    n => Ok(n),
                }
            }
        }
        let queue = Queue {
            waiting: Mutex::default(),
            changed: Condvar::new(),
            limits: LIMITS,
        };
        let from = BufReader::new(Breaks(b"whole\nhal"));
        read_lines(from, &queue, |text| Output::Line { text }, || ());
        let all = queue.take(Duration::ZERO);
        assert_eq!(all[0], line("whole"));
        assert!(all.iter().any(|o| matches!(o, Output::Note { .. })));
    }

    #[test]
    fn output_nobody_reads_makes_it_wait_and_none_is_lost() {
        let file = scratch("many");
        let limits = Limits {
            waiting: 100,
            ..LIMITS
        };
        let p = Process::start(spec("many", &file), limits, |_| ()).unwrap();
        std::thread::sleep(Duration::from_millis(500));
        assert!(p.queue.waiting.lock().unwrap().out.len() <= 100);
        assert!(!file.exists(), "it did not wait");
        let all = rest(&p);
        assert_eq!(all.len(), 20_001);
        assert_eq!(all[19_999], line("line 19999"));
        let _ = fs::remove_file(&file);
    }

    #[test]
    fn too_much_output_in_all_stops_it() {
        let limits = Limits {
            total: 10_000,
            ..LIMITS
        };
        let p = Process::start(spec("many", &scratch("flood")), limits, |_| ()).unwrap();
        let all = rest(&p);
        assert!(all.len() < 2000);
        assert!(all.iter().any(|o| matches!(o, Output::Note { .. })));
        assert_eq!(all.last(), Some(&Output::Exit { code: None }));
    }
}
