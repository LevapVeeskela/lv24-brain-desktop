/// Every app command an IPC caller may invoke. With an app manifest, Tauri
/// generates `allow-<command>` permissions and refuses any command that the
/// calling window's capability does not grant (audit #21). Commands of the
/// notes and capture windows are listed before they exist so their
/// capability files can reference them; a listed command without a handler
/// is simply never invoked.
const COMMANDS: &[&str] = &[
    "shell_status",
    "ui_ready",
    "engine_start",
    "engine_pause",
    "engine_sync_all",
    "engine_providers",
    "engine_secrets",
    "engine_connection_auth",
    "autostart_set",
    "update_check",
    "update_install",
    "app_quit",
    "open_external",
    "api_request",
    "run_log_open",
    "run_log_close",
    "reminders_settings_get",
    "reminders_settings_set",
    "reminders_dismiss_digest",
    // In-app reminder fallbacks (Task 22, audit #26), main window only.
    "reminders_fallbacks_get",
    "reminders_fallback_dismiss",
    "ideas_test_notification",
    // Main window UI language for the toast button titles.
    "app_locale_set",
    "deep_link_take",
    // Notes window (Task 18) and capture window (Task 21).
    "notes_window_open",
    "notes_window_set_always_on_top",
    "notes_window_hide",
    "notes_window_take_context",
    "capture_window_hide",
    // Quick-capture settings (Task 21), main window only.
    "capture_settings_get",
    "capture_settings_set",
];

fn main() {
    let attributes = tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS));
    tauri_build::try_build(attributes).expect("failed to run the Tauri build script");
}
