import { describe, expect, it } from "vitest";
import type { Idea, IdeaReview } from "@/entities/ideas/model/types";
import { ideaFixture } from "@/test/fixtures";
import { renderPage } from "@/test/render";
import { IdeasReviewStore, keepDropDialog, type ReviewWriter } from "../model/review";
import { IdeasReview, ReviewDropDialog } from "./IdeasReview";

const now = new Date(2026, 10, 27, 12, 0, 0, 0);

const writer: ReviewWriter = {
  refresh: async () => undefined,
  snooze: async () => ({ status: "error", message: "unused" }),
  write: async () => ({ status: "error", message: "unused" }),
};

function idea(id: string, overrides: Partial<Idea> = {}): Idea {
  return ideaFixture({
    id,
    title: `Title ${id}`,
    updatedAt: "2026-11-01T09:00:00Z",
    ...overrides,
  });
}

async function loadedStore(review: Partial<IdeaReview>) {
  const full: IdeaReview = {
    staleDays: 14,
    overdue: [],
    stale: [],
    undated: [],
    oldSomeday: [],
    problems: [],
    ...review,
  };
  const store = new IdeasReviewStore(async () => full, writer, { storage: null });
  await store.load();
  return store;
}

function render(store: IdeasReviewStore, locale: "en" | "ru" | "zh" = "en") {
  return renderPage(
    <IdeasReview
      store={store}
      now={now}
      projectNames={new Map([["lv24", "LV24"]])}
      onOpen={() => undefined}
    />,
    locale,
  );
}

describe("IdeasReview", () => {
  it("renders the sections in contract order with headers and counts", async () => {
    const store = await loadedStore({
      overdue: [idea("o1", { dueAt: "2026-11-20T09:00:00Z" })],
      stale: [idea("s1"), idea("s2")],
      undated: [idea("u1")],
      oldSomeday: [idea("d1", { status: "someday" })],
    });
    const html = render(store);
    const order = [
      "ideas-review-section-overdue",
      "ideas-review-section-stale",
      "ideas-review-section-undated",
      "ideas-review-section-old-someday",
    ].map((id) => html.indexOf(`data-testid="${id}"`));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain("Overdue");
    expect(html).toContain("Stale 14+ days");
    expect(html).toContain("Undated");
    expect(html).toContain("Old someday 30+ days");
    expect(html).toContain('<span class="idea-group-count">(2)</span>');
    expect((html.match(/data-testid="ideas-review-row"/g) ?? []).length).toBe(5);
    // Someday rows are already someday; the row does not offer it again.
    const somedayRow = html.slice(html.indexOf('data-idea-id="d1"'));
    expect(somedayRow).not.toContain('data-testid="ideas-review-someday-btn"');
  });

  it("marks select-all mixed for a partial selection", async () => {
    const store = await loadedStore({ stale: [idea("a"), idea("b")] });
    expect(render(store)).not.toContain('data-state="mixed"');
    store.toggle("a");
    expect(store.someSelected).toBe(true);
    expect(render(store)).toMatch(/data-state="mixed"[^>]*data-testid="ideas-review-select-all"/);
    store.selectAll();
    expect(store.someSelected).toBe(false);
    expect(render(store)).not.toContain('data-state="mixed"');
  });

  it("shows no untouched age on an overdue row", async () => {
    const store = await loadedStore({
      overdue: [idea("o1", { dueDate: "2026-11-20" })],
      stale: [idea("s1")],
    });
    const html = render(store);
    const overdueRow = html.slice(
      html.indexOf('data-idea-id="o1"'),
      html.indexOf('data-idea-id="s1"'),
    );
    expect(overdueRow).toContain("is-overdue");
    expect(overdueRow).not.toContain("untouched");
    expect(html.slice(html.indexOf('data-idea-id="s1"'))).toContain("untouched");
  });

  it("hides the 1 h snooze for an all-day idea", async () => {
    const store = await loadedStore({
      overdue: [idea("allday", { dueDate: "2026-11-20" })],
      undated: [idea("timed")],
    });
    const html = render(store);
    const allDayRow = html.slice(
      html.indexOf('data-idea-id="allday"'),
      html.indexOf('data-idea-id="timed"'),
    );
    expect(allDayRow).toContain('data-until="tomorrow"');
    expect(allDayRow).not.toContain('data-until="in 1h"');
    const timedRow = html.slice(html.indexOf('data-idea-id="timed"'));
    expect(timedRow).toContain('data-until="in 1h"');
  });

  it("shows the bulk bar with the selection count and the shared snooze choices", async () => {
    const store = await loadedStore({
      stale: [idea("a", { dueDate: "2026-12-01" }), idea("b")],
    });
    expect(render(store)).not.toContain('data-testid="ideas-review-bulk-bar"');
    store.selectAll();
    const html = render(store);
    expect(html).toContain('data-testid="ideas-review-bulk-bar"');
    expect(html).toContain("2 selected");
    const bar = html.slice(html.indexOf('data-testid="ideas-review-bulk-bar"'));
    expect(bar).toContain('data-testid="ideas-review-bulk-someday-btn"');
    expect(bar).toContain('data-testid="ideas-review-bulk-drop-btn"');
    expect(bar.slice(0, bar.indexOf("</section>"))).not.toContain(
      'data-until="in 1h"',
    );
  });

  it("shows a friendly empty state when nothing needs review", async () => {
    const store = await loadedStore({});
    const html = render(store);
    expect(html).toContain('data-testid="ideas-review-empty"');
    expect(html).toContain("Nothing to review");
    expect(render(store, "ru")).toContain("Нечего разбирать");
    expect(render(store, "zh")).toContain("没有需要回顾的想法");
  });

  it("shows unreadable files as a read-only notice", async () => {
    const store = await loadedStore({
      problems: [{ path: "projects/a/ideas/bad.md", reason: "git conflict markers" }],
    });
    const html = render(store);
    expect(html).toContain('data-testid="ideas-review-problems"');
    expect(html).toContain("projects/a/ideas/bad.md");
  });

  it("renders a labelled stale-days select with 7, 14 and 30", async () => {
    const store = await loadedStore({});
    const html = render(store);
    expect(html).toContain('data-testid="ideas-review-stale-select"');
    expect(html).toContain('<span class="sr-only">Stale after</span>');
    expect(html).toContain('<option value="7">7 days</option>');
    expect(html).toContain('<option value="30">30 days</option>');
  });
});

describe("drop dialog on a failed drop", () => {
  it("is kept on total failure and closed on any success", () => {
    expect(keepDropDialog({ total: 2, succeeded: 0 })).toBe(true);
    expect(keepDropDialog({ total: 2, succeeded: 1 })).toBe(false);
    expect(keepDropDialog({ total: 1, succeeded: 1 })).toBe(false);
    expect(keepDropDialog({ total: 0, succeeded: 0 })).toBe(false);
  });
});

describe("ReviewDropDialog", () => {
  it("asks for confirmation with an optional reason for one idea", () => {
    const html = renderPage(
      <ReviewDropDialog
        open
        count={1}
        title="Ship it"
        reason=""
        busy={false}
        onReasonChange={() => undefined}
        onConfirm={() => undefined}
        onCancel={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="ideas-review-drop-dialog"');
    expect(html).toContain("Drop “Ship it”?");
    expect(html).toContain("Reason (optional)");
    expect(html).toContain('data-testid="ideas-review-drop-reason"');
    expect(html).toContain('data-testid="ideas-review-drop-confirm-btn"');
  });

  it("confirms once for a whole selection", () => {
    const html = renderPage(
      <ReviewDropDialog
        open
        count={4}
        reason=""
        busy={false}
        onReasonChange={() => undefined}
        onConfirm={() => undefined}
        onCancel={() => undefined}
      />,
    );
    expect(html).toContain("Drop 4 ideas?");
  });
});
