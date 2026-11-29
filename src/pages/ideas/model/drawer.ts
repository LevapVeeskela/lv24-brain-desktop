import type { Idea } from "@/entities/ideas/model/types";
import type { MessageKey, MessageParams } from "@/shared/i18n";
import { draftsEqual, toIdeaDraft, type IdeaDraft } from "./draft";

export type DrawerCloseAction = "close" | "commit-and-close" | "confirm-discard";

/**
 * Autosave means closing commits a pending edit. Only an edit whose own field
 * save just failed would be lost silently, so only that case asks first. A
 * page-wide action error (a failed snooze or trash) is not a reason to drop it.
 */
export function drawerCloseAction(state: {
  dirty: boolean;
  fieldSaveFailed: boolean;
}): DrawerCloseAction {
  if (!state.dirty) {
    return "close";
  }
  return state.fieldSaveFailed ? "confirm-discard" : "commit-and-close";
}

export interface DrawerStatusInput {
  saving: boolean;
  snoozeBusy: boolean;
  /** The drawer's own last field save failed. */
  fieldSaveFailed: boolean;
  /** The drawer's own last snooze failed (not a conflict). */
  snoozeFailed: boolean;
  snoozeConflict: boolean;
  /** The page-wide action error, whatever action set it. */
  error: string | null;
  savedOnce: boolean;
}

export interface DrawerStatus {
  key: MessageKey;
  params?: MessageParams;
  problem: boolean;
}

/** One quiet status line; each failure is named by the action that failed. */
export function drawerStatus(input: DrawerStatusInput): DrawerStatus {
  if (input.snoozeBusy) {
    return { key: "ideas.snooze.busy", problem: false };
  }
  if (input.saving) {
    return { key: "ideas.saving", problem: false };
  }
  const error = input.error?.trim() ?? "";
  // Without a reason, a generic sentence instead of "Couldn't snooze: ".
  if (input.fieldSaveFailed) {
    return error
      ? { key: "ideas.saveFailed", params: { error }, problem: true }
      : { key: "ideas.saveFailedGeneric", problem: true };
  }
  if (input.snoozeFailed) {
    return error
      ? { key: "ideas.snoozeFailed", params: { error }, problem: true }
      : { key: "ideas.snoozeFailedGeneric", problem: true };
  }
  if (input.snoozeConflict) {
    return { key: "ideas.snooze.conflict", problem: true };
  }
  if (input.error) {
    return { key: "ideas.actionFailed", params: { error }, problem: true };
  }
  return input.savedOnce
    ? { key: "ideas.saved", problem: false }
    : { key: "ideas.autosave", problem: false };
}

/** Drawer fields typed as text; Esc in one of them reverts it. */
export type DrawerTextField =
  | "title"
  | "completionNote"
  | "projectId"
  | "dueDate"
  | "dueTime"
  | "tags"
  | "body";

/**
 * Esc in a text field: the field goes back to its committed value
 * (`baseline` is the pending save or the stored idea), the rest of the draft
 * stays. `null` means the field holds no uncommitted text, so the Esc falls
 * through to the drawer (close).
 */
export function revertDraftField(
  draft: IdeaDraft,
  baseline: IdeaDraft,
  field: DrawerTextField,
): IdeaDraft | null {
  if (draft[field] === baseline[field]) {
    return null;
  }
  return { ...draft, [field]: baseline[field] };
}

/**
 * After a snooze, the due fields come from the snoozed idea. Other unsaved
 * fields stay, so a later commit sends them but can no longer revert the due.
 */
export function applySnoozedDue(draft: IdeaDraft, snoozed: Idea): IdeaDraft {
  const due = toIdeaDraft(snoozed);
  return { ...draft, dueDate: due.dueDate, dueTime: due.dueTime };
}

/**
 * The drawer draft after the idea changed. A list row omits the body; the
 * store replaces it with the detail read (or a refresh), so a draft the user
 * has not edited yet is re-seeded. An edited draft stays exactly as typed.
 */
export function reseedDraft(current: IdeaDraft, previous: Idea, idea: Idea): IdeaDraft {
  if (draftsEqual(current, toIdeaDraft(previous))) {
    return toIdeaDraft(idea);
  }
  return current;
}
