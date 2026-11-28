import type { Idea } from "./types";

/**
 * What the dashboard "Ideas today" card reads. The page-level `IdeasStore`
 * satisfies it structurally, so widgets depend on this contract, never on the
 * ideas page.
 */
export interface IdeasTodaySource {
  readonly openCount: number;
  /** Overdue and today ideas, at most three, already ordered. */
  readonly todayPreview: readonly Idea[];
  nowDate(): Date;
}
