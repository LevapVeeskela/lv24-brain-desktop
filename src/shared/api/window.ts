import { getCurrentWindow } from "@tauri-apps/api/window";

/** Window labels; they must match `src-tauri/src/windows.rs`. */
export const MAIN_WINDOW_LABEL = "main";
export const NOTES_WINDOW_LABEL = "notes";

/**
 * The label of the webview this bundle runs in. Read synchronously from the
 * Tauri metadata before any store exists; outside Tauri (plain Vite, tests
 * without a mock) it falls back to the main window.
 */
export function currentWindowLabel(): string {
  try {
    return getCurrentWindow().label;
  } catch {
    return MAIN_WINDOW_LABEL;
  }
}
