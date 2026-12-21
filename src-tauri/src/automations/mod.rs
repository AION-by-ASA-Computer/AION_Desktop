//! Automations: scheduled prompts that the shell runs on its own at cron times.
//!
//! Role: desktop port of AION Agents' `scheduled_jobs` (see `docs/architettura.md`, § Automazioni).
//! This module holds the data layer: [`cron`] (validation and next-fire computation with correct
//! DST handling) and [`store`] (CRUD, due-list, run history in `index.db`, schema v4).
//! The runner, the scheduler and the Tauri commands arrive in later steps and build on these.

// The runner/scheduler/commands that call into this layer land in the next steps of the feature;
// until then the public API is only exercised by the tests.
#![allow(dead_code)]

pub mod cron;
pub mod store;
