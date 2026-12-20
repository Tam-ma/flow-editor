//! The app's own GitHub sign-in: the device flow of a GitHub OAuth app. The person enters a short
//! code on github.com; the app asks GitHub until it is approved, and keeps the token in the
//! keychain. The OAuth app's client id is public, not a secret: it is a build setting,
//! `FLOW_EDITOR_GITHUB_CLIENT_ID`. Without one this sign-in is not offered, and the `gh` sign-in is
//! the only one.

use super::secret::Token;
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

/// The scopes the token needs: the private flows repository, and pull requests in it.
const SCOPE: &str = "repo";
const CODE_URL: &str = "https://github.com/login/device/code";
const TOKEN_URL: &str = "https://github.com/login/oauth/access_token";
const GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";

/// The OAuth app's client id the app was built with; none when it was built without.
pub fn client_id() -> Option<&'static str> {
    option_env!("FLOW_EDITOR_GITHUB_CLIENT_ID")
        .map(str::trim)
        .filter(|id| !id.is_empty())
}

/// A sign-in begun: what the person is shown, and what the app asks GitHub with.
#[derive(Debug)]
pub struct Started {
    pub shown: Shown,
    device_code: String,
    pub interval: Duration,
    pub expires_in: Duration,
}

/// What the page is given: the code and where to enter it.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Shown {
    pub code: String,
    pub url: String,
}

/// GitHub's answer while the person has not yet approved.
#[derive(Debug)]
pub enum Poll {
    Wait,
    /// Ask less often: by this much more.
    SlowDown(Duration),
    Done(Token),
    /// It will not be approved: expired, denied, or refused.
    Ended(String),
}

/// GitHub's answer to the request for a code.
pub fn started_of(answer: &Value) -> Result<Started, String> {
    let text = |k: &str| answer.get(k).and_then(Value::as_str).map(str::to_owned);
    let secs = |k: &str, or: u64| answer.get(k).and_then(Value::as_u64).unwrap_or(or);
    match (
        text("device_code"),
        text("user_code"),
        text("verification_uri"),
    ) {
        (Some(device_code), Some(code), Some(url)) if url.starts_with("https://github.com/") => {
            Ok(Started {
                shown: Shown { code, url },
                device_code,
                interval: Duration::from_secs(secs("interval", 5).max(1)),
                expires_in: Duration::from_secs(secs("expires_in", 900)),
            })
        }
        _ => Err(ended(answer).unwrap_or_else(|| "GitHub gave no code to enter".to_owned())),
    }
}

/// GitHub's answer to a poll.
pub fn poll_of(answer: &Value) -> Poll {
    if let Some(token) = answer
        .get("access_token")
        .and_then(Value::as_str)
        .and_then(|t| Token::new(t.to_owned()))
    {
        return Poll::Done(token);
    }
    match answer.get("error").and_then(Value::as_str) {
        Some("authorization_pending") => Poll::Wait,
        Some("slow_down") => Poll::SlowDown(Duration::from_secs(
            answer.get("interval").and_then(Value::as_u64).unwrap_or(10),
        )),
        _ => Poll::Ended(ended(answer).unwrap_or_else(|| "GitHub said nothing".to_owned())),
    }
}

/// An error of GitHub's, in plain words.
fn ended(answer: &Value) -> Option<String> {
    let code = answer.get("error").and_then(Value::as_str)?;
    Some(
        match code {
            "expired_token" => "the code expired: sign in again",
            "access_denied" => "the sign-in was cancelled on GitHub",
            "device_flow_disabled" => "the editor's GitHub app does not allow this sign-in",
            "incorrect_client_credentials" => "the editor's GitHub app is not known to GitHub",
            "unsupported_grant_type" | "incorrect_device_code" => "GitHub refused the sign-in",
            _ => "GitHub refused the sign-in",
        }
        .to_owned(),
    )
}

fn post(url: &str, form: &[(&str, &str)]) -> Result<Value, String> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(30)))
        .http_status_as_error(false)
        .build()
        .into();
    let mut answer = agent
        .post(url)
        .header("Accept", "application/json")
        .send_form(form.iter().copied())
        .map_err(|_| "GitHub cannot be reached".to_owned())?;
    answer
        .body_mut()
        .read_json::<Value>()
        .map_err(|_| "GitHub's answer could not be read".to_owned())
}

/// Asks GitHub for a code to show.
pub fn start(client_id: &str) -> Result<Started, String> {
    started_of(&post(
        CODE_URL,
        &[("client_id", client_id), ("scope", SCOPE)],
    )?)
}

/// Asks once whether the code was approved.
pub fn poll(client_id: &str, started: &Started) -> Poll {
    match post(
        TOKEN_URL,
        &[
            ("client_id", client_id),
            ("device_code", &started.device_code),
            ("grant_type", GRANT),
        ],
    ) {
        Ok(answer) => poll_of(&answer),
        // Offline for a moment: ask again.
        Err(_) => Poll::Wait,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_code_is_shown_and_the_device_code_is_not() {
        let s = started_of(&json!({
            "device_code": "sample-device-code", "user_code": "WDJB-MJHT",
            "verification_uri": "https://github.com/login/device", "interval": 5, "expires_in": 899
        }))
        .unwrap();
        assert_eq!(
            s.shown,
            Shown {
                code: "WDJB-MJHT".into(),
                url: "https://github.com/login/device".into()
            }
        );
        assert_eq!(s.interval, Duration::from_secs(5));
        assert!(!serde_json::to_string(&s.shown)
            .unwrap()
            .contains("sample-device-code"));
    }

    #[test]
    fn a_code_to_enter_anywhere_but_github_is_refused() {
        let e = started_of(&json!({
            "device_code": "x", "user_code": "ABCD-EFGH", "verification_uri": "https://example.invalid/"
        }))
        .unwrap_err();
        assert_eq!(e, "GitHub gave no code to enter");
    }

    #[test]
    fn a_refusal_is_said_in_plain_words() {
        let e = started_of(&json!({"error": "device_flow_disabled"})).unwrap_err();
        assert!(e.contains("does not allow"), "{e}");
    }

    #[test]
    fn polls_wait_slow_down_end_or_give_the_token() {
        assert!(matches!(
            poll_of(&json!({"error": "authorization_pending"})),
            Poll::Wait
        ));
        assert!(matches!(
            poll_of(&json!({"error": "slow_down", "interval": 10})),
            Poll::SlowDown(d) if d == Duration::from_secs(10)
        ));
        match poll_of(&json!({"error": "expired_token"})) {
            Poll::Ended(why) => assert!(why.contains("expired")),
            other => panic!("{other:?}"),
        }
        match poll_of(&json!({"access_token": "sample-token", "token_type": "bearer"})) {
            Poll::Done(t) => assert_eq!(t.reveal(), "sample-token"),
            other => panic!("{other:?}"),
        }
    }
}
