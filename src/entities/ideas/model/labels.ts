import type { MessageKey, MessageParams } from "@/shared/i18n";
import { dueState } from "./dueState";
import { dueChip, type DueChip, type LeadParts } from "./format";
import type { Idea, IdeaPriority, IdeaStatus } from "./types";

export const IDEA_STATUS_LABEL_KEYS: Record<IdeaStatus, MessageKey> = {
  open: "ideas.status.open",
  doing: "ideas.status.doing",
  done: "ideas.status.done",
  dropped: "ideas.status.dropped",
  someday: "ideas.status.someday",
};

export const IDEA_PRIORITY_LABEL_KEYS: Record<IdeaPriority, MessageKey> = {
  low: "ideas.priority.low",
  normal: "ideas.priority.normal",
  high: "ideas.priority.high",
};

type Translate = (key: MessageKey, params?: MessageParams) => string;

export function dueChipText(chip: DueChip, t: Translate): string {
  switch (chip.kind) {
    case "overdue":
      return t("ideas.daysOverdue", { count: chip.days });
    case "time":
      return chip.time;
    case "allDay":
      return t("ideas.dueAllDay");
    case "weekday":
    case "date":
      return chip.label;
  }
}

export function leadText(parts: LeadParts, t: Translate): string {
  switch (parts.unit) {
    case "minute":
      return t("ideas.lead.minute", { count: parts.count });
    case "hour":
      return t("ideas.lead.hour", { count: parts.count });
    case "day":
      return t("ideas.lead.day", { count: parts.count });
  }
}

/** Short due text for a row or preview; `overdue` decides the warning pill. */
export interface IdeaDueLabel {
  text: string;
  overdue: boolean;
}

/**
 * The one due label the list and the dashboard share. Closed and someday
 * ideas get none (the engine due state is `none` for them), so a parked idea
 * with a past date never shows a false overdue warning.
 */
export function ideaDueLabel(
  idea: Pick<Idea, "status" | "dueAt" | "dueDate">,
  now: Date,
  locale: string,
  t: Translate,
): IdeaDueLabel | null {
  const state = dueState(idea, now);
  if (state === "none") {
    return null;
  }
  const chip = dueChip(idea, now, locale);
  if (!chip) {
    return null;
  }
  if (state === "overdue" && (chip.kind === "time" || chip.kind === "allDay")) {
    // A due that passed earlier today: same-day time, but overdue wording.
    const time = chip.kind === "time" ? chip.time : t("ideas.dueAllDay");
    return { text: t("ideas.overdueSince", { time }), overdue: true };
  }
  return { text: dueChipText(chip, t), overdue: state === "overdue" };
}
