//! Window labels and targeted delivery.
//!
//! Labels are the identity the capability files (`capabilities/*.json`) and the
//! `api_request` route guard key on, so they live in one place. Events meant
//! for the main shell go through [`emit_main`] instead of a broadcast `emit`.
//!
//! Note: Tauri delivers a targeted event to every JS listener registered with
//! the `Any` target as well, so `emit_to` is routing, not an isolation
//! boundary. Secondary windows must not depend on main-only events.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow};

pub const MAIN_WINDOW: &str = "main";
pub const NOTES_WINDOW: &str = "notes";
pub const CAPTURE_WINDOW: &str = "capture";

/// The main shell window, if it exists.
pub fn main_window<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    app.get_webview_window(MAIN_WINDOW)
}

/// Emits `event` to the main window only. Delivery failures are logged at
/// debug level: a missing listener is normal during startup.
pub fn emit_main<R: Runtime, S: Serialize + Clone>(app: &AppHandle<R>, event: &str, payload: S) {
    if let Err(err) = app.emit_to(MAIN_WINDOW, event, payload) {
        log::debug!("cannot emit {event} to the main window: {err}");
    }
}
