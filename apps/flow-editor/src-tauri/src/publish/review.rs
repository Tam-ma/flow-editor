//! The review of a publish: what a coding agent is asked, what counts as an answer, how it stands
//! with what was found before.

use super::agent::{Question, Reviewer};
use super::check::sha256;
use super::shell::{hidden, End, Shell};
use super::{
    left::{self, Lock},
    strict, Flow,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::hash::{BuildHasher, RandomState};
use std::io;
use std::path::{Path, PathBuf};

const INSTRUCTIONS: &str = include_str!("review.md");

/// The most that is sent to an agent, in bytes. More does not fit what a model reads at once.
const LIMIT: usize = 700 * 1024;

/// The most that is taken from an answer.
const FINDINGS: usize = 50;
const SENTENCE: usize = 600;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    /// Holds the publish until it is changed, or kept with a reason.
    MustFix,
    Note,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Finding {
    pub file: String,
    /// Where in the file, as a JSON pointer.
    pub pointer: Option<String>,
    pub severity: Severity,
    pub message: String,
    /// What to change.
    pub change: String,
}

/// A file, by its contents.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileHash {
    pub path: String,
    pub sha256: String,
}

/// A finding, and whether the review that is shown made it or one before.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Found {
    #[serde(flatten)]
    pub finding: Finding,
    pub earlier: bool,
    /// What must be fixed, by what it is: its file, its place and its words, as they were noted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
}

/// How the review of a publish stands.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Review {
    /// The agent that made it, or was to make it; its name with its version, and its model, when it
    /// did.
    pub agent: Option<String>,
    pub name: Option<String>,
    pub model: Option<String>,
    /// The agent has personal instructions of the person's, which no option of it leaves out. That
    /// there are some is all that is known of them here.
    pub personal: bool,
    /// Why there is no review that counts. There are no findings then.
    pub why: Option<String>,
    /// What the agent itself said when it failed, as it is: only for this window.
    pub details: Vec<String>,
    /// What was reviewed.
    pub files: Vec<FileHash>,
    /// What is to be answered, or only to be known.
    pub findings: Vec<Found>,
    /// What an earlier review found, and this one no longer, in a file that has changed since.
    pub fixed: Vec<Found>,
    /// Why nothing goes out with it, whatever is said, until a review is done again: what the
    /// reviews before it found could not be read.
    pub history: Option<String>,
    /// Which damage of what was found was the last on this computer, right before the agent was
    /// asked for this review; none when that could not be read.
    pub damages: Option<String>,
}

/// A finding that is published all the same.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Kept {
    /// Its place in the list.
    pub finding: usize,
    pub reason: String,
}

/// What the person says with their yes.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
pub struct Answers {
    #[serde(default)]
    pub kept: Vec<Kept>,
}

/// Text of a model or a person on one line, without anything that shows as something else, and
/// without what may be a sign-in in a web address, and without the paths of the home and the
/// temporary folder.
fn plain(text: &str) -> String {
    let hides = |c: &char| !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}');
    let words = |t: &str| {
        t.split(|c: char| c.is_whitespace() || c.is_control())
            .filter(|w| !w.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    };
    let mut out = hidden(&words(&text.chars().filter(hides).collect::<String>()));
    let home = std::env::home_dir().into_iter();
    for dir in home.chain([std::env::temp_dir()]) {
        let dir = dir.to_string_lossy();
        let dir = dir.trim_end_matches(['/', '\\']);
        if dir.len() > 3 {
            out = out.replace(dir, "…");
        }
    }
    out
}

/// A sentence as it is kept, when it is one.
pub(super) fn reason(text: &str) -> Option<String> {
    let text = plain(text);
    (!text.is_empty() && text.chars().count() <= SENTENCE).then_some(text)
}

impl Review {
    /// No review, and why.
    fn none(why: String, flows: &[Flow]) -> Review {
        Review {
            why: Some(why),
            files: hashes(flows),
            ..Review::default()
        }
    }

    /// What is still missing in the person's yes.
    pub fn misses(&self, answers: &Answers) -> Option<&'static str> {
        let given = |i: usize| {
            let mut all = answers.kept.iter().filter(|k| k.finding == i);
            all.next().is_some_and(|k| reason(&k.reason).is_some()) && all.next().is_none()
        };
        let must = |f: &Found| f.finding.severity == Severity::MustFix;
        if self.history.is_some() {
            return Some("review it again: what earlier reviews found could not be read");
        }
        if self.why.is_some() {
            return Some("review it again: nothing goes out without a review");
        }
        if self
            .findings
            .iter()
            .enumerate()
            .any(|(i, f)| must(f) && !given(i))
        {
            return Some(
                "say in a short line why each thing that must be fixed is published as it is",
            );
        }
        None
    }
}

fn hashes(flows: &[Flow]) -> Vec<FileHash> {
    flows
        .iter()
        .map(|f| FileHash {
            path: f.chosen.file.clone(),
            sha256: sha256(f.chosen.text.as_bytes()),
        })
        .collect()
}

/// JSON without the spaces between its parts. It must be JSON.
fn close(text: &str) -> String {
    let (mut inside, mut escaped) = (false, false);
    text.chars()
        .filter(|&c| {
            if inside {
                (inside, escaped) = (escaped || c != '"', !escaped && c == '\\');
                return true;
            }
            inside = c == '"';
            !c.is_ascii_whitespace()
        })
        .collect()
}

/// A text as a value in the question: as it is when it is JSON, and else as a string. Either way
/// it cannot end early and go on as something else.
fn value(text: &str) -> String {
    match serde_json::from_str::<serde::de::IgnoredAny>(text) {
        Ok(_) => close(text),
        Err(_) => Value::from(text).to_string(),
    }
}

/// The whole question, as one JSON document.
fn about(
    flows: &[Flow],
    before: &[Option<&str>],
    reference: &[(String, String)],
) -> Option<String> {
    for with_before in [true, false] {
        let all: Vec<String> = flows
            .iter()
            .zip(before)
            .map(|(f, before)| {
                let c = &f.chosen;
                let before = before.filter(|_| with_before);
                format!(
                    "{{\"path\":{},\"note\":{},\"changes\":{},\"before\":{},\"new\":{}}}",
                    json!(c.file),
                    json!(c.note),
                    json!(c.changes),
                    before.map_or("null".into(), value),
                    value(&c.text),
                )
            })
            .collect();
        let names: BTreeMap<&String, &String> = reference.iter().map(|(n, t)| (n, t)).collect();
        let names: Vec<String> = names
            .iter()
            .map(|(name, text)| format!("{}:{}", json!(name), value(text)))
            .collect();
        let text = format!(
            "{{\"flows\":[{}],\"reference\":{{{}}}}}",
            all.join(","),
            names.join(",")
        );
        if text.len() <= LIMIT {
            return Some(text);
        }
    }
    None
}

/// The form of an answer. Both agents hold their model to it, and [`read`] holds them to it.
fn schema() -> Value {
    let text = json!({ "type": "string" });
    let finding = json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["file", "pointer", "severity", "message", "change"],
        "properties": {
            "file": text, "pointer": { "type": ["string", "null"] },
            "severity": { "type": "string", "enum": ["must_fix", "note"] },
            "message": text, "change": text,
        },
    });
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["files", "findings"],
        "properties": {
            "files": { "type": "array", "items": text },
            "findings": { "type": "array", "items": finding },
        },
    })
}

/// An object with these names, all of them and no others.
fn object<'a, const N: usize>(value: &'a Value, names: [&str; N]) -> Option<[&'a Value; N]> {
    let all = value.as_object().filter(|o| o.len() == N)?;
    let mut out = [&Value::Null; N];
    for (to, name) in out.iter_mut().zip(names) {
        *to = all.get(name)?;
    }
    Some(out)
}

struct Answer {
    files: Vec<String>,
    findings: Vec<Finding>,
}

impl Answer {
    /// Read by hand: serde also takes a list for an object, and what is left out for null.
    fn read(answer: &str) -> Option<Answer> {
        let answer = strict::json(answer)?;
        let [files, findings] = object(&answer, ["files", "findings"])?;
        let text = |v: &Value| v.as_str().map(str::to_owned);
        let finding = |v: &Value| {
            let names = ["file", "pointer", "severity", "message", "change"];
            let [file, pointer, severity, message, change] = object(v, names)?;
            Some(Finding {
                file: text(file)?,
                pointer: match pointer {
                    Value::Null => None,
                    pointer => Some(text(pointer)?),
                },
                severity: match severity.as_str()? {
                    "must_fix" => Severity::MustFix,
                    "note" => Severity::Note,
                    _ => return None,
                },
                message: text(message)?,
                change: text(change)?,
            })
        };
        Some(Answer {
            files: files.as_array()?.iter().map(text).collect::<Option<_>>()?,
            findings: findings
                .as_array()?
                .iter()
                .map(finding)
                .collect::<Option<_>>()?,
        })
    }
}

/// The findings in an answer, when all of it is as asked. Anything else is no review: it is never
/// taken for one that found nothing.
fn read(answer: &str, flows: &[Flow]) -> Result<Vec<Finding>, String> {
    let answer = Answer::read(answer).ok_or("its answer has not the form that was asked for")?;
    let given: BTreeMap<&str, &Flow> = flows.iter().map(|f| (&*f.chosen.file, f)).collect();
    let said: BTreeSet<&str> = answer.files.iter().map(|f| &**f).collect();
    if answer.files.len() != given.len() || !said.iter().eq(given.keys()) {
        return Err("it did not read the files it was given, or read others".into());
    }
    if answer.findings.len() > FINDINGS {
        return Err("it found more than can be shown".into());
    }
    let mut out = vec![];
    for f in answer.findings {
        let Some(flow) = given.get(&*f.file) else {
            return Err("it found something in a file that it was not given".into());
        };
        if let Some(pointer) = &f.pointer {
            if !is_there(&flow.chosen.text, pointer) {
                return Err("it points to a place that the file does not have".into());
            }
        }
        let (message, change) = (reason(&f.message), reason(&f.change));
        let (Some(message), Some(change)) = (message, change) else {
            return Err("it does not say in a sentence what is wrong and what to change".into());
        };
        out.push(Finding {
            // The whole file is no place in it.
            pointer: f.pointer.filter(|p| !p.is_empty()),
            message,
            change,
            ..f
        });
    }
    Ok(out)
}

fn is_there(text: &str, pointer: &str) -> bool {
    serde_json::from_str::<Value>(text).is_ok_and(|doc| doc.pointer(pointer).is_some())
}

/// One that must be fixed, and the contents of its file in which a review has found it.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Old {
    finding: Finding,
    hashes: BTreeSet<String>,
    /// A review of other contents no longer found it.
    fixed: bool,
    /// That it was fixed was shown, and those contents were sent: it is not shown as fixed again.
    /// It is still kept, for the contents it was found in.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    told: bool,
}

impl Old {
    fn new(finding: Finding, hash: &str) -> Old {
        Old {
            finding,
            hashes: [hash.to_owned()].into(),
            fixed: false,
            told: false,
        }
    }

    /// Whether it is one that this app would have noted.
    fn fits(&self) -> bool {
        let f = &self.finding;
        let said = |text: &str| reason(text).is_some_and(|r| r == text);
        f.severity == Severity::MustFix
            && left::parts(&f.file).is_some()
            && f.pointer.as_deref().is_none_or(|p| p.starts_with('/'))
            && said(&f.message)
            && said(&f.change)
            && !self.hashes.is_empty()
            && self.hashes.iter().all(|h| left::is_hash(h))
    }
}

/// The note of them, beside the notes of the pull requests and under their lock.
const NOTE: &str = "findings.json";

/// What the reviews have found so far that must be fixed: by its file, whatever the file was
/// published with and under which name. It is noted on this computer, so that closing the app
/// forgets none of it; without a place for it, only for as long as the app is open.
#[derive(Debug, Default)]
pub struct Past {
    dir: Option<PathBuf>,
    kept: Vec<Old>,
    /// What was found and could not be noted: it is noted before anything else is done here.
    unnoted: Vec<Old>,
    /// Which damage of the note was the last, as it was read last; empty before it was read.
    damages: String,
    /// That a review was done again, and once what it found is noted, none is needed any more.
    clearing: bool,
}

impl Past {
    pub(super) fn keep_in(&mut self, dir: PathBuf) {
        self.dir = Some(dir);
    }

    /// The last damage of what was found until now, for a review that is asked for next.
    pub(super) fn known(&mut self) -> Option<String> {
        let Some(dir) = self.dir.clone() else {
            return Some(String::new());
        };
        let _one = left::lock(&dir).ok()?;
        self.damages = last_damage(&dir, &self.damages).ok()?;
        Some(self.damages.clone())
    }

    /// Takes in a new review, and gives it with what is left of those before. What must be fixed in
    /// a file stays with the contents it was found in, whatever a later answer says; and only a
    /// review can tell that a changed file no longer has it. When what was found before cannot be
    /// read, this is no review: it is never taken for nothing to fix. `asked` says that the agent
    /// was asked for it just now: an answer from before is no review of what is known now.
    pub(super) fn with(&mut self, review: Review, flows: &[Flow], asked: bool) -> Review {
        let found = review.clone();
        let mixed = self.noted(|past| {
            let mut review = past.mix(review, flows);
            let needed = is_needed(past.dir.as_ref());
            if review.damages.as_ref() != Some(&past.damages) {
                // It was damaged since the agent was asked, whoever has done a review since.
                review.history = Some(LOST.into());
            } else if needed && asked && review.why.is_none() {
                // A review was done again: what was lost is found anew from here on, once what it
                // found is noted.
                past.clearing = true;
            } else if needed {
                review.history = Some(LOST.into());
            }
            review
        });
        // What the agent found is shown all the same, and nothing goes out with it.
        mixed.unwrap_or_else(|why| {
            let must = |f: &&Found| f.finding.severity == Severity::MustFix;
            for f in found.findings.iter().filter(must) {
                let of = found.files.iter().find(|x| x.path == f.finding.file);
                self.unnoted
                    .extend(of.map(|x| Old::new(f.finding.clone(), &x.sha256)));
            }
            Review {
                history: Some(why),
                ..ided(found)
            }
        })
    }

    /// When a review is said yes to, that review again when it is not what is known now: another
    /// editor found something in these contents meanwhile, or what was found was damaged since.
    /// When that cannot be read, nothing goes out with it.
    pub(super) fn again(&mut self, review: &Review, flows: &[Flow]) -> Option<Review> {
        let blocked = |why: String| Review {
            history: Some(why),
            ..review.clone()
        };
        match self.noted(|past| {
            let needed = is_needed(past.dir.as_ref());
            if needed || review.damages.as_ref() != Some(&past.damages) {
                return Some(blocked(LOST.into()));
            }
            past.missing(review, Some(flows))
        }) {
            Ok(again) => again,
            Err(why) => Some(blocked(why)),
        }
    }

    fn missing(&self, review: &Review, flows: Option<&[Flow]>) -> Option<Review> {
        let shown: BTreeSet<&str> = review
            .findings
            .iter()
            .filter_map(|f| f.id.as_deref())
            .collect();
        let now: BTreeMap<&str, &str> = review
            .files
            .iter()
            .map(|f| (&*f.path, &*f.sha256))
            .collect();
        let more: Vec<Found> = self
            .kept
            .iter()
            .filter(|old| {
                let hash = now.get(&*old.finding.file);
                hash.is_some_and(|h| old.hashes.contains(*h))
                    && !shown.contains(&*ident(&old.finding))
            })
            .map(|old| earlier(&old.finding, flows))
            .collect();
        if more.is_empty() {
            return None;
        }
        let mut review = review.clone();
        review.findings.extend(more);
        Some(review)
    }

    /// The last look before GitHub is told, when this review is still all that is known of these
    /// files. Nobody notes anything more until what it gives is let go of.
    pub(super) fn still(&mut self, review: &Review) -> Result<Option<Lock>, End> {
        let (same, held) = self.locked(|past| {
            let needed = is_needed(past.dir.as_ref());
            !needed
                && review.damages.as_ref() == Some(&past.damages)
                && past.missing(review, None).is_none()
        })?;
        if same {
            Ok(held)
        } else {
            Err(
                "something was found in these files since it was said yes to, or what was found \
                 was damaged on this computer. No pull request was asked for"
                    .into(),
            )
        }
    }

    /// The person has said why each of these is as it is, and they are sent: what that review
    /// showed is forgotten for the contents that were sent, and only for them. Found in other
    /// contents too, it stays with those; and nothing that was found after it is forgotten. When
    /// that cannot be noted, they come back with the next publish of the same files: not one is
    /// lost.
    pub(super) fn forget(&mut self, review: &Review) -> Result<(), String> {
        let ids = |all: &[Found]| -> BTreeSet<String> {
            all.iter().filter_map(|f| f.id.clone()).collect()
        };
        let (shown, fixed) = (ids(&review.findings), ids(&review.fixed));
        let now: BTreeMap<String, String> = review
            .files
            .iter()
            .map(|f| (f.path.clone(), f.sha256.clone()))
            .collect();
        self.noted(|past| {
            past.kept.retain_mut(|old| {
                let id = ident(&old.finding);
                if shown.contains(&id) {
                    if let Some(hash) = now.get(&old.finding.file) {
                        old.hashes.remove(hash);
                    }
                }
                if old.fixed && fixed.contains(&id) {
                    old.told = true;
                }
                !old.hashes.is_empty()
            });
        })
    }

    /// Does `change` with what is noted, under the lock, and notes what comes of it.
    fn noted<T>(&mut self, change: impl FnOnce(&mut Self) -> T) -> Result<T, String> {
        Ok(self.locked(change)?.0)
    }

    /// The same, with the lock still held.
    fn locked<T>(
        &mut self,
        change: impl FnOnce(&mut Self) -> T,
    ) -> Result<(T, Option<Lock>), String> {
        let Some(dir) = self.dir.clone() else {
            return Ok((change(self), None));
        };
        let failed = |e: io::Error| {
            format!(
                "what earlier reviews found cannot be noted on this computer ({e}): review again"
            )
        };
        self.clearing = false;
        let one = left::lock(&dir).map_err(failed)?;
        let file = dir.join(NOTE);
        self.damages = last_damage(&dir, &self.damages).map_err(failed)?;
        let text = left::text_of_any_size(&file).map_err(failed)?;
        // It was there a moment ago, by the last damage.
        let text = text.ok_or_else(|| failed(io::Error::other("the note is gone")))?;
        let kept = left::read::<Vec<Old>>(&text).filter(|k| k.iter().all(Old::fits));
        let damaged = kept.is_none();
        if damaged {
            self.damages = damaged_again(&dir).map_err(failed)?;
            set_aside(&file, "damaged").map_err(failed)?;
        }
        // What is found now is noted all the same, in a note of its own.
        self.kept = kept.unwrap_or_default();
        for new in &self.unnoted {
            let id = ident(&new.finding);
            match self.kept.iter_mut().find(|old| ident(&old.finding) == id) {
                Some(old) => old.hashes.extend(new.hashes.iter().cloned()),
                None => self.kept.push(new.clone()),
            }
        }
        let out = change(self);
        if damaged {
            // This was no review of what was lost: one is still needed.
            self.clearing = false;
        }
        if !self.kept.iter().all(Old::fits) {
            return Err(
                "what the review found cannot be noted on this computer: review again".into(),
            );
        }
        let text = left::noted(&self.kept).map_err(failed)?;
        left::write(&file, &text).map_err(failed)?;
        self.unnoted.clear();
        if std::mem::take(&mut self.clearing) {
            fs::remove_file(dir.join(NEEDED))
                .or_else(gone)
                .map_err(failed)?;
        }
        if damaged {
            return Err(DAMAGED.into());
        }
        Ok((out, Some(one)))
    }

    fn mix(&mut self, mut review: Review, flows: &[Flow]) -> Review {
        let files = review.files.iter();
        let now: BTreeMap<String, String> =
            files.map(|f| (f.path.clone(), f.sha256.clone())).collect();
        let must = |f: &&Found| f.finding.severity == Severity::MustFix;
        // Each is one that was found before when it is the same: at the same place, in the same
        // words. Another one at the same place is one of its own.
        let mut new: Vec<Finding> = review
            .findings
            .iter()
            .filter(must)
            .map(|f| f.finding.clone())
            .collect();
        let found = |finding: &Finding| Found {
            finding: finding.clone(),
            earlier: true,
            id: Some(ident(finding)),
        };
        for old in &mut self.kept {
            let Some(hash) = now.get(&old.finding.file) else {
                // It is not published this time.
                continue;
            };
            let id = ident(&old.finding);
            if let Some(i) = new.iter().position(|f| ident(f) == id) {
                new.remove(i);
                old.hashes.insert(hash.clone());
                (old.fixed, old.told) = (false, false);
                continue;
            }
            if old.hashes.contains(hash) {
                (old.fixed, old.told) = (false, false);
            } else if review.why.is_none() {
                old.fixed = true;
            }
            if old.fixed {
                if !old.told {
                    review.fixed.push(found(&old.finding));
                }
                continue;
            }
            review.findings.push(earlier(&old.finding, Some(flows)));
        }
        let new = new.into_iter().map(|f| (now[&f.file].clone(), f));
        self.kept.extend(new.map(|(hash, f)| Old::new(f, &hash)));
        ided(review)
    }
}

const DAMAGED: &str = "what earlier reviews found is damaged on this computer, or from another \
                       version of the app, and was set aside: review again";

/// That a note was damaged and no review has been done since, beside the note.
const NEEDED: &str = "findings.review-needed";

const LOST: &str = "What earlier reviews found was damaged on this computer, so it needs a review";

/// Which damage of the note was the last, by a number that is made up for each: beside the note, so
/// that a review from before is told apart from one that was asked for after it. An earlier version
/// of the app counts on from it, so it is a number that fits there. The first one is written right
/// after an empty note, so that neither is ever missing without a reason.
const DAMAGES: &str = "findings.damages";

/// Whether that is there. When nobody can say, one is needed.
fn is_needed(dir: Option<&PathBuf>) -> bool {
    dir.is_some_and(|d| left::is_there(&d.join(NEEDED)).unwrap_or(true))
}

/// The number of the last damage, under the lock of the notes. `before` is the one that was read here
/// last, or empty. One that is no number is itself a damage, and so is a number without the note, or
/// one that is missing where it was or where anything is noted: nobody can say what was found, or
/// which reviews were asked for after the last damage, so none was.
fn last_damage(dir: &Path, before: &str) -> io::Result<String> {
    let file = dir.join(DAMAGES);
    let there = left::is_there(&file)?;
    let noted = left::is_there(&dir.join(NOTE))?;
    let text = if left::is_no_note(&file) {
        None
    } else {
        left::text(&file)?.and_then(|t| String::from_utf8(t).ok())
    };
    let last = text.filter(|t| t.parse::<u64>().is_ok_and(|n| n.to_string() == *t));
    match last {
        Some(last) if noted => return Ok(last),
        None if there => {
            left::write(&dir.join(NEEDED), b"")?;
            set_aside(&file, "set-aside")?;
        }
        None if before.is_empty() && !noted && !left::is_there(&dir.join(NEEDED))? => {
            return numbered(dir)
        }
        _ => {}
    }
    damaged_again(dir)
}

/// Notes that something was damaged, under a number of its own. That a review is needed is noted
/// first: until one is done again, a yes to a review from before is not taken.
fn damaged_again(dir: &Path) -> io::Result<String> {
    left::write(&dir.join(NEEDED), b"")?;
    numbered(dir)
}

/// Writes a new number of a damage, after a note when there is none.
fn numbered(dir: &Path) -> io::Result<String> {
    if !left::is_there(&dir.join(NOTE))? {
        left::write(&dir.join(NOTE), &left::noted(&Vec::<Old>::new())?)?;
    }
    // Half of what fits: an earlier version adds one for each damage that it finds.
    let id = (RandomState::new().hash_one(0) >> 1).to_string();
    left::write(&dir.join(DAMAGES), id.as_bytes())?;
    Ok(id)
}

/// A file that is not there is as good as removed.
fn gone(e: io::Error) -> io::Result<()> {
    if e.kind() == io::ErrorKind::NotFound {
        Ok(())
    } else {
        Err(e)
    }
}

/// What must be fixed, by what it is: its file, its place and its words.
fn ident(f: &Finding) -> String {
    let place = f.pointer.as_deref().unwrap_or("");
    sha256(format!("{}\0{place}\0{}", f.file, f.message).as_bytes())
}

/// What must be fixed in a review, each by what it is.
fn ided(mut review: Review) -> Review {
    for f in &mut review.findings {
        if f.finding.severity == Severity::MustFix && f.id.is_none() {
            f.id = Some(ident(&f.finding));
        }
    }
    review
}

/// One that a review before found, at its place in the file now when it is still there.
fn earlier(finding: &Finding, flows: Option<&[Flow]>) -> Found {
    let mut shown = finding.clone();
    if let Some(flows) = flows {
        let flow = flows.iter().find(|x| x.chosen.file == finding.file);
        let there = |p: &String| flow.is_some_and(|x| is_there(&x.chosen.text, p));
        shown.pointer = shown.pointer.filter(there);
    }
    Found {
        finding: shown,
        earlier: true,
        id: Some(ident(finding)),
    }
}

/// Moves a note that cannot be read out of the way, where a person can still look at it: under a
/// name of its own, so that no earlier one is written over. Under the lock of the notes.
pub(super) fn set_aside(file: &Path, end: &str) -> io::Result<PathBuf> {
    // No file system has room for more in a name than this many bytes.
    let name = file.file_name().unwrap_or_default();
    let fits = name.len() + end.len() + 20 <= 255;
    let short = file.with_file_name("long-name");
    let to = if fits { file } else { &short };
    let mut n = 1;
    loop {
        let aside = to.with_extension(format!("{end}-{n}"));
        if !left::is_there(&aside)? {
            fs::rename(file, &aside)?;
            return Ok(aside);
        }
        n += 1;
    }
}

/// What a review is asked with: the same question is not asked twice.
#[derive(Clone, PartialEq, Eq)]
pub(super) struct Asked {
    agent: &'static str,
    about: String,
    /// What was known then of what was found before: an answer is never of more than that.
    damages: Option<String>,
}

/// Has the flows reviewed by `wanted`, the agent that the person was shown, and by no other. `last`
/// is the review before, and what it was asked. Only a cancel ends it without one to show.
pub(super) fn review(
    shell: &Shell,
    finder: &super::tools::Finder,
    wanted: Option<&str>,
    flows: &[Flow],
    (before, reference): (&[Option<&str>], &[(String, String)]),
    last: &mut Option<(Asked, Review)>,
    damages: Option<String>,
) -> Result<(Review, bool), End> {
    let mut now = None;
    let mut asked_now = false;
    let known = damages.clone();
    let made = (|| -> Result<Review, End> {
        let wanted = wanted.ok_or("no agent was chosen to review it")?;
        let reviewer = Reviewer::find(shell, finder, wanted)?;
        let personal = reviewer.personal;
        let about = about(flows, before, reference)
            .ok_or("it is too much text for a review by an agent")?;
        let asked = now.insert(Asked {
            agent: reviewer.id(),
            about,
            damages: damages.clone(),
        });
        // One that was made with other instructions of the person's is another review.
        let same = |(a, r): &&(Asked, Review)| a == asked && r.personal == personal;
        if let Some((_, review)) = last.as_ref().filter(same) {
            return Ok(review.clone());
        }
        let question = Question {
            instructions: INSTRUCTIONS,
            about: &asked.about,
            schema: &schema(),
        };
        asked_now = true;
        let heard = reviewer.ask(shell, &question)?;
        let findings = read(&heard.answer, flows)
            .map_err(|why| format!("the review of {} cannot be used: {why}", reviewer.name))?;
        Ok(Review {
            agent: Some(reviewer.id().into()),
            name: Some(reviewer.name.clone()),
            model: Some(plain(&heard.model)),
            personal,
            why: None,
            details: vec![],
            files: hashes(flows),
            findings: findings
                .into_iter()
                .map(|finding| Found {
                    finding,
                    earlier: false,
                    id: None,
                })
                .collect(),
            fixed: vec![],
            history: None,
            damages: known,
        })
    })();
    if shell.stop.asked() {
        return Err(End::Cancelled);
    }
    match made {
        Ok(review) => {
            *last = now.map(|asked| (asked, review.clone()));
            Ok((review, asked_now))
        }
        Err(End::Cancelled) => Err(End::Cancelled),
        Err(End::Failed(f)) => Ok((
            Review {
                // The next one is asked of the same, unless the person takes another.
                agent: now.map(|asked| asked.agent).or(wanted).map(Into::into),
                details: f.log,
                damages,
                ..Review::none(plain(&f.message), flows)
            },
            false,
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_every_character_of_a_text_and_none_around_it() {
        let text = "{ \"a b\" : [ 1 ,\n \"c \\\" d\\\\\" , \" \" ] }";
        assert_eq!(close(text), "{\"a b\":[1,\"c \\\" d\\\\\",\" \"]}");
        assert_eq!(value("not JSON\""), "\"not JSON\\\"\"");
        // Two values are none.
        assert_eq!(value("1, \"x\": 2"), "\"1, \\\"x\\\": 2\"");
    }

    #[test]
    fn sets_aside_under_the_next_free_name_and_says_why_it_cannot() {
        let dir =
            std::env::temp_dir().join(format!("flow-editor-set-aside-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("x.json");
        for n in 1..=2 {
            fs::write(&file, n.to_string()).unwrap();
            let aside = set_aside(&file, "set-aside").unwrap();
            assert_eq!(aside, dir.join(format!("x.set-aside-{n}")));
            assert_eq!(fs::read_to_string(aside).unwrap(), n.to_string());
        }
        // Gone meanwhile: that is said too.
        let e = set_aside(&file, "set-aside").unwrap_err();
        assert_eq!(e.kind(), io::ErrorKind::NotFound);
        // Nobody can say what is there: the next name is not tried.
        let in_a_file = dir.join("x.set-aside-1").join("x.json");
        let (tell, told) = std::sync::mpsc::channel();
        std::thread::spawn(move || tell.send(set_aside(&in_a_file, "set-aside")));
        let done = told.recv_timeout(std::time::Duration::from_secs(20));
        assert!(done.unwrap().is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn shows_one_line_and_no_place_on_this_computer() {
        let temp = std::env::temp_dir().join("x");
        let text = format!("a\n\u{202e}b  https://u:p@c.d/ in {}", temp.display());
        let said = plain(&text);
        assert!(said.starts_with("a b https://c.d/ in …"), "{said}");
        assert!(!said.contains(&*std::env::temp_dir().to_string_lossy()));
        assert_eq!(reason(" \n"), None);
    }

    const FILE: &str = "flows/sample.one/1.0.1.json";

    fn must(pointer: &str, message: &str) -> Found {
        Found {
            finding: Finding {
                file: FILE.into(),
                pointer: Some(pointer.into()),
                severity: Severity::MustFix,
                message: message.into(),
                change: "Say what it does.".into(),
            },
            earlier: false,
            id: None,
        }
    }

    /// A review of the file with these contents, which found this.
    fn reviewed(contents: &str, findings: Vec<Found>) -> Review {
        Review {
            files: vec![FileHash {
                path: FILE.into(),
                sha256: sha256(contents.as_bytes()),
            }],
            findings,
            damages: Some(String::new()),
            ..Review::default()
        }
    }

    fn said(review: &Review) -> Vec<&str> {
        let all = review.findings.iter().map(|f| &*f.finding.message);
        let mut all: Vec<&str> = all.collect();
        all.sort();
        all
    }

    #[test]
    fn what_must_be_fixed_in_some_contents_stays_when_other_contents_are_sent() {
        let mut past = Past::default();
        past.with(
            reviewed("a", vec![must("/title", "It says nothing.")]),
            &[],
            true,
        );
        // Other contents, with the same at the same place: those are sent, after a reason.
        let b = past.with(
            reviewed("b", vec![must("/title", "It says nothing.")]),
            &[],
            true,
        );
        past.forget(&b).unwrap();
        // The first contents still have it, whatever the agent says of them now.
        let a = past.with(reviewed("a", vec![]), &[], true);
        assert_eq!(said(&a), ["It says nothing."], "{a:?}");
    }

    #[cfg(unix)]
    #[test]
    fn what_was_found_is_not_passed_over_when_its_files_are_odd() {
        use std::os::unix::fs::symlink;
        let dir = std::env::temp_dir().join(format!("flow-editor-found-{}", std::process::id()));
        let anew = |asked: bool| {
            let mut past = Past::default();
            past.keep_in(dir.clone());
            let damages = past.known();
            let review = Review {
                damages,
                ..reviewed("a", vec![])
            };
            past.with(review, &[], asked)
        };
        let fresh = || {
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
        };
        fresh();
        assert_eq!(anew(false).history, None);
        // Links that lead nowhere: to the sign that a review is needed, and to what was found.
        for name in [NEEDED, NOTE] {
            fresh();
            symlink(dir.join("nowhere"), dir.join(name)).unwrap();
            assert!(anew(false).history.is_some(), "{name}");
            assert!(left::is_there(&dir.join(name)).unwrap(), "{name}");
        }
        assert!(dir.join(NOTE).is_symlink());
        // One to the last damage is set aside, and a review is needed.
        fresh();
        symlink(dir.join("nowhere"), dir.join(DAMAGES)).unwrap();
        assert!(anew(false).history.is_some());
        assert!(dir.join("findings.set-aside-1").is_symlink());
        assert_eq!(anew(true).history, None);
        assert_eq!(anew(false).history, None);
        // A pipe in place of that sign is not waited for when what was found is damaged.
        fresh();
        fs::write(dir.join(NOTE), "{ damaged").unwrap();
        let mut made = std::process::Command::new("mkfifo");
        assert!(made.arg(dir.join(NEEDED)).status().unwrap().success());
        let (tell, told) = std::sync::mpsc::channel();
        let at = dir.clone();
        std::thread::spawn(move || {
            let mut past = Past::default();
            past.keep_in(at);
            let review = Review {
                damages: past.known(),
                ..reviewed("a", vec![])
            };
            let _ = tell.send(past.with(review, &[], true));
        });
        let said = told.recv_timeout(std::time::Duration::from_secs(20));
        assert!(said.unwrap().history.is_some());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn what_must_be_fixed_is_known_by_its_words_too() {
        let mut past = Past::default();
        past.with(
            reviewed("a", vec![must("/title", "It says nothing.")]),
            &[],
            true,
        );
        // The same contents, and other words at the same place: both are to be answered.
        let again = past.with(
            reviewed("a", vec![must("/title", "It is empty.")]),
            &[],
            true,
        );
        assert_eq!(
            said(&again),
            ["It is empty.", "It says nothing."],
            "{again:?}"
        );
    }
}
