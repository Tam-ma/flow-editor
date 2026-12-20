//! The review of a publish: what a coding agent is asked, what counts as an answer, how it stands
//! with what was found before.

use super::agent::{Question, Reviewer};
use super::check::sha256;
use super::shell::{hidden, End, Shell};
use super::Flow;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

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
#[serde(deny_unknown_fields)]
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
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Found {
    #[serde(flatten)]
    pub finding: Finding,
    pub earlier: bool,
}

/// How the review of a publish stands.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Review {
    /// The agent that made it, its name with its version, and its model.
    pub agent: Option<String>,
    pub name: Option<String>,
    pub model: Option<String>,
    /// Why there is no review that counts. The others are empty then.
    pub why: Option<String>,
    /// What was reviewed.
    pub files: Vec<FileHash>,
    /// What is to be answered, or only to be known.
    pub findings: Vec<Found>,
    /// What an earlier review found, and this one no longer, in a file that has changed since.
    pub fixed: Vec<Found>,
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
    /// Why it goes out without a review.
    #[serde(default)]
    pub skipped: Option<String>,
}

/// Text of a model or a person on one line, without anything that shows as something else, and
/// without a sign-in or the places on this computer.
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
        let skipped = answers.skipped.as_deref().and_then(reason);
        if self.why.is_some() && skipped.is_none() {
            return Some("say in a short line why it is published without a review");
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Answer {
    files: Vec<String>,
    findings: Vec<Finding>,
}

/// The findings in an answer, when all of it is as asked. Anything else is no review: it is never
/// taken for one that found nothing.
fn read(answer: Value, flows: &[Flow]) -> Result<Vec<Finding>, String> {
    let answer: Answer = serde_json::from_value(answer)
        .map_err(|_| "its answer has not the form that was asked for")?;
    let given: BTreeMap<&str, &Flow> = flows.iter().map(|f| (&*f.chosen.file, f)).collect();
    let said: BTreeSet<&str> = answer.files.iter().map(|f| &**f).collect();
    if !said.iter().eq(given.keys()) {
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

/// What the reviews of one branch found so far, for as long as the app is open.
#[derive(Debug, Clone, Default)]
pub struct Past {
    /// What must be fixed, with the hash of the file it was found in.
    open: Vec<(Finding, String)>,
    fixed: Vec<Finding>,
}

impl Past {
    /// Takes in a new review, and gives it with what is left of those before. What was found in the
    /// very same file stays, whatever a later answer says; and only a review can tell that a
    /// changed file no longer has it.
    pub(super) fn with(&mut self, mut review: Review, flows: &[Flow]) -> Review {
        let now: BTreeMap<&str, &str> = review
            .files
            .iter()
            .map(|f| (&*f.path, &*f.sha256))
            .collect();
        let again = |f: &Finding| {
            let same = |g: &Found| (&g.finding.file, &g.finding.pointer) == (&f.file, &f.pointer);
            review.findings.iter().any(same)
        };
        let (mut stay, mut fixed) = (vec![], std::mem::take(&mut self.fixed));
        for (mut f, hash) in std::mem::take(&mut self.open) {
            let Some(at) = now.get(&*f.file) else {
                // It is not published this time.
                continue;
            };
            if again(&f) {
                continue;
            }
            if review.why.is_none() && **at != *hash {
                fixed.push(f);
                continue;
            }
            let flow = flows.iter().find(|x| x.chosen.file == f.file);
            let there = |p: &String| flow.is_some_and(|x| is_there(&x.chosen.text, p));
            f.pointer = f.pointer.filter(there);
            stay.push((f, hash));
        }
        fixed.retain(|f| now.contains_key(&*f.file) && !again(f));
        self.open = review
            .findings
            .iter()
            .filter(|f| f.finding.severity == Severity::MustFix)
            .map(|f| (f.finding.clone(), now[&*f.finding.file].to_owned()))
            .chain(stay.iter().cloned())
            .collect();
        self.fixed = fixed;
        let found = |finding: Finding| Found {
            finding,
            earlier: true,
        };
        review
            .findings
            .extend(stay.into_iter().map(|(f, _)| found(f)));
        review.fixed = self.fixed.iter().cloned().map(found).collect();
        review
    }
}

/// What a review is asked with: the same question is not asked twice.
#[derive(Clone, PartialEq, Eq)]
pub(super) struct Asked {
    agent: &'static str,
    about: String,
}

/// Has the flows reviewed, by the agent that was chosen or the first that is ready. `last` is the
/// review before, and what it was asked. Only a cancel ends it without one to show.
pub(super) fn review(
    shell: &Shell,
    finder: &super::tools::Finder,
    wanted: Option<&str>,
    flows: &[Flow],
    (before, reference): (&[Option<&str>], &[(String, String)]),
    last: &mut Option<(Asked, Review)>,
) -> Result<Review, End> {
    let mut now = None;
    let made = (|| -> Result<Review, End> {
        let reviewer = Reviewer::find(shell, finder, wanted)?;
        let about = about(flows, before, reference)
            .ok_or("it is too much text for a review by an agent")?;
        let asked = now.insert(Asked {
            agent: reviewer.id(),
            about,
        });
        if let Some((_, review)) = last.as_ref().filter(|(a, _)| a == asked) {
            return Ok(review.clone());
        }
        let question = Question {
            instructions: INSTRUCTIONS,
            about: &asked.about,
            schema: &schema(),
        };
        let heard = reviewer.ask(shell, &question)?;
        let findings = read(heard.answer, flows)
            .map_err(|why| format!("the review of {} cannot be used: {why}", reviewer.name))?;
        Ok(Review {
            agent: Some(reviewer.id().into()),
            name: Some(reviewer.name.clone()),
            model: Some(plain(&heard.model)),
            why: None,
            files: hashes(flows),
            findings: findings
                .into_iter()
                .map(|finding| Found {
                    finding,
                    earlier: false,
                })
                .collect(),
            fixed: vec![],
        })
    })();
    if shell.stop.asked() {
        return Err(End::Cancelled);
    }
    match made {
        Ok(review) => {
            *last = now.map(|asked| (asked, review.clone()));
            Ok(review)
        }
        Err(End::Cancelled) => Err(End::Cancelled),
        Err(End::Failed(f)) => Ok(Review::none(plain(&f.message), flows)),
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
    fn shows_one_line_and_no_place_on_this_computer() {
        let temp = std::env::temp_dir().join("x");
        let text = format!("a\n\u{202e}b  https://u:p@c.d/ in {}", temp.display());
        let said = plain(&text);
        assert!(said.starts_with("a b https://c.d/ in …"), "{said}");
        assert!(!said.contains(&*std::env::temp_dir().to_string_lossy()));
        assert_eq!(reason(" \n"), None);
    }
}
