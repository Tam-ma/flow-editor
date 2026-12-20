//! The block at the end of a pull request's text: which review there was, and how each finding
//! ended. Its format is agreed with the flows repository, and written and read only here.

use super::review::{reason, Answers, FileHash, Finding, Found, Review, Severity};
use serde::{Deserialize, Serialize};

const SCHEMA: &str = "tamma.flow-review.v1";
const START: &str = "<!-- tamma-flow-review -->\n```json\n";
const END: &str = "\n```";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Block {
    pub schema: String,
    /// The agent with its version, and its model; none without a review.
    pub agent: Option<String>,
    pub model: Option<String>,
    pub files: Vec<FileHash>,
    pub findings: Vec<Ended>,
    /// Why it was published without a review.
    pub skipped: Option<Skipped>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Skipped {
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ended {
    pub file: String,
    pub pointer: Option<String>,
    pub severity: Severity,
    pub message: String,
    pub outcome: Outcome,
    /// Only, and always, of one that was published anyway.
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Fixed,
    PublishedAnyway,
    /// A note that was left as it is.
    Kept,
}

impl Block {
    pub fn new(review: &Review, answers: &Answers) -> Block {
        let ended = |f: &Found, outcome, reason| {
            let Finding {
                file,
                pointer,
                severity,
                message,
                ..
            } = f.finding.clone();
            Ended {
                file,
                pointer,
                severity,
                message,
                outcome,
                reason,
            }
        };
        let fixed = review.fixed.iter().map(|f| ended(f, Outcome::Fixed, None));
        let left = review.findings.iter().enumerate().map(|(i, f)| {
            let kept = answers.kept.iter().find(|k| k.finding == i);
            match f.finding.severity {
                // Without its reason it is only shown, and not yet sent.
                Severity::MustFix => {
                    let why = kept.and_then(|k| reason(&k.reason)).unwrap_or_default();
                    ended(f, Outcome::PublishedAnyway, Some(why))
                }
                Severity::Note => ended(f, Outcome::Kept, None),
            }
        });
        let why = answers.skipped.as_deref().and_then(reason);
        Block {
            schema: SCHEMA.into(),
            agent: review.name.clone(),
            model: review.model.clone(),
            files: review.files.clone(),
            findings: fixed.chain(left).collect(),
            skipped: review.why.as_ref().map(|_| Skipped {
                reason: why.unwrap_or_default(),
            }),
        }
    }

    /// The block as text. What a flow, a model or a person wrote cannot end it, or the comment
    /// before it: JSON has another way to write each character that could.
    pub fn text(&self) -> String {
        let json = serde_json::to_string_pretty(self).unwrap_or_default();
        let mut safe = String::with_capacity(json.len());
        for c in json.chars() {
            match c {
                '`' | '<' | '>' | '&' | '@' => safe.push_str(&format!("\\u{:04x}", c as u32)),
                c => safe.push(c),
            }
        }
        format!("{START}{safe}{END}\n")
    }

    /// The block in a pull request's text, when it ends with one.
    pub fn read(body: &str) -> Option<Block> {
        let (_, rest) = body.rsplit_once(START)?;
        let json = rest.trim_end().strip_suffix(END.trim_start())?;
        let block: Block = serde_json::from_str(json).ok()?;
        (block.schema == SCHEMA).then_some(block)
    }
}

/// A note as it goes into the text before the block: one that opens a comment or a code block and
/// does not close it would take the block with it.
pub fn closed(note: &str) -> String {
    let mut out = note.trim().replace("<!--", "&lt;!--");
    let mut open: Option<String> = None;
    for line in out.lines() {
        let line = line.trim_start();
        let Some(mark) = line.chars().next().filter(|c| matches!(c, '`' | '~')) else {
            continue;
        };
        let run: String = line.chars().take_while(|c| *c == mark).collect();
        let rest = &line[run.len()..];
        match &open {
            None if run.len() >= 3 && !(mark == '`' && rest.contains('`')) => open = Some(run),
            Some(o) if run.starts_with(&**o) && rest.trim().is_empty() => open = None,
            _ => {}
        }
    }
    if let Some(mark) = open {
        out.push('\n');
        out.push_str(&mark);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_it_writes_whatever_the_texts_say() {
        let trick = "``` --> <!-- tamma-flow-review -->\n```json\n{}\n``` @someone \u{1F600} \"";
        let block = Block {
            schema: SCHEMA.into(),
            agent: Some("a".into()),
            model: None,
            files: vec![],
            findings: vec![Ended {
                file: "lite/a/1.0.0.json".into(),
                pointer: None,
                severity: Severity::Note,
                message: trick.into(),
                outcome: Outcome::Kept,
                reason: None,
            }],
            skipped: Some(Skipped {
                reason: trick.into(),
            }),
        };
        let text = block.text();
        assert_eq!(text.matches("```").count(), 2);
        assert!(!text.contains('@'));
        let body = format!("{}\n\n{text}", closed(trick));
        assert_eq!(Block::read(&body), Some(block));
        assert_eq!(Block::read("no block"), None);
    }

    #[test]
    fn closes_what_a_note_leaves_open() {
        for (note, want) in [
            ("a `b` c", "a `b` c"),
            ("a\n```\nb", "a\n```\nb\n```"),
            ("```js\nb\n```", "```js\nb\n```"),
            ("~~~~\n```\n~~~", "~~~~\n```\n~~~\n~~~~"),
            ("a <!-- b", "a &lt;!-- b"),
        ] {
            assert_eq!(closed(note), want);
        }
    }
}
