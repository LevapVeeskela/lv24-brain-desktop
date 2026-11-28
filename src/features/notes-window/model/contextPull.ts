/**
 * Holds the context the notes window last pulled from Rust. Rust hands each
 * context out once (`notes_window_take_context`), so a resolved value must
 * never be dropped: the inbox lives at module level and outlives component
 * remounts (React.StrictMode runs effects twice in dev).
 */
export class ContextInbox {
  private current: string | null = null;
  private readonly listeners = new Set<(context: string) => void>();

  constructor(private readonly take: () => Promise<string | null>) {}

  /** Asks Rust for a pending context; a non-null answer always lands here. */
  pull(): void {
    this.take().then(
      (context) => {
        if (!context) return;
        this.current = context;
        for (const listener of this.listeners) listener(context);
      },
      () => {
        // A failed pull keeps the current context; the next focus retries.
      },
    );
  }

  /** Delivers the current context (if any) now and every later one. */
  subscribe(listener: (context: string) => void): () => void {
    this.listeners.add(listener);
    if (this.current) listener(this.current);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export interface ContextPullTargets {
  window: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  document: Pick<EventTarget, "addEventListener" | "removeEventListener"> & {
    visibilityState: DocumentVisibilityState;
  };
}

/**
 * Subscribes to the inbox and pulls now and whenever the window regains focus
 * or becomes visible (Rust shows + focuses it on every open). DOM events only,
 * never Tauri events. Returns the cleanup.
 */
export function startContextPull(
  inbox: ContextInbox,
  onContext: (context: string) => void,
  targets: ContextPullTargets,
): () => void {
  const pull = (): void => {
    if (targets.document.visibilityState !== "hidden") inbox.pull();
  };
  const unsubscribe = inbox.subscribe(onContext);
  targets.window.addEventListener("focus", pull);
  targets.document.addEventListener("visibilitychange", pull);
  pull();
  return () => {
    unsubscribe();
    targets.window.removeEventListener("focus", pull);
    targets.document.removeEventListener("visibilitychange", pull);
  };
}
