//! Ideas reminders: a Rust scheduler that fires while the app or its tray icon
//! is alive. The WebView is intentionally not involved so a hidden window
//! cannot throttle the loop (see docs/spec-0.28-ideas.md §5.7).
//!
//! The engine reads open ideas from the local API every 30 s, computes the
//! effective due instant (timed `due_at`, all-day 09:00 local) and the optional
//! lead, and fires each `{idea_id, due_key, trigger}` once. The watermark lives
//! in the app config directory and is never synced. Quiet hours queue a digest
//! instead of a toast; triggers missed while the app was closed become one
//! launch digest.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::plugin::PermissionState;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_notification::{Action, ActionType, NotificationExt};

use crate::api::{ApiClient, ApiResponse};
use crate::engine::Supervisor;
use crate::error::{AppError, AppResult};
use crate::jsonfile::write_json_atomic;
use crate::settings::{ReminderSettings, SettingsStore};
use crate::toast_setting::{toast_app_id, ToastSetting};
use crate::windows::{emit_main, is_main_window, main_window, MAIN_WINDOW};

pub const EVENT_FOCUS: &str = "ideas-focus";
pub const EVENT_MISSED: &str = "ideas-missed";
pub const EVENT_IN_APP: &str = "ideas-reminder";
/// An idea changed outside the webview (a toast snooze); main refreshes.
pub const EVENT_IDEAS_CHANGED: &str = "ideas-changed";

/// In-app fallback banners kept for the main window (audit #26).
pub const MAX_FALLBACKS: usize = 10;

// Toast actions (K4). The notification plugin turns a registered action type
// into toast buttons on desktop and reports the clicked id to `on_action`.
pub const ACTION_TAP: &str = "tap";
pub const ACTION_SNOOZE_HOUR: &str = "snooze-1h";
pub const ACTION_SNOOZE_TOMORROW: &str = "snooze-tomorrow";
pub const ACTION_DONE: &str = "done";
pub const ACTION_TYPE_TIMED: &str = "reminder-timed";
pub const ACTION_TYPE_ALL_DAY: &str = "reminder-all-day";
/// `until` phrases in the engine grammar: bare "1h" is rejected, "in 1h" is not.
pub const UNTIL_HOUR: &str = "in 1h";
pub const UNTIL_TOMORROW: &str = "tomorrow";
/// Toast buttons for a timed (or undated) idea.
pub const TIMED_ACTIONS: &[&str] = &[ACTION_SNOOZE_HOUR, ACTION_SNOOZE_TOMORROW, ACTION_DONE];
/// All-day ideas stay all-day, so the hour step is not offered (Task 16 rule).
pub const ALL_DAY_ACTIONS: &[&str] = &[ACTION_SNOOZE_TOMORROW, ACTION_DONE];
/// UI locales the toast buttons are translated into; anything else is English.
pub const TOAST_LOCALES: &[&str] = &["en", "ru", "zh"];

/// The toast button title of `action` in `locale` (the main window's UI
/// language, stored in the Rust settings). Same texts as the in-app banner
/// (`reminders.snoozeHour`, `reminders.snoozeTomorrow`, `reminders.markDone`).
pub fn action_title(locale: Option<&str>, action: &str) -> &'static str {
    let index = match action {
        ACTION_SNOOZE_HOUR => 0,
        ACTION_SNOOZE_TOMORROW => 1,
        _ => 2,
    };
    let titles: [&'static str; 3] = match locale {
        Some("ru") => ["Отложить на 1 ч", "На завтра", "Готово\u{2026}"],
        Some("zh") => ["推迟 1 小时", "明天", "完成\u{2026}"],
        _ => ["Snooze 1h", "Tomorrow", "Done\u{2026}"],
    };
    titles[index]
}

/// Scheduler period from the spec.
pub const TICK_SECS: u64 = 30;
/// A trigger this late was not observed live (sleep, network outage); fold it
/// into the digest instead of popping a backdated toast.
pub const MISSED_GRACE_SECS: i64 = 300;
const DIGEST_PREVIEW_ITEMS: usize = 10;
const MAX_LEAD_MINUTES: i64 = 10_080;
/// Last local-day offset (inclusive) that is still the `week` due bucket.
const DUE_WEEK_DAYS: i64 = 6;
const ALL_DAY_DUE_HOUR: u32 = 9;
const SECONDS_PER_DAY: i64 = 86_400;

const TRIGGER_DUE: &str = "due";
const TRIGGER_LEAD: &str = "lead";

/// Reminder poll: open and doing ideas only, without the engine's
/// problem-row scan of the whole data directory (audit #7).
pub const IDEAS_POLL_PATH: &str = "/v1/ideas?status=open,doing&limit=1000&problems=false";

// ---------------------------------------------------------------------------
// Clock and local time
// ---------------------------------------------------------------------------

/// Injectable clock and time zone. Production uses the OS; tests use fixed or
/// DST-aware fakes so the trigger math is deterministic.
pub trait Zone: Send + Sync + 'static {
    /// Seconds since the Unix epoch.
    fn now(&self) -> i64;
    /// Local offset east of UTC at `epoch`, in seconds.
    fn offset_at(&self, epoch: i64) -> i32;
}

pub struct SystemZone;

impl Zone for SystemZone {
    fn now(&self) -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_secs() as i64)
            .unwrap_or(0)
    }

    fn offset_at(&self, epoch: i64) -> i32 {
        system_offset(epoch)
    }
}

#[cfg(windows)]
fn system_offset(epoch: i64) -> i32 {
    use windows_sys::Win32::Foundation::{FILETIME, SYSTEMTIME};
    use windows_sys::Win32::System::Time::{FileTimeToSystemTime, SystemTimeToTzSpecificLocalTime};

    const FILETIME_UNIX_EPOCH_OFFSET: i64 = 11_644_473_600;
    let ticks = (epoch + FILETIME_UNIX_EPOCH_OFFSET).max(0) as u64 * 10_000_000;
    let filetime = FILETIME {
        dwLowDateTime: (ticks & 0xffff_ffff) as u32,
        dwHighDateTime: (ticks >> 32) as u32,
    };
    let mut utc = SYSTEMTIME::default();
    // SAFETY: both pointers reference initialized, correctly sized values.
    if unsafe { FileTimeToSystemTime(&filetime, &mut utc) } == 0 {
        return 0;
    }
    let mut local = SYSTEMTIME::default();
    // SAFETY: a null time zone selects the current one; both structs are valid.
    if unsafe { SystemTimeToTzSpecificLocalTime(std::ptr::null(), &utc, &mut local) } == 0 {
        return 0;
    }
    let local_epoch = days_from_civil(
        i64::from(local.wYear),
        u32::from(local.wMonth),
        u32::from(local.wDay),
    ) * SECONDS_PER_DAY
        + i64::from(local.wHour) * 3600
        + i64::from(local.wMinute) * 60
        + i64::from(local.wSecond);
    (local_epoch - epoch) as i32
}

#[cfg(unix)]
fn system_offset(epoch: i64) -> i32 {
    let time = epoch as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    // SAFETY: localtime_r writes into the valid `tm` and does not retain pointers.
    let result = unsafe { libc::localtime_r(&time, &mut tm) };
    if result.is_null() {
        0
    } else {
        tm.tm_gmtoff as i32
    }
}

#[cfg(not(any(windows, unix)))]
fn system_offset(_epoch: i64) -> i32 {
    0
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct CivilDate {
    pub year: i64,
    pub month: u32,
    pub day: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LocalTime {
    pub date: CivilDate,
    pub hour: u32,
    pub minute: u32,
    pub second: u32,
    pub offset: i32,
}

impl LocalTime {
    pub fn minute_of_day(&self) -> u32 {
        self.hour * 60 + self.minute
    }
}

/// Days since 1970-01-01 for a proleptic Gregorian date (Howard Hinnant).
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let month = i64::from(month);
    let day = i64::from(day);
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let shifted_month = if month > 2 { month - 3 } else { month + 9 };
    let day_of_year = (153 * shifted_month + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

fn civil_from_days(days: i64) -> CivilDate {
    let days = days + 719_468;
    let era = if days >= 0 { days } else { days - 146_096 } / 146_097;
    let day_of_era = days - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    CivilDate {
        year: if month <= 2 { year + 1 } else { year },
        month: month as u32,
        day: day as u32,
    }
}

fn is_leap_year(year: i64) -> bool {
    let divisible = |step: i64| year.rem_euclid(step) == 0;
    (divisible(4) && !divisible(100)) || divisible(400)
}

fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap_year(year) => 29,
        2 => 28,
        _ => 0,
    }
}

/// Parses the contract's `YYYY-MM-DD` all-day date.
pub fn parse_date(value: &str) -> Option<CivilDate> {
    let value = value.trim();
    if value.len() != 10 {
        return None;
    }
    let mut parts = value.split('-');
    let year = parts.next()?.parse::<i64>().ok()?;
    let month = parts.next()?.parse::<u32>().ok()?;
    let day = parts.next()?.parse::<u32>().ok()?;
    if parts.next().is_some() || !(1..=12).contains(&month) || day == 0 {
        return None;
    }
    if day > days_in_month(year, month) {
        return None;
    }
    Some(CivilDate { year, month, day })
}

/// Parses RFC3339 into epoch seconds. Fractional seconds are truncated; the
/// offset is honored exactly (`Z`, `+03:00`, `-0500`).
pub fn parse_rfc3339(value: &str) -> Option<i64> {
    struct Cursor<'a> {
        bytes: &'a [u8],
        position: usize,
    }

    impl Cursor<'_> {
        fn digits(&mut self, count: usize) -> Option<i64> {
            let end = self.position.checked_add(count)?;
            let slice = self.bytes.get(self.position..end)?;
            if !slice.iter().all(u8::is_ascii_digit) {
                return None;
            }
            self.position = end;
            std::str::from_utf8(slice).ok()?.parse::<i64>().ok()
        }

        fn eat(&mut self, expected: u8) -> bool {
            if self.bytes.get(self.position) == Some(&expected) {
                self.position += 1;
                true
            } else {
                false
            }
        }
    }

    let mut cursor = Cursor {
        bytes: value.trim().as_bytes(),
        position: 0,
    };

    let year = cursor.digits(4)?;
    if !cursor.eat(b'-') {
        return None;
    }
    let month = cursor.digits(2)? as u32;
    if !cursor.eat(b'-') {
        return None;
    }
    let day = cursor.digits(2)? as u32;
    if !(cursor.eat(b'T') || cursor.eat(b't') || cursor.eat(b' ')) {
        return None;
    }
    let hour = cursor.digits(2)?;
    if !cursor.eat(b':') {
        return None;
    }
    let minute = cursor.digits(2)?;
    if !cursor.eat(b':') {
        return None;
    }
    let second = cursor.digits(2)?;
    if cursor.eat(b'.') {
        let start = cursor.position;
        while cursor
            .bytes
            .get(cursor.position)
            .is_some_and(u8::is_ascii_digit)
        {
            cursor.position += 1;
        }
        if cursor.position == start || cursor.position - start > 9 {
            return None;
        }
    }
    let offset_seconds = if cursor.eat(b'Z') || cursor.eat(b'z') {
        0
    } else {
        let sign = if cursor.eat(b'+') {
            1
        } else if cursor.eat(b'-') {
            -1
        } else {
            return None;
        };
        let offset_hour = cursor.digits(2)?;
        cursor.eat(b':');
        let offset_minute = cursor.digits(2)?;
        if offset_hour > 23 || offset_minute > 59 {
            return None;
        }
        sign * (offset_hour * 3600 + offset_minute * 60)
    };
    if cursor.position != cursor.bytes.len() {
        return None;
    }
    if !(1..=12).contains(&month) || day == 0 || day > days_in_month(year, month) {
        return None;
    }
    if hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let seconds = hour * 3600 + minute * 60 + second.min(59) - offset_seconds;
    Some(days_from_civil(year, month, day) * SECONDS_PER_DAY + seconds)
}

fn local_from_epoch(zone: &dyn Zone, epoch: i64) -> LocalTime {
    let offset = zone.offset_at(epoch);
    let local = epoch + i64::from(offset);
    let days = local.div_euclid(SECONDS_PER_DAY);
    let seconds = local.rem_euclid(SECONDS_PER_DAY);
    LocalTime {
        date: civil_from_days(days),
        hour: (seconds / 3600) as u32,
        minute: ((seconds % 3600) / 60) as u32,
        second: (seconds % 60) as u32,
        offset,
    }
}

/// Converts a local wall-clock instant to epoch seconds. Iterates because the
/// UTC offset depends on the instant (DST); three passes cover the transition.
fn epoch_from_local(zone: &dyn Zone, date: CivilDate, hour: u32, minute: u32) -> i64 {
    let naive = days_from_civil(date.year, date.month, date.day) * SECONDS_PER_DAY
        + i64::from(hour) * 3600
        + i64::from(minute) * 60;
    let mut epoch = naive - i64::from(zone.offset_at(naive));
    for _ in 0..3 {
        let next = naive - i64::from(zone.offset_at(epoch));
        if next == epoch {
            break;
        }
        epoch = next;
    }
    epoch
}

// ---------------------------------------------------------------------------
// Trigger math
// ---------------------------------------------------------------------------

/// The API row fields the scheduler needs (snake_case local API JSON).
#[derive(Clone, Debug, Deserialize)]
struct IdeaRow {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    due_at: Option<String>,
    #[serde(default)]
    due_date: Option<String>,
    #[serde(default)]
    remind_before_minutes: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IdeaReminder {
    pub idea_id: String,
    pub title: String,
    pub status: String,
    pub due_at: Option<String>,
    pub due_date: Option<String>,
    pub remind_before_minutes: Option<u32>,
}

impl IdeaReminder {
    /// The engine's due bucket for this row; `None` rows are never scheduled
    /// (terminal, someday or no due).
    fn due_state(&self, now: i64, zone: &dyn Zone) -> DueState {
        due_state(
            &self.status,
            self.due_at.as_deref(),
            self.due_date.as_deref(),
            now,
            zone,
        )
    }

    /// Effective due instant and the raw string that keys the watermark.
    fn effective_due(&self, zone: &dyn Zone) -> Option<(i64, String)> {
        if let Some(raw) = self.due_at.as_deref().filter(|value| !value.is_empty()) {
            if let Some(epoch) = parse_rfc3339(raw) {
                return Some((epoch, raw.to_string()));
            }
        }
        let raw = self.due_date.as_deref().filter(|value| !value.is_empty())?;
        let date = parse_date(raw)?;
        Some((
            epoch_from_local(zone, date, ALL_DAY_DUE_HOUR, 0),
            raw.to_string(),
        ))
    }

    /// Triggers of a row the caller already classified as scheduled.
    fn triggers(&self, zone: &dyn Zone) -> Vec<Trigger> {
        let Some((due_at, due_key)) = self.effective_due(zone) else {
            return Vec::new();
        };
        let mut triggers = vec![Trigger {
            kind: TriggerKind::Due,
            due_key: due_key.clone(),
            fire_at: due_at,
            due_at,
        }];
        if let Some(lead) = self.remind_before_minutes.filter(|minutes| *minutes > 0) {
            let lead = i64::from(lead).min(MAX_LEAD_MINUTES);
            triggers.push(Trigger {
                kind: TriggerKind::Lead,
                due_key,
                fire_at: due_at - lead * 60,
                due_at,
            });
        }
        triggers
    }

    /// All-day due: a date without a time. Mirrors the drawer's
    /// `dueDate && !dueAt` rule, so the hour snooze is hidden for the same rows.
    pub fn is_all_day(&self) -> bool {
        let present = |value: &Option<String>| value.as_deref().is_some_and(|raw| !raw.is_empty());
        present(&self.due_date) && !present(&self.due_at)
    }

    /// Calendar-date match used for the tray "due today" count; it matches
    /// the engine's `IdeaDueToday` (a timed due earlier today still counts).
    fn is_due_on(&self, day: CivilDate, zone: &dyn Zone) -> bool {
        if let Some(raw) = self.due_at.as_deref() {
            if let Some(epoch) = parse_rfc3339(raw) {
                return local_from_epoch(zone, epoch).date == day;
            }
        }
        if let Some(raw) = self.due_date.as_deref() {
            return parse_date(raw) == Some(day);
        }
        false
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TriggerKind {
    Due,
    Lead,
}

impl TriggerKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Due => TRIGGER_DUE,
            Self::Lead => TRIGGER_LEAD,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Trigger {
    pub kind: TriggerKind,
    pub due_key: String,
    pub fire_at: i64,
    /// The effective due instant the trigger belongs to.
    pub due_at: i64,
}

impl Trigger {
    fn key(&self, idea_id: &str) -> String {
        format!("{idea_id}|{}|{}", self.due_key, self.kind.as_str())
    }
}

/// The engine's due bucket (`internal/domain/idea_due.go`). The shared
/// fixture `idea-due-state.v1.json` pins it for Go, TS and Rust.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DueState {
    None,
    Overdue,
    Today,
    Week,
    Later,
}

impl DueState {
    /// The fixture's wire name (`want`).
    #[cfg(test)]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Overdue => "overdue",
            Self::Today => "today",
            Self::Week => "week",
            Self::Later => "later",
        }
    }
}

/// Classifies a due at `now` on the calendar of `zone`. Terminal and someday
/// ideas and ideas without a due are `None`. A timed due before `now` is
/// overdue even on the same day; an all-day date is compared with the local
/// date of `now`. Otherwise the local-date distance decides: 0 today, 1 to 6
/// week, more later. An unreadable `due_at` falls back to `due_date`, as the
/// trigger math does.
pub fn due_state(
    status: &str,
    due_at: Option<&str>,
    due_date: Option<&str>,
    now: i64,
    zone: &dyn Zone,
) -> DueState {
    if matches!(status, "done" | "dropped" | "someday") {
        return DueState::None;
    }
    let timed = due_at
        .filter(|value| !value.is_empty())
        .and_then(parse_rfc3339);
    let due_day = match timed {
        Some(epoch) if epoch < now => return DueState::Overdue,
        Some(epoch) => local_from_epoch(zone, epoch).date,
        None => match due_date.and_then(parse_date) {
            Some(date) => date,
            None => return DueState::None,
        },
    };
    let today = local_from_epoch(zone, now).date;
    let days = days_from_civil(due_day.year, due_day.month, due_day.day)
        - days_from_civil(today.year, today.month, today.day);
    match days {
        days if days < 0 => DueState::Overdue,
        0 => DueState::Today,
        days if days <= DUE_WEEK_DAYS => DueState::Week,
        _ => DueState::Later,
    }
}

/// One page of the reminder poll and the engine's match count.
pub struct IdeasPage {
    pub rows: Vec<IdeaReminder>,
    pub total: usize,
    /// Rows the engine returned, including unreadable ones that were skipped.
    pub returned: usize,
}

/// Reads the poll page and the engine's `total` (matches before the limit).
/// A missing `total` is read as the page length, i.e. not truncated.
pub fn parse_ideas_page(body: &serde_json::Value) -> AppResult<IdeasPage> {
    let rows = parse_ideas(body)?;
    let returned = body
        .get("ideas")
        .and_then(serde_json::Value::as_array)
        .map_or(0, Vec::len);
    let total = body
        .get("total")
        .and_then(serde_json::Value::as_u64)
        .and_then(|value| usize::try_from(value).ok())
        .unwrap_or(returned)
        .max(returned);
    Ok(IdeasPage {
        rows,
        total,
        returned,
    })
}

impl IdeasPage {
    /// The engine matched more ideas than this page carries, so absent keys
    /// are unknown rather than finished.
    pub fn is_truncated(&self) -> bool {
        self.total > self.returned
    }
}

pub fn parse_ideas(body: &serde_json::Value) -> AppResult<Vec<IdeaReminder>> {
    let rows = body
        .get("ideas")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| AppError::Api("ideas response has no list".to_string()))?;
    let mut ideas = Vec::with_capacity(rows.len());
    for row in rows {
        match serde_json::from_value::<IdeaRow>(row.clone()) {
            Ok(row) if !row.id.is_empty() => ideas.push(IdeaReminder {
                idea_id: row.id,
                title: row.title,
                status: row.status,
                due_at: row.due_at,
                due_date: row.due_date,
                remind_before_minutes: row.remind_before_minutes.filter(|value| *value > 0),
            }),
            Ok(_) => log::debug!("skipping an idea row without an id"),
            Err(err) => log::debug!("skipping an unreadable idea row: {err}"),
        }
    }
    Ok(ideas)
}

// ---------------------------------------------------------------------------
// Watermark
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingReminder {
    pub idea_id: String,
    /// Empty (and omitted from the file) while `hide_titles` is on.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    pub due_key: String,
    pub trigger: String,
    pub fire_at: i64,
}

impl PendingReminder {
    fn key(&self) -> String {
        format!("{}|{}|{}", self.idea_id, self.due_key, self.trigger)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderFile {
    #[serde(default)]
    pub version: u32,
    /// `{idea_id}|{due_key}|{trigger}` -> notified-at epoch seconds.
    #[serde(default)]
    pub notified: BTreeMap<String, i64>,
    /// Quiet-hours items waiting for the next open digest.
    #[serde(default)]
    pub digest: Vec<PendingReminder>,
    /// Digest already shown, kept until `reminders_dismiss_digest` so a
    /// restart before the user saw the banner does not lose it (audit #6).
    #[serde(default)]
    pub shown_digest: Vec<PendingReminder>,
}

impl ReminderFile {
    /// Missing or corrupt files start empty: a single repeated reminder after
    /// a damaged watermark is better than a scheduler that never fires.
    pub fn load(path: &Path) -> Self {
        match fs::read_to_string(path) {
            Ok(raw) => match serde_json::from_str::<Self>(&raw) {
                Ok(file) => file,
                Err(err) => {
                    log::warn!(
                        "ignoring invalid reminder watermark at {}: {err}",
                        path.display()
                    );
                    Self::default()
                }
            },
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Self::default(),
            Err(err) => {
                log::warn!(
                    "cannot read reminder watermark at {}: {err}",
                    path.display()
                );
                Self::default()
            }
        }
    }

    pub fn save(&self, path: &Path) -> AppResult<()> {
        let mut file = self.clone();
        file.version = 1;
        write_json_atomic(path, &file)
    }

    /// The digest banner awaiting dismissal, if any.
    pub fn missed(&self) -> Option<MissedEvent> {
        let event = missed_event(&self.shown_digest);
        (event.count > 0).then_some(event)
    }

    /// Clears the shown digest. Notified keys stay, so nothing re-fires.
    pub fn dismiss_digest(&mut self) -> bool {
        let changed = !self.shown_digest.is_empty();
        self.shown_digest.clear();
        changed
    }

    /// Takes the planned state. With `hide_titles` every stored title is
    /// dropped, including ones written before the setting was enabled (P3).
    /// Returns whether anything that is persisted changed.
    pub fn apply(&mut self, plan: &Plan, hide_titles: bool) -> bool {
        // A dismissal that landed while the tick was planning stays dismissed:
        // only entries still shown here or newly ready in this plan survive.
        let still_shown: BTreeSet<String> =
            self.shown_digest.iter().map(PendingReminder::key).collect();
        let ready: BTreeSet<String> = plan
            .digest
            .iter()
            .flatten()
            .map(PendingReminder::key)
            .collect();
        let shown_digest = plan
            .shown
            .iter()
            .filter(|item| {
                let key = item.key();
                still_shown.contains(&key) || ready.contains(&key)
            })
            .cloned()
            .collect();
        let mut next = Self {
            version: 1,
            notified: plan.notified.clone(),
            digest: plan.pending.clone(),
            shown_digest,
        };
        if hide_titles {
            next.strip_titles();
        }
        let changed = self.notified != next.notified
            || self.digest != next.digest
            || self.shown_digest != next.shown_digest;
        *self = next;
        changed
    }

    fn strip_titles(&mut self) {
        for item in self.digest.iter_mut().chain(self.shown_digest.iter_mut()) {
            item.title.clear();
        }
    }
}

/// Side effects of one tick, in the order [`commit_tick`] runs them.
pub trait TickEffects {
    fn deliver(&mut self, fire: &Fire);
    fn show_digest(&mut self, event: &MissedEvent);
    fn save(&mut self, file: &ReminderFile) -> AppResult<()>;
}

/// Applies a plan: the in-memory watermark first (it is the dedupe source of
/// truth), then delivery, then the disk write. A crash between delivery and
/// the write repeats nothing live: the next launch sees the trigger as
/// missed and folds it into the digest (audit #25, deliver then save).
/// Returns the save result when a write was attempted.
pub fn commit_tick(
    watermark: &Mutex<ReminderFile>,
    plan: &Plan,
    hide_titles: bool,
    retry_save: bool,
    effects: &mut dyn TickEffects,
) -> Option<AppResult<()>> {
    let changed = watermark.lock().unwrap().apply(plan, hide_titles);
    for fire in &plan.toasts {
        effects.deliver(fire);
    }
    if plan.digest.is_some() {
        let missed = watermark.lock().unwrap().missed();
        if let Some(event) = missed {
            effects.show_digest(&event);
        }
    }
    if !(changed || retry_save) {
        return None;
    }
    let file = watermark.lock().unwrap().clone();
    Some(effects.save(&file))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fire {
    pub key: String,
    pub idea_id: String,
    pub title: String,
    pub due_key: String,
    pub trigger: String,
    pub fire_at: i64,
    /// Selects the toast and banner actions (no hour snooze for all-day).
    pub all_day: bool,
}

pub struct PlanInput<'a> {
    pub now: i64,
    pub launch_at: i64,
    pub quiet: bool,
    pub rows: &'a [IdeaReminder],
    pub notified: &'a BTreeMap<String, i64>,
    pub pending: &'a [PendingReminder],
    /// Digest already shown and not yet dismissed.
    pub shown: &'a [PendingReminder],
    /// Keys observed by earlier ticks of this run; `None` on the first
    /// successful tick after launch.
    pub seen: Option<&'a BTreeMap<String, i64>>,
    /// The engine matched more ideas than the page returned.
    pub truncated: bool,
    pub hide_titles: bool,
    pub today: CivilDate,
    pub zone: &'a dyn Zone,
}

#[derive(Debug, Default)]
pub struct Plan {
    pub toasts: Vec<Fire>,
    /// Digest items that are still waiting (quiet hours or not yet shown).
    pub pending: Vec<PendingReminder>,
    /// Items that became ready this tick; `Some` means show the digest now.
    pub digest: Option<Vec<PendingReminder>>,
    /// Everything shown and awaiting dismissal, including `digest`.
    pub shown: Vec<PendingReminder>,
    pub notified: BTreeMap<String, i64>,
    /// First-seen instant per trigger key in this run.
    pub seen: BTreeMap<String, i64>,
    pub today_count: u32,
}

/// Decides which keys survive reconciliation. On a complete page a key lives
/// only while its trigger is active. On a truncated page (`total > rows`) an
/// idea missing from the page may still be open, so its keys are kept; ideas
/// that are on the page are still reconciled (audit #27).
struct KeyRetention<'a> {
    active: &'a BTreeSet<String>,
    page_ids: Option<BTreeSet<&'a str>>,
}

impl KeyRetention<'_> {
    fn keeps(&self, key: &str) -> bool {
        if self.active.contains(key) {
            return true;
        }
        let idea_id = key.split('|').next().unwrap_or_default();
        self.page_ids
            .as_ref()
            .is_some_and(|ids| !ids.contains(idea_id))
    }
}

fn sort_dedup(items: &mut Vec<PendingReminder>) {
    items.sort_by(|left, right| {
        left.fire_at
            .cmp(&right.fire_at)
            .then_with(|| left.key().cmp(&right.key()))
    });
    items.dedup_by(|left, right| left.key() == right.key());
}

/// Whether a due trigger should toast live rather than join the digest.
/// A trigger observed on time is live. A lead first seen by a running
/// scheduler (not the launch tick) while its due is still ahead is live too:
/// the user just created or rescheduled the idea inside its lead window
/// (audit #24).
fn is_live(trigger: &Trigger, now: i64, launch_at: i64, newly_seen: bool) -> bool {
    let on_time = trigger.fire_at >= launch_at && now - trigger.fire_at <= MISSED_GRACE_SECS;
    let fresh_lead = newly_seen && trigger.kind == TriggerKind::Lead && now < trigger.due_at;
    on_time || fresh_lead
}

/// Pure tick planning: no IO, no clock reads, no event emission.
pub fn plan_tick(input: PlanInput<'_>) -> Plan {
    let mut notified = input.notified.clone();
    let primed = input.seen.is_some();
    let mut seen = input.seen.cloned().unwrap_or_default();
    let mut active_keys = BTreeSet::new();
    let mut due_now = Vec::new();
    let mut today_count = 0_u32;

    for row in input.rows {
        if row.due_state(input.now, input.zone) == DueState::None {
            continue;
        }
        if row.is_due_on(input.today, input.zone) {
            today_count += 1;
        }
        for trigger in row.triggers(input.zone) {
            let key = trigger.key(&row.idea_id);
            active_keys.insert(key.clone());
            let newly_seen = primed && !seen.contains_key(&key);
            seen.entry(key.clone()).or_insert(input.now);
            if trigger.fire_at <= input.now {
                due_now.push((row, trigger, key, newly_seen));
            }
        }
    }
    // Oldest first so the digest preview lists the most overdue item first.
    due_now.sort_by_key(|(_, trigger, _, _)| trigger.fire_at);

    let title = |row: &IdeaReminder| {
        if input.hide_titles {
            String::new()
        } else {
            row.title.clone()
        }
    };
    let mut queued = input.pending.to_vec();
    let mut toasts = Vec::new();
    for (row, trigger, key, newly_seen) in due_now {
        if notified.contains_key(&key) {
            continue;
        }
        notified.insert(key.clone(), input.now);
        if input.quiet || !is_live(&trigger, input.now, input.launch_at, newly_seen) {
            queued.push(PendingReminder {
                idea_id: row.idea_id.clone(),
                title: title(row),
                due_key: trigger.due_key.clone(),
                trigger: trigger.kind.as_str().to_string(),
                fire_at: trigger.fire_at,
            });
        } else {
            toasts.push(Fire {
                key,
                idea_id: row.idea_id.clone(),
                title: row.title.clone(),
                due_key: trigger.due_key,
                trigger: trigger.kind.as_str().to_string(),
                fire_at: trigger.fire_at,
                all_day: row.is_all_day(),
            });
        }
    }

    let retention = KeyRetention {
        active: &active_keys,
        page_ids: input
            .truncated
            .then(|| input.rows.iter().map(|row| row.idea_id.as_str()).collect()),
    };
    // Changing the due time resets the key; completing/dropping drops it.
    notified.retain(|key, _| retention.keeps(key));
    seen.retain(|key, _| retention.keeps(key));
    // A queued or shown digest entry is only valid while its idea is still
    // open with the same due: done/dropped and moved due times cancel it
    // before the morning digest (spec §5.7).
    queued.retain(|item| retention.keeps(&item.key()));
    // A file written twice (or a crash between save and emit) must not duplicate.
    sort_dedup(&mut queued);
    let mut shown = input.shown.to_vec();
    shown.retain(|item| retention.keeps(&item.key()));

    let digest = if !input.quiet && !queued.is_empty() {
        let ready = std::mem::take(&mut queued);
        shown.extend(ready.iter().cloned());
        Some(ready)
    } else {
        None
    };
    sort_dedup(&mut shown);

    Plan {
        toasts,
        pending: queued,
        digest,
        shown,
        notified,
        seen,
        today_count,
    }
}

// ---------------------------------------------------------------------------
// Events and notification delivery
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusEvent {
    pub idea_id: Option<String>,
    /// Open the drawer with the "mark as done?" prompt (toast Done action).
    pub confirm_done: bool,
}

/// Focus payload with the id validated; a confirm needs a usable id.
pub fn focus_event(focus: Option<&str>, confirm_done: bool) -> FocusEvent {
    let idea_id = focus.filter(|id| safe_idea_id(id)).map(str::to_string);
    FocusEvent {
        confirm_done: confirm_done && idea_id.is_some(),
        idea_id,
    }
}

/// The Ideas route for a focus request. The id is validated before it is
/// interpolated; `confirm=done` asks the page for a confirmation, it never
/// completes the idea by itself.
pub fn ideas_hash(focus: Option<&str>, confirm_done: bool) -> String {
    match focus.filter(|id| safe_idea_id(id)) {
        Some(id) if confirm_done => format!("#/ideas?focus={id}&confirm=done"),
        Some(id) => format!("#/ideas?focus={id}"),
        None => "#/ideas".to_string(),
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MissedItem {
    pub id: String,
    pub title: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MissedEvent {
    pub count: u32,
    pub items: Vec<MissedItem>,
}

/// An in-app banner for a toast the OS refused. It lives in Rust state, so a
/// webview reload asks for it again instead of losing it (audit #26). With
/// `hide_titles` it never holds a title.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FallbackReminder {
    /// The watermark key `{idea_id}|{due_key}|{trigger}`; dismissal names it.
    pub key: String,
    pub idea_id: Option<String>,
    pub title: Option<String>,
    pub trigger: String,
    pub all_day: bool,
}

impl FallbackReminder {
    pub fn from_fire(fire: &Fire, hide_titles: bool) -> Self {
        Self {
            key: fire.key.clone(),
            idea_id: Some(fire.idea_id.clone()).filter(|id| safe_idea_id(id)),
            title: (!hide_titles).then(|| fire.title.clone()),
            trigger: fire.trigger.clone(),
            all_day: fire.all_day,
        }
    }
}

/// The main window's fallback banners, newest last, folded by key.
#[derive(Debug, Default)]
pub struct FallbackQueue {
    items: Vec<FallbackReminder>,
}

impl FallbackQueue {
    /// Adds a banner; a repeat of the same key folds. Returns whether it is new.
    pub fn push(&mut self, item: FallbackReminder) -> bool {
        if self.items.iter().any(|entry| entry.key == item.key) {
            return false;
        }
        self.items.push(item);
        let overflow = self.items.len().saturating_sub(MAX_FALLBACKS);
        self.items.drain(..overflow);
        true
    }

    /// The banners to show. With `hide_titles` stored titles are dropped for
    /// good, including ones queued before the setting was turned on.
    pub fn list(&mut self, hide_titles: bool) -> Vec<FallbackReminder> {
        if hide_titles {
            for item in &mut self.items {
                item.title = None;
            }
        }
        self.items.clone()
    }

    pub fn dismiss(&mut self, key: &str) -> bool {
        let before = self.items.len();
        self.items.retain(|item| item.key != key);
        before != self.items.len()
    }

    /// Clears every banner of an idea the user just acted on.
    pub fn dismiss_idea(&mut self, idea_id: &str) -> bool {
        let before = self.items.len();
        self.items
            .retain(|item| item.idea_id.as_deref() != Some(idea_id));
        before != self.items.len()
    }
}

fn missed_event(items: &[PendingReminder]) -> MissedEvent {
    let mut seen = BTreeSet::new();
    let mut preview = Vec::new();
    for item in items {
        if seen.insert(item.idea_id.clone()) && preview.len() < DIGEST_PREVIEW_ITEMS {
            preview.push(MissedItem {
                id: item.idea_id.clone(),
                title: item.title.clone(),
            });
        }
    }
    MissedEvent {
        count: seen.len() as u32,
        items: preview,
    }
}

/// One native toast. `kind` is carried in the plugin payload so a click can
/// tell a reminder from the Settings test button.
pub struct Toast {
    pub id: i32,
    pub title: String,
    pub body: Option<String>,
    pub sound: bool,
    pub idea_id: Option<String>,
    pub trigger: String,
    pub kind: &'static str,
    /// Registered action type whose buttons the toast shows; `None` for the
    /// Settings test toast.
    pub action_type: Option<&'static str>,
    pub all_day: bool,
}

/// The action type of a reminder toast.
pub fn action_type_for(all_day: bool) -> &'static str {
    if all_day {
        ACTION_TYPE_ALL_DAY
    } else {
        ACTION_TYPE_TIMED
    }
}

/// The native toast for a fire. With `hide_titles` it carries no idea title;
/// the actions stay, since they name no content.
pub fn reminder_toast(fire: &Fire, settings: &ReminderSettings) -> Toast {
    let (title, body) = if settings.hide_titles {
        ("LV24 Brain".to_string(), Some("Idea reminder".to_string()))
    } else {
        (
            fire.title.clone(),
            Some(if fire.trigger == TRIGGER_LEAD {
                "Upcoming".to_string()
            } else {
                "Due now".to_string()
            }),
        )
    };
    Toast {
        id: toast_id(&fire.key),
        title,
        body,
        sound: settings.notify_sound,
        idea_id: Some(fire.idea_id.clone()),
        trigger: fire.trigger.clone(),
        kind: "reminder",
        action_type: Some(action_type_for(fire.all_day)),
        all_day: fire.all_day,
    }
}

pub trait Notifier: Send + Sync + 'static {
    fn permission(&self) -> PermissionState;
    /// The OS switch for this app's toasts; `Unknown` where it cannot be read.
    fn toast_setting(&self) -> ToastSetting {
        ToastSetting::Unknown
    }
    fn notify(&self, toast: &Toast) -> Result<(), String>;
}

#[derive(Debug, PartialEq, Eq)]
pub enum Delivery {
    Native,
    /// Permission denied or the toast failed: keep the in-app banner.
    InApp(String),
}

/// Shows the toast, or keeps it in-app when it would not be seen: a denied
/// permission, a toast the OS switch turned off, or a failed `notify`. On
/// Windows the pinned plugin always reports `Granted` and drops a WinRT
/// `show()` error, so the switch (`ToastNotifier.Setting`, read before every
/// toast by [`crate::toast_setting::query`]) is what detects a blocked toast.
/// `Unknown` (other platforms, a WinRT error or a timeout) tries the toast.
fn deliver(notifier: &dyn Notifier, toast: &Toast) -> Delivery {
    if notifier.permission() == PermissionState::Denied {
        return Delivery::InApp("notifications are blocked".to_string());
    }
    if let ToastSetting::Disabled(reason) = notifier.toast_setting() {
        return Delivery::InApp(format!("notifications are {reason}"));
    }
    match notifier.notify(toast) {
        Ok(()) => Delivery::Native,
        Err(err) => Delivery::InApp(err),
    }
}

fn toast_id(key: &str) -> i32 {
    let mut hash: u32 = 2_166_136_261;
    for byte in key.bytes() {
        hash ^= u32::from(byte);
        hash = hash.wrapping_mul(16_777_619);
    }
    (hash & 0x7fff_ffff) as i32
}

struct TauriNotifier {
    app: AppHandle,
}

impl Notifier for TauriNotifier {
    fn permission(&self) -> PermissionState {
        self.app
            .notification()
            .permission_state()
            .unwrap_or(PermissionState::Prompt)
    }

    fn toast_setting(&self) -> ToastSetting {
        let Some(exe_dir) = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf))
        else {
            return ToastSetting::Unknown;
        };
        let app_id = toast_app_id(&self.app.config().identifier, &exe_dir);
        crate::toast_setting::query(&app_id)
    }

    fn notify(&self, toast: &Toast) -> Result<(), String> {
        let mut builder = self
            .app
            .notification()
            .builder()
            .title(&toast.title)
            .id(toast.id);
        if let Some(body) = toast.body.as_deref().filter(|body| !body.is_empty()) {
            builder = builder.body(body);
        }
        builder = builder
            .extra("kind", toast.kind)
            .extra("trigger", &toast.trigger)
            .extra("allDay", toast.all_day);
        if let Some(action_type) = toast.action_type {
            builder = builder.action_type_id(action_type);
        }
        if let Some(idea_id) = &toast.idea_id {
            builder = builder.extra("ideaId", idea_id);
        }
        if toast.sound {
            // The plugin ignores the name on platforms without a sound picker;
            // Windows toast audio ultimately follows the OS notification setting.
            builder = builder.sound("Default");
        }
        builder.show().map_err(|err| err.to_string())
    }
}

/// What a toast action does. Done only opens the idea with a confirm
/// prompt: no toast or banner action ever completes an idea by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActionPlan {
    Open { confirm_done: bool },
    Snooze(&'static str),
}

/// Maps a reported action id to its plan. The hour snooze is refused for an
/// all-day idea, whose toast never offers it.
pub fn action_plan(action_id: &str, all_day: bool) -> Option<ActionPlan> {
    match action_id {
        ACTION_TAP => Some(ActionPlan::Open {
            confirm_done: false,
        }),
        ACTION_DONE => Some(ActionPlan::Open { confirm_done: true }),
        ACTION_SNOOZE_HOUR if !all_day => Some(ActionPlan::Snooze(UNTIL_HOUR)),
        ACTION_SNOOZE_TOMORROW => Some(ActionPlan::Snooze(UNTIL_TOMORROW)),
        _ => None,
    }
}

fn action_type(id: &str, actions: &[&str], locale: Option<&str>) -> ActionType {
    ActionType::builder(id)
        .actions(
            actions
                .iter()
                .map(|action| Action::builder(*action, action_title(locale, action)).build())
                .collect(),
        )
        .build()
}

/// (Re-)registers the toast button types with titles in `locale`. The
/// plugin looks the titles up when a toast is shown, so a later call
/// relabels every following toast.
pub fn register_action_types(app: &AppHandle, locale: Option<&str>) {
    if let Err(err) = app.notification().register_action_types(vec![
        action_type(ACTION_TYPE_TIMED, TIMED_ACTIONS, locale),
        action_type(ACTION_TYPE_ALL_DAY, ALL_DAY_ACTIONS, locale),
    ]) {
        log::warn!("cannot register notification action types: {err}");
    }
}

/// The supported locale equal to `raw`, if any.
pub fn toast_locale(raw: &str) -> Option<&'static str> {
    TOAST_LOCALES.iter().copied().find(|known| *known == raw)
}

/// The main window's UI language changed: store it and relabel the toast
/// buttons. Main window only (capability and label check); unknown values
/// are refused.
#[tauri::command]
pub fn app_locale_set(app: AppHandle, window: WebviewWindow, locale: String) -> Result<(), String> {
    require_main(&window)?;
    let locale = toast_locale(&locale).ok_or_else(|| "unsupported locale".to_string())?;
    if let Some(store) = app.try_state::<SettingsStore>() {
        store
            .set_locale(Some(locale.to_string()))
            .map_err(|err| err.to_string())?;
    }
    register_action_types(&app, Some(locale));
    Ok(())
}

/// Registers the toast buttons and the Rust action handler. The plugin
/// reports a click on the toast (`tap`) or on a button while the toast is on
/// screen; the payload carries the idea id and whether it is all-day.
pub fn register_notification_actions(app: &AppHandle) {
    let locale = app
        .try_state::<SettingsStore>()
        .and_then(|store| store.get().locale);
    register_action_types(app, locale.as_deref());
    let handle = app.clone();
    if let Err(err) = app.notification().on_action(move |performed| {
        let Some(notification) = performed.notification() else {
            return;
        };
        let extra = notification.extra();
        if extra.get("kind").and_then(|value| value.as_str()) != Some("reminder") {
            return;
        }
        let idea_id = extra
            .get("ideaId")
            .and_then(|value| value.as_str())
            .filter(|id| safe_idea_id(id))
            .map(str::to_string);
        let all_day = extra
            .get("allDay")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false);
        match action_plan(performed.action_id(), all_day) {
            Some(ActionPlan::Open { confirm_done }) => {
                open_ideas_with(&handle, idea_id.as_deref(), confirm_done);
            }
            Some(ActionPlan::Snooze(until)) => {
                let (Some(idea_id), Some(engine)) =
                    (idea_id, handle.try_state::<Arc<ReminderEngine>>())
                else {
                    return;
                };
                let engine = Arc::clone(&engine);
                tauri::async_runtime::spawn(async move {
                    engine.snooze_from_toast(&idea_id, until).await;
                });
            }
            None => {}
        }
    }) {
        log::warn!("cannot register notification actions: {err}");
    }
}

/// The write side of the local API client, narrowed for tests.
pub trait IdeaWriter: Sync {
    fn request(
        &self,
        method: &'static str,
        path: &str,
        body: Option<&str>,
    ) -> impl std::future::Future<Output = AppResult<ApiResponse>> + Send;
}

impl IdeaWriter for ApiClient {
    fn request(
        &self,
        method: &'static str,
        path: &str,
        body: Option<&str>,
    ) -> impl std::future::Future<Output = AppResult<ApiResponse>> + Send {
        ApiClient::request(self, method, path, body)
    }
}

/// Path and body of a toast snooze. The protection is in the inputs:
/// `safe_idea_id` limits the id to a short `[A-Za-z0-9_-]` token, only the
/// two preset `until` phrases are accepted, and `validate_path` rejects
/// traversal and encoding tricks. `authorize(MAIN_WINDOW, ..)` checks nothing
/// today (the main window's policy is unrestricted); it is kept so a future
/// main-window policy applies to toast snoozes too.
pub fn snooze_request(idea_id: &str, until: &str) -> AppResult<(String, String)> {
    if !safe_idea_id(idea_id) {
        return Err(AppError::Message("invalid idea id".to_string()));
    }
    if until != UNTIL_HOUR && until != UNTIL_TOMORROW {
        return Err(AppError::Message(format!(
            "unsupported snooze phrase: {until:?}"
        )));
    }
    let path = crate::api::path::validate_path(&format!("/v1/ideas/{idea_id}/snooze"))?;
    crate::api::guard::authorize(MAIN_WINDOW, "POST", &path)?;
    let body = serde_json::json!({ "until": until }).to_string();
    Ok((path, body))
}

/// Sends `POST /v1/ideas/{id}/snooze` through the local API client, which
/// adds the bearer token and `X-Brain-Client: desktop`.
pub async fn snooze_idea<W: IdeaWriter>(writer: &W, idea_id: &str, until: &str) -> AppResult<()> {
    let (path, body) = snooze_request(idea_id, until)?;
    let response = writer.request("POST", &path, Some(&body)).await?;
    if (200..300).contains(&response.status) {
        Ok(())
    } else {
        Err(AppError::Api(format!(
            "snooze failed with HTTP {}",
            response.status
        )))
    }
}

fn safe_idea_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
}

/// Shows the window and navigates the WebView to the Ideas page. The id is
/// validated before it is interpolated into the hash.
pub fn open_ideas(app: &AppHandle, focus: Option<&str>) {
    open_ideas_with(app, focus, false);
}

/// [`open_ideas`], optionally asking the page to confirm "mark as done".
pub fn open_ideas_with(app: &AppHandle, focus: Option<&str>, confirm_done: bool) {
    crate::tray::show_main_window(app);
    let hash = ideas_hash(focus, confirm_done);
    if let Some(window) = main_window(app) {
        let _ = window.eval(format!("window.location.hash = {hash:?};"));
    }
    emit_main(app, EVENT_FOCUS, focus_event(focus, confirm_done));
}

/// Tray "New idea": open the page with the capture hint.
pub fn open_new_idea(app: &AppHandle) {
    crate::tray::show_main_window(app);
    if let Some(window) = main_window(app) {
        let _ = window.eval("window.location.hash = '#/ideas?new=1';");
    }
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemindersStatus {
    pub settings: ReminderSettings,
    /// Live plugin state: `granted` | `denied` | `prompt` (desktop never prompts).
    pub permission: String,
    pub today_count: u32,
    pub missed: Option<MissedEvent>,
    /// Last native-toast delivery failure, kept separate from `permission`.
    pub delivery_error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestNotificationResult {
    pub delivered: bool,
    pub permission: String,
    pub error: Option<String>,
}

#[derive(Default)]
struct Snapshot {
    today_count: u32,
    missed: Option<MissedEvent>,
    last_error: Option<String>,
    delivery_error: Option<String>,
}

impl Snapshot {
    /// With `hide_titles` on, the in-memory digest keeps ids and the count but
    /// no title, like the watermark file.
    fn apply_hide_titles(&mut self, hide_titles: bool) {
        if !hide_titles {
            return;
        }
        if let Some(missed) = self.missed.as_mut() {
            for item in &mut missed.items {
                item.title.clear();
            }
        }
    }
}

pub struct ReminderEngine {
    app: AppHandle,
    supervisor: Arc<Supervisor>,
    settings: SettingsStore,
    zone: Arc<dyn Zone>,
    notifier: Arc<dyn Notifier>,
    path: PathBuf,
    /// In-memory copy of the watermark. It is the source of truth for dedupe,
    /// so a failed disk write cannot re-notify every tick.
    watermark: Mutex<ReminderFile>,
    /// First-seen instant per trigger key in this run; `None` until the first
    /// successful tick, which only primes it (audit #24).
    seen: Mutex<Option<BTreeMap<String, i64>>>,
    save_error: Mutex<Option<String>>,
    snapshot: Mutex<Snapshot>,
    /// In-app banners for refused toasts, served to main on request (audit #26).
    fallbacks: Mutex<FallbackQueue>,
    wake: tokio::sync::Notify,
}

/// Engine-side [`TickEffects`]: native toast or in-app fallback, the digest
/// event to the main window, and the atomic watermark write.
struct EngineEffects<'a> {
    engine: &'a ReminderEngine,
    settings: &'a ReminderSettings,
}

impl TickEffects for EngineEffects<'_> {
    fn deliver(&mut self, fire: &Fire) {
        self.engine.deliver(fire, self.settings);
    }

    fn show_digest(&mut self, event: &MissedEvent) {
        self.engine.remember_missed(event.clone());
        emit_main(&self.engine.app, EVENT_MISSED, event.clone());
    }

    fn save(&mut self, file: &ReminderFile) -> AppResult<()> {
        file.save(&self.engine.path)
    }
}

impl ReminderEngine {
    pub fn start(
        app: AppHandle,
        supervisor: Arc<Supervisor>,
        settings: SettingsStore,
        app_data_dir: PathBuf,
    ) -> Arc<Self> {
        let notifier: Arc<dyn Notifier> = Arc::new(TauriNotifier { app: app.clone() });
        let path = app_data_dir.join("ideas-reminders.json");
        let watermark = ReminderFile::load(&path);
        // A digest shown before the last exit stays until it is dismissed.
        let snapshot = Snapshot {
            missed: watermark.missed(),
            ..Snapshot::default()
        };
        let engine = Arc::new(Self {
            app,
            supervisor,
            settings,
            zone: Arc::new(SystemZone),
            notifier,
            path,
            watermark: Mutex::new(watermark),
            seen: Mutex::new(None),
            save_error: Mutex::new(None),
            snapshot: Mutex::new(snapshot),
            fallbacks: Mutex::new(FallbackQueue::default()),
            wake: tokio::sync::Notify::new(),
        });
        let runner = Arc::clone(&engine);
        tauri::async_runtime::spawn(async move {
            runner.run().await;
        });
        engine
    }

    async fn run(self: Arc<Self>) {
        let launch_at = self.zone.now();
        loop {
            self.tick(launch_at).await;
            tokio::select! {
                () = tokio::time::sleep(Duration::from_secs(TICK_SECS)) => {}
                () = self.wake.notified() => {}
            }
        }
    }

    async fn tick(&self, launch_at: i64) {
        let settings = self.settings.get();
        if !settings.reminders.enabled {
            self.publish_counts(0);
            return;
        }
        let client = match self.supervisor.client().await {
            Ok(client) => client,
            Err(err) => {
                self.note_error(&err.to_string());
                return;
            }
        };
        let body = match client.get_json(IDEAS_POLL_PATH).await {
            Ok(body) => body,
            Err(err) => {
                self.note_error(&err.to_string());
                return;
            }
        };
        let page = match parse_ideas_page(&body) {
            Ok(page) => page,
            Err(err) => {
                self.note_error(&err.to_string());
                return;
            }
        };

        let now = self.zone.now();
        let local = local_from_epoch(self.zone.as_ref(), now);
        let quiet = settings.reminders.is_quiet(local.minute_of_day());
        let hide_titles = settings.reminders.hide_titles;
        let file = self.watermark.lock().unwrap().clone();
        let seen = self.seen.lock().unwrap().clone();
        let plan = plan_tick(PlanInput {
            now,
            launch_at,
            quiet,
            rows: &page.rows,
            notified: &file.notified,
            pending: &file.digest,
            shown: &file.shown_digest,
            seen: seen.as_ref(),
            truncated: page.is_truncated(),
            hide_titles,
            today: local.date,
            zone: self.zone.as_ref(),
        });
        *self.seen.lock().unwrap() = Some(plan.seen.clone());

        self.clear_error();
        self.publish_counts(plan.today_count);

        // Retry a previously failed write even when nothing changed, so a
        // recovered disk catches up; the in-memory state already prevents
        // duplicate notifications.
        let retry = self.save_error.lock().unwrap().is_some();
        let mut effects = EngineEffects {
            engine: self,
            settings: &settings.reminders,
        };
        match commit_tick(&self.watermark, &plan, hide_titles, retry, &mut effects) {
            Some(Ok(())) => self.clear_save_error(),
            Some(Err(err)) => self.record_save_error(&err.to_string()),
            None => {}
        }
    }

    fn deliver(&self, fire: &Fire, settings: &ReminderSettings) {
        let toast = reminder_toast(fire, settings);
        match deliver(self.notifier.as_ref(), &toast) {
            Delivery::Native => self.clear_delivery_error(),
            Delivery::InApp(reason) => {
                self.record_delivery_error(&reason);
                let fallback = FallbackReminder::from_fire(fire, settings.hide_titles);
                if self.fallbacks.lock().unwrap().push(fallback.clone()) {
                    // A nudge only: main re-reads the list on mount.
                    emit_main(&self.app, EVENT_IN_APP, fallback);
                }
            }
        }
    }

    /// The fallback banners for the main window.
    pub fn fallbacks(&self) -> Vec<FallbackReminder> {
        let hide_titles = self.settings.get().reminders.hide_titles;
        self.fallbacks.lock().unwrap().list(hide_titles)
    }

    pub fn dismiss_fallback(&self, key: &str) {
        self.fallbacks.lock().unwrap().dismiss(key);
    }

    /// Toast snooze: the same client and guard as a main-window request. A
    /// success clears the idea's banners, re-plans at once (the new due is a
    /// new watermark key) and tells main to refresh; a failure opens the idea
    /// so the click is not lost.
    pub async fn snooze_from_toast(&self, idea_id: &str, until: &str) {
        let result = match self.supervisor.client().await {
            Ok(client) => snooze_idea(&client, idea_id, until).await,
            Err(err) => Err(err),
        };
        match result {
            Ok(()) => {
                self.fallbacks.lock().unwrap().dismiss_idea(idea_id);
                self.wake.notify_one();
                emit_main(
                    &self.app,
                    EVENT_IDEAS_CHANGED,
                    focus_event(Some(idea_id), false),
                );
            }
            Err(err) => {
                log::warn!("reminder snooze failed: {err}");
                open_ideas(&self.app, Some(idea_id));
            }
        }
    }

    fn status(&self) -> RemindersStatus {
        let snapshot = self.snapshot.lock().unwrap();
        RemindersStatus {
            settings: self.settings.get().reminders,
            // Always ask the plugin again; a delivery error is not a denial.
            permission: self.notifier.permission().to_string(),
            today_count: snapshot.today_count,
            missed: snapshot.missed.clone(),
            delivery_error: snapshot.delivery_error.clone(),
        }
    }

    /// Validates and persists new reminder settings, then wakes the scheduler
    /// so enabling reminders does not wait for the next 30 s tick.
    pub fn apply_settings(&self, next: ReminderSettings) -> AppResult<RemindersStatus> {
        let hide_titles = next.hide_titles;
        self.settings.set_reminders(next)?;
        self.snapshot.lock().unwrap().apply_hide_titles(hide_titles);
        self.wake.notify_one();
        Ok(self.status())
    }

    /// Clears the digest banner and its persisted copy (audit #6).
    pub fn dismiss_digest(&self) {
        self.snapshot.lock().unwrap().missed = None;
        let file = {
            let mut file = self.watermark.lock().unwrap();
            if !file.dismiss_digest() {
                return;
            }
            file.clone()
        };
        match file.save(&self.path) {
            Ok(()) => self.clear_save_error(),
            Err(err) => self.record_save_error(&err.to_string()),
        }
    }

    pub fn today_count(&self) -> u32 {
        self.snapshot.lock().unwrap().today_count
    }

    pub fn test_notification(&self) -> TestNotificationResult {
        let settings = self.settings.get().reminders;
        let toast = Toast {
            id: 1,
            title: "LV24 Brain".to_string(),
            body: Some("Reminders are working.".to_string()),
            sound: settings.notify_sound,
            idea_id: None,
            trigger: "test".to_string(),
            kind: "test",
            action_type: None,
            all_day: false,
        };
        let permission = self.notifier.permission().to_string();
        match deliver(self.notifier.as_ref(), &toast) {
            Delivery::Native => {
                self.clear_delivery_error();
                TestNotificationResult {
                    delivered: true,
                    permission,
                    error: None,
                }
            }
            Delivery::InApp(reason) => {
                self.record_delivery_error(&reason);
                TestNotificationResult {
                    delivered: false,
                    permission,
                    error: Some(reason),
                }
            }
        }
    }

    fn publish_counts(&self, today_count: u32) {
        let changed = {
            let mut snapshot = self.snapshot.lock().unwrap();
            let changed = snapshot.today_count != today_count;
            snapshot.today_count = today_count;
            changed
        };
        if changed {
            crate::tray::refresh_reminders(&self.app, today_count);
        }
    }

    fn remember_missed(&self, event: MissedEvent) {
        self.snapshot.lock().unwrap().missed = Some(event);
    }

    /// Records a failed toast separately from the permission state. The
    /// Settings page shows this as a delivery warning, while `permission`
    /// always reflects a fresh check.
    fn record_delivery_error(&self, reason: &str) {
        if self.notifier.permission() == PermissionState::Denied {
            // The permission notice already explains the failure.
            return;
        }
        let mut snapshot = self.snapshot.lock().unwrap();
        if snapshot.delivery_error.as_deref() != Some(reason) {
            snapshot.delivery_error = Some(reason.to_string());
            log::warn!("desktop notifications could not be delivered: {reason}");
        }
    }

    fn clear_delivery_error(&self) {
        self.snapshot.lock().unwrap().delivery_error = None;
    }

    fn record_save_error(&self, reason: &str) {
        let mut error = self.save_error.lock().unwrap();
        if error.as_deref() != Some(reason) {
            *error = Some(reason.to_string());
            log::warn!("cannot save reminder watermark: {reason}");
        }
    }

    fn clear_save_error(&self) {
        *self.save_error.lock().unwrap() = None;
    }

    fn note_error(&self, message: &str) {
        let mut snapshot = self.snapshot.lock().unwrap();
        if snapshot.last_error.as_deref() != Some(message) {
            // A stopped agent is normal during startup and pause; keep it at
            // debug level and remember the last message to avoid log spam.
            log::debug!("reminder tick skipped: {message}");
            snapshot.last_error = Some(message.to_string());
        }
    }

    fn clear_error(&self) {
        self.snapshot.lock().unwrap().last_error = None;
    }
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn reminders_settings_get(engine: State<'_, Arc<ReminderEngine>>) -> RemindersStatus {
    engine.status()
}

#[tauri::command]
pub fn reminders_settings_set(
    engine: State<'_, Arc<ReminderEngine>>,
    settings: ReminderSettings,
) -> Result<RemindersStatus, String> {
    engine
        .apply_settings(settings)
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn reminders_dismiss_digest(engine: State<'_, Arc<ReminderEngine>>) {
    engine.dismiss_digest();
}

fn require_main(window: &WebviewWindow) -> Result<(), String> {
    if is_main_window(window.label()) {
        Ok(())
    } else {
        Err("reminder banners belong to the main window".to_string())
    }
}

/// Fallback banners for the main window; called on mount, so a reload keeps
/// them (audit #26). The capability grants it to `main` only.
#[tauri::command]
pub fn reminders_fallbacks_get(
    window: WebviewWindow,
    engine: State<'_, Arc<ReminderEngine>>,
) -> Result<Vec<FallbackReminder>, String> {
    require_main(&window)?;
    Ok(engine.fallbacks())
}

#[tauri::command]
pub fn reminders_fallback_dismiss(
    window: WebviewWindow,
    engine: State<'_, Arc<ReminderEngine>>,
    key: String,
) -> Result<(), String> {
    require_main(&window)?;
    engine.dismiss_fallback(&key);
    Ok(())
}

/// Async so Tauri runs it off the main thread: delivery reads the Windows
/// toast switch (a bounded WinRT query) before showing the test toast.
#[tauri::command]
pub async fn ideas_test_notification(
    engine: State<'_, Arc<ReminderEngine>>,
) -> Result<TestNotificationResult, String> {
    Ok(engine.test_notification())
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::ReminderSettings;

    /// Central European time with the 2026 DST window (Mar 29 - Oct 25).
    struct DstZone {
        now: i64,
    }

    impl Zone for DstZone {
        fn now(&self) -> i64 {
            self.now
        }

        fn offset_at(&self, epoch: i64) -> i32 {
            let start = days_from_civil(2026, 3, 29) * SECONDS_PER_DAY + 3600;
            let end = days_from_civil(2026, 10, 25) * SECONDS_PER_DAY + 3600;
            if epoch >= start && epoch < end {
                7200
            } else {
                3600
            }
        }
    }

    struct FixedZone {
        offset: i32,
    }

    impl Zone for FixedZone {
        fn now(&self) -> i64 {
            0
        }

        fn offset_at(&self, _epoch: i64) -> i32 {
            self.offset
        }
    }

    fn epoch(year: i64, month: u32, day: u32, hour: i64, minute: i64) -> i64 {
        days_from_civil(year, month, day) * SECONDS_PER_DAY + hour * 3600 + minute * 60
    }

    fn row(id: &str, due_at: Option<&str>, due_date: Option<&str>) -> IdeaReminder {
        IdeaReminder {
            idea_id: id.to_string(),
            title: format!("Idea {id}"),
            status: "open".to_string(),
            due_at: due_at.map(str::to_string),
            due_date: due_date.map(str::to_string),
            remind_before_minutes: None,
        }
    }

    fn plan_at(now: i64, launch_at: i64, rows: &[IdeaReminder], zone: &dyn Zone) -> Plan {
        let local = local_from_epoch(zone, now);
        plan_tick(PlanInput {
            now,
            launch_at,
            quiet: false,
            rows,
            notified: &BTreeMap::new(),
            pending: &[],
            shown: &[],
            seen: None,
            truncated: false,
            hide_titles: false,
            today: local.date,
            zone,
        })
    }

    #[test]
    fn civil_conversions_round_trip() {
        for date in [
            CivilDate {
                year: 1970,
                month: 1,
                day: 1,
            },
            CivilDate {
                year: 2026,
                month: 11,
                day: 27,
            },
            CivilDate {
                year: 2024,
                month: 2,
                day: 29,
            },
            CivilDate {
                year: 1999,
                month: 12,
                day: 31,
            },
        ] {
            assert_eq!(
                civil_from_days(days_from_civil(date.year, date.month, date.day)),
                date
            );
        }
    }

    #[test]
    fn rfc3339_parses_offsets_fractions_and_rejects_garbage() {
        let utc = epoch(2026, 11, 27, 15, 0);
        assert_eq!(parse_rfc3339("2026-11-27T15:00:00Z"), Some(utc));
        assert_eq!(parse_rfc3339("2026-11-27T18:00:00+03:00"), Some(utc));
        assert_eq!(parse_rfc3339("2026-11-27T10:00:00-05:00"), Some(utc));
        assert_eq!(parse_rfc3339("2026-11-27T15:00:00.123456Z"), Some(utc));
        assert_eq!(parse_rfc3339("2026-02-30T10:00:00Z"), None);
        assert_eq!(parse_rfc3339("2026-11-27 15:00:00Z"), Some(utc));
        assert_eq!(parse_rfc3339("not a date"), None);
        assert_eq!(parse_rfc3339("2026-11-27T15:00:00"), None);
    }

    #[test]
    fn parse_date_accepts_contract_dates_only() {
        assert_eq!(
            parse_date("2026-11-27"),
            Some(CivilDate {
                year: 2026,
                month: 11,
                day: 27,
            })
        );
        assert!(parse_date("2024-02-29").is_some());
        assert_eq!(parse_date("2026-02-29"), None);
        assert_eq!(parse_date("27.11.2026"), None);
        assert_eq!(parse_date("2026-13-01"), None);
    }

    #[test]
    fn timed_due_and_lead_fire_at_the_expected_instants() {
        let zone = FixedZone { offset: 3600 };
        let due = epoch(2026, 11, 27, 18, 0) - 3600; // 18:00 +01:00
        let mut idea = row("idea-a", Some("2026-11-27T18:00:00+01:00"), None);
        idea.remind_before_minutes = Some(120);
        let triggers = idea.triggers(&zone);
        assert_eq!(triggers.len(), 2);
        assert_eq!(triggers[0].kind, TriggerKind::Due);
        assert_eq!(triggers[0].fire_at, due);
        assert_eq!(triggers[0].due_key, "2026-11-27T18:00:00+01:00");
        assert_eq!(triggers[1].kind, TriggerKind::Lead);
        assert_eq!(triggers[1].fire_at, due - 7200);
    }

    #[test]
    fn all_day_due_is_0900_local_across_dst() {
        let spring = DstZone { now: 0 };
        let winter = DstZone { now: 0 };
        // 2026-11-27 is winter time in this fake zone (+01:00): 09:00 -> 08:00Z.
        let winter_due = epoch_from_local(
            &winter,
            CivilDate {
                year: 2026,
                month: 11,
                day: 27,
            },
            9,
            0,
        );
        assert_eq!(winter_due, epoch(2026, 11, 27, 8, 0));
        // 2026-07-01 is summer time (+02:00): 09:00 -> 07:00Z.
        let summer_due = epoch_from_local(
            &winter,
            CivilDate {
                year: 2026,
                month: 7,
                day: 1,
            },
            9,
            0,
        );
        assert_eq!(summer_due, epoch(2026, 7, 1, 7, 0));
        // The transition day itself still lands on 09:00 local.
        let transition = epoch_from_local(
            &spring,
            CivilDate {
                year: 2026,
                month: 3,
                day: 29,
            },
            9,
            0,
        );
        assert_eq!(local_from_epoch(&spring, transition).hour, 9);
        assert_eq!(local_from_epoch(&spring, transition).offset, 7200);

        let idea = row("idea-b", None, Some("2026-11-27"));
        let triggers = idea.triggers(&winter);
        assert_eq!(triggers[0].fire_at, winter_due);
    }

    #[test]
    fn quiet_hours_queue_a_digest_instead_of_a_toast() {
        let zone = FixedZone { offset: 0 };
        let now = epoch(2026, 11, 27, 23, 0);
        let rows = vec![row("idea-c", Some("2026-11-27T23:00:00Z"), None)];
        let local = local_from_epoch(&zone, now);
        let plan = plan_tick(PlanInput {
            now,
            launch_at: now - 3600,
            quiet: true,
            rows: &rows,
            notified: &BTreeMap::new(),
            pending: &[],
            shown: &[],
            seen: None,
            truncated: false,
            hide_titles: false,
            today: local.date,
            zone: &zone,
        });
        assert!(plan.toasts.is_empty());
        assert_eq!(plan.pending.len(), 1);
        assert!(plan.digest.is_none());

        let local = local_from_epoch(&zone, now);
        let open = plan_tick(PlanInput {
            now: now + 60,
            launch_at: now - 3600,
            quiet: false,
            rows: &rows,
            notified: &plan.notified,
            pending: &plan.pending,
            shown: &[],
            seen: None,
            truncated: false,
            hide_titles: false,
            today: local.date,
            zone: &zone,
        });
        assert!(open.toasts.is_empty());
        assert_eq!(open.digest.expect("digest").len(), 1);
        assert!(open.pending.is_empty());
    }

    #[test]
    fn all_day_due_with_a_lead_fires_the_day_before() {
        let zone = FixedZone { offset: 3600 };
        let mut idea = row("idea-all-day", None, Some("2026-11-27"));
        idea.remind_before_minutes = Some(1440);
        let triggers = idea.triggers(&zone);
        let due = epoch_from_local(
            &zone,
            CivilDate {
                year: 2026,
                month: 11,
                day: 27,
            },
            9,
            0,
        );
        assert_eq!(triggers[0].fire_at, due);
        assert_eq!(triggers[1].fire_at, due - SECONDS_PER_DAY);
        let lead_local = local_from_epoch(&zone, triggers[1].fire_at);
        assert_eq!(
            lead_local.date,
            CivilDate {
                year: 2026,
                month: 11,
                day: 26,
            }
        );
        assert_eq!(lead_local.hour, 9);
    }

    #[test]
    fn queued_digest_entries_are_cancelled_by_done_or_a_moved_due() {
        let zone = FixedZone { offset: 0 };
        let now = epoch(2026, 11, 28, 8, 0);
        let pending_item = |id: &str| PendingReminder {
            idea_id: id.to_string(),
            title: id.to_string(),
            due_key: "2026-11-27".to_string(),
            trigger: "due".to_string(),
            fire_at: epoch(2026, 11, 27, 9, 0),
        };
        let pending = vec![
            pending_item("idea-done"),
            pending_item("idea-moved"),
            pending_item("idea-live"),
        ];
        let mut done = row("idea-done", None, Some("2026-11-27"));
        done.status = "done".to_string();
        let rows = vec![
            done,
            // The due moved to the next day, so the old queued key is stale.
            row("idea-moved", None, Some("2026-11-28")),
            row("idea-live", None, Some("2026-11-27")),
        ];
        let today = local_from_epoch(&zone, now).date;

        let quiet = plan_tick(PlanInput {
            now,
            launch_at: now - 3600,
            quiet: true,
            rows: &rows,
            notified: &BTreeMap::new(),
            pending: &pending,
            shown: &[],
            seen: None,
            truncated: false,
            hide_titles: false,
            today,
            zone: &zone,
        });
        assert!(quiet.digest.is_none());
        assert_eq!(quiet.pending.len(), 1);
        assert_eq!(quiet.pending[0].idea_id, "idea-live");

        let open = plan_tick(PlanInput {
            now,
            launch_at: now - 3600,
            quiet: false,
            rows: &rows,
            notified: &BTreeMap::new(),
            pending: &pending,
            shown: &[],
            seen: None,
            truncated: false,
            hide_titles: false,
            today,
            zone: &zone,
        });
        let digest = open.digest.expect("digest");
        assert_eq!(digest.len(), 1);
        assert_eq!(digest[0].idea_id, "idea-live");
    }

    #[test]
    fn a_launch_during_quiet_hours_defers_the_digest_until_the_window_ends() {
        let zone = FixedZone { offset: 0 };
        let launch_at = epoch(2026, 11, 27, 21, 0);
        let evening = epoch(2026, 11, 27, 22, 1);
        let rows = vec![row("idea-quiet", Some("2026-11-27T22:00:00Z"), None)];
        let evening_plan = plan_tick(PlanInput {
            now: evening,
            launch_at,
            quiet: true,
            rows: &rows,
            notified: &BTreeMap::new(),
            pending: &[],
            shown: &[],
            seen: None,
            truncated: false,
            hide_titles: false,
            today: local_from_epoch(&zone, evening).date,
            zone: &zone,
        });
        assert!(evening_plan.toasts.is_empty());
        assert!(evening_plan.digest.is_none());
        assert_eq!(evening_plan.pending.len(), 1);

        // 08:05 the next morning is outside the default quiet window.
        let morning = epoch(2026, 11, 28, 8, 5);
        let morning_plan = plan_tick(PlanInput {
            now: morning,
            launch_at,
            quiet: false,
            rows: &rows,
            notified: &evening_plan.notified,
            pending: &evening_plan.pending,
            shown: &[],
            seen: None,
            truncated: false,
            hide_titles: false,
            today: local_from_epoch(&zone, morning).date,
            zone: &zone,
        });
        assert!(morning_plan.toasts.is_empty());
        let digest = morning_plan.digest.expect("digest");
        assert_eq!(missed_event(&digest).count, 1);
    }

    #[test]
    fn missed_triggers_become_one_digest_counted_per_idea() {
        let zone = FixedZone { offset: 0 };
        let now = epoch(2026, 11, 27, 12, 0);
        let mut idea = row("idea-d", Some("2026-11-27T09:00:00Z"), None);
        idea.remind_before_minutes = Some(60);
        let rows = vec![
            idea,
            row("idea-e", Some("2026-11-27T10:00:00Z"), None),
            row("idea-f", Some("2026-11-27T13:00:00Z"), None),
        ];
        // App launched at noon: both triggers of idea-d and the due of idea-e
        // were missed while it was closed; idea-f is still in the future.
        let plan = plan_at(now, now, &rows, &zone);
        assert!(plan.toasts.is_empty());
        let digest = plan.digest.expect("digest");
        assert_eq!(digest.len(), 3);
        let event = missed_event(&digest);
        assert_eq!(event.count, 2);
        assert_eq!(event.items.len(), 2);
        assert_eq!(event.items[0].id, "idea-d");
        assert_eq!(event.items[1].id, "idea-e");
    }

    #[test]
    fn a_live_trigger_toasts_once_and_is_deduped() {
        let zone = FixedZone { offset: 0 };
        let now = epoch(2026, 11, 27, 12, 0);
        let rows = vec![row("idea-g", Some("2026-11-27T12:00:00Z"), None)];
        let plan = plan_at(now, now - 60, &rows, &zone);
        assert_eq!(plan.toasts.len(), 1);
        assert_eq!(plan.toasts[0].idea_id, "idea-g");
        assert!(plan.toasts[0]
            .key
            .starts_with("idea-g|2026-11-27T12:00:00Z|due"));

        let again = plan_tick(PlanInput {
            now: now + 30,
            launch_at: now - 60,
            quiet: false,
            rows: &rows,
            notified: &plan.notified,
            pending: &plan.pending,
            shown: &[],
            seen: None,
            truncated: false,
            hide_titles: false,
            today: local_from_epoch(&zone, now).date,
            zone: &zone,
        });
        assert!(again.toasts.is_empty());
        assert!(again.digest.is_none());
    }

    #[test]
    fn changing_the_due_resets_the_key_and_done_cancels_it() {
        let zone = FixedZone { offset: 0 };
        let now = epoch(2026, 11, 27, 12, 0);
        let first = plan_at(
            now,
            now - 60,
            &[row("idea-h", Some("2026-11-27T12:00:00Z"), None)],
            &zone,
        );
        assert_eq!(first.toasts.len(), 1);

        let moved = plan_tick(PlanInput {
            now: now + 30,
            launch_at: now - 60,
            quiet: false,
            rows: &[row("idea-h", Some("2026-11-27T12:30:00Z"), None)],
            notified: &first.notified,
            pending: &[],
            shown: &[],
            seen: None,
            truncated: false,
            hide_titles: false,
            today: local_from_epoch(&zone, now).date,
            zone: &zone,
        });
        // The new due is in the future, but the old watermark is gone.
        assert!(moved.toasts.is_empty());
        assert!(!moved.notified.keys().any(|key| key.contains("12:00:00")));

        let done = {
            let mut idea = row("idea-h", Some("2026-11-27T12:00:00Z"), None);
            idea.status = "done".to_string();
            idea
        };
        let closed = plan_tick(PlanInput {
            now: now + 3600,
            launch_at: now - 60,
            quiet: false,
            rows: &[done],
            notified: &first.notified,
            pending: &[],
            shown: &[],
            seen: None,
            truncated: false,
            hide_titles: false,
            today: local_from_epoch(&zone, now).date,
            zone: &zone,
        });
        assert!(closed.notified.is_empty());
        assert!(closed.toasts.is_empty());
    }

    #[test]
    fn a_trigger_that_is_late_while_running_joins_the_digest() {
        let zone = FixedZone { offset: 0 };
        let now = epoch(2026, 11, 27, 12, 0);
        let rows = vec![row("idea-i", Some("2026-11-27T11:00:00Z"), None)];
        // Launch was long ago, but the tick only arrives an hour after the fire.
        let plan = plan_at(now, now - 7200, &rows, &zone);
        assert!(plan.toasts.is_empty());
        assert_eq!(plan.digest.expect("digest").len(), 1);
    }

    #[test]
    fn today_count_uses_the_local_calendar_day() {
        let zone = FixedZone { offset: 3 * 3600 };
        // 22:30Z is already 01:30 next day at +03:00.
        let now = epoch(2026, 11, 27, 22, 30);
        let rows = vec![
            row("idea-j", Some("2026-11-28T01:00:00+03:00"), None),
            row("idea-k", None, Some("2026-11-28")),
            row("idea-l", None, Some("2026-11-27")),
            row("idea-m", None, Some("2026-11-28")),
        ];
        let plan = plan_at(now, now, &rows, &zone);
        assert_eq!(plan.today_count, 3);
    }

    #[test]
    fn parse_ideas_reads_open_rows_and_skips_the_rest() {
        let body = serde_json::json!({
            "ideas": [
                {"id": "idea-a", "title": "A", "status": "open", "due_at": "2026-11-27T18:00:00+03:00"},
                {"id": "idea-b", "title": "B", "status": "doing", "due_date": "2026-11-27", "remind_before_minutes": 0},
                {"id": "", "title": "broken"},
                {"id": "idea-c", "title": "C", "status": "done"}
            ],
            "problems": []
        });
        let ideas = parse_ideas(&body).unwrap();
        assert_eq!(ideas.len(), 3);
        assert!(ideas.iter().any(|idea| idea.idea_id == "idea-b"));
        let b = ideas.iter().find(|idea| idea.idea_id == "idea-b").unwrap();
        assert_eq!(b.remind_before_minutes, None);
        assert!(parse_ideas(&serde_json::json!({})).is_err());
    }

    #[test]
    fn watermark_round_trips_and_corrupt_files_start_empty() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("agent/ideas-reminders.json");
        let mut file = ReminderFile::default();
        file.notified
            .insert("idea-a|2026-11-27|due".to_string(), 123);
        file.digest.push(PendingReminder {
            idea_id: "idea-a".to_string(),
            title: "A".to_string(),
            due_key: "2026-11-27".to_string(),
            trigger: "due".to_string(),
            fire_at: 123,
        });
        file.save(&path).unwrap();
        let loaded = ReminderFile::load(&path);
        assert_eq!(loaded.version, 1);
        assert_eq!(loaded.notified.get("idea-a|2026-11-27|due"), Some(&123));
        assert_eq!(loaded.digest.len(), 1);

        fs::write(&path, "{broken").unwrap();
        assert_eq!(ReminderFile::load(&path), ReminderFile::default());
    }

    struct FakeNotifier {
        permission: PermissionState,
        result: Result<(), String>,
    }

    impl Notifier for FakeNotifier {
        fn permission(&self) -> PermissionState {
            self.permission
        }

        fn notify(&self, _toast: &Toast) -> Result<(), String> {
            self.result.clone()
        }
    }

    fn toast() -> Toast {
        Toast {
            id: 1,
            title: "Idea".to_string(),
            body: None,
            sound: true,
            idea_id: Some("idea-a".to_string()),
            trigger: "due".to_string(),
            kind: "reminder",
            action_type: Some(ACTION_TYPE_TIMED),
            all_day: false,
        }
    }

    #[test]
    fn permission_denied_falls_back_to_the_in_app_banner() {
        let denied = FakeNotifier {
            permission: PermissionState::Denied,
            result: Ok(()),
        };
        assert_eq!(
            deliver(&denied, &toast()),
            Delivery::InApp("notifications are blocked".to_string())
        );

        let failed = FakeNotifier {
            permission: PermissionState::Granted,
            result: Err("toast failed".to_string()),
        };
        assert_eq!(
            deliver(&failed, &toast()),
            Delivery::InApp("toast failed".to_string())
        );

        let granted = FakeNotifier {
            permission: PermissionState::Granted,
            result: Ok(()),
        };
        assert_eq!(deliver(&granted, &toast()), Delivery::Native);
    }

    /// A notifier whose OS toast switch is faked; `notify` counts calls.
    struct SwitchNotifier {
        setting: ToastSetting,
        shown: std::sync::atomic::AtomicU32,
    }

    impl Notifier for SwitchNotifier {
        fn permission(&self) -> PermissionState {
            // What the pinned plugin reports on Windows, whatever the OS says.
            PermissionState::Granted
        }

        fn toast_setting(&self) -> ToastSetting {
            self.setting
        }

        fn notify(&self, _toast: &Toast) -> Result<(), String> {
            self.shown.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        }
    }

    fn switch(setting: ToastSetting) -> SwitchNotifier {
        SwitchNotifier {
            setting,
            shown: std::sync::atomic::AtomicU32::new(0),
        }
    }

    #[test]
    fn a_toast_switched_off_in_the_os_goes_to_the_in_app_banner() {
        let off = switch(ToastSetting::Disabled(
            "turned off for this app in Windows Settings",
        ));
        assert_eq!(
            deliver(&off, &toast()),
            Delivery::InApp(
                "notifications are turned off for this app in Windows Settings".to_string()
            )
        );
        assert_eq!(
            off.shown.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "no toast"
        );

        for setting in [ToastSetting::Enabled, ToastSetting::Unknown] {
            let on = switch(setting);
            assert_eq!(deliver(&on, &toast()), Delivery::Native, "{setting:?}");
            assert_eq!(on.shown.load(std::sync::atomic::Ordering::SeqCst), 1);
        }
    }

    #[test]
    fn toast_ids_are_stable_and_positive() {
        let first = toast_id("idea-a|2026-11-27T18:00:00+03:00|due");
        assert_eq!(first, toast_id("idea-a|2026-11-27T18:00:00+03:00|due"));
        assert!(first >= 0);
        assert_ne!(first, toast_id("idea-a|2026-11-27T18:00:00+03:00|lead"));
    }

    #[test]
    fn only_record_safe_idea_ids_are_used_in_navigation() {
        assert!(safe_idea_id("idea-01J8ZQ4T7X9Y2M3N4P5Q6R7S8T"));
        assert!(!safe_idea_id("idea-a'; alert(1); //"));
        assert!(!safe_idea_id(""));
        assert!(!safe_idea_id("idea with space"));
    }

    #[test]
    fn reminder_settings_defaults_match_the_spec() {
        let settings = ReminderSettings::default();
        assert!(settings.enabled);
        assert_eq!(settings.default_lead_minutes, 10);
        assert_eq!(settings.quiet_hours_start, "22:00");
        assert_eq!(settings.quiet_hours_end, "08:00");
        assert!(!settings.hide_titles);
        assert!(settings.notify_sound);
    }

    #[test]
    fn reminder_settings_json_matches_the_webview_contract() {
        let value = serde_json::to_value(ReminderSettings::default()).unwrap();
        assert_eq!(value["remindersEnabled"], true);
        assert_eq!(value["defaultLeadMinutes"], 10);
        assert_eq!(value["quietHoursStart"], "22:00");
        assert_eq!(value["quietHoursEnd"], "08:00");
        assert_eq!(value["hideTitles"], false);
        assert_eq!(value["notifySound"], true);
    }

    #[test]
    fn emitted_events_use_camel_case_json() {
        let focus = serde_json::to_value(focus_event(Some("idea-a"), false)).unwrap();
        assert_eq!(focus["ideaId"], "idea-a");
        assert_eq!(focus["confirmDone"], false);

        let missed = missed_event(&[PendingReminder {
            idea_id: "idea-a".to_string(),
            title: "A".to_string(),
            due_key: "2026-11-27".to_string(),
            trigger: "lead".to_string(),
            fire_at: 1,
        }]);
        let value = serde_json::to_value(missed).unwrap();
        assert_eq!(value["count"], 1);
        assert_eq!(value["items"][0]["id"], "idea-a");
        assert_eq!(value["items"][0]["title"], "A");

        let fallback = serde_json::to_value(FallbackReminder {
            key: "idea-a|2026-11-27|lead".to_string(),
            idea_id: Some("idea-a".to_string()),
            title: None,
            trigger: "lead".to_string(),
            all_day: true,
        })
        .unwrap();
        assert_eq!(fallback["ideaId"], "idea-a");
        assert!(fallback["title"].is_null());
        assert_eq!(fallback["trigger"], "lead");
    }

    #[test]
    fn status_json_keeps_permission_and_delivery_error_separate() {
        let value = serde_json::to_value(RemindersStatus {
            settings: ReminderSettings::default(),
            permission: "granted".to_string(),
            today_count: 2,
            missed: None,
            delivery_error: Some("toast failed".to_string()),
        })
        .unwrap();
        assert_eq!(value["permission"], "granted");
        assert_eq!(value["deliveryError"], "toast failed");
        assert_eq!(value["todayCount"], 2);
        assert!(value.get("openCount").is_none());
    }

    // -- Task 14: audit #6, #7, #24, #25, #27, P3 titles, due-state contract --

    fn pending_entry(id: &str, title: &str) -> PendingReminder {
        PendingReminder {
            idea_id: id.to_string(),
            title: title.to_string(),
            due_key: "2026-11-27T09:00:00Z".to_string(),
            trigger: "due".to_string(),
            fire_at: epoch(2026, 11, 27, 9, 0),
        }
    }

    struct Tick<'a> {
        now: i64,
        launch_at: i64,
        quiet: bool,
        rows: &'a [IdeaReminder],
        file: &'a ReminderFile,
        seen: Option<&'a BTreeMap<String, i64>>,
        truncated: bool,
        hide_titles: bool,
    }

    fn run_tick(tick: Tick<'_>, zone: &dyn Zone) -> Plan {
        plan_tick(PlanInput {
            now: tick.now,
            launch_at: tick.launch_at,
            quiet: tick.quiet,
            rows: tick.rows,
            notified: &tick.file.notified,
            pending: &tick.file.digest,
            shown: &tick.file.shown_digest,
            seen: tick.seen,
            truncated: tick.truncated,
            hide_titles: tick.hide_titles,
            today: local_from_epoch(zone, tick.now).date,
            zone,
        })
    }

    #[derive(Default)]
    struct RecordingEffects {
        log: Vec<String>,
        path: Option<PathBuf>,
    }

    impl TickEffects for RecordingEffects {
        fn deliver(&mut self, fire: &Fire) {
            self.log.push(format!("deliver {}", fire.key));
        }

        fn show_digest(&mut self, event: &MissedEvent) {
            self.log.push(format!("digest {}", event.count));
        }

        fn save(&mut self, file: &ReminderFile) -> AppResult<()> {
            self.log.push("save".to_string());
            match &self.path {
                Some(path) => file.save(path),
                None => Ok(()),
            }
        }
    }

    #[test]
    fn reminder_poll_skips_the_problem_scan() {
        assert!(IDEAS_POLL_PATH.starts_with("/v1/ideas?"));
        assert!(IDEAS_POLL_PATH.contains("problems=false"));
        assert!(IDEAS_POLL_PATH.contains("status=open,doing"));
        assert!(crate::api::path::validate_path(IDEAS_POLL_PATH).is_ok());
    }

    #[test]
    fn parse_ideas_page_reads_the_engine_total() {
        let body = serde_json::json!({
            "ideas": [{"id": "idea-a", "status": "open"}],
            "total": 1500
        });
        let page = parse_ideas_page(&body).unwrap();
        assert_eq!(page.rows.len(), 1);
        assert_eq!(page.total, 1500);
        // An engine without `total` is read as an untruncated page.
        let page = parse_ideas_page(&serde_json::json!({"ideas": []})).unwrap();
        assert_eq!(page.total, 0);
    }

    #[test]
    fn digest_survives_restart_until_dismissed() {
        let zone = FixedZone { offset: 0 };
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ideas-reminders.json");
        let now = epoch(2026, 11, 27, 12, 0);
        let rows = vec![row("idea-a", Some("2026-11-27T09:00:00Z"), None)];

        // Launch tick: the 09:00 due was missed while the app was closed.
        let watermark = Mutex::new(ReminderFile::default());
        let plan = run_tick(
            Tick {
                now,
                launch_at: now,
                quiet: false,
                rows: &rows,
                file: &ReminderFile::default(),
                seen: None,
                truncated: false,
                hide_titles: false,
            },
            &zone,
        );
        assert_eq!(plan.digest.as_ref().map(Vec::len), Some(1));
        let mut effects = RecordingEffects {
            path: Some(path.clone()),
            ..RecordingEffects::default()
        };
        commit_tick(&watermark, &plan, false, false, &mut effects)
            .expect("saved")
            .unwrap();

        // Restart before the banner was dismissed: the digest is still there.
        let restarted = ReminderFile::load(&path);
        let missed = restarted.missed().expect("digest survives a restart");
        assert_eq!(missed.count, 1);
        assert_eq!(missed.items[0].id, "idea-a");

        // A later tick with nothing new keeps it until dismissal.
        let later = run_tick(
            Tick {
                now: now + 30,
                launch_at: now + 10,
                quiet: false,
                rows: &rows,
                file: &restarted,
                seen: None,
                truncated: false,
                hide_titles: false,
            },
            &zone,
        );
        assert!(later.digest.is_none());
        assert_eq!(later.shown.len(), 1);
        let watermark = Mutex::new(restarted);
        let mut effects = RecordingEffects {
            path: Some(path.clone()),
            ..RecordingEffects::default()
        };
        commit_tick(&watermark, &later, false, false, &mut effects);
        assert!(ReminderFile::load(&path).missed().is_some());

        // Dismiss clears it on disk.
        let mut file = watermark.lock().unwrap().clone();
        file.dismiss_digest();
        file.save(&path).unwrap();
        let after = ReminderFile::load(&path);
        assert!(after.missed().is_none());
        assert!(after.shown_digest.is_empty());
        // The notified key stays, so dismissing never re-fires the reminder.
        assert!(after
            .notified
            .contains_key("idea-a|2026-11-27T09:00:00Z|due"));
    }

    #[test]
    fn deliver_before_watermark_save() {
        let zone = FixedZone { offset: 0 };
        let now = epoch(2026, 11, 27, 12, 0);
        let rows = vec![
            row("idea-live", Some("2026-11-27T12:00:00Z"), None),
            row("idea-old", Some("2026-11-27T09:00:00Z"), None),
        ];
        let plan = run_tick(
            Tick {
                now,
                launch_at: now - 7200,
                quiet: false,
                rows: &rows,
                file: &ReminderFile::default(),
                seen: Some(&BTreeMap::new()),
                truncated: false,
                hide_titles: false,
            },
            &zone,
        );
        let watermark = Mutex::new(ReminderFile::default());
        let mut effects = RecordingEffects::default();
        commit_tick(&watermark, &plan, false, false, &mut effects)
            .expect("saved")
            .unwrap();
        assert_eq!(
            effects.log,
            vec![
                "deliver idea-live|2026-11-27T12:00:00Z|due".to_string(),
                "digest 1".to_string(),
                "save".to_string(),
            ]
        );
        // The in-memory watermark is updated before delivery, so a concurrent
        // tick cannot fire the same key twice.
        assert!(watermark
            .lock()
            .unwrap()
            .notified
            .contains_key("idea-live|2026-11-27T12:00:00Z|due"));
    }

    #[test]
    fn lead_added_inside_window_is_a_live_toast_not_a_digest() {
        let zone = FixedZone { offset: 0 };
        let launch_at = epoch(2026, 11, 27, 8, 0);
        let first = epoch(2026, 11, 27, 11, 58);
        // The app is running and has polled before; the idea does not exist yet.
        let primed = run_tick(
            Tick {
                now: first,
                launch_at,
                quiet: false,
                rows: &[],
                file: &ReminderFile::default(),
                seen: None,
                truncated: false,
                hide_titles: false,
            },
            &zone,
        );

        // The user adds an idea due 12:05 with the default 10 min lead; by the
        // next tick (12:03:30) the lead instant (11:55) is minutes in the past.
        let now = first + 30 + 60 * 5;
        let mut idea = row("idea-new", Some("2026-11-27T12:05:00Z"), None);
        idea.remind_before_minutes = Some(10);
        let rows = vec![idea];
        let plan = run_tick(
            Tick {
                now,
                launch_at,
                quiet: false,
                rows: &rows,
                file: &ReminderFile::default(),
                seen: Some(&primed.seen),
                truncated: false,
                hide_titles: false,
            },
            &zone,
        );
        assert_eq!(plan.toasts.len(), 1, "a live lead toast");
        assert_eq!(plan.toasts[0].trigger, "lead");
        assert!(plan.digest.is_none(), "not a missed digest");
        assert!(plan.pending.is_empty());

        // The same idea observed for the first time on the launch tick was
        // created while the app was closed: its lead is missed, not live.
        let at_launch = run_tick(
            Tick {
                now,
                launch_at: now,
                quiet: false,
                rows: &rows,
                file: &ReminderFile::default(),
                seen: None,
                truncated: false,
                hide_titles: false,
            },
            &zone,
        );
        assert!(at_launch.toasts.is_empty());
        assert_eq!(at_launch.digest.map(|items| items.len()), Some(1));

        // A lead first seen after its due instant passed is not live either.
        let past_due = epoch(2026, 11, 27, 12, 10);
        let late = run_tick(
            Tick {
                now: past_due,
                launch_at,
                quiet: false,
                rows: &rows,
                file: &ReminderFile::default(),
                seen: Some(&primed.seen),
                truncated: false,
                hide_titles: false,
            },
            &zone,
        );
        assert!(late.toasts.iter().all(|fire| fire.trigger != "lead"));
    }

    #[test]
    fn truncated_page_keeps_existing_keys() {
        let zone = FixedZone { offset: 0 };
        let now = epoch(2026, 11, 27, 12, 0);
        let mut file = ReminderFile::default();
        file.notified.insert(
            "idea-off-page|2026-11-27T09:00:00Z|due".to_string(),
            now - 3600,
        );
        file.notified.insert(
            "idea-on-page|2026-11-27T09:00:00Z|due".to_string(),
            now - 3600,
        );
        file.digest.push(pending_entry("idea-off-page", "Off"));
        // idea-on-page moved its due, so its old key is stale even when the
        // page is truncated.
        let rows = vec![row("idea-on-page", Some("2026-11-28T09:00:00Z"), None)];

        let truncated = run_tick(
            Tick {
                now,
                launch_at: now - 7200,
                quiet: true,
                rows: &rows,
                file: &file,
                seen: Some(&BTreeMap::new()),
                truncated: true,
                hide_titles: false,
            },
            &zone,
        );
        assert!(truncated
            .notified
            .contains_key("idea-off-page|2026-11-27T09:00:00Z|due"));
        assert!(!truncated
            .notified
            .contains_key("idea-on-page|2026-11-27T09:00:00Z|due"));
        assert_eq!(truncated.pending.len(), 1);

        // A complete page still drops keys of ideas that left it.
        let complete = run_tick(
            Tick {
                now,
                launch_at: now - 7200,
                quiet: true,
                rows: &rows,
                file: &file,
                seen: Some(&BTreeMap::new()),
                truncated: false,
                hide_titles: false,
            },
            &zone,
        );
        assert!(complete.notified.is_empty());
        assert!(complete.pending.is_empty());
    }

    #[test]
    fn enabling_hide_titles_clears_missed_titles_in_memory() {
        let mut snapshot = Snapshot {
            missed: Some(MissedEvent {
                count: 1,
                items: vec![MissedItem {
                    id: "idea-a".to_string(),
                    title: "Secret plan alpha".to_string(),
                }],
            }),
            ..Snapshot::default()
        };
        snapshot.apply_hide_titles(false);
        assert_eq!(
            snapshot.missed.as_ref().unwrap().items[0].title,
            "Secret plan alpha"
        );

        snapshot.apply_hide_titles(true);
        let missed = snapshot.missed.as_ref().unwrap();
        assert_eq!(missed.count, 1);
        assert_eq!(missed.items[0].id, "idea-a");
        assert!(missed.items[0].title.is_empty());
    }

    #[test]
    fn hide_titles_watermark_has_no_titles() {
        let zone = FixedZone { offset: 0 };
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ideas-reminders.json");
        let now = epoch(2026, 11, 27, 23, 0);
        let mut secret = row("idea-a", Some("2026-11-27T23:00:00Z"), None);
        secret.title = "Secret plan alpha".to_string();
        let mut missed = row("idea-b", Some("2026-11-27T20:00:00Z"), None);
        missed.title = "Secret plan beta".to_string();
        let rows = vec![secret, missed];

        // A file written before hide_titles was enabled.
        let mut old = ReminderFile::default();
        old.digest.push(PendingReminder {
            due_key: "2026-11-27T20:00:00Z".to_string(),
            fire_at: epoch(2026, 11, 27, 20, 0),
            ..pending_entry("idea-b", "Secret plan gamma")
        });

        let quiet = run_tick(
            Tick {
                now,
                launch_at: now - 7200,
                quiet: true,
                rows: &rows,
                file: &old,
                seen: Some(&BTreeMap::new()),
                truncated: false,
                hide_titles: true,
            },
            &zone,
        );
        let watermark = Mutex::new(old);
        let mut effects = RecordingEffects {
            path: Some(path.clone()),
            ..RecordingEffects::default()
        };
        commit_tick(&watermark, &quiet, true, false, &mut effects)
            .expect("saved")
            .unwrap();
        let raw = fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("Secret plan"), "{raw}");
        assert!(!raw.contains("\"title\""), "{raw}");
        assert!(raw.contains("idea-a"), "{raw}");
        assert!(raw.contains("idea-b"), "{raw}");
    }

    /// Test zone for the fixture's IANA names. Minsk has no DST (+03:00); New
    /// York follows the US rule (second Sunday of March 02:00 EST to the first
    /// Sunday of November 02:00 EDT). The repo has no tz database crate.
    struct FixtureZone {
        tz: String,
    }

    fn nth_sunday(year: i64, month: u32, nth: i64) -> i64 {
        let first = days_from_civil(year, month, 1);
        // 1970-01-01 was a Thursday: (days + 4) mod 7 == 0 is a Sunday.
        let to_sunday = (7 - (first + 4).rem_euclid(7)) % 7;
        first + to_sunday + 7 * (nth - 1)
    }

    impl Zone for FixtureZone {
        fn now(&self) -> i64 {
            0
        }

        fn offset_at(&self, epoch: i64) -> i32 {
            match self.tz.as_str() {
                "Europe/Minsk" => 3 * 3600,
                "America/New_York" => {
                    let year = civil_from_days(epoch.div_euclid(SECONDS_PER_DAY)).year;
                    let start = nth_sunday(year, 3, 2) * SECONDS_PER_DAY + 7 * 3600;
                    let end = nth_sunday(year, 11, 1) * SECONDS_PER_DAY + 6 * 3600;
                    if epoch >= start && epoch < end {
                        -4 * 3600
                    } else {
                        -5 * 3600
                    }
                }
                other => panic!("fixture zone {other} is not modelled"),
            }
        }
    }

    #[test]
    fn fixture_zone_matches_the_2026_new_york_transitions() {
        let zone = FixtureZone {
            tz: "America/New_York".to_string(),
        };
        let spring = parse_rfc3339("2026-03-08T07:00:00Z").unwrap();
        assert_eq!(zone.offset_at(spring - 1), -5 * 3600);
        assert_eq!(zone.offset_at(spring), -4 * 3600);
        let fall = parse_rfc3339("2026-11-01T06:00:00Z").unwrap();
        assert_eq!(zone.offset_at(fall - 1), -4 * 3600);
        assert_eq!(zone.offset_at(fall), -5 * 3600);
    }

    #[test]
    fn due_state_matches_engine_fixture() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../src/entities/ideas/model/__fixtures__/idea-due-state.v1.json"
        ))
        .expect("fixture is JSON");
        let cases = fixture.as_array().expect("fixture is an array");
        assert!(!cases.is_empty());
        let text = |case: &serde_json::Value, key: &str| {
            case.get(key)
                .and_then(serde_json::Value::as_str)
                .map(str::to_string)
        };
        let mut failures = Vec::new();
        for case in cases {
            let name = text(case, "name").expect("name");
            let zone = FixtureZone {
                tz: text(case, "tz").expect("tz"),
            };
            let now = parse_rfc3339(&text(case, "now").expect("now")).expect("now parses");
            let status = text(case, "status").expect("status");
            let due_at = text(case, "due_at");
            let due_date = text(case, "due_date");
            let want = text(case, "want").expect("want");
            let got = due_state(&status, due_at.as_deref(), due_date.as_deref(), now, &zone);
            if got.as_str() != want {
                failures.push(format!("{name}: want {want}, got {}", got.as_str()));
            }
        }
        assert!(failures.is_empty(), "{failures:#?}");
    }

    #[test]
    fn a_dismissal_during_planning_stays_dismissed() {
        let zone = FixedZone { offset: 0 };
        let now = epoch(2026, 11, 27, 12, 0);
        let rows = vec![row("idea-a", Some("2026-11-27T09:00:00Z"), None)];
        let mut file = ReminderFile::default();
        file.notified
            .insert("idea-a|2026-11-27T09:00:00Z|due".to_string(), now - 60);
        file.shown_digest.push(pending_entry("idea-a", "A"));
        // The tick plans from a snapshot that still shows the digest...
        let plan = run_tick(
            Tick {
                now,
                launch_at: now - 600,
                quiet: false,
                rows: &rows,
                file: &file,
                seen: Some(&BTreeMap::new()),
                truncated: false,
                hide_titles: false,
            },
            &zone,
        );
        assert_eq!(plan.shown.len(), 1);
        // ...while the user dismisses it before the plan is applied.
        file.dismiss_digest();
        let watermark = Mutex::new(file);
        commit_tick(
            &watermark,
            &plan,
            false,
            false,
            &mut RecordingEffects::default(),
        );
        assert!(watermark.lock().unwrap().missed().is_none());
    }

    // -- Task 22: K4 reminder actions and audit #26 (fallbacks in Rust state) --

    #[derive(Default)]
    struct FakeWriter {
        status: u16,
        calls: Mutex<Vec<(String, String, Option<String>)>>,
    }

    impl FakeWriter {
        fn answering(status: u16) -> Self {
            Self {
                status,
                ..Self::default()
            }
        }

        fn calls(&self) -> Vec<(String, String, Option<String>)> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl IdeaWriter for FakeWriter {
        fn request(
            &self,
            method: &'static str,
            path: &str,
            body: Option<&str>,
        ) -> impl std::future::Future<Output = AppResult<ApiResponse>> + Send {
            self.calls.lock().unwrap().push((
                method.to_string(),
                path.to_string(),
                body.map(str::to_string),
            ));
            let status = self.status;
            async move {
                Ok(ApiResponse {
                    status,
                    content_type: "application/json".to_string(),
                    body: "{}".to_string(),
                })
            }
        }
    }

    fn fire(id: &str, title: &str, all_day: bool) -> Fire {
        Fire {
            key: format!("{id}|2026-11-27T09:00:00Z|due"),
            idea_id: id.to_string(),
            title: title.to_string(),
            due_key: "2026-11-27T09:00:00Z".to_string(),
            trigger: "due".to_string(),
            fire_at: epoch(2026, 11, 27, 9, 0),
            all_day,
        }
    }

    #[tokio::test]
    async fn snooze_action_posts_snooze() {
        assert_eq!(
            action_plan(ACTION_SNOOZE_HOUR, false),
            Some(ActionPlan::Snooze(UNTIL_HOUR))
        );
        assert_eq!(
            action_plan(ACTION_SNOOZE_TOMORROW, true),
            Some(ActionPlan::Snooze(UNTIL_TOMORROW))
        );
        // All-day ideas stay all-day: the hour step is never offered or run.
        assert_eq!(action_plan(ACTION_SNOOZE_HOUR, true), None);

        let writer = FakeWriter::answering(200);
        snooze_idea(&writer, "idea-a", UNTIL_HOUR).await.unwrap();
        snooze_idea(&writer, "idea-a", UNTIL_TOMORROW)
            .await
            .unwrap();
        assert_eq!(
            writer.calls(),
            vec![
                (
                    "POST".to_string(),
                    "/v1/ideas/idea-a/snooze".to_string(),
                    Some(r#"{"until":"in 1h"}"#.to_string()),
                ),
                (
                    "POST".to_string(),
                    "/v1/ideas/idea-a/snooze".to_string(),
                    Some(r#"{"until":"tomorrow"}"#.to_string()),
                ),
            ]
        );

        // The engine rejects bare "1h"; it never leaves the process, and
        // neither does an id that is not a record id.
        assert!(snooze_idea(&writer, "idea-a", "1h").await.is_err());
        assert!(snooze_idea(&writer, "idea-a/../x", UNTIL_HOUR)
            .await
            .is_err());
        assert!(snooze_idea(&writer, "", UNTIL_HOUR).await.is_err());
        assert_eq!(writer.calls().len(), 2);

        // A refused write is an error, not a silent success.
        let conflict = FakeWriter::answering(409);
        assert!(snooze_idea(&conflict, "idea-a", UNTIL_HOUR).await.is_err());
    }

    #[test]
    fn snooze_requests_pass_the_main_window_route_guard() {
        let (path, body) = snooze_request("idea-a", UNTIL_HOUR).unwrap();
        assert_eq!(path, "/v1/ideas/idea-a/snooze");
        assert_eq!(body, r#"{"until":"in 1h"}"#);
        assert!(crate::api::guard::authorize(MAIN_WINDOW, "POST", &path).is_ok());
        // A secondary window could not send it through `api_request` either.
        for label in [crate::windows::NOTES_WINDOW, crate::windows::CAPTURE_WINDOW] {
            assert!(crate::api::guard::authorize(label, "POST", &path).is_err());
        }
    }

    #[test]
    fn done_action_opens_confirm_not_done() {
        // Done focuses the main window with a confirm prompt; it builds no write.
        assert_eq!(
            action_plan(ACTION_DONE, false),
            Some(ActionPlan::Open { confirm_done: true })
        );
        assert_eq!(
            action_plan(ACTION_DONE, true),
            Some(ActionPlan::Open { confirm_done: true })
        );
        assert_eq!(
            action_plan(ACTION_TAP, false),
            Some(ActionPlan::Open {
                confirm_done: false
            })
        );
        assert_eq!(action_plan("complete", false), None);
        assert_eq!(action_plan("", false), None);
        // The only write an action can build is a snooze.
        assert!(snooze_request("idea-a", "done").is_err());

        assert_eq!(
            ideas_hash(Some("idea-a"), true),
            "#/ideas?focus=idea-a&confirm=done"
        );
        assert_eq!(ideas_hash(Some("idea-a"), false), "#/ideas?focus=idea-a");
        assert_eq!(ideas_hash(Some("idea-a'; x"), true), "#/ideas");
        assert_eq!(ideas_hash(None, true), "#/ideas");

        let event = serde_json::to_value(focus_event(Some("idea-a"), true)).unwrap();
        assert_eq!(event["ideaId"], "idea-a");
        assert_eq!(event["confirmDone"], true);
        let unsafe_id = serde_json::to_value(focus_event(Some("bad id"), true)).unwrap();
        assert!(unsafe_id["ideaId"].is_null());
        assert_eq!(unsafe_id["confirmDone"], false);
    }

    #[test]
    fn toast_actions_hide_the_hour_step_for_all_day_ideas() {
        let ids =
            |actions: &[&str]| -> Vec<String> { actions.iter().map(|id| id.to_string()).collect() };
        assert_eq!(action_type_for(false), ACTION_TYPE_TIMED);
        assert_eq!(action_type_for(true), ACTION_TYPE_ALL_DAY);
        assert_eq!(
            ids(TIMED_ACTIONS),
            vec![ACTION_SNOOZE_HOUR, ACTION_SNOOZE_TOMORROW, ACTION_DONE]
        );
        assert_eq!(
            ids(ALL_DAY_ACTIONS),
            vec![ACTION_SNOOZE_TOMORROW, ACTION_DONE]
        );
        for id in TIMED_ACTIONS.iter().chain(ALL_DAY_ACTIONS) {
            assert!(action_plan(id, false).is_some(), "{id}");
        }
    }

    #[test]
    fn toast_button_titles_follow_the_stored_locale() {
        let titles = |locale: Option<&str>| -> Vec<&str> {
            TIMED_ACTIONS
                .iter()
                .map(|id| action_title(locale, id))
                .collect()
        };
        assert_eq!(titles(None), vec!["Snooze 1h", "Tomorrow", "Done\u{2026}"]);
        assert_eq!(titles(Some("en")), titles(None));
        assert_eq!(
            titles(Some("ru")),
            vec!["Отложить на 1 ч", "На завтра", "Готово\u{2026}"]
        );
        assert_eq!(
            titles(Some("zh")),
            vec!["推迟 1 小时", "明天", "完成\u{2026}"]
        );
        assert_eq!(titles(Some("de")), titles(None), "unknown is English");
        assert_eq!(toast_locale("ru"), Some("ru"));
        assert_eq!(toast_locale("RU"), None);
        assert_eq!(toast_locale("../x"), None);
    }

    #[test]
    fn all_day_rows_mirror_the_drawer_rule() {
        assert!(row("idea-a", None, Some("2026-11-27")).is_all_day());
        assert!(!row("idea-a", Some("2026-11-27T09:00:00Z"), Some("2026-11-27")).is_all_day());
        assert!(!row("idea-a", Some("2026-11-27T09:00:00Z"), None).is_all_day());
        assert!(!row("idea-a", None, None).is_all_day());

        let zone = FixedZone { offset: 0 };
        let now = epoch(2026, 11, 27, 9, 0);
        let plan = plan_at(
            now,
            now - 60,
            &[row("idea-d", None, Some("2026-11-27"))],
            &zone,
        );
        assert_eq!(plan.toasts.len(), 1);
        assert!(plan.toasts[0].all_day);
    }

    #[test]
    fn snoozed_idea_gets_a_fresh_reminder_once() {
        let zone = FixedZone { offset: 0 };
        let now = epoch(2026, 11, 27, 12, 0);
        let launch_at = now - 600;
        let original = vec![row("idea-s", Some("2026-11-27T12:00:00Z"), None)];
        let first = plan_at(now, launch_at, &original, &zone);
        assert_eq!(first.toasts.len(), 1);
        let old_key = first.toasts[0].key.clone();

        // "Snooze 1h" moves the due; the next tick sees the new due only.
        let snoozed = vec![row("idea-s", Some("2026-11-27T13:00:00Z"), None)];
        let tick = |at: i64, notified: &BTreeMap<String, i64>, seen: &BTreeMap<String, i64>| {
            plan_tick(PlanInput {
                now: at,
                launch_at,
                quiet: false,
                rows: &snoozed,
                notified,
                pending: &[],
                shown: &[],
                seen: Some(seen),
                truncated: false,
                hide_titles: false,
                today: local_from_epoch(&zone, at).date,
                zone: &zone,
            })
        };
        let waiting = tick(now + 30, &first.notified, &first.seen);
        assert!(waiting.toasts.is_empty());
        assert!(!waiting.notified.contains_key(&old_key));

        let due = tick(now + 3600, &waiting.notified, &waiting.seen);
        assert_eq!(due.toasts.len(), 1);
        assert_ne!(due.toasts[0].key, old_key);
        assert!(due.toasts[0].key.contains("13:00:00"));

        let again = tick(now + 3630, &due.notified, &due.seen);
        assert!(again.toasts.is_empty(), "the new due fires once");
        assert!(
            !again.notified.contains_key(&old_key),
            "the old key stays gone"
        );
    }

    #[test]
    fn fallbacks_survive_a_webview_reload_until_dismissed() {
        let mut queue = FallbackQueue::default();
        assert!(queue.push(FallbackReminder::from_fire(
            &fire("idea-a", "A", false),
            false
        )));
        assert!(queue.push(FallbackReminder::from_fire(
            &fire("idea-b", "B", true),
            false
        )));
        // A second failure of the same trigger folds.
        assert!(!queue.push(FallbackReminder::from_fire(
            &fire("idea-a", "A", false),
            false
        )));

        // A reloaded webview asks again and gets the same banners back.
        let first = queue.list(false);
        let reloaded = queue.list(false);
        assert_eq!(first, reloaded);
        assert_eq!(first.len(), 2);
        assert_eq!(first[0].title.as_deref(), Some("A"));
        assert!(!first[0].all_day);
        assert!(first[1].all_day);

        assert!(queue.dismiss(&first[0].key));
        assert!(!queue.dismiss(&first[0].key));
        assert_eq!(queue.list(false).len(), 1);

        // Acting on an idea clears every banner it has.
        assert!(queue.dismiss_idea("idea-b"));
        assert!(queue.list(false).is_empty());

        for index in 0..(MAX_FALLBACKS + 2) {
            queue.push(FallbackReminder::from_fire(
                &fire(&format!("idea-{index}"), "T", false),
                false,
            ));
        }
        let capped = queue.list(false);
        assert_eq!(capped.len(), MAX_FALLBACKS);
        assert_eq!(capped[0].idea_id.as_deref(), Some("idea-2"));
    }

    #[test]
    fn fallbacks_with_hide_titles_carry_no_titles() {
        let mut queue = FallbackQueue::default();
        queue.push(FallbackReminder::from_fire(
            &fire("idea-a", "Secret plan", false),
            true,
        ));
        // Stored before the setting was turned on.
        queue.push(FallbackReminder::from_fire(
            &fire("idea-b", "Other secret", false),
            false,
        ));
        let listed = queue.list(true);
        assert!(listed.iter().all(|item| item.title.is_none()));
        let json = serde_json::to_string(&listed).unwrap();
        assert!(!json.contains("ecret"), "{json}");
        // Turning the setting off again does not bring the titles back.
        assert!(queue.list(false).iter().all(|item| item.title.is_none()));

        let value = serde_json::to_value(&listed[0]).unwrap();
        assert_eq!(value["key"], "idea-a|2026-11-27T09:00:00Z|due");
        assert_eq!(value["ideaId"], "idea-a");
        assert!(value["title"].is_null());
        assert_eq!(value["trigger"], "due");
        assert_eq!(value["allDay"], false);
    }

    #[test]
    fn hidden_title_toasts_keep_the_actions_but_no_title() {
        let settings = ReminderSettings {
            hide_titles: true,
            ..ReminderSettings::default()
        };
        let toast = reminder_toast(&fire("idea-a", "Secret plan", false), &settings);
        assert_eq!(toast.title, "LV24 Brain");
        assert!(!toast.body.as_deref().unwrap_or_default().contains("Secret"));
        assert_eq!(toast.action_type, Some(ACTION_TYPE_TIMED));
        assert_eq!(toast.idea_id.as_deref(), Some("idea-a"));

        let shown = reminder_toast(&fire("idea-b", "Plan", true), &ReminderSettings::default());
        assert_eq!(shown.title, "Plan");
        assert_eq!(shown.action_type, Some(ACTION_TYPE_ALL_DAY));
        assert!(shown.all_day);
    }
}
