import { observer } from "mobx-react-lite";
import { Button } from "@/shared/ui/Button";
import { Notice } from "@/shared/ui/Notice";
import { useI18n } from "@/shared/i18n";
import { useRemindersStore } from "../model/RemindersProvider";
import type { RemindersStore } from "../model/RemindersStore";
import { ReminderFallbackNotice } from "./ReminderFallbackNotice";

/**
 * Compact launch/missed digest and the in-app fallback for a blocked toast.
 * Rendered once in AppLayout, above the routed page.
 */
export const RemindersBanner = observer(function RemindersBanner({
  store,
}: {
  store: RemindersStore;
}) {
  const { t } = useI18n();
  const missed = store.missed;
  const fallbacks = store.fallbacks;
  const actionError = store.actionError;

  if (!missed && fallbacks.length === 0 && !actionError) {
    return null;
  }

  return (
    <div className="reminders-banners" data-testid="reminders-banners">
      {missed ? (
        <Notice
          variant="info"
          testId="reminders-missed"
          action={
            <div className="reminders-actions">
              <Button variant="link" onClick={store.openIdeas}>
                {t("reminders.viewIdeas")}
              </Button>
              <Button variant="link" onClick={store.dismissMissed}>
                {t("actions.dismiss")}
              </Button>
            </div>
          }
        >
          <strong>{t("reminders.missedTitle")}</strong>
          <span>
            {t(
              missed.count === 1 ? "reminders.missedOne" : "reminders.missedMany",
              { count: missed.count },
            )}
          </span>
        </Notice>
      ) : null}
      {actionError ? (
        <Notice
          variant="error"
          testId="reminders-action-error"
          action={
            <Button variant="link" onClick={store.dismissActionError}>
              {t("actions.dismiss")}
            </Button>
          }
        >
          <span>{t("reminders.snoozeFailed", { error: actionError })}</span>
        </Notice>
      ) : null}
      {fallbacks.map((fallback) => (
        <ReminderFallbackNotice
          key={fallback.key}
          fallback={fallback}
          busy={store.busyKey === fallback.key}
          locked={store.busyKey !== null && store.busyKey !== fallback.key}
          onSnooze={(until) => void store.snoozeFallback(fallback, until)}
          onDone={() => store.confirmDoneFallback(fallback)}
          onOpen={() => store.focus(fallback.ideaId)}
          onDismiss={() => store.dismissFallback(fallback.key)}
        />
      ))}
    </div>
  );
});

/** The banner wired to the shell's shared store. */
export function RemindersSurface() {
  const store = useRemindersStore();
  return <RemindersBanner store={store} />;
}
