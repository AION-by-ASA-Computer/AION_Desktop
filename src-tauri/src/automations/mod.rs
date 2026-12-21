//! Automations: scheduled prompts that the shell runs on its own at cron times.
//!
//! Role: desktop port of AION Agents' `scheduled_jobs` (see `docs/architettura.md`, § Automazioni).
//! This module holds the data layer: [`cron`] (validation and next-fire computation with correct
//! DST handling) and [`store`] (CRUD, due-list, run history in `index.db`, schema v4).
//! [`runner`] executes one run with a dedicated pi and [`commands`] exposes the Tauri API; the
//! scheduler arrives in a later step.

// The scheduler (next step) is the one caller still missing: `due`, `count_enabled` and the
// catch-up helpers are exercised only by the tests until it lands.
#![allow(dead_code)]

pub mod commands;
pub mod cron;
pub mod runner;
pub mod store;
