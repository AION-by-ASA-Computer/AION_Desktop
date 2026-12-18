//! Makes a line of a child process's output safe to write to the app log.
//!
//! Role: since the log is also written to a file in release builds (and users are asked to attach
//! it to bug reports), nothing that identifies a secret or the content of a chat may reach it.
//! pi's and the agent writer's stderr are the only places where foreign text is logged: a provider
//! error can echo a rejected API key or a fragment of the request. [`redact_line`] masks anything
//! that looks like a credential and shortens the line, so the log keeps the diagnosis ("401 from
//! the provider") and loses the payload.
//!
//! Audit of the other log statements (done when release logging was enabled): the rest of the
//! code logs only error values of the app's own operations, numbers and paths of its own folders.
//! Chat text, prompts, tool arguments and keys are never passed to `log::*`. Keep it that way:
//! never log a `Value`/record of pi, a message body, an environment map or a request URL's query.
//!
//! Used by: `pi.rs` (stderr logger) and `agent_writer.rs` (stderr of the one-shot pi).

/// Longest line kept; the rest is replaced by a note with the original length.
const MAX_LOGGED_CHARS: usize = 300;

/// What replaces a masked value.
const MASK: &str = "[redacted]";

/// Prefixes that identify the API keys and tokens of the providers and services the app talks to.
const KEY_PREFIXES: &[&str] =
  &["sk-", "sk_", "xai-", "gsk_", "hf_", "ghp_", "github_pat_", "AIza", "pk-", "key-"];

/// Words that, in a `name=value` / `"name": "value"` pair, mark the value as a secret.
const SECRET_NAMES: &[&str] =
  &["key", "token", "secret", "password", "passwd", "authorization", "bearer", "cookie"];

/// Words after which the next word is a credential (`Authorization: Bearer abc`).
const SCHEMES: &[&str] = &["bearer", "basic", "authorization", "authorization:"];

/// Characters that wrap a token in JSON, quotes or prose and are not part of it.
fn is_wrapper(c: char) -> bool {
  matches!(c, '"' | '\'' | '`' | ',' | ';' | '(' | ')' | '[' | ']' | '{' | '}' | '<' | '>')
}

/// True when a word looks like a credential on its own: a known key prefix, or a long opaque
/// run of letters, digits, `_` and `-` mixing both letters and digits (paths and words do not).
fn looks_like_secret(word: &str) -> bool {
  let w = word.trim_matches(is_wrapper);
  if KEY_PREFIXES.iter().any(|p| w.starts_with(p)) && w.len() >= 16 {
    return true;
  }
  w.len() >= 32
    && w.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    && w.chars().any(|c| c.is_ascii_digit())
    && w.chars().any(|c| c.is_ascii_alphabetic())
}

/// Splits `name=value` / `name:value` at the first separator when `name` names a secret.
/// Returns the text to keep (`name=`) and whether a value follows in the same word.
fn secret_pair(word: &str) -> Option<(&str, bool)> {
  let at = word.find(['=', ':'])?;
  let name = word[..at].trim_matches(is_wrapper).to_ascii_lowercase();
  if !SECRET_NAMES.iter().any(|n| name.contains(n)) {
    return None;
  }
  let value = word[at + 1..].trim_matches(is_wrapper);
  Some((&word[..=at], !value.is_empty()))
}

/// Returns `line` with credentials masked, whitespace collapsed to single spaces and the length
/// capped at [`MAX_LOGGED_CHARS`].
pub fn redact_line(line: &str) -> String {
  let mut out: Vec<String> = Vec::new();
  // Set when the previous word announced a secret that starts in the next one.
  let mut mask_next = false;
  for word in line.split_whitespace() {
    let lower = word.trim_matches(is_wrapper).to_ascii_lowercase();
    if mask_next && SCHEMES.contains(&lower.as_str()) {
      // `Authorization: Bearer <token>`: the scheme word is kept, the token after it is masked.
      out.push(word.to_string());
    } else if mask_next {
      mask_next = false;
      out.push(MASK.to_string());
    } else if let Some((name, has_value)) = secret_pair(word) {
      // `"apiKey":` followed by the value in the next word, or `token=abc` in one word.
      if has_value {
        out.push(format!("{name}{MASK}"));
      } else {
        out.push(word.to_string());
        mask_next = true;
      }
    } else if looks_like_secret(word) {
      out.push(MASK.to_string());
    } else {
      out.push(word.to_string());
      mask_next = SCHEMES.contains(&lower.as_str());
    }
  }
  let text = out.join(" ");
  let total = text.chars().count();
  if total <= MAX_LOGGED_CHARS {
    return text;
  }
  let head: String = text.chars().take(MAX_LOGGED_CHARS).collect();
  format!("{head}… [{total} chars]")
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: provider keys by prefix, by length and in `Authorization` headers never survive.
  #[test]
  fn masks_api_keys_in_every_common_shape() {
    for secret in [
      "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWx",
      "gsk_1234567890abcdefghij",
      "AIzaSyD-1234567890abcdefghijklmnop",
      "0123456789abcdef0123456789abcdef0123",
    ] {
      let line = format!("401 Unauthorized: invalid key {secret} for provider");
      let logged = redact_line(&line);
      assert!(!logged.contains(secret), "{logged}");
      assert!(logged.contains("401 Unauthorized"), "{logged}");
    }
    let logged = redact_line("Authorization: Bearer abc.def-ghi");
    assert!(!logged.contains("abc.def-ghi"), "{logged}");
  }

  /// Scenario: `name=value` pairs and JSON members of a secret-named field are masked, the field
  /// name stays so the log still says which one it was.
  #[test]
  fn masks_values_of_secret_named_fields() {
    let logged = redact_line(
      r#"request {"apiKey": "hunter2hunter2", "model": "gpt"} token=abc123 password:xyz"#,
    );
    assert!(!logged.contains("hunter2"), "{logged}");
    assert!(!logged.contains("abc123"), "{logged}");
    assert!(!logged.contains("xyz"), "{logged}");
    assert!(logged.contains("apiKey"), "{logged}");
    assert!(logged.contains("\"gpt\""), "{logged}");
  }

  /// Scenario: ordinary diagnostics (paths, words, short ids) are left readable.
  #[test]
  fn keeps_plain_diagnostics() {
    let line = "Error: ENOENT: no such file or directory, open /Users/someone/Library/Application/Support/aion/sessions/_pi/x.jsonl";
    assert_eq!(redact_line(line), line);
  }

  /// Scenario: a long line (a dumped prompt or response) is cut, and says how long it was.
  #[test]
  fn truncates_long_lines() {
    let line = "word ".repeat(400);
    let logged = redact_line(&line);
    assert!(logged.chars().count() < 340, "{}", logged.chars().count());
    assert!(logged.ends_with("chars]"), "{logged}");
  }
}
