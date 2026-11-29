//! Window labels and targeted delivery.
//!
//! Labels are the identity the capability files (`capabilities/*.json`) and the
//! `api_request` route guard key on, so they live in one place. Events meant
//! for the main shell go through [`emit_main`] instead of a broadcast `emit`.
//!
//! Secondary windows must not receive events; deliver context via commands.
//! Tauri also hands a targeted event to any JS listener with the `Any` target,
//! so the notes and capture capabilities grant no `core:event` permission.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow};

pub const MAIN_WINDOW: &str = "main";
pub const NOTES_WINDOW: &str = "notes";
pub const CAPTURE_WINDOW: &str = "capture";

/// Whether an IPC caller is the main shell window.
pub fn is_main_window(label: &str) -> bool {
    label == MAIN_WINDOW
}

/// What a `CloseRequested` on a window does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloseAction {
    /// Keep the window (and the tray app) alive; only hide it.
    Hide,
    /// Let the close through: the app is quitting.
    Close,
}

/// Every window (main, notes, capture) hides on close while the app runs
/// (the tray owns the app lifetime); during Quit the close is let through so
/// the app can exit. The rule is the same for every label, so none is taken.
pub fn close_action(quitting: bool) -> CloseAction {
    if quitting {
        CloseAction::Close
    } else {
        CloseAction::Hide
    }
}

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

#[cfg(test)]
mod tests {
    use super::*;

    fn permissions(raw: &str) -> Vec<String> {
        let value: serde_json::Value = serde_json::from_str(raw).expect("capability JSON");
        value["permissions"]
            .as_array()
            .expect("permissions array")
            .iter()
            .map(|entry| entry.as_str().expect("string permission").to_string())
            .collect()
    }

    fn windows(raw: &str) -> Vec<String> {
        let value: serde_json::Value = serde_json::from_str(raw).expect("capability JSON");
        value["windows"]
            .as_array()
            .expect("windows array")
            .iter()
            .map(|entry| entry.as_str().expect("string label").to_string())
            .collect()
    }

    const NOTES: &str = include_str!("../capabilities/notes.json");
    const CAPTURE: &str = include_str!("../capabilities/capture.json");

    #[test]
    fn secondary_windows_have_no_event_permissions() {
        for (name, raw) in [("notes", NOTES), ("capture", CAPTURE)] {
            for permission in permissions(raw) {
                assert!(
                    !permission.starts_with("core:event") && permission != "core:default",
                    "{name} grants {permission}"
                );
            }
        }
    }

    #[test]
    fn secondary_windows_get_only_their_own_commands() {
        assert_eq!(windows(NOTES), vec![NOTES_WINDOW]);
        assert_eq!(windows(CAPTURE), vec![CAPTURE_WINDOW]);
        assert_eq!(
            permissions(NOTES),
            vec![
                "core:window:default",
                "allow-api-request",
                "allow-ui-ready",
                "allow-notes-window-open",
                "allow-notes-window-set-always-on-top",
                "allow-notes-window-hide",
                "allow-notes-window-take-context",
            ]
        );
        assert_eq!(
            permissions(CAPTURE),
            vec![
                "core:window:default",
                "allow-api-request",
                "allow-ui-ready",
                "allow-capture-window-hide",
            ]
        );
    }

    #[test]
    fn capture_settings_are_main_only() {
        const MAIN: &str = include_str!("../capabilities/main.json");
        let main = permissions(MAIN);
        for command in ["allow-capture-settings-get", "allow-capture-settings-set"] {
            assert!(main.contains(&command.to_string()), "main lacks {command}");
            assert!(!permissions(NOTES).contains(&command.to_string()));
            assert!(!permissions(CAPTURE).contains(&command.to_string()));
        }
        // The webviews never get the global-shortcut plugin API: Rust owns it.
        for raw in [MAIN, NOTES, CAPTURE] {
            assert!(!permissions(raw)
                .iter()
                .any(|permission| permission.starts_with("global-shortcut")));
        }
    }

    #[test]
    fn reminder_fallbacks_are_main_only() {
        const MAIN: &str = include_str!("../capabilities/main.json");
        let main = permissions(MAIN);
        for command in [
            "allow-reminders-fallbacks-get",
            "allow-reminders-fallback-dismiss",
            "allow-app-locale-set",
        ] {
            assert!(main.contains(&command.to_string()), "main lacks {command}");
            assert!(!permissions(NOTES).contains(&command.to_string()));
            assert!(!permissions(CAPTURE).contains(&command.to_string()));
        }
        // Secondary windows get no reminder or locale command at all.
        for raw in [NOTES, CAPTURE] {
            assert!(!permissions(raw).iter().any(
                |permission| permission.contains("reminders") || permission.contains("locale")
            ));
        }
    }

    #[test]
    fn only_the_main_label_is_the_main_window() {
        assert!(is_main_window("main"));
        for label in ["notes", "capture", "", "Main", "main "] {
            assert!(!is_main_window(label), "{label:?}");
        }
    }
}
