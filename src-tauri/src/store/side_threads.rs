//! Side threads: child conversations opened from a passage of an assistant message.
//!
//! Role: the shell side of the `sideThreads` port (`ui/src/data/sideThreads.ts`), with the rules of
//! AION_Agents (`src/api/chat_ui.py`, "Side threads", and `docs/clients/side-threads.md`). A thread
//! is an ordinary conversation with `parent_conversation_id`, the message it was opened from and the
//! highlighted passage (`anchor_json`): messages, pi session, permissions and deletion work as for
//! any chat. It has two peculiarities: it shares the parent's chat folder (`session_dir`), so the
//! parent's attachments and workspace are at hand without copies, and before every turn [`context`]
//! tells the model what the passage is about.
//!
//! Called by: the two commands below (WebView) and `profiles::profile_activate` ([`context`]).

use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tauri::State;

use super::conversations::now;
use super::{IndexState, Result, StoreError};
use crate::layout;

/// Longest quote kept, in characters (as upstream; the UI warns when it cuts a selection).
const QUOTE_MAX: usize = 2000;
/// Text kept before and after the quote, to tell repeated passages apart.
const AFFIX_MAX: usize = 64;
/// Longest title taken from the quote, ellipsis included.
const TITLE_MAX: usize = 80;
/// Budgets of the context block, in characters (as upstream).
const SOURCE_MAX: usize = 6000;
const PRIOR_MAX: usize = 2400;
const PRIOR_ONE_MAX: usize = 1200;
const PRIOR_MESSAGES: usize = 4;
/// Attachments of the parent listed at most: the list is a pointer, the agent can browse the folder.
const FILES_MAX: usize = 30;

/// Settings a thread inherits from its parent (`ui/src/chat/lib/composer-settings.ts`), plus the
/// permissions: only the shell may write those, so they are copied here and not by the WebView.
const INHERITED: &[&str] = &[
  "agent_mode",
  "plan_mode",
  "thinking_enabled",
  "reasoning_effort",
  "llm_provider_name",
  crate::permissions::store::KEY,
];

/// Passage a thread is opened from, as the UI measured it.
#[derive(Debug, Clone, Deserialize)]
pub struct Anchor {
  pub quote: String,
  #[serde(default)]
  pub prefix: String,
  #[serde(default)]
  pub suffix: String,
}

/// First `n` characters (not bytes: text is never cut inside a character).
fn head(text: &str, n: usize) -> String {
  text.chars().take(n).collect()
}

/// Last `n` characters.
fn tail(text: &str, n: usize) -> String {
  let skip = text.chars().count().saturating_sub(n);
  text.chars().skip(skip).collect()
}

/// Title of a new thread: the quote on one line, cut with an ellipsis.
fn title_of(quote: &str) -> String {
  let title = quote.split_whitespace().collect::<Vec<_>>().join(" ");
  if title.chars().count() <= TITLE_MAX {
    return title;
  }
  format!("{}…", head(&title, TITLE_MAX - 1).trim_end())
}

/// Stored anchor as JSON; damaged content counts as "no quote" rather than hiding the thread.
pub(super) fn parse_anchor(raw: Option<&str>) -> Value {
  raw
    .and_then(|r| serde_json::from_str::<Value>(r).ok())
    .filter(Value::is_object)
    .unwrap_or_else(|| json!({ "quote": "" }))
}

/// Threads of a chat, oldest first (the UI's `SideThreadSummary`). Unknown chats have none.
pub fn list(conn: &Connection, parent_id: &str) -> Result<Vec<Value>> {
  let mut stmt = conn.prepare(
    "SELECT c.id, c.title, c.parent_message_id, c.anchor_json, c.profile_slug, c.created_at, c.updated_at,
            (SELECT count(*) FROM messages m WHERE m.conversation_id = c.id)
     FROM conversations c WHERE c.parent_conversation_id = ?1 ORDER BY c.created_at, c.rowid",
  )?;
  let rows = stmt
    .query_map([parent_id], |r| {
      Ok(json!({
        "id": r.get::<_, String>(0)?,
        "title": r.get::<_, Option<String>>(1)?,
        "parent_conversation_id": parent_id,
        "parent_message_id": r.get::<_, Option<String>>(2)?.unwrap_or_default(),
        "anchor": parse_anchor(r.get::<_, Option<String>>(3)?.as_deref()),
        "profile_slug": r.get::<_, String>(4)?,
        "created_at": r.get::<_, String>(5)?,
        "updated_at": r.get::<_, String>(6)?,
        "message_count": r.get::<_, i64>(7)?,
      }))
    })?
    .collect::<std::result::Result<Vec<_>, _>>()?;
  Ok(rows)
}

/// Opens a thread on `anchor` of message `message_id`, or returns the one already open on the same
/// passage. The summary carries `created` to tell the two apart.
///
/// Errors: `empty_quote`, `not_found` (parent chat or message), `thread_nested` (the parent is a
/// thread itself: one level only).
pub fn create(
  conn: &Connection,
  parent_id: &str,
  message_id: &str,
  anchor: &Anchor,
) -> Result<Value> {
  let quote = head(anchor.quote.trim(), QUOTE_MAX);
  if quote.is_empty() {
    return Err(StoreError::new("empty_quote", "the highlighted passage is empty"));
  }
  // One transaction: two quick clicks must not open two threads on the same passage.
  let tx = conn.unchecked_transaction()?;
  let parent = tx
    .query_row(
      "SELECT profile_slug, metadata, project_id, session_dir, parent_conversation_id FROM conversations WHERE id = ?1",
      [parent_id],
      |r| {
        Ok((
          r.get::<_, String>(0)?,
          r.get::<_, String>(1)?,
          r.get::<_, Option<String>>(2)?,
          r.get::<_, String>(3)?,
          r.get::<_, Option<String>>(4)?,
        ))
      },
    )
    .optional()?;
  let Some((profile, metadata, project, session_dir, grandparent)) = parent else {
    return Err(StoreError::new("not_found", format!("parent conversation {parent_id} not found")));
  };
  if grandparent.is_some() {
    return Err(StoreError::new("thread_nested", "side threads cannot be nested"));
  }
  let known: bool = tx.query_row(
    "SELECT EXISTS (SELECT 1 FROM messages WHERE conversation_id = ?1 AND id = ?2)",
    params![parent_id, message_id],
    |r| r.get(0),
  )?;
  if !known {
    return Err(StoreError::new("not_found", format!("parent message {message_id} not found")));
  }

  let same = |t: &Value| t["parent_message_id"] == message_id && t["anchor"]["quote"] == quote;
  if let Some(mut found) = list(&tx, parent_id)?.into_iter().find(|t| same(t)) {
    found["created"] = json!(false);
    return Ok(found);
  }

  let id = uuid::Uuid::new_v4().to_string();
  let parent_meta: Map<String, Value> = serde_json::from_str(&metadata)?;
  let mut meta = Map::new();
  meta.insert("source".into(), json!("side_thread"));
  for key in INHERITED {
    if let Some(value) = parent_meta.get(*key).filter(|v| !v.is_null()) {
      meta.insert((*key).into(), value.clone());
    }
  }
  let stored = json!({
    "quote": quote,
    "prefix": tail(&anchor.prefix, AFFIX_MAX),
    "suffix": head(&anchor.suffix, AFFIX_MAX),
  });
  // No folder: a thread is listed under its parent, never by itself.
  tx.execute(
    "INSERT INTO conversations (id, title, profile_slug, metadata, created_at, updated_at, session_dir, project_id,
                                parent_conversation_id, parent_message_id, anchor_json)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, ?8, ?9, ?10)",
    params![
      id,
      title_of(&quote),
      profile,
      Value::Object(meta).to_string(),
      now(&tx)?,
      session_dir,
      project,
      parent_id,
      message_id,
      stored.to_string(),
    ],
  )?;
  let created = list(&tx, parent_id)?.into_iter().find(|t| t["id"] == id.as_str());
  let mut created = created.ok_or_else(|| StoreError::new("internal", "thread vanished"))?;
  tx.commit()?;
  created["created"] = json!(true);
  Ok(created)
}

/// Cuts `text` to `limit` characters keeping `needle` in the middle; without it, keeps the start.
fn clip_around(text: &str, needle: &str, limit: usize) -> String {
  let chars: Vec<char> = text.chars().collect();
  if chars.len() <= limit {
    return text.to_string();
  }
  let at = if needle.is_empty() { None } else { text.find(needle) };
  let Some(at) = at else {
    return format!("{} …", head(text, limit).trim_end());
  };
  let at = text[..at].chars().count();
  let half = limit.saturating_sub(needle.chars().count()) / 2;
  let hi = (at.saturating_sub(half) + limit).min(chars.len());
  let lo = hi.saturating_sub(limit);
  let middle: String = chars[lo..hi].iter().collect();
  format!(
    "{}{}{}",
    if lo > 0 { "… " } else { "" },
    middle.trim(),
    if hi < chars.len() { " …" } else { "" }
  )
}

/// Keeps the end of a message: what comes right before the source answer matters most.
fn clip_tail(text: &str, limit: usize) -> String {
  let text = text.trim();
  if text.chars().count() <= limit {
    return text.to_string();
  }
  format!("… {}", tail(text, limit).trim_start())
}

/// Files attached to the parent chat, as absolute paths under its folder, oldest first. The text
/// extracted from a PDF or Office file replaces it, as in the parent's own prompts.
fn parent_files(conn: &Connection, data: &Path, parent_id: &str) -> Result<Vec<String>> {
  let dir: String =
    conn.query_row("SELECT session_dir FROM conversations WHERE id = ?1", [parent_id], |r| {
      r.get(0)
    })?;
  let root = layout::session_root(data, &dir)?;
  let mut stmt = conn.prepare(
    "SELECT body FROM messages WHERE conversation_id = ?1 AND role = 'user' ORDER BY seq",
  )?;
  let bodies = stmt
    .query_map([parent_id], |r| r.get::<_, String>(0))?
    .collect::<std::result::Result<Vec<_>, _>>()?;
  let mut files = Vec::new();
  for body in bodies {
    let body: Value = serde_json::from_str(&body)?;
    for file in body["attachments"].as_array().map(Vec::as_slice).unwrap_or_default() {
      let Some(rel) = file["text_path"].as_str().or(file["relative_path"].as_str()) else {
        continue;
      };
      // Joined part by part: stored paths use `/` on every system.
      let path = rel.split('/').fold(root.clone(), |p, part| p.join(part));
      let path = path.display().to_string();
      if files.len() < FILES_MAX && !files.contains(&path) {
        files.push(path);
      }
    }
  }
  Ok(files)
}

/// Up to four user/assistant messages before position `before`, oldest first, within the budget.
fn prior_turns(conn: &Connection, parent_id: &str, before: i64) -> Result<Vec<(String, String)>> {
  // A few more rows than needed, since empty messages are skipped.
  let mut stmt = conn.prepare(
    "SELECT role, content FROM messages
     WHERE conversation_id = ?1 AND seq < ?2 AND role IN ('user', 'assistant') ORDER BY seq DESC LIMIT ?3",
  )?;
  let rows = stmt
    .query_map(params![parent_id, before, (PRIOR_MESSAGES * 3) as i64], |r| {
      Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?
    .collect::<std::result::Result<Vec<_>, _>>()?;
  let mut turns = Vec::new();
  let mut budget = PRIOR_MAX;
  for (role, content) in rows {
    if content.trim().is_empty() {
      continue;
    }
    let piece = clip_tail(&content, budget.min(PRIOR_ONE_MAX));
    budget = budget.saturating_sub(piece.chars().count());
    turns.push((role, piece));
    if turns.len() >= PRIOR_MESSAGES || budget <= 200 {
      break;
    }
  }
  turns.reverse();
  Ok(turns)
}

/// The chat a conversation belongs to: for a side thread the one it was opened from (threads of threads
/// included), for any other chat, or one not stored, itself. A branch is a chat of its own.
/// Used by the agent browser: a thread works on the tabs of its chat.
pub fn root_chat(conn: &Connection, conversation_id: &str) -> Result<String> {
  // UNION (not UNION ALL) drops repeated rows, so a malformed cycle in stored data still ends.
  let root = conn
    .query_row(
      "WITH RECURSIVE up(id, parent) AS (
         SELECT id, parent_conversation_id FROM conversations WHERE id = ?1
         UNION
         SELECT c.id, c.parent_conversation_id FROM conversations c JOIN up ON c.id = up.parent
       ) SELECT id FROM up WHERE parent IS NULL LIMIT 1",
      [conversation_id],
      |r| r.get(0),
    )
    .optional()?;
  Ok(root.unwrap_or_else(|| conversation_id.to_string()))
}

/// `<side-thread-context>` block for the turn about to start in `conversation_id`: the passage, the
/// answer it comes from, the messages before it and the parent's files. Empty for any other chat.
///
/// Computed again at every turn and never stored, so it follows the parent (an edited title, a
/// deleted answer). Same text and limits as `src/runtime/turn/side_thread_context.py`; the file list
/// is ours, because upstream copies the uploads into the thread's own folder.
pub fn context(conn: &Connection, data: &Path, conversation_id: &str) -> Result<String> {
  let row = conn
    .query_row(
      "SELECT c.parent_conversation_id, c.parent_message_id, c.anchor_json, p.title
       FROM conversations c JOIN conversations p ON p.id = c.parent_conversation_id WHERE c.id = ?1",
      [conversation_id],
      |r| {
        Ok((
          r.get::<_, String>(0)?,
          r.get::<_, Option<String>>(1)?,
          r.get::<_, Option<String>>(2)?,
          r.get::<_, Option<String>>(3)?,
        ))
      },
    )
    .optional()?;
  let Some((parent_id, message_id, anchor, title)) = row else { return Ok(String::new()) };
  let anchor = parse_anchor(anchor.as_deref());
  let quote = anchor["quote"].as_str().unwrap_or_default().trim();
  // The answer may be gone (regenerated, deleted): the passage alone still says a lot.
  let source: Option<(i64, String)> = conn
    .query_row(
      "SELECT seq, content FROM messages WHERE conversation_id = ?1 AND id = ?2",
      params![parent_id, message_id],
      |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?;
  let (prior, source) = match source {
    Some((seq, text)) => (prior_turns(conn, &parent_id, seq)?, text),
    None => (Vec::new(), String::new()),
  };
  if quote.is_empty() && source.is_empty() {
    return Ok(String::new());
  }

  let mut lines = vec![
    "<side-thread-context>".to_string(),
    "This conversation is a side thread: the user highlighted a passage of one of your answers in \
     another conversation (the parent) and opened this thread to explore it. Answer in the context \
     of the parent conversation and focus on the highlighted passage, unless the user steers \
     elsewhere. Do not repeat the whole source answer."
      .to_string(),
  ];
  if let Some(title) = title.filter(|t| !t.is_empty()) {
    lines.push(format!("Parent conversation: {title}"));
  }
  if !prior.is_empty() {
    lines.push(String::new());
    lines.push("Parent conversation, turns before the source answer:".into());
    lines.extend(prior.into_iter().map(|(role, text)| format!("[{role}] {text}")));
  }
  let files = parent_files(conn, data, &parent_id)?;
  if !files.is_empty() {
    lines.push(String::new());
    lines.push("Files the user attached to the parent conversation:".into());
    // JSON strings: a file name is data and must not read as an instruction.
    lines.extend(files.into_iter().map(|f| format!("- {}", Value::String(f))));
  }
  let source = match clip_around(source.trim(), quote, SOURCE_MAX) {
    text if text.is_empty() => "(source answer no longer available)".into(),
    text => text,
  };
  lines.extend([
    String::new(),
    "Source answer (yours, in the parent conversation):".into(),
    source,
    String::new(),
    "Highlighted passage:".into(),
    format!("«{quote}»"),
    "</side-thread-context>".into(),
  ]);
  Ok(lines.join("\n"))
}

/// Threads opened from a chat (highlights, chips on the messages, sidebar rows).
#[tauri::command]
pub async fn side_thread_list(
  state: State<'_, IndexState>,
  conversation_id: String,
) -> Result<Vec<Value>> {
  state.with(|c| list(c, &conversation_id))
}

/// Opens a thread, when the user sends its first message. See [`create`].
#[tauri::command]
pub async fn side_thread_create(
  state: State<'_, IndexState>,
  conversation_id: String,
  parent_message_id: String,
  anchor: Anchor,
) -> Result<Value> {
  state.with(|c| create(c, &conversation_id, &parent_message_id, &anchor))
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::permissions::{Mode, store as permissions};
  use crate::store::conversations::{delete, get, list as chats, merge_metadata, upsert_message};
  use crate::store::{branches, folders, open_in_memory};

  /// Chat `a` with a question (one text file, one PDF with its text) and an answer.
  fn seed() -> Connection {
    let conn = open_in_memory().unwrap();
    let files = json!([
      { "relative_path": "uploads/1/notes.txt" },
      { "relative_path": "uploads/2/q1.pdf", "text_path": "uploads/2/q1.pdf.md" },
    ]);
    let question =
      json!({ "id": "m1", "role": "user", "content": "How was Q1?", "attachments": files });
    upsert_message(&conn, "a", &question).unwrap();
    let answer =
      json!({ "id": "m2", "role": "assistant", "content": "Margins grew. Sales fell by 3%." });
    upsert_message(&conn, "a", &answer).unwrap();
    conn
  }

  fn anchor(quote: &str) -> Anchor {
    Anchor { quote: quote.into(), prefix: String::new(), suffix: String::new() }
  }

  /// Scenario: a thread takes agent, model, project folder and permissions of its parent, shares its
  /// chat folder, is named after the passage and leaves out settings that are not its business.
  #[test]
  fn a_thread_starts_from_its_parent() {
    let conn = seed();
    let meta = json!({ "llm_provider_name": "p/m", "favorite": true });
    merge_metadata(&conn, "a", &meta).unwrap();
    permissions::set_mode(&conn, "a", Mode::Full).unwrap();
    crate::store::conversations::set_profile(&conn, "a", "writer").unwrap();

    let long = Anchor {
      quote: "  Sales   fell ".into(),
      prefix: "x".repeat(100) + "end",
      suffix: "y".repeat(100),
    };
    let t = create(&conn, "a", "m2", &long).unwrap();
    assert_eq!((&t["created"], &t["title"]), (&json!(true), &json!("Sales fell")));
    assert_eq!(t["anchor"]["quote"], "Sales   fell");
    assert_eq!(t["anchor"]["prefix"].as_str().unwrap().len(), AFFIX_MAX);
    assert!(t["anchor"]["prefix"].as_str().unwrap().ends_with("end"));
    assert_eq!(t["anchor"]["suffix"].as_str().unwrap().len(), AFFIX_MAX);

    let id = t["id"].as_str().unwrap();
    let row = get(&conn, id).unwrap().unwrap();
    assert_eq!(row["profile_slug"], "writer");
    assert_eq!(row["metadata"]["llm_provider_name"], "p/m");
    assert_eq!(row["metadata"]["source"], "side_thread");
    assert!(row["metadata"].get("favorite").is_none());
    assert_eq!(permissions::load(&conn, id).unwrap().mode, Mode::Full);
    assert_eq!(row["parent_conversation_id"], "a");
    assert_eq!(row["parent_title"], "How was Q1?");
    assert_eq!(row["anchor"]["quote"], "Sales   fell");
    let session = crate::store::sessions::get_row(&conn, id).unwrap().unwrap();
    assert_eq!(session.session_dir, "a");
    // It works on the browser tabs of its chat; a chat not stored yet has its own.
    assert_eq!(root_chat(&conn, id).unwrap(), "a");
    assert_eq!(root_chat(&conn, "a").unwrap(), "a");
    assert_eq!(root_chat(&conn, "not-stored").unwrap(), "not-stored");
  }

  /// Scenario: the same passage of the same message opens the same thread; another passage opens
  /// another one, listed after it; a very long passage is cut.
  #[test]
  fn the_same_passage_opens_the_same_thread() {
    let conn = seed();
    let first = create(&conn, "a", "m2", &anchor("Margins grew")).unwrap();
    let again = create(&conn, "a", "m2", &anchor(" Margins grew ")).unwrap();
    assert_eq!((&again["id"], &again["created"]), (&first["id"], &json!(false)));
    let long = create(&conn, "a", "m2", &anchor(&"è".repeat(3000))).unwrap();
    assert_eq!(long["anchor"]["quote"].as_str().unwrap().chars().count(), QUOTE_MAX);
    let title = long["title"].as_str().unwrap();
    assert!(title.chars().count() == TITLE_MAX && title.ends_with('…'));
    let ids: Vec<_> = list(&conn, "a").unwrap().iter().map(|t| t["id"].clone()).collect();
    assert_eq!(ids, [first["id"].clone(), long["id"].clone()]);
    assert!(list(&conn, "unknown").unwrap().is_empty());
  }

  /// Scenario: an empty passage, an unknown chat or message and a thread inside a thread are refused.
  #[test]
  fn invalid_threads_are_refused() {
    let conn = seed();
    let code = |parent: &str, message: &str, quote: &str| {
      create(&conn, parent, message, &anchor(quote)).unwrap_err().code
    };
    assert_eq!(code("a", "m2", "  \n"), "empty_quote");
    assert_eq!(code("zzz", "m2", "x"), "not_found");
    assert_eq!(code("a", "zzz", "x"), "not_found");
    let t = create(&conn, "a", "m2", &anchor("Margins")).unwrap();
    let id = t["id"].as_str().unwrap();
    upsert_message(&conn, id, &json!({ "id": "t1", "role": "assistant", "content": "x" })).unwrap();
    assert_eq!(code(id, "t1", "x"), "thread_nested");
  }

  /// Scenario: a thread with messages appears neither in the chat list nor in the folder count, but
  /// its parent says how many it has; the branch of a thread is an ordinary chat.
  #[test]
  fn threads_are_counted_on_their_parent_only() {
    let conn = seed();
    let folder = folders::create(&conn, "Work").unwrap()["id"].as_str().unwrap().to_string();
    let t = create(&conn, "a", "m2", &anchor("Margins")).unwrap();
    let id = t["id"].as_str().unwrap();
    upsert_message(&conn, id, &json!({ "id": "t1", "role": "user", "content": "why?" })).unwrap();
    folders::move_conversation(&conn, "a", Some(&folder)).unwrap();
    folders::move_conversation(&conn, id, Some(&folder)).unwrap();

    let rows = chats(&conn, None).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!((&rows[0]["id"], &rows[0]["thread_count"]), (&json!("a"), &json!(1)));
    let count = folders::list(&conn).unwrap()[0]["conversation_count"].clone();
    assert_eq!(count, 1);

    let branch = branches::fork(&conn, id, "t1", "and then?").unwrap();
    let branch = get(&conn, branch["conversation_id"].as_str().unwrap()).unwrap().unwrap();
    assert!(branch["parent_conversation_id"].is_null());
    assert_eq!(chats(&conn, None).unwrap().len(), 2);
  }

  /// Scenario: deleting a chat takes its threads (and their branches) with it, pi sessions included;
  /// deleting a thread leaves the parent and the folder they share.
  #[test]
  fn deleting_a_chat_deletes_its_threads() {
    let conn = seed();
    let one = create(&conn, "a", "m2", &anchor("Margins")).unwrap();
    let two = create(&conn, "a", "m2", &anchor("Sales")).unwrap();
    let (one, two) = (one["id"].as_str().unwrap(), two["id"].as_str().unwrap());
    let gone = delete(&conn, one).unwrap();
    assert_eq!(gone.ids, [one]);
    assert!(gone.orphan_dirs.is_empty(), "the parent still uses the folder");

    upsert_message(&conn, two, &json!({ "id": "t1", "role": "user", "content": "q" })).unwrap();
    let branch = branches::fork(&conn, two, "t1", "q2").unwrap();
    crate::store::sessions::set_pi_session(&conn, two, Some("/s/two.jsonl")).unwrap();
    let gone = delete(&conn, "a").unwrap();
    assert_eq!(gone.ids[..2], ["a".to_string(), two.to_string()]);
    assert_eq!(gone.ids[2], branch["conversation_id"].as_str().unwrap());
    assert_eq!(gone.pi_sessions, ["/s/two.jsonl"]);
    assert_eq!(gone.orphan_dirs, ["a"]);
  }

  /// Scenario: the model is told the passage, the answer, what came before it and where the parent's
  /// files are; once the answer is gone it says so; an ordinary chat gets nothing.
  #[test]
  fn context_describes_the_passage() {
    let conn = seed();
    let t = create(&conn, "a", "m2", &anchor("Sales fell")).unwrap();
    let id = t["id"].as_str().unwrap();
    let text = context(&conn, Path::new("/data"), id).unwrap();
    assert!(text.starts_with("<side-thread-context>") && text.ends_with("</side-thread-context>"));
    for part in [
      "Parent conversation: How was Q1?",
      "[user] How was Q1?",
      "Margins grew. Sales fell by 3%.",
      "«Sales fell»",
      "notes.txt",
      "q1.pdf.md",
    ] {
      assert!(text.contains(part), "missing {part:?} in {text}");
    }
    assert_eq!(context(&conn, Path::new("/data"), "a").unwrap(), "");
    assert_eq!(context(&conn, Path::new("/data"), "unknown").unwrap(), "");

    crate::store::conversations::delete_message(&conn, "a", "m2").unwrap();
    let text = context(&conn, Path::new("/data"), id).unwrap();
    assert!(text.contains("(source answer no longer available)") && text.contains("«Sales fell»"));
  }

  /// Scenario: a long answer is cut around the passage and long earlier messages keep their end.
  #[test]
  fn long_texts_are_clipped() {
    let text = format!("{}NEEDLE{}", "à".repeat(5000), "b".repeat(5000));
    let cut = clip_around(&text, "NEEDLE", 100);
    assert!(cut.starts_with("… à") && cut.contains("NEEDLE") && cut.ends_with("b …"), "{cut}");
    assert_eq!(cut.chars().count(), 104);
    assert_eq!(clip_around("abcdef", "zz", 3), "abc …");
    assert_eq!(clip_around("short", "zz", 10), "short");
    assert_eq!(clip_tail("  one two  ", 3), "… two");
  }
}
