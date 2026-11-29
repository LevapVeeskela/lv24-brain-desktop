import { useI18n } from "@/shared/i18n";
import { Button } from "@/shared/ui/Button";
import { Notice } from "@/shared/ui/Notice";
import {
  fallbackSnoozeChoices,
  type FallbackReminder,
  type FallbackSnoozeUntil,
} from "../model/types";

export interface ReminderFallbackNoticeProps {
  fallback: FallbackReminder;
  /** A snooze of this banner is in flight. */
  busy: boolean;
  /**
   * Another banner's snooze is in flight: this banner's actions are disabled
   * until it ends (the store runs one banner action at a time).
   */
  locked?: boolean;
  onSnooze: (until: FallbackSnoozeUntil) => void;
  /** Opens the idea with a confirm prompt; it never completes by itself. */
  onDone: () => void;
  onOpen: () => void;
  onDismiss: () => void;
}

/**
 * One in-app reminder for a toast the OS refused, with the same actions as
 * the toast: Snooze 1h (timed ideas only), Tomorrow, Done (asks first), Open.
 */
export function ReminderFallbackNotice({
  fallback,
  busy,
  locked = false,
  onSnooze,
  onDone,
  onOpen,
  onDismiss,
}: ReminderFallbackNoticeProps) {
  const { t } = useI18n();
  const hasIdea = fallback.ideaId !== null;
  const disabled = busy || locked;

  return (
    <Notice
      variant="warning"
      testId="reminders-fallback"
      action={
        <div className="reminders-actions">
          {fallbackSnoozeChoices(fallback).map((choice) => (
            <Button
              key={choice.until}
              variant="link"
              disabled={disabled}
              data-testid={choice.testId}
              onClick={() => onSnooze(choice.until)}
            >
              {t(choice.labelKey)}
            </Button>
          ))}
          {hasIdea ? (
            <Button
              variant="link"
              disabled={disabled}
              data-testid="reminders-fallback-done"
              onClick={onDone}
            >
              {t("reminders.markDone")}
            </Button>
          ) : null}
          <Button
            variant="link"
            data-testid="reminders-fallback-open"
            onClick={onOpen}
          >
            {t("reminders.fallbackOpen")}
          </Button>
          <Button
            variant="link"
            data-testid="reminders-fallback-dismiss"
            onClick={onDismiss}
          >
            {t("actions.dismiss")}
          </Button>
        </div>
      }
    >
      <strong>{t("reminders.fallbackTitle")}</strong>
      <span>{fallback.title ?? t("reminders.fallbackBody")}</span>
    </Notice>
  );
}
