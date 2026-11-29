mod api;
mod autostart;
mod capture_window;
mod commands;
mod deep_link;
mod engine;
mod error;
mod jsonfile;
mod lifecycle;
mod notes_window;
mod reminders;
mod settings;
mod toast_setting;
mod tray;
mod watchdog;
mod windows;

use std::sync::Arc;

use tauri::{Manager, RunEvent, WindowEvent};

use engine::Supervisor;

pub fn run() {
    #[allow(unused_mut)]
    let mut autostart = tauri_plugin_autostart::Builder::new().args(["--autostart"]);
    #[cfg(target_os = "macos")]
    {
        autostart = autostart.macos_launcher(tauri_plugin_autostart::MacosLauncher::LaunchAgent);
    }

    let builder = tauri::Builder::default()
        // The single-instance plugin must be registered first. Its deep-link
        // feature forwards a second-instance URL to the deep-link plugin.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            tray::show_main_window(app);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        // Rust-only: the webviews get no global-shortcut permission. Nothing
        // is registered until the user enables quick capture in Settings.
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    capture_window::on_shortcut(app, shortcut, event.state());
                })
                .build(),
        )
        .plugin(autostart.build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            commands::shell_status,
            commands::ui_ready,
            commands::engine_start,
            commands::engine_pause,
            commands::engine_sync_all,
            commands::engine_providers,
            commands::engine_secrets,
            commands::engine_connection_auth,
            commands::autostart_set,
            commands::update_check,
            commands::update_install,
            commands::app_quit,
            commands::open_external,
            api::api_request,
            api::run_log_open,
            api::run_log_close,
            reminders::reminders_settings_get,
            reminders::reminders_settings_set,
            reminders::reminders_dismiss_digest,
            reminders::reminders_fallbacks_get,
            reminders::reminders_fallback_dismiss,
            reminders::ideas_test_notification,
            reminders::app_locale_set,
            deep_link::deep_link_take,
            notes_window::notes_window_open,
            notes_window::notes_window_take_context,
            notes_window::notes_window_set_always_on_top,
            notes_window::notes_window_hide,
            capture_window::capture_settings_get,
            capture_window::capture_settings_set,
            capture_window::capture_window_hide,
        ])
        .setup(|app| {
            let paths = engine::paths::AppPaths::resolve(app.handle())?;
            app.manage(lifecycle::SessionTracker::start(
                &paths.config_dir,
                &paths.log_dir,
            ));
            let settings = settings::SettingsStore::load(paths.config_dir.join("settings.json"))?;
            let data_dir = paths.config_dir.clone();
            let supervisor = Arc::new(Supervisor::new(
                app.handle().clone(),
                paths,
                settings.clone(),
            )?);
            let watchdog =
                watchdog::UiWatchdog::new(supervisor.config_dir().join("ipc-restart.flag"));
            app.manage(watchdog.clone());
            watchdog::spawn(app.handle().clone(), watchdog);
            app.manage(supervisor.clone());
            app.manage(api::RunLogState::default());
            app.manage(deep_link::DeepLinkState::default());
            app.manage(notes_window::NotesWindowState::default());
            // The notes window reads and writes its geometry and pin here.
            app.manage(settings.clone());
            app.manage(capture_window::CaptureHotkey::default());
            app.manage(capture_window::CaptureWindowState::default());
            capture_window::register_saved(app.handle());
            // Register the click handler before the first tick can show a toast.
            reminders::register_notification_actions(app.handle());
            app.manage(reminders::ReminderEngine::start(
                app.handle().clone(),
                supervisor.clone(),
                settings,
                data_dir,
            ));

            tray::create(app.handle(), supervisor.clone())?;
            if let Err(err) = deep_link::register(app.handle()) {
                log::warn!("deep-link setup failed: {err}");
            }

            // Autostart launches stay in the tray; a normal launch opens the
            // window so the user sees the shell.
            let autostart_launch = std::env::args().any(|arg| arg == "--autostart");
            if !autostart_launch {
                tray::show_main_window(app.handle());
            }

            let reconciler = supervisor.clone();
            tauri::async_runtime::spawn(async move {
                reconciler.run().await;
            });
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                let app = window.app_handle();
                let is_notes = window.label() == windows::NOTES_WINDOW;
                let is_secondary = is_notes || window.label() == windows::CAPTURE_WINDOW;
                if !is_secondary {
                    lifecycle::record(app, lifecycle::Event::CloseRequested, None);
                }
                let quitting = commands::supervisor(app).is_quitting();
                if windows::close_action(quitting) == windows::CloseAction::Hide {
                    api.prevent_close();
                    if is_notes {
                        notes_window::flush_geometry(app);
                    }
                    let _ = window.hide();
                }
            }
            // Quick capture behaves like a launcher: clicking elsewhere hides
            // it (the typed text stays in the page for the next press).
            WindowEvent::Focused(false) if window.label() == windows::CAPTURE_WINDOW => {
                capture_window::on_blur(window);
            }
            WindowEvent::Moved(_) | WindowEvent::Resized(_)
                if window.label() == windows::NOTES_WINDOW =>
            {
                notes_window::track_geometry(window);
            }
            _ => {}
        });

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building LV24 Brain desktop");
    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, code, .. } => {
            lifecycle::record(app_handle, lifecycle::Event::ExitRequested, code);
            // An explicit app.exit(code) (for example from the updater) is
            // allowed through. An OS-initiated quit is routed through the
            // graceful agent shutdown first.
            let supervisor = commands::supervisor(app_handle);
            if code.is_none() && !supervisor.is_quitting() {
                api.prevent_exit();
                commands::request_quit(app_handle.clone());
            }
        }
        RunEvent::Exit => lifecycle::record(app_handle, lifecycle::Event::Exit, None),
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => {
            tray::show_main_window(app_handle);
        }
        _ => {}
    });
}
