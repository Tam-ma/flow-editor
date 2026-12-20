//! The programs a publish needs. An app opened from the Finder or the Start menu has a short `PATH`
//! and no shell's, so each is looked for where its installers put it as well, and the programs
//! started get a `PATH` that has them all.

use serde::Serialize;
use std::collections::HashMap;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

/// A program to start, with the arguments that come before any others.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tool {
    pub program: PathBuf,
    pub first: Vec<OsString>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Need {
    Git,
    Gh,
    Python,
    Node,
    Dotnet,
    Cargo,
    Claude,
    Codex,
}

/// A program that is not there, or too old.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Missing {
    pub name: &'static str,
    /// What it is for, and what was found instead.
    pub why: String,
}

impl Need {
    /// The programs it may be, best first, and the arguments that come with each.
    fn names(self) -> &'static [(&'static str, &'static [&'static str])] {
        match self {
            Need::Git => &[("git", &[])],
            Need::Gh => &[("gh", &[])],
            Need::Python => &[("python3", &[]), ("py", &["-3"]), ("python", &[])],
            Need::Node => &[("node", &[])],
            Need::Dotnet => &[("dotnet", &[])],
            Need::Cargo => &[("cargo", &[])],
            Need::Claude => &[("claude", &[])],
            Need::Codex => &[("codex", &[])],
        }
    }

    fn called(self) -> &'static str {
        match self {
            Need::Git => "git 2.32 or newer",
            Need::Gh => "GitHub CLI (gh)",
            Need::Python => "Python 3.10 or newer",
            Need::Node => "Node.js",
            Need::Dotnet => ".NET SDK 8 or newer",
            Need::Cargo => "Rust (cargo)",
            Need::Claude => "Claude Code",
            Need::Codex => "Codex",
        }
    }

    fn purpose(self) -> &'static str {
        match self {
            Need::Git => "It makes the branch.",
            Need::Gh => "It signs in to GitHub and opens the pull request.",
            Need::Python | Need::Node => "The flows repository's checks need it.",
            Need::Dotnet => "Brain's checks need it.",
            Need::Cargo => "Lite's checks need it.",
            Need::Claude | Need::Codex => {
                "It is not installed, or too old for a review: update it."
            }
        }
    }

    /// What it is asked before it counts, and whether the answer will do. The first Python on a
    /// computer is often an old one, or only offers to install one.
    #[allow(clippy::type_complexity)]
    fn asked(self) -> Option<(&'static [&'static str], fn(&str) -> bool)> {
        match self {
            // An older one does not heed the settings a publish gives it, and says nothing.
            Need::Git => Some((&["--version"], |said| {
                let mut n = said
                    .split(|c: char| !c.is_ascii_digit())
                    .filter_map(|n| n.parse::<u32>().ok());
                matches!((n.next(), n.next()), (Some(major), Some(minor)) if (major, minor) >= (2, 32))
            })),
            Need::Python => Some((
                &["-c", "import sys; print(*sys.version_info[:2])"],
                |said| {
                    let mut n = said.split_whitespace().map(|n| n.parse::<u32>().ok());
                    matches!((n.next(), n.next()), (Some(Some(major)), Some(Some(minor))) if (major, minor) >= (3, 10))
                },
            )),
            Need::Dotnet => Some((&["--list-sdks"], |said| {
                said.lines().any(|l| {
                    let major = l
                        .split('.')
                        .next()
                        .and_then(|n| n.trim().parse::<u32>().ok());
                    major.is_some_and(|n| n >= 8)
                })
            })),
            // An older one would not know how to be told that it may do nothing but answer.
            Need::Claude => Some((&["--help"], |said| {
                has_all(
                    said,
                    &[
                        "--json-schema",
                        "--tools",
                        "--safe-mode",
                        "--restricted",
                        "--strict-mcp-config",
                        "--setting-sources",
                        "--no-session-persistence",
                        "--permission-prompts",
                    ],
                )
            })),
            Need::Codex => Some((&["exec", "--help"], |said| {
                has_all(
                    said,
                    &[
                        "--output-schema",
                        "--ephemeral",
                        "--ignore-user-config",
                        "--ignore-rules",
                        "--no-subagents",
                        "--disable",
                        "--sandbox",
                    ],
                )
            })),
            _ => None,
        }
    }
}

fn has_all(help: &str, options: &[&str]) -> bool {
    let has: Vec<&str> = help.split([' ', ',', '\n']).collect();
    options.iter().all(|o| has.contains(o))
}

/// Where programs are looked for.
#[derive(Debug, Clone, Default)]
pub struct Finder {
    pub dirs: Vec<PathBuf>,
    /// Programs given, not looked for: the tests' own.
    pub given: HashMap<Need, Tool>,
}

/// The programs found, and the `PATH` for them.
#[derive(Debug, Clone)]
pub struct Tools {
    found: HashMap<Need, Tool>,
    pub path: OsString,
}

impl Tools {
    /// None found yet, and where they are looked for.
    pub fn none(finder: &Finder) -> Tools {
        Tools {
            found: HashMap::new(),
            path: std::env::join_paths(&finder.dirs).unwrap_or_default(),
        }
    }

    /// One that was asked for, and found.
    pub fn get(&self, need: Need) -> &Tool {
        &self.found[&need]
    }
}

impl Finder {
    /// The folders of `PATH`, and then those that installers use.
    pub fn system() -> Finder {
        let path = std::env::var_os("PATH").unwrap_or_default();
        let mut dirs: Vec<PathBuf> = std::env::split_paths(&path)
            .filter(|d| d.is_absolute())
            .collect();
        for dir in usual() {
            if !dirs.contains(&dir) {
                dirs.push(dir);
            }
        }
        Finder {
            dirs,
            given: HashMap::new(),
        }
    }

    /// Finds every program needed, or says each that is missing. `ask` runs one and gives what it
    /// wrote, or none when it failed.
    pub fn find(
        &self,
        needs: &[Need],
        ask: &dyn Fn(&Tool, &[&str]) -> Option<String>,
    ) -> Result<Tools, Vec<Missing>> {
        let (mut found, mut missing) = (HashMap::new(), vec![]);
        for &need in needs {
            if let Some(tool) = self.given.get(&need) {
                found.insert(need, tool.clone());
                continue;
            }
            let all = self.candidates(need);
            let fits = |t: &&Tool| match need.asked() {
                None => true,
                Some((args, good)) => ask(t, args).is_some_and(|said| good(&said)),
            };
            match all.iter().find(fits) {
                Some(tool) => {
                    found.insert(need, tool.clone());
                }
                None => {
                    let other = all.first().map_or(String::new(), |t| {
                        format!(" {} is not one.", t.program.display())
                    });
                    missing.push(Missing {
                        name: need.called(),
                        why: format!("{}{other}", need.purpose()),
                    });
                }
            }
        }
        if !missing.is_empty() {
            return Err(missing);
        }
        // The folder of each program found comes first: the one that was asked is the one used.
        let mut dirs: Vec<PathBuf> = vec![];
        let own = needs
            .iter()
            .filter(|n| !self.given.contains_key(n))
            .filter_map(|n| found[n].program.parent().map(Path::to_owned));
        for dir in own.chain(self.dirs.iter().cloned()) {
            if !dirs.contains(&dir) {
                dirs.push(dir);
            }
        }
        Ok(Tools {
            found,
            path: std::env::join_paths(dirs).unwrap_or_default(),
        })
    }

    /// A program that npm has installed on Windows, where it is only a `.cmd`: not that one, since
    /// `cmd.exe` would read the arguments its own way, but what it starts.
    fn behind(&self, shim: &Path) -> Option<Tool> {
        let program = started_by(&fs::read_to_string(shim).ok()?, shim.parent()?)?;
        if !program.is_file() {
            return None;
        }
        let kind = program.extension()?.to_str()?.to_ascii_lowercase();
        let first = vec![program.clone().into_os_string()];
        match &*kind {
            "exe" => Some(Tool {
                program,
                first: vec![],
            }),
            "js" | "cjs" | "mjs" => {
                // As the `.cmd` does it: the Node beside it, or else the first there is.
                let node = format!("node{}", std::env::consts::EXE_SUFFIX);
                let beside = shim.parent()?.join(&node);
                let all = self.dirs.iter().map(|d| d.join(&node));
                let program = [beside].into_iter().chain(all).find(|p| is_program(p))?;
                Some(Tool { program, first })
            }
            _ => None,
        }
    }

    fn candidates(&self, need: Need) -> Vec<Tool> {
        let mut out = vec![];
        if cfg!(windows) && matches!(need, Need::Claude | Need::Codex) {
            for (name, _) in need.names() {
                let shims = self.dirs.iter().map(|d| d.join(format!("{name}.cmd")));
                out.extend(shims.filter_map(|s| self.behind(&s)));
            }
        }
        for (name, first) in need.names() {
            let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
            for dir in &self.dirs {
                let program = dir.join(&file);
                if is_program(&program) {
                    out.push(Tool {
                        program,
                        first: first.iter().map(Into::into).collect(),
                    });
                }
            }
        }
        out
    }
}

/// What a `.cmd` of npm starts with all the arguments it gets: the last thing on its line before
/// them, `"%dp0%\node_modules\…\x.js" %*`. Its folder is `%dp0%` or `%~dp0`.
fn started_by(text: &str, dir: &Path) -> Option<PathBuf> {
    let mut all = text.lines().filter_map(|line| {
        let line = line.trim_end().strip_suffix("%*")?.trim_end();
        let path = line.strip_suffix('"')?.rsplit_once('"')?.1;
        let path = ["%dp0%", "%~dp0"]
            .iter()
            .find_map(|d| path.strip_prefix(d))?;
        let path = path.trim_start_matches('\\');
        // What `cmd.exe` would still have to fill in is nothing to start.
        (!path.contains('%')).then(|| path.split('\\').fold(dir.to_owned(), |at, p| at.join(p)))
    });
    let first = all.next()?;
    all.all(|other| other == first).then_some(first)
}

fn is_program(file: &Path) -> bool {
    let Ok(about) = fs::metadata(file) else {
        return false;
    };
    #[cfg(unix)]
    let runs = std::os::unix::fs::PermissionsExt::mode(&about.permissions()) & 0o111 != 0;
    #[cfg(not(unix))]
    let runs = true;
    about.is_file() && runs
}

/// The folders under `dir`, those with the highest number first: `v25.2.1` before `v9.0.0`.
fn newest_in(dir: &Path) -> Vec<PathBuf> {
    let numbers = |p: &Path| -> Vec<u64> {
        let name = p.file_name().unwrap_or_default().to_string_lossy();
        name.split(|c: char| !c.is_ascii_digit())
            .filter_map(|n| n.parse().ok())
            .collect()
    };
    let mut all: Vec<PathBuf> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    all.sort_by_key(|p| std::cmp::Reverse(numbers(p)));
    all
}

#[cfg(not(windows))]
fn usual() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = ["/opt/homebrew/bin", "/usr/local/bin"]
        .map(Into::into)
        .into();
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        dirs.extend(
            [
                ".cargo/bin",
                ".dotnet",
                ".local/bin",
                ".claude/local",
                ".volta/bin",
                ".bun/bin",
                ".npm-global/bin",
            ]
            .map(|d| home.join(d)),
        );
        let node = newest_in(&home.join(".nvm/versions/node"));
        dirs.extend(node.into_iter().map(|d| d.join("bin")));
    }
    let more = [
        "/usr/local/share/dotnet",
        "/opt/homebrew/opt/dotnet@8/bin",
        "/usr/share/dotnet",
        "/usr/bin",
        "/bin",
    ];
    dirs.extend(more.map(PathBuf::from));
    dirs
}

#[cfg(windows)]
fn usual() -> Vec<PathBuf> {
    let var = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let mut dirs = vec![];
    for root in [var("ProgramFiles"), var("ProgramFiles(x86)")]
        .into_iter()
        .flatten()
    {
        dirs.extend(["Git\\cmd", "GitHub CLI", "nodejs", "dotnet"].map(|d| root.join(d)));
        // Such as `Python313`.
        dirs.extend(newest_in(&root).into_iter().filter(|d| {
            d.file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with("Python3"))
        }));
    }
    if let Some(local) = var("LOCALAPPDATA") {
        dirs.extend(newest_in(&local.join("Programs").join("Python")));
        dirs.extend(
            [
                "Programs\\Git\\cmd",
                "Programs\\GitHub CLI",
                "Microsoft\\WindowsApps",
                "Microsoft\\WinGet\\Links",
            ]
            .map(|d| local.join(d)),
        );
    }
    // Where npm puts what it installs for all projects.
    dirs.extend(var("APPDATA").map(|d| d.join("npm")));
    if let Some(home) = var("USERPROFILE") {
        dirs.extend(
            [".cargo\\bin", ".dotnet", ".local\\bin", "scoop\\shims"].map(|d| home.join(d)),
        );
    }
    if let Some(windows) = var("SystemRoot") {
        dirs.push(windows.join("System32"));
        // The Python launcher's folder.
        dirs.push(windows);
    }
    dirs
}

/// What the programs get of the editor's environment besides what any runner gets: where their own
/// files are, and how to reach the network. No name here is one a token is kept under: gh uses the
/// sign-in it keeps itself.
#[cfg(not(windows))]
pub const ENVIRONMENT: &[&str] = &[
    "USER",
    "LOGNAME",
    "LANG",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "GH_CONFIG_DIR",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "NO_PROXY",
    "no_proxy",
    "CARGO_HOME",
    "RUSTUP_HOME",
    "DOTNET_ROOT",
    "NUGET_PACKAGES",
    "DEVELOPER_DIR",
];
#[cfg(windows)]
pub const ENVIRONMENT: &[&str] = &[
    "USERNAME",
    "USERDOMAIN",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "PROGRAMDATA",
    "ALLUSERSPROFILE",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "PROGRAMW6432",
    "COMMONPROGRAMFILES",
    "SYSTEMDRIVE",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "PROCESSOR_ARCHITECTURE",
    "NUMBER_OF_PROCESSORS",
    "GH_CONFIG_DIR",
    "SSL_CERT_FILE",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "CARGO_HOME",
    "RUSTUP_HOME",
    "DOTNET_ROOT",
    "NUGET_PACKAGES",
];

#[cfg(test)]
mod tests {
    use super::*;

    fn program(dir: &Path, name: &str) {
        fs::create_dir_all(dir).unwrap();
        let file = dir.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
        fs::write(&file, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    #[test]
    fn names_every_program_that_is_missing_and_takes_the_first_that_will_do() {
        let root = std::env::temp_dir().join(format!("flow-editor-tools-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (old, new) = (root.join("old"), root.join("new"));
        program(&old, "python3");
        program(&old, "git");
        program(&new, "python");
        fs::write(old.join("gh"), "not a program").unwrap();
        let finder = Finder {
            dirs: vec![old.clone(), new.clone()],
            given: HashMap::new(),
        };
        let old_one = old.join(format!("python3{}", std::env::consts::EXE_SUFFIX));
        let ask = |t: &Tool, _: &[&str]| {
            let git = t.program.to_string_lossy().contains("git");
            let python = if t.program == old_one { "3 9" } else { "3 12" };
            Some(if git { "git version 2.50.1" } else { python }.to_owned())
        };
        let tools = finder.find(&[Need::Git, Need::Python], &ask).unwrap();
        assert!(tools.get(Need::Python).program.starts_with(&new));
        let path: Vec<_> = std::env::split_paths(&tools.path).collect();
        assert_eq!(path, [old.clone(), new.clone()]);

        let none = |_: &Tool, _: &[&str]| None;
        let all = [Need::Git, Need::Node, Need::Dotnet, Need::Python];
        let missing = finder.find(&all, &none).unwrap_err();
        let names: Vec<_> = missing.iter().map(|m| m.name).collect();
        assert_eq!(
            names,
            [
                "git 2.32 or newer",
                "Node.js",
                ".NET SDK 8 or newer",
                "Python 3.10 or newer"
            ]
        );
        assert!(missing[3].why.contains("python3"), "{}", missing[3].why);
        // An agent must know every way to be held back.
        let (claude, codex) = (
            Need::Claude.asked().unwrap().1,
            Need::Codex.asked().unwrap().1,
        );
        let all =
            "--json-schema <s> --tools <t...>\n --safe-mode --restricted, --strict-mcp-config \
                   --setting-sources --no-session-persistence --permission-prompts";
        assert!(claude(all) && !claude(&all.replace("--restricted", "--restrict")));
        assert!(!codex("--output-schema --ephemeral") && !codex(all));
        let old_git = |_: &Tool, _: &[&str]| Some("git version 2.25.1".to_owned());
        assert!(finder.find(&[Need::Git], &old_git).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    /// As npm writes it, for a program with a Node entry.
    const SHIM: &str = "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\n\
        SETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST \"%dp0%\\node.exe\" (\r\n  SET \"_prog=%dp0%\\node.exe\"\r\n\
        ) ELSE (\r\n  SET \"_prog=node\"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto \
        #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\"  \
        \"%dp0%\\node_modules\\@made\\up\\bin\\codex.js\" %*\r\n";

    #[test]
    fn starts_what_is_behind_a_cmd_of_npm_and_never_the_cmd() {
        let root = std::env::temp_dir().join(format!("flow-editor-npm-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (npm, node) = (root.join("npm"), root.join("node"));
        let bin = npm.join("node_modules/@made/up/bin");
        fs::create_dir_all(&bin).unwrap();
        let shim = npm.join("codex.cmd");
        fs::write(&shim, SHIM).unwrap();
        let finder = Finder {
            dirs: vec![npm.clone(), node.clone()],
            given: HashMap::new(),
        };
        // Not before the entry is there, and a Node to start it with.
        assert_eq!(finder.behind(&shim), None);
        fs::write(bin.join("codex.js"), "").unwrap();
        assert_eq!(finder.behind(&shim), None);
        program(&node, "node");
        let name = format!("node{}", std::env::consts::EXE_SUFFIX);
        let entry = npm
            .join("node_modules")
            .join("@made")
            .join("up")
            .join("bin");
        let entry = entry.join("codex.js").into_os_string();
        let tool = |dir: &Path| Tool {
            program: dir.join(&name),
            first: vec![entry.clone()],
        };
        assert_eq!(finder.behind(&shim), Some(tool(&node)));
        // The one beside it comes first, as for the `.cmd`.
        program(&npm, "node");
        assert_eq!(finder.behind(&shim), Some(tool(&npm)));
        // Or it starts a program at once.
        let native = r#"@"%~dp0\node_modules\@made\up\bin\claude.exe"   %*"#;
        fs::write(bin.join("claude.exe"), "").unwrap();
        fs::write(npm.join("claude.cmd"), native).unwrap();
        let found = finder.behind(&npm.join("claude.cmd")).unwrap();
        assert!(found.program.ends_with("claude.exe") && found.first.is_empty());
        // Anything else is not guessed at.
        for other in [
            "node codex.js %*",
            "\"%dp0%\\%x%.js\" %*",
            "\"C:\\x.js\" %*",
            "\"%dp0%\\a.js\" %*\n\"%dp0%\\b.js\" %*",
            "",
        ] {
            assert_eq!(started_by(other, &npm), None, "{other}");
        }
        let _ = fs::remove_dir_all(&root);
    }

    /// The real thing: an argument arrives as it was given, also one that `cmd.exe` would read.
    #[cfg(windows)]
    #[test]
    fn gives_an_agent_of_npm_its_arguments_as_they_are() {
        let root = std::env::temp_dir().join(format!("flow-editor-cmd-{}", std::process::id()));
        let bin = root
            .join("node_modules")
            .join("@made")
            .join("up")
            .join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::write(root.join("codex.cmd"), SHIM).unwrap();
        let help = Need::Codex;
        let says =
            "console.log(process.argv.slice(2).join('\\n') + '\\n--output-schema --ephemeral \
            --ignore-user-config --ignore-rules --no-subagents --disable --sandbox')";
        fs::write(bin.join("codex.js"), says).unwrap();
        let mut finder = Finder::system();
        finder.dirs.insert(0, root.clone());
        let ask = |t: &Tool, args: &[&str]| {
            let mut cmd = std::process::Command::new(&t.program);
            let out = cmd.args(&t.first).args(args).output().ok()?;
            Some(String::from_utf8_lossy(&out.stdout).into_owned())
        };
        let found = finder.find(&[help], &ask).unwrap();
        let odd = "a \"b\" & echo %PATH% ^ | x";
        let said = ask(found.get(help), &[odd]).unwrap();
        assert_eq!(said.lines().next(), Some(odd));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn looks_where_installers_put_them_whatever_the_path() {
        let dirs = Finder::system().dirs;
        #[cfg(unix)]
        assert!(dirs.contains(&"/opt/homebrew/bin".into()) && dirs.contains(&"/usr/bin".into()));
        #[cfg(windows)]
        assert!(dirs.iter().any(|d| d.ends_with("GitHub CLI")));
        assert!(dirs.iter().all(|d| d.is_absolute()));
    }

    #[test]
    fn takes_the_newest_of_several_versions() {
        let root = std::env::temp_dir().join(format!("flow-editor-newest-{}", std::process::id()));
        for v in ["v9.1.0", "v25.2.1", "v25.10.0"] {
            fs::create_dir_all(root.join(v)).unwrap();
        }
        let names: Vec<_> = newest_in(&root)
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["v25.10.0", "v25.2.1", "v9.1.0"]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn passes_on_no_name_that_holds_a_secret() {
        for name in ENVIRONMENT {
            for word in ["TOKEN", "SECRET", "KEY", "PASS"] {
                assert!(!name.to_uppercase().contains(word), "{name}");
            }
        }
    }
}
