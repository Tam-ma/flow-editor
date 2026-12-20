//! The token of the app's own GitHub sign-in, kept in the system's keychain (the Keychain on
//! macOS, the Credential Manager on Windows). It is never shown, logged, written to a file or sent
//! to the page: it has no `Display` and no `Serialize`, and its `Debug` says only that it is one.

use std::fmt;
use std::sync::Mutex;

/// Where the keychain keeps it: one entry for the app.
const SERVICE: &str = "dev.tamma.flow-editor";
const ACCOUNT: &str = "github";

/// A GitHub token. Read only by git's credential helper and the API calls of the sign-in.
pub struct Token(String);

impl Token {
    pub fn new(text: String) -> Option<Token> {
        let text = text.trim().to_owned();
        (!text.is_empty()).then_some(Token(text))
    }

    /// The token itself, for the one place that hands it on.
    pub(crate) fn reveal(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Token {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Token(hidden)")
    }
}

/// Where the token is kept. Its errors never hold the token.
pub trait Keychain: Send + Sync {
    fn get(&self) -> Result<Option<Token>, String>;
    fn set(&self, token: &Token) -> Result<(), String>;
    fn delete(&self) -> Result<(), String>;
}

/// The system's keychain.
pub struct System;

impl System {
    fn entry() -> Result<keyring::Entry, String> {
        keyring::Entry::new(SERVICE, ACCOUNT).map_err(|e| why(&e))
    }
}

/// What went wrong, in words that cannot hold the secret: only the kind of the error is used.
fn why(e: &keyring::Error) -> String {
    match e {
        keyring::Error::NoStorageAccess(_) | keyring::Error::PlatformFailure(_) => {
            "the system's keychain could not be used".to_owned()
        }
        keyring::Error::NoEntry => "nothing is kept in the keychain".to_owned(),
        _ => "the keychain refused it".to_owned(),
    }
}

impl Keychain for System {
    fn get(&self) -> Result<Option<Token>, String> {
        match Self::entry()?.get_password() {
            Ok(text) => Ok(Token::new(text)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(why(&e)),
        }
    }

    fn set(&self, token: &Token) -> Result<(), String> {
        Self::entry()?
            .set_password(token.reveal())
            .map_err(|e| why(&e))
    }

    fn delete(&self) -> Result<(), String> {
        match Self::entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(why(&e)),
        }
    }
}

/// A keychain in memory, for tests.
#[derive(Default)]
pub struct Memory(Mutex<Option<String>>);

impl Keychain for Memory {
    fn get(&self) -> Result<Option<Token>, String> {
        Ok(self.0.lock().unwrap().clone().and_then(Token::new))
    }

    fn set(&self, token: &Token) -> Result<(), String> {
        *self.0.lock().unwrap() = Some(token.reveal().to_owned());
        Ok(())
    }

    fn delete(&self) -> Result<(), String> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_never_shows_itself() {
        let t = Token::new("sample-secret-value".into()).unwrap();
        assert_eq!(format!("{t:?}"), "Token(hidden)");
        assert!(!format!("{:?}", Some(&t)).contains("sample-secret"));
    }

    #[test]
    fn an_empty_token_is_none() {
        assert!(Token::new("  \n".into()).is_none());
    }

    #[test]
    fn the_memory_keychain_keeps_and_forgets() {
        let k = Memory::default();
        assert!(k.get().unwrap().is_none());
        k.set(&Token::new("abc".into()).unwrap()).unwrap();
        assert_eq!(k.get().unwrap().unwrap().reveal(), "abc");
        k.delete().unwrap();
        assert!(k.get().unwrap().is_none());
        k.delete().unwrap();
    }

    #[test]
    fn keychain_errors_say_no_secret() {
        let e = keyring::Error::PlatformFailure("sample-secret-value".into());
        assert!(!why(&e).contains("sample-secret"));
    }
}
