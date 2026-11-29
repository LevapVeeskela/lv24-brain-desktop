//! The notes window: one lazily created instance with label `notes`.
//!
//! The window gets no `core:event` permission (see `windows.rs`), so the
//! context it should open with is not pushed as an event. Rust keeps it in
//! [`NotesWindowState`] and the window pulls it once with
//! `notes_window_take_context` on mount and whenever it regains focus.
//!
//! Window control (pin, hide) goes through the commands below because
//! `core:window:default` grants only read-only getters.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window,
};

use crate::error::{AppError, AppResult};
use crate::settings::{NotesGeometry, Settings, SettingsStore};
use crate::windows::NOTES_WINDOW;

/// Hash route of the notes shell in the same bundle as the main window.
pub const NOTES_URL: &str = "index.html#/notes";
pub const NOTES_TITLE: &str = "Notes · LV24 Brain";
/// Logical pixels.
pub const DEFAULT_SIZE: (f64, f64) = (420.0, 520.0);
/// Logical pixels.
pub const MIN_SIZE: (f64, f64) = (320.0, 360.0);
/// Logical pixels a saved window may stick out of the work area. Windows 10/11
/// report the outer position including the invisible resize border (about
/// 7-8 px), so a window snapped to an edge sits just outside the work area and
/// must not be moved on the next start.
pub const BORDER_TOLERANCE: f64 = 8.0;
pub const MAX_CONTEXT_LEN: usize = 200;
const MAX_ID_LEN: usize = 128;
/// Engine rule for project ids (`fsstore` `validProjectID`).
const MAX_PROJECT_ID_LEN: usize = 100;
const GEOMETRY_DEBOUNCE: Duration = Duration::from_millis(500);

/// Validates a notes context such as `idea:idea-2026-11-28-x-01J…`.
///
/// Allowed: `idea:<idea-…>`, `memo:<memo-…>`, `record:<kind>-<…>` and
/// `project:<id>`. Idea, memo and record ids are ASCII letters, digits, `-`
/// and `_`, at most 128 characters. Project ids follow the engine rule:
/// `[A-Za-z0-9._-]`, at most 100 bytes, no `..`. The whole value is at most
/// [`MAX_CONTEXT_LEN`]. Anything else is rejected so the value can never
/// smuggle a path or markup into the page.
pub fn validate_context(raw: &str) -> AppResult<String> {
    let invalid = || AppError::Message("invalid notes context".to_string());
    if raw.len() > MAX_CONTEXT_LEN {
        return Err(invalid());
    }
    let (kind, id) = raw.split_once(':').ok_or_else(invalid)?;
    let shaped = match kind {
        "idea" => is_record_id(id) && has_kind_prefix(id, "idea"),
        "memo" => is_record_id(id) && has_kind_prefix(id, "memo"),
        "record" => {
            is_record_id(id)
                && id
                    .split_once('-')
                    .is_some_and(|(kind, rest)| is_record_kind(kind) && !rest.is_empty())
        }
        "project" => is_project_id(id),
        _ => false,
    };
    if shaped {
        Ok(raw.to_string())
    } else {
        Err(invalid())
    }
}

fn is_record_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_ID_LEN && id.bytes().all(is_id_byte)
}

fn is_project_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_PROJECT_ID_LEN
        && !id.contains("..")
        && id.bytes().all(|byte| is_id_byte(byte) || byte == b'.')
}

fn is_id_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'
}

fn has_kind_prefix(id: &str, kind: &str) -> bool {
    id.strip_prefix(kind)
        .and_then(|rest| rest.strip_prefix('-'))
        .is_some_and(|rest| !rest.is_empty())
}

fn is_record_kind(kind: &str) -> bool {
    !kind.is_empty() && kind.bytes().all(|byte| byte.is_ascii_lowercase())
}

/// Pending context plus the geometry debounce of the notes window.
#[derive(Default)]
pub struct NotesWindowState {
    pending: Mutex<Option<String>>,
    geometry: GeometryDebounce,
}

impl NotesWindowState {
    fn set_pending(&self, context: String) {
        *self.pending.lock().unwrap() = Some(context);
    }

    /// Returns the pending context and clears it (take-once).
    pub fn take_pending(&self) -> Option<String> {
        self.pending.lock().unwrap().take()
    }
}

/// Debounces geometry writes: only the latest recorded value is saved once
/// the window stops moving for [`GEOMETRY_DEBOUNCE`].
#[derive(Default)]
pub struct GeometryDebounce {
    generation: AtomicU64,
    latest: Mutex<Option<NotesGeometry>>,
}

impl GeometryDebounce {
    /// Records a new value and returns its generation.
    pub fn record(&self, geometry: NotesGeometry) -> u64 {
        let mut latest = self.latest.lock().unwrap();
        *latest = Some(geometry);
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// The value recorded at `generation`, if nothing newer arrived since.
    pub fn settled(&self, generation: u64) -> Option<NotesGeometry> {
        let latest = self.latest.lock().unwrap();
        if self.generation.load(Ordering::SeqCst) == generation {
            *latest
        } else {
            None
        }
    }

    /// Takes the latest value now and cancels pending debounced writes.
    pub fn flush(&self) -> Option<NotesGeometry> {
        let mut latest = self.latest.lock().unwrap();
        self.generation.fetch_add(1, Ordering::SeqCst);
        latest.take()
    }
}

/// A monitor work area in physical pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MonitorArea {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

/// Fits saved geometry onto the monitor it overlaps most. Returns `None` when
/// it overlaps no connected monitor (for example the monitor was unplugged),
/// so the window opens centered at the default size instead.
pub fn clamp_geometry(saved: NotesGeometry, monitors: &[MonitorArea]) -> Option<NotesGeometry> {
    let monitor = monitors
        .iter()
        .map(|monitor| (overlap(saved, monitor), monitor))
        .filter(|(area, _)| *area > 0)
        .max_by_key(|(area, _)| *area)
        .map(|(_, monitor)| monitor)?;
    let width = fit(saved.width, MIN_SIZE.0, monitor.scale, monitor.width);
    let height = fit(saved.height, MIN_SIZE.1, monitor.scale, monitor.height);
    let border = (BORDER_TOLERANCE * monitor.scale).round() as i64;
    let span = |start: i32, available: u32, size: u32| {
        let min = i64::from(start) - border;
        let max = i64::from(start) + i64::from(available) - i64::from(size) + border;
        (min, max)
    };
    let (min_x, max_x) = span(monitor.x, monitor.width, width);
    let (_, max_y) = span(monitor.y, monitor.height, height);
    // No tolerance above the top edge: a window there would hide its title bar
    // (Windows reports no invisible border on top).
    let min_y = i64::from(monitor.y);
    Some(NotesGeometry {
        x: clamp_i64(saved.x, min_x, max_x),
        y: clamp_i64(saved.y, min_y, max_y),
        width,
        height,
    })
}

fn overlap(geometry: NotesGeometry, monitor: &MonitorArea) -> i64 {
    let span = |start: i32, len: u32, other_start: i32, other_len: u32| -> i64 {
        let end = i64::from(start) + i64::from(len);
        let other_end = i64::from(other_start) + i64::from(other_len);
        (end.min(other_end) - i64::from(start).max(i64::from(other_start))).max(0)
    };
    span(geometry.x, geometry.width, monitor.x, monitor.width)
        * span(geometry.y, geometry.height, monitor.y, monitor.height)
}

/// Grows `value` to the scaled logical minimum and shrinks it to the monitor.
fn fit(value: u32, logical_min: f64, scale: f64, available: u32) -> u32 {
    let min = (logical_min * scale).round() as u32;
    value.max(min).min(available)
}

fn clamp_i64(value: i32, min: i64, max: i64) -> i32 {
    let max = max.max(min);
    let clamped = i64::from(value).clamp(min, max);
    i32::try_from(clamped).unwrap_or(value)
}

/// What opening the window needs from the platform; faked in tests.
pub trait NotesHost {
    fn is_open(&self) -> bool;
    /// Creates the hidden window with its restored geometry and pin.
    fn create(&self) -> AppResult<()>;
    /// Show, unminimize and focus.
    fn reveal(&self) -> AppResult<()>;
}

/// Single-instance open. An invalid context is rejected before any window
/// work; `None` keeps whatever context is still pending.
pub fn open_with(
    host: &impl NotesHost,
    state: &NotesWindowState,
    context: Option<String>,
) -> AppResult<()> {
    if let Some(raw) = context {
        state.set_pending(validate_context(&raw)?);
    }
    if !host.is_open() {
        host.create()?;
    }
    host.reveal()
}

struct TauriHost<'a, R: Runtime> {
    app: &'a AppHandle<R>,
}

impl<R: Runtime> NotesHost for TauriHost<'_, R> {
    fn is_open(&self) -> bool {
        self.app.get_webview_window(NOTES_WINDOW).is_some()
    }

    fn create(&self) -> AppResult<()> {
        let settings = self
            .app
            .try_state::<SettingsStore>()
            .map(|store| store.get())
            .unwrap_or_default();
        build(self.app, &settings).map(|_| ())
    }

    fn reveal(&self) -> AppResult<()> {
        let window = notes_window(self.app)
            .ok_or_else(|| AppError::Message("the notes window is not open".to_string()))?;
        window.show()?;
        window.unminimize()?;
        window.set_focus()?;
        Ok(())
    }
}

fn notes_window<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    app.get_webview_window(NOTES_WINDOW)
}

fn build<R: Runtime>(app: &AppHandle<R>, settings: &Settings) -> AppResult<WebviewWindow<R>> {
    let window = WebviewWindowBuilder::new(app, NOTES_WINDOW, WebviewUrl::App(NOTES_URL.into()))
        .title(NOTES_TITLE)
        .inner_size(DEFAULT_SIZE.0, DEFAULT_SIZE.1)
        .min_inner_size(MIN_SIZE.0, MIN_SIZE.1)
        .resizable(true)
        .visible(false)
        .center()
        .always_on_top(settings.notes_always_on_top)
        .disable_drag_drop_handler()
        .build()?;
    if let Some(saved) = settings.notes_geometry {
        if let Some(geometry) = clamp_geometry(saved, &monitor_areas(&window)) {
            window.set_size(PhysicalSize::new(geometry.width, geometry.height))?;
            window.set_position(PhysicalPosition::new(geometry.x, geometry.y))?;
        }
    }
    Ok(window)
}

fn monitor_areas<R: Runtime>(window: &WebviewWindow<R>) -> Vec<MonitorArea> {
    window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| {
            let area = monitor.work_area();
            MonitorArea {
                x: area.position.x,
                y: area.position.y,
                width: area.size.width,
                height: area.size.height,
                scale: monitor.scale_factor(),
            }
        })
        .collect()
}

/// Opens (or reveals) the notes window. Used by the tray and the command.
pub fn open<R: Runtime>(app: &AppHandle<R>, context: Option<String>) -> AppResult<()> {
    let state = app.state::<NotesWindowState>();
    open_with(&TauriHost { app }, &state, context)
}

/// Hides the notes window and saves its last geometry right away.
pub fn hide<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    flush_geometry(app);
    if let Some(window) = notes_window(app) {
        window.hide()?;
    }
    Ok(())
}

/// Called on `Moved` / `Resized` of the notes window: records the geometry
/// and saves it once the window has been still for [`GEOMETRY_DEBOUNCE`].
pub fn track_geometry<R: Runtime>(window: &Window<R>) {
    if window.is_minimized().unwrap_or(false) || window.is_maximized().unwrap_or(false) {
        // Windows reports a minimized window at (-32000, -32000); a maximized
        // one would overwrite the normal placement the user expects back.
        return;
    }
    let (Ok(position), Ok(size)) = (window.outer_position(), window.inner_size()) else {
        return;
    };
    let geometry = NotesGeometry {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    };
    let app = window.app_handle().clone();
    let generation = app.state::<NotesWindowState>().geometry.record(geometry);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(GEOMETRY_DEBOUNCE).await;
        if let Some(geometry) = app.state::<NotesWindowState>().geometry.settled(generation) {
            save_geometry(&app, geometry);
        }
    });
}

/// Saves the latest recorded geometry now (on hide and close).
pub fn flush_geometry<R: Runtime>(app: &AppHandle<R>) {
    if let Some(geometry) = app.state::<NotesWindowState>().geometry.flush() {
        save_geometry(app, geometry);
    }
}

fn save_geometry<R: Runtime>(app: &AppHandle<R>, geometry: NotesGeometry) {
    if let Some(store) = app.try_state::<SettingsStore>() {
        if let Err(err) = store.set_notes_geometry(geometry) {
            log::warn!("cannot save the notes window geometry: {err}");
        }
    }
}

/// Opens the notes window, optionally with a context (`idea:<id>`, …).
/// Async on purpose: creating a webview from a synchronous command
/// deadlocks on Windows.
#[tauri::command]
pub async fn notes_window_open(app: AppHandle, context: Option<String>) -> Result<(), String> {
    open(&app, context).map_err(|err| err.to_string())
}

/// Returns the pending context once. Only the notes window may take it.
#[tauri::command]
pub fn notes_window_take_context(
    window: WebviewWindow,
    state: tauri::State<'_, NotesWindowState>,
) -> Option<String> {
    if window.label() != NOTES_WINDOW {
        return None;
    }
    state.take_pending()
}

/// Pins the notes window above other windows and remembers the choice.
#[tauri::command]
pub fn notes_window_set_always_on_top(app: AppHandle, on: bool) -> Result<bool, String> {
    let window = notes_window(&app).ok_or_else(|| "the notes window is not open".to_string())?;
    window
        .set_always_on_top(on)
        .map_err(|err| err.to_string())?;
    if let Some(store) = app.try_state::<SettingsStore>() {
        store
            .set_notes_always_on_top(on)
            .map_err(|err| err.to_string())?;
    }
    Ok(on)
}

#[tauri::command]
pub fn notes_window_hide(app: AppHandle) -> Result<(), String> {
    hide(&app).map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;
    use crate::windows::{close_action, CloseAction};

    #[derive(Default)]
    struct FakeHost {
        open: Cell<bool>,
        creates: Cell<u32>,
        reveals: Cell<u32>,
    }

    impl NotesHost for FakeHost {
        fn is_open(&self) -> bool {
            self.open.get()
        }

        fn create(&self) -> AppResult<()> {
            self.creates.set(self.creates.get() + 1);
            self.open.set(true);
            Ok(())
        }

        fn reveal(&self) -> AppResult<()> {
            self.reveals.set(self.reveals.get() + 1);
            Ok(())
        }
    }

    fn geometry(x: i32, y: i32, width: u32, height: u32) -> NotesGeometry {
        NotesGeometry {
            x,
            y,
            width,
            height,
        }
    }

    fn monitor(x: i32, y: i32, width: u32, height: u32) -> MonitorArea {
        MonitorArea {
            x,
            y,
            width,
            height,
            scale: 1.0,
        }
    }

    #[test]
    fn notes_window_single_instance() {
        let host = FakeHost::default();
        let state = NotesWindowState::default();
        open_with(&host, &state, None).unwrap();
        open_with(&host, &state, Some("idea:idea-2026-11-28-a-01".to_string())).unwrap();
        open_with(&host, &state, None).unwrap();
        assert_eq!(host.creates.get(), 1, "one window for every open");
        assert_eq!(host.reveals.get(), 3, "every open shows and focuses it");
    }

    #[test]
    fn notes_window_close_hides() {
        // Notes hides like the main shell; only Quit lets the close through.
        assert_eq!(close_action(false), CloseAction::Hide);
        assert_eq!(close_action(true), CloseAction::Close);
    }

    #[test]
    fn open_stores_the_context_for_one_take() {
        let host = FakeHost::default();
        let state = NotesWindowState::default();
        open_with(&host, &state, Some("idea:idea-2026-11-28-a-01".to_string())).unwrap();
        assert_eq!(
            state.take_pending().as_deref(),
            Some("idea:idea-2026-11-28-a-01")
        );
        assert_eq!(state.take_pending(), None, "take-once");
    }

    #[test]
    fn a_later_context_replaces_an_untaken_one_and_none_keeps_it() {
        let host = FakeHost::default();
        let state = NotesWindowState::default();
        open_with(&host, &state, Some("idea:idea-a".to_string())).unwrap();
        open_with(&host, &state, Some("record:note-2026-11-28-b".to_string())).unwrap();
        open_with(&host, &state, None).unwrap();
        assert_eq!(
            state.take_pending().as_deref(),
            Some("record:note-2026-11-28-b")
        );
        assert_eq!(state.take_pending(), None);
    }

    #[test]
    fn an_invalid_context_is_rejected_before_any_window_work() {
        let host = FakeHost::default();
        let state = NotesWindowState::default();
        open_with(&host, &state, Some("idea:idea-a".to_string())).unwrap();
        assert!(open_with(&host, &state, Some("idea:../../etc".to_string())).is_err());
        assert_eq!(host.reveals.get(), 1);
        assert_eq!(
            state.take_pending().as_deref(),
            Some("idea:idea-a"),
            "a rejected value does not clobber the pending one"
        );
    }

    #[test]
    fn context_validation_accepts_known_shapes() {
        for value in [
            "idea:idea-2026-11-28-notes-widget-01jdx0abcdefghijk",
            "idea:idea-a",
            "memo:memo-2026-11-28-x_y",
            "record:note-2026-11-28-a",
            "record:decision-01J",
            "project:lv24-brain",
            "project:lkk",
            "project:a.b",
            "project:lv24.by_site-2",
        ] {
            assert_eq!(validate_context(value).unwrap(), value, "{value}");
        }
    }

    #[test]
    fn context_validation_rejects_everything_else() {
        let long_id = format!("idea:idea-{}", "a".repeat(MAX_ID_LEN));
        let too_long = format!("project:{}", "a".repeat(MAX_CONTEXT_LEN));
        let long_project = format!("project:{}", "a".repeat(MAX_PROJECT_ID_LEN + 1));
        for value in [
            "",
            "idea",
            "idea:",
            "idea:idea-",
            "idea:memo-1",
            "idea:review",
            "memo:idea-1",
            "memo:memo-",
            "record:",
            "record:-x",
            "record:note",
            "record:Note-1",
            "project:",
            "task:idea-1",
            "IDEA:idea-1",
            " idea:idea-1",
            "idea:idea-1 ",
            "idea:idea-1:extra",
            "idea:idea-1/2",
            "idea:idea-../x",
            "idea:idea-1%2f",
            "idea:idea-1?x=1",
            "idea:idea-1#x",
            "idea:idea-1\n",
            "idea:idea-<script>",
            "idea:idea-ü",
            "project:a..b",
            "project:..",
            "project:a/b",
            "project:a b",
            "record:note-a.b",
            "idea:idea-a.b",
            long_id.as_str(),
            long_project.as_str(),
            too_long.as_str(),
        ] {
            assert!(validate_context(value).is_err(), "{value:?}");
        }
    }

    #[test]
    fn geometry_debounce_saves_only_the_latest_value() {
        let debounce = GeometryDebounce::default();
        let first = debounce.record(geometry(10, 10, 420, 520));
        let second = debounce.record(geometry(30, 40, 500, 600));
        assert_eq!(debounce.settled(first), None, "superseded");
        assert_eq!(debounce.settled(second), Some(geometry(30, 40, 500, 600)));
    }

    #[test]
    fn geometry_flush_takes_the_latest_and_cancels_pending_saves() {
        let debounce = GeometryDebounce::default();
        assert_eq!(debounce.flush(), None);
        let pending = debounce.record(geometry(1, 2, 420, 520));
        assert_eq!(debounce.flush(), Some(geometry(1, 2, 420, 520)));
        assert_eq!(debounce.settled(pending), None, "already saved");
        assert_eq!(debounce.flush(), None, "nothing new");
    }

    #[test]
    fn geometry_inside_a_monitor_is_kept() {
        let monitors = [monitor(0, 0, 1920, 1040), monitor(-1280, 0, 1280, 984)];
        let saved = geometry(100, 120, 420, 520);
        assert_eq!(clamp_geometry(saved, &monitors), Some(saved));
        let left = geometry(-1200, 30, 420, 520);
        assert_eq!(clamp_geometry(left, &monitors), Some(left));
    }

    #[test]
    fn geometry_on_a_missing_monitor_is_dropped() {
        let monitors = [monitor(0, 0, 1920, 1040)];
        assert_eq!(
            clamp_geometry(geometry(-1200, 30, 420, 520), &monitors),
            None
        );
        assert_eq!(
            clamp_geometry(geometry(5000, 30, 420, 520), &monitors),
            None
        );
        assert_eq!(clamp_geometry(geometry(10, 10, 420, 520), &[]), None);
    }

    #[test]
    fn geometry_partly_off_screen_is_pulled_back_and_shrunk_to_fit() {
        let monitors = [monitor(0, 0, 1920, 1040)];
        assert_eq!(
            clamp_geometry(geometry(1800, -20, 420, 520), &monitors),
            Some(geometry(1508, 0, 420, 520)),
            "pulled back to the border tolerance, the top edge without it"
        );
        assert_eq!(
            clamp_geometry(geometry(10, 10, 4000, 3000), &monitors),
            Some(geometry(8, 8, 1920, 1040))
        );
    }

    #[test]
    fn a_window_snapped_to_an_edge_is_not_moved() {
        // Windows reports the outer position with the ~7 px invisible border.
        let monitors = [monitor(0, 0, 1920, 1040)];
        let left_half = geometry(-7, 0, 974, 1047);
        let clamped = clamp_geometry(left_half, &monitors).unwrap();
        assert_eq!((clamped.x, clamped.y), (-7, 0));
        let right_half = geometry(953, 0, 974, 1040);
        assert_eq!(clamp_geometry(right_half, &monitors), Some(right_half));
        let bottom_right = geometry(1507, 527, 420, 520);
        assert_eq!(clamp_geometry(bottom_right, &monitors), Some(bottom_right));

        // At 150 % the tolerance scales to 12 physical px.
        let mut hidpi = monitor(0, 0, 2880, 1560);
        hidpi.scale = 1.5;
        let snapped = geometry(-11, 0, 900, 900);
        assert_eq!(clamp_geometry(snapped, &[hidpi]), Some(snapped));
        assert_eq!(
            clamp_geometry(geometry(-40, 0, 900, 900), &[hidpi]),
            Some(geometry(-12, 0, 900, 900))
        );
    }

    #[test]
    fn the_top_edge_gets_no_border_tolerance() {
        let monitors = [monitor(0, 40, 1920, 1000)];
        assert_eq!(
            clamp_geometry(geometry(100, 35, 420, 520), &monitors),
            Some(geometry(100, 40, 420, 520)),
            "never above the work area top"
        );
        // The bottom edge keeps the tolerance (invisible border below).
        assert_eq!(
            clamp_geometry(geometry(100, 527, 420, 520), &monitors),
            Some(geometry(100, 527, 420, 520))
        );
        assert_eq!(
            clamp_geometry(geometry(100, 600, 420, 520), &monitors),
            Some(geometry(100, 528, 420, 520))
        );
    }

    #[test]
    fn geometry_below_the_minimum_grows_to_the_scaled_minimum() {
        let mut hidpi = monitor(0, 0, 3840, 2100);
        hidpi.scale = 2.0;
        assert_eq!(
            clamp_geometry(geometry(100, 100, 10, 10), &[hidpi]),
            Some(geometry(100, 100, 640, 720))
        );
    }
}
