# Release notes - LV24 Brain Desktop 1.9.0

Status: release commit prepared (2026-11-29); tag `v1.9.0` and the GitHub
Release follow after the engine 0.29.0 checksums are pinned.

## Summary

Desktop 1.9.0 adds the Notes widget, an opt-in quick-capture hotkey, actions on
reminder toasts, a weekly Review tab and agent idea proposals in the Inbox.

## Scope

### Notes window

- A separate 420x520 `notes` window, opened from the tray, the idea row and
  drawer, a record page and the command palette. A second open focuses the same
  window, and the window receives its context (an idea, record or project)
  through a pull-based, validated hand-off.
- Memos with autosave, compare-and-swap conflict resolution, trash with undo,
  pin, and the personal-project confirmation the engine requires.
- "Keep on top" and the window geometry persist across close and restart. A
  window saved on a missing monitor opens centered, and the geometry is flushed
  on tray Restart and before the updater installs.

### Quick capture

- A global `Ctrl+Alt+Space` hotkey, **off by default**, opens a 480x64 capture
  bar on the monitor under the mouse. Enter posts an idea, and the engine
  parses a trailing date phrase (`tomorrow 9:00`) into the due.
- Registration happens in Rust only. A conflicting shortcut is reported and the
  previous one stays active. A refused start keeps the setting so the next
  start can register it again.

### Reminders

- Reminder toasts carry actions: Snooze 1h, Tomorrow and Done... (all-day
  ideas show Tomorrow and Done... only). The button labels follow the UI locale
  (`en`/`ru`/`zh`).
- **Windows fallback.** When toasts are turned off for the app in Windows
  Settings (`ToastNotifier.Setting`), the in-app banner shows the same actions
  and Settings, Reminders shows a delivery warning. The `windows` crate
  (`=0.62.2`, already in the lockfile) is now a direct dependency for this
  check.
- Fixes: banners follow toast snoozes and `hide_titles`, banners that arrive
  during a reload are kept, a banner Rust could not dismiss is restored, other
  banners' actions are disabled while one snooze is in flight, at most one
  toast-setting worker runs, and a reminder Done is never lost (ideas beyond
  the loaded list are fetched by id).

### Ideas

- **Inbox idea proposals** (`brain_idea(action=propose)`) with accept and
  reject. A stale-marked proposal can be forced, and bulk selection explains
  why a row is excluded.
- **Review tab**: the weekly review of overdue, stale, undated and old someday
  ideas, with row and bulk actions.
- **Density, calendar and drawer**: a denser list with quiet row meta and one
  shared due-state definition, a rolling "Next 7 days" group, calendar
  drag-to-reschedule with keyboard moves that announce the result, timed chips
  that wrap on narrow widths, a snooze menu in the drawer, and Esc reverting
  uncommitted drawer text. Toasts lift above the drawer footer.

### Shell and security

- Per-window capability files for `main`, `notes` and `capture`, and an
  `api_request` route guard keyed on the IPC window label (fails closed).
  `notes` reaches only the memo routes, `GET /v1/ideas/{id}` and
  `GET /v1/projects`; `capture` reaches only `POST /v1/ideas`. See
  [security.md](security.md).
- A dev build can run beside the installed app (`npm run tauri:dev`, its own
  identifier and `lv24brain-dev` scheme).

## Engine requirement

Desktop 1.9.0 requires **LV24 Brain engine >= 0.29.0**: memos, idea snooze,
idea review, `parse_due` and idea proposals. The vendored `localapi-v1.json`
matches the engine 0.29.0 contract (`npm run api:check`).

`desktop.yml` now defaults `engine_version` to `0.29.0`. The `0.29.0`
checksums are **not pinned yet**, because the engine release is not
published. Until the reviewed hashes from the released `checksums.txt` are
added to `scripts/engine-checksums.json`, packaging stops with
`No pinned checksum for ... in engine 0.29.0`. Do not ship 1.9.0 with an older
engine. Desktop 1.8 against engine 0.29 shows Inbox proposals of the new kind
`idea`, which it predates, so upgrade both together.

## Upgrade and compatibility

- `settings.json` gains `captureEnabled`, `captureShortcut`, `locale`,
  `notesAlwaysOnTop` and `notesGeometry` with defaults; no migration step.
- No change to the token, port or proxy boundary. The secondary windows get a
  narrower surface than `main`.
- The updater, installer names, signing keys and release overrides are
  unchanged from 1.8.0.

## Verification

Automated (run in this worktree):

- `npm run check` - typecheck, vitest and production build.
- `npm run api:check` - the generated client matches `localapi-v1.json`.
- `cargo fmt --all --check`, `cargo clippy --all-targets -- -D warnings`,
  `cargo test --all-targets`.

## Manual checks still pending

The full steps are in [release.md](release.md#manual-checks-before-release):

1. Calendar drag in WebView2.
2. Shell ACL smoke (no "not allowed" errors).
3. Missed digest across restart.
4. Notes window: open, focus, pin and geometry.
5. Notes context delivery and rejection of invalid contexts.
6. Tray Quit with notes open (no leftover process, hotkey released).
7. Hotkey from another app.
8. Hotkey conflict.
9. Turning capture off with an invalid field.
10. Windows toast buttons (installed build).
11. Toasts turned off in Windows (installed build).
12. Settings file contents, with no idea or memo title in the logs.
13. Packaged app on Windows/macOS/Linux after the `0.29.0` pin lands: sidecar
    start, `brain version`, installer upgrade from 1.8.0 and the updater check.
