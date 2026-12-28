//! Explains a command the agent asks to run ("Spiegami meglio" on the permission card).
//!
//! Role: the card shows one sentence written by the agent itself; here a second, separate request to the
//! model says what the command really does, reading the script it runs too. It judges the command and
//! not the agent's sentence, so it can also notice when the two disagree.
//!
//! The agent needs no pause of its own: its tool call is already waiting for the answer on the card
//! (`permissions/gate.rs`) and has no time limit. The explanation runs in a short-lived pi of its own (same
//! machinery as [`crate::agent_writer`]), so it adds nothing to the chat's session or context, and the
//! agent goes on from where it was as soon as the user answers.
//!
//! It is a help to read, never a decision: nothing here can allow or refuse the command.
//! Used by the UI port `permissions` (`explainCommand` in `ui/src/data/permissions.ts`).

use std::path::Path;
use std::time::Duration;

use serde::Deserialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use crate::agent_writer::{self as writer, WriterEvent, WriterState};
use crate::permissions::{gate::chat_places, paths};
use crate::pi;
use crate::store::{IndexState, Result, sessions};

/// System prompt: what to say, how briefly, and what to be wary of.
const PROMPT: &str = include_str!("command_explainer_prompt.md");

/// Longest an explanation may take: the user is waiting in front of the card, but a local model on a slow
/// computer needs time to read a script.
const TIME_LIMIT: Duration = Duration::from_secs(2 * 60);

/// Most characters of the command, and of each script, given to the model: enough for any script an agent
/// writes in one go, and still readable by a local model with a small context.
const MAX_TEXT: usize = 12_000;
/// Most scripts read for one command.
const MAX_SCRIPTS: usize = 3;
/// A bigger file is not a script somebody wrote.
const MAX_SCRIPT_BYTES: u64 = 1024 * 1024;

/// Extensions of the files whose content decides what a command does.
const SCRIPT_EXT: [&str; 13] =
  ["py", "js", "mjs", "cjs", "ts", "sh", "bash", "ps1", "bat", "cmd", "rb", "pl", "sql"];

/// What the card sends.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainInput {
  pub conversation_id: String,
  /// Model slug `provider/modelId`: the chat's own, so the command goes to nobody who has not seen it.
  pub model: String,
  pub command: String,
  /// The agent's description, already on the card.
  #[serde(default)]
  pub description: String,
  /// Language of the interface (`it`, `en`).
  pub language: String,
}

/// The explanation in progress. A slot apart from the agent editor's: the two never block each other.
#[derive(Default)]
pub struct ExplainState(WriterState);

impl ExplainState {
  /// Kills a running explanation. Called when the app exits.
  pub fn shutdown(&self) {
    self.0.shutdown();
  }
}

/// The words of a command line that name a script file, without repetitions. Not a shell parser: a word it
/// gets wrong only means a script the model is told it cannot see, or one not mentioned.
fn script_words(command: &str) -> Vec<String> {
  let mut words: Vec<String> = Vec::new();
  let mut word = String::new();
  let mut quote: Option<char> = None;
  // The final separator closes the last word.
  for c in command.chars().chain([' ']) {
    let ends = match quote {
      Some(q) => c == q,
      None => {
        c.is_whitespace()
          || matches!(c, '"' | '\'' | ';' | '|' | '&' | '(' | ')' | '<' | '>' | '`' | '=')
      }
    };
    if !ends {
      word.push(c);
      continue;
    }
    let ext = word.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase());
    let found = std::mem::take(&mut word);
    // A long or multi-line "word" is inline code between quotes, not a file name.
    if ext.is_some_and(|e| SCRIPT_EXT.contains(&e.as_str()))
      && found.len() < 1024
      && !found.contains('\n')
      && !words.contains(&found)
    {
      words.push(found);
    }
    quote = match quote {
      Some(_) => None,
      None => matches!(c, '"' | '\'').then_some(c),
    };
  }
  words
}

/// The first [`MAX_TEXT`] characters of `text`, saying so when something is left out.
fn cut(text: &str) -> String {
  match text.char_indices().nth(MAX_TEXT) {
    Some((end, _)) => format!("{}\n[cut here: the rest is not shown]", &text[..end]),
    None => text.to_string(),
  }
}

/// Reads a script named by the command, only if it is an ordinary file of the chat's working folder. The
/// agent can read that folder without asking, so nothing leaves the computer that could not already.
fn read_script(places: &paths::Places, word: &str) -> Option<String> {
  let target = paths::resolve_for_shell(word, &places.workspace);
  let inside = target.certain && target.path.starts_with(&places.workspace);
  if !inside || paths::risk(places, &target, false).is_some() {
    return None;
  }
  let info = std::fs::metadata(&target.path).ok()?;
  if !info.is_file() || info.len() > MAX_SCRIPT_BYTES {
    return None;
  }
  let bytes = std::fs::read(&target.path).ok()?;
  Some(cut(&String::from_utf8_lossy(&bytes)))
}

/// Builds the message for the model: the command, what the user has already read and the scripts involved.
fn user_message(input: &ExplainInput, places: &paths::Places) -> Result<String> {
  if input.command.trim().is_empty() {
    return Err(writer::invalid("there is no command to explain"));
  }
  let language = if input.language == "it" { "Italian" } else { "English" };
  let mut message = format!("<language>{language}</language>\n\n");
  if !input.description.trim().is_empty() {
    let shown = cut(input.description.trim());
    message.push_str(&format!("<already_shown>\n{shown}\n</already_shown>\n\n"));
  }
  message.push_str(&format!("<command>\n{}\n</command>\n\n", cut(&input.command)));
  for (i, word) in script_words(&input.command).iter().enumerate() {
    match read_script(places, word).filter(|_| i < MAX_SCRIPTS) {
      Some(text) => {
        message.push_str(&format!("<script name={word:?}>\n{text}\n</script>\n\n"));
      }
      None => message.push_str(&format!("<script_not_read name={word:?} />\n\n")),
    }
  }
  Ok(message)
}

/// Runs one explanation from start to end. Blocking. Apart from the command, so that tests can run it while
/// a real pi waits for an answer.
pub(crate) fn explain(
  job: &std::sync::Arc<writer::Job>,
  bin: &Path,
  data_dir: &Path,
  provider_env: &[(String, String)],
  input: &ExplainInput,
  places: &paths::Places,
  on_event: &dyn Fn(WriterEvent),
) -> Result<String> {
  let message = user_message(input, places)?;
  // No reasoning: the first words must come quickly, and the material is short.
  let cmd = writer::one_shot_command(bin, data_dir, provider_env, &input.model, "off", PROMPT)?;
  writer::run(job, cmd, &message, TIME_LIMIT, on_event)
}

/// Explains the command of a permission card in a few plain sentences.
///
/// Like `agent_improve_instructions`: `request_id` is chosen by the UI for [`permission_explain_cancel`],
/// the pieces go to `on_event`, the result is the whole text, and the errors are the `writer_*` ones.
#[tauri::command]
pub async fn permission_explain(
  app: AppHandle,
  state: State<'_, ExplainState>,
  request_id: String,
  input: ExplainInput,
  on_event: Channel<WriterEvent>,
) -> Result<String> {
  let job = state.0.begin(&request_id)?;
  // Index, keychain, files, process and pipes all block: keep them off the async executor.
  let outcome = tauri::async_runtime::spawn_blocking(move || {
    let failed = |e: tauri::Error| writer::failed(e.to_string());
    let bin = pi::resolve_binary(&app).map_err(writer::failed)?;
    let data_dir = app.path().app_data_dir().map_err(failed)?;
    let home = app.path().home_dir().map_err(failed)?;
    let index = app.state::<IndexState>();
    let chat = &input.conversation_id;
    let session_dir = index
      .with(|c| sessions::get_row(c, chat))?
      .map_or_else(|| chat.clone(), |row| row.session_dir);
    // In a project chat the scripts are in the project folder.
    let root = index.with(|c| crate::projects::store::root_of_conversation(c, chat))?;
    let places = chat_places(&data_dir, &home, &session_dir, root.as_deref(), Vec::new())?;
    explain(&job, &bin, &data_dir, &pi::provider_env(&app), &input, &places, &|event| {
      let _ = on_event.send(event);
    })
  })
  .await;
  state.0.end();
  outcome.unwrap_or_else(|e| Err(writer::failed(e.to_string())))
}

/// Stops the explanation `request_id`; does nothing when it is over. Called when the user closes the bubble
/// or answers the card.
#[tauri::command]
pub async fn permission_explain_cancel(
  state: State<'_, ExplainState>,
  request_id: String,
) -> Result<()> {
  state.0.cancel(&request_id);
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::plugins::manifest::tests::{Tmp, write};

  fn input(command: &str) -> ExplainInput {
    ExplainInput {
      conversation_id: "c1".into(),
      model: "fake/m".into(),
      command: command.into(),
      description: "Read the budget".into(),
      language: "it".into(),
    }
  }

  /// Scenario: script names are found bare, quoted, with spaces and between operators; inline code, other
  /// files and repetitions are not taken for scripts.
  #[test]
  fn scripts_are_found_in_a_command() {
    let words = |c: &str| script_words(c);
    assert_eq!(words("cd out && python make.py --in a.xlsx"), ["make.py"]);
    assert_eq!(words("python 'my script.py'; bash \"./b.SH\"|cat"), ["my script.py", "./b.SH"]);
    assert_eq!(words("python a.py && python a.py"), ["a.py"]);
    assert!(words("python -c \"import x\nprint(1)\nopen('a')\"").is_empty());
    assert!(words("ls -la report.docx").is_empty());
  }

  /// Scenario: the model gets the language, the description, the command and the script of the working
  /// folder; a script elsewhere on the computer is named and never read.
  #[test]
  fn only_scripts_of_the_chat_are_read() {
    let d = Tmp::new("explain");
    let places = paths::tests::fixture(&d);
    write(&places.workspace, "make.py", "SCRIPT-MARKER");
    write(&places.home, "secret.py", "OUTSIDE-MARKER");
    let message = user_message(&input("python make.py && python ../../../../secret.py"), &places);
    let message = message.unwrap();
    assert!(message.contains("<language>Italian</language>"));
    assert!(message.contains("<already_shown>\nRead the budget\n</already_shown>"));
    assert!(message.contains("<script name=\"make.py\">\nSCRIPT-MARKER"), "{message}");
    let outside = places.home.join("secret.py").display().to_string().replace('\\', "/");
    let message = user_message(&input(&format!("python '{outside}'")), &places).unwrap();
    assert!(
      message.contains("<script_not_read") && !message.contains("OUTSIDE-MARKER"),
      "{message}"
    );
  }

  /// Scenario: a huge command is cut and says so; an empty one is refused.
  #[test]
  fn long_and_empty_commands() {
    let d = Tmp::new("explain-long");
    let places = paths::tests::fixture(&d);
    let message = user_message(&input(&"é".repeat(MAX_TEXT + 1)), &places).unwrap();
    assert!(message.contains("[cut here"));
    assert_eq!(user_message(&input("  "), &places).unwrap_err().code, "writer_invalid");
  }
}
