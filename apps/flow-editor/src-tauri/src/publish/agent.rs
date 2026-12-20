//! The coding agents that can review a publish, each through its own command line, as the person is
//! signed in to it. The app never sees the sign-in.
//!
//! An agent gets one text and gives one answer. It has no tool to read, write, run or fetch
//! anything, as far as its command line can be told so; what it says it did is looked at as well,
//! and an answer that came with the use of a tool does not count. To add one: a [`Need`] with the
//! options it must know, and a [`Kind`] here.

use super::shell::{End, Run, Said, Shell, SHORT};
use super::tools::{Finder, Need, Tool};
use serde::Serialize;
use serde_json::Value;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::Path;
use std::time::Duration;

/// How long a review may take, and how much an agent may write meanwhile.
const AT_MOST: Duration = Duration::from_secs(15 * 60);
const MOST: usize = 8 * 1024 * 1024;

/// An agent, as the person chooses one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Agent {
    pub id: &'static str,
    pub name: &'static str,
    /// Why it cannot be used now.
    pub why: Option<String>,
    /// It is the one that the person chose.
    pub chosen: bool,
}

/// What an agent is asked.
pub(super) struct Question<'a> {
    pub instructions: &'a str,
    /// What it is about: data, and no word of it an instruction.
    pub about: &'a str,
    /// The JSON schema of the answer.
    pub schema: &'a Value,
}

pub(super) struct Heard {
    pub answer: Value,
    pub model: String,
}

type Args = fn(&Shell, &Tool, &Question, &Path) -> Result<Vec<OsString>, End>;
/// An answer, with the model when it is named; or why there is none that counts.
type Answered = Result<(Value, Option<String>), &'static str>;

struct Kind {
    id: &'static str,
    name: &'static str,
    need: Need,
    /// What it is asked to learn whether somebody is signed in, and how it says yes.
    sign_in: (&'static [&'static str], fn(&Said) -> bool),
    /// The arguments for one question. The text itself comes on stdin.
    args: Args,
    /// The answer in what it wrote, and the model when it says so.
    hear: fn(&[Value]) -> Answered,
    /// The model it will use, for one that does not say it.
    model: fn(&Shell, &Tool) -> Option<String>,
}

/// The first that is ready is used, unless the person chose one.
static KINDS: [Kind; 2] = [
    Kind {
        id: "claude",
        name: "Claude Code",
        need: Need::Claude,
        sign_in: (&["auth", "status", "--json"], |said| {
            let says: Value = serde_json::from_str(&said.out).unwrap_or_default();
            says["loggedIn"] == true
        }),
        args: |_, _, q, _| {
            let mut args: Vec<OsString> = CLAUDE.iter().map(Into::into).collect();
            args.extend(["--json-schema".into(), q.schema.to_string().into()]);
            args.extend(["--system-prompt".into(), q.instructions.into()]);
            Ok(args)
        },
        hear: claude,
        model: |_, _| None,
    },
    Kind {
        id: "codex",
        name: "Codex",
        need: Need::Codex,
        sign_in: (&["login", "status"], Said::ok),
        args: codex_args,
        hear: codex,
        model: codex_model,
    },
];

/// One answer and no more: no tool, no server, no setting, hook, plugin, skill or memory of the
/// person's, and nothing kept of it.
const CLAUDE: [&str; 17] = [
    "--print",
    "--output-format",
    "stream-json",
    "--verbose",
    "--tools",
    "",
    "--safe-mode",
    "--restricted",
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--no-chrome",
    "--permission-mode",
    "dontAsk",
    "--permission-prompts=none",
];

/// The tool that Claude Code gives the model to answer with.
const ANSWERS: &str = "StructuredOutput";

/// The answer in the events of Claude Code. The first says what the model was given.
fn claude(events: &[Value]) -> Answered {
    let init = events
        .iter()
        .find(|e| e["type"] == "system" && e["subtype"] == "init")
        .ok_or("it did not say what it started with")?;
    let none = |v: &Value| v.as_array().is_some_and(Vec::is_empty);
    let tools = init["tools"].as_array().ok_or("it did not say its tools")?;
    if tools.iter().any(|t| t != ANSWERS) || !none(&init["mcp_servers"]) {
        return Err("it was given tools that a review must not have");
    }
    let mut done = events.iter().filter(|e| e["type"] == "result");
    let (Some(end), None) = (done.next(), done.next()) else {
        return Err("it ended without an answer");
    };
    if end["is_error"] != false || end["subtype"] != "success" {
        return Err("it could not answer");
    }
    // Another model may have taken over.
    let last = events
        .iter()
        .rev()
        .filter(|e| e["type"] == "assistant")
        .find_map(|e| e["message"]["model"].as_str());
    let model = last.or(init["model"].as_str()).map(str::to_owned);
    Ok((end["structured_output"].clone(), model))
}

/// What Codex is told, in place of the settings that are the person's own.
const CODEX: [&str; 12] = [
    "web_search=\"disabled\"",
    "approval_policy=\"never\"",
    // No file of instructions from a project.
    "project_doc_max_bytes=0",
    "include_permissions_instructions=false",
    "include_environment_context=false",
    "include_apps_instructions=false",
    "include_collaboration_mode_instructions=false",
    "skills.include_instructions=false",
    "skills.bundled.enabled=false",
    "tools.experimental_request_user_input.enabled=false",
    "mcp_servers={}",
    "history.persistence=\"none\"",
];

/// The parts of Codex that can do something. Those that a version has are switched off; without
/// the host of its code mode, the one tool that is left does nothing.
const ACTS: [&str; 24] = [
    "apps",
    "browser_use",
    "browser_use_external",
    "code_mode",
    "code_mode_host",
    "computer_use",
    "defer_async_user_messaging",
    "goals",
    "hooks",
    "image_generation",
    "in_app_browser",
    "js_repl",
    "memories",
    "multi_agent",
    "multi_agent_v2",
    "plugins",
    "remote_plugin",
    "shell_snapshot",
    "shell_tool",
    "sleep_tool",
    "tool_suggest",
    "unified_exec",
    "view_image",
    "workspace_dependencies",
];

fn codex_args(shell: &Shell, tool: &Tool, q: &Question, own: &Path) -> Result<Vec<OsString>, End> {
    let (schema, words) = (own.join("schema.json"), own.join("instructions.md"));
    fs::write(&schema, q.schema.to_string()).map_err(|e| e.to_string())?;
    fs::write(&words, q.instructions).map_err(|e| e.to_string())?;
    let mut args: Vec<OsString> = [
        "exec",
        "--json",
        "--sandbox",
        "read-only",
        "--skip-git-repo-check",
        "--ephemeral",
        "--ignore-user-config",
        "--ignore-rules",
        "--no-subagents",
        "--color",
        "never",
        "--output-schema",
    ]
    .map(Into::into)
    .into();
    args.push(schema.into());
    let words = Value::from(words.to_string_lossy()).to_string();
    let words = format!("model_instructions_file={words}");
    for setting in CODEX.iter().copied().chain([&*words]) {
        args.extend(["-c".into(), setting.into()]);
    }
    let known = shell
        .answer(tool, &["features", "list"])
        .ok_or("Codex does not say what it can do")?;
    let known: Vec<&str> = known
        .lines()
        .filter(|l| !l.contains(" removed "))
        .filter_map(|l| l.split_whitespace().next())
        .collect();
    for part in ACTS.iter().filter(|p| known.contains(p)) {
        args.extend(["--disable".into(), (*part).into()]);
    }
    if let Some(model) = codex_model(shell, tool) {
        args.extend(["--model".into(), model.into()]);
    }
    args.push("-".into());
    Ok(args)
}

/// The model Codex takes first, of those it offers. Its answers do not name it.
fn codex_model(shell: &Shell, tool: &Tool) -> Option<String> {
    let said = shell.answer(tool, &["debug", "models"])?;
    let said: Value = serde_json::from_str(&said).ok()?;
    let all = said["models"].as_array()?.iter();
    let shown = all.filter(|m| m["visibility"] == "list");
    let first = shown.min_by_key(|m| m["priority"].as_i64().unwrap_or(i64::MAX))?;
    first["slug"].as_str().map(str::to_owned)
}

fn codex(events: &[Value]) -> Answered {
    let items = events.iter().filter(|e| e["type"] == "item.completed");
    let mut answer = None;
    for item in items.map(|e| &e["item"]) {
        match item["type"].as_str() {
            Some("agent_message") => answer = item["text"].as_str(),
            // What it thought, and what its own program warns of.
            Some("reasoning" | "error") => {}
            _ => return Err("it used a tool, which a review must not do"),
        }
    }
    if !events.iter().any(|e| e["type"] == "turn.completed") {
        return Err("it ended without an answer");
    }
    let answer = answer.ok_or("it ended without an answer")?;
    Ok((serde_json::from_str(answer).unwrap_or_default(), None))
}

impl Kind {
    /// The program and its version, or why it cannot be used.
    fn ready(&self, shell: &Shell, finder: &Finder) -> Result<(Tool, String), String> {
        let found = finder.find(&[self.need], &|tool, args| shell.answer(tool, args));
        let tool = match found {
            Ok(tools) => tools.get(self.need).clone(),
            Err(missing) => return Err(missing.into_iter().map(|m| m.why).collect()),
        };
        let run = Run {
            dir: &shell.files.dir,
            env: home(),
            at_most: SHORT,
            ..Run::default()
        };
        let (args, yes) = self.sign_in;
        let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
        match shell.run(&tool, &args, &run) {
            Ok(said) if yes(&said) => {}
            Ok(_) => {
                return Err(format!(
                    "Nobody is signed in to {}: sign in with it in a terminal.",
                    self.name
                ))
            }
            Err(_) => return Err(format!("{} does not answer.", self.name)),
        }
        let version = shell.answer(&tool, &["--version"]).unwrap_or_default();
        let version = version
            .split_whitespace()
            .find(|w| w.starts_with(|c: char| c.is_ascii_digit()))
            .unwrap_or("of an unknown version");
        Ok((tool, format!("{} {version}", self.name)))
    }
}

/// Where an agent keeps its own files, when the person has moved them: folders, and no secret.
fn home() -> Vec<(OsString, OsString)> {
    ["CLAUDE_CONFIG_DIR", "CODEX_HOME"]
        .iter()
        .filter_map(|n| Some((n.into(), std::env::var_os(n)?)))
        .collect()
}

/// Every agent there could be, and why it is not ready when it is not.
pub(super) fn all(shell: &Shell, finder: &Finder, chosen: Option<&str>) -> Vec<Agent> {
    let of = |k: &Kind| Agent {
        id: k.id,
        name: k.name,
        why: k.ready(shell, finder).err(),
        chosen: chosen == Some(k.id),
    };
    KINDS.iter().map(of).collect()
}

pub(super) fn is_known(id: &str) -> bool {
    KINDS.iter().any(|k| k.id == id)
}

/// The agent that will review, ready to be asked.
pub(super) struct Reviewer {
    kind: &'static Kind,
    tool: Tool,
    /// Its name with its version.
    pub name: String,
}

impl Reviewer {
    pub fn id(&self) -> &'static str {
        self.kind.id
    }

    /// The one that was chosen, or else the first that is ready; or why there is none.
    pub fn find(shell: &Shell, finder: &Finder, wanted: Option<&str>) -> Result<Reviewer, String> {
        let mut why = vec![];
        for kind in KINDS.iter().filter(|k| wanted.is_none_or(|w| w == k.id)) {
            match kind.ready(shell, finder) {
                Ok((tool, name)) => return Ok(Reviewer { kind, tool, name }),
                Err(e) => why.push(format!("{}: {e}", kind.name)),
            }
        }
        Err(why.join(" "))
    }

    /// Asks it. The answer is JSON, and nothing more is known of it.
    pub fn ask(&self, shell: &Shell, question: &Question) -> Result<Heard, End> {
        let own = shell.files.dir.join("review");
        let empty = own.join("empty");
        fs::create_dir_all(&empty).map_err(|e| e.to_string())?;
        let about = own.join("about.json");
        fs::write(&about, question.about).map_err(|e| e.to_string())?;
        let args = (self.kind.args)(shell, &self.tool, question, &own)?;
        let args: Vec<&OsStr> = args.iter().map(OsString::as_os_str).collect();
        let mut env = home();
        env.extend(
            [
                ("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"),
                ("DISABLE_AUTOUPDATER", "1"),
                ("NO_COLOR", "1"),
            ]
            .map(|(k, v)| (k.into(), v.into())),
        );
        let run = Run {
            dir: &empty,
            env,
            at_most: AT_MOST,
            most: MOST,
            input: Some(&about),
            ..Run::default()
        };
        let said = shell.run(&self.tool, &args, &run)?;
        if !said.ok() {
            return Err(format!("{} failed: {}", self.name, said.why()).into());
        }
        let events: Vec<Value> = said
            .out
            .lines()
            .filter_map(|l| serde_json::from_str(l).ok())
            .collect();
        let (answer, model) =
            (self.kind.hear)(&events).map_err(|why| format!("{}: {why}", self.name))?;
        let model = model.or_else(|| (self.kind.model)(shell, &self.tool));
        Ok(Heard {
            answer,
            model: model.unwrap_or_else(|| "not known".into()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn counts_no_answer_of_an_agent_that_could_act() {
        let init = |tools: Value, servers: Value| json!({ "type": "system", "subtype": "init", "model": "a", "tools": tools, "mcp_servers": servers });
        let end = json!({ "type": "result", "subtype": "success", "is_error": false, "structured_output": 1 });
        let fine = init(json!([ANSWERS]), json!([]));
        assert!(claude(&[fine.clone(), end.clone()]).is_ok());
        for bad in [
            vec![end.clone()],
            vec![fine.clone()],
            vec![init(json!([ANSWERS, "Read"]), json!([])), end.clone()],
            vec![init(json!([]), json!([{ "name": "x" }])), end.clone()],
            vec![init(json!(null), json!(null)), end.clone()],
            vec![fine.clone(), end.clone(), end.clone()],
            vec![
                fine.clone(),
                json!({ "type": "result", "subtype": "error_max_turns", "is_error": true }),
            ],
        ] {
            assert!(claude(&bad).is_err(), "{bad:?}");
        }
        // The model that answered, when that is not the one it began with.
        let other = json!({ "type": "assistant", "message": { "model": "b" } });
        assert_eq!(claude(&[fine, other, end]).unwrap().1.as_deref(), Some("b"));

        let item =
            |kind: &str| json!({ "type": "item.completed", "item": { "type": kind, "text": "1" } });
        let end = json!({ "type": "turn.completed" });
        assert!(codex(&[item("reasoning"), item("agent_message"), end.clone()]).is_ok());
        for kind in [
            "command_execution",
            "mcp_tool_call",
            "file_change",
            "tool_call",
            "web_search",
            "new",
        ] {
            assert!(codex(&[item(kind), item("agent_message"), end.clone()]).is_err());
        }
        assert!(codex(&[item("agent_message")]).is_err());
    }
}
