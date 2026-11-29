# Packaging and release (v1.9.0)

The desktop app downloads the matching engine release binary at build time and
bundles it as a Tauri sidecar. The supervisor finds it next to the desktop
executable, so installs do not depend on a separately installed `brain` binary.

## Build workflow

`.github/workflows/desktop.yml` is manual (`workflow_dispatch`) and uses free
standard GitHub-hosted runners only.

Inputs:

| Input | Default | Meaning |
| --- | --- | --- |
| `engine_version` | `0.29.0` | LV24 Brain engine release to bundle. 1.9.0 requires engine >= 0.29.0 (memos, idea snooze/review/proposals). |
| `signed` | `false` | Create updater artifacts and signatures. Requires repo secrets. |
| `publish_release` | `false` | Publish a GitHub release and `latest.json`. Requires `signed=true` and a tag. |
| `tag` | empty | Release tag, for example `v1.2.0`. Required only for publishing. |
| `prerelease` | `true` | Mark the published release as a prerelease. |

Matrix:

| Runner | Rust target | Bundles |
| --- | --- | --- |
| `windows-latest` | `x86_64-pc-windows-msvc` | NSIS per-user |
| `ubuntu-latest` | `x86_64-unknown-linux-gnu` | AppImage, deb, rpm |
| `macos-latest` | `aarch64-apple-darwin` | `.app`, DMG, updater tar.gz |
| `macos-latest` | `x86_64-apple-darwin` | `.app`, DMG, updater tar.gz |

The engine binary is fetched by `scripts/fetch-engine.mjs`, verified against
the engine release `checksums.txt` and the reviewed pin in
`scripts/engine-checksums.json`, and written to
`src-tauri/binaries/brain-<target>[.exe]`. Tauri bundles it via the
`src-tauri/tauri.bundle.conf.json` override (`externalBin`). The base config
stays buildable without downloaded sidecars, but bundling still needs the
updater signing key unless the unsigned override is passed. Engine upgrades
require updating the pin file.

## Release 1.9.0

Desktop 1.9.0 ("Notes widget") targets engine `0.29.0`: it uses memos, `idea snooze`, `idea review`
and idea proposals, so it needs engine 0.29.0 or newer. The `engine_version` default in
`desktop.yml` is `0.29.0`, but its reviewed checksums are **not pinned yet**: the engine release is
not published. Until the `0.29.0` hashes from the released `checksums.txt` are added to
`scripts/engine-checksums.json`, `fetch-engine.mjs` stops with
`No pinned checksum for ... in engine 0.29.0`. Adding that pin is the remaining packaging step;
do not bundle an older engine. The vendored `localapi-v1` file and the generated client match the
engine 0.29.0 contract (`npm run api:check`).

- **New surface.** Notes window and tray item, quick-capture hotkey (off by default), weekly
  Review tab, idea proposals in the Inbox, toast actions on reminders, per-window capabilities and
  the `api_request` route guard. See [ARCHITECTURE.md](ARCHITECTURE.md),
  [security.md](security.md) and [release-1.9.0.md](release-1.9.0.md).
- **No new CI.** Windows, Linux and macOS packaging keep the existing manual `desktop.yml`; nothing
  here adds a schedule, matrix or paid runner.

## Release notes

The publish job builds the GitHub Release body and the updater notes from
`docs/release-<version>.md`, where `<version>` is the `package.json` version. The job fails if the
file is missing. The release body is that file without its H1 title, followed by the build facts
(bundled engine, unsigned installers, signed updater artifacts). `latest.json` carries only the
first paragraph of the file's `## Summary` section plus the bundled engine version, so the updater
dialog stays short. Write the release note, with its `## Summary` paragraph, before running the
publish job.

## Manual checks before release

Native behaviour cannot be proven by the unit and Rust tests. Run these on Windows from a build
that does not share the real data: set `LV24_BRAIN_BIN` to a test engine and `BRAIN_CONFIG` to a
temp `brain.yaml` (clear `LV24_BRAIN_CONFIG`, it takes precedence), then `npm run tauri dev`.
The toast checks need an installed build (the plugin sets the AppUserModelID only outside
`target\debug`). Quit the installed app first; do not wildcard-kill processes.

To run a dev build **beside** the installed app instead, use `npm run tauri:dev`. It adds
`src-tauri/tauri.dev.conf.json`: identifier `by.lv24.brain.desktop.dev` (its own single-instance
lock, WebView2 profile and config dir), product name `LV24 Brain Dev` and the deep-link scheme
`lv24brain-dev`, so the dev build never takes over the installed app's `lv24brain://` handler
(`lv24brain://` links therefore do not reach a dev build). Debug builds also honour
`LV24_BRAIN_DESKTOP_CONFIG_DIR` (an absolute path): `settings.json`, the lifecycle marker and
reminder state go there and logs to its `logs` child. Release builds ignore the variable.

1. **Calendar drag (WebView2).** Ideas, Calendar: create two open ideas with due dates in the
   visible month and drag one chip onto another day. Expect the target day to highlight, the due
   to move, and the chip to stay on the new day after a reload.
2. **Shell ACL smoke.** The dashboard loads, a connection run streams its log, Settings,
   Reminders, "Test notification" works and tray "New idea" opens the page. A "not allowed" error
   means an `allow-...` entry is missing from `capabilities/main.json`.
3. **Missed digest across restart.** With reminders on and an idea due 2 minutes ago, quit from
   the tray and relaunch: the "missed" banner shows, shows again after a second restart, and stays
   gone after Dismiss.
4. **Notes window.** Tray, Notes opens a 420x520 window; a second click focuses the same window.
   Pin ("Keep on top") survives close, reopen and restart. After a move or resize the geometry is
   restored; a window saved on a now-missing monitor opens centered. The console has no "not
   allowed" errors.
5. **Notes context delivery.** In the main DevTools run
   `await window.__TAURI_INTERNALS__.invoke("notes_window_open", {context: "idea:idea-x"})`:
   notes opens and `[data-testid="notes-shell-root"]` has `data-context="idea:idea-x"`. A context
   such as `idea:../x` rejects with "invalid notes context" and changes nothing. With notes
   visible, `project:lv24.by` arrives once the window is focused. In the notes DevTools,
   `notes_window_take_context` then returns `null`. The production bundle opens `#/notes`, not a
   blank page.
6. **Tray Quit with notes open.** Tray, Quit with notes (and the capture bar) open or hidden: all
   windows close, the process exits, no `lv24-brain-desktop.exe` from the build stays in Task
   Manager, the dev engine stops, and the hotkey is released for other apps.
7. **Hotkey from another app.** Settings, Quick capture is off: `Ctrl+Alt+Space` does nothing.
   Turn it on, focus Notepad or a browser, press it 20 times: the 480x64 bar appears centered on
   the monitor under the mouse and stays; type `Call the dentist tomorrow 9:00`, Enter, expect
   "Captured" and a new idea due tomorrow 09:00 with source `desktop`. Esc and clicking another
   app hide the bar. With the engine stopped, Enter shows "Not saved" and keeps the text.
8. **Hotkey conflict.** With `Ctrl+Alt+Space` on, bind `Ctrl+Shift+K` in another tool, enter it
   in Settings and Apply: a red "already used" message says `Ctrl+Alt+Space` stays active, the
   toggle stays on and `Ctrl+Alt+Space` still opens the bar. `Shift+K` asks for a modifier,
   `Ctrl+Alt` and an empty field are invalid. A restart while another app owns the saved shortcut
   shows the conflict with the toggle off but keeps `captureEnabled: true` in `settings.json`;
   Apply (or the next start, once the other app lets go) registers it again.
9. **Turning off with an invalid field.** Type `Shift+` (error shown), then switch the toggle off:
   it turns off, the hotkey stops working and, after a restart, the field shows the last valid
   shortcut. While changing the shortcut, keep pressing `Ctrl+Alt+Space`: the app never freezes.
10. **Windows toast buttons (installed build).** A timed idea due in 2 minutes: the toast has
    Snooze 1h, Tomorrow and Done... Snooze moves the due by 1 hour (Ideas refreshes, no second
    toast for the old due, exactly one an hour later); Tomorrow keeps the time of day; Done...
    opens the drawer with "Mark this idea as done?" (Cancel leaves it open). An all-day idea shows
    Tomorrow and Done... only. A body click opens the idea without a prompt. With titles hidden the
    toast reads "Idea reminder" with the same buttons. Switch the UI to ru or zh: the next
    toast's buttons read "Отложить на 1 ч / На завтра / Готово…" or "推迟 1 小时 / 明天 / 完成…".
    With the engine paused, Snooze fails, logs a warning and opens the idea.
11. **Toasts turned off in Windows (installed build).** Windows Settings, System, Notifications:
    turn notifications off for LV24 Brain. A timed idea due in 2 minutes shows no toast; instead
    the main window shows the in-app reminder banner with Snooze 1h, Tomorrow, Done... and Open,
    and Settings, Reminders shows a delivery warning ("notifications are turned off for this app
    in Windows Settings"). "Test notification" reports not delivered with the same reason and the
    app does not freeze. Turn notifications back on: the next reminder is a toast again and the
    warning clears. A button clicked from the Action Center may still not be reported (expect, do
    not file).
12. **Settings file.** `settings.json` holds `captureEnabled`, `captureShortcut`,
    `notesAlwaysOnTop` and `notesGeometry`, and the logs never contain an idea or memo title.

Unsigned build jobs add `src-tauri/tauri.unsigned.conf.json`
(`createUpdaterArtifacts: false`) and do not need signing secrets.

Artifacts are uploaded with 7-day retention. A release is created only when the
owner runs the workflow with `publish_release=true`; a signed release also gets
`latest.json` for the updater endpoint. The manifest must contain all six
platform entries: Windows NSIS, macOS arm64/x64 `.app.tar.gz`, Linux AppImage,
Linux deb and Linux rpm. Tauri selects the package-specific deb/rpm entries
before the AppImage fallback. Prerelease test builds are not returned by
GitHub's `releases/latest`, so the updater only sees a non-prerelease
production release.

## Updater signing

Repo secrets:

- `TAURI_SIGNING_PRIVATE_KEY`: private updater key content or path used by Tauri.
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: key password, if set.

The public key is committed in `src-tauri/tauri.conf.json`. The current key is
the v1.0.0 production updater key; rotate it only together with a migration
release (generate a new key, replace the public key, update the repository
secret, and keep the old public key for one release). The build fails if Tauri
reports that the private key does not match the committed public key.
`requireSignedVersion` is enabled, so the updater verifies the version bound
into the signature's trusted comment. The earlier v0.3.0 prerelease was not
served by `releases/latest`, so rotating before v1.0.0 does not strand updater
clients.

OS code signing is separate from updater signing:

- macOS signing/notarization waits for Apple Developer Program approval.
- Windows signing waits for SignPath Foundation approval.
- Until then builds are unsigned and may show Gatekeeper/SmartScreen warnings.
  Do not attach `APPLE_*` or SignPath credentials to the workflow until those
  approvals exist.

## Release checklist

1. Merge the desktop change and confirm the normal CI is green.
2. Add the reviewed `0.29.0` hashes from the engine release `checksums.txt` to
   `scripts/engine-checksums.json` (not committed yet; `fetch-engine.mjs`
   enforces the pin during packaging), and confirm `docs/release-<version>.md`
   exists with a `## Summary` paragraph.
3. Run `desktop.yml` with `signed=false` to verify unsigned packaging.
4. Run with `signed=true` (no release) to verify updater artifacts if secrets
   are configured.
5. Run with `signed=true`, `publish_release=true`, the intended `tag`, and the
   correct prerelease choice.
6. Verify the release contains installers, `.sig` files and `latest.json`, and
   that `latest.json` URLs resolve.
7. Test one install and `brain version`/agent start from the packaged app.
8. Install the previous desktop release and verify the updater check.

## Local packaging smoke test

Windows example (derive the target triple with `rustc -vV` on other hosts):

```bash
node scripts/fetch-engine.mjs --version 0.29.0 --target x86_64-pc-windows-msvc
npm run tauri build -- --debug --bundles nsis \
  --config src-tauri/tauri.bundle.conf.json \
  --config src-tauri/tauri.unsigned.conf.json
```

Then run the built app without `LV24_BRAIN_BIN` and confirm it starts the
bundled `brain.exe` next to the desktop executable.

For native Windows crash dumps, see [operations.md](operations.md).

## Rebuilding the visual identity

On Windows, regenerate all committed icons without network access:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/generate-icons.ps1
```

The owner-selected Neuro geometry is in `src/shared/brand/mark.json` (absolute
SVG M/L/C/Z paths for silhouettes and cutouts); palette entries reference direct
HEX tokens in `src/app/styles/global.css :root`. A missing token fails before
writing outputs. Re-run the generator after changing geometry or those tokens.
It writes 1024/512/256/128/64/32px PNGs, seven-frame ICO, seven-representation
ICNS, five tray states and public color/monochrome SVGs. Commit all outputs.
Tray glyphs distinguish paused/stopped when their palette colors match.

The design refresh keeps versions, installer names, release overrides, updater
key and signing requirements. Local verification and the native smoke checklist
are recorded in [design-refresh/report.md](design-refresh/report.md).







