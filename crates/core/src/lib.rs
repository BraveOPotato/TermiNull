//! terminull-core: everything that is not UI.
//!
//! This crate has no knowledge of Tauri. The app crate (`src-tauri`) is a thin
//! adapter that exposes these APIs as IPC commands. Keep it that way: anything
//! testable without a window belongs here.

pub mod db;
pub mod error;
pub mod fonts;
pub mod fs;
pub mod ftp;
pub mod install_command;
pub mod keygen;
pub mod local_info;
pub mod session;
pub mod proxy;
pub mod secure;
pub mod ssh;
pub mod ssh_config;
pub mod sync;
pub mod transfer;

pub use error::{Error, Result};
