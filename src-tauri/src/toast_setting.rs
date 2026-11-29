//! The OS switch for this app's toasts (Windows `ToastNotifier.Setting`).
//!
//! The pinned notification plugin always reports `Granted` on Windows and
//! drops a WinRT `show()` error on its own thread, so a toast the user turned
//! off in Windows Settings would vanish silently. The reminder engine asks
//! here first and routes a disabled setting to the in-app banner.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Duration;

/// What the OS says about this app's toasts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
pub enum ToastSetting {
    Enabled,
    /// Turned off; the reason names who turned it off.
    Disabled(&'static str),
    /// Not answerable here (other OS, a WinRT error or a timeout): try the toast.
    Unknown,
}

/// notify-rust's fallback AUMID, used when the app runs from `target\debug`
/// or `target\release` (the plugin sets the identifier only for installed
/// builds). Same value as `tauri_winrt_notification::Toast::POWERSHELL_APP_ID`.
pub const POWERSHELL_APP_ID: &str =
    "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

/// Longest wait for the WinRT answer; a slower OS counts as `Unknown`.
#[cfg_attr(not(windows), allow(dead_code))]
const QUERY_TIMEOUT: Duration = Duration::from_millis(500);

/// Set while a query worker runs. A worker stuck past the timeout keeps it
/// set, so later toasts answer `Unknown` at once instead of piling up threads.
#[cfg_attr(not(windows), allow(dead_code))]
static QUERY_BUSY: AtomicBool = AtomicBool::new(false);

/// Runs `read` on a worker thread and waits at most `timeout`. Only one worker
/// exists at a time: while `busy` is set (a previous worker has not returned,
/// even after its caller timed out) this returns `Unknown` without spawning.
/// The worker clears `busy` when `read` returns.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn bounded_query<F>(busy: &'static AtomicBool, timeout: Duration, read: F) -> ToastSetting
where
    F: FnOnce() -> ToastSetting + Send + 'static,
{
    if busy
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return ToastSetting::Unknown;
    }
    let (sender, receiver) = mpsc::channel();
    let spawned = std::thread::Builder::new()
        .name("toast-setting".to_string())
        .spawn(move || {
            let setting = read();
            busy.store(false, Ordering::Release);
            let _ = sender.send(setting);
        });
    if spawned.is_err() {
        busy.store(false, Ordering::Release);
        return ToastSetting::Unknown;
    }
    receiver
        .recv_timeout(timeout)
        .unwrap_or(ToastSetting::Unknown)
}

/// The AUMID the plugin shows toasts under, mirroring its rule exactly.
pub fn toast_app_id(identifier: &str, exe_dir: &Path) -> String {
    let dir = exe_dir.to_string_lossy();
    let sep = std::path::MAIN_SEPARATOR;
    let dev = dir.ends_with(&format!("{sep}target{sep}debug"))
        || dir.ends_with(&format!("{sep}target{sep}release"));
    if dev {
        POWERSHELL_APP_ID.to_string()
    } else {
        identifier.to_string()
    }
}

/// Maps a WinRT `NotificationSetting` value.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn from_raw(value: i32) -> ToastSetting {
    match value {
        0 => ToastSetting::Enabled,
        1 => ToastSetting::Disabled("turned off for this app in Windows Settings"),
        2 => ToastSetting::Disabled("turned off for this user in Windows Settings"),
        3 => ToastSetting::Disabled("turned off by group policy"),
        4 => ToastSetting::Disabled("turned off by the app manifest"),
        _ => ToastSetting::Unknown,
    }
}

/// Asks WinRT on a worker thread, never the UI thread, and waits at most
/// [`QUERY_TIMEOUT`]. The worker does not initialize COM itself, so the
/// WinRT call runs in the process's multithreaded apartment (MTA), joined
/// implicitly; `ToastNotificationManager` is agile and works there.
#[cfg(windows)]
pub fn query(app_id: &str) -> ToastSetting {
    use windows::core::HSTRING;
    use windows::UI::Notifications::ToastNotificationManager;

    let id = HSTRING::from(app_id);
    bounded_query(&QUERY_BUSY, QUERY_TIMEOUT, move || {
        ToastNotificationManager::CreateToastNotifierWithId(&id)
            .and_then(|notifier| notifier.Setting())
            .map(|setting| from_raw(setting.0))
            .unwrap_or(ToastSetting::Unknown)
    })
}

#[cfg(not(windows))]
pub fn query(_app_id: &str) -> ToastSetting {
    ToastSetting::Unknown
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    #[test]
    fn winrt_values_map_to_enabled_disabled_or_unknown() {
        assert_eq!(from_raw(0), ToastSetting::Enabled);
        for value in 1..=4 {
            assert!(
                matches!(from_raw(value), ToastSetting::Disabled(_)),
                "{value}"
            );
        }
        assert_eq!(from_raw(99), ToastSetting::Unknown);
    }

    #[test]
    fn a_stuck_query_is_not_repeated_until_its_worker_returns() {
        static BUSY: AtomicBool = AtomicBool::new(false);
        let (release, gate) = mpsc::channel::<()>();
        let stuck = bounded_query(&BUSY, Duration::from_millis(20), move || {
            let _ = gate.recv();
            ToastSetting::Enabled
        });
        assert_eq!(stuck, ToastSetting::Unknown, "timed out");
        assert!(BUSY.load(Ordering::Acquire), "the stuck worker still runs");

        // While it is stuck no second worker is spawned: the read never runs.
        let ran = std::sync::Arc::new(AtomicBool::new(false));
        let flag = ran.clone();
        let skipped = bounded_query(&BUSY, Duration::from_millis(20), move || {
            flag.store(true, Ordering::SeqCst);
            ToastSetting::Enabled
        });
        assert_eq!(skipped, ToastSetting::Unknown);
        assert!(!ran.load(Ordering::SeqCst));

        // Once it returns, the next query works again.
        release.send(()).unwrap();
        for _ in 0..200 {
            if !BUSY.load(Ordering::Acquire) {
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        let answered = bounded_query(&BUSY, Duration::from_secs(5), || ToastSetting::Enabled);
        assert_eq!(answered, ToastSetting::Enabled);
    }

    #[test]
    fn the_app_id_follows_the_plugin_rule() {
        let sep = std::path::MAIN_SEPARATOR;
        let installed = PathBuf::from(format!("{sep}apps{sep}LV24 Brain"));
        assert_eq!(
            toast_app_id("by.lv24.brain.desktop", &installed),
            "by.lv24.brain.desktop"
        );
        for profile in ["debug", "release"] {
            let dev = PathBuf::from(format!("{sep}repo{sep}target{sep}{profile}"));
            assert_eq!(
                toast_app_id("by.lv24.brain.desktop", &dev),
                POWERSHELL_APP_ID
            );
        }
    }
}
