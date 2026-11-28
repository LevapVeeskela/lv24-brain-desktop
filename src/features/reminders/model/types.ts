import { IDEA_SNOOZE_UNTIL, REMINDER_LEAD_PRESETS } from "@/entities/ideas";
import type { MessageKey } from "@/shared/i18n";

/**
 * Lead values offered by the settings screen, in minutes before the due time.
 * The same list as the idea drawer's per-idea reminder (one definition).
 */
export const REMINDER_LEADS = REMINDER_LEAD_PRESETS;

export type NotificationPermission = "granted" | "denied" | "prompt";

/**
 * Reminder preferences as returned by the Rust scheduler. The persisted key
 * for `remindersEnabled` keeps the flat settings.json field name.
 */
export interface ReminderSettings {
  remindersEnabled: boolean;
  defaultLeadMinutes: number;
  quietHoursStart: string;
  quietHoursEnd: string;
  hideTitles: boolean;
  notifySound: boolean;
}

export interface MissedItem {
  id: string;
  title: string;
}

export interface MissedDigest {
  count: number;
  items: MissedItem[];
}

export interface RemindersStatus {
  settings: ReminderSettings;
  permission: string;
  missed: MissedDigest | null;
  deliveryError: string | null;
}

export interface TestNotificationResult {
  delivered: boolean;
  permission: string;
  error: string | null;
}

export interface FocusEvent {
  ideaId: string | null;
  /** Open the drawer with the "mark as done?" prompt (toast Done action). */
  confirmDone: boolean;
}

/**
 * An in-app banner for a toast the OS refused. Rust keeps the list, so a
 * webview reload reads it again (audit #26). `title` is null with hideTitles.
 */
export interface FallbackReminder {
  /** Watermark key `{ideaId}|{dueKey}|{trigger}`; dismissal names it. */
  key: string;
  ideaId: string | null;
  title: string | null;
  trigger: string;
  allDay: boolean;
}

export interface RemindersApi {
  status(): Promise<RemindersStatus>;
  save(settings: ReminderSettings): Promise<RemindersStatus>;
  dismissDigest(): Promise<void>;
  testNotification(): Promise<TestNotificationResult>;
  fallbacks(): Promise<FallbackReminder[]>;
  dismissFallback(key: string): Promise<void>;
}

/** Snooze phrase accepted from a reminder banner: the engine grammar values. */
export type FallbackSnoozeUntil =
  | typeof IDEA_SNOOZE_UNTIL.hour
  | typeof IDEA_SNOOZE_UNTIL.tomorrow;

export interface FallbackSnoozeChoice {
  until: FallbackSnoozeUntil;
  labelKey: MessageKey;
  testId: string;
}

const SNOOZE_HOUR: FallbackSnoozeChoice = {
  until: IDEA_SNOOZE_UNTIL.hour,
  labelKey: "reminders.snoozeHour",
  testId: "reminders-fallback-snooze-1h",
};

const SNOOZE_TOMORROW: FallbackSnoozeChoice = {
  until: IDEA_SNOOZE_UNTIL.tomorrow,
  labelKey: "reminders.snoozeTomorrow",
  testId: "reminders-fallback-snooze-tomorrow",
};

/**
 * Banner snooze choices. All-day ideas stay all-day, so the hour step is
 * hidden for them, as in the idea drawer (`dueDate && !dueAt`).
 */
export function fallbackSnoozeChoices(
  fallback: Pick<FallbackReminder, "ideaId" | "allDay">,
): FallbackSnoozeChoice[] {
  if (!fallback.ideaId) {
    return [];
  }
  return fallback.allDay ? [SNOOZE_TOMORROW] : [SNOOZE_HOUR, SNOOZE_TOMORROW];
}

/** The Ideas route for a focus request; `confirm=done` only asks. */
export function ideasFocusHash(ideaId: string | null, confirmDone = false): string {
  if (!ideaId || !isSafeIdeaId(ideaId)) {
    return "#/ideas";
  }
  return confirmDone
    ? `#/ideas?focus=${ideaId}&confirm=done`
    : `#/ideas?focus=${ideaId}`;
}

export type ReminderEventListener = (
  event: string,
  handler: (payload: unknown) => void,
) => Promise<() => void>;

export interface RemindersDeps {
  api: RemindersApi;
  listen: ReminderEventListener;
  navigate: (hash: string) => void;
  /** Main-window `POST /v1/ideas/{id}/snooze` through `api_request`. */
  snooze: (ideaId: string, until: FallbackSnoozeUntil) => Promise<unknown>;
}

/** Restricts ids before they travel through the hash route. */
export function isSafeIdeaId(value: string): boolean {
  return value.length > 0 && value.length <= 64 && /^[A-Za-z0-9_-]+$/.test(value);
}

export function readFocusEvent(payload: unknown): FocusEvent {
  if (payload && typeof payload === "object" && "ideaId" in payload) {
    const raw = payload as { ideaId?: unknown; confirmDone?: unknown };
    if (typeof raw.ideaId === "string" && isSafeIdeaId(raw.ideaId)) {
      return { ideaId: raw.ideaId, confirmDone: raw.confirmDone === true };
    }
  }
  return { ideaId: null, confirmDone: false };
}

export function readMissedEvent(payload: unknown): MissedDigest | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const raw = payload as { count?: unknown; items?: unknown };
  if (typeof raw.count !== "number" || raw.count <= 0) {
    return null;
  }
  const items: MissedItem[] = [];
  if (Array.isArray(raw.items)) {
    for (const entry of raw.items) {
      if (!entry || typeof entry !== "object") {
        continue;
      }
      const item = entry as { id?: unknown; title?: unknown };
      if (typeof item.id === "string") {
        items.push({
          id: item.id,
          title: typeof item.title === "string" ? item.title : "",
        });
      }
    }
  }
  return { count: raw.count, items };
}

/** Validates a fallback from Rust (event or command); no key, no banner. */
export function readFallback(payload: unknown): FallbackReminder | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const raw = payload as {
    key?: unknown;
    ideaId?: unknown;
    title?: unknown;
    trigger?: unknown;
    allDay?: unknown;
  };
  if (typeof raw.key !== "string" || raw.key.length === 0) {
    return null;
  }
  const ideaId =
    typeof raw.ideaId === "string" && isSafeIdeaId(raw.ideaId) ? raw.ideaId : null;
  return {
    key: raw.key,
    ideaId,
    title: typeof raw.title === "string" ? raw.title : null,
    trigger: typeof raw.trigger === "string" ? raw.trigger : "due",
    allDay: raw.allDay === true,
  };
}

export function normalizePermission(value: string): NotificationPermission {
  return value === "granted" || value === "denied" ? value : "prompt";
}
