//! Lanes: the pi processes that serve chats at the same time.
//!
//! pi runs one turn per process, but several chats, and the side threads opened from them, must be
//! able to answer together. The shell therefore owns more than one pi: the `main` lane, always
//! running, and a few `side-N` lanes, started on first use by [`crate::pi::PiState`] and stopped when
//! idle. A chat answers on `main` when it is free, else on a side lane; a side thread only on side
//! lanes. This module only names them: the validated id, the private folder of each lane, its Tauri
//! events, and who is calling the agent browser.
//!
//! The UI picks the lane of a conversation (`ui/src/data/adapters/pi/lanes.ts`) and passes it to
//! `pi_send`, `pi_status`, `pi_restart` and `profile_activate`. The ids must match on both sides.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::layout;

/// How many conversations can answer besides the one on `main`. Each lane is a whole pi process
/// (about 95 MB when idle, plus one copy of the local MCP servers of the agent), so the number is
/// small on purpose. `SIDE_LANES` in `ui/src/data/adapters/pi/client.ts` must match.
pub const SIDE_LANES: usize = 3;

/// Every lane, `main` included.
pub const LANES: usize = SIDE_LANES + 1;

/// Validated lane id: `main` (0) or `side-1`..`side-3`. The WebView sends the text form; an unknown
/// one is refused while the command arguments are read, so no code below ever sees it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize)]
#[serde(try_from = "String")]
pub struct Lane(usize);

impl Lane {
  /// The lane that is always running, also used when a command does not name one.
  pub const MAIN: Lane = Lane(0);

  /// The first side lane, for the tests that need one.
  #[cfg(test)]
  pub const SIDE_1: Lane = Lane(1);

  /// Every lane, `main` first.
  pub fn all() -> impl Iterator<Item = Lane> {
    (0..LANES).map(Lane)
  }

  /// Position in an array with one entry per lane.
  pub fn index(self) -> usize {
    self.0
  }

  pub fn is_main(self) -> bool {
    self == Self::MAIN
  }

  /// Text form, as exchanged with the UI and used in event and folder names.
  pub fn id(self) -> String {
    if self.is_main() { "main".into() } else { format!("side-{}", self.0) }
  }

  /// Event that carries this lane's records. `main` keeps the plain name (every existing listener
  /// means that lane); a side lane has its own event so its records never reach the chat on `main`.
  pub fn event(self, base: &str) -> String {
    if self.is_main() { base.into() } else { format!("{base}/{}", self.id()) }
  }

  /// Folder with the `active-*` files of the lane: the agent, folders, plugins, project and thread
  /// context of the chat it is answering. Private per lane, because two lanes answer two chats at
  /// the same time.
  pub fn aion_dir(self, data: &Path) -> PathBuf {
    if self.is_main() { layout::pi_aion_dir(data) } else { layout::aion_side_dir(data, &self.id()) }
  }
}

impl TryFrom<String> for Lane {
  type Error = String;

  fn try_from(id: String) -> Result<Self, String> {
    Self::all().find(|lane| lane.id() == id).ok_or_else(|| format!("unknown pi lane {id}"))
  }
}

/// Which pi is calling the agent browser: a lane, or the private pi of an automation run. The browser
/// is shared, but a Stop must end only the calls of the pi that was stopped (`browser/mcp.rs`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Caller {
  Lane(Lane),
  Automation,
}

impl Caller {
  /// Number of distinct [`Caller::index`] values.
  pub const COUNT: usize = LANES + 1;

  /// Position in an array with one entry per caller.
  pub fn index(self) -> usize {
    match self {
      Caller::Lane(lane) => lane.index(),
      Caller::Automation => LANES,
    }
  }

  /// Text sent by pi's MCP client in a header, so the browser server knows who calls.
  pub fn id(self) -> String {
    match self {
      Caller::Lane(lane) => lane.id(),
      Caller::Automation => "automation".into(),
    }
  }

  /// Reads the header back. A missing or unknown value counts as an automation: a chat's Stop then
  /// never ends the calls of somebody we could not identify.
  pub fn from_id(id: Option<&str>) -> Self {
    id.and_then(|id| Lane::try_from(id.to_string()).ok()).map_or(Caller::Automation, Caller::Lane)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: the ids the UI sends are read back as the same lane, anything else is refused.
  #[test]
  fn ids_are_validated() {
    for lane in Lane::all() {
      assert_eq!(serde_json::from_value::<Lane>(lane.id().into()).unwrap(), lane);
    }
    for bad in ["", "side-0", "side-4", "side-1/../x", "Main"] {
      assert!(serde_json::from_value::<Lane>(bad.into()).is_err(), "{bad}");
    }
  }

  /// Scenario: `main` keeps the names used before lanes existed; every other lane has its own
  /// events and folder.
  #[test]
  fn names_are_separate() {
    let data = Path::new("/data");
    assert_eq!(Lane::MAIN.event("pi://record"), "pi://record");
    assert_eq!(Lane::MAIN.aion_dir(data), layout::pi_aion_dir(data));
    let dirs: std::collections::HashSet<_> = Lane::all().map(|l| l.aion_dir(data)).collect();
    let events: std::collections::HashSet<_> = Lane::all().map(|l| l.event("e")).collect();
    assert_eq!((dirs.len(), events.len()), (LANES, LANES));
  }

  /// Scenario: the browser server recognises every caller, and an unknown one is not a chat.
  #[test]
  fn callers_round_trip() {
    for caller in Lane::all().map(Caller::Lane).chain([Caller::Automation]) {
      assert_eq!(Caller::from_id(Some(&caller.id())), caller);
      assert!(caller.index() < Caller::COUNT);
    }
    assert_eq!(Caller::from_id(None), Caller::Automation);
    assert_eq!(Caller::from_id(Some("other")), Caller::Automation);
  }
}
