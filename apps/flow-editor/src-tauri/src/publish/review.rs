//! The review of a publish: what a coding agent is asked, what counts as an answer, how it stands
//! with what was found before.

use super::agent::{Question, Reviewer};
use super::check::sha256;
use super::shell::{hidden, End, Shell};
use super::{strict, Flow};
use crate::release::token;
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
    /// What must be fixed, by what it is: its file, its place and its words, as they were found.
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

/// The question with a value of its own as the last thing in it. An agent that read only a part
/// does not know it: that all was written says nothing of that, since a pipe takes much that nobody
/// reads.
fn ended(about: &str, end: &str) -> String {
    let open = about.strip_suffix('}').expect("the question is an object");
    format!("{open},\"end\":{}}}", json!(end))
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
        "required": ["files", "findings", "end"],
        "properties": {
            "files": { "type": "array", "items": text },
            "findings": { "type": "array", "items": finding },
            "end": text,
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
    end: String,
}

impl Answer {
    /// Read by hand: serde also takes a list for an object, and what is left out for null.
    fn read(answer: &str) -> Option<Answer> {
        let answer = strict::json(answer)?;
        let [files, findings, end] = object(&answer, ["files", "findings", "end"])?;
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
            end: text(end)?,
        })
    }
}

/// The findings in an answer, when all of it is as asked. Anything else is no review: it is never
/// taken for one that found nothing. `end` is what stood at the end of the question.
fn read(answer: &str, flows: &[Flow], end: &str) -> Result<Vec<Finding>, String> {
    let answer = Answer::read(answer).ok_or("its answer has not the form that was asked for")?;
    if answer.end != end {
        return Err(
            "it did not give back the end of what it was asked, so it may have read only a part"
                .into(),
        );
    }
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

/// One that must be fixed, and the contents of its file in which a review has found it. Those that
/// the person said why of, and that were sent so, are not among them any more: the answer is for
/// them, and for no others.
#[derive(Debug, Clone)]
struct Old {
    finding: Finding,
    hashes: BTreeSet<String>,
    /// A review of other contents no longer found it.
    fixed: bool,
    /// That it was fixed was shown, and those contents were sent: it is not shown as fixed again.
    /// It is still kept, for the contents it was found in.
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
}

/// What the reviews have found so far that must be fixed: by its file, whatever the file was
/// published with and under which name. It is kept only here, for as long as the editor is open:
/// the person is told so before it is closed.
#[derive(Debug, Default)]
pub struct Past {
    kept: Vec<Old>,
    /// The editor is being closed, and the person was told of all there was: what a review finds
    /// now could be told to nobody.
    closing: bool,
}

/// A thing that must still be fixed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Open {
    pub file: String,
    /// Where in the file, as a JSON pointer: two may be in the same words.
    pub place: Option<String>,
    pub message: String,
}

impl Past {
    /// What must still be fixed: no review of a changed file has said that it is gone, and there are
    /// contents with it of which the person has not said why they are sent as they are.
    pub(super) fn open(&self) -> Vec<Open> {
        let open = |o: &&Old| !o.fixed;
        let all = self.kept.iter().filter(open);
        all.map(|o| Open {
            file: o.finding.file.clone(),
            place: o.finding.pointer.clone(),
            message: o.finding.message.clone(),
        })
        .collect()
    }

    /// Decides that the editor is closed, unless something must be fixed that the person was not
    /// `told`: then gives all there is. No review is taken in between or after it.
    pub(super) fn close(&mut self, told: &[Open]) -> Result<(), Vec<Open>> {
        let open = self.open();
        if open.iter().any(|point| !told.contains(point)) {
            return Err(open);
        }
        self.closing = true;
        Ok(())
    }

    /// It was not closed after all.
    pub(super) fn stay(&mut self) {
        self.closing = false;
    }

    #[cfg(test)]
    pub(super) fn found(&mut self, file: &str, place: &str, message: &str) {
        if self.closing {
            return;
        }
        let finding = Finding {
            file: file.into(),
            pointer: Some(place.into()),
            severity: Severity::MustFix,
            message: message.into(),
            change: "Say it.".into(),
        };
        self.kept.push(Old::new(finding, "some contents"));
    }

    /// The person has said why each of these is as it is, and they are sent: what that review
    /// showed is forgotten for the contents that were sent, and only for them. Found in other
    /// contents too, it stays with those.
    pub(super) fn forget(&mut self, review: &Review) {
        let ids = |all: &[Found]| -> BTreeSet<String> {
            all.iter().filter_map(|f| f.id.clone()).collect()
        };
        let (shown, fixed) = (ids(&review.findings), ids(&review.fixed));
        let now: BTreeMap<&str, &str> = review
            .files
            .iter()
            .map(|f| (&*f.path, &*f.sha256))
            .collect();
        self.kept.retain_mut(|old| {
            let id = ident(&old.finding);
            if shown.contains(&id) {
                if let Some(hash) = now.get(&*old.finding.file) {
                    old.hashes.remove(*hash);
                }
            }
            if old.fixed && fixed.contains(&id) {
                old.told = true;
            }
            !old.hashes.is_empty()
        });
    }

    /// Takes in a new review, and gives it with what is left of those before; none when it came too
    /// late, for the editor is being closed. What must be fixed in
    /// a file stays with the contents it was found in, whatever a later answer says; and only a
    /// review can tell that a changed file no longer has it.
    pub(super) fn with(&mut self, mut review: Review, flows: &[Flow]) -> Option<Review> {
        if self.closing {
            return None;
        }
        // What it says twice is one thing to fix, or one of the two would seem to be fixed later.
        let mut said = BTreeSet::new();
        review
            .findings
            .retain(|f| f.finding.severity != Severity::MustFix || said.insert(ident(&f.finding)));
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
            review.findings.push(earlier(&old.finding, flows));
        }
        let new = new.into_iter().map(|f| (now[&f.file].clone(), f));
        self.kept.extend(new.map(|(hash, f)| Old::new(f, &hash)));
        Some(ided(review))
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
fn earlier(finding: &Finding, flows: &[Flow]) -> Found {
    let mut shown = finding.clone();
    let flow = flows.iter().find(|x| x.chosen.file == finding.file);
    let there = |p: &String| flow.is_some_and(|x| is_there(&x.chosen.text, p));
    shown.pointer = shown.pointer.filter(there);
    Found {
        finding: shown,
        earlier: true,
        id: Some(ident(finding)),
    }
}

/// What a review is asked with, but for its end, which is new each time: the same question is not
/// asked twice.
#[derive(Clone, PartialEq, Eq)]
pub(super) struct Asked {
    agent: &'static str,
    about: String,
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
) -> Result<Review, End> {
    let mut now = None;
    let made = (|| -> Result<Review, End> {
        let wanted = wanted.ok_or("no agent was chosen to review it")?;
        let reviewer = Reviewer::find(shell, finder, wanted)?;
        let personal = reviewer.personal;
        let about = about(flows, before, reference)
            .ok_or("it is too much text for a review by an agent")?;
        let asked = now.insert(Asked {
            agent: reviewer.id(),
            about,
        });
        // One that was made with other instructions of the person's is another review.
        let same = |(a, r): &&(Asked, Review)| a == asked && r.personal == personal;
        if let Some((_, review)) = last.as_ref().filter(same) {
            return Ok(review.clone());
        }
        let end = token();
        let question = Question {
            instructions: INSTRUCTIONS,
            about: &ended(&asked.about, &end),
            schema: &schema(),
        };
        let heard = reviewer.ask(shell, &question)?;
        let findings = read(&heard.answer, flows, &end)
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
        Err(End::Failed(f)) => Ok(Review {
            // The next one is asked of the same, unless the person takes another.
            agent: now.map(|asked| asked.agent).or(wanted).map(Into::into),
            details: f.log,
            ..Review::none(plain(&f.message), flows)
        }),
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
            ..Review::default()
        }
    }

    fn said(review: &Review) -> Vec<&str> {
        let all = review.findings.iter().map(|f| &*f.finding.message);
        let mut all: Vec<&str> = all.collect();
        all.sort();
        all
    }

    fn with(past: &mut Past, contents: &str, findings: Vec<Found>) -> Review {
        past.with(reviewed(contents, findings), &[]).unwrap()
    }

    #[test]
    fn what_must_be_fixed_in_some_contents_stays_when_other_contents_are_sent() {
        let mut past = Past::default();
        with(&mut past, "a", vec![must("/title", "It says nothing.")]);
        // Other contents, with the same at the same place: those are sent, after a reason.
        let b = with(&mut past, "b", vec![must("/title", "It says nothing.")]);
        past.forget(&b);
        // The answer was for those contents: with the first ones it is still open, and is told of
        // before the editor is closed, without another review.
        assert_eq!(past.open().len(), 1);
        assert_eq!(past.close(&[]).unwrap_err(), past.open());
        // The first contents still have it, whatever the agent says of them now.
        let a = with(&mut past, "a", vec![]);
        assert_eq!(said(&a), ["It says nothing."], "{a:?}");
        assert_eq!(past.open().len(), 1);
        // Once those are answered too, nothing is left of it.
        past.forget(&a);
        assert_eq!(past.open(), []);
        past.close(&[]).unwrap();
    }

    #[test]
    fn what_must_be_fixed_is_known_by_its_words_too() {
        let mut past = Past::default();
        with(&mut past, "a", vec![must("/title", "It says nothing.")]);
        // The same contents, and other words at the same place: both are to be answered.
        let again = with(&mut past, "a", vec![must("/title", "It is empty.")]);
        assert_eq!(
            said(&again),
            ["It is empty.", "It says nothing."],
            "{again:?}"
        );
    }

    #[test]
    fn what_a_review_says_twice_is_one_thing_to_fix() {
        let mut past = Past::default();
        let title = || must("/title", "It says nothing.");
        let a = with(&mut past, "a", vec![title(), title()]);
        assert_eq!((said(&a), past.open().len()), (vec!["It says nothing."], 1));
        // It is still there in other contents, and nothing of it is called fixed.
        let b = with(&mut past, "b", vec![title()]);
        assert_eq!((said(&b), past.open().len()), (vec!["It says nothing."], 1));
        assert_eq!(b.fixed, []);
        // The same words at another place are another thing, and a note is none.
        let mut note = title();
        note.finding.severity = Severity::Note;
        let c = with(
            &mut past,
            "c",
            vec![
                title(),
                must("/steps/0", "It says nothing."),
                note.clone(),
                note,
            ],
        );
        assert_eq!((c.findings.len(), past.open().len()), (4, 2));
    }

    #[test]
    fn nothing_is_taken_in_once_the_editor_is_being_closed() {
        let mut past = Past::default();
        let title = || vec![must("/title", "It says nothing.")];
        with(&mut past, "a", title());
        // It was not told yet, so nothing is decided and the next review counts.
        let told = past.close(&[]).unwrap_err();
        assert_eq!(told, past.open());
        with(&mut past, "a", vec![must("/steps/0", "It does nothing.")]);
        assert_eq!(past.close(&told).unwrap_err().len(), 2);
        past.close(&past.open()).unwrap();
        // From here on nobody would be told.
        let late = || reviewed("a", vec![must("/steps/1", "It never ends.")]);
        assert_eq!(past.with(late(), &[]), None);
        assert_eq!(past.open().len(), 2);
        past.stay();
        assert!(past.with(late(), &[]).is_some());
        assert_eq!(past.open().len(), 3);
    }
}
