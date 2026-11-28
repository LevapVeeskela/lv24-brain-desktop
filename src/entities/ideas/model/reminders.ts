import type { MessageKey } from "@/shared/i18n";

/**
 * Reminder lead presets in minutes before the due time. Settings offers them
 * as the default lead and the idea drawer as the per-idea lead, so both read
 * this one list.
 */
export const REMINDER_LEAD_PRESETS = [0, 10, 60, 180, 1440] as const;

export type ReminderLeadPreset = (typeof REMINDER_LEAD_PRESETS)[number];

export const REMINDER_LEAD_LABEL_KEYS: Record<ReminderLeadPreset, MessageKey> = {
  0: "reminders.lead.none",
  10: "reminders.lead.10",
  60: "reminders.lead.60",
  180: "reminders.lead.180",
  1440: "reminders.lead.1440",
};

/**
 * Snooze phrases in the engine `ParseIdeaUntil` grammar. "in 1h", not "1h":
 * an hour offset needs the `in` preposition. The drawer presets and the
 * reminder banner actions send these exact values.
 */
export const IDEA_SNOOZE_UNTIL = {
  hour: "in 1h",
  tomorrow: "tomorrow",
  nextWeek: "next week",
} as const;

export type IdeaSnoozePhrase =
  (typeof IDEA_SNOOZE_UNTIL)[keyof typeof IDEA_SNOOZE_UNTIL];

export function isReminderLeadPreset(value: number): value is ReminderLeadPreset {
  return (REMINDER_LEAD_PRESETS as readonly number[]).includes(value);
}
