//! Cron expressions for automations: validation and next-fire computation.
//!
//! Role: Rust port of `src/runtime/cron_expression.py` of AION Agents (croniter) on top of the
//! permissively licensed `croner` crate. Expressions are the classic 5 fields
//! (`minute hour day-of-month month day-of-week`) evaluated in an IANA time zone, so "every day at
//! 09:00" follows the wall clock of the user across daylight saving changes.
//! DST rules come from `croner` (Vixie-cron semantics): a fixed time inside the spring-forward gap
//! fires at the first valid instant after the gap, a fixed time inside the fall-back overlap fires
//! once, and wildcard/interval jobs follow the wall clock. Callers: [`super::store`] (computing
//! `next_run_at`) and, later, the scheduler and Tauri commands (validation).

use chrono::{DateTime, Utc};
use chrono_tz::Tz;
use croner::Cron;
use croner::parser::{CronParser, Seconds};

use crate::store::{Result, StoreError};

/// Longest accepted expression. Real ones are under 50 characters; the cap keeps hostile input
/// away from the parser.
const MAX_LEN: usize = 256;

/// Parses an IANA zone name (`Europe/Rome`). Error `invalid_timezone`.
pub fn parse_timezone(tz: &str) -> Result<Tz> {
  tz.trim()
    .parse::<Tz>()
    .map_err(|_| StoreError::new("invalid_timezone", format!("invalid timezone: {tz:?}")))
}

/// Parses a 5-field expression, refusing 6/7-field variants (seconds, years) that `croner` would
/// otherwise accept: automations never run more often than once a minute.
fn parse(expr: &str) -> Result<Cron> {
  let trimmed = expr.trim();
  if trimmed.is_empty() {
    return Err(StoreError::new("invalid_cron", "cron_expression is required"));
  }
  if trimmed.len() > MAX_LEN {
    return Err(StoreError::new("invalid_cron", "cron expression too long"));
  }
  let fields = trimmed.split_whitespace().count();
  if fields != 5 {
    return Err(StoreError::new("invalid_cron", format!("expected 5 cron fields, got {fields}")));
  }
  CronParser::builder().seconds(Seconds::Disallowed).build().parse(trimmed).map_err(|e| {
    StoreError::new("invalid_cron", format!("invalid cron expression {trimmed:?}: {e}"))
  })
}

/// Validates `expr` in time zone `tz` and returns the normalized expression (trimmed, fields
/// separated by single spaces). Errors `invalid_cron`, `invalid_timezone`.
pub fn validate(expr: &str, tz: &str) -> Result<String> {
  parse_timezone(tz)?;
  let cron = parse(expr)?;
  // An expression like `0 0 31 2 *` parses but never fires: refuse it here rather than storing an
  // automation that would sit forever with no `next_run_at`.
  let zone = Tz::UTC;
  cron
    .find_next_occurrence(&Utc::now().with_timezone(&zone), false)
    .map_err(|_| StoreError::new("invalid_cron", "the expression never fires"))?;
  Ok(expr.split_whitespace().collect::<Vec<_>>().join(" "))
}

/// Next fire time strictly after `after`, as UTC. The search runs in `tz`, so DST transitions of
/// that zone are applied. Errors as [`validate`].
pub fn next_after(expr: &str, tz: &str, after: DateTime<Utc>) -> Result<DateTime<Utc>> {
  let zone = parse_timezone(tz)?;
  let cron = parse(expr)?;
  let next = cron
    .find_next_occurrence(&after.with_timezone(&zone), false)
    .map_err(|e| StoreError::new("invalid_cron", format!("no next occurrence: {e}")))?;
  Ok(next.with_timezone(&Utc))
}

#[cfg(test)]
mod tests {
  use super::*;
  use chrono::TimeZone;

  fn utc(y: i32, mo: u32, d: u32, h: u32, mi: u32) -> DateTime<Utc> {
    Utc.with_ymd_and_hms(y, mo, d, h, mi, 0).unwrap()
  }

  /// Scenario (port of `test_validate_cron_expression_accepts_standard_five_field`): a standard
  /// expression is accepted and normalized.
  #[test]
  fn accepts_standard_five_field_and_normalizes_blanks() {
    assert_eq!(validate("0 9 * * *", "UTC").unwrap(), "0 9 * * *");
    assert_eq!(validate("  */5   9-17 * * 1-5 ", "UTC").unwrap(), "*/5 9-17 * * 1-5");
  }

  /// Scenario (port of `..._rejects_empty`): empty or blank input is refused.
  #[test]
  fn rejects_empty() {
    assert_eq!(validate("", "UTC").unwrap_err().code, "invalid_cron");
    assert_eq!(validate("   ", "UTC").unwrap_err().code, "invalid_cron");
  }

  /// Scenario (port of `..._rejects_bad_timezone`): an unknown zone is refused with its own code.
  #[test]
  fn rejects_bad_timezone() {
    assert_eq!(validate("0 9 * * *", "Not/A/Zone").unwrap_err().code, "invalid_timezone");
    assert_eq!(validate("0 9 * * *", "").unwrap_err().code, "invalid_timezone");
  }

  /// Scenario: only exactly 5 fields are valid (no seconds, no year, no shorthand).
  #[test]
  fn rejects_wrong_field_count() {
    for bad in ["* * * *", "* * * * * *", "0 0 9 * * * 2030", "@daily", "9"] {
      assert_eq!(validate(bad, "UTC").unwrap_err().code, "invalid_cron", "{bad}");
    }
  }

  /// Scenario: out-of-range values, garbage and never-firing dates are refused.
  #[test]
  fn rejects_out_of_range_and_impossible() {
    for bad in ["60 * * * *", "* 24 * * *", "* * 32 * *", "* * * 13 *", "a b c d e", "0 0 31 2 *"] {
      assert_eq!(validate(bad, "UTC").unwrap_err().code, "invalid_cron", "{bad}");
    }
  }

  /// Scenario (port of the atheris fuzz target): arbitrary, long, non-ASCII and control-character
  /// input never panics; it is either accepted or rejected with an error.
  #[test]
  fn arbitrary_input_never_panics() {
    let long = "9".repeat(300);
    let samples = [
      "\0",
      "\u{1F600} * * * *",
      "* * * * *\n",
      "*/0 * * * *",
      "1-2-3 * * * *",
      "0 0 * * 99",
      "-1 * * * *",
      "* * * * * * * * *",
      "ÿ ÿ ÿ ÿ ÿ",
      &long,
      "?????",
      ",,, ,,, ,,, ,,, ,,,",
    ];
    for s in samples {
      let _ = validate(s, "UTC");
      let _ = next_after(s, "Europe/Rome", utc(2026, 1, 1, 0, 0));
    }
  }

  /// Scenario (port of `test_compute_next_run_at_returns_utc_aware`): the result is UTC, strictly
  /// after the reference and honors the zone offset (09:00 Rome in January is 08:00 UTC).
  #[test]
  fn next_after_is_strictly_later_and_zone_aware() {
    let after = utc(2026, 1, 15, 8, 0);
    let next = next_after("0 9 * * *", "Europe/Rome", after).unwrap();
    assert_eq!(next, utc(2026, 1, 16, 8, 0), "08:00 UTC is already 09:00 Rome, so tomorrow");
    let next = next_after("0 9 * * *", "Europe/Rome", utc(2026, 1, 15, 7, 59)).unwrap();
    assert_eq!(next, utc(2026, 1, 15, 8, 0));
    // Summer time: 09:00 Rome (CEST, +2) is 07:00 UTC.
    assert_eq!(
      next_after("0 9 * * *", "Europe/Rome", utc(2026, 7, 1, 0, 0)).unwrap(),
      utc(2026, 7, 1, 7, 0)
    );
  }

  /// Scenario: spring forward. On 2026-03-29 Rome skips 02:00-03:00; a fixed `30 2 * * *` fires
  /// at the first valid instant after the gap (03:00 CEST = 01:00 UTC) and the next day is normal.
  #[test]
  fn dst_gap_fixed_time_fires_after_the_gap() {
    let next = next_after("30 2 * * *", "Europe/Rome", utc(2026, 3, 28, 12, 0)).unwrap();
    assert_eq!(next, utc(2026, 3, 29, 1, 0));
    let after = next_after("30 2 * * *", "Europe/Rome", next).unwrap();
    assert_eq!(after, utc(2026, 3, 30, 0, 30), "02:30 CEST on the 30th");
  }

  /// Scenario: fall back. On 2026-10-25 Rome repeats 02:00-03:00; a fixed `30 2 * * *` fires only
  /// once (first pass, 02:30 CEST = 00:30 UTC), never again 02:30 CET.
  #[test]
  fn dst_overlap_fixed_time_fires_once() {
    let first = next_after("30 2 * * *", "Europe/Rome", utc(2026, 10, 24, 12, 0)).unwrap();
    assert_eq!(first, utc(2026, 10, 25, 0, 30));
    let second = next_after("30 2 * * *", "Europe/Rome", first).unwrap();
    assert_eq!(second, utc(2026, 10, 26, 1, 30), "next day, 02:30 CET");
  }

  /// Scenario: an hourly job crossing the fall-back never goes backwards in real time and always
  /// advances, so the scheduler cannot loop on one instant.
  #[test]
  fn hourly_job_always_advances_across_dst() {
    let mut t = utc(2026, 10, 24, 20, 0);
    for _ in 0..12 {
      let next = next_after("0 * * * *", "Europe/Rome", t).unwrap();
      assert!(next > t);
      t = next;
    }
  }
}
