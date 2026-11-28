use std::sync::Arc;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Runtime};

use crate::engine::{EnginePhase, EngineStatus, Supervisor};
use crate::reminders::ReminderEngine;

const TRAY_ID: &str = "main";

pub fn create(app: &AppHandle, supervisor: Arc<Supervisor>) -> tauri::Result<()> {
    let status = supervisor.status();
    let menu = build_menu(app, &status, today_count(app))?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(tray_icon(&status))
        .tooltip(tooltip(&status))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main_window(app),
            "new-idea" => crate::reminders::open_new_idea(app),
            "notes" => {
                if let Err(err) = crate::notes_window::open(app, None) {
                    log::warn!("cannot open the notes window: {err}");
                }
            }
            "today" => crate::reminders::open_ideas(app, None),
            "restart" => {
                crate::lifecycle::record(app, crate::lifecycle::Event::TrayQuit, None);
                // Like Quit: save a still-debounced notes window move first.
                crate::notes_window::flush_geometry(app);
                app.restart();
            }
            "quit" => {
                crate::lifecycle::record(app, crate::lifecycle::Event::TrayQuit, None);
                crate::commands::request_quit(app.clone());
            }
            "sync" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let supervisor = crate::commands::supervisor(&app);
                    if let Err(err) = supervisor.sync_all().await {
                        crate::commands::report_error(&app, err.to_string());
                    }
                });
            }
            "pause" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let supervisor = crate::commands::supervisor(&app);
                    if let Err(err) = supervisor.pause().await {
                        crate::commands::report_error(&app, err.to_string());
                    }
                });
            }
            "resume" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let supervisor = crate::commands::supervisor(&app);
                    if let Err(err) = supervisor.resume().await {
                        crate::commands::report_error(&app, err.to_string());
                    }
                });
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// Rebuilds the menu and swaps the status icon. Called by the supervisor when
/// the engine state actually changes.
pub fn refresh(app: &AppHandle, status: &EngineStatus) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    match build_menu(app, status, today_count(app)) {
        Ok(menu) => {
            if let Err(err) = tray.set_menu(Some(menu)) {
                log::warn!("cannot update tray menu: {err}");
            }
        }
        Err(err) => log::warn!("cannot build tray menu: {err}"),
    }
    if let Err(err) = tray.set_icon(Some(tray_icon(status))) {
        log::warn!("cannot update tray icon: {err}");
    }
    if let Err(err) = tray.set_tooltip(Some(tooltip(status))) {
        log::warn!("cannot update tray tooltip: {err}");
    }
}

/// Refreshes only the "Today · N" item after the reminder scheduler fetches.
pub fn refresh_reminders(app: &AppHandle, count: u32) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    let status = crate::commands::supervisor(app).status();
    match build_menu(app, &status, count) {
        Ok(menu) => {
            if let Err(err) = tray.set_menu(Some(menu)) {
                log::warn!("cannot update tray menu: {err}");
            }
        }
        Err(err) => log::warn!("cannot build tray menu: {err}"),
    }
}

fn today_count(app: &AppHandle) -> u32 {
    app.try_state::<Arc<ReminderEngine>>()
        .map(|state| state.today_count())
        .unwrap_or(0)
}

pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = crate::windows::main_window(app) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn build_menu(
    app: &AppHandle,
    status: &EngineStatus,
    today_count: u32,
) -> tauri::Result<Menu<tauri::Wry>> {
    let status_item = MenuItem::with_id(app, "status", status_line(status), false, None::<&str>)?;
    let today = MenuItem::with_id(
        app,
        "today",
        format!("Today · {today_count}"),
        true,
        None::<&str>,
    )?;
    let new_idea = MenuItem::with_id(app, "new-idea", "New idea", true, None::<&str>)?;
    let notes = MenuItem::with_id(app, "notes", "Notes", true, None::<&str>)?;
    let reminder_separator = PredefinedMenuItem::separator(app)?;
    let sync = MenuItem::with_id(app, "sync", "Sync all", true, None::<&str>)?;
    let pause_id = if status.phase == EnginePhase::Paused {
        "resume"
    } else {
        "pause"
    };
    let pause_label = if status.phase == EnginePhase::Paused {
        "Resume sync"
    } else {
        "Pause sync"
    };
    let pause = MenuItem::with_id(app, pause_id, pause_label, true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let open = MenuItem::with_id(app, "open", "Open LV24 Brain", true, None::<&str>)?;
    let restart = MenuItem::with_id(app, "restart", "Restart app", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    Menu::with_items(
        app,
        &[
            &status_item,
            &today,
            &new_idea,
            &notes,
            &reminder_separator,
            &sync,
            &pause,
            &separator,
            &open,
            &restart,
            &quit,
        ],
    )
}

fn status_line(status: &EngineStatus) -> String {
    match status.phase {
        EnginePhase::Running => match status.pid {
            Some(pid) => format!("LV24 Brain: running (pid {pid})"),
            None => "LV24 Brain: running".to_string(),
        },
        EnginePhase::Starting => "LV24 Brain: starting…".to_string(),
        EnginePhase::Paused => "LV24 Brain: paused".to_string(),
        EnginePhase::Error => "LV24 Brain: needs attention".to_string(),
        EnginePhase::Stopped => "LV24 Brain: stopped".to_string(),
    }
}

fn tooltip(status: &EngineStatus) -> String {
    match status.phase {
        EnginePhase::Running => {
            let version = status.version.as_deref().unwrap_or("unknown");
            format!("LV24 Brain — running · engine {version}")
        }
        EnginePhase::Starting => "LV24 Brain — starting agent…".to_string(),
        EnginePhase::Paused => "LV24 Brain — sync paused".to_string(),
        EnginePhase::Error => "LV24 Brain — agent needs attention".to_string(),
        EnginePhase::Stopped => "LV24 Brain — agent stopped".to_string(),
    }
}

fn tray_icon(status: &EngineStatus) -> tauri::image::Image<'static> {
    let bytes: &'static [u8] = match status.phase {
        EnginePhase::Running => include_bytes!("../icons/tray-running.png"),
        EnginePhase::Starting => include_bytes!("../icons/tray-starting.png"),
        EnginePhase::Paused => include_bytes!("../icons/tray-paused.png"),
        EnginePhase::Error => include_bytes!("../icons/tray-error.png"),
        EnginePhase::Stopped => include_bytes!("../icons/tray-stopped.png"),
    };
    tauri::image::Image::from_bytes(bytes)
        .unwrap_or_else(|_| tauri::image::Image::new_owned(vec![0_u8; 32 * 32 * 4], 32, 32))
}
