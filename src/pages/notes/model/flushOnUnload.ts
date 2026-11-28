/** The part of `window` the unload flush listens on. */
export interface UnloadTarget {
  addEventListener(type: "beforeunload" | "pagehide", listener: () => void): void;
  removeEventListener(type: "beforeunload" | "pagehide", listener: () => void): void;
}

/**
 * Starts saving pending note text when the page goes away (`beforeunload`,
 * `pagehide`). Best effort: the request is started, not awaited.
 *
 * Residual risk: the Rust Quit path (`commands::request_quit`, tray Quit)
 * does not wait for the notes webview. It stops the engine and calls
 * `app.exit(0)`, which may tear the webview down without firing these events,
 * and an in-flight save can lose the engine under it. Text typed within the
 * autosave debounce right before Quit can therefore still be lost; closing
 * the shell to wait for the webview is a Rust-side change outside this fix.
 */
export function flushOnUnload(flush: () => unknown, target: UnloadTarget): () => void {
  const listener = () => {
    void flush();
  };
  target.addEventListener("beforeunload", listener);
  target.addEventListener("pagehide", listener);
  return () => {
    target.removeEventListener("beforeunload", listener);
    target.removeEventListener("pagehide", listener);
  };
}
