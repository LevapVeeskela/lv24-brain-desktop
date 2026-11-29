import { makeAutoObservable, runInAction } from "mobx";
import { ideasApi } from "@/entities/ideas/api/ideasApi";
import {
  IDEA_REMIND_MAX,
  isClosedIdeaStatus,
  type Idea,
  type IdeaCreateInput,
  type IdeaFilter,
  type IdeaProblem,
  type IdeasSource,
  type IdeaUpdateInput,
} from "@/entities/ideas/model/types";
import { LocalApiError } from "@/shared/api/client";
import { errorMessage } from "@/shared/lib/errors";
import {
  dueTodayCount,
  filterIdeas,
  groupIdeas,
  openIdeaCount,
  sortIdeas,
  todayPreview,
  type IdeaGroup,
} from "./focus";
import { parseLocalDateKey } from "./format";
import type { IdeaActionOptions, IdeaSnoozeResult } from "./snooze";

export type IdeasView = "focus" | "all" | "calendar" | "review";
/** Tab order on the Ideas page; arrows, Home and End move along it. */
export const IDEAS_VIEWS: readonly IdeasView[] = [
  "focus",
  "all",
  "calendar",
  "review",
];

/** What a status/field write ended with; `message` is the engine error. */
export type IdeaWriteOutcome =
  | { status: "ok"; idea: Idea }
  /** An empty patch: nothing to send, nothing failed. */
  | { status: "unchanged" }
  /** A 409 on a write sent with `revision`: the idea changed elsewhere. */
  | { status: "conflict" }
  | { status: "error"; message: string };
export type IdeaScope = "all" | "project";
export type IdeaAction =
  | "complete"
  | "reopen"
  | "save"
  | "snooze"
  | "trash"
  | "restore";

/** The engine's list maximum; the page has no pager, so ask for everything. */
const IDEA_LIST_LIMIT = 1000;

export interface IdeasStoreOptions {
  /** Injectable clock keeps grouping and due chips deterministic in tests. */
  now?: () => Date;
  /**
   * WS8 integration point: the desktop reminder settings pass their
   * `defaultLeadMinutes` getter here. The store writes the concrete value into
   * new ideas only; an edit never adds a lead the user did not choose.
   */
  defaultLeadMinutes?: () => number | null | undefined;
}

export class IdeasStore {
  items: Idea[] = [];
  problems: IdeaProblem[] = [];
  loading = false;
  loaded = false;
  error: string | null = null;
  /** Matches before the server-side limit; null until the first read. */
  total: number | null = null;

  view: IdeasView = "focus";
  scope: IdeaScope = "all";
  /** Current shell project; the page keeps it in sync with the rail. */
  projectId: string | null = null;
  query = "";
  showDone = false;

  cursorId: string | null = null;
  drawerId: string | null = null;

  quickAddBusy = false;
  quickAddError: string | null = null;

  action: IdeaAction | null = null;
  actionId: string | null = null;
  actionError: string | null = null;
  lastTrashed: Idea | null = null;
  lastCompleted: Idea | null = null;
  /** Opening an idea outside the loaded list failed; the page toasts it. */
  openError: string | null = null;
  /** Observable clock snapshot; computeds refresh when this changes. */
  nowAt = 0;

  private readonly source: IdeasSource;
  private readonly clock: () => Date;
  private defaultLeadMinutes?: () => number | null | undefined;
  private listToken = 0;
  private detailToken = 0;
  private inFlight: Promise<void> | null = null;
  private saveChain: Promise<unknown> = Promise.resolve();
  private clockTimer: ReturnType<typeof setInterval> | null = null;
  /**
   * Ideas fetched by id because the capped list did not include them (the
   * review can reach them). A refresh keeps them until the list has them.
   */
  private detachedIds = new Set<string>();
  /**
   * The server revision of a row whose `updatedAt` is a local optimistic
   * stamp (done/undo in flight). A CAS never sends the stamp.
   */
  private serverRevisions = new Map<string, string>();

  constructor(source: IdeasSource = ideasApi, options: IdeasStoreOptions = {}) {
    this.source = source;
    this.clock = options.now ?? (() => new Date());
    this.defaultLeadMinutes = options.defaultLeadMinutes;
    this.nowAt = this.clock().getTime();
    makeAutoObservable(this, {}, { autoBind: true });
  }

  /**
   * WS8 integration point: the reminders settings provider installs its live
   * `defaultLeadMinutes` getter here once the settings load, and clears it on
   * teardown. The value is read at write time and stored concretely.
   */
  setDefaultLeadMinutes(
    source: (() => number | null | undefined) | null,
  ): void {
    this.defaultLeadMinutes = source ?? undefined;
  }

  /** Current clock value for row formatting; not a cached MobX computed. */
  nowDate(): Date {
    return new Date(this.nowAt);
  }

  /** Re-reads the clock so day-based computeds invalidate around midnight. */
  refreshNow(): void {
    this.nowAt = this.clock().getTime();
  }

  /** Minute tick while the app shell is alive; `dispose` clears it. */
  startClock(intervalMs = 60_000): void {
    if (this.clockTimer !== null) {
      return;
    }
    this.clockTimer = setInterval(() => this.refreshNow(), intervalMs);
  }

  dispose(): void {
    if (this.clockTimer !== null) {
      clearInterval(this.clockTimer);
      this.clockTimer = null;
    }
  }

  /** Global count for the rail badge; ignores the page scope. */
  get openCount(): number {
    return openIdeaCount(this.items);
  }

  /**
   * Rows the capped list loaded. Ideas fetched by id (opened from the review
   * beyond the cap) are not part of it.
   */
  get loadedCount(): number {
    return this.items.filter((idea) => !this.detachedIds.has(idea.id)).length;
  }

  /** True when the engine matched more rows than the page loaded. */
  get truncated(): boolean {
    return this.total !== null && this.total > this.loadedCount;
  }

  get dueTodayCount(): number {
    return dueTodayCount(this.items, new Date(this.nowAt));
  }

  get scoped(): Idea[] {
    return filterIdeas(this.items, {
      scope: this.scope,
      projectId: this.projectId,
      query: this.query,
    });
  }

  /** Focus groups, always including Done; the page owns the collapse state. */
  get groups(): IdeaGroup[] {
    return groupIdeas(this.scoped, new Date(this.nowAt));
  }

  /** True when the Done group must be expanded without another click. */
  get doneExpanded(): boolean {
    return this.showDone || this.query.trim().length > 0;
  }

  get visible(): Idea[] {
    const list = sortIdeas(this.scoped);
    if (this.view === "focus" && !this.doneExpanded) {
      return list.filter((idea) => !isClosedIdeaStatus(idea.status));
    }
    return list;
  }

  get drawerIdea(): Idea | null {
    return this.items.find((idea) => idea.id === this.drawerId) ?? null;
  }

  /** The drawer offers snooze only when the source implements the route. */
  get canSnooze(): boolean {
    return typeof this.source.snooze === "function";
  }

  get drawerOpen(): boolean {
    return this.drawerId !== null;
  }

  get todayPreview(): Idea[] {
    return todayPreview(this.items, new Date(this.nowAt), 3);
  }

  load(options: { force?: boolean } = {}): Promise<void> {
    if (this.inFlight) {
      // A forced refresh must observe writes that happened after the current
      // read started; wait for it, then run a fresh read.
      return options.force
        ? this.inFlight.then(() => this.load({ force: true }))
        : this.inFlight;
    }
    if (this.loaded && !options.force) {
      return Promise.resolve();
    }
    const task = this.performLoad().finally(() => {
      if (this.inFlight === task) {
        this.inFlight = null;
      }
    });
    this.inFlight = task;
    return task;
  }

  refresh(): Promise<void> {
    return this.load({ force: true });
  }

  setView(view: IdeasView): void {
    if (this.view === view) {
      return;
    }
    this.view = view;
    this.cursorId = null;
    this.refreshNow();
  }

  setScope(scope: IdeaScope): void {
    const next = scope === "project" && !this.projectId ? "all" : scope;
    if (this.scope === next) {
      return;
    }
    this.scope = next;
    this.cursorId = null;
    this.refreshNow();
  }

  setProject(projectId: string | null): void {
    if (this.projectId === projectId) {
      return;
    }
    this.projectId = projectId;
    if (!projectId && this.scope === "project") {
      this.scope = "all";
    }
    this.cursorId = null;
    this.refreshNow();
  }

  setQuery(query: string): void {
    if (this.query === query) {
      return;
    }
    this.query = query;
    this.cursorId = null;
    this.refreshNow();
  }

  setShowDone(showDone: boolean): void {
    this.showDone = showDone;
    if (
      !showDone &&
      !this.query.trim() &&
      this.cursorId &&
      this.items.some(
        (idea) => idea.id === this.cursorId && isClosedIdeaStatus(idea.status),
      )
    ) {
      this.cursorId = null;
    }
    this.refreshNow();
  }

  setCursor(ideaId: string | null): void {
    this.cursorId = ideaId;
  }

  moveCursor(delta: number): void {
    const list = this.visible;
    if (list.length === 0) {
      return;
    }
    const index = list.findIndex((idea) => idea.id === this.cursorId);
    const next =
      index === -1
        ? delta > 0
          ? 0
          : list.length - 1
        : Math.min(list.length - 1, Math.max(0, index + delta));
    this.cursorId = list[next].id;
  }

  /**
   * Opens the drawer. An id outside the loaded list (beyond the cap, reached
   * from the review) is fetched first; a failed read sets `openError`.
   */
  openDrawer(ideaId: string): Promise<void> {
    if (!this.items.some((idea) => idea.id === ideaId)) {
      return this.openDetached(ideaId, ++this.detailToken);
    }
    this.drawerId = ideaId;
    this.cursorId = ideaId;
    this.actionError = null;
    // List rows omit the body; the detail read fills it before the drawer is
    // used for editing.
    void this.loadDetail(ideaId, ++this.detailToken);
    return Promise.resolve();
  }

  private async openDetached(ideaId: string, token: number): Promise<void> {
    this.openError = null;
    try {
      const idea = await this.source.get(ideaId);
      if (token !== this.detailToken) {
        return;
      }
      runInAction(() => {
        this.detachedIds.add(idea.id);
        this.replace(idea);
        this.drawerId = idea.id;
        this.cursorId = idea.id;
        this.actionError = null;
      });
    } catch (cause) {
      if (token !== this.detailToken) {
        return;
      }
      runInAction(() => {
        this.openError = errorMessage(cause);
      });
    }
  }

  closeDrawer(): void {
    this.drawerId = null;
  }

  /**
   * Title-only capture. `dueDate` is the calendar's all-day prefill; it is
   * validated here so a malformed key never reaches the source.
   */
  async quickAdd(
    title: string,
    options: { dueDate?: string } = {},
  ): Promise<boolean> {
    const value = title.trim();
    if (!value || this.quickAddBusy) {
      return false;
    }
    this.refreshNow();
    const dueDate =
      options.dueDate && parseLocalDateKey(options.dueDate)
        ? options.dueDate
        : undefined;
    runInAction(() => {
      this.quickAddBusy = true;
      this.quickAddError = null;
    });
    try {
      const lead = this.defaultLead();
      const input: IdeaCreateInput = {
        title: value,
        projectId: this.projectId ?? "personal",
        source: { type: "desktop" },
        ...(lead === null ? {} : { remindBeforeMinutes: lead }),
        ...(dueDate ? { dueDate } : {}),
      };
      const created = await this.source.create(input);
      runInAction(() => {
        this.items = [...this.items, created];
        this.loaded = true;
        this.cursorId = created.id;
      });
      await this.refresh();
      return true;
    } catch (cause) {
      runInAction(() => {
        this.quickAddError = errorMessage(cause);
      });
      return false;
    } finally {
      runInAction(() => {
        this.quickAddBusy = false;
      });
    }
  }

  /**
   * Completes an open idea or reopens a closed one. The row flips immediately
   * and rolls back if the write fails; the previous value powers undo.
   */
  async toggleDone(ideaId: string): Promise<boolean> {
    if (this.action) {
      return false;
    }
    this.refreshNow();
    const current = this.items.find((idea) => idea.id === ideaId);
    if (!current) {
      return false;
    }
    const closing = !isClosedIdeaStatus(current.status);
    const previous: Idea = { ...current, tags: [...current.tags] };
    const stamp = new Date(this.nowAt).toISOString();
    this.serverRevisions.set(ideaId, current.updatedAt);
    const optimistic: Idea = closing
      ? { ...current, status: "done", completedAt: stamp, updatedAt: stamp }
      : {
          ...current,
          status: "open",
          completedAt: undefined,
          completionNote: undefined,
          updatedAt: stamp,
        };
    runInAction(() => {
      this.action = closing ? "complete" : "reopen";
      this.actionId = ideaId;
      this.actionError = null;
      this.replace(optimistic);
      if (closing) {
        this.lastCompleted = previous;
      } else if (this.lastCompleted?.id === ideaId) {
        this.lastCompleted = null;
      }
    });
    try {
      const saved = await this.source.update(
        ideaId,
        closing
          ? { status: "done" }
          : { status: "open", completedAt: null, completionNote: null },
      );
      runInAction(() => {
        this.replace(saved);
        // The row now carries the server revision; a snooze queued while the
        // refresh below runs must CAS against it, not the pre-done one.
        this.serverRevisions.delete(ideaId);
      });
      await this.refresh();
      return true;
    } catch (cause) {
      runInAction(() => {
        this.replace(previous);
        this.serverRevisions.delete(ideaId);
        if (this.lastCompleted?.id === ideaId) {
          this.lastCompleted = null;
        }
        this.actionError = errorMessage(cause);
      });
      return false;
    } finally {
      runInAction(() => {
        this.serverRevisions.delete(ideaId);
        this.action = null;
        this.actionId = null;
      });
    }
  }

  async undoComplete(): Promise<boolean> {
    const previous = this.lastCompleted;
    if (!previous || this.action) {
      return false;
    }
    this.refreshNow();
    const stamp = new Date(this.nowAt).toISOString();
    const loaded = this.items.find((idea) => idea.id === previous.id);
    if (loaded) {
      this.serverRevisions.set(previous.id, loaded.updatedAt);
    }
    runInAction(() => {
      this.action = "reopen";
      this.actionId = previous.id;
      this.actionError = null;
      this.replace({ ...previous, updatedAt: stamp });
    });
    try {
      // The engine only reopens done/dropped to `open`; restoring a `doing`
      // or `someday` idea is a second allowed transition from `open`.
      const reopened = await this.source.update(previous.id, {
        status: "open",
      });
      const saved =
        previous.status === "open"
          ? reopened
          : await this.source.update(previous.id, {
              status: previous.status,
            });
      runInAction(() => {
        this.replace(saved);
        this.serverRevisions.delete(previous.id);
        this.lastCompleted = null;
      });
      await this.refresh();
      return true;
    } catch (cause) {
      runInAction(() => {
        this.lastCompleted = previous;
        this.actionError = errorMessage(cause);
        void this.load({ force: true });
      });
      return false;
    } finally {
      runInAction(() => {
        this.serverRevisions.delete(previous.id);
        this.action = null;
        this.actionId = null;
      });
    }
  }

  /**
   * Serializes saves so a blur that lands while the previous PATCH is still in
   * flight is not dropped. Each patch is merged by the source, so idempotent
   * repeats are harmless.
   */
  save(ideaId: string, patch: IdeaUpdateInput): Promise<boolean> {
    return this.write(ideaId, patch).then(
      (outcome) => outcome.status === "ok" || outcome.status === "unchanged",
    );
  }

  /**
   * `save` with the outcome: the review uses it for status moves (someday,
   * dropped) and, with `silent`, reports failures in its own batch toast.
   */
  write(
    ideaId: string,
    patch: IdeaUpdateInput,
    options: IdeaActionOptions = {},
  ): Promise<IdeaWriteOutcome> {
    if (Object.keys(patch).length === 0) {
      // Nothing to send; never an (untranslated) error toast.
      return Promise.resolve({ status: "unchanged" });
    }
    const task = this.saveChain.then(() =>
      this.performSave(ideaId, patch, options),
    );
    this.saveChain = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private async performSave(
    ideaId: string,
    patch: IdeaUpdateInput,
    options: IdeaActionOptions,
  ): Promise<IdeaWriteOutcome> {
    const silent = options.silent === true;
    this.refreshNow();
    runInAction(() => {
      this.action = "save";
      this.actionId = ideaId;
      if (!silent) {
        this.actionError = null;
      }
    });
    try {
      const saved = await this.source.update(
        ideaId,
        patch,
        options.revision,
      );
      runInAction(() => {
        this.replace(saved);
      });
      if (options.refresh !== false) {
        await this.refresh();
      }
      return { status: "ok", idea: saved };
    } catch (cause) {
      if (options.revision && isConflict(cause)) {
        // A batch (refresh: false) refreshes once at its end.
        if (options.refresh !== false) {
          await this.refresh();
        }
        return { status: "conflict" };
      }
      const message = errorMessage(cause);
      if (!silent) {
        runInAction(() => {
          this.actionError = message;
        });
      }
      return { status: "error", message };
    } finally {
      runInAction(() => {
        this.action = null;
        this.actionId = null;
      });
    }
  }

  /**
   * Moves the due by `until` with the loaded revision as the CAS guard. Runs on
   * the save chain so a blur save in flight cannot make it self-conflict. A 409
   * refetches and reports "conflict" without an error banner.
   */
  snooze(
    ideaId: string,
    until: string,
    options: IdeaActionOptions = {},
  ): Promise<IdeaSnoozeResult> {
    const task = this.saveChain.then(() =>
      this.performSnooze(ideaId, until, options),
    );
    this.saveChain = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private async performSnooze(
    ideaId: string,
    until: string,
    options: IdeaActionOptions,
  ): Promise<IdeaSnoozeResult> {
    const snooze = this.source.snooze?.bind(this.source);
    const current = this.items.find((idea) => idea.id === ideaId);
    // The review passes the revision it showed: CAS checks what the user saw,
    // and it also covers a row the capped list did not load.
    const revision =
      options.revision ?? this.serverRevisions.get(ideaId) ?? current?.updatedAt;
    const silent = options.silent === true;
    if (!snooze || !revision || !until.trim()) {
      return { status: "error" };
    }
    this.refreshNow();
    runInAction(() => {
      this.action = "snooze";
      this.actionId = ideaId;
      if (!silent) {
        this.actionError = null;
      }
    });
    try {
      const saved = await snooze(ideaId, until.trim(), revision);
      runInAction(() => {
        this.replace(saved);
      });
      if (options.refresh !== false) {
        await this.refresh();
      }
      return { status: "ok", idea: saved };
    } catch (cause) {
      if (isConflict(cause)) {
        // A batch (refresh: false) refreshes once at its end.
        if (options.refresh !== false) {
          await this.refresh();
        }
        return { status: "conflict" };
      }
      const message = errorMessage(cause);
      if (!silent) {
        runInAction(() => {
          this.actionError = message;
        });
      }
      return { status: "error", message };
    } finally {
      runInAction(() => {
        this.action = null;
        this.actionId = null;
      });
    }
  }

  /** Removes the row optimistically; `restoreLast` undoes the trash move. */
  async trash(ideaId: string): Promise<boolean> {
    if (this.action) {
      return false;
    }
    this.refreshNow();
    const previous = this.items;
    const previousDrawerId = this.drawerId;
    const previousCursorId = this.cursorId;
    const current = this.items.find((idea) => idea.id === ideaId);
    if (!current) {
      return false;
    }
    this.detachedIds.delete(ideaId);
    runInAction(() => {
      this.action = "trash";
      this.actionId = ideaId;
      this.actionError = null;
      this.items = this.items.filter((idea) => idea.id !== ideaId);
      if (this.drawerId === ideaId) {
        this.drawerId = null;
      }
      if (this.cursorId === ideaId) {
        this.cursorId = null;
      }
    });
    try {
      const trashed = await this.source.trash(ideaId);
      runInAction(() => {
        this.lastTrashed = trashed;
      });
      await this.refresh();
      return true;
    } catch (cause) {
      runInAction(() => {
        this.items = previous;
        // Restore the drawer/cursor the optimistic removal cleared, unless the
        // user already moved on to another row while the request was in flight.
        if (this.drawerId === null) {
          this.drawerId = previousDrawerId;
        }
        if (this.cursorId === null) {
          this.cursorId = previousCursorId;
        }
        this.actionError = errorMessage(cause);
      });
      return false;
    } finally {
      runInAction(() => {
        this.action = null;
        this.actionId = null;
      });
    }
  }

  trashCursor(): Promise<boolean> {
    return this.cursorId ? this.trash(this.cursorId) : Promise.resolve(false);
  }

  async restoreLast(): Promise<boolean> {
    const trashed = this.lastTrashed;
    if (!trashed || this.action) {
      return false;
    }
    this.refreshNow();
    runInAction(() => {
      this.action = "restore";
      this.actionId = trashed.id;
      this.actionError = null;
    });
    try {
      const restored = await this.source.restore(trashed.id);
      runInAction(() => {
        this.replace(restored);
        this.cursorId = restored.id;
        this.lastTrashed = null;
      });
      await this.refresh();
      return true;
    } catch (cause) {
      runInAction(() => {
        this.actionError = errorMessage(cause);
      });
      return false;
    } finally {
      runInAction(() => {
        this.action = null;
        this.actionId = null;
      });
    }
  }

  dismissError(): void {
    this.error = null;
    this.actionError = null;
    this.quickAddError = null;
    this.openError = null;
  }

  private replace(idea: Idea): void {
    let found = false;
    this.items = this.items.map((item) => {
      if (item.id !== idea.id) {
        return item;
      }
      found = true;
      return idea;
    });
    if (!found) {
      this.items = [...this.items, idea];
    }
  }

  /** The concrete desktop lead, or null when reminders are off. */
  private defaultLead(): number | null {
    const minutes = this.defaultLeadMinutes?.();
    if (minutes === undefined || minutes === null) {
      return null;
    }
    const value = Math.trunc(minutes);
    return value > 0 && value <= IDEA_REMIND_MAX ? value : null;
  }

  /**
   * Reads the full row (with body) for the open drawer. A stale response is
   * dropped, and a row that was trashed meanwhile is not resurrected.
   */
  private async loadDetail(ideaId: string, token: number): Promise<void> {
    try {
      const detail = await this.source.get(ideaId);
      if (token !== this.detailToken) {
        return;
      }
      runInAction(() => {
        const current = this.items.find((idea) => idea.id === ideaId);
        if (!current) {
          // Trashed while the read was in flight; do not resurrect it.
          return;
        }
        if (isOlderRevision(detail.updatedAt, current.updatedAt)) {
          // A save or refresh landed after this read started; its row is
          // newer than the detail response.
          return;
        }
        // A summary row may already carry a body from a finished save; do not
        // blank it with an equal-revision empty detail body.
        const next =
          !detail.body &&
          current.body &&
          detail.updatedAt === current.updatedAt
            ? { ...detail, body: current.body }
            : detail;
        this.replace(next);
      });
    } catch (cause) {
      if (token !== this.detailToken) {
        return;
      }
      runInAction(() => {
        this.actionError = errorMessage(cause);
      });
    }
  }

  private async performLoad(): Promise<void> {
    const token = ++this.listToken;
    runInAction(() => {
      this.nowAt = this.clock().getTime();
      this.loading = true;
      this.error = null;
    });
    try {
      const filter: IdeaFilter = { limit: IDEA_LIST_LIMIT };
      const result = await this.source.list(filter);
      if (token !== this.listToken) {
        return;
      }
      runInAction(() => {
        // List rows omit the body. Keep the open drawer's loaded body across a
        // refresh so editing a field cannot blank the textarea.
        const openDetail =
          this.drawerId === null
            ? null
            : (this.items.find((idea) => idea.id === this.drawerId) ?? null);
        const rows = result.ideas.map((idea) =>
          openDetail !== null &&
          idea.id === openDetail.id &&
          !idea.body &&
          openDetail.body
            ? { ...idea, body: openDetail.body }
            : idea,
        );
        // Ideas opened by id beyond the cap stay until the list includes them.
        const listed = new Set(rows.map((idea) => idea.id));
        for (const id of listed) {
          this.detachedIds.delete(id);
        }
        const detached = this.items.filter(
          (idea) => this.detachedIds.has(idea.id) && !listed.has(idea.id),
        );
        this.items = [...rows, ...detached];
        this.problems = result.problems;
        this.total = result.total ?? result.ideas.length;
        this.loaded = true;
        // A refresh after a mutation must not move the selection; only a row
        // that truly vanished (trash, another writer) clears the cursor.
        const ids = new Set(this.items.map((idea) => idea.id));
        if (this.drawerId !== null && !ids.has(this.drawerId)) {
          this.drawerId = null;
        }
        if (this.cursorId !== null && !ids.has(this.cursorId)) {
          this.cursorId = null;
        }
      });
    } catch (cause) {
      if (token !== this.listToken) {
        return;
      }
      runInAction(() => {
        this.error = errorMessage(cause);
      });
    } finally {
      if (token === this.listToken) {
        runInAction(() => {
          this.loading = false;
        });
      }
    }
  }
}

/** Compares engine revisions; invalid or empty stamps never count as older. */
function isOlderRevision(candidate: string, current: string): boolean {
  if (!candidate || !current) {
    return false;
  }
  const candidateTime = Date.parse(candidate);
  const currentTime = Date.parse(current);
  if (Number.isNaN(candidateTime) || Number.isNaN(currentTime)) {
    return candidate < current;
  }
  return candidateTime < currentTime;
}

/** A stale compare-and-swap revision. */
function isConflict(cause: unknown): boolean {
  return cause instanceof LocalApiError && cause.status === 409;
}
