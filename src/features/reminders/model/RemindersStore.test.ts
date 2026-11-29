import { describe, expect, it, vi } from "vitest";
import { RemindersStore } from "./RemindersStore";
import {
  fallbackSnoozeChoices,
  type FallbackReminder,
  type RemindersApi,
  type RemindersDeps,
  type RemindersStatus,
  type ReminderSettings,
} from "./types";

const settings: ReminderSettings = {
  remindersEnabled: true,
  defaultLeadMinutes: 10,
  quietHoursStart: "22:00",
  quietHoursEnd: "08:00",
  hideTitles: false,
  notifySound: true,
};

const status: RemindersStatus = {
  settings,
  permission: "granted",
  missed: null,
  deliveryError: null,
};

const timedFallback: FallbackReminder = {
  key: "idea-a|2026-11-27T12:00:00Z|due",
  ideaId: "idea-a",
  title: "Fix the footer",
  trigger: "due",
  allDay: false,
};

const allDayFallback: FallbackReminder = {
  key: "idea-b|2026-11-27|due",
  ideaId: "idea-b",
  title: "Dark calendar",
  trigger: "due",
  allDay: true,
};

function harness(
  overrides: Partial<RemindersApi> = {},
  snooze: RemindersDeps["snooze"] = vi.fn(async () => undefined),
) {
  const events = new Map<string, (payload: unknown) => void>();
  const navigations: string[] = [];
  const api: RemindersApi = {
    fallbacks: vi.fn(async () => []),
    dismissFallback: vi.fn(async () => undefined),
    status: vi.fn(async () => status),
    save: vi.fn(async (next: ReminderSettings) => ({
      ...status,
      settings: next,
    })),
    dismissDigest: vi.fn(async () => undefined),
    testNotification: vi.fn(async () => ({
      delivered: true,
      permission: "granted",
      error: null,
    })),
    ...overrides,
  };
  const deps: RemindersDeps = {
    api,
    listen: async (event, handler) => {
      events.set(event, handler);
      return () => events.delete(event);
    },
    navigate: (hash) => navigations.push(hash),
    snooze,
  };
  return {
    api,
    events,
    navigations,
    snooze,
    store: new RemindersStore(deps),
  };
}

describe("RemindersStore", () => {
  it("loads status, then routes focus and missed events", async () => {
    const { events, navigations, store } = harness();
    await store.start();

    expect(store.settings?.remindersEnabled).toBe(true);
    expect(store.permission).toBe("granted");

    events.get("ideas-focus")?.({ ideaId: "idea-01J8ZQ4T7X" });
    expect(navigations.at(-1)).toBe("#/ideas?focus=idea-01J8ZQ4T7X");

    events.get("ideas-focus")?.({ ideaId: "bad id" });
    expect(navigations.at(-1)).toBe("#/ideas");

    events.get("ideas-missed")?.({
      count: 2,
      items: [
        { id: "idea-a", title: "A" },
        { id: "idea-b", title: "B" },
      ],
    });
    expect(store.missed?.count).toBe(2);
    store.dismissMissed();
    expect(store.missed).toBeNull();
  });

  it("queues every in-app fallback from one tick", async () => {
    const { api, events, store } = harness();
    await store.start();

    events.get("ideas-reminder")?.(timedFallback);
    events.get("ideas-reminder")?.(allDayFallback);
    // The same trigger again must not duplicate the banner.
    events.get("ideas-reminder")?.(timedFallback);

    expect(store.fallbacks.map((item) => item.title)).toEqual([
      "Fix the footer",
      "Dark calendar",
    ]);
    store.dismissFallback(timedFallback.key);
    expect(store.fallbacks.map((item) => item.title)).toEqual(["Dark calendar"]);
    expect(api.dismissFallback).toHaveBeenCalledWith(timedFallback.key);
  });

  it("loads the fallbacks Rust keeps, so a webview reload keeps them", async () => {
    const { api, store } = harness({
      fallbacks: vi.fn(async () => [timedFallback, allDayFallback]),
    });
    await store.start();

    expect(api.fallbacks).toHaveBeenCalledTimes(1);
    expect(store.fallbacks.map((item) => item.key)).toEqual([
      timedFallback.key,
      allDayFallback.key,
    ]);
    expect(store.fallbacks[1]?.allDay).toBe(true);
  });

  it("keeps a banner whose event arrived while the list was loading", async () => {
    let release: (list: FallbackReminder[]) => void = () => undefined;
    const { api, events, store } = harness({
      fallbacks: vi.fn(
        () =>
          new Promise<FallbackReminder[]>((resolve) => {
            release = resolve;
          }),
      ),
    });
    const starting = store.start();
    await vi.waitFor(() => expect(api.fallbacks).toHaveBeenCalledTimes(1));
    // Rust read its list before this toast was refused.
    events.get("ideas-reminder")?.(allDayFallback);
    release([timedFallback]);
    await starting;
    expect(store.fallbacks.map((item) => item.key)).toEqual([
      timedFallback.key,
      allDayFallback.key,
    ]);

    // A later reload starts from Rust's list again (the buffer was cleared).
    const reload = store.loadFallbacks();
    release([timedFallback]);
    await reload;
    expect(store.fallbacks.map((item) => item.key)).toEqual([timedFallback.key]);
  });

  it("restores a dismissed banner when Rust cannot drop it", async () => {
    const { api, events, store } = harness({
      dismissFallback: vi.fn(async () => {
        throw new Error("ipc down");
      }),
    });
    await store.start();
    events.get("ideas-reminder")?.(timedFallback);
    events.get("ideas-reminder")?.(allDayFallback);

    store.dismissFallback(timedFallback.key);
    expect(store.fallbacks.map((item) => item.key)).toEqual([allDayFallback.key]);
    await vi.waitFor(() =>
      expect(store.fallbacks.map((item) => item.key)).toEqual([
        timedFallback.key,
        allDayFallback.key,
      ]),
    );
    expect(api.dismissFallback).toHaveBeenCalledWith(timedFallback.key);
  });

  it("drops a toast-snoozed idea's banners on ideas-changed", async () => {
    const { events, store } = harness({
      fallbacks: vi.fn(async () => [timedFallback, allDayFallback]),
    });
    await store.start();

    events.get("ideas-changed")?.({ ideaId: "idea-a", confirmDone: false });

    expect(store.fallbacks.map((item) => item.key)).toEqual([allDayFallback.key]);
  });

  it("re-reads the banners when hideTitles is turned on", async () => {
    const fallbacks = vi
      .fn<RemindersApi["fallbacks"]>()
      .mockResolvedValueOnce([timedFallback])
      .mockResolvedValueOnce([{ ...timedFallback, title: null }]);
    const { store } = harness({ fallbacks });
    await store.start();
    expect(store.fallbacks[0]?.title).toBe("Fix the footer");

    await store.save({ hideTitles: true });
    await vi.waitFor(() => expect(store.fallbacks[0]?.title).toBeNull());
    expect(fallbacks).toHaveBeenCalledTimes(2);
    expect(store.fallbacks).toHaveLength(1);
  });

  it("drops a malformed fallback payload", async () => {
    const { events, store } = harness();
    await store.start();

    events.get("ideas-reminder")?.({ ideaId: "idea-a", trigger: "due" });
    events.get("ideas-reminder")?.(null);

    expect(store.fallbacks).toEqual([]);
  });

  it("snoozes a fallback through the ideas API and clears its banners", async () => {
    const { api, snooze, store } = harness({
      fallbacks: vi.fn(async () => [timedFallback]),
    });
    const changed = vi.fn();
    store.onIdeasChanged(changed);
    await store.start();

    await store.snoozeFallback(timedFallback, "in 1h");

    expect(snooze).toHaveBeenCalledWith("idea-a", "in 1h");
    expect(store.fallbacks).toEqual([]);
    expect(api.dismissFallback).toHaveBeenCalledWith(timedFallback.key);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(store.actionError).toBeNull();
  });

  it("never sends the hour step for an all-day fallback", async () => {
    const { snooze, store } = harness({
      fallbacks: vi.fn(async () => [allDayFallback]),
    });
    await store.start();

    expect(fallbackSnoozeChoices(allDayFallback).map((c) => c.until)).toEqual([
      "tomorrow",
    ]);
    expect(fallbackSnoozeChoices(timedFallback).map((c) => c.until)).toEqual([
      "in 1h",
      "tomorrow",
    ]);
    await store.snoozeFallback(allDayFallback, "in 1h");
    expect(snooze).not.toHaveBeenCalled();

    await store.snoozeFallback(allDayFallback, "tomorrow");
    expect(snooze).toHaveBeenCalledWith("idea-b", "tomorrow");
  });

  it("keeps the banner and reports a failed snooze", async () => {
    const snooze = vi.fn(async () => {
      throw new Error("engine is paused");
    });
    const { store } = harness(
      { fallbacks: vi.fn(async () => [timedFallback]) },
      snooze,
    );
    await store.start();

    await store.snoozeFallback(timedFallback, "tomorrow");

    expect(store.fallbacks).toHaveLength(1);
    expect(store.actionError).toContain("engine is paused");
    expect(store.busyKey).toBeNull();
  });

  it("Done opens the idea with a confirm prompt instead of completing it", async () => {
    const { api, navigations, snooze, store } = harness({
      fallbacks: vi.fn(async () => [timedFallback]),
    });
    await store.start();

    store.confirmDoneFallback(timedFallback);

    expect(navigations.at(-1)).toBe("#/ideas?focus=idea-a&confirm=done");
    expect(snooze).not.toHaveBeenCalled();
    expect(api.save).not.toHaveBeenCalled();
    expect(store.fallbacks).toEqual([]);
  });

  it("routes a toast Done to the confirm prompt and a snooze to a refresh", async () => {
    const { events, navigations, store } = harness();
    const changed = vi.fn();
    const release = store.onIdeasChanged(changed);
    await store.start();

    events.get("ideas-focus")?.({ ideaId: "idea-a", confirmDone: true });
    expect(navigations.at(-1)).toBe("#/ideas?focus=idea-a&confirm=done");
    events.get("ideas-focus")?.({ ideaId: "bad id", confirmDone: true });
    expect(navigations.at(-1)).toBe("#/ideas");

    events.get("ideas-changed")?.({ ideaId: "idea-a" });
    expect(changed).toHaveBeenCalledTimes(1);
    release();
    events.get("ideas-changed")?.({ ideaId: "idea-a" });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("keeps permission separate from a delivery error", async () => {
    const { store } = harness({
      status: vi.fn(async () => ({
        ...status,
        permission: "granted",
        deliveryError: "toast failed",
      })),
    });
    await store.start();

    expect(store.permission).toBe("granted");
    expect(store.deliveryError).toBe("toast failed");
  });

  it("saves optimistically and rolls back on failure", async () => {
    const save = vi.fn(async () => {
      throw new Error("cannot write settings");
    });
    const { store } = harness({ save });
    await store.start();

    await store.save({ hideTitles: true });

    expect(save).toHaveBeenCalled();
    expect(store.settings?.hideTitles).toBe(false);
    expect(store.error).toContain("cannot write settings");
  });

  it("persists a successful change", async () => {
    const { store } = harness();
    await store.start();

    await store.save({ defaultLeadMinutes: 60 });

    expect(store.settings?.defaultLeadMinutes).toBe(60);
    expect(store.error).toBeNull();
  });

  it("reports a failed test notification without denying permission", async () => {
    const { store } = harness({
      testNotification: vi.fn(async () => ({
        delivered: false,
        permission: "granted",
        error: "toast failed",
      })),
    });
    await store.start();

    await store.testNotification();

    expect(store.testResult).toBe("failed");
    expect(store.testError).toBe("toast failed");
    expect(store.permission).toBe("granted");
  });

  it("reports a denied permission from the test notification", async () => {
    const { store } = harness({
      testNotification: vi.fn(async () => ({
        delivered: false,
        permission: "denied",
        error: "notifications are blocked",
      })),
    });
    await store.start();

    await store.testNotification();

    expect(store.testResult).toBe("failed");
    expect(store.permission).toBe("denied");
    expect(store.deliveryError).toBeNull();
  });
});
