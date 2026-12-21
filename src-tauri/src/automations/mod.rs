//! Automations: scheduled prompts that the shell runs on its own at cron times.
//!
//! Role: desktop port of AION Agents' `scheduled_jobs` (see `docs/architettura.md`, § Automazioni).
//! This module holds the data layer: [`cron`] (validation and next-fire computation with correct
//! DST handling) and [`store`] (CRUD, due-list, run history in `index.db`, schema v4).
//! [`runner`] executes one run with a dedicated pi, [`scheduler`] fires due automations from a
//! background tick, [`notify`] shows the end-of-run notification and [`commands`] exposes the Tauri API.

pub mod commands;
pub mod cron;
pub mod notify;
pub mod runner;
pub mod scheduler;
pub mod store;
