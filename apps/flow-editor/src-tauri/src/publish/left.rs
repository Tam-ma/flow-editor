//! What a publish may leave in the flows repository: a branch without a pull request. It is noted
//! on this computer from just before the push until the pull request is open or the branch is
//! gone, so that the next look finds it, also after a crash.

use super::Plan;
use std::fs;
use std::path::{Path, PathBuf};

/// Writes a note, whole or not at all, in a folder that only this user can read.
pub fn write(file: &Path, text: &[u8]) -> std::io::Result<()> {
    let dir = file.parent().unwrap_or(Path::new("."));
    if let Some(up) = dir.parent() {
        fs::create_dir_all(up)?;
    }
    match crate::runner::make_private(dir) {
        Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => return Err(e),
        _ => {}
    }
    let next = file.with_extension("next");
    fs::write(&next, text)?;
    fs::rename(next, file)
}

/// The folder of the notes; none in a publish that keeps none.
#[derive(Debug, Clone, Default)]
pub struct Notes(pub Option<PathBuf>);

impl Notes {
    fn file(&self, commit: &str) -> Option<PathBuf> {
        Some(self.0.as_ref()?.join(format!("{commit}.json")))
    }

    /// Notes what is about to be sent. It may hold text of the flows, so only this user can read it.
    pub fn keep(&self, plan: &Plan) -> std::io::Result<()> {
        match self.file(&plan.commit) {
            Some(file) => write(&file, &serde_json::to_vec(plan)?),
            None => Ok(()),
        }
    }

    /// The account that the last publish was sent with.
    pub fn account(&self) -> Option<String> {
        fs::read_to_string(self.0.as_ref()?.join("account")).ok()
    }

    pub fn signed(&self, account: &str) {
        if let Some(dir) = &self.0 {
            // Only a word to the person hangs on it.
            let _ = write(&dir.join("account"), account.as_bytes());
        }
    }

    pub fn drop(&self, commit: &str) {
        if let Some(file) = self.file(commit) {
            let _ = fs::remove_file(file);
        }
    }

    pub fn all(&self) -> Vec<Plan> {
        let files = self.0.iter().filter_map(|dir| fs::read_dir(dir).ok());
        let mut all: Vec<Plan> = files
            .flatten()
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
            .filter_map(|e| serde_json::from_slice(&fs::read(e.path()).ok()?).ok())
            .collect();
        all.sort_by(|a, b| a.branch.cmp(&b.branch));
        all
    }
}
