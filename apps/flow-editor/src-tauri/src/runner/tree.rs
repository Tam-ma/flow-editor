//! A started program and everything it starts, stopped together: a process group on Unix, a job
//! object on Windows.

use std::io;
use std::process::{Child, Command, ExitStatus};

/// Starts the command as the head of its own tree.
pub fn spawn(command: &mut Command) -> io::Result<(Child, Tree)> {
    imp::spawn(command)
}

pub use imp::Tree;

#[cfg(unix)]
mod imp {
    use super::*;
    use std::os::unix::process::CommandExt;
    use std::sync::Mutex;

    /// The process group the program leads. A process that leaves the group by making a session
    /// of its own is not stopped with it.
    pub struct Tree {
        group: libc::pid_t,
        /// Set before the head is reaped: from then on its number may belong to another group.
        reaped: Mutex<bool>,
    }

    /// Two that start at once could each get the other's pipes on macOS, which makes a pipe and
    /// then marks it as not to be passed on. A run would then not see its stdin end.
    static STARTING: Mutex<()> = Mutex::new(());

    pub fn spawn(command: &mut Command) -> io::Result<(Child, Tree)> {
        let child = {
            let _one = STARTING.lock().unwrap_or_else(|e| e.into_inner());
            command.process_group(0).spawn()?
        };
        let group = child.id() as libc::pid_t;
        Ok((
            child,
            Tree {
                group,
                reaped: Mutex::new(false),
            },
        ))
    }

    impl Tree {
        /// Stops every process of the tree at once.
        pub fn kill(&self) {
            let reaped = self.reaped.lock().unwrap();
            if !*reaped {
                // SAFETY: signals the group of a child not reaped yet, so the number is its own.
                unsafe { libc::killpg(self.group, libc::SIGKILL) };
            }
        }

        /// Waits for the head to end, and stops what it left running.
        pub fn wait(&self, child: &mut Child) -> io::Result<ExitStatus> {
            loop {
                // SAFETY: waitid only writes to `info`. WNOWAIT leaves the child to be reaped.
                let ended = unsafe {
                    let mut info: libc::siginfo_t = std::mem::zeroed();
                    libc::waitid(
                        libc::P_PID,
                        self.group as libc::id_t,
                        &mut info,
                        libc::WEXITED | libc::WNOWAIT,
                    )
                };
                if ended == 0 || io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                    break;
                }
            }
            self.kill();
            *self.reaped.lock().unwrap() = true;
            child.wait()
        }
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        OpenThread, ResumeThread, CREATE_NO_WINDOW, CREATE_SUSPENDED, THREAD_SUSPEND_RESUME,
    };

    /// The job the program and everything it starts are in. Windows stops them all when the job's
    /// last handle closes, so also when the editor itself is killed.
    pub struct Tree {
        job: OwnedHandle,
    }

    /// Owns a handle Windows gave, or says why it gave none.
    fn owned(handle: HANDLE) -> io::Result<OwnedHandle> {
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: the handle is open and nothing else closes it.
        Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
    }

    fn check(ok: i32) -> io::Result<()> {
        if ok == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    pub fn spawn(command: &mut Command) -> io::Result<(Child, Tree)> {
        // SAFETY: plain calls with pointers to values that live through them.
        let tree = unsafe {
            let job = owned(CreateJobObjectW(std::ptr::null(), std::ptr::null()))?;
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            check(SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ))?;
            Tree { job }
        };
        // Held still until it is in the job, so that nothing it starts can be outside of it.
        let mut child = command
            .creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW)
            .spawn()?;
        // SAFETY: both handles are open.
        let begun = check(unsafe {
            AssignProcessToJobObject(tree.job.as_raw_handle(), child.as_raw_handle())
        })
        .and_then(|()| resume(child.id()));
        if let Err(e) = begun {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e);
        }
        Ok((child, tree))
    }

    /// Lets a process started suspended run: it has one thread until then.
    fn resume(process: u32) -> io::Result<()> {
        // SAFETY: the entry's size is set, as the calls require, and each handle is closed once.
        unsafe {
            let threads = owned(CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0))?;
            let mut entry: THREADENTRY32 = std::mem::zeroed();
            entry.dwSize = size_of::<THREADENTRY32>() as u32;
            let mut more = Thread32First(threads.as_raw_handle(), &mut entry);
            while more != 0 {
                if entry.th32OwnerProcessID == process {
                    let thread = owned(OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID))?;
                    if ResumeThread(thread.as_raw_handle()) == u32::MAX {
                        return Err(io::Error::last_os_error());
                    }
                    return Ok(());
                }
                more = Thread32Next(threads.as_raw_handle(), &mut entry);
            }
        }
        Err(io::Error::other(
            "the program was started and has no thread",
        ))
    }

    impl Tree {
        /// Stops every process of the tree at once.
        pub fn kill(&self) {
            // SAFETY: the job is open as long as `self`.
            unsafe { TerminateJobObject(self.job.as_raw_handle(), 1) };
        }

        /// Waits for the head to end, and stops what it left running.
        pub fn wait(&self, child: &mut Child) -> io::Result<ExitStatus> {
            let status = child.wait();
            self.kill();
            status
        }
    }
}
