//! Executable entry point of the AION Desktop shell.
//!
//! Kept intentionally empty: all shell logic (window, tray, pi processes, keychain…)
//! lives in the library crate so it can be tested and shared with Tauri's mobile entry point.

// Prevents an extra console window on Windows in release builds. DO NOT REMOVE.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
  aion_agents_desktop_lib::run();
}
