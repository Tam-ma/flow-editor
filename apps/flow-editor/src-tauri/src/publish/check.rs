//! The flows on top of `main`, in a repository of their own, and the flows repository's check of
//! them.

use super::hub::Copy;
use super::shell::{hidden, End, Run, Shell};
use super::tools::Need;
use super::{Failure, Flow, ProductCheck, Report, Target};
use crate::flows::{folder_inside, read_small};
use crate::layout::{Layout, FILE};
use crate::published::{is_revision, slashed};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The products are built from nothing, which takes a while.
const CHECK: Duration = Duration::from_secs(90 * 60);

/// What the check prints.
#[derive(Deserialize)]
struct Checked {
    report_version: u64,
    ok: bool,
    partial: bool,
    flows: Vec<CheckedFlow>,
    problems: Vec<String>,
    product_checks: Vec<ProductCheck>,
}

#[derive(Deserialize)]
struct CheckedFlow {
    path: String,
    state: String,
    /// Of the bytes that were checked.
    sha256: String,
}

pub fn sha256(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// A clone of the flows repository, and the files to put on top of what `main` is now.
pub struct Bench<'a> {
    pub shell: &'a Shell,
    pub target: &'a Target,
    pub flows: &'a [Flow],
    pub copy: Copy<'a>,
    /// The branch it is for, whose name says what may be in it.
    pub branch: &'a str,
    /// Tells the folders of one go from those of another.
    pub tag: String,
    /// Is told what goes on.
    pub said: &'a dyn Fn(&str),
}

impl Bench<'_> {
    fn git(&self, what: &str, args: &[&str]) -> Result<String, End> {
        self.copy.git(what, args)
    }

    /// Fetches main, and looks at what it has already.
    pub fn fetch(&self) -> Result<String, End> {
        let base = self.copy.main(false)?;
        let cannot = "main could not be checked out";
        self.git(cannot, &["checkout", "-q", "--detach", &base])?;
        let layout = Layout::open(&self.copy.dir)?;
        for f in self.flows {
            let c = &f.chosen;
            let there = layout
                .folder(&f.folder)
                .map(|(_, p)| format!("{}/{}/{}.json", slashed(p), c.id, c.version));
            if there.as_ref() != Some(&c.file) {
                return Err(format!(
                    "{} is not where main keeps {} flows now: update the flows folder",
                    c.file, f.folder
                )
                .into());
            }
            if fs::symlink_metadata(self.file(f)).is_ok() {
                return Err(format!(
                    "{}/{}@{} is already on main: it never changes, so make a new version",
                    f.folder, c.id, c.version
                )
                .into());
            }
        }
        Ok(base)
    }

    fn file(&self, flow: &Flow) -> PathBuf {
        flow.chosen
            .file
            .split('/')
            .fold(self.copy.dir.clone(), |p, s| p.join(s))
    }

    /// Whether `changes` are the chosen files, each added, and `commit` has their very text.
    pub fn added(&self, changes: &str, commit: &str) -> Result<bool, End> {
        let texts = self.flows.iter().map(|f| &f.chosen);
        let want = texts
            .map(|c| (&*c.file, sha256(c.text.as_bytes())))
            .collect();
        self.copy.adds(changes, commit, &want)
    }

    /// Writes the new files.
    pub fn place(&self) -> Result<(), End> {
        let root = fs::canonicalize(&self.copy.dir).map_err(|e| e.to_string())?;
        for f in self.flows {
            let path: PathBuf = f.chosen.file.split('/').collect();
            let dir = folder_inside(&root, path.parent().unwrap_or(&path), true)?;
            let file = dir.join(path.file_name().unwrap_or_default());
            fs::write(&file, &f.chosen.text).map_err(|e| format!("{}: {e}", f.chosen.file))?;
        }
        Ok(())
    }

    /// A clone of each product whose checks run, made from GitHub here: at its released commit and
    /// at its `main`, with nothing in it that the person's own checkout has.
    fn products(&self) -> Result<BTreeMap<&str, Product<'_>>, End> {
        let text = read_small(&self.copy.dir.join(FILE), Path::new(FILE))?;
        let layout: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        let mut out = BTreeMap::new();
        for source in self.flows.iter().map(|f| &*f.folder) {
            let tooling = &layout["sources"][source]["tooling"];
            let Some(repository) = tooling["repository"].as_str() else {
                continue;
            };
            if out.contains_key(source) {
                continue;
            }
            let released = tooling["released"].as_str().unwrap_or_default();
            if !is_revision(released) {
                return Err(format!("main does not say which {repository} is released").into());
            }
            (self.said)(&format!("Fetching {repository}"));
            let dir = format!("product-{source}-{}", self.tag);
            let copy = Copy::new(
                self.shell,
                self.shell.files.dir.join(dir),
                repository,
                self.target.url(repository),
                &["--bare"],
            )?;
            let main = copy.main(true)?;
            copy.fetch(&[&format!("+{released}:refs/heads/released")], true)?;
            copy.git("git", &["update-ref", "refs/heads/main", &main])?;
            let released = released.to_owned();
            out.insert(
                source,
                Product {
                    copy,
                    released,
                    main,
                },
            );
        }
        Ok(out)
    }

    /// Whether the check on main can look at the name of the branch too, as it says itself.
    fn takes_branch(&self) -> Result<bool, End> {
        let script = self.copy.dir.join("tools/check.py");
        let args = [script.as_os_str(), OsStr::new("--help")];
        let run = Run {
            dir: &self.copy.dir,
            env: vec![("PYTHONDONTWRITEBYTECODE".into(), "1".into())],
            ..Run::default()
        };
        let said = self
            .shell
            .run(self.shell.tools.get(Need::Python), &args, &run)?;
        if !said.ok() {
            return Err(format!("the check does not say what it can do: {}", said.why()).into());
        }
        Ok(said.out.contains("--branch"))
    }

    /// The newest version of each flow that main has before the one that is chosen: its path and
    /// its text.
    pub fn before(&self, base: &str) -> Result<Vec<Option<(String, String)>>, End> {
        let mut out = vec![];
        for f in self.flows {
            let c = &f.chosen;
            let before = self.copy.before(base, &c.file)?;
            out.push(match before {
                None => None,
                Some(path) => {
                    let text = self.copy.blob(base, &path)?;
                    Some((path, String::from_utf8_lossy(&text).into_owned()))
                }
            });
        }
        Ok(out)
    }

    /// Runs the flows repository's own check, as it is on main.
    pub fn check(&self) -> Result<Vec<ProductCheck>, End> {
        let products = self.products()?;
        let dir = |name: &str| -> Result<PathBuf, End> {
            let dir = self.shell.files.dir.join(name);
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            Ok(dir)
        };
        let (temporary, built) = (dir("tmp")?, dir("target")?);
        let mut args = vec!["tools/check.py".to_owned(), "--json".to_owned()];
        for (source, p) in &products {
            args.extend([
                "--tooling".into(),
                format!("{source}={}", p.copy.dir.display()),
            ]);
        }
        if self.takes_branch()? {
            args.push(format!("--branch={}", self.branch));
        }
        let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
        // The git it starts has the settings of this publish too, and clones from here.
        let mut env = self.shell.settings("file:https", &[]);
        env.extend(
            [
                ("TMPDIR", temporary.as_os_str()),
                ("TEMP", temporary.as_os_str()),
                ("TMP", temporary.as_os_str()),
                // The product is built twice, at two commits that differ little.
                ("CARGO_TARGET_DIR", built.as_os_str()),
                ("PYTHONDONTWRITEBYTECODE", OsStr::new("1")),
                ("PYTHONUTF8", OsStr::new("1")),
            ]
            .map(|(k, v)| (OsString::from(k), v.to_owned())),
        );
        let said = self.shell.run(
            self.shell.tools.get(Need::Python),
            &args,
            &Run {
                dir: &self.copy.dir,
                env,
                at_most: CHECK,
                line: &|line| (self.said)(line),
                ..Run::default()
            },
        )?;
        let fail = |message: String, report: Option<Report>| -> End {
            Failure {
                message,
                report,
                log: said.err.clone(),
                ..Failure::default()
            }
            .into()
        };
        let Ok(c) = serde_json::from_str::<Checked>(&said.out) else {
            let why = format!(
                "the check gave no report: {}",
                said.err.last().map_or("", |l| l)
            );
            return Err(fail(why, None));
        };
        if c.report_version != 1 {
            let why = format!(
                "the check's report has version {}, and the editor knows 1: update the editor",
                c.report_version
            );
            return Err(fail(why, None));
        }
        let report = Report {
            problems: c.problems.iter().map(|p| hidden(p)).collect(),
            checks: c.product_checks,
        };
        let bad = |status: &str| report.checks.iter().find(|p| p.status == status);
        let ours: BTreeMap<&str, String> = self
            .flows
            .iter()
            .map(|f| (&*f.chosen.file, sha256(f.chosen.text.as_bytes())))
            .collect();
        let new: BTreeMap<&str, String> = c
            .flows
            .iter()
            .filter(|f| f.state == "new")
            .map(|f| (&*f.path, f.sha256.to_lowercase()))
            .collect();
        // Each product at the commits fetched here, and at no others. One that is released as its
        // `main` is now is checked once, as `main`.
        let mut want = vec![];
        for (source, own) in &products {
            if own.released != own.main {
                want.push((*source, "released", &*own.released));
            }
            want.push((*source, "main", &*own.main));
        }
        let told = |source: &str, product: &str| {
            let mut all = report.checks.iter();
            all.any(|p| p.source == source && p.product == product)
        };
        let missing = want
            .iter()
            .any(|(source, product, _)| !told(source, product));
        let elsewhere = report
            .checks
            .iter()
            .find(|p| !want.contains(&(&*p.source, &*p.product, &*p.commit)));
        let why = if !report.problems.is_empty() {
            let n = report.problems.len();
            format!(
                "the check found {n} problem{}",
                if n == 1 { "" } else { "s" }
            )
        } else if let Some(p) = bad("failed") {
            format!("the checks of {} at {} failed", p.repository, p.product)
        } else if c.partial || missing || report.checks.iter().any(|p| p.status != "passed") {
            "the check did not run everything, so it does not count".into()
        } else if !c.ok || !said.ok() {
            "the check failed".into()
        } else if report.checks.len() != want.len() {
            "the check tells of more than what was fetched for it".into()
        } else if let Some(p) = elsewhere {
            format!(
                "the check used another commit of {} than the one fetched",
                p.repository
            )
        } else if !new.keys().eq(ours.keys()) {
            "the check saw other new versions than the chosen ones".into()
        } else if new != ours {
            "the check saw other contents than the chosen ones".into()
        } else {
            return Ok(report.checks);
        };
        Err(fail(why, Some(report)))
    }
}

/// A product as it was fetched for the checks.
struct Product<'a> {
    copy: Copy<'a>,
    released: String,
    main: String,
}
