import { describe, expect, it } from "vitest";
import type { IdeasTodaySource } from "@/entities/ideas";
import { ideaFixture } from "@/test/fixtures";
import { renderPage } from "@/test/render";
import { IdeasTodayCard } from "./IdeasTodayCard";

const now = new Date(2026, 10, 27, 12, 0, 0, 0);

function source(overrides: Partial<IdeasTodaySource> = {}): IdeasTodaySource {
  return {
    openCount: 5,
    todayPreview: [
      ideaFixture({
        id: "idea-a",
        title: "Позвонить стоматологу",
        projectId: "personal",
        dueDate: "2026-11-25",
      }),
      ideaFixture({
        id: "idea-b",
        title: "Тёмная тема для календаря",
        projectId: "lv24-brain-desktop",
        dueAt: new Date(2026, 10, 27, 18, 0).toISOString(),
      }),
      ideaFixture({
        id: "idea-c",
        title: "Продлить страховку",
        projectId: "personal",
        dueDate: "2026-11-27",
      }),
    ],
    nowDate: () => now,
    ...overrides,
  };
}

describe("IdeasTodayCard", () => {
  it("shows at most three overdue and today ideas with due text", () => {
    const html = renderPage(<IdeasTodayCard ideas={source()} />);
    expect(html).toContain("Ideas today");
    expect(html).toContain("5 open");
    expect(html).toContain("Позвонить стоматологу");
    expect(html).toContain("2d overdue");
    expect(html).toContain("Тёмная тема для календаря");
    expect(html).toContain("18:00");
    expect(html).toContain("Продлить страховку");
    expect(html.match(/idea-preview-row/g)).toHaveLength(3);
    expect(html).toContain("/ideas?focus=");
  });

  it("uses the body-font preview title instead of the mono table link", () => {
    const html = renderPage(<IdeasTodayCard ideas={source()} />);
    expect(html).toContain('class="idea-preview-title"');
    expect(html).not.toContain("table-link");
    expect(html.match(/class="idea-chip[ "]/g)).toHaveLength(1);
  });

  it("shows project names from the lookup and announces high priority", () => {
    const names: Record<string, string> = {
      personal: "Personal",
      "lv24-brain-desktop": "LV24 Brain Desktop",
    };
    const base = source();
    const html = renderPage(
      <IdeasTodayCard
        ideas={{
          ...base,
          todayPreview: base.todayPreview.map((idea, index) =>
            index === 0 ? { ...idea, priority: "high" as const } : idea,
          ),
        }}
        projectName={(id) => names[id]}
      />,
    );
    expect(html).toContain("Personal · All day");
    expect(html).toContain("LV24 Brain Desktop");
    expect(html).not.toContain(">personal");
    expect(html).toContain('<span class="sr-only">High priority. </span>');
  });

  it("renders the empty state when nothing is due", () => {
    const html = renderPage(
      <IdeasTodayCard ideas={source({ todayPreview: [] })} />,
    );
    expect(html).toContain("Nothing is due today.");
    expect(html).toContain("Open ideas");
  });
});
