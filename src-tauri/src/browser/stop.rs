//! Ending the agent's browser work as soon as the user presses Stop.
//!
//! Role: a browser action may wait for many seconds (a pause asked by the model, a text that has to
//! appear, a page or a video that loads). `mcp.rs` knows whether the chat that asked for the action was
//! stopped; `bridge.rs`, `tab.rs`, `media.rs` and `cdp.rs` do the waiting. They share a [`StopCheck`]:
//! every wait looks at it a few times per second and gives up with [`BrowserError::Stopped`]. Without it
//! the browser stayed busy, and the panel showed the agent as driving, until the wait was over.
//!
//! What was already sent to the page (a click, a key) is not undone; nothing more is sent.

use std::time::{Duration, Instant};

use super::BrowserError;

/// What the model reads when the chat was stopped during a browser action.
pub const STOPPED: &str = "Stopped by the user.";

/// Tells whether the chat that asked for the running action was stopped meanwhile.
pub type StopCheck<'a> = &'a dyn Fn() -> bool;

/// How often a wait looks at its [`StopCheck`]: short enough to feel immediate, long enough to cost
/// nothing.
pub const STOP_POLL: Duration = Duration::from_millis(50);

/// The [`StopCheck`] of work that no chat can stop (the browser's own start, tests).
pub fn never() -> bool {
  false
}

/// Fails with [`BrowserError::Stopped`] when the chat was stopped. Called right before anything that
/// changes the page, so that nothing reaches it after the Stop.
pub fn check(stopped: StopCheck) -> Result<(), BrowserError> {
  if stopped() { Err(BrowserError::Stopped) } else { Ok(()) }
}

/// Sleeps `total`, ending early with [`BrowserError::Stopped`] when the chat is stopped.
pub fn sleep(total: Duration, stopped: StopCheck) -> Result<(), BrowserError> {
  let end = Instant::now() + total;
  loop {
    check(stopped)?;
    let left = end.saturating_duration_since(Instant::now());
    if left.is_zero() {
      return Ok(());
    }
    std::thread::sleep(left.min(STOP_POLL));
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: nobody presses Stop: the whole pause is waited.
  #[test]
  fn sleeps_to_the_end() {
    let start = Instant::now();
    assert!(sleep(Duration::from_millis(120), &never).is_ok());
    assert!(start.elapsed() >= Duration::from_millis(120));
  }

  /// Scenario: Stop is pressed during a long pause: it ends within a moment, as "stopped".
  #[test]
  fn stop_ends_the_sleep() {
    let start = Instant::now();
    let stopped = || start.elapsed() >= Duration::from_millis(100);
    assert!(matches!(sleep(Duration::from_secs(15), &stopped), Err(BrowserError::Stopped)));
    assert!(start.elapsed() < Duration::from_secs(2));
  }
}
