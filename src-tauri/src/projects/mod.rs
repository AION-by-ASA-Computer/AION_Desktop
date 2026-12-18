//! Projects: a named workspace whose folder is a REAL folder of the user, visible in Finder /
//! Explorer, shared by the chats of the project.
//!
//! Role in the system: the desktop port of the AION Agents projects (`vendor/aion-agent`,
//! `src/projects/`), with one deliberate difference (docs/architettura.md, § Progetti): the project
//! folder is not hidden in the app data. The user picks it (or accepts `~/Documents/AION/<name>`),
//! drops documents in it from Finder, and sees there what the agent writes, because the folder is
//! the working folder (`cwd`) of every chat of the project.
//!
//! What lives where:
//!
//! ```text
//! <project folder>/                         the user's files and the agent's output
//! <project folder>/.aion/project.json       {id, version}: recognises a moved / re-adopted folder
//! <project folder>/.aion/SOUL.md            project instructions (AION's context/SOUL.md)
//! <project folder>/.aion/derived/<hash>/    text extracted from a PDF (text.md + meta.json)
//! index.db `projects`                       name, description, slug, folder path, timestamps
//! index.db `conversations.project_id`       chats of the project (their pi files stay in sessions/)
//! ```
//!
//! There is no watcher: the folder is scanned when the project page opens and before every turn of
//! a project chat ([`active::write_active_project`]), which also queues the PDF extractions.
//!
//! Modules: [`disk`] (layout of the folder, scan, instructions), [`store`] (SQL), [`extraction`]
//! (background PDF → text queue), [`active`] (what the `aion-prompt` extension reads before a
//! turn), [`commands`] (Tauri glue, the `projects` port of `ui/src/data/projects.ts`).

pub mod active;
pub mod commands;
pub mod disk;
pub mod extraction;
pub mod store;
