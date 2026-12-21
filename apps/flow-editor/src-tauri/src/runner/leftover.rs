//! A run that outlives its editor. A runner must stop by itself when its stdin ends, which an
//! editor that dies closes; this is for one that does not, or not at once. Each run has a small file that says who
//! runs it, removed with the run, and the next editor stops what a dead one left.
//!
//! A process id is used again in time, so a process is known by its program and its start too.
//! Windows needs none of this: the job ends with the editor (see `tree`).

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// One process, and no other one that has its number later.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Who {
    pid: libc::pid_t,
    program: PathBuf,
    /// In the system's own unit, only to be compared.
    started: u64,
}

impl Who {
    #[cfg(target_vendor = "apple")]
    fn is(pid: u32) -> Option<Who> {
        use std::os::unix::ffi::OsStrExt;
        let pid = libc::pid_t::try_from(pid).ok()?;
        // SAFETY: each call writes at most the size it is given into memory that lives through it.
        unsafe {
            let mut info: libc::proc_bsdinfo = std::mem::zeroed();
            let size = size_of::<libc::proc_bsdinfo>() as libc::c_int;
            let got =
                libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&raw mut info).cast(), size);
            let mut path = [0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
            let long = libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32);
            if got != size || long <= 0 {
                return None;
            }
            Some(Who {
                pid,
                program: std::ffi::OsStr::from_bytes(&path[..long as usize]).into(),
                started: info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec,
            })
        }
    }

    #[cfg(not(target_vendor = "apple"))]
    fn is(pid: u32) -> Option<Who> {
        let dir = PathBuf::from(format!("/proc/{pid}"));
        let stat = fs::read_to_string(dir.join("stat")).ok()?;
        // The name is in parentheses and may hold anything; the start is the 20th field after it.
        let started = stat.rsplit_once(')')?.1.split_whitespace().nth(19)?;
        Some(Who {
            pid: pid.try_into().ok()?,
            program: fs::read_link(dir.join("exe")).ok()?,
            started: started.parse().ok()?,
        })
    }

    fn is_there(&self) -> bool {
        Who::is(self.pid as u32).as_ref() == Some(self)
    }
}

#[derive(Serialize, Deserialize)]
struct Record {
    editor: Who,
    runner: Who,
    /// The run's own folder.
    files: PathBuf,
}

/// The file of a run that goes on, removed when this is dropped.
pub struct Mark(PathBuf);

impl Drop for Mark {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Says in `dir` that this editor runs the process `runner`. None when it cannot be written: the
/// run goes on, with the runner's own word that it stops.
pub fn mark(dir: &Path, runner: u32, files: &Path) -> Option<Mark> {
    let record = Record {
        editor: Who::is(std::process::id())?,
        runner: Who::is(runner)?,
        files: files.into(),
    };
    fs::create_dir_all(dir).ok()?;
    let mark = Mark(dir.join(format!("{runner}.json")));
    fs::write(&mark.0, serde_json::to_vec(&record).ok()?).ok()?;
    Some(mark)
}

/// How long what a runner started may take to end by itself once its runner is gone. Lite's gateway
/// clears itself away then, and kills what does not stop within 5 s.
pub const BY_ITSELF: Duration = Duration::from_secs(7);

/// Stops each run in `dir` whose editor is gone: its process group, and then what the runner
/// started in others, which is known by working in the run's folder. The folder is removed too.
/// Both only when `ours` knows it for a run's.
pub fn stop_leftovers(dir: &Path, ours: fn(&Path) -> bool, by_itself: Duration) {
    for file in fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = file.path();
        let record = fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Record>(&b).ok());
        if let Some(r) = &record {
            if r.editor.is_there() || !stopped(&r.runner) {
                continue;
            }
            if ours(&r.files) {
                if !cleared(&r.files, by_itself) {
                    continue;
                }
                let _ = fs::remove_dir_all(&r.files);
            }
        }
        let _ = fs::remove_file(&path);
    }
}

/// Stops the process and its group, when it is still the one that was started: whether it is gone.
fn stopped(who: &Who) -> bool {
    let until = Instant::now() + Duration::from_secs(5);
    while who.is_there() {
        if who.pid <= 1 || Instant::now() > until {
            return false;
        }
        // SAFETY: each run leads a group of its own, and this one was there a moment ago.
        unsafe { libc::killpg(who.pid, libc::SIGKILL) };
        std::thread::sleep(Duration::from_millis(20));
    }
    true
}

/// Waits for the processes that work in the folder to end, and stops those that do not: whether
/// none is left.
fn cleared(files: &Path, by_itself: Duration) -> bool {
    // Once it is gone, nobody works in it.
    let Ok(files) = fs::canonicalize(files) else {
        return true;
    };
    let began = Instant::now();
    loop {
        let left = working_in(&files);
        if left.is_empty() {
            return true;
        }
        if began.elapsed() > by_itself + Duration::from_secs(5) {
            return false;
        }
        if began.elapsed() > by_itself {
            for pid in left {
                // SAFETY: only sends a signal, to a process that was in the folder a moment ago.
                unsafe { libc::kill(pid, libc::SIGKILL) };
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The processes of this person whose current folder is in this one.
fn working_in(dir: &Path) -> Vec<libc::pid_t> {
    let me = std::process::id() as libc::pid_t;
    let is_in = |pid: &libc::pid_t| {
        *pid > 1 && *pid != me && folder_of(*pid).is_some_and(|d| d.starts_with(dir))
    };
    all().into_iter().filter(is_in).collect()
}

#[cfg(target_os = "macos")]
fn all() -> Vec<libc::pid_t> {
    let mut pids = vec![0; 1024];
    loop {
        let size = std::mem::size_of_val(&pids[..]) as libc::c_int;
        // SAFETY: writes at most the size it is given.
        let n = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), size) };
        let n = usize::try_from(n).unwrap_or(0);
        // A list that is full may not be all of them.
        if n < pids.len() {
            pids.truncate(n);
            return pids;
        }
        pids.resize(pids.len() * 2, 0);
    }
}

#[cfg(target_os = "macos")]
fn folder_of(pid: libc::pid_t) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    // SAFETY: writes at most the size it is given; the path in it ends with a zero.
    unsafe {
        let mut info: libc::proc_vnodepathinfo = std::mem::zeroed();
        let size = size_of::<libc::proc_vnodepathinfo>() as libc::c_int;
        let what = libc::PROC_PIDVNODEPATHINFO;
        let got = libc::proc_pidinfo(pid, what, 0, (&raw mut info).cast(), size);
        let path = std::ffi::CStr::from_ptr(info.pvi_cdir.vip_path.as_ptr().cast());
        (got == size && !path.is_empty())
            .then(|| std::ffi::OsStr::from_bytes(path.to_bytes()).into())
    }
}

#[cfg(not(target_os = "macos"))]
fn all() -> Vec<libc::pid_t> {
    let dir = fs::read_dir("/proc").into_iter().flatten().flatten();
    dir.filter_map(|e| e.file_name().to_str()?.parse().ok())
        .collect()
}

#[cfg(not(target_os = "macos"))]
fn folder_of(pid: libc::pid_t) -> Option<PathBuf> {
    fs::read_link(format!("/proc/{pid}/cwd")).ok()
}

/// Makes the marks in `dir` those of an editor that was killed.
#[cfg(test)]
pub fn as_if_killed(dir: &Path) {
    for file in fs::read_dir(dir).unwrap().flatten() {
        let mut record: Record = serde_json::from_slice(&fs::read(file.path()).unwrap()).unwrap();
        record.editor.started += 1;
        fs::write(file.path(), serde_json::to_vec(&record).unwrap()).unwrap();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::process::CommandExt;
    use std::process::{Child, Command};

    const A_MOMENT: Duration = Duration::from_millis(300);

    fn sleeper() -> Child {
        Command::new("sleep")
            .arg("60")
            .process_group(0)
            .spawn()
            .unwrap()
    }

    /// A folder with the mark of a run, changed by `with`; and whether it was stopped.
    fn left(name: &str, with: impl FnOnce(&mut Record)) -> (bool, bool, bool) {
        let dir =
            std::env::temp_dir().join(format!("flow-editor-left-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let files = dir.join("files");
        fs::create_dir_all(&files).unwrap();
        let marks = dir.join("runs");
        let mut runner = sleeper();
        let mark = mark(&marks, runner.id(), &files).unwrap();
        let mut record: Record = serde_json::from_slice(&fs::read(&mark.0).unwrap()).unwrap();
        with(&mut record);
        fs::write(&mark.0, serde_json::to_vec(&record).unwrap()).unwrap();
        // As its parent this test has to reap it: until then it is there, and has no program.
        stop_leftovers(&marks, |p| p.ends_with("files"), A_MOMENT);
        let ended = matches!(runner.try_wait(), Ok(Some(_)));
        let got = (ended, files.exists(), mark.0.exists());
        let _ = runner.kill();
        let _ = runner.wait();
        let _ = fs::remove_dir_all(&dir);
        got
    }

    #[test]
    fn a_run_whose_editor_is_gone_is_stopped_and_cleaned_up() {
        let gone = left("gone", |r| r.editor.started += 1);
        assert_eq!(gone, (true, false, false));
    }

    /// As Lite's gateway: in a process group of its own, and in a folder of the run's.
    #[test]
    fn what_the_runner_started_outside_its_group_is_stopped_too() {
        for dead_already in [false, true] {
            let dir = std::env::temp_dir().join(format!(
                "flow-editor-left-{}-gateway-{dead_already}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&dir);
            let files = dir.join("files");
            fs::create_dir_all(files.join("tmp/gateway")).unwrap();
            let helper = "use POSIX; setpgrp(0, 0); $SIG{TERM} = 'IGNORE'; sleep 60";
            let script =
                format!("(cd tmp/gateway && exec perl -e '{helper}') & echo $! > pid; wait");
            let mut runner = Command::new("sh")
                .args(["-c", &script])
                .current_dir(&files)
                .process_group(0)
                .spawn()
                .unwrap();
            let until = Instant::now() + Duration::from_secs(10);
            let gateway = loop {
                let pid = fs::read_to_string(files.join("pid")).unwrap_or_default();
                let pid = pid.trim().parse::<u32>().ok();
                let own = |pid: &u32| unsafe { libc::getpgid(*pid as i32) } == *pid as i32;
                if let Some(pid) = pid.filter(own) {
                    break pid;
                }
                assert!(Instant::now() < until, "it did not start");
                std::thread::sleep(Duration::from_millis(20));
            };
            let marks = dir.join("runs");
            let mark = mark(&marks, runner.id(), &files).unwrap();
            as_if_killed(&marks);
            if dead_already {
                runner.kill().unwrap();
                runner.wait().unwrap();
            }
            assert!(Who::is(gateway).is_some());
            stop_leftovers(&marks, |p| p.ends_with("files"), A_MOMENT);
            let left = Who::is(gateway).is_some();
            let _ = Command::new("kill")
                .args(["-9", &gateway.to_string()])
                .status();
            let _ = runner.wait();
            assert!(!left, "the gateway is left, dead already: {dead_already}");
            assert!(!files.exists() && !mark.0.exists());
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn a_run_of_an_editor_that_is_there_goes_on() {
        assert_eq!(left("there", |_| ()), (false, true, true));
    }

    #[test]
    fn another_process_with_the_same_number_is_left_alone() {
        for (name, change) in [
            ("start", (|r| r.runner.started += 1) as fn(&mut Record)),
            ("program", |r| r.runner.program = "/bin/other".into()),
        ] {
            let (ended, files, mark) = left(name, |r| {
                r.editor.started += 1;
                change(r);
            });
            assert_eq!((ended, files, mark), (false, false, false), "{name}");
        }
    }

    #[test]
    fn a_file_that_is_no_mark_is_dropped() {
        let dir = std::env::temp_dir().join(format!("flow-editor-left-{}-odd", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("1.json"), "{").unwrap();
        stop_leftovers(&dir, |_| true, A_MOMENT);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        stop_leftovers(&dir.join("none"), |_| true, A_MOMENT);
        let _ = fs::remove_dir_all(&dir);
    }
}
