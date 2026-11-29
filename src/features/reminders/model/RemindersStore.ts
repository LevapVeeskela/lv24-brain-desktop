import { listen } from "@tauri-apps/api/event";
import { makeAutoObservable, runInAction } from "mobx";
import { ideasApi } from "@/entities/ideas/api/ideasApi";
import { errorMessage } from "@/shared/lib/errors";
import { remindersApi } from "../api/remindersApi";
import {
  fallbackSnoozeChoices,
  ideasFocusHash,
  normalizePermission,
  readFallback,
  readFocusEvent,
  readMissedEvent,
  type FallbackReminder,
  type FallbackSnoozeUntil,
  type MissedDigest,
  type NotificationPermission,
  type ReminderEventListener,
  type RemindersDeps,
  type RemindersStatus,
  type ReminderSettings,
} from "./types";

const MAX_FALLBACKS = 10;

const listenToTauri: ReminderEventListener = (event, handler) =>
  listen<unknown>(event, (payload) => handler(payload.payload));

export const defaultReminderDeps: RemindersDeps = {
  api: remindersApi,
  listen: listenToTauri,
  navigate: (hash) => {
    window.location.hash = hash;
  },
  snooze: (ideaId, until) => ideasApi.snooze(ideaId, until),
};

/**
 * Reminder state shared by the AppLayout banner and the Settings section. The
 * Rust scheduler owns timing and delivery; this store only mirrors status and
 * routes events to the UI.
 */
export class RemindersStore {
  settings: ReminderSettings | null = null;
  permission: NotificationPermission = "prompt";
  missed: MissedDigest | null = null;
  /**
   * In-app fallbacks for toasts the OS refused. Rust owns the list (audit
   * #26); this mirrors it and is re-read on start, so a reload keeps it.
   */
  fallbacks: FallbackReminder[] = [];
  /** The fallback whose snooze is in flight. */
  busyKey: string | null = null;
  /** Last failed banner action (snooze), shown above the banners. */
  actionError: string | null = null;
  /** Toast delivery failure, kept apart from the permission state. */
  deliveryError: string | null = null;
  saving = false;
  testing = false;
  error: string | null = null;
  testResult: "ok" | "failed" | null = null;
  testError: string | null = null;

  private readonly deps: RemindersDeps;
  private started = false;
  private loaded = false;
  private inFlight = false;
  private persisted: ReminderSettings | null = null;
  private pendingPatch: Partial<ReminderSettings> | null = null;
  private unlisten: Array<() => void> = [];
  private readonly ideasChanged = new Set<() => void>();
  /** `loadFallbacks` calls in flight. */
  private fallbackLoads = 0;
  /** `ideas-reminder` events that arrived while a load was in flight. */
  private arrivedDuringLoad: FallbackReminder[] = [];

  constructor(deps: RemindersDeps = defaultReminderDeps) {
    this.deps = deps;
    makeAutoObservable<RemindersStore, "deps" | "ideasChanged">(
      this,
      { deps: false, ideasChanged: false },
      { autoBind: true },
    );
  }

  /** Subscribes to scheduler events and loads the current status once. */
  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    this.started = true;
    const subscriptions: Array<Promise<() => void>> = [
      this.deps.listen("ideas-focus", (payload) => this.applyFocus(payload)),
      this.deps.listen("ideas-missed", (payload) => this.applyMissed(payload)),
      this.deps.listen("ideas-reminder", (payload) => this.applyFallback(payload)),
      this.deps.listen("ideas-changed", (payload) => this.applyIdeasChanged(payload)),
    ];
    const results = await Promise.allSettled(subscriptions);
    for (const result of results) {
      if (result.status === "fulfilled") {
        this.unlisten.push(result.value);
      }
    }
    await Promise.all([this.load(), this.loadFallbacks()]);
  }

  /**
   * Replaces the banners with the list Rust keeps: after a webview reload, or
   * once hideTitles is on so titles already on screen are dropped.
   */
  async loadFallbacks(): Promise<void> {
    this.fallbackLoads += 1;
    try {
      const listed = await this.deps.api.fallbacks();
      runInAction(() => {
        this.fallbacks = [];
        for (const entry of listed) {
          this.addFallback(readFallback(entry));
        }
        // A refused toast reported while the list was being read may be
        // missing from it; keep it instead of losing it to the replace.
        for (const reminder of this.arrivedDuringLoad) {
          this.addFallback(reminder);
        }
      });
    } catch {
      // Best effort: the next refused toast arrives as an event anyway.
    } finally {
      runInAction(() => {
        this.fallbackLoads -= 1;
        if (this.fallbackLoads === 0) {
          this.arrivedDuringLoad = [];
        }
      });
    }
  }

  /** Subscribes to ideas changed by a reminder action; returns a disposer. */
  onIdeasChanged(listener: () => void): () => void {
    this.ideasChanged.add(listener);
    return () => {
      this.ideasChanged.delete(listener);
    };
  }

  async load(force = false): Promise<void> {
    if ((this.inFlight || this.loaded) && !force) {
      return;
    }
    this.inFlight = true;
    this.error = null;
    try {
      const status = await this.deps.api.status();
      runInAction(() => {
        this.applyStatus(status);
        this.loaded = true;
      });
    } catch (cause) {
      runInAction(() => {
        this.error = errorMessage(cause);
      });
    } finally {
      runInAction(() => {
        this.inFlight = false;
      });
    }
  }

  /** Optimistic save with rollback to the last value the Rust side confirmed. */
  async save(patch: Partial<ReminderSettings>): Promise<void> {
    if (!this.settings) {
      return;
    }
    this.settings = { ...this.settings, ...patch };
    this.error = null;
    if (this.saving) {
      this.pendingPatch = { ...(this.pendingPatch ?? {}), ...patch };
      return;
    }
    this.saving = true;
    try {
      const status = await this.deps.api.save(this.settings);
      runInAction(() => {
        this.applyStatus(status);
      });
      if (status.settings.hideTitles) {
        // Rust strips stored titles when listing; re-read the banners.
        void this.loadFallbacks();
      }
    } catch (cause) {
      runInAction(() => {
        this.error = errorMessage(cause);
        if (this.persisted) {
          this.settings = { ...this.persisted };
        }
      });
    } finally {
      runInAction(() => {
        this.saving = false;
      });
      const queued = this.pendingPatch;
      this.pendingPatch = null;
      if (queued) {
        void this.save(queued);
      }
    }
  }

  async testNotification(): Promise<void> {
    if (this.testing) {
      return;
    }
    this.testing = true;
    this.testResult = null;
    this.testError = null;
    this.error = null;
    try {
      const result = await this.deps.api.testNotification();
      const permission = normalizePermission(result.permission);
      runInAction(() => {
        this.testResult = result.delivered ? "ok" : "failed";
        this.testError = result.delivered ? null : (result.error ?? null);
        this.permission = permission;
        // Mirror the Rust guard: a denial is explained by the permission
        // notice, so it must not also raise a delivery error.
        this.deliveryError =
          result.delivered || permission === "denied"
            ? null
            : (result.error ?? null);
      });
    } catch (cause) {
      runInAction(() => {
        this.error = errorMessage(cause);
      });
    } finally {
      runInAction(() => {
        this.testing = false;
      });
    }
  }

  applyFocus(payload: unknown): void {
    const event = readFocusEvent(payload);
    this.focus(event.ideaId, event.confirmDone);
  }

  /**
   * Opens the Ideas drawer for the id, or the list when absent. With
   * `confirmDone` the page asks before completing; nothing completes here.
   */
  focus(ideaId: string | null, confirmDone = false): void {
    this.deps.navigate(ideasFocusHash(ideaId, confirmDone));
  }

  openIdeas(): void {
    this.focus(null);
  }

  applyMissed(payload: unknown): void {
    const event = readMissedEvent(payload);
    if (event) {
      this.missed = event;
    }
  }

  /** Queues every failed toast in a tick; duplicates from the same trigger fold. */
  applyFallback(payload: unknown): void {
    const reminder = readFallback(payload);
    if (reminder && this.fallbackLoads > 0) {
      this.arrivedDuringLoad.push(reminder);
    }
    this.addFallback(reminder);
  }

  private addFallback(reminder: FallbackReminder | null): void {
    if (!reminder) {
      return;
    }
    if (this.fallbacks.some((entry) => entry.key === reminder.key)) {
      return;
    }
    this.fallbacks = [...this.fallbacks, reminder].slice(-MAX_FALLBACKS);
  }

  /**
   * Snoozes the banner's idea through the main-window ideas API. The hour
   * step is refused for an all-day idea, which never offers it.
   */
  async snoozeFallback(
    fallback: FallbackReminder,
    until: FallbackSnoozeUntil,
  ): Promise<void> {
    const ideaId = fallback.ideaId;
    const allowed = fallbackSnoozeChoices(fallback).some(
      (choice) => choice.until === until,
    );
    if (!ideaId || !allowed || this.busyKey) {
      return;
    }
    this.busyKey = fallback.key;
    this.actionError = null;
    try {
      await this.deps.snooze(ideaId, until);
      runInAction(() => {
        this.clearIdeaFallbacks(ideaId);
      });
      this.notifyIdeasChanged();
    } catch (cause) {
      runInAction(() => {
        this.actionError = errorMessage(cause);
      });
    } finally {
      runInAction(() => {
        this.busyKey = null;
      });
    }
  }

  /**
   * "Done" from a banner: focus the idea and let the page ask for
   * confirmation. It never completes the idea itself.
   */
  confirmDoneFallback(fallback: FallbackReminder): void {
    if (!fallback.ideaId) {
      return;
    }
    this.clearIdeaFallbacks(fallback.ideaId);
    this.focus(fallback.ideaId, true);
  }

  dismissMissed(): void {
    this.missed = null;
    void this.deps.api.dismissDigest().catch(() => undefined);
  }

  /**
   * Hides the banner and tells Rust. When Rust cannot drop it, the banner
   * comes back in its place (it would return on the next reload anyway).
   */
  dismissFallback(key: string): void {
    const index = this.fallbacks.findIndex((entry) => entry.key === key);
    if (index < 0) {
      return;
    }
    const removed = this.fallbacks[index];
    this.fallbacks = this.fallbacks.filter((entry) => entry.key !== key);
    void this.deps.api.dismissFallback(key).catch(() => {
      runInAction(() => {
        if (this.fallbacks.some((entry) => entry.key === key)) {
          return;
        }
        const next = [...this.fallbacks];
        next.splice(Math.min(index, next.length), 0, removed);
        this.fallbacks = next.slice(-MAX_FALLBACKS);
      });
    });
  }

  dismissError(): void {
    this.error = null;
  }

  dismissActionError(): void {
    this.actionError = null;
  }

  private clearIdeaFallbacks(ideaId: string): void {
    const cleared = this.fallbacks.filter((entry) => entry.ideaId === ideaId);
    this.fallbacks = this.fallbacks.filter((entry) => entry.ideaId !== ideaId);
    for (const entry of cleared) {
      void this.deps.api.dismissFallback(entry.key).catch(() => undefined);
    }
  }

  /**
   * A toast snooze changed an idea: Rust already cleared its banners, so
   * drop them here too, then let subscribers refresh.
   */
  applyIdeasChanged(payload: unknown): void {
    const { ideaId } = readFocusEvent(payload);
    if (ideaId) {
      this.fallbacks = this.fallbacks.filter((entry) => entry.ideaId !== ideaId);
    }
    this.notifyIdeasChanged();
  }

  private notifyIdeasChanged(): void {
    for (const listener of this.ideasChanged) {
      listener();
    }
  }

  dispose(): void {
    for (const unlisten of this.unlisten) {
      try {
        unlisten();
      } catch {
        // Listener cleanup is best effort.
      }
    }
    this.unlisten = [];
    this.started = false;
  }

  private applyStatus(status: RemindersStatus): void {
    this.settings = status.settings;
    this.persisted = status.settings;
    this.permission = normalizePermission(status.permission);
    this.deliveryError = status.deliveryError ?? null;
    if (status.missed) {
      this.missed = status.missed;
    }
  }
}
