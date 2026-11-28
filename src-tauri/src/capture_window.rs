//! Quick capture (K2): a configurable global shortcut that shows a small
//! frameless `capture` window with one input.
//!
//! Privacy rule: nothing is registered system-wide until the user turns the
//! hotkey on in Settings, and the window only ever appears after a press of
//! that hotkey. The window has no `core:event` permission (see `windows.rs`);
//! its only route is `POST /v1/ideas` through the `api_request` guard, and the
//! idea title never passes through Rust logs.
//!
//! A shortcut the OS refuses (another app owns it) reports `conflict` to the
//! Settings screen. At startup nothing is persisted: `captureEnabled` stays
//! on and the next start (or the next Apply) retries. On Apply the previous
//! shortcut is re-registered and stays active; only when that also fails is
//! the hotkey turned off.

use std::str::FromStr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::error::{AppError, AppResult};
use crate::settings::{CaptureSettings, SettingsStore, DEFAULT_CAPTURE_SHORTCUT};
use crate::windows::CAPTURE_WINDOW;

/// Hash route of the capture shell in the same bundle as the main window.
pub const CAPTURE_URL: &str = "index.html#/capture";
pub const CAPTURE_TITLE: &str = "Quick capture · LV24 Brain";
/// Logical pixels.
pub const CAPTURE_SIZE: (f64, f64) = (480.0, 64.0);
/// Longest accelerator string accepted from the Settings screen.
pub const MAX_SHORTCUT_LEN: usize = 64;

/// Why a shortcut cannot be used. The code is what the UI translates.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CaptureError {
    /// Empty or whitespace-only accelerator.
    Empty,
    /// Not a parsable accelerator (unknown key, two main keys, too long).
    Invalid,
    /// No Ctrl, Alt or Super: a bare or Shift-only key would swallow typing
    /// in every other app.
    Modifier,
    /// The OS refused the registration: another app (or the system) owns it.
    Conflict,
}

/// Parses and validates an accelerator such as `Ctrl+Alt+Space`.
pub fn parse_shortcut(raw: &str) -> Result<Shortcut, CaptureError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CaptureError::Empty);
    }
    if trimmed.len() > MAX_SHORTCUT_LEN || trimmed.chars().any(char::is_control) {
        return Err(CaptureError::Invalid);
    }
    let shortcut =
        Shortcut::from_str(&with_super_aliases(trimmed)).map_err(|_| CaptureError::Invalid)?;
    let required = Modifiers::CONTROL | Modifiers::ALT | Modifiers::SUPER;
    if !shortcut.mods.intersects(required) {
        return Err(CaptureError::Modifier);
    }
    Ok(shortcut)
}

/// The Windows key is `Super` to the parser; accept the names users type.
fn with_super_aliases(accelerator: &str) -> String {
    accelerator
        .split('+')
        .map(|token| match token.trim().to_ascii_uppercase().as_str() {
            "WIN" | "WINDOWS" | "META" => "Super",
            _ => token,
        })
        .collect::<Vec<_>>()
        .join("+")
}

/// The OS side of registration; faked in tests.
pub trait ShortcutRegistrar {
    /// Registers system-wide. `Err` means the OS (or another app) refused it.
    fn register(&self, shortcut: Shortcut) -> Result<(), String>;
    fn unregister(&self, shortcut: Shortcut);
}

/// What the Settings screen shows. `enabled` is true only while the shortcut
/// is actually registered.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureStatus {
    pub enabled: bool,
    pub shortcut: String,
    pub error: Option<CaptureError>,
}

/// The Settings request of `capture_settings_set`.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRequest {
    pub enabled: bool,
    pub shortcut: String,
}

/// The outcome of a validated request: what to persist and what to report.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Applied {
    pub settings: CaptureSettings,
    pub error: Option<CaptureError>,
}

/// The registered shortcut plus the last startup error.
///
/// Lock order: `apply_lock` serializes Settings changes and is held across
/// registrar calls; `inner` is only ever held briefly and never across a
/// registrar call. Plugin 2.4.1 blocks `register`/`unregister` until the main
/// thread answers, and the main thread's hotkey handler reads `inner` through
/// [`CaptureHotkey::is_active`], so holding `inner` there would deadlock.
#[derive(Default)]
pub struct CaptureHotkey {
    apply_lock: Mutex<()>,
    inner: Mutex<HotkeyInner>,
}

#[derive(Default)]
struct HotkeyInner {
    active: Option<Shortcut>,
    last_error: Option<CaptureError>,
    /// The last accelerator that parsed; kept when the hotkey is turned off
    /// while the Settings field holds a rejected value.
    last_valid: Option<String>,
}

impl CaptureHotkey {
    /// Registers the saved shortcut on app start, only when it is enabled.
    /// Returns the settings to persist when the saved value can never work
    /// (it does not parse): the hotkey is then turned off. A refused
    /// registration persists nothing: the setting stays on, the status
    /// reports `Conflict`, and the next start or Apply retries.
    pub fn start(
        &self,
        registrar: &impl ShortcutRegistrar,
        saved: &CaptureSettings,
    ) -> Option<CaptureSettings> {
        if parse_shortcut(&saved.shortcut).is_ok() {
            self.inner.lock().unwrap().last_valid = Some(saved.shortcut.trim().to_string());
        }
        if !saved.enabled {
            return None;
        }
        let request = CaptureRequest {
            enabled: true,
            shortcut: saved.shortcut.clone(),
        };
        match self.apply(registrar, &request) {
            Ok(applied) if applied.error == Some(CaptureError::Conflict) => None,
            Ok(applied) => (applied.settings != *saved).then_some(applied.settings),
            Err(error) => {
                self.inner.lock().unwrap().last_error = Some(error);
                Some(CaptureSettings {
                    enabled: false,
                    shortcut: saved.shortcut.clone(),
                })
            }
        }
    }

    /// Validates the request, unregisters the old shortcut and registers the
    /// new one. An invalid accelerator changes nothing (`Err`) unless the
    /// request turns the hotkey off: that always unregisters and keeps the
    /// last valid accelerator. A refused registration reports
    /// `Applied::error = Conflict` and re-registers the previous shortcut,
    /// which stays active and persisted; when there was none, or restoring it
    /// fails too, the hotkey is off.
    pub fn apply(
        &self,
        registrar: &impl ShortcutRegistrar,
        request: &CaptureRequest,
    ) -> Result<Applied, CaptureError> {
        let _serial = self.apply_lock.lock().unwrap();
        if !request.enabled {
            return Ok(self.disable(registrar, request));
        }
        let shortcut = parse_shortcut(&request.shortcut)?;
        let text = request.shortcut.trim().to_string();
        let enabled = |text: String| Applied {
            settings: CaptureSettings {
                enabled: true,
                shortcut: text,
            },
            error: None,
        };
        let (previous, previous_text) = {
            let mut inner = self.inner.lock().unwrap();
            inner.last_error = None;
            let previous_text = inner.last_valid.replace(text.clone());
            if inner.active == Some(shortcut) {
                return Ok(enabled(text));
            }
            // The old shortcut stops counting before it is unregistered, so a
            // press racing this change is ignored instead of blocking.
            (inner.active.take(), previous_text)
        };
        if let Some(old) = previous {
            registrar.unregister(old);
        }
        if let Err(err) = registrar.register(shortcut) {
            log::warn!("cannot register the quick-capture shortcut: {err}");
            return Ok(self.restore(registrar, previous.zip(previous_text), text));
        }
        self.inner.lock().unwrap().active = Some(shortcut);
        Ok(enabled(text))
    }

    /// After a refused registration: re-registers the previous shortcut so it
    /// keeps working. Without one, or when it is refused too, the hotkey is
    /// off and keeps the requested text for the Settings field.
    fn restore(
        &self,
        registrar: &impl ShortcutRegistrar,
        previous: Option<(Shortcut, String)>,
        requested: String,
    ) -> Applied {
        let restored = previous.filter(|(old, _)| match registrar.register(*old) {
            Ok(()) => true,
            Err(err) => {
                log::warn!("cannot restore the previous quick-capture shortcut: {err}");
                false
            }
        });
        let mut inner = self.inner.lock().unwrap();
        inner.last_error = Some(CaptureError::Conflict);
        let settings = match restored {
            Some((old, old_text)) => {
                inner.active = Some(old);
                inner.last_valid = Some(old_text.clone());
                CaptureSettings {
                    enabled: true,
                    shortcut: old_text,
                }
            }
            None => CaptureSettings {
                enabled: false,
                shortcut: requested,
            },
        };
        Applied {
            settings,
            error: Some(CaptureError::Conflict),
        }
    }

    /// Turning the hotkey off never requires a valid accelerator.
    fn disable(&self, registrar: &impl ShortcutRegistrar, request: &CaptureRequest) -> Applied {
        let valid = parse_shortcut(&request.shortcut)
            .is_ok()
            .then(|| request.shortcut.trim().to_string());
        let (previous, shortcut) = {
            let mut inner = self.inner.lock().unwrap();
            inner.last_error = None;
            if let Some(text) = valid {
                inner.last_valid = Some(text);
            }
            let shortcut = inner
                .last_valid
                .clone()
                .unwrap_or_else(|| DEFAULT_CAPTURE_SHORTCUT.to_string());
            (inner.active.take(), shortcut)
        };
        if let Some(old) = previous {
            registrar.unregister(old);
        }
        Applied {
            settings: CaptureSettings {
                enabled: false,
                shortcut,
            },
            error: None,
        }
    }

    /// True when `shortcut` is the registered capture hotkey.
    pub fn is_active(&self, shortcut: &Shortcut) -> bool {
        self.inner.lock().unwrap().active.as_ref() == Some(shortcut)
    }

    pub fn status(&self, saved: &CaptureSettings) -> CaptureStatus {
        let inner = self.inner.lock().unwrap();
        CaptureStatus {
            enabled: saved.enabled && inner.active.is_some(),
            shortcut: saved.shortcut.clone(),
            error: inner.last_error,
        }
    }
}

/// A monitor work area in physical pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WorkArea {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Top-left position that centers a `width`×`height` window in `area`. A
/// window larger than the area is pinned to its top-left corner.
pub fn center_in(area: WorkArea, width: u32, height: u32) -> (i32, i32) {
    let offset = |available: u32, size: u32| -> i32 {
        i32::try_from(available.saturating_sub(size) / 2).unwrap_or(0)
    };
    (
        area.x.saturating_add(offset(area.width, width)),
        area.y.saturating_add(offset(area.height, height)),
    )
}

/// WebView2 can blur a window right after it is shown and focused.
pub const BLUR_GRACE: Duration = Duration::from_millis(250);

/// Whether a `Focused(false)` should hide the capture window: not within
/// [`BLUR_GRACE`] of the last reveal (the show/focus handoff can blur it).
pub fn blur_hides(revealed_at: Option<Instant>, now: Instant) -> bool {
    revealed_at.is_none_or(|shown| now.saturating_duration_since(shown) >= BLUR_GRACE)
}

/// When the capture window was last revealed; read by the blur handler.
#[derive(Default)]
pub struct CaptureWindowState {
    revealed_at: Mutex<Option<Instant>>,
}

impl CaptureWindowState {
    fn mark_revealed(&self) {
        *self.revealed_at.lock().unwrap() = Some(Instant::now());
    }

    fn blur_hides(&self) -> bool {
        blur_hides(*self.revealed_at.lock().unwrap(), Instant::now())
    }
}

/// What showing the window needs from the platform; faked in tests.
pub trait CaptureHost {
    fn is_open(&self) -> bool;
    /// Creates the hidden window.
    fn create(&self) -> AppResult<()>;
    /// Centers it on the active monitor, shows and focuses it.
    fn reveal(&self) -> AppResult<()>;
}

/// Single-instance show.
pub fn show_with(host: &impl CaptureHost) -> AppResult<()> {
    if !host.is_open() {
        host.create()?;
    }
    host.reveal()
}

struct TauriHost<'a, R: Runtime> {
    app: &'a AppHandle<R>,
}

impl<R: Runtime> CaptureHost for TauriHost<'_, R> {
    fn is_open(&self) -> bool {
        capture_window(self.app).is_some()
    }

    fn create(&self) -> AppResult<()> {
        build(self.app).map(|_| ())
    }

    fn reveal(&self) -> AppResult<()> {
        let window = capture_window(self.app)
            .ok_or_else(|| AppError::Message("the capture window is not open".to_string()))?;
        center_on_active_monitor(self.app, &window);
        if let Some(state) = self.app.try_state::<CaptureWindowState>() {
            state.mark_revealed();
        }
        window.show()?;
        window.unminimize()?;
        window.set_focus()?;
        Ok(())
    }
}

fn capture_window<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    app.get_webview_window(CAPTURE_WINDOW)
}

fn build<R: Runtime>(app: &AppHandle<R>) -> AppResult<WebviewWindow<R>> {
    let window =
        WebviewWindowBuilder::new(app, CAPTURE_WINDOW, WebviewUrl::App(CAPTURE_URL.into()))
            .title(CAPTURE_TITLE)
            .inner_size(CAPTURE_SIZE.0, CAPTURE_SIZE.1)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible(false)
            .center()
            .disable_drag_drop_handler()
            .build()?;
    Ok(window)
}

/// Centers the window on the monitor under the cursor (the one the user is
/// working on), falling back to the window's current or the primary monitor.
fn center_on_active_monitor<R: Runtime>(app: &AppHandle<R>, window: &WebviewWindow<R>) {
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|point| app.monitor_from_point(point.x, point.y).ok().flatten())
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return;
    };
    let work = monitor.work_area();
    let area = WorkArea {
        x: work.position.x,
        y: work.position.y,
        width: work.size.width,
        height: work.size.height,
    };
    // Size the window for this monitor's scale before measuring it.
    let scale = monitor.scale_factor();
    let size = PhysicalSize::new(
        (CAPTURE_SIZE.0 * scale).round() as u32,
        (CAPTURE_SIZE.1 * scale).round() as u32,
    );
    let _ = window.set_size(size);
    let outer = window.outer_size().unwrap_or(size);
    let (x, y) = center_in(area, outer.width, outer.height);
    let _ = window.set_position(PhysicalPosition::new(x, y));
}

/// Shows (or creates) the capture window. Called by the hotkey handler.
pub fn show<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    show_with(&TauriHost { app })
}

pub fn hide<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    if let Some(window) = capture_window(app) {
        window.hide()?;
    }
    Ok(())
}

/// `Focused(false)` of the capture window: hide it like a launcher, except
/// during the focus handoff right after a reveal.
pub fn on_blur<R: Runtime>(window: &tauri::Window<R>) {
    let hides = window
        .try_state::<CaptureWindowState>()
        .is_none_or(|state| state.blur_hides());
    if hides {
        let _ = window.hide();
    }
}

/// The plugin handler: only a press of the registered capture hotkey shows
/// the window.
pub fn on_shortcut<R: Runtime>(app: &AppHandle<R>, shortcut: &Shortcut, state: ShortcutState) {
    if state != ShortcutState::Pressed {
        return;
    }
    let active = app
        .try_state::<CaptureHotkey>()
        .is_some_and(|hotkey| hotkey.is_active(shortcut));
    if active {
        if let Err(err) = show(app) {
            log::warn!("cannot show the capture window: {err}");
        }
    }
}

struct PluginRegistrar<'a, R: Runtime> {
    app: &'a AppHandle<R>,
}

impl<R: Runtime> ShortcutRegistrar for PluginRegistrar<'_, R> {
    fn register(&self, shortcut: Shortcut) -> Result<(), String> {
        self.app
            .global_shortcut()
            .register(shortcut)
            .map_err(|err| err.to_string())
    }

    fn unregister(&self, shortcut: Shortcut) {
        if let Err(err) = self.app.global_shortcut().unregister(shortcut) {
            log::warn!("cannot unregister the quick-capture shortcut: {err}");
        }
    }
}

/// App start: registers the saved hotkey only when it is enabled.
pub fn register_saved<R: Runtime>(app: &AppHandle<R>) {
    let (Some(hotkey), Some(store)) = (
        app.try_state::<CaptureHotkey>(),
        app.try_state::<SettingsStore>(),
    ) else {
        return;
    };
    let saved = store.get().capture;
    if let Some(next) = hotkey.start(&PluginRegistrar { app }, &saved) {
        if let Err(err) = store.set_capture(next) {
            log::warn!("cannot save the quick-capture settings: {err}");
        }
    }
}

fn current_status<R: Runtime>(app: &AppHandle<R>) -> CaptureStatus {
    let saved = app
        .try_state::<SettingsStore>()
        .map(|store| store.get().capture)
        .unwrap_or_default();
    match app.try_state::<CaptureHotkey>() {
        Some(hotkey) => hotkey.status(&saved),
        None => CaptureStatus {
            enabled: false,
            shortcut: saved.shortcut,
            error: None,
        },
    }
}

#[tauri::command]
pub fn capture_settings_get(app: AppHandle) -> CaptureStatus {
    current_status(&app)
}

/// Validates the accelerator, re-registers and persists. A rejected or
/// refused shortcut comes back as `error` with the hotkey off.
#[tauri::command]
pub async fn capture_settings_set(
    app: AppHandle,
    settings: CaptureRequest,
) -> Result<CaptureStatus, String> {
    let hotkey = app.state::<CaptureHotkey>();
    let applied = match hotkey.apply(&PluginRegistrar { app: &app }, &settings) {
        Ok(applied) => applied,
        Err(error) => {
            let mut status = current_status(&app);
            status.error = Some(error);
            return Ok(status);
        }
    };
    if let Some(store) = app.try_state::<SettingsStore>() {
        store
            .set_capture(applied.settings.clone())
            .map_err(|err| err.to_string())?;
    }
    Ok(CaptureStatus {
        enabled: applied.settings.enabled,
        shortcut: applied.settings.shortcut,
        error: applied.error,
    })
}

#[tauri::command]
pub fn capture_window_hide(app: AppHandle) -> Result<(), String> {
    hide(&app).map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};

    use super::*;
    use crate::windows::{close_action, CloseAction};

    #[derive(Default)]
    struct FakeRegistrar {
        taken: RefCell<Vec<Shortcut>>,
        registered: RefCell<Vec<Shortcut>>,
        unregistered: RefCell<Vec<Shortcut>>,
    }

    impl FakeRegistrar {
        fn owned_by_another_app(shortcut: &str) -> Self {
            let registrar = Self::default();
            registrar
                .taken
                .borrow_mut()
                .push(Shortcut::from_str(shortcut).unwrap());
            registrar
        }
    }

    impl ShortcutRegistrar for FakeRegistrar {
        fn register(&self, shortcut: Shortcut) -> Result<(), String> {
            if self.taken.borrow().contains(&shortcut) {
                return Err("HotKey already registered".to_string());
            }
            self.registered.borrow_mut().push(shortcut);
            Ok(())
        }

        fn unregister(&self, shortcut: Shortcut) {
            self.registered
                .borrow_mut()
                .retain(|item| *item != shortcut);
            self.unregistered.borrow_mut().push(shortcut);
        }
    }

    #[derive(Default)]
    struct FakeHost {
        open: Cell<bool>,
        creates: Cell<u32>,
        reveals: Cell<u32>,
    }

    impl CaptureHost for FakeHost {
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

    fn request(enabled: bool, shortcut: &str) -> CaptureRequest {
        CaptureRequest {
            enabled,
            shortcut: shortcut.to_string(),
        }
    }

    fn saved(enabled: bool, shortcut: &str) -> CaptureSettings {
        CaptureSettings {
            enabled,
            shortcut: shortcut.to_string(),
        }
    }

    #[test]
    fn shortcut_validation_rejects_empty_and_conflict() {
        assert_eq!(parse_shortcut(""), Err(CaptureError::Empty));
        assert_eq!(parse_shortcut("   "), Err(CaptureError::Empty));

        let hotkey = CaptureHotkey::default();
        let registrar = FakeRegistrar::default();
        assert_eq!(
            hotkey.apply(&registrar, &request(true, " ")),
            Err(CaptureError::Empty)
        );
        assert!(
            registrar.registered.borrow().is_empty(),
            "nothing registered"
        );

        let registrar = FakeRegistrar::owned_by_another_app("Ctrl+Alt+Space");
        let applied = hotkey
            .apply(&registrar, &request(true, "Ctrl+Alt+Space"))
            .unwrap();
        assert_eq!(applied.error, Some(CaptureError::Conflict));
        assert_eq!(
            applied.settings,
            saved(false, "Ctrl+Alt+Space"),
            "stays off"
        );
        assert!(!hotkey.is_active(&Shortcut::from_str("Ctrl+Alt+Space").unwrap()));
        assert_eq!(
            hotkey.status(&applied.settings).error,
            Some(CaptureError::Conflict)
        );
        assert!(!hotkey.status(&applied.settings).enabled);
    }

    #[test]
    fn accelerators_parse_case_and_space_insensitively() {
        let expected = Shortcut::from_str("Ctrl+Alt+Space").unwrap();
        for raw in [
            "Ctrl+Alt+Space",
            "ctrl+alt+space",
            " Control + Alt + Space ",
            "CTRL+ALT+SPACE",
        ] {
            assert_eq!(parse_shortcut(raw), Ok(expected), "{raw:?}");
        }
        assert_eq!(
            parse_shortcut("Win+Alt+N"),
            Ok(Shortcut::from_str("Super+Alt+N").unwrap())
        );
        assert_eq!(
            parse_shortcut("meta+shift+n"),
            Ok(Shortcut::from_str("Super+Shift+N").unwrap())
        );
        for raw in [
            "Ctrl+Shift+K",
            "Alt+F2",
            "Super+N",
            "CmdOrCtrl+Shift+I",
            "Ctrl+1",
        ] {
            assert!(parse_shortcut(raw).is_ok(), "{raw:?}");
        }
    }

    #[test]
    fn accelerators_without_ctrl_alt_or_super_are_rejected() {
        for raw in ["A", "Space", "Shift+K", "F5", "Shift+Space"] {
            assert_eq!(parse_shortcut(raw), Err(CaptureError::Modifier), "{raw:?}");
        }
    }

    #[test]
    fn malformed_accelerators_are_invalid() {
        let long = format!("Ctrl+{}", "A".repeat(MAX_SHORTCUT_LEN));
        for raw in [
            "Ctrl+",
            "+Space",
            "Ctrl++Space",
            "Ctrl+Alt",
            "Ctrl+Alt+Nope",
            "Ctrl+K+L",
            "Ctrl+Space+Alt",
            "Ctrl+\nSpace",
            long.as_str(),
        ] {
            assert_eq!(parse_shortcut(raw), Err(CaptureError::Invalid), "{raw:?}");
        }
    }

    #[test]
    fn enabling_registers_and_changing_reregisters() {
        let hotkey = CaptureHotkey::default();
        let registrar = FakeRegistrar::default();
        let first = hotkey
            .apply(&registrar, &request(true, " Ctrl+Alt+Space "))
            .unwrap();
        assert_eq!(first.settings, saved(true, "Ctrl+Alt+Space"), "trimmed");
        assert_eq!(first.error, None);
        let space = Shortcut::from_str("Ctrl+Alt+Space").unwrap();
        assert!(hotkey.is_active(&space));

        // The same shortcut again is a no-op, not an "already registered".
        hotkey
            .apply(&registrar, &request(true, "ctrl+alt+space"))
            .unwrap();
        assert_eq!(registrar.registered.borrow().len(), 1);

        hotkey
            .apply(&registrar, &request(true, "Ctrl+Shift+K"))
            .unwrap();
        let k = Shortcut::from_str("Ctrl+Shift+K").unwrap();
        assert_eq!(*registrar.unregistered.borrow(), vec![space]);
        assert_eq!(*registrar.registered.borrow(), vec![k]);
        assert!(hotkey.is_active(&k));
        assert!(!hotkey.is_active(&space));
    }

    #[test]
    fn disabling_unregisters() {
        let hotkey = CaptureHotkey::default();
        let registrar = FakeRegistrar::default();
        hotkey
            .apply(&registrar, &request(true, "Ctrl+Alt+Space"))
            .unwrap();
        let applied = hotkey
            .apply(&registrar, &request(false, "Ctrl+Alt+Space"))
            .unwrap();
        assert_eq!(applied.settings, saved(false, "Ctrl+Alt+Space"));
        assert!(registrar.registered.borrow().is_empty());
        assert!(!hotkey.status(&applied.settings).enabled);
    }

    #[test]
    fn an_invalid_request_keeps_the_registered_shortcut() {
        let hotkey = CaptureHotkey::default();
        let registrar = FakeRegistrar::default();
        hotkey
            .apply(&registrar, &request(true, "Ctrl+Alt+Space"))
            .unwrap();
        assert_eq!(
            hotkey.apply(&registrar, &request(true, "Shift+K")),
            Err(CaptureError::Modifier)
        );
        assert!(hotkey.is_active(&Shortcut::from_str("Ctrl+Alt+Space").unwrap()));
        assert!(registrar.unregistered.borrow().is_empty());
    }

    #[test]
    fn a_conflict_on_apply_restores_the_previous_shortcut() {
        let hotkey = CaptureHotkey::default();
        let registrar = FakeRegistrar::owned_by_another_app("Ctrl+Shift+K");
        hotkey
            .apply(&registrar, &request(true, "Ctrl+Alt+Space"))
            .unwrap();
        let applied = hotkey
            .apply(&registrar, &request(true, "Ctrl+Shift+K"))
            .unwrap();
        assert_eq!(applied.error, Some(CaptureError::Conflict));
        assert_eq!(
            applied.settings,
            saved(true, "Ctrl+Alt+Space"),
            "the old shortcut stays saved"
        );
        let space = Shortcut::from_str("Ctrl+Alt+Space").unwrap();
        assert_eq!(*registrar.registered.borrow(), vec![space], "re-registered");
        assert!(hotkey.is_active(&space));
        let status = hotkey.status(&applied.settings);
        assert!(status.enabled);
        assert_eq!(status.error, Some(CaptureError::Conflict));

        // Turning off afterwards unregisters the restored shortcut.
        let off = hotkey
            .apply(&registrar, &request(false, "Ctrl+Shift+K"))
            .unwrap();
        assert_eq!(off.settings, saved(false, "Ctrl+Shift+K"));
        assert!(registrar.registered.borrow().is_empty());
    }

    #[test]
    fn a_conflict_on_apply_turns_off_when_the_old_shortcut_cannot_come_back() {
        let hotkey = CaptureHotkey::default();
        let registrar = FakeRegistrar::owned_by_another_app("Ctrl+Shift+K");
        hotkey
            .apply(&registrar, &request(true, "Ctrl+Alt+Space"))
            .unwrap();
        // Another app grabs the old shortcut while it is briefly unregistered.
        registrar
            .taken
            .borrow_mut()
            .push(Shortcut::from_str("Ctrl+Alt+Space").unwrap());
        let applied = hotkey
            .apply(&registrar, &request(true, "Ctrl+Shift+K"))
            .unwrap();
        assert_eq!(applied.error, Some(CaptureError::Conflict));
        assert_eq!(applied.settings, saved(false, "Ctrl+Shift+K"));
        assert!(registrar.registered.borrow().is_empty());
        assert!(!hotkey.status(&applied.settings).enabled);
    }

    #[test]
    fn start_registers_only_when_enabled() {
        let hotkey = CaptureHotkey::default();
        let registrar = FakeRegistrar::default();
        assert_eq!(
            hotkey.start(&registrar, &saved(false, "Ctrl+Alt+Space")),
            None
        );
        assert!(registrar.registered.borrow().is_empty(), "off by default");

        assert_eq!(
            hotkey.start(&registrar, &saved(true, "Ctrl+Alt+Space")),
            None
        );
        assert_eq!(registrar.registered.borrow().len(), 1);
        assert!(hotkey.status(&saved(true, "Ctrl+Alt+Space")).enabled);
    }

    #[test]
    fn start_keeps_a_refused_saved_shortcut_on_and_persists_nothing() {
        let hotkey = CaptureHotkey::default();
        let busy = FakeRegistrar::owned_by_another_app("Ctrl+Alt+Space");
        let next = hotkey.start(&busy, &saved(true, "Ctrl+Alt+Space"));
        assert_eq!(next, None, "nothing persisted");
        let status = hotkey.status(&saved(true, "Ctrl+Alt+Space"));
        assert_eq!(status.error, Some(CaptureError::Conflict));
        assert!(!status.enabled, "not registered");

        // The user applies again once the other app let go: it registers.
        let free = FakeRegistrar::default();
        let applied = hotkey
            .apply(&free, &request(true, "Ctrl+Alt+Space"))
            .unwrap();
        assert_eq!(applied.error, None);
        assert_eq!(free.registered.borrow().len(), 1);
        assert!(hotkey.status(&applied.settings).enabled);

        // The next start retries as well.
        let restarted = CaptureHotkey::default();
        assert_eq!(restarted.start(&free, &saved(true, "Ctrl+Alt+Space")), None);
        assert!(restarted.status(&saved(true, "Ctrl+Alt+Space")).enabled);
    }

    #[test]
    fn start_turns_an_unparsable_saved_shortcut_off() {
        let hotkey = CaptureHotkey::default();
        let next = hotkey.start(&FakeRegistrar::default(), &saved(true, "Nope"));
        assert_eq!(next, Some(saved(false, "Nope")));
        assert_eq!(
            hotkey.status(&saved(false, "Nope")).error,
            Some(CaptureError::Invalid)
        );
    }

    #[test]
    fn a_successful_apply_clears_the_previous_error() {
        let hotkey = CaptureHotkey::default();
        let busy = FakeRegistrar::owned_by_another_app("Ctrl+Alt+Space");
        hotkey.start(&busy, &saved(true, "Ctrl+Alt+Space"));
        hotkey
            .apply(&FakeRegistrar::default(), &request(true, "Ctrl+Shift+K"))
            .unwrap();
        assert_eq!(hotkey.status(&saved(true, "Ctrl+Shift+K")).error, None);
    }

    /// Mimics plugin 2.4.1: `register` blocks until the "main thread" (here
    /// a second thread) answers, and that thread may be dispatching a press of
    /// the old shortcut, which calls `is_active`.
    struct MainThreadRegistrar {
        hotkey: std::sync::Arc<CaptureHotkey>,
        probe: Shortcut,
    }

    impl MainThreadRegistrar {
        fn press_on_main_thread(&self) {
            let hotkey = self.hotkey.clone();
            let probe = self.probe;
            std::thread::spawn(move || hotkey.is_active(&probe))
                .join()
                .unwrap();
        }
    }

    impl ShortcutRegistrar for MainThreadRegistrar {
        fn register(&self, _shortcut: Shortcut) -> Result<(), String> {
            self.press_on_main_thread();
            Ok(())
        }

        fn unregister(&self, _shortcut: Shortcut) {
            self.press_on_main_thread();
        }
    }

    #[test]
    fn a_hotkey_press_during_reregistration_does_not_deadlock() {
        use std::sync::{mpsc, Arc};
        use std::time::Duration;

        let hotkey = Arc::new(CaptureHotkey::default());
        let registrar = MainThreadRegistrar {
            hotkey: hotkey.clone(),
            probe: Shortcut::from_str("Ctrl+Alt+Space").unwrap(),
        };
        let (done, finished) = mpsc::channel();
        let worker = hotkey.clone();
        std::thread::spawn(move || {
            worker
                .apply(&registrar, &request(true, "Ctrl+Alt+Space"))
                .unwrap();
            worker
                .apply(&registrar, &request(true, "Ctrl+Shift+K"))
                .unwrap();
            worker
                .apply(&registrar, &request(false, "Ctrl+Shift+K"))
                .unwrap();
            done.send(()).unwrap();
        });
        assert!(
            finished.recv_timeout(Duration::from_secs(5)).is_ok(),
            "apply deadlocked against is_active"
        );
    }

    #[test]
    fn disabling_with_a_rejected_shortcut_unregisters_and_keeps_the_last_valid_one() {
        let hotkey = CaptureHotkey::default();
        let registrar = FakeRegistrar::default();
        hotkey.start(&registrar, &saved(true, "Ctrl+Alt+Space"));
        assert_eq!(registrar.registered.borrow().len(), 1);

        for rejected in ["", "Shift+K", "Ctrl+Nope"] {
            let applied = hotkey.apply(&registrar, &request(false, rejected)).unwrap();
            assert_eq!(
                applied.settings,
                saved(false, "Ctrl+Alt+Space"),
                "{rejected:?}"
            );
            assert_eq!(applied.error, None);
        }
        assert!(registrar.registered.borrow().is_empty(), "unregistered");
        assert!(!hotkey.status(&saved(false, "Ctrl+Alt+Space")).enabled);

        // Without any valid value seen yet, the default is kept.
        let fresh = CaptureHotkey::default();
        let applied = fresh
            .apply(&FakeRegistrar::default(), &request(false, "Shift+K"))
            .unwrap();
        assert_eq!(applied.settings, saved(false, "Ctrl+Alt+Space"));
    }

    #[test]
    fn blur_right_after_reveal_is_ignored() {
        use std::time::{Duration, Instant};
        let shown = Instant::now();
        assert!(blur_hides(None, shown), "never revealed: blur hides");
        assert!(!blur_hides(Some(shown), shown));
        assert!(!blur_hides(
            Some(shown),
            shown + BLUR_GRACE - Duration::from_millis(1)
        ));
        assert!(blur_hides(Some(shown), shown + BLUR_GRACE));
        assert!(blur_hides(Some(shown), shown + Duration::from_secs(5)));
        assert_eq!(BLUR_GRACE, Duration::from_millis(250));
    }

    #[test]
    fn capture_window_single_instance_and_close_hides() {
        let host = FakeHost::default();
        show_with(&host).unwrap();
        show_with(&host).unwrap();
        show_with(&host).unwrap();
        assert_eq!(host.creates.get(), 1);
        assert_eq!(host.reveals.get(), 3);
        assert_eq!(close_action(CAPTURE_WINDOW, false), CloseAction::Hide);
        assert_eq!(close_action(CAPTURE_WINDOW, true), CloseAction::Close);
    }

    #[test]
    fn the_window_is_centered_in_the_work_area() {
        let area = WorkArea {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };
        assert_eq!(center_in(area, 480, 64), (720, 488));
        let hidpi_left = WorkArea {
            x: -2560,
            y: 40,
            width: 2560,
            height: 1400,
        };
        assert_eq!(center_in(hidpi_left, 960, 128), (-1760, 676));
        let tiny = WorkArea {
            x: 10,
            y: 20,
            width: 300,
            height: 50,
        };
        assert_eq!(center_in(tiny, 480, 64), (10, 20));
    }

    #[test]
    fn the_capture_window_is_480_by_64() {
        assert_eq!(CAPTURE_SIZE, (480.0, 64.0));
        assert_eq!(CAPTURE_URL, "index.html#/capture");
    }
}
