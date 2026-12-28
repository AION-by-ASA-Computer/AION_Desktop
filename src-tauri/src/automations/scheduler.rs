//! Scheduler: the background tick that fires automations when their time comes.
//!
//! Role: desktop counterpart of AION Agents' `cron_scheduler.py` (APScheduler with `coalesce`,
//! `max_instances=1` and a misfire grace time). Instead of one long timer per job, a thread wakes
//! every [`TICK_INTERVAL`] and compares the REAL clock with each enabled automation's
//! `next_run_at` (`store::due`). Comparing wall-clock instants on every tick makes the scheduler
//! robust to sleep/wake and to clock changes: nothing is "missed" by a timer that stopped
//! counting while the machine slept, the next tick simply sees the automation as overdue.
//!
//! The decision logic lives in [`tick`], a plain function with an injectable [`Clock`] and an
//! injectable `launch` action, so the tests run it without threads, without Tauri and without pi.
//! [`start`] wires it to the real clock and to `runner::execute` on worker threads; [`shutdown`]
//! stops the loop when the app exits. Started from `lib.rs::setup`, after the index is open and
//! the orphaned runs of a previous crash were closed.

use std::collections::HashSet;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use super::runner;
use super::store;
use crate::store::{IndexState, Result};

/// How often the loop looks at the clock. Short enough that a run starts within a minute of its
/// time, long enough to cost nothing (one indexed query).
pub const TICK_INTERVAL: Duration = Duration::from_secs(30);

/// An automation seen at most this late counts as "on time" (trigger `scheduler`): two ticks of
/// slack absorb the polling delay and a briefly busy index.
pub const ON_TIME_GRACE: Duration = Duration::from_secs(60);

/// How late a missed slot may still be recovered. Within the window the automation runs once
/// (trigger `catchup`, all missed slots coalesced); beyond it the slot is recorded as `skipped`,
/// because a "good morning" digest delivered a day late is noise. A constant today, easy to turn
/// into a user setting later.
pub const RECOVERY_WINDOW: Duration = Duration::from_secs(6 * 60 * 60);

/// Runs allowed at the same time across all automations. Local models serve one request at a time,
/// so more parallelism would only make every run slower; extra due automations wait for a later tick.
pub const MAX_CONCURRENT_RUNS: usize = 2;

/// Message stored in the `skipped` run of a slot beyond [`RECOVERY_WINDOW`].
pub const MISSED_MESSAGE: &str = "missed while the app was not running";

/// Source of "now". The real one reads the system clock; the tests move a fake one by hand.
pub trait Clock: Send + Sync {
  fn now(&self) -> DateTime<Utc>;
}

/// The system clock.
pub struct SystemClock;

impl Clock for SystemClock {
  fn now(&self) -> DateTime<Utc> {
    Utc::now()
  }
}

/// Tracks which automations have a launched run and how many runs are in progress, so the tick
/// never exceeds [`MAX_CONCURRENT_RUNS`] nor launches the same automation twice. Shared between
/// the tick and the worker threads through an `Arc`.
pub struct InFlight {
  ids: Mutex<HashSet<String>>,
  cap: usize,
}

impl InFlight {
  pub fn new(cap: usize) -> Arc<Self> {
    Arc::new(Self { ids: Mutex::default(), cap })
  }

  /// Whether a launched run of `id` has not finished yet.
  fn contains(&self, id: &str) -> bool {
    self.ids.lock().unwrap_or_else(|e| e.into_inner()).contains(id)
  }

  /// Reserves a slot for `id`, or `None` when it already has one or the global cap is reached.
  fn try_acquire(self: &Arc<Self>, id: &str) -> Option<Slot> {
    let mut ids = self.ids.lock().unwrap_or_else(|e| e.into_inner());
    if ids.len() >= self.cap || ids.contains(id) {
      return None;
    }
    ids.insert(id.to_string());
    Some(Slot { owner: Arc::clone(self), id: id.to_string() })
  }

  /// Whether the global cap is reached (the tick then stops launching).
  fn full(&self) -> bool {
    self.ids.lock().unwrap_or_else(|e| e.into_inner()).len() >= self.cap
  }
}

/// A reserved run slot; dropping it (when the worker ends, panic included) frees it.
pub struct Slot {
  owner: Arc<InFlight>,
  id: String,
}

impl Drop for Slot {
  fn drop(&mut self) {
    self.owner.ids.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.id);
  }
}

/// A run the tick decided to start. The launcher executes it and drops `slot` when it ends.
pub struct Launch {
  pub automation_id: String,
  /// `scheduler` (on time) or `catchup` (late but within [`RECOVERY_WINDOW`]).
  pub trigger: &'static str,
  pub slot: Slot,
}

/// What one tick did, for logging, UI refresh and tests.
#[derive(Debug, Default, PartialEq)]
pub struct TickReport {
  /// `(automation id, trigger)` of every run launched.
  pub launched: Vec<(String, &'static str)>,
  /// Ids of the automations whose overdue slot was recorded as `skipped`.
  pub skipped: Vec<String>,
}

/// One pass of the scheduler: starts or skips every automation that is due at `clock.now()`.
///
/// For each due automation, most overdue first:
/// 1. it still has a launched run → left alone (no pile of `skipped` rows behind a slow run);
/// 2. overdue beyond [`RECOVERY_WINDOW`] → a `skipped` run is recorded and `next_run_at` moves on;
/// 3. no free global slot → left due, the next tick retries;
/// 4. otherwise the slot is consumed with `mark_fired(now)` BEFORE launching (so several missed
///    slots collapse into one run, and the next tick cannot fire it again while the worker thread
///    is still starting) and `launch` is called.
///
/// Side effects: index writes (run rows, `next_run_at`) and `launch` calls. `launch` must not block.
pub fn tick(
  index: &IndexState,
  clock: &dyn Clock,
  in_flight: &Arc<InFlight>,
  launch: &dyn Fn(Launch),
) -> Result<TickReport> {
  let now = clock.now();
  let mut report = TickReport::default();
  for automation in index.with(|c| store::due(c, now))? {
    if in_flight.contains(&automation.id) {
      continue;
    }
    // `due` only returns rows with a parseable `next_run_at`; an unparseable one is left alone.
    let Some(due_at) = automation
      .next_run_at
      .as_deref()
      .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
      .map(|d| d.with_timezone(&Utc))
    else {
      continue;
    };
    let late = (now - due_at).to_std().unwrap_or_default();

    if late > RECOVERY_WINDOW {
      // Too old to be useful: leave a trace in the history and go on to the next future slot.
      index.with(|c| {
        let run_id = uuid::Uuid::new_v4().to_string();
        store::insert_run(c, &run_id, &automation.id, "catchup")?;
        store::finish_run(c, &run_id, "skipped", None, Some(MISSED_MESSAGE), None)?;
        store::mark_fired(c, &automation.id, now)
      })?;
      report.skipped.push(automation.id);
      continue;
    }
    // Waiting automations keep their due time, so the most overdue one goes first next tick too.
    if in_flight.full() {
      break;
    }
    let Some(slot) = in_flight.try_acquire(&automation.id) else {
      continue;
    };
    index.with(|c| store::mark_fired(c, &automation.id, now))?;
    let trigger = if late <= ON_TIME_GRACE { "scheduler" } else { "catchup" };
    report.launched.push((automation.id.clone(), trigger));
    launch(Launch { automation_id: automation.id, trigger, slot });
  }
  Ok(report)
}

/// Managed Tauri state of the scheduler thread: lets [`shutdown`] stop it.
#[derive(Default)]
pub struct SchedulerState {
  /// `true` once the app is exiting; the condvar wakes the loop out of its sleep.
  stop: Arc<(Mutex<bool>, Condvar)>,
  thread: Mutex<Option<JoinHandle<()>>>,
}

/// Starts the scheduler thread (the first tick runs at once, so catch-up happens at launch).
/// Requires [`SchedulerState`] and `IndexState` to be managed. Called by `lib.rs::setup`.
pub fn start(app: &AppHandle) {
  let state = app.state::<SchedulerState>();
  let stop = Arc::clone(&state.stop);
  let handle = app.clone();
  let in_flight = InFlight::new(MAX_CONCURRENT_RUNS);
  let spawned = std::thread::Builder::new().name("automation-scheduler".into()).spawn(move || {
    let index = handle.state::<IndexState>();
    // Runs execute on worker threads so a long run never delays the next tick.
    let launcher = |job: Launch| {
      let app = handle.clone();
      let worker = std::thread::Builder::new().name("automation-run".into()).spawn(move || {
        let Launch { automation_id, trigger, slot } = job;
        if let Err(err) = runner::execute(&app, &automation_id, trigger) {
          log::error!("automation {automation_id}: run failed to record: {}", err.message);
        }
        drop(slot);
      });
      if let Err(err) = worker {
        // The slot was moved into the closure that never started and is dropped with it.
        log::error!("cannot start an automation run: {err}");
      }
    };
    loop {
      // Checked before ticking: after `shutdown` nothing new may start.
      if *stop.0.lock().unwrap_or_else(|e| e.into_inner()) {
        break;
      }
      match tick(&index, &SystemClock, &in_flight, &launcher) {
        Ok(report) if !report.skipped.is_empty() => {
          let _ = handle.emit(runner::CHANGED_EVENT, ());
        }
        Ok(_) => {}
        // Index unavailable or a store error: log and retry on the next tick.
        Err(err) => log::warn!("automation scheduler tick failed: {}", err.message),
      }
      let stopped = stop.0.lock().unwrap_or_else(|e| e.into_inner());
      let (stopped, _) = stop
        .1
        .wait_timeout_while(stopped, TICK_INTERVAL, |s| !*s)
        .unwrap_or_else(|e| e.into_inner());
      if *stopped {
        break;
      }
    }
  });
  match spawned {
    Ok(join) => *state.thread.lock().unwrap_or_else(|e| e.into_inner()) = Some(join),
    Err(err) => log::error!("automation scheduler not started: {err}"),
  }
}

/// Stops the scheduler thread: no new run starts after this. Runs already in progress are not
/// touched here (their pi processes are stopped by the rest of `stop_background_processes`).
/// Safe to call more than once or when the scheduler never started.
pub fn shutdown(state: &SchedulerState) {
  *state.stop.0.lock().unwrap_or_else(|e| e.into_inner()) = true;
  state.stop.1.notify_all();
  let join = state.thread.lock().unwrap_or_else(|e| e.into_inner()).take();
  if let Some(join) = join {
    let _ = join.join();
  }
}

/// Summary for the tray and the UI.
#[derive(Debug, Serialize, PartialEq)]
pub struct AutomationStatus {
  /// Active (enabled) automations; the tray and autostart only matter when this is above zero.
  pub enabled_count: i64,
  /// Earliest `next_run_at` among them (ISO-8601 UTC), `None` when nothing is scheduled.
  pub next_run_at: Option<String>,
  /// Runs executing right now (scheduled or manual).
  pub running: usize,
}

/// Computes the status from the index; `running` comes from the runner's live set.
pub fn status(conn: &rusqlite::Connection) -> Result<AutomationStatus> {
  let enabled_count = store::count_enabled(conn)?;
  // ISO strings in one format compare correctly as text, so MIN is the earliest instant.
  let next_run_at = conn.query_row(
    "SELECT MIN(next_run_at) FROM automations WHERE enabled = 1 AND next_run_at IS NOT NULL",
    [],
    |r| r.get(0),
  )?;
  Ok(AutomationStatus { enabled_count, next_run_at, running: runner::running_count() })
}

/// How many automations are active, when the next one fires and how many runs are going.
#[tauri::command]
pub async fn automation_status(state: State<'_, IndexState>) -> Result<AutomationStatus> {
  state.with(status)
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::store::DEFAULT_PROFILE;
  use chrono::{Duration as Dur, TimeZone};
  use std::cell::RefCell;

  /// Clock moved by hand.
  struct FakeClock(Mutex<DateTime<Utc>>);

  impl FakeClock {
    fn at(t: DateTime<Utc>) -> Self {
      Self(Mutex::new(t))
    }
    fn set(&self, t: DateTime<Utc>) {
      *self.0.lock().unwrap() = t;
    }
  }

  impl Clock for FakeClock {
    fn now(&self) -> DateTime<Utc> {
      *self.0.lock().unwrap()
    }
  }

  fn utc(y: i32, mo: u32, d: u32, h: u32, mi: u32) -> DateTime<Utc> {
    Utc.with_ymd_and_hms(y, mo, d, h, mi, 0).unwrap()
  }

  /// Index with one daily 09:00 (Rome) automation per id, each due at `due_at`.
  fn bench(ids: &[&str], due_at: DateTime<Utc>) -> IndexState {
    let index = IndexState::open(std::path::Path::new(":memory:"));
    index
      .with(|c| {
        for id in ids {
          let new = store::NewAutomation {
            name: id.to_string(),
            description: String::new(),
            cron_expression: "0 9 * * *".into(),
            timezone: "Europe/Rome".into(),
            profile_slug: DEFAULT_PROFILE.into(),
            prompt: "hi".into(),
            session_mode: "new".into(),
            project_id: None,
            permission_mode: "auto".into(),
            color: None,
          };
          store::insert(c, id, &new)?;
          set_due(c, id, due_at);
        }
        Ok(())
      })
      .unwrap();
    index
  }

  fn set_due(c: &rusqlite::Connection, id: &str, at: DateTime<Utc>) {
    c.execute(
      "UPDATE automations SET next_run_at = ?2 WHERE id = ?1",
      rusqlite::params![id, store::iso(at)],
    )
    .unwrap();
  }

  /// Runs a tick with a launcher that only records (and keeps the slots until the test frees them).
  fn run_tick(
    index: &IndexState,
    clock: &FakeClock,
    in_flight: &Arc<InFlight>,
    held: &RefCell<Vec<Launch>>,
  ) -> TickReport {
    tick(index, clock, in_flight, &|l| held.borrow_mut().push(l)).unwrap()
  }

  fn next_of(index: &IndexState, id: &str) -> DateTime<Utc> {
    let row = index.with(|c| store::get(c, id)).unwrap().unwrap();
    DateTime::parse_from_rfc3339(&row.next_run_at.unwrap()).unwrap().with_timezone(&Utc)
  }

  /// Scenario: an automation that is due right now fires with trigger `scheduler`, its next run
  /// moves to the future, and it is not due again.
  #[test]
  fn fires_on_time() {
    let due = utc(2026, 6, 1, 7, 0);
    let index = bench(&["a"], due);
    let clock = FakeClock::at(due + Dur::seconds(20));
    let (flight, held) = (InFlight::new(2), RefCell::new(vec![]));
    let r = run_tick(&index, &clock, &flight, &held);
    assert_eq!(r.launched, vec![("a".to_string(), "scheduler")]);
    assert!(next_of(&index, "a") > clock.now());
  }

  /// Scenario: two daily slots were missed (app closed for 25 h would be beyond the window, so
  /// use a 5 h gap with a 30-minute cron): one catch-up run, not one per slot.
  #[test]
  fn several_missed_slots_make_one_catchup_run() {
    let due = utc(2026, 6, 1, 7, 0);
    let index = bench(&["a"], due);
    index
      .with(|c| {
        c.execute("UPDATE automations SET cron_expression = '*/30 * * * *'", [])?;
        Ok(())
      })
      .unwrap();
    let clock = FakeClock::at(due + Dur::hours(5));
    let (flight, held) = (InFlight::new(2), RefCell::new(vec![]));
    let r = run_tick(&index, &clock, &flight, &held);
    assert_eq!(r.launched, vec![("a".to_string(), "catchup")]);
    // All ten missed slots are consumed at once: the next one is after now.
    let next = next_of(&index, "a");
    assert!(next > clock.now() && next <= clock.now() + Dur::minutes(30));
    // Same instant, run still in flight: nothing more.
    assert_eq!(run_tick(&index, &clock, &flight, &held), TickReport::default());
  }

  /// Scenario: beyond the recovery window the slot is recorded as `skipped` with the explanatory
  /// message, nothing is launched, and `next_run_at` is recomputed.
  #[test]
  fn too_old_slot_is_skipped() {
    let due = utc(2026, 6, 1, 7, 0);
    let index = bench(&["a"], due);
    let clock = FakeClock::at(due + Dur::hours(7));
    let (flight, held) = (InFlight::new(2), RefCell::new(vec![]));
    let r = run_tick(&index, &clock, &flight, &held);
    assert!(r.launched.is_empty() && held.borrow().is_empty());
    assert_eq!(r.skipped, vec!["a".to_string()]);
    let runs = index.with(|c| store::list_runs(c, "a", 10)).unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].status, "skipped");
    assert_eq!(runs[0].error_message.as_deref(), Some(MISSED_MESSAGE));
    assert!(next_of(&index, "a") > clock.now());
  }

  /// Scenario: the edge of the window is inclusive (exactly 6 h late still catches up).
  #[test]
  fn window_edge_still_catches_up() {
    let due = utc(2026, 6, 1, 7, 0);
    let index = bench(&["a"], due);
    let clock = FakeClock::at(due + Dur::hours(6));
    let (flight, held) = (InFlight::new(2), RefCell::new(vec![]));
    assert_eq!(run_tick(&index, &clock, &flight, &held).launched.len(), 1);
  }

  /// Scenario: paused (disabled, with or without a reason) automations are never fired, even
  /// when their stale `next_run_at` is in the past; not-yet-due ones wait.
  #[test]
  fn paused_and_future_automations_do_not_fire() {
    let due = utc(2026, 6, 1, 7, 0);
    let index = bench(&["off", "reason", "later"], due);
    index
      .with(|c| {
        c.execute("UPDATE automations SET enabled = 0 WHERE id = 'off'", [])?;
        c.execute(
          "UPDATE automations SET enabled = 0, pause_reason = 'profile_missing' WHERE id = 'reason'",
          [],
        )?;
        set_due(c, "later", due + Dur::hours(1));
        Ok(())
      })
      .unwrap();
    let clock = FakeClock::at(due + Dur::seconds(5));
    let (flight, held) = (InFlight::new(2), RefCell::new(vec![]));
    assert_eq!(run_tick(&index, &clock, &flight, &held), TickReport::default());
  }

  /// Scenario: with three automations due only two start; the third waits (still due) and starts
  /// on a later tick once a slot is freed.
  #[test]
  fn global_cap_of_two_runs() {
    let due = utc(2026, 6, 1, 7, 0);
    let index = bench(&["a", "b", "c"], due);
    let clock = FakeClock::at(due + Dur::seconds(5));
    let (flight, held) = (InFlight::new(MAX_CONCURRENT_RUNS), RefCell::new(vec![]));
    assert_eq!(run_tick(&index, &clock, &flight, &held).launched.len(), 2);
    // Still capped: nothing new, and "c" is still due.
    assert!(run_tick(&index, &clock, &flight, &held).launched.is_empty());
    assert_eq!(index.with(|c| store::due(c, clock.now())).unwrap().len(), 1);
    // One run ends (its slot is dropped): the waiting one starts, as a catch-up only if late.
    let first = held.borrow_mut().remove(0);
    drop(first);
    clock.set(due + Dur::seconds(40));
    let r = run_tick(&index, &clock, &flight, &held);
    assert_eq!(r.launched, vec![("c".to_string(), "scheduler")]);
  }

  /// Scenario: an automation that is running is never launched twice, even if it became due again
  /// (slow run, fast cron) — and no `skipped` rows pile up behind it.
  #[test]
  fn never_double_fires() {
    let due = utc(2026, 6, 1, 7, 0);
    let index = bench(&["a"], due);
    index
      .with(|c| {
        c.execute("UPDATE automations SET cron_expression = '* * * * *'", [])?;
        Ok(())
      })
      .unwrap();
    let clock = FakeClock::at(due + Dur::seconds(1));
    let (flight, held) = (InFlight::new(2), RefCell::new(vec![]));
    assert_eq!(run_tick(&index, &clock, &flight, &held).launched.len(), 1);
    clock.set(due + Dur::minutes(3));
    assert_eq!(run_tick(&index, &clock, &flight, &held), TickReport::default());
    assert_eq!(held.borrow().len(), 1);
    assert!(index.with(|c| store::list_runs(c, "a", 10)).unwrap().is_empty());
  }

  /// Scenario: the clock jumping backwards (manual change) fires nothing and breaks nothing.
  #[test]
  fn clock_going_backwards_is_harmless() {
    let due = utc(2026, 6, 1, 7, 0);
    let index = bench(&["a"], due);
    let clock = FakeClock::at(due - Dur::days(2));
    let (flight, held) = (InFlight::new(2), RefCell::new(vec![]));
    assert_eq!(run_tick(&index, &clock, &flight, &held), TickReport::default());
  }

  /// Scenario: across the spring DST change in Rome (2026-03-29, 02:00 -> 03:00) a `30 2 * * *`
  /// automation fires, and its next run is the following day at 02:30 CEST (00:30Z) — the
  /// nonexistent 02:30 of the change day is not what is fired next.
  #[test]
  fn next_run_after_a_dst_boundary() {
    // 02:30 CET on 2026-03-28 is 01:30Z.
    let due = utc(2026, 3, 28, 1, 30);
    let index = bench(&["a"], due);
    index
      .with(|c| {
        c.execute("UPDATE automations SET cron_expression = '30 2 * * *'", [])?;
        Ok(())
      })
      .unwrap();
    let clock = FakeClock::at(due + Dur::seconds(10));
    let (flight, held) = (InFlight::new(2), RefCell::new(vec![]));
    assert_eq!(run_tick(&index, &clock, &flight, &held).launched.len(), 1);
    let next = next_of(&index, "a");
    // The change day has no 02:30: croner shifts it to the first valid time after the gap
    // (03:30 CEST = 01:30Z), never to a time before the gap.
    assert!(next > utc(2026, 3, 28, 1, 30));
    assert!(next <= utc(2026, 3, 29, 1, 30), "got {next}");
    // And the day after fires at 02:30 CEST = 00:30Z.
    drop(held.borrow_mut().pop());
    clock.set(next + Dur::seconds(10));
    run_tick(&index, &clock, &flight, &held);
    assert_eq!(next_of(&index, "a"), utc(2026, 3, 29 + 1, 0, 30));
  }

  /// Scenario: `status` counts only enabled automations and reports the earliest next run.
  #[test]
  fn status_reports_count_and_next_run() {
    let due = utc(2026, 6, 1, 7, 0);
    let index = bench(&["a", "b", "off"], due);
    index
      .with(|c| {
        set_due(c, "b", due + Dur::hours(2));
        c.execute("UPDATE automations SET enabled = 0 WHERE id = 'off'", [])?;
        let s = status(c)?;
        assert_eq!(s.enabled_count, 2);
        assert_eq!(s.next_run_at, Some(store::iso(due)));
        Ok(())
      })
      .unwrap();
    let empty = bench(&[], due);
    let s = empty.with(status).unwrap();
    assert_eq!((s.enabled_count, s.next_run_at), (0, None));
  }
}
