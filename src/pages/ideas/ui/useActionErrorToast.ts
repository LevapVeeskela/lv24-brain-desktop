import { useEffect } from "react";

type Notify = (
  message: string,
  variant: "error",
  action: undefined,
  onDismiss: () => void,
) => number;

/**
 * Toasts the page-wide action error, except while the drawer is open (the
 * drawer shows it above its backdrop). `drawerOpen` is a dependency, so an
 * error raised while the drawer was open is toasted once the drawer closes.
 */
export function useActionErrorToast(
  actionError: string | null,
  drawerOpen: boolean,
  notify: Notify,
  onDismiss: () => void,
): void {
  useEffect(() => {
    if (actionError && !drawerOpen) {
      notify(actionError, "error", undefined, onDismiss);
    }
  }, [actionError, drawerOpen, notify, onDismiss]);
}
