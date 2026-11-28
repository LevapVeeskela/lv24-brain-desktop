import { getCurrentWindow } from "@tauri-apps/api/window";
import { tauriInvoke } from "./tauri";

/** Window labels; they must match `src-tauri/src/windows.rs`. */
export const MAIN_WINDOW_LABEL = "main";
export const NOTES_WINDOW_LABEL = "notes";
export const CAPTURE_WINDOW_LABEL = "capture";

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

/**
 * Opens or focuses the Notes window. `context` must already match the shapes
 * `notes_window_open` validates (`idea:`, `memo:`, `record:`, `project:`).
 */
export function notesWindowOpen(context?: string): Promise<void> {
  return tauriInvoke<void>("notes_window_open", { context: context ?? null });
}
