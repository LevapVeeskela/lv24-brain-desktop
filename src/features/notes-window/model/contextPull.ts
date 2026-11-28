/** The DOM events after which the notes window asks for a pending context. */
export const CONTEXT_PULL_EVENTS = ["focus", "visibilitychange"] as const;

export interface ContextPullTargets {
  window: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  document: Pick<EventTarget, "addEventListener" | "removeEventListener"> & {
    visibilityState: DocumentVisibilityState;
  };
}

/**
 * Pulls the pending context now and whenever the window regains focus or
 * becomes visible (Rust shows + focuses it on every open). Uses DOM events,
 * never Tauri events. Returns the cleanup.
 */
export function startContextPull(
  take: () => Promise<string | null>,
  onContext: (context: string) => void,
  targets: ContextPullTargets,
): () => void {
  let active = true;
  const pull = (): void => {
    if (targets.document.visibilityState === "hidden") {
      return;
    }
    take().then(
      (context) => {
        if (active && context) {
          onContext(context);
        }
      },
      () => {
        // A failed pull keeps the current context; the next focus retries.
      },
    );
  };
  targets.window.addEventListener("focus", pull);
  targets.document.addEventListener("visibilitychange", pull);
  pull();
  return () => {
    active = false;
    targets.window.removeEventListener("focus", pull);
    targets.document.removeEventListener("visibilitychange", pull);
  };
}
