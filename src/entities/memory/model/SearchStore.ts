import { makeAutoObservable, runInAction } from "mobx";
import { LocalApiError } from "@/shared/api/client";
import { errorMessage } from "@/shared/lib/errors";
import type { MemorySource } from "../api/memoryApi";
import {
  emptySearchFilters,
  SEARCH_MIN_LENGTH,
  type SearchFilters,
  type SearchHit,
  type SearchPage,
} from "./types";

export const SEARCH_PAGE_SIZE = 20;
export const SEARCH_DEBOUNCE_MS = 220;

export interface SearchScheduler {
  set(callback: () => void, delayMs: number): unknown;
  clear(handle: unknown): void;
}

const defaultScheduler: SearchScheduler = {
  set: (callback, delayMs) => setTimeout(callback, delayMs),
  clear: (handle) =>
    clearTimeout(handle as ReturnType<typeof setTimeout>),
};

interface SearchStoreOptions {
  debounceMs?: number;
  scheduler?: SearchScheduler;
}

export class SearchStore {
  projectId: string | null = null;
  /** Reads every project the agent allowlist serves instead of one project. */
  allProjects = false;
  query = "";
  appliedQuery = "";
  filters: SearchFilters = emptySearchFilters();
  hits: SearchHit[] = [];
  page = 0;
  hasMore = false;
  loading = false;
  loadingMore = false;
  searched = false;
  error: string | null = null;
  errorCode: string | null = null;
  notice: string | null = null;
  relaxed = false;

  private readonly api: MemorySource;
  private readonly debounceMs: number;
  private readonly scheduler: SearchScheduler;
  private timer: unknown = null;
  private cursor: string | null = null;
  private token = 0;

  constructor(api: MemorySource, options: SearchStoreOptions = {}) {
    this.api = api;
    this.debounceMs = options.debounceMs ?? SEARCH_DEBOUNCE_MS;
    this.scheduler = options.scheduler ?? defaultScheduler;
    makeAutoObservable(this, {}, { autoBind: true });
  }

  get tooShort(): boolean {
    return this.query.trim().length < SEARCH_MIN_LENGTH;
  }

  get isEmpty(): boolean {
    return this.searched && !this.error && !this.loading && this.hits.length === 0;
  }

  setProject(projectId: string, options: { search?: boolean } = {}): void {
    if (this.projectId === projectId) {
      return;
    }
    this.projectId = projectId;
    if (options.search === false) this.resetResults();
    else this.setQuery(this.query);
  }

  setAllProjects(value: boolean): void {
    if (this.allProjects === value) {
      return;
    }
    this.allProjects = value;
    this.submit();
  }

  setQuery(value: string): void {
    this.query = value;
    // Invalidate both the cursor and outstanding pages before the debounce window.
    this.resetResults();
    if (this.tooShort || !this.projectId) return;
    const token = this.token;
    this.loading = true;
    this.timer = this.scheduler.set(() => {
      if (token === this.token) this.submit();
    }, this.debounceMs);
  }

  submit(): void {
    this.resetResults();
    if (this.tooShort || !this.projectId) return;
    this.appliedQuery = this.query.trim();
    this.loading = true;
    void this.runPage(this.appliedQuery);
  }

  setFilters(patch: Partial<SearchFilters>): void {
    this.filters = {
      ...this.filters,
      ...patch,
      kinds: patch.kinds ? [...patch.kinds] : this.filters.kinds,
    };
    this.submit();
  }

  clearFilters(): void {
    this.setFilters(emptySearchFilters());
  }

  loadMore(): Promise<void> {
    if (
      !this.projectId ||
      !this.hasMore ||
      !this.cursor ||
      this.loading ||
      this.loadingMore
    ) {
      return Promise.resolve();
    }
    return this.runPage(this.appliedQuery, this.cursor);
  }

  retry(): void {
    if (this.hasMore && this.cursor) void this.loadMore();
    else this.submit();
  }

  resetResults(): void {
    this.token++;
    this.cancelTimer();
    this.appliedQuery = "";
    this.hits = [];
    this.page = 0;
    this.hasMore = false;
    this.loading = false;
    this.loadingMore = false;
    this.searched = false;
    this.error = null;
    this.errorCode = null;
    this.notice = null;
    this.relaxed = false;
    this.cursor = null;
  }

  dispose(): void {
    this.resetResults();
  }

  dismissError(): void {
    this.error = null;
    this.errorCode = null;
  }

  private cancelTimer(): void {
    if (this.timer !== null) {
      this.scheduler.clear(this.timer);
      this.timer = null;
    }
  }

  private async runPage(query: string, cursor?: string): Promise<void> {
    const projectId = this.projectId;
    if (!projectId) {
      return;
    }
    const token = this.token;
    const appending = cursor !== undefined && cursor === this.cursor;
    if (appending) {
      runInAction(() => {
        this.loadingMore = true;
        this.dismissError();
      });
    }
    try {
      const page: SearchPage = await this.api.search({
        query,
        projectId,
        allProjects: this.allProjects,
        filters: this.filters,
        limit: SEARCH_PAGE_SIZE,
        cursor,
      });
      if (token !== this.token || projectId !== this.projectId) {
        return;
      }
      runInAction(() => {
        this.hits = appending ? [...this.hits, ...page.hits] : page.hits;
        this.page = page.page;
        this.hasMore = page.hasMore;
        this.cursor = page.nextCursor ?? null;
        this.notice = page.notice ?? null;
        this.relaxed = page.relaxed;
        this.searched = true;
        this.appliedQuery = page.query || query;
        this.errorCode = null;
      });
    } catch (cause) {
      if (token !== this.token || projectId !== this.projectId) {
        return;
      }
      runInAction(() => {
        this.error = errorMessage(cause);
        this.errorCode = cause instanceof LocalApiError ? cause.code : null;
        this.searched = true;
      });
    } finally {
      if (token === this.token) {
        runInAction(() => {
          this.loading = false;
          this.loadingMore = false;
        });
      }
    }
  }
}
