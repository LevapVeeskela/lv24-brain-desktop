import { makeAutoObservable, runInAction } from "mobx";
import type {
  Idea,
  IdeaReview,
  IdeaReviewRequest,
  IdeaUpdateInput,
} from "@/entities/ideas/model/types";
import type { MessageKey, MessageParams } from "@/shared/i18n";
import { errorMessage } from "@/shared/lib/errors";
import type { IdeaWriteOutcome } from "./IdeasStore";
import {
  snoozeChoices,
  type IdeaActionOptions,
  type IdeaSnoozeChoice,
  type IdeaSnoozeResult,
} from "./snooze";

/** Contract order (§18.1): each idea sits in the first section it matches. */
export const REVIEW_SECTION_KEYS = [
  "overdue",
  "stale",
  "undated",
  "oldSomeday",
] as const;
export type ReviewSectionKey = (typeof REVIEW_SECTION_KEYS)[number];

export const REVIEW_STALE_DAY_OPTIONS = [7, 14, 30] as const;
export const REVIEW_DEFAULT_STALE_DAYS = 14;
/** Fixed by the engine for `old_someday`; not tied to `stale_days`. */
export const REVIEW_OLD_SOMEDAY_DAYS = 30;
/** Per-viewer convenience only; the review works without it. */
export const REVIEW_STALE_DAYS_STORAGE_KEY = "lv24.ideas.review.staleDays";

export interface ReviewSection {
  key: ReviewSectionKey;
  ideas: Idea[];
}

/** The non-empty sections in contract order. */
export function reviewSections(review: IdeaReview | null): ReviewSection[] {
  if (!review) {
    return [];
  }
  return REVIEW_SECTION_KEYS.map((key) => ({ key, ideas: review[key] })).filter(
    (section) => section.ideas.length > 0,
  );
}

/** True only for a loaded review with every section empty. */
export function isReviewEmpty(review: IdeaReview | null): boolean {
  return review !== null && reviewSections(review).length === 0;
}

/**
 * Presets valid for every selected idea: "in 1h" disappears as soon as one
 * selected idea is all-day, because the engine keeps it all-day.
 */
export function bulkSnoozeChoices(ideas: readonly Idea[]): IdeaSnoozeChoice[] {
  if (ideas.length === 0) {
    return [];
  }
  const [first, ...rest] = ideas.map((idea) => snoozeChoices(idea));
  return first.filter((choice) =>
    rest.every((choices) => choices.some((other) => other.until === choice.until)),
  );
}

export type ReviewAction =
  | { kind: "snooze"; until: string }
  | { kind: "someday" }
  | { kind: "drop"; reason?: string };

export interface ReviewFailure {
  id: string;
  title: string;
  message: string;
  /** A 409: the idea changed elsewhere and the list was refetched. */
  conflict?: boolean;
}

type ApplyFailure = Pick<ReviewFailure, "message" | "conflict">;

export interface ReviewOutcome {
  total: number;
  succeeded: number;
  failures: ReviewFailure[];
  /** Set for a one-idea apply so the toast can name it. */
  title?: string;
}

/**
 * The drop dialog (and its typed reason) stays open for a retry when every
 * id failed; any success, or nothing to do, closes it.
 */
export function keepDropDialog(outcome: Pick<ReviewOutcome, "total" | "succeeded">): boolean {
  return outcome.total > 0 && outcome.succeeded === 0;
}

/** The writes the review needs; `IdeasStore` implements both on its save chain. */
export interface ReviewWriter {
  /** One list refresh after a batch; each write skips its own. */
  refresh(): Promise<void>;
  snooze(
    id: string,
    until: string,
    options?: IdeaActionOptions,
  ): Promise<IdeaSnoozeResult>;
  write(
    id: string,
    patch: IdeaUpdateInput,
    options?: IdeaActionOptions,
  ): Promise<IdeaWriteOutcome>;
}

export type IdeaReviewFetcher = (
  request: IdeaReviewRequest,
) => Promise<IdeaReview>;

type ReviewStorage = Pick<Storage, "getItem" | "setItem">;

export interface IdeasReviewStoreOptions {
  /** `null` disables persistence; omitted uses `localStorage` when present. */
  storage?: ReviewStorage | null;
}

type Translate = (key: MessageKey, params?: MessageParams) => string;

const EMPTY_OUTCOME: ReviewOutcome = { total: 0, succeeded: 0, failures: [] };

/** Someday rows are already someday; the action is offered for the rest. */
export function canMoveToSomeday(idea: Pick<Idea, "status">): boolean {
  return idea.status !== "someday";
}

function actionTargets(ideas: Idea[], action: ReviewAction): Idea[] {
  if (action.kind === "someday") {
    return ideas.filter(canMoveToSomeday);
  }
  return ideas;
}

function patchFor(action: ReviewAction): IdeaUpdateInput {
  if (action.kind === "someday") {
    return { status: "someday" };
  }
  const reason = action.kind === "drop" ? action.reason?.trim() : undefined;
  return reason
    ? { status: "dropped", completionNote: reason }
    : { status: "dropped" };
}

const SINGLE_SUCCESS: Record<ReviewAction["kind"], MessageKey> = {
  snooze: "ideas.snooze.done",
  someday: "ideas.review.somedayDone",
  drop: "ideas.review.dropDone",
};

/** One toast for the whole apply: success, or "Updated 3 of 4; 1 failed: …". */
export function reviewOutcomeMessage(
  outcome: ReviewOutcome,
  action: ReviewAction,
  t: Translate,
): { variant: "success" | "error"; message: string } {
  if (outcome.failures.length === 0) {
    const message =
      outcome.total === 1 && outcome.title !== undefined
        ? t(SINGLE_SUCCESS[action.kind], { title: outcome.title })
        : t("ideas.review.batchDone", { count: outcome.succeeded });
    return { variant: "success", message };
  }
  // Identical errors collapse into one clause: "“A”, “B”: locked".
  const groups = new Map<string, string[]>();
  for (const failure of outcome.failures) {
    const error = failure.conflict ? t("ideas.snooze.conflict") : failure.message;
    const titles = groups.get(error) ?? [];
    titles.push(t("ideas.review.quotedTitle", { title: failure.title }));
    groups.set(error, titles);
  }
  const errors = [...groups]
    .map(([error, titles]) =>
      t("ideas.review.failure", { titles: titles.join(", "), error }),
    )
    .join("; ");
  return {
    variant: "error",
    message: t("ideas.review.batchPartial", {
      done: outcome.succeeded,
      total: outcome.total,
      failed: outcome.failures.length,
      errors,
    }),
  };
}

function browserStorage(): ReviewStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function isStaleDayOption(value: number): boolean {
  return (REVIEW_STALE_DAY_OPTIONS as readonly number[]).includes(value);
}

/**
 * K6 weekly review state: the read-only sections from `GET /v1/ideas/review`,
 * the row selection and the explicit actions. Writes go one id at a time
 * through the ideas store's save chain; nothing is ever completed or deleted.
 */
export class IdeasReviewStore {
  review: IdeaReview | null = null;
  loading = false;
  loaded = false;
  error: string | null = null;
  staleDays: number = REVIEW_DEFAULT_STALE_DAYS;
  projectId: string | null = null;
  selected: string[] = [];
  busy = false;

  private readonly fetchReview: IdeaReviewFetcher;
  private readonly writer: ReviewWriter;
  private readonly storage: ReviewStorage | null;
  private token = 0;

  constructor(
    fetchReview: IdeaReviewFetcher,
    writer: ReviewWriter,
    options: IdeasReviewStoreOptions = {},
  ) {
    this.fetchReview = fetchReview;
    this.writer = writer;
    this.storage =
      options.storage === undefined ? browserStorage() : options.storage;
    this.staleDays = this.readStaleDays();
    makeAutoObservable<IdeasReviewStore, "fetchReview" | "writer" | "storage">(
      this,
      { fetchReview: false, writer: false, storage: false },
      { autoBind: true },
    );
  }

  get sections(): ReviewSection[] {
    return reviewSections(this.review);
  }

  get empty(): boolean {
    return isReviewEmpty(this.review);
  }

  /** Every row in display order; selection and select-all read it. */
  get rows(): Idea[] {
    return this.sections.flatMap((section) => section.ideas);
  }

  get selectedIdeas(): Idea[] {
    const ids = new Set(this.selected);
    return this.rows.filter((idea) => ids.has(idea.id));
  }

  get allSelected(): boolean {
    return this.rows.length > 0 && this.selected.length === this.rows.length;
  }

  /** Some but not all rows selected: the select-all box is indeterminate. */
  get someSelected(): boolean {
    return this.selected.length > 0 && !this.allSelected;
  }

  isSelected(id: string): boolean {
    return this.selected.includes(id);
  }

  setProject(projectId: string | null): void {
    this.projectId = projectId;
  }

  setStaleDays(days: number): Promise<void> {
    if (!isStaleDayOption(days)) {
      return Promise.resolve();
    }
    this.staleDays = days;
    try {
      this.storage?.setItem(REVIEW_STALE_DAYS_STORAGE_KEY, String(days));
    } catch {
      // Blocked storage: the window still applies for this session.
    }
    return this.load();
  }

  toggle(id: string): void {
    this.selected = this.isSelected(id)
      ? this.selected.filter((value) => value !== id)
      : [...this.selected, id];
  }

  selectAll(): void {
    this.selected = this.rows.map((idea) => idea.id);
  }

  clearSelection(): void {
    this.selected = [];
  }

  async load(): Promise<void> {
    const token = ++this.token;
    this.loading = true;
    this.error = null;
    const request: IdeaReviewRequest = {
      ...(this.projectId ? { projectId: this.projectId } : {}),
      staleDays: this.staleDays,
    };
    try {
      const review = await this.fetchReview(request);
      if (token !== this.token) {
        return;
      }
      runInAction(() => {
        this.review = review;
        this.loaded = true;
        const ids = new Set(this.rows.map((idea) => idea.id));
        this.selected = this.selected.filter((id) => ids.has(id));
      });
    } catch (cause) {
      if (token !== this.token) {
        return;
      }
      runInAction(() => {
        this.error = errorMessage(cause);
      });
    } finally {
      if (token === this.token) {
        runInAction(() => {
          this.loading = false;
        });
      }
    }
  }

  /** Applies the action to the current selection. */
  applyBulk(action: ReviewAction): Promise<ReviewOutcome> {
    return this.apply([...this.selected], action);
  }

  /**
   * Sequential, one call per id, then one review refetch. Succeeded ids leave
   * the selection; failed ones stay selected for a retry.
   */
  async apply(ids: string[], action: ReviewAction): Promise<ReviewOutcome> {
    if (this.busy) {
      return EMPTY_OUTCOME;
    }
    const byId = new Map(this.rows.map((idea) => [idea.id, idea]));
    const targets = actionTargets(
      ids.flatMap((id) => {
        const idea = byId.get(id);
        return idea ? [idea] : [];
      }),
      action,
    );
    if (targets.length === 0) {
      return EMPTY_OUTCOME;
    }
    this.busy = true;
    const failures: ReviewFailure[] = [];
    const done = new Set<string>();
    try {
      for (const idea of targets) {
        const failure = await this.applyOne(idea, action);
        if (failure === null) {
          done.add(idea.id);
        } else {
          failures.push({ id: idea.id, title: idea.title, ...failure });
        }
      }
      await this.writer.refresh();
    } finally {
      runInAction(() => {
        this.selected = this.selected.filter((id) => !done.has(id));
        this.busy = false;
      });
    }
    await this.load();
    return {
      total: targets.length,
      succeeded: done.size,
      failures,
      ...(targets.length === 1 ? { title: targets[0].title } : {}),
    };
  }

  /** Returns null on success, otherwise the failure. */
  private async applyOne(
    idea: Idea,
    action: ReviewAction,
  ): Promise<ApplyFailure | null> {
    try {
      if (action.kind === "snooze") {
        const result = await this.writer.snooze(idea.id, action.until, {
          silent: true,
          refresh: false,
          revision: idea.updatedAt,
        });
        if (result.status === "ok") {
          return null;
        }
        return result.status === "conflict"
          ? { message: "", conflict: true }
          : { message: result.message ?? "" };
      }
      const result = await this.writer.write(idea.id, patchFor(action), {
        silent: true,
        refresh: false,
        revision: idea.updatedAt,
      });
      if (result.status === "error") {
        return { message: result.message };
      }
      return result.status === "conflict" ? { message: "", conflict: true } : null;
    } catch (cause) {
      return { message: errorMessage(cause) };
    }
  }

  private readStaleDays(): number {
    try {
      const raw = this.storage?.getItem(REVIEW_STALE_DAYS_STORAGE_KEY);
      const value = raw ? Number(raw) : NaN;
      return isStaleDayOption(value) ? value : REVIEW_DEFAULT_STALE_DAYS;
    } catch {
      return REVIEW_DEFAULT_STALE_DAYS;
    }
  }
}
