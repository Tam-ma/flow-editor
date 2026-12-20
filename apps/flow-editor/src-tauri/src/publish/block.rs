//! The block at the end of a pull request's text: which review there was, and how each finding
//! ended. Its format is agreed with the flows repository, and written and read only here.

use super::check::sha256;
use super::review::{reason, Answers, FileHash, Finding, Found, Review, Severity};
use super::strict;
use serde::{Deserialize, Serialize};

const SCHEMA: &str = "tamma.flow-review.v1";
const MARK: &str = "<!-- tamma-flow-review -->";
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
                '`' | '<' | '>' | '&' | '@' | '#' => safe.push_str(&format!("\\u{:04x}", c as u32)),
                c => safe.push(c),
            }
        }
        format!("{START}{safe}{END}\n")
    }

    /// The block in a pull request's text, when it ends with one, and has no other.
    pub fn read(body: &str) -> Option<Block> {
        // GitHub may end the lines its own way.
        let body = body.replace("\r\n", "\n");
        if body.matches(MARK).count() != 1 {
            return None;
        }
        let (_, rest) = body.split_once(START)?;
        let json = rest.trim_end().strip_suffix(END)?;
        let block: Block = serde_json::from_value(strict::json(json)?).ok()?;
        (block.schema == SCHEMA).then_some(block)
    }

    /// A number for the block in a text, which is another one when anything in it is.
    pub fn mark(body: &str) -> Option<String> {
        let block = Block::read(body)?;
        Some(sha256(serde_json::to_string(&block).ok()?.as_bytes()))
    }

    /// Whether it is what became of this review, with a reason wherever there must be one.
    pub fn ends(&self, review: &Review) -> bool {
        let says = |r: &Option<String>| r.as_deref().is_some_and(|r| !r.trim().is_empty());
        let fixed = review.fixed.iter().map(|f| (f, true));
        let all = fixed.chain(review.findings.iter().map(|f| (f, false)));
        let is = |(one, (found, fixed)): (&Ended, (&Found, bool))| {
            let f = &found.finding;
            let ended = match (fixed, f.severity) {
                (true, _) => one.outcome == Outcome::Fixed && one.reason.is_none(),
                (_, Severity::MustFix) => {
                    one.outcome == Outcome::PublishedAnyway && says(&one.reason)
                }
                (_, Severity::Note) => one.outcome == Outcome::Kept && one.reason.is_none(),
            };
            let same = (&one.file, &one.pointer, &one.severity, &one.message)
                == (&f.file, &f.pointer, &f.severity, &f.message);
            ended && same
        };
        let skipped = match &self.skipped {
            Some(s) => review.why.is_some() && !s.reason.trim().is_empty(),
            None => review.why.is_none(),
        };
        skipped
            && (&self.agent, &self.model, &self.files)
                == (&review.name, &review.model, &review.files)
            && self.findings.len() == review.fixed.len() + review.findings.len()
            && self.findings.iter().zip(all).all(is)
    }
}

/// Breaks a word for GitHub, and for nobody who reads it.
const BREAK: char = '\u{200b}';

/// What ends an issue when a link or a number comes after it.
const CLOSES: [&str; 9] = [
    "closed", "closes", "close", "fixed", "fixes", "fix", "resolved", "resolves", "resolve",
];

/// What GitHub takes as an order when it is in the message of a commit.
const ORDERS: [&str; 6] = [
    "[skip ci]",
    "[ci skip]",
    "[no ci]",
    "[skip actions]",
    "[actions skip]",
    "skip-checks:",
];

/// A person's text for a title, a text or a message on GitHub, where it must do nothing: call
/// nobody by an `@`, link or close no issue, and skip no check. It reads as it was written.
pub fn harmless(text: &str) -> String {
    // It keeps every place in the text.
    let low = text.to_ascii_lowercase();
    let links = low.contains("://") || low.contains("github.com/");
    let word = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
    let digit = |c: Option<char>| c.is_some_and(|c| c.is_ascii_digit());
    let mut out = String::with_capacity(text.len());
    let mut before = None;
    for (at, c) in text.char_indices() {
        out.push(c);
        let (rest, after) = (&low[at..], text[at + c.len_utf8()..].chars().next());
        let begins = !word(before);
        let closes = |k: &str| rest.starts_with(k) && !word(rest[k.len()..].chars().next());
        let breaks = match c {
            '@' => begins && word(after),
            '#' => digit(after),
            '-' => digit(after) && low[..at].ends_with("gh"),
            _ => {
                ORDERS.iter().any(|o| rest.starts_with(o))
                    || (links && begins && CLOSES.iter().any(|k| closes(k)))
            }
        };
        if breaks {
            out.push(BREAK);
        }
        before = Some(c);
    }
    out
}

/// A text for Markdown, in which the other way to write a character is only that: `&#64;` is an
/// `@` to GitHub.
fn plain_signs(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for (at, c) in text.char_indices() {
        out.push(c);
        let name: &str = &text[at + c.len_utf8()..];
        let end = name.find(|c: char| !c.is_ascii_alphanumeric() && c != '#');
        if c == '&' && end.is_some_and(|e| e > 0 && name[e..].starts_with(';')) {
            out.push_str("amp;");
        }
    }
    out
}

/// A changelog note as it goes into the text of a pull request.
pub fn shown(note: &str) -> String {
    closed(&harmless(&plain_signs(note)))
}

/// A note as it goes into the text before the block: one that opens a comment or a code block and
/// does not close it would take the block with it.
fn closed(note: &str) -> String {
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
    fn reads_no_block_that_is_not_the_only_one() {
        let block = Block::new(&Review::default(), &Answers::default());
        let text = block.text();
        let mark = Block::mark(&text);
        assert!(mark.is_some());
        assert_eq!(
            Block::mark(&format!("More.\n\n{text}").replace('\n', "\r\n")),
            mark
        );
        for other in [
            format!("{text}{text}"),
            format!("{text}more"),
            text.replace("\"model\"", "\"model\": null, \"model\""),
            text.replace("v1", "v2"),
        ] {
            assert_eq!(Block::read(&other), None, "{other}");
        }
    }

    #[test]
    fn breaks_what_github_would_act_on_and_nothing_else() {
        for (text, want) in [
            (
                "a@b.c, @, @ x, # 1, #a, fix it, x-1",
                "a@b.c, @, @ x, # 1, #a, fix it, x-1",
            ),
            ("@a (@b/c) é@d", "@|a (@|b/c) é@|d"),
            ("Closes #12 o/r#3 GH-4", "Closes #|12 o/r#|3 GH-|4"),
            ("FIXES: https://x, prefixes", "F|IXES: https://x, prefixes"),
            ("[Skip CI] x", "[|Skip CI] x"),
        ] {
            assert_eq!(harmless(text), want.replace('|', "\u{200b}"));
        }
        assert_eq!(
            plain_signs("AT&T; &#64;a &commat;b & c"),
            "AT&amp;T; &amp;#64;a &amp;commat;b & c"
        );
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
