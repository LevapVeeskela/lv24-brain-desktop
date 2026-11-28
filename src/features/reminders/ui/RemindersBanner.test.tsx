import { describe, expect, it, vi } from "vitest";
import { renderPage } from "@/test/render";
import { RemindersBanner } from "./RemindersBanner";
import { RemindersStore } from "../model/RemindersStore";
import type { RemindersApi } from "../model/types";

const api: RemindersApi = {
  fallbacks: vi.fn(async () => []),
  dismissFallback: vi.fn(async () => undefined),
  status: vi.fn(),
  save: vi.fn(),
  dismissDigest: vi.fn(async () => undefined),
  testNotification: vi.fn(),
};

function makeStore(): RemindersStore {
  return new RemindersStore({
    api,
    listen: async () => () => undefined,
    navigate: () => undefined,
    snooze: vi.fn(async () => undefined),
  });
}

describe("RemindersBanner", () => {
  it("renders nothing without a digest or fallback", () => {
    const html = renderPage(<RemindersBanner store={makeStore()} />);
    expect(html).not.toContain("While you were away");
    expect(html).not.toContain("reminders-banners");
  });

  it("renders the missed digest count and actions", () => {
    const store = makeStore();
    store.applyMissed({
      count: 2,
      items: [
        { id: "idea-a", title: "A" },
        { id: "idea-b", title: "B" },
      ],
    });

    const html = renderPage(<RemindersBanner store={store} />);

    expect(html).toContain("While you were away");
    expect(html).toContain("2 reminders were missed.");
    expect(html).toContain("Open ideas");
    expect(html).toContain("Dismiss");
  });

  it("uses the singular wording for one missed reminder", () => {
    const store = makeStore();
    store.applyMissed({ count: 1, items: [{ id: "idea-a", title: "A" }] });

    expect(renderPage(<RemindersBanner store={store} />)).toContain(
      "1 reminder was missed.",
    );
  });

  it("renders every queued in-app fallback", () => {
    const store = makeStore();
    store.applyFallback({
      key: "idea-a|2026-11-27T12:00:00Z|due",
      ideaId: "idea-a",
      title: "Fix the footer",
      trigger: "due",
      allDay: false,
    });
    store.applyFallback({
      key: "idea-b|2026-11-27|lead",
      ideaId: "idea-b",
      title: "Dark calendar",
      trigger: "lead",
      allDay: true,
    });

    const html = renderPage(<RemindersBanner store={store} />, "ru");

    expect(html).toContain("Напоминание");
    expect(html).toContain("Fix the footer");
    expect(html).toContain("Dark calendar");
    expect(html.match(/Открыть идею/g)).toHaveLength(2);
  });

  it("offers Snooze 1h, Tomorrow, Done and Open on a timed fallback", () => {
    const store = makeStore();
    store.applyFallback({
      key: "idea-a|2026-11-27T12:00:00Z|due",
      ideaId: "idea-a",
      title: "Fix the footer",
      trigger: "due",
      allDay: false,
    });

    const html = renderPage(<RemindersBanner store={store} />);

    expect(html).toContain('data-testid="reminders-fallback"');
    expect(html).toContain('data-testid="reminders-fallback-snooze-1h"');
    expect(html).toContain('data-testid="reminders-fallback-snooze-tomorrow"');
    expect(html).toContain('data-testid="reminders-fallback-done"');
    expect(html).toContain('data-testid="reminders-fallback-open"');
    expect(html).toContain('data-testid="reminders-fallback-dismiss"');
    expect(html).toContain("Snooze 1h");
    expect(html).toContain("Tomorrow");
    expect(html).toContain("Done…");
  });

  it("hides Snooze 1h on an all-day fallback", () => {
    const store = makeStore();
    store.applyFallback({
      key: "idea-b|2026-11-27|due",
      ideaId: "idea-b",
      title: "Dark calendar",
      trigger: "due",
      allDay: true,
    });

    const html = renderPage(<RemindersBanner store={store} />, "ru");

    expect(html).not.toContain("reminders-fallback-snooze-1h");
    expect(html).toContain('data-testid="reminders-fallback-snooze-tomorrow"');
    expect(html).toContain("На завтра");
    expect(html).toContain("Готово…");
  });

  it("shows no title and no idea actions without an idea id", () => {
    const store = makeStore();
    store.applyFallback({
      key: "x|2026-11-27|due",
      ideaId: null,
      title: null,
      trigger: "due",
      allDay: false,
    });

    const html = renderPage(<RemindersBanner store={store} />);

    expect(html).toContain("A reminder is due.");
    expect(html).not.toContain("reminders-fallback-snooze");
    expect(html).not.toContain("reminders-fallback-done");
    expect(html).toContain('data-testid="reminders-fallback-dismiss"');
  });

  it("uses the localized digest in other languages", () => {
    const store = makeStore();
    store.applyMissed({ count: 3, items: [] });

    const html = renderPage(<RemindersBanner store={store} />, "zh");

    expect(html).toContain("你不在的时候");
    expect(html).toContain("错过了 3 个提醒。");
  });
});
